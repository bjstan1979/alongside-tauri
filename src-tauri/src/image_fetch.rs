//! OCR#27：md 资料与笔记导入期图片抓取（替代 electron/image-fetch.js）。
//! 防 SSRF：仅允许 http/https、DNS 解析校验公网 IP、禁用自动重定向并逐跳复核、
//! 校验图片 Content-Type 或魔数头、体积上限 10 MB。
//! 本地图片读取：仅读取魔数头为合法图片的本地文件（上限 20 MB），支持相对路径、
//! URL 编码、file:// 与常见附件目录回退。
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use reqwest::redirect::Policy;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::time::Duration;
use url::Url;

pub const MAX_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_LOCAL_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const MAX_HOPS: usize = 5;
const TIMEOUT_SECS: u64 = 15;

pub fn sniff_image_mime(buf: &[u8]) -> Option<&'static str> {
    if buf.len() >= 8
        && buf[0] == 0x89
        && buf[1] == 0x50
        && buf[2] == 0x4e
        && buf[3] == 0x47
        && buf[4] == 0x0d
        && buf[5] == 0x0a
        && buf[6] == 0x1a
        && buf[7] == 0x0a
    {
        return Some("image/png");
    }
    if buf.len() >= 3 && buf[0] == 0xff && buf[1] == 0xd8 && buf[2] == 0xff {
        return Some("image/jpeg");
    }
    if buf.len() >= 6
        && buf[0] == 0x47
        && buf[1] == 0x49
        && buf[2] == 0x46
        && buf[3] == 0x38
        && (buf[4] == 0x37 || buf[4] == 0x39)
        && buf[5] == 0x61
    {
        return Some("image/gif");
    }
    if buf.len() >= 12
        && &buf[0..4] == b"RIFF"
        && &buf[8..12] == b"WEBP"
    {
        return Some("image/webp");
    }
    if buf.len() >= 2 && buf[0] == 0x42 && buf[1] == 0x4d {
        return Some("image/bmp");
    }
    if buf.len() >= 12
        && &buf[4..8] == b"ftyp"
        && (&buf[8..12] == b"avif" || &buf[8..12] == b"avis")
    {
        return Some("image/avif");
    }
    None
}

pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_ipv4(v4),
        IpAddr::V6(v6) => is_public_ipv6(v6),
    }
}

fn is_public_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    if o[0] == 0 || o[0] == 10 || o[0] == 127 || o[0] >= 224 {
        return false;
    }
    if o[0] == 100 && (64..=127).contains(&o[1]) {
        return false;
    }
    if o[0] == 169 && o[1] == 254 {
        return false;
    }
    if o[0] == 172 && (16..=31).contains(&o[1]) {
        return false;
    }
    if o[0] == 192 && (o[1] == 168 || (o[1] == 0 && (o[2] == 0 || o[2] == 2))) {
        return false;
    }
    if o[0] == 198 && (o[1] == 18 || o[1] == 19 || (o[1] == 51 && o[2] == 100)) {
        return false;
    }
    if o[0] == 203 && o[1] == 0 && o[2] == 113 {
        return false;
    }
    true
}

fn is_public_ipv6(ip: Ipv6Addr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_public_ipv4(v4);
    }
    let seg = ip.segments();
    if seg[0] == 0 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 && seg[4] == 0 && (seg[5] == 0 || seg[5] == 0xffff) {
        return false;
    }
    if (seg[0] == 0x0064 && seg[1] == 0xff9b)
        || (seg[0] == 0x2001 && (seg[1] == 0x0000 || seg[1] == 0x0db8))
        || seg[0] == 0x2002
    {
        return false;
    }
    if (seg[0] & 0xfe00) == 0xfc00 || (seg[0] & 0xffc0) == 0xfe80 || (seg[0] & 0xffc0) == 0xfec0 {
        return false;
    }
    true
}

fn vet_url(raw: &str) -> Option<(Url, Vec<std::net::SocketAddr>)> {
    if raw.is_empty() || raw.len() > 2048 {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "https" | "http") {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str()?;
    let port = url.port_or_known_default()?;
    if let Ok(ip) = host.trim_matches(|c| c == '[' || c == ']').parse::<IpAddr>() {
        if !is_public_ip(ip) {
            return None;
        }
        return Some((url, vec![std::net::SocketAddr::new(ip, port)]));
    }
    let addrs: Vec<_> = (host, port).to_socket_addrs().ok()?.collect();
    if addrs.is_empty() {
        return None;
    }
    for addr in &addrs {
        if !is_public_ip(addr.ip()) {
            return None;
        }
    }
    Some((url, addrs))
}

pub async fn fetch_image_data_url(raw: String) -> Option<String> {
    let mut target = raw;
    for _ in 0..MAX_HOPS {
        let t_clone = target.clone();
        let (url, addrs) = tokio::task::spawn_blocking(move || vet_url(&t_clone)).await.ok()??;
        let host = url.host_str()?.to_string();
        let client = reqwest::Client::builder()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(TIMEOUT_SECS))
            .resolve_to_addrs(&host, &addrs)
            .user_agent("Alongside/1.6")
            .build()
            .ok()?;

        let resp = client.get(url.clone()).send().await.ok()?;
        if resp.status().is_redirection() {
            let loc = resp.headers().get(reqwest::header::LOCATION)?.to_str().ok()?;
            let next = url.join(loc).ok()?;
            target = next.to_string();
            continue;
        }
        if !resp.status().is_success() {
            return None;
        }
        let ct_raw = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let header_mime: Option<&'static str> = match ct_raw.as_str() {
            "image/png" => Some("image/png"),
            "image/jpeg" | "image/jpg" => Some("image/jpeg"),
            "image/gif" => Some("image/gif"),
            "image/webp" => Some("image/webp"),
            "image/avif" => Some("image/avif"),
            "image/bmp" => Some("image/bmp"),
            "" | "application/octet-stream" | "binary/octet-stream" => None,
            _ => return None,
        };
        if let Some(cl) = resp.content_length() {
            if cl as usize > MAX_BYTES {
                return None;
            }
        }
        let mut resp = resp;
        let mut buf: Vec<u8> = Vec::new();
        while let Some(chunk) = resp.chunk().await.ok()? {
            if buf.len().saturating_add(chunk.len()) > MAX_BYTES {
                return None;
            }
            buf.extend_from_slice(&chunk);
        }
        if buf.is_empty() {
            return None;
        }
        let mime = sniff_image_mime(&buf).or(header_mime)?;
        return Some(format!("data:{mime};base64,{}", BASE64.encode(&buf)));
    }
    None
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

fn try_read_image_file(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() as usize > MAX_LOCAL_IMAGE_BYTES {
        return None;
    }
    let buf = std::fs::read(path).ok()?;
    let mime = sniff_image_mime(&buf)?;
    Some(format!("data:{mime};base64,{}", BASE64.encode(&buf)))
}

pub fn read_local_image_data_url(base_md_path: &Path, raw_ref: &str) -> Option<String> {
    let mut s = raw_ref.trim();
    if s.starts_with('<') && s.ends_with('>') && s.len() >= 2 {
        s = s[1..s.len() - 1].trim();
    }
    let s = s.split('#').next()?.split('?').next()?.trim();
    if s.is_empty() || s.len() > 2048 {
        return None;
    }
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("javascript:")
        || lower.starts_with("mailto:")
    {
        return None;
    }

    if lower.starts_with("file://") {
        return None;
    }

    let decoded = percent_decode_utf8(s);
    let normalized = decoded.replace('\\', "/");
    let direct_path = PathBuf::from(&decoded);
    if direct_path.is_absolute() || normalized.starts_with('/') {
        return None;
    }
    let rel = normalized.trim_start_matches("./");
    let has_unsafe = |p: &Path| p.components().any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_)));
    if has_unsafe(Path::new(rel)) {
        return None;
    }

    let base_dir = base_md_path.parent()?;
    let canon_base = std::fs::canonicalize(base_dir).ok()?;
    let mut candidates: Vec<PathBuf> = Vec::new();
    candidates.push(base_dir.join(rel));
    if decoded != normalized && !has_unsafe(Path::new(&decoded)) {
        candidates.push(base_dir.join(&decoded));
    }
    // Common Obsidian / Typora attachment folder fallbacks
    let file_name = Path::new(rel).file_name().map(PathBuf::from);
    let stem = base_md_path.file_stem().and_then(|x| x.to_str()).unwrap_or("");
    let mut fallback_dirs: Vec<PathBuf> = Vec::new();
    if !stem.is_empty() {
        fallback_dirs.push(base_dir.join(format!("{stem}.assets")));
        fallback_dirs.push(base_dir.join(stem));
    }
    for d in ["assets", "images", "img", "attachments", "media"] {
        fallback_dirs.push(base_dir.join(d));
    }
    for dir in fallback_dirs {
        candidates.push(dir.join(rel));
        if let Some(ref fname) = file_name {
            candidates.push(dir.join(fname));
        }
    }

    for cand in candidates {
        let Ok(canon_cand) = std::fs::canonicalize(&cand) else { continue; };
        if !canon_cand.starts_with(&canon_base) {
            continue;
        }
        if let Some(data_url) = try_read_image_file(&canon_cand) {
            return Some(data_url);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const TINY_PNG: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ];

    #[test]
    fn sniff_and_local_image_resolution() {
        assert_eq!(sniff_image_mime(TINY_PNG), Some("image/png"));
        assert_eq!(sniff_image_mime(b"not an image"), None);

        let dir = std::env::temp_dir().join(format!("alongside_img_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("images")).unwrap();
        fs::create_dir_all(dir.join("note.assets")).unwrap();

        let md_path = dir.join("note.md");
        fs::write(&md_path, "# hello").unwrap();
        fs::write(dir.join("images").join("图 1.png"), TINY_PNG).unwrap();
        fs::write(dir.join("note.assets").join("shot.png"), TINY_PNG).unwrap();
        fs::write(dir.join("secret.txt"), b"top-secret").unwrap();

        let r1 = read_local_image_data_url(&md_path, "./images/%E5%9B%BE%201.png");
        assert!(r1.as_deref().unwrap_or("").starts_with("data:image/png;base64,"));

        let r2 = read_local_image_data_url(&md_path, "shot.png");
        assert!(r2.as_deref().unwrap_or("").starts_with("data:image/png;base64,"));

        // Non-image files and path traversal / absolute / file:// refs must always be rejected
        assert_eq!(read_local_image_data_url(&md_path, "secret.txt"), None);
        assert_eq!(read_local_image_data_url(&md_path, "https://example.com/a.png"), None);
        let outside_img = dir.parent().unwrap().join(format!("alongside_outside_{}.png", std::process::id()));
        fs::write(&outside_img, TINY_PNG).unwrap();
        let outside_name = outside_img.file_name().unwrap().to_string_lossy();
        assert_eq!(read_local_image_data_url(&md_path, &format!("../{outside_name}")), None);
        assert_eq!(read_local_image_data_url(&md_path, &outside_img.to_string_lossy()), None);
        assert_eq!(read_local_image_data_url(&md_path, &format!("file://{}", outside_img.to_string_lossy())), None);
        let _ = fs::remove_file(&outside_img);

        let _ = fs::remove_dir_all(&dir);
    }
}
