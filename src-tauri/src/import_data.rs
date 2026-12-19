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
    if dst_db.exists() {
        return ImportResult::Skipped;
    }
    match fs::symlink_metadata(&src_db) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return ImportResult::Skipped,
        Ok(meta) if meta.is_file() => {}
        _ => return rollback_db(data_dir, &src, &[], "无法读取导入数据库"),
    }
    // 导入库不能与目标目录残留的 SQLite 日志混用，即便源库没有同名日志。
    for name in [
        "alongside.db-wal",
        "alongside.db-shm",
        "alongside.db-journal",
    ] {
        if !missing(&data_dir.join(name)) {
            return rollback_db(data_dir, &src, &[], &format!("目标已存在：{name}"));
        }
    }
    if !missing(&src.join("alongside.db-journal")) {
        return rollback_db(
            data_dir,
            &src,
            &[],
            "请先在原应用中完成数据库恢复，再重新导入",
        );
    }

    // 先搬 sidecar，最后提交 db；任何失败逆序回滚，绝不启动残缺数据库。
    let db_family = ["alongside.db-wal", "alongside.db-shm", "alongside.db"];
    let mut moved: Vec<&str> = Vec::new();
    for name in db_family {
        let from = src.join(name);
        let to = data_dir.join(name);
        if name != "alongside.db" && missing(&from) {
            continue;
        }
        if !fs::symlink_metadata(&from).is_ok_and(|m| m.is_file()) || !missing(&to) {
            return rollback_db(
                data_dir,
                &src,
                &moved,
                &format!("源文件异常或目标已存在：{name}"),
            );
        }
        if let Err(e) = fs::rename(&from, &to) {
            return rollback_db(data_dir, &src, &moved, &e.to_string());
        }
        moved.push(name);
    }

    let images_dst = data_dir.join("images");

    let mut failed: usize = 0;
    let entries = match fs::read_dir(&src) {
        Ok(e) => e,
        Err(e) => {
            return rollback_db(data_dir, &src, &moved, &e.to_string());
        }
    };

    for entry in entries {
        let Ok(entry) = entry else {
            failed += 1;
            continue;
        };
        let name_os = entry.file_name();
        let name = name_os.to_string_lossy();
        if matches!(
            name.as_ref(),
            "alongside.db" | "alongside.db-wal" | "alongside.db-shm"
        ) {
            continue;
        }
        let from = entry.path();
        if name == "images" {
            if !entry.file_type().is_ok_and(|t| t.is_dir())
                || fs::create_dir_all(&images_dst).is_err()
                || !fs::symlink_metadata(&images_dst).is_ok_and(|m| m.is_dir())
            {
                failed += 1;
                continue;
            }
            let mut dir_failed = false;
            match fs::read_dir(&from) {
                Ok(imgs) => {
                    for img in imgs {
                        let Ok(img) = img else {
                            failed += 1;
                            dir_failed = true;
                            continue;
                        };
                        let target = images_dst.join(img.file_name());
                        if !missing(&target) || fs::rename(img.path(), target).is_err() {
                            failed += 1;
                            dir_failed = true;
                        }
                    }
                }
                Err(_) => {
                    failed += 1;
                    dir_failed = true;
                }
            }
            if !dir_failed && fs::remove_dir(&from).is_err() {
                failed += 1;
            }
        } else {
            let target = data_dir.join(&name_os);
            if !missing(&target) || fs::rename(&from, target).is_err() {
                failed += 1;
            }
        }
    }

    // 只删除空目录。迭代期间新增或未枚举到的文件必须保留。
    if failed == 0 && fs::remove_dir(&src).is_err() {
        failed += 1;
    }
    if failed == 0 {
        ImportResult::Imported
    } else {
        ImportResult::PartialFailure(format!(
            "有 {failed} 个文件未能搬入，已保留在 import\\，请勿删除。\n\n数据目录：{}",
            data_dir.display()
        ))
    }
}

fn missing(path: &Path) -> bool {
    matches!(fs::symlink_metadata(path), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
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

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> std::path::PathBuf {
        let root =
            std::env::temp_dir().join(format!("alongside-import-{name}-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        fs::create_dir_all(root.join("import/images")).unwrap();
        fs::write(root.join("import/alongside.db"), "new").unwrap();
        root
    }

    #[test]
    fn preserve_both_on_collision() {
        let root = fixture("collision");
        fs::create_dir(root.join("images")).unwrap();
        for name in ["images/a.png", ".alongside-token"] {
            fs::write(root.join(name), "old").unwrap();
            fs::write(root.join("import").join(name), "new").unwrap();
        }
        assert!(matches!(
            adopt_imported_data(&root),
            ImportResult::PartialFailure(_)
        ));
        for name in ["images/a.png", ".alongside-token"] {
            assert_eq!(fs::read(root.join(name)).unwrap(), b"old");
            assert_eq!(fs::read(root.join("import").join(name)).unwrap(), b"new");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stale_wal_and_failed_sidecar_leave_database_intact() {
        let root = fixture("rollback");
        fs::write(root.join("alongside.db-wal"), "old").unwrap();
        assert!(matches!(
            adopt_imported_data(&root),
            ImportResult::DbRollbackFailure(_)
        ));
        assert!(!root.join("alongside.db").exists());
        fs::remove_file(root.join("alongside.db-wal")).unwrap();
        fs::write(root.join("import/alongside.db-wal"), "wal").unwrap();
        fs::create_dir(root.join("import/alongside.db-shm")).unwrap();
        assert!(matches!(
            adopt_imported_data(&root),
            ImportResult::DbRollbackFailure(_)
        ));
        assert_eq!(
            fs::read(root.join("import/alongside.db-wal")).unwrap(),
            b"wal"
        );
        fs::remove_dir(root.join("import/alongside.db-shm")).unwrap();
        assert!(matches!(adopt_imported_data(&root), ImportResult::Imported));
        assert!(!root.join("import").exists());
        fs::remove_dir_all(root).unwrap();
    }
}
