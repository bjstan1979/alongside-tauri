//! 桥接服务启动器（替代 electron/server-runner.js）：
//! 选端口（8789..=8796 顺延）→ 校验数据目录可写 → 无窗口拉起 Node.js sidecar 跑 alongside-bridge.js
//! → 轮询 /alongside-notes.html 就绪并读取 .alongside-token → 5MB 滚动写入 bridge.log。
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
const DEFAULT_PORT: u16 = 8789;
const MAX_COMPANION_PORT: u16 = 8796;

#[derive(Clone, Debug)]
pub struct BridgeReady {
    #[allow(dead_code)]
    pub port: u16,
    pub token: String,
    pub base: String,
}

pub struct BridgeServer {
    child: Arc<Mutex<Option<Child>>>,
    pub ready: BridgeReady,
}

impl BridgeServer {
    pub fn stop(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut c) = guard.take() {
                #[cfg(windows)]
                {
                    let pid = c.id().to_string();
                    let mut tk = Command::new("taskkill");
                    tk.args(["/PID", &pid, "/T", "/F"])
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .creation_flags(0x08000000);
                    let _ = tk.status();
                }
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }

    pub fn try_wait(&self) -> Option<std::process::ExitStatus> {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(c) = guard.as_mut() {
                return c.try_wait().ok().flatten();
            }
        }
        None
    }
}

impl Drop for BridgeServer {
    fn drop(&mut self) {
        self.stop();
    }
}

fn try_bind_port(port: u16) -> Option<u16> {
    let listener = TcpListener::bind(("127.0.0.1", port)).ok()?;
    let assigned = listener.local_addr().ok()?.port();
    drop(listener);
    Some(assigned)
}

pub fn free_port(preferred: u16) -> Result<u16, String> {
    let cap = if preferred > 0 && preferred <= MAX_COMPANION_PORT {
        MAX_COMPANION_PORT
    } else {
        preferred.saturating_add(10)
    };
    if preferred > 0 {
        for p in preferred..=cap {
            if let Some(a) = try_bind_port(p) {
                return Ok(a);
            }
        }
    }
    try_bind_port(0).ok_or_else(|| "no free port".to_string())
}

fn ensure_writable_dir(data_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(data_dir).map_err(|_| {
        format!(
            "数据目录不可写，请将便携版移到可写的本地文件夹后重试：{}",
            data_dir.display()
        )
    })?;
    let probe = data_dir.join(format!(".write-check-{}", std::process::id()));
    let res = OpenOptions::new().write(true).create_new(true).open(&probe);
    match res {
        Ok(f) => {
            drop(f);
            let _ = fs::remove_file(&probe);
            Ok(())
        }
        Err(_) => Err(format!(
            "数据目录不可写，请将便携版移到可写的本地文件夹后重试：{}",
            data_dir.display()
        )),
    }
}

fn rotate_and_append_log(log_lock: &Mutex<()>, log_path: &Path, line: &str) {
    let _guard = log_lock.lock().unwrap_or_else(|e| e.into_inner());
    if let Ok(meta) = fs::metadata(log_path) {
        if meta.len() > MAX_LOG_BYTES {
            let p1 = log_path.with_file_name("bridge.log.1");
            let p2 = log_path.with_file_name("bridge.log.2");
            let _ = fs::remove_file(&p2);
            let _ = fs::rename(&p1, &p2);
            let _ = fs::rename(log_path, &p1);
        }
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(log_path) {
        let _ = writeln!(f, "{line}");
    }
}

fn trim_utf8_tail(s: &mut String, max_bytes: usize) {
    if s.len() <= max_bytes { return; }
    let mut keep = s.len() - max_bytes;
    while keep < s.len() && !s.is_char_boundary(keep) { keep += 1; }
    let drained = s.split_off(keep);
    *s = drained;
}

fn resolve_node_binary(resource_dir: &Path) -> PathBuf {
    let bundled = resource_dir.join("node").join("node.exe");
    if bundled.exists() {
        return bundled;
    }
    #[cfg(not(windows))]
    {
        let local_node = PathBuf::from("node");
        return local_node;
    }
    #[cfg(windows)]
    {
        PathBuf::from("node.exe")
    }
}

pub fn start_server(
    resource_dir: &Path,
    server_dir: &Path,
    data_dir: &Path,
    preferred_port: Option<u16>,
) -> Result<BridgeServer, String> {
    let script = server_dir.join("alongside-bridge.js");
    if !script.exists() {
        return Err(format!("桥接服务缺失：{}", script.display()));
    }
    ensure_writable_dir(data_dir)?;

    let port = free_port(preferred_port.unwrap_or(DEFAULT_PORT))?;
    let node_bin = resolve_node_binary(resource_dir);

    let mut cmd = Command::new(&node_bin);
    cmd.arg(&script)
        .arg(port.to_string())
        .current_dir(server_dir)
        .env("ALONGSIDE_HOST", "127.0.0.1")
        .env("ALONGSIDE_DATA_DIR", data_dir)
        .env("ALONGSIDE_INSTANCE_NAME", "桌面版")
        .env("ALONGSIDE_STRICT_PORT", "1")
        .env_remove("NODE_OPTIONS")
        .env_remove("ALONGSIDE_TOKEN")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW：避免 Windows 上弹出黑色控制台窗口
        cmd.creation_flags(0x08000000);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("内置服务无法启动（{}）：{e}", node_bin.display()))?;

    let log_path = data_dir.join("bridge.log");
    let log_lock = Arc::new(Mutex::new(()));
    let stderr_tail = Arc::new(Mutex::new(String::new()));

    if let Some(stdout) = child.stdout.take() {
        let lp = log_path.clone();
        let ll = Arc::clone(&log_lock);
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                rotate_and_append_log(&ll, &lp, &format!("STDOUT {line}"));
            }
        });
    }
    if let Some(stderr) = child.stderr.take() {
        let lp = log_path.clone();
        let ll = Arc::clone(&log_lock);
        let tail = Arc::clone(&stderr_tail);
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                rotate_and_append_log(&ll, &lp, &format!("STDERR {line}"));
                if let Ok(mut t) = tail.lock() {
                    t.push_str(&line);
                    t.push('\n');
                    trim_utf8_tail(&mut t, 8192);
                }
            }
        });
    }

    let base = format!("http://127.0.0.1:{port}");
    let token_path = data_dir.join(".alongside-token");
    let child_arc = Arc::new(Mutex::new(Some(child)));
    let deadline = Instant::now() + Duration::from_secs(45);

    while Instant::now() < deadline {
        if let Ok(mut guard) = child_arc.lock() {
            if let Some(c) = guard.as_mut() {
                if let Ok(Some(status)) = c.try_wait() {
                    let tail = stderr_tail.lock().map(|s| s.clone()).unwrap_or_default();
                    return Err(format!("桥接服务提前退出（{status}）：\n{tail}"));
                }
            }
        }
        let ok = health_check_local(port);
        if ok {
            if let Ok(tok) = fs::read_to_string(&token_path) {
                let token = tok.trim().to_string();
                if !token.is_empty() {
                    return Ok(BridgeServer {
                        child: child_arc,
                        ready: BridgeReady { port, token, base },
                    });
                }
            }
        }
        thread::sleep(Duration::from_millis(150));
    }

    let tail = stderr_tail.lock().map(|s| s.clone()).unwrap_or_default();
    if let Ok(mut guard) = child_arc.lock() {
        if let Some(mut c) = guard.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
    Err(format!("桥接服务未在 45000ms 内就绪：\n{tail}"))
}

fn health_check_local(port: u16) -> bool {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1000)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let req = format!("GET /alongside-notes.html HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 64];
    let Ok(n) = stream.read(&mut buf) else { return false };
    let head = String::from_utf8_lossy(&buf[..n]);
    head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200")
}
