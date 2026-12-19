// Session-only credentials. No token or callback is written to the case vault.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::Url;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    sync::Mutex,
    time::{Duration, Instant},
};
const CALLBACK: &str = "http://127.0.0.1:1455/auth/callback";
const RESOURCE: &str = "https://api.openai.com/v1";
struct Pending {
    state: String,
    verifier: String,
    start: Instant,
    exchanging: bool,
}
struct Session {
    pending: Option<Pending>,
    access: Option<(String, Instant)>,
    api: Option<(String, String)>,
    epoch: u64,
}
static SESSION: Mutex<Session> = Mutex::new(Session {
    pending: None,
    access: None,
    api: None,
    epoch: 0,
});
fn session() -> Result<std::sync::MutexGuard<'static, Session>, String> {
    SESSION.lock().map_err(|_| "请重启并肩".into())
}
fn random() -> Result<String, String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| "随机数不可用")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}
pub fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(100))
        .build()
        .map_err(|_| "网络客户端不可用".into())
}
#[tauri::command]
pub fn forget_credentials() -> Result<(), String> {
    let mut s = session()?;
    s.pending = None;
    s.access = None;
    s.api = None;
    s.epoch += 1;
    Ok(())
}
#[tauri::command]
pub fn login_start(window: tauri::WebviewWindow) -> Result<(), String> {
    let listener = std::net::TcpListener::bind("127.0.0.1:1455")
        .map_err(|_| "另一个程序正在登录。请结束那次登录后再试。")?;
    listener
        .set_nonblocking(true)
        .map_err(|_| "暂时无法启动登录，请重试")?;
    let (state, verifier, nonce) = (random()?, random()?, random()?);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = Url::parse("https://auth.openai.com/api/accounts/authorize").unwrap();
    url.query_pairs_mut().extend_pairs([
        ("client_id", "dynamic_agent_client"),
        ("agent_name_hint", "Alongside Counselor"),
        (
            "ext_agent_host_id",
            &format!("urn:uuid:{}", uuid::Uuid::new_v4()),
        ),
        ("response_type", "code"),
        ("redirect_uri", CALLBACK),
        ("resource", RESOURCE),
        (
            "scope",
            "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
        ),
        ("state", &state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("nonce", &nonce),
    ]);
    let epoch = {
        let mut s = session()?;
        s.epoch += 1;
        s.access = None;
        s.pending = Some(Pending {
            state,
            verifier,
            start: Instant::now(),
            exchanging: false,
        });
        s.epoch
    };
    if open::that(url.as_str()).is_err() {
        session()?.pending = None;
        return Err("无法打开浏览器，请检查默认浏览器后重试".into());
    }
    std::thread::spawn(move || {
        for _ in 0..3000 {
            if !session().is_ok_and(|s| s.epoch == epoch && s.pending.is_some()) {
                break;
            }
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut line = Vec::new();
                use std::io::BufRead;
                if std::io::BufReader::new((&mut stream).take(16384))
                    .read_until(b'\n', &mut line)
                    .is_ok()
                {
                    let request = String::from_utf8_lossy(&line);
                    if let Some(path) = request
                        .strip_prefix("GET ")
                        .and_then(|v| v.split_whitespace().next())
                        .filter(|v| v.starts_with("/auth/callback?"))
                    {
                        let result = tauri::async_runtime::block_on(login_finish(format!(
                            "http://127.0.0.1:1455{path}"
                        )));
                        if let Ok(mut s) = session() {
                            if s.epoch == epoch && s.pending.as_ref().is_some_and(|p| p.exchanging)
                            {
                                s.pending = None;
                            }
                        }
                        let msg = if result.is_ok() {
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                            "登录成功，可以关闭此页并返回并肩。"
                        } else {
                            "登录未完成，请返回并肩重新登录。"
                        };
                        let _=write!(stream,"HTTP/1.1 200 OK\r\nCache-Control: no-store\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n{msg}");
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    });
    Ok(())
}
fn take_login(callback: &str) -> Result<(String, String, String, u64), String> {
    let url = Url::parse(callback.trim()).map_err(|_| "登录地址无效")?;
    if url[..url::Position::AfterPath] != *CALLBACK || url.fragment().is_some() {
        return Err("登录未完成".into());
    }
    let param = |name: &str| -> Result<String, String> {
        let values: Vec<_> = url.query_pairs().filter(|(k, _)| k == name).collect();
        if values.len() != 1 || values[0].1.is_empty() || values[0].1.len() > 8192 {
            return Err("登录信息不完整".into());
        }
        Ok(values[0].1.to_string())
    };
    let state = param("state")?;
    let (verifier, epoch) =
        {
            let mut s = session()?;
            if !s.pending.as_ref().is_some_and(|p| {
                !p.exchanging && p.start.elapsed().as_secs() < 600 && p.state == state
            }) {
                return Err("登录过期或校验失败".into());
            }
            let p = s.pending.as_mut().unwrap();
            p.exchanging = true;
            (std::mem::take(&mut p.verifier), s.epoch)
        };
    if url.query_pairs().any(|(k, _)| k == "error") {
        return Err("登录未完成".into());
    }
    Ok((param("code")?, param("client_id")?, verifier, epoch))
}
async fn login_finish(callback: String) -> Result<(), String> {
    let (code, id, verifier, epoch) = take_login(&callback)?;
    let response = client()?
        .post("https://auth.openai.com/api/accounts/oauth/token")
        .form(&[
            ("grant_type", "authorization_code"),
            ("client_id", &id),
            ("code", &code),
            ("code_verifier", &verifier),
            ("redirect_uri", CALLBACK),
            ("resource", RESOURCE),
        ])
        .send()
        .await
        .map_err(|_| "授权连接失败")?
        .error_for_status()
        .map_err(|_| "授权失败，请重新登录")?;
    let data: Value = response.json().await.map_err(|_| "授权响应无效")?;
    install_login(data, epoch)
}
fn install_login(data: Value, epoch: u64) -> Result<(), String> {
    if !data["scope"].as_str().is_some_and(|s| {
        s.split_whitespace()
            .any(|v| v == "chatgpt.tokens.use.direct")
    }) {
        return Err("授权缺少 Responses 权限".into());
    }
    let token = data["access_token"]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or("缺少令牌")?;
    let ttl = data["expires_in"]
        .as_u64()
        .filter(|n| *n > 30)
        .ok_or("授权已过期")?
        .min(86400);
    let mut s = session()?;
    if epoch != s.epoch {
        return Err("授权已取消".into());
    }
    s.pending = None;
    s.access = Some((
        token.to_owned(),
        Instant::now() + Duration::from_secs(ttl - 30),
    ));
    Ok(())
}
#[tauri::command]
pub fn login_status() -> Result<String, String> {
    let s = session()?;
    Ok(if s
        .access
        .as_ref()
        .is_some_and(|(_, exp)| *exp > Instant::now())
    {
        "已登录"
    } else if s
        .pending
        .as_ref()
        .is_some_and(|p| p.start.elapsed().as_secs() < 600)
    {
        "登录中"
    } else {
        "未登录或授权已失效"
    }
    .into())
}
fn endpoint(base: &str) -> Result<String, String> {
    let u = Url::parse(base).map_err(|_| "接口地址无效")?;
    if u.scheme() != "https"
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
        || u.host_str().is_none()
    {
        return Err("请填写无凭据、无参数的 HTTPS 基础地址".into());
    }
    Ok(format!(
        "{}/chat/completions",
        u.as_str().trim_end_matches('/')
    ))
}
#[tauri::command]
pub fn configure_api(base: String, key: String) -> Result<(), String> {
    if key.trim().is_empty() || key.len() > 4096 || !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("密钥格式不正确".into());
    }
    session()?.api = Some((endpoint(&base)?, key));
    Ok(())
}
pub fn request(
    provider: &str,
    base: &str,
    effort: &str,
    model: &str,
    prompt: &str,
    excerpt: &str,
) -> Result<reqwest::RequestBuilder, String> {
    if !matches!(effort, "" | "low" | "medium" | "high") {
        return Err("思考等级无效".into());
    }
    let s = session()?;
    if provider == "chatgpt" {
        let (token, _) = s
            .access
            .as_ref()
            .filter(|(_, exp)| *exp > Instant::now())
            .ok_or("请先登录 ChatGPT")?;
        let mut body = json!({"model":model,"stream":true,"store":false,"input":[{"role":"developer","content":prompt},{"role":"user","content":excerpt}]});
        if !effort.is_empty() {
            body["reasoning"] = json!({"effort":effort})
        }
        return Ok(client()?
            .post(format!("{RESOURCE}/responses"))
            .bearer_auth(token)
            .header("Accept", "text/event-stream")
            .json(&body));
    }
    let url = endpoint(base)?;
    let (_, key) = s
        .api
        .as_ref()
        .filter(|(u, _)| *u == url)
        .ok_or("请为此地址设置本次会话的 API Key")?;
    let mut body = json!({"model":model,"stream":false,"messages":[{"role":"system","content":prompt},{"role":"user","content":excerpt}]});
    if !effort.is_empty() {
        body["reasoning_effort"] = json!(effort)
    }
    Ok(client()?.post(url).bearer_auth(key).json(&body))
}
pub fn responses_text(bytes: &[u8]) -> Result<String, String> {
    let mut output = String::new();
    for line in std::str::from_utf8(bytes)
        .map_err(|_| "响应编码无效")?
        .lines()
    {
        let Some(data) = line.strip_prefix("data:") else {
            continue;
        };
        if data.trim() == "[DONE]" {
            break;
        }
        let v: Value = serde_json::from_str(data).map_err(|_| "响应格式无效")?;
        match v["type"].as_str() {
            Some("response.output_text.delta") => {
                output.push_str(v["delta"].as_str().unwrap_or(""))
            }
            Some("response.completed") => {
                if output.is_empty() {
                    if let Some(items) = v["response"]["output"].as_array() {
                        for item in items {
                            if let Some(parts) = item["content"].as_array() {
                                for part in parts {
                                    if part["type"] == "output_text" {
                                        output.push_str(part["text"].as_str().unwrap_or(""))
                                    }
                                }
                            }
                        }
                    }
                }
                if !output.trim().is_empty() {
                    return Ok(output);
                }
            }
            Some(
                "error" | "response.incomplete" | "response.failed" | "response.refusal.delta",
            ) => return Err("模型未完成本轮".into()),
            _ => (),
        }
    }
    Err("未收到完整回复".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compatible_endpoint_and_credential_scope() {
        for url in [
            "http://example.org/v1",
            "https://user:pass@example.org",
            "https://example.org?key=bad",
            "file:///x",
        ] {
            assert!(endpoint(url).is_err());
        }
        configure_api("https://example.org/v1/".into(), "fixture-key".into()).unwrap();
        assert!(request("api", "https://other.example.org/v1", "", "m", "p", "x").is_err());
        let req = request("api", "https://example.org/v1", "low", "m", "p", "sample")
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(
            req.url().as_str(),
            "https://example.org/v1/chat/completions"
        );
        let body: Value = serde_json::from_slice(req.body().unwrap().as_bytes().unwrap()).unwrap();
        assert_eq!(body["reasoning_effort"], "low");
        assert_eq!(body["messages"][1]["content"], "sample");
        forget_credentials().unwrap();
        assert!(request("api", "https://example.org/v1", "", "m", "p", "x").is_err());
        assert!(request("chatgpt", "", "", "m", "p", "x").is_err());
        session().unwrap().pending = Some(Pending {
            state: "test".into(),
            verifier: "verification".into(),
            start: Instant::now(),
            exchanging: false,
        });
        assert!(take_login(&format!("{CALLBACK}?state=wrong&code=a&client_id=c")).is_err());
        let redirect = format!("{CALLBACK}?state=test&code=a%2Bb&client_id=c");
        let (code, id, verifier, epoch) = take_login(&redirect).unwrap();
        assert_eq!(
            (code, id, verifier),
            ("a+b".into(), "c".into(), "verification".into())
        );
        assert!(take_login(&redirect).is_err());
        assert_eq!(login_status().unwrap(), "登录中");
        let tokens = json!({"access_token":"synthetic","scope":"chatgpt.tokens.use.direct","expires_in":800});
        install_login(tokens.clone(), epoch).unwrap();
        assert_eq!(login_status().unwrap(), "已登录");
        assert!(request("chatgpt", "", "", "m", "p", "x").is_ok());
        forget_credentials().unwrap();
        assert!(install_login(tokens, epoch).is_err());
    }
    #[test]
    fn complete_responses_only() {
        let delta = "data: {\"type\":\"response.output_text.delta\",\"delta\":\"文字\"}\n";
        assert!(responses_text(delta.as_bytes()).is_err());
        assert_eq!(
            responses_text(
                format!("{delta}data: {{\"type\":\"response.completed\"}}\n").as_bytes()
            )
            .unwrap(),
            "文字"
        );
        assert!(responses_text(
            format!("{delta}data: {{\"type\":\"response.failed\"}}\n").as_bytes()
        )
        .is_err());
    }
}
