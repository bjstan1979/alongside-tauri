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
db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session TEXT NOT NULL,            -- 会话标识（笔记标题变化或"翻篇"时开启新会话）
    role TEXT NOT NULL,               -- user | assistant | tool | system_note
    quote TEXT,
    text TEXT NOT NULL DEFAULT '',
    meta TEXT,
    turn_id TEXT,
    request_id TEXT,
    tool_call_id TEXT,
    tool_name TEXT,
    tool_calls_json TEXT,
    status TEXT,
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
  );
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user TEXT NOT NULL DEFAULT 'owner',
    level TEXT NOT NULL,              -- REQ | RES | ERR | INFO
    tag TEXT NOT NULL,
    detail TEXT,
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
  );
  CREATE TABLE IF NOT EXISTS state (
    key TEXT PRIMARY KEY,
    value TEXT
  );
  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    note_uid TEXT,
    session TEXT NOT NULL,              -- 与对话的 session 一一对应
    title TEXT NOT NULL,
    content_md TEXT NOT NULL,           -- Markdown 全文
    content_html TEXT,                  -- 工作区 HTML（恢复用）
    words INTEGER DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_notes_session ON notes(session, id);
  CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session, id);
  CREATE TABLE IF NOT EXISTS note_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user TEXT NOT NULL,
    note_uid TEXT NOT NULL,
    seq INTEGER NOT NULL,              -- 每篇笔记内自增（写入时原子分配）
    origin TEXT NOT NULL,              -- user | agent | system（归因铁律：未分类不入账）
    actor TEXT NOT NULL,               -- 你 | 并肩 | 系统
    turn_id TEXT,                      -- agent 修订绑定的回合（messages 外键，对话关联）
    request_id TEXT,
    tool_name TEXT,
    summary TEXT,                      -- 人读摘要：操作描述 / 系统原因
    content_md TEXT NOT NULL,          -- 全量快照（MediaWiki 范式，diff 现算）
    content_len INTEGER,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    UNIQUE(user, note_uid, seq)
  );
  CREATE INDEX IF NOT EXISTS idx_rev_note ON note_revisions(user, note_uid, seq);
  CREATE TABLE IF NOT EXISTS memories (
    user TEXT PRIMARY KEY,              -- 每用户一条跨会话长期记忆（与笔记/对话同库同备份）
    content TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS companion_profiles (
    user TEXT NOT NULL,
    note_uid TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    persona TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(user, note_uid)
  );
  CREATE TABLE IF NOT EXISTS companion_memories (
    user TEXT NOT NULL,
    note_uid TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY(user, note_uid)
  );
  CREATE TABLE IF NOT EXISTS note_agreements (
    user TEXT NOT NULL,
    note_uid TEXT NOT NULL,
    audience TEXT NOT NULL DEFAULT '',
    intent TEXT NOT NULL DEFAULT '',
    preserve TEXT NOT NULL DEFAULT '',
    next_step TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY(user, note_uid)
  );
`);
// Additive intent migration: retain all prior agreement fields verbatim.
for(const name of ['writing_now','writing_intent','companion_role']){
  try{ db.exec(`ALTER TABLE note_agreements ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`); }
  catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
}
/* 增量迁移：旧数据库保留原消息，新字段用于标准工具回合。 */
for(const [name, type] of [
  ["turn_id","TEXT"], ["request_id","TEXT"], ["tool_call_id","TEXT"],
  ["tool_name","TEXT"], ["tool_calls_json","TEXT"], ["status","TEXT"], ["client_id","TEXT"],
]){
  try{ db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${type}`); }catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
}
try{ db.exec('ALTER TABLE notes ADD COLUMN version INTEGER NOT NULL DEFAULT 1'); }
catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
try{ db.exec('ALTER TABLE notes ADD COLUMN updated_at TEXT'); }
catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
db.exec("UPDATE notes SET updated_at=coalesce(updated_at,created_at,datetime('now','localtime')) WHERE updated_at IS NULL");
db.exec('CREATE INDEX IF NOT EXISTS idx_messages_turn ON messages(session, turn_id, id)');
// Additive migration: legacy rows stay untouched until the next editor save.
for(const table of ['notes', 'note_revisions']){
  try{ db.exec(`ALTER TABLE ${table} ADD COLUMN content_json TEXT`); }
  catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
}
try{ db.exec(`ALTER TABLE note_revisions ADD COLUMN blocks_json TEXT`); }   // 块级变更绑定（一期半）
catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
for(const [name,type] of [["session","TEXT"],["source_message_id","INTEGER"],["restored_from","INTEGER"]]){
  try{ db.exec(`ALTER TABLE note_revisions ADD COLUMN ${name} ${type}`); }
  catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
}
try{ db.exec(`ALTER TABLE note_revisions ADD COLUMN turn_id TEXT`); }
catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
db.exec('CREATE INDEX IF NOT EXISTS idx_rev_turn ON note_revisions(user, turn_id)');
try{ db.exec(`ALTER TABLE notes ADD COLUMN note_uid TEXT`); }
catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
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

db.exec(`CREATE TABLE IF NOT EXISTS model_configs (
  user TEXT PRIMARY KEY, config TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

/* ---- 多用户数据迁移：老数据全部归 owner ---- */
db.exec(`CREATE TABLE IF NOT EXISTS users (
  token TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime'))
)`);
// Stable management identity survives token rotation and database VACUUM.
for(const column of ["member_id TEXT", "disabled INTEGER NOT NULL DEFAULT 0", "version INTEGER NOT NULL DEFAULT 1", "token_sealed TEXT", "token_algo TEXT NOT NULL DEFAULT 'plain'"]){
  try{ db.exec(`ALTER TABLE users ADD COLUMN ${column}`); }catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
}
for(const row of db.prepare("SELECT rowid FROM users WHERE member_id IS NULL").all()){
  db.prepare("UPDATE users SET member_id=? WHERE rowid=?").run(crypto.randomUUID(), row.rowid);
}
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_member_id ON users(member_id)");
for(const tbl of ["notes", "messages", "events"]){
  try{ db.exec(`ALTER TABLE ${tbl} ADD COLUMN user TEXT`); }catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
}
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
  CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_uid ON notes(note_uid);
  CREATE INDEX IF NOT EXISTS idx_notes_user_title ON notes(user, title, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_notes_user_session ON notes(user, session, id);
  CREATE TRIGGER IF NOT EXISTS notes_note_uid_immutable
    BEFORE UPDATE OF note_uid ON notes
    WHEN OLD.note_uid IS NOT NEW.note_uid
    BEGIN SELECT RAISE(ABORT, 'note_uid is immutable'); END;
`);
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_messages_user_session ON messages(user, session, id);
  CREATE INDEX IF NOT EXISTS idx_events_user_id ON events(user, id DESC);
  DROP INDEX IF EXISTS idx_notes_session;
  DROP INDEX IF EXISTS idx_messages_session;
`);
db.exec(`INSERT INTO state (key, value) SELECT 'cur_session_owner', value FROM state WHERE key='current_session'
  AND NOT EXISTS (SELECT 1 FROM state WHERE key='cur_session_owner')`);

/* 陪伴人格从用户级迁到笔记级：旧全局名字/语气展开为每篇现存笔记的独立副本。
   This runs only after notes.user and note_uid have both been established. */
try{
  const ddl=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='companion_profiles'").get();
  if(ddl && /user\s+TEXT\s+PRIMARY\s+KEY/i.test(ddl.sql)){
    db.exec('BEGIN');
    try{
      db.exec('DROP TABLE IF EXISTS companion_profiles_note');
      db.exec(`CREATE TABLE companion_profiles_note(user TEXT NOT NULL, note_uid TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '', persona TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY(user, note_uid))`);
      db.exec(`INSERT INTO companion_profiles_note SELECT n.user,n.note_uid,p.name,p.persona,1
        FROM companion_profiles p JOIN notes n ON n.user=p.user AND n.note_uid IS NOT NULL`);
      db.exec('DROP TABLE companion_profiles');
      db.exec('ALTER TABLE companion_profiles_note RENAME TO companion_profiles');
      db.exec('COMMIT');
    }catch(e){ db.exec('ROLLBACK'); throw e; }
    log('陪伴人格已按笔记迁移：每篇笔记获得独立的名字与语气副本');
  }
}catch(e){ log('陪伴人格迁移失败:',e.message); throw e; }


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
  const out = [["owner", path.join(ROOT, "memory.md")]];
  for(const f of fs.readdirSync(ROOT)){
    const m = /^memory-(.+)\.md$/.exec(f);
    if(m && m[1].toLowerCase() !== "owner") out.push([m[1], path.join(ROOT, f)]);   // 名为 owner 的子用户已吊销，其遗留文件跳过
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

db.exec('CREATE TABLE IF NOT EXISTS image_owners(name TEXT PRIMARY KEY,user TEXT NOT NULL)');
// One-time legacy attribution, only when existing records identify exactly one
// owner. Unknown/ambiguous files stay private; do not trust future URL mentions.
db.exec('CREATE TABLE IF NOT EXISTS image_migrations(version INTEGER PRIMARY KEY)');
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
