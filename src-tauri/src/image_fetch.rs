//! OCR#27：md 资料导入期图片抓取（替代 electron/image-fetch.js）。
//! 防 SSRF：仅允许 http/https、DNS 解析校验公网 IP、禁用自动重定向并逐跳复核、
//! 限制 Content-Type 为 image/*、体积上限 10 MB。
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use reqwest::redirect::Policy;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs};
use std::time::Duration;
use url::Url;

pub const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_HOPS: usize = 5;
const TIMEOUT_SECS: u64 = 15;

pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_ipv4(v4),
        IpAddr::V6(v6) => is_public_ipv6(v6),
    }
}

fn is_public_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    // 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10 (CGNAT), 127.0.0.0/8, 169.254.0.0/16,
    // 172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16, 198.18.0.0/15,
    // 198.51.100.0/24, 203.0.113.0/24, >=224.0.0.0 (multicast/reserved)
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
    // IPv4-compatible ::/96 and SIIT ::ffff:0:0:0/96
    if seg[0] == 0 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 && seg[4] == 0 && (seg[5] == 0 || seg[5] == 0xffff) {
        return false;
    }
    // NAT64 64:ff9b::/96, Teredo 2001::/32, 6to4 2002::/16, documentation 2001:db8::/32
    if (seg[0] == 0x0064 && seg[1] == 0xff9b)
        || (seg[0] == 0x2001 && (seg[1] == 0x0000 || seg[1] == 0x0db8))
        || seg[0] == 0x2002
    {
        return false;
    }
    // Unique local fc00::/7, link-local fe80::/10, deprecated site-local fec0::/10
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
    if url.scheme() != "https" {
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
        let ct = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !matches!(ct.as_str(), "image/png" | "image/jpeg" | "image/gif" | "image/webp") {
            return None;
        }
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
        return Some(format!("data:{ct};base64,{}", BASE64.encode(&buf)));
    }
    None
}
