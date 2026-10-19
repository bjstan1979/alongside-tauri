'use strict';
// 由 alongside-bridge.js 拆分而来（2026-10-08，项目评估 P2-9 唯一遗留结构项）。
// 行为与拆分前逐行等价；归属调整说明见各模块头注释与主文件。
/* 桥接数据库打开、建表、全部增量迁移与就绪检查（schema 唯一归属地）。
   迁移 SQL 曾占主文件近三成，是历轮审查反复跳过的盲区；独立成模块后可被完整审查。
   迁移步骤的注释与顺序保持原样——迁移顺序本身是数据契约，勿重排。 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");
const { ensureSchema, migrateLegacyCompanionProfiles } = require('./alongside-db-schema.js');
const { createMigrationLedger } = require('./alongside-migrations.js');

const CURRENT_SCHEMA_VERSION = 1;
const nowMs = () => Number(process.hrtime.bigint()) / 1e6;
module.exports = function openBridgeDatabase({ DB_PATH, DATA, ROOT, IMG_DIR, noteUid, ensureBookshelves, ensureBookshelfSessions, normalizeBookshelfTitles, log }){
const startedAt=nowMs();
const phase=(name,began)=>log(`[startup] schema.${name} ${Math.round(nowMs()-began)}ms`);
const dbStarted=nowMs();
const db = new DatabaseSync(DB_PATH);
phase('open',dbStarted);
const existingSchemaVersion = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
if(existingSchemaVersion > CURRENT_SCHEMA_VERSION){ db.close(); throw new Error(`数据库架构版本 ${existingSchemaVersion} 高于当前支持版本 ${CURRENT_SCHEMA_VERSION}`); }
// The database now holds provider API keys as well as member access tokens.
db.exec("PRAGMA journal_mode = WAL;");
// SQLite creates WAL/SHM lazily when WAL mode is enabled. Re-apply the
// private-file mode after enabling it so a fresh database never exposes keys.
if(process.platform!=='win32')for(const file of [DB_PATH,DB_PATH+'-wal',DB_PATH+'-shm']){
  try{ fs.chmodSync(file,0o600); }catch(e){ if(e.code!=='ENOENT')throw e; }
}
// WAL + NORMAL preserves consistency, but power loss/OS crash may roll back
// multiple acknowledged transactions since the last WAL sync (not just one).
// Normal process crashes retain commits. This trades power-loss durability for
// lower autosave/message latency; FULL is required for per-commit durability.
db.exec("PRAGMA synchronous = NORMAL;");
db.exec("PRAGMA busy_timeout = 3000;");   // 外部进程（sqlite3 CLI 等）同写时等待而非立即 SQLITE_BUSY
/* 所有建表/加列语句集中在 alongside-db-schema.js；本文件只保留数据迁移。 */
ensureSchema(db);
const migrations=createMigrationLedger(db,{log});
migrations.run('core-identity',1,()=>{
  db.exec("UPDATE notes SET updated_at=coalesce(updated_at,created_at,datetime('now','localtime')) WHERE updated_at IS NULL");
  /* note_uid 是笔记不可变身份；旧库逐行回填，不按标题去重、也不删除任何历史记录。 */
  const identityStarted=nowMs();
  db.exec("DROP TRIGGER IF EXISTS notes_note_uid_immutable");
  const missingNoteUids = db.prepare("SELECT id, created_at FROM notes WHERE note_uid IS NULL OR note_uid='' ORDER BY id").all();
  const fillNoteUid = db.prepare("UPDATE notes SET note_uid=? WHERE id=?");
  for(const row of missingNoteUids){
    let uid;
    do{ uid = noteUid(row.created_at); }while(db.prepare("SELECT 1 FROM notes WHERE note_uid=?").get(uid));
    fillNoteUid.run(uid, row.id);
  }
  phase(`identity-backfill rows=${missingNoteUids.length}`,identityStarted);
  /* 若某个早期实验库曾写入重复非空 UID，保留首行身份并给其余行重新编号；内容一行不删。
     旧 UID 无法告诉我们关联行原属于哪一篇，因此把关联数据复制到新 UID，
     保留两篇的可访问性（而不是让它们变成孤儿），并在同一事务中完成。 */
  const duplicateUids = db.prepare("SELECT note_uid FROM notes WHERE note_uid IS NOT NULL AND note_uid<>'' GROUP BY note_uid HAVING count(*)>1").all();
  db.exec('BEGIN');
  try{
    for(const group of duplicateUids){
      const rows = db.prepare("SELECT id, created_at FROM notes WHERE note_uid=? ORDER BY id").all(group.note_uid);
      for(const row of rows.slice(1)){
        let uid;
        do{ uid = noteUid(row.created_at); }while(db.prepare("SELECT 1 FROM notes WHERE note_uid=?").get(uid));
        for(const table of ['companion_profiles','note_revisions','companion_memories','note_agreements','note_pages']){
          const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
          if(!exists)continue;
          const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name).filter(c=>c!=='id');
          if(!columns.includes('note_uid'))continue;
          const select = columns.map(c=>c==='note_uid'?'?':`"${c}"`).join(',');
          db.prepare(`INSERT OR IGNORE INTO "${table}" ("${columns.join('","')}") SELECT ${select} FROM "${table}" WHERE note_uid=?`).run(uid,group.note_uid);
        }
        fillNoteUid.run(uid, row.id);
      }
    }
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  db.exec(`
  `);
  /* 旧版全局 (session,title) 索引不能在多用户库上重建，否则同名笔记会跨租户冲突。
     统一在 user 字段迁移完成后建立用户级唯一索引。 */
  db.exec(`DROP INDEX IF EXISTS idx_events_id; DROP INDEX IF EXISTS idx_notes_session_title;`);   // 冗余：rowid 主键已覆盖同一查询路径

  /* ---- 多用户数据迁移：老数据全部归 owner ---- */
  for(const row of db.prepare("SELECT rowid FROM users WHERE member_id IS NULL").all()){
    db.prepare("UPDATE users SET member_id=? WHERE rowid=?").run(crypto.randomUUID(), row.rowid);
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_member_id ON users(member_id)");
  db.exec(`
    UPDATE notes SET user='owner' WHERE user IS NULL;
    UPDATE messages SET user='owner' WHERE user IS NULL;
    UPDATE events SET user='owner' WHERE user IS NULL;
    DROP INDEX IF EXISTS idx_users_name_nocase;
    CREATE INDEX IF NOT EXISTS idx_users_name_nocase ON users(name COLLATE NOCASE);
  `);
  db.exec(`
    DROP INDEX IF EXISTS idx_notes_session_title;
    DROP INDEX IF EXISTS idx_notes_user_session_title;
    DROP INDEX IF EXISTS idx_notes_session;
    DROP INDEX IF EXISTS idx_messages_session;
  `);
  /* 唯一身份索引与不可变触发器必须在重复 UID 收敛之后建立。 */
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_uid ON notes(note_uid);
    CREATE TRIGGER IF NOT EXISTS notes_note_uid_immutable
      BEFORE UPDATE OF note_uid ON notes
      WHEN OLD.note_uid IS NOT NEW.note_uid
      BEGIN SELECT RAISE(ABORT, 'note_uid is immutable'); END;
  `);
});
db.exec(`INSERT INTO state (key, value) SELECT 'cur_session_owner', value FROM state WHERE key='current_session'
  AND NOT EXISTS (SELECT 1 FROM state WHERE key='cur_session_owner')`);

/* 陪伴人格从用户级迁到笔记级：旧全局名字/语气展开为每篇现存笔记的独立副本。
   This runs only after notes.user and note_uid have both been established. */
try{ migrateLegacyCompanionProfiles(db,log); }
catch(e){ log('陪伴人格迁移失败:',e.message); throw e; }


/* Bookshelf migration is additive: legacy note-level companion data stays in
   place as a rollback/migration witness, while live identity resolves through
   notes.bookshelf_uid. Each legacy note first becomes its own shelf so startup
   never guesses which different notes shared a role. */
const shelvesStarted=nowMs();
ensureBookshelves(db,log);
ensureBookshelfSessions(db,log);
normalizeBookshelfTitles(db,log);
phase('bookshelves',shelvesStarted);

/* ---- 长期记忆旧文件迁移：早期版本存为项目目录文件（memory.md / memory-<user>.md），
       目录一旦重 clone 即丢失。改存库后启动时按文件名自描述一次性导入对应用户；
       导入后原文件改名 .migrated 留作本机备份（含个人信息，不入 git）。
       库中已有该用户记忆则跳过——数据库自此为唯一权威，文件形态退役。 ---- */
for(const [memUser, memFile] of (() => {
  /* 旧版文件与代码同目录（当年没有 DATA 分离）；桌面版把数据挪到 DATA 后，
     兼容两边都查——ROOT 优先（老部署/回归夹具语义），其次 DATA。 */
  const legacyDirs = [...new Set([ROOT, DATA])];
  const out = [];
  for(const dir of legacyDirs){
    if(out.some(([, f]) => f === path.join(dir, "memory.md"))) continue;
    out.push(["owner", path.join(dir, "memory.md")]);
    for(const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []){
      const m = /^memory-(.+)\.md$/.exec(f);
      if(m && m[1].toLowerCase() !== "owner") out.push([m[1], path.join(dir, f)]);   // 名为 owner 的子用户已吊销，其遗留文件跳过
    }
  }
  return out;
})()){
  let legacy = null;
  try{ legacy = fs.readFileSync(memFile, "utf8"); }catch(e){ if(e.code !== "ENOENT") throw e; }
  if(legacy === null || db.prepare("SELECT 1 FROM memories WHERE user = ?").get(memUser)) continue;
  if(legacy.trim()) db.prepare("INSERT OR REPLACE INTO memories (user, content) VALUES (?, ?)").run(memUser, legacy);
  fs.renameSync(memFile, memFile + ".migrated");
  log("长期记忆迁移入库:", memUser, "(" + legacy.length + " 字符)");
}


// One-time legacy attribution, only when existing records identify exactly one
// owner. Unknown/ambiguous files stay private; do not trust future URL mentions.

  if(!db.prepare('SELECT 1 FROM image_migrations WHERE version=1').get()){
    db.exec('BEGIN');
    try{
      for(const name of fs.existsSync(IMG_DIR)?fs.readdirSync(IMG_DIR):[]){
        if(!/^img-[A-Za-z0-9._-]+$/.test(name))continue;
        const owners=new Set();
        for(const [table,cols] of [['notes',['content_md','content_html','content_json']],['note_revisions',['content_md','content_json']],['messages',['text']]]){
          for(const row of db.prepare('SELECT DISTINCT user FROM '+table+' WHERE '+cols.map(c=>"instr(coalesce("+c+",''),?)>0").join(' OR ')).all(...cols.map(()=>'/images/'+name)))owners.add(row.user);
        }
        if(owners.size===1)db.prepare('INSERT OR IGNORE INTO image_owners VALUES(?,?)').run(name,[...owners][0]);
        else log('历史图片归属不明确，保持私有:',name);
      }
      db.prepare('INSERT INTO image_migrations VALUES(1)').run();db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
phase('total',startedAt);
log("数据库就绪:", DB_PATH, "schema=" + CURRENT_SCHEMA_VERSION);
  return db;
};
