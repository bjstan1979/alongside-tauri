//! 一次性迁移：把用户手工放进 <data_dir>/import/ 的旧数据（alongside.db/-wal/-shm、
//! .alongside-token、images/）收编进数据目录根。仅在数据目录还没有数据库时执行，且只移动不删除。
use std::fs;
use std::path::Path;

pub enum ImportResult {
    Skipped,
    Imported,
    PartialFailure(String),
    DbRollbackFailure(String),
}

pub fn adopt_imported_data(data_dir: &Path) -> ImportResult {
    let src = data_dir.join("import");
    let src_db = src.join("alongside.db");
    let dst_db = data_dir.join("alongside.db");
    if !src_db.exists() || dst_db.exists() {
        return ImportResult::Skipped;
    }

    // 先确认 import 目录可读，避免搬走 db 后因 read_dir 失败留下半成品目录。
    if fs::read_dir(&src).is_err() {
        return ImportResult::PartialFailure(format!(
            "未能读取 import 目录，已保留原样。\n\n数据目录：{}",
            data_dir.display()
        ));
    }

    // 先搬 sidecar，最后提交 db；任何失败逆序回滚，绝不启动残缺数据库。
    let db_family = ["alongside.db-wal", "alongside.db-shm", "alongside.db"];
    let mut moved: Vec<&str> = Vec::new();
    for name in db_family {
        let from = src.join(name);
        let to = data_dir.join(name);
        if !from.exists() {
            continue;
        }
        if to.exists() {
            return rollback_db(data_dir, &src, &moved, &format!("目标已存在：{name}"));
        }
        if let Err(e) = fs::rename(&from, &to) {
            return rollback_db(data_dir, &src, &moved, &e.to_string());
        }
        moved.push(name);
    }

    let images_dst = data_dir.join("images");
    let _ = fs::create_dir_all(&images_dst);

    let mut failed: usize = 0;
    let entries = match fs::read_dir(&src) {
        Ok(e) => e,
        Err(e) => {
            return rollback_db(data_dir, &src, &moved, &e.to_string());
        }
    };

    for entry in entries.flatten() {
        let name_os = entry.file_name();
        let name = name_os.to_string_lossy();
        if matches!(name.as_ref(), "alongside.db" | "alongside.db-wal" | "alongside.db-shm") {
            continue;
        }
        let from = entry.path();
        if name == "images" && from.is_dir() {
            match fs::read_dir(&from) {
                Ok(imgs) => {
                    for img in imgs.flatten() {
                        let target = images_dst.join(img.file_name());
                        if fs::rename(img.path(), target).is_err() {
                            failed += 1;
                        }
                    }
                }
                Err(_) => failed += 1,
            }
        } else {
            let target = data_dir.join(&name_os);
            if fs::rename(&from, target).is_err() {
                failed += 1;
            }
        }
    }

    if failed == 0 {
        let _ = fs::remove_dir_all(&src);
        ImportResult::Imported
    } else {
        ImportResult::PartialFailure(format!(
            "有 {failed} 个文件未能搬入，已保留在 import\\，请勿删除。\n\n数据目录：{}",
            data_dir.display()
        ))
    }
}

fn rollback_db(data_dir: &Path, src: &Path, moved: &[&str], err_msg: &str) -> ImportResult {
    let mut rollback_err: Option<String> = None;
    for name in moved.iter().rev() {
        if let Err(e) = fs::rename(data_dir.join(name), src.join(name)) {
            rollback_err = Some(e.to_string());
        }
    }
    let detail = match rollback_err {
        Some(re) => format!("数据库导入未完成，部分文件无法回滚；请保留 import 并手工恢复：{re}"),
        None => format!("数据库导入未完成，已回滚，请重试：{err_msg}"),
    };
    ImportResult::DbRollbackFailure(format!(
        "数据库未能搬入，已保留在 import\\，请勿删除。\n\n{detail}\n\n数据目录：{}",
        data_dir.display()
    ))
}
