use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

static WRITER: Mutex<()> = Mutex::new(());
const LIMIT: usize = 64 * 1024 * 1024;
const RESCUE_LIMIT: usize = 2 * LIMIT;
fn directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if app.config().identifier.ends_with(".smoke") {
        return Ok(PathBuf::from(
            std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").ok_or("测试目录不可用")?,
        )
        .join("private"));
    }
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| "数据目录不可用")?
        .join("private"))
}

fn snapshot_day(path: &Path) -> Option<u64> {
    let day = path
        .file_name()?
        .to_str()?
        .strip_prefix("records-day-")?
        .strip_suffix(".enc")?;
    day.parse().ok().filter(|d: &u64| d.to_string() == day)
}

#[tauri::command]
pub fn private_snapshot(app: tauri::AppHandle, day: u64) -> Result<String, String> {
    let path = directory(&app)?
        .join("snapshots")
        .join(format!("records-day-{day}.enc"));
    read(&path)?.ok_or_else(|| "快照不存在".into())
}

fn save_daily_snapshot(dir: &Path, raw: &str) {
    let snap_dir = dir.join("snapshots");
    if fs::create_dir_all(&snap_dir).is_err() {
        return;
    }
    let day = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() / 86400)
        .unwrap_or(0);
    let snap_path = snap_dir.join(format!("records-day-{day}.enc"));
    if let Ok(mut tmp) = tempfile::NamedTempFile::new_in(&snap_dir) {
        if tmp
            .write_all(raw.as_bytes())
            .and_then(|_| tmp.as_file().sync_all())
            .is_ok()
        {
            let _ = tmp.persist(&snap_path);
        }
    }
    if let Ok(entries) = fs::read_dir(&snap_dir) {
        let mut files: Vec<PathBuf> = entries
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| snapshot_day(p).is_some())
            .collect();
        files.sort_by_key(|p| snapshot_day(p));
        if files.len() > 14 {
            for old in &files[..files.len() - 14] {
                let _ = fs::remove_file(old);
            }
        }
    }
}

fn hash(s: &str) -> String {
    Sha256::digest(s.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn read(path: &std::path::Path) -> Result<Option<String>, String> {
    match fs::metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Ok(info) if info.len() <= RESCUE_LIMIT as u64 => fs::read_to_string(path)
            .map(Some)
            .map_err(|_| "无法读取记录库，请保留原文件".into()),
        _ => Err("无法读取记录库，或超过 128 MiB 限制".into()),
    }
}
fn check(raw: &str) -> Result<(), String> {
    if raw.len() > RESCUE_LIMIT {
        return Err("应急备份超过 128 MiB".into());
    }
    let v: Value = serde_json::from_str(raw).map_err(|_| "密文格式错误")?;
    if v["format"] != "counselor-private-v1"
        || v.as_object().map(|m| m.len()) != Some(4)
        || ["salt", "iv", "payload"].iter().any(|k| {
            v[k].as_str().is_none_or(|s| {
                s.is_empty()
                    || !s
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
            })
        })
    {
        return Err("不是个案库密文".into());
    }
    Ok(())
}
#[tauri::command]
pub fn private_read(app: tauri::AppHandle) -> Result<Value, String> {
    let raw = read(&directory(&app)?.join("records.enc"))?;
    Ok(json!({"revision":raw.as_deref().map(hash),"raw":raw}))
}
#[tauri::command]
pub async fn private_write(
    app: tauri::AppHandle,
    raw: String,
    revision: Option<String>,
    recover: bool,
) -> Result<String, String> {
    check(&raw)?;
    let _guard = WRITER.lock().map_err(|_| "文件锁不可用")?;
    let dir = directory(&app)?;
    fs::create_dir_all(&dir).map_err(|_| "无法创建记录目录")?;
    let path = dir.join("records.enc");
    let current = read(&path)?;
    if current.as_deref().map(hash) != revision {
        return Err("其他进程已改动记录库，请先备份".into());
    }
    // A recovered oversized vault must remain editable while the user reduces it.
    if raw.len() > LIMIT && !recover && current.as_ref().is_none_or(|old| old.len() <= LIMIT) {
        return Err("记录库超过 64 MiB，请先导出应急备份".into());
    }
    if recover && current.is_some() {
        fs::copy(
            &path,
            dir.join(format!("before-restore-{}.enc", uuid::Uuid::new_v4())),
        )
        .map_err(|_| "无法保留恢复前副本")?;
    }
    let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(|_| "临时文件创建失败")?;
    tmp.write_all(raw.as_bytes())
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|_| "记录写入失败")?;
    tmp.persist(&path)
        .map_err(|_| "记录替换失败，原文件已保留")?;
    save_daily_snapshot(&dir, &raw);
    Ok(hash(&raw))
}
#[tauri::command]
pub async fn private_backup(raw: String) -> Result<bool, String> {
    check(&raw)?;
    let Some(dest) = rfd::AsyncFileDialog::new()
        .set_file_name(format!("counselor-{}.json", uuid::Uuid::new_v4()))
        .add_filter("加密记录库", &["json"])
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let path = dest.path();
    if path.extension().and_then(|v| v.to_str()) != Some("json") {
        return Err("请使用 .json 扩展名".into());
    }
    let mut f = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .map_err(|_| "请选用未占用的新文件名")?;
    f.write_all(raw.as_bytes())
        .and_then(|_| f.sync_all())
        .map_err(|_| "备份写入失败")?;
    if read(path)?.as_deref() != Some(raw.as_str()) {
        return Err("备份校验失败".into());
    }
    Ok(true)
}

#[tauri::command]
pub fn private_exists(app: tauri::AppHandle) -> Result<bool, String> {
    directory(&app)?
        .join("records.enc")
        .try_exists()
        .map_err(|_| "请检查记录目录权限".into())
}

#[tauri::command]
pub fn private_info(app: tauri::AppHandle) -> Result<Value, String> {
    let dir = directory(&app)?;
    let path = dir.join("records.enc");
    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let snap_dir = dir.join("snapshots");
    let mut days: Vec<u64> = fs::read_dir(&snap_dir)
        .into_iter()
        .flatten()
        .filter_map(|e| snapshot_day(&e.ok()?.path()))
        .collect();
    days.sort_unstable_by(|a, b| b.cmp(a));
    Ok(json!({
        "dir": dir.to_string_lossy(),
        "size_bytes": size,
        "snapshots": days.len(), "days": days
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn daily_snapshot_creates_and_prunes() {
        let tmp = tempfile::tempdir().unwrap();
        let snap_dir = tmp.path().join("snapshots");
        fs::create_dir_all(&snap_dir).unwrap();
        for d in 100..116 {
            fs::write(snap_dir.join(format!("records-day-{d}.enc")), "x").unwrap();
        }
        save_daily_snapshot(tmp.path(), "payload");
        let count = fs::read_dir(&snap_dir).unwrap().count();
        assert_eq!(count, 14);
    }
}
