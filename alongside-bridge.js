#!/usr/bin/env node
/* 并肩 · 本地桥接服务（含 SQLite 数据库）
   职责：
   1. 静态托管 alongside-notes.html（含 /images/ 下落盘图片）
   2. 通过 Google Antigravity OAuth 生成图片（gemini-3.1-flash-image）
   3. tvly CLI 网络搜索与网页提取
   4. SQLite 数据库：完整对话历史 + 笔记 + 运行日志（代替浏览器 localStorage）
   用法：node alongside-bridge.js [端口]   （默认 8787；被占用时自动顺延 8788、8789…）
   浏览器打开 http://localhost:8787/alongside-notes.html
   数据库文件：同目录 alongside.db，可直接用 sqlite3 命令查看 */
"use strict";
const DocumentCodec = require('./alongside-core.js');
const {installReferences} = require('./alongside-references.js');
const {installTasks} = require('./alongside-tasks.js');
const {installFerment} = require('./alongside-ferment.js');
const {installEmbed} = require('./alongside-embed.js');
const {installMCP} = require('./alongside-mcp.js');
const {installSkills}=require('./alongside-skills.js');
const {installProtection} = require('./alongside-protection.js');
const {installMigrate, adoptPending} = require('./alongside-migrate.js');
const {installContext} = require('./alongside-context-store.js');
const {ensureBookshelves,ensureBookshelfSessions,normalizeBookshelfTitles,installBookshelves,createBookshelfUid,createSessionId,recordShelfSession,shelfSession,ICONS} = require('./alongside-bookshelves.js');
const {createAntigravity,ProviderError,thinkingEfforts} = require('./alongside-antigravity.js');
const http = require("http");
const https = require("https");
const tls = require("tls");
const zlib = require("zlib");
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");
const {createPages}=require('./alongside-pages.js');

const PORT = parseInt(process.argv[2]) || 8787;
const HOST = process.env.ALONGSIDE_HOST || "0.0.0.0";
const ROOT = __dirname;
/* 数据目录与程序目录分离（桌面版打包用）：设置 ALONGSIDE_DATA_DIR 后，数据库/令牌/图片
   等运行期数据写入该目录（可位于 %APPDATA%），程序目录保持只读；未设置时行为与旧版完全
   一致（数据与代码同目录），systemd 等既有部署不受影响。 */
const DATA = process.env.ALONGSIDE_DATA_DIR ? path.resolve(process.env.ALONGSIDE_DATA_DIR) : ROOT;
/* 实例身份：多实例并存（桌面版+WSL 服务）时供扩展 popup 显示“将存入哪边”的库。
   ALONGSIDE_DATA_DIR 仅桌面版 server-runner 注入 → 以它为桌面版默认名；
   显式 ALONGSIDE_INSTANCE_NAME 优先，两者都无（裸 node/systemd）默认“WSL 版”。 */
const INSTANCE_NAME = (process.env.ALONGSIDE_INSTANCE_NAME || (process.env.ALONGSIDE_DATA_DIR ? '桌面版' : 'WSL 版')).slice(0, 30);
if(DATA !== ROOT){ try{ fs.mkdirSync(DATA,{recursive:true}); }catch(e){} }
/* 临时目录副本孤儿自杀：回归测试把桥搭贝到 os.tmpdir() 下运行，当测试进程被外部
   timeout/SIGTERM 杀死时（finally 不执行），子进程会作为孤儿无限存活。检测到父进程
   已死亡（PPID 变为 1）即自退。生产副本在仓库/安装目录，不受影响。轮询间隔 30s，
   孤儿最多多活半分钟。 */
if(ROOT.startsWith(os.tmpdir()) && process.ppid === 1){
  console.error('[bridge] 临时副本检测到父进程已退出，自杀退出（回归测试进程被外部杀死的孤儿）');
  process.exit(0);
}
if(ROOT.startsWith(os.tmpdir())){
  setInterval(()=>{ if(process.ppid === 1){ console.error('[bridge] 临时副本父进程已退出，自动退出'); process.exit(0); } },30000).unref();
}
// Validate TLS before opening the database or any listener. A partial/broken
// configuration must never silently fall back to an HTTP-only deployment.
const TLS_KEY = process.env.ALONGSIDE_TLS_KEY;
const TLS_CERT = process.env.ALONGSIDE_TLS_CERT;
const HTTP_DISABLED = process.env.ALONGSIDE_HTTP_DISABLED === '1';
let tlsOptions = null;
let httpsPort = null;
try{
  if(TLS_KEY || TLS_CERT){
    if(!TLS_KEY || !TLS_CERT) throw new Error('ALONGSIDE_TLS_KEY and ALONGSIDE_TLS_CERT must be set together');
    const portValue = process.env.ALONGSIDE_HTTPS_PORT || '8443';
    if(!/^\d+$/.test(portValue) || Number(portValue) < 1 || Number(portValue) > 65535)
      throw new Error('ALONGSIDE_HTTPS_PORT must be an integer from 1 to 65535');
    httpsPort = Number(portValue);
    if(!HTTP_DISABLED && httpsPort === PORT) throw new Error('HTTP and HTTPS must use different ports');
    tlsOptions = { key:fs.readFileSync(path.resolve(ROOT, TLS_KEY)), cert:fs.readFileSync(path.resolve(ROOT, TLS_CERT)), minVersion:'TLSv1.2' };
    tls.createSecureContext(tlsOptions);
  }else if(HTTP_DISABLED || process.env.ALONGSIDE_HTTPS_PORT){
    throw new Error('HTTPS requires ALONGSIDE_TLS_KEY and ALONGSIDE_TLS_CERT');
  }
}catch(err){
  console.error('HTTPS configuration error:', err.message);
  process.exit(1);
}
const antigravity = createAntigravity({root:DATA});
const DB_PATH = path.join(DATA, "alongside.db");
const IMG_DIR = path.join(DATA, "images");
function noteUid(dateValue){
  const d = dateValue ? new Date(String(dateValue).replace(" ", "T")) : new Date();
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  const p = n => String(n).padStart(2, "0");
  const stamp = safe.getFullYear() + p(safe.getMonth()+1) + p(safe.getDate()) + "-" +
    p(safe.getHours()) + p(safe.getMinutes()) + p(safe.getSeconds());
  return "n-" + stamp + "-" + crypto.randomBytes(4).toString("hex");
}

/* ---------- 访问令牌 ----------
   首次启动自动生成并保存 .alongside-token（0600），环境变量 ALONGSIDE_TOKEN 可覆盖。
   所有 /api/* 请求需带 X-Alongside-Token 头（或 ?token= 查询参数，供 sendBeacon 等
   无法设头的场景）。页面/字体公开；图片使用独立归属与 HttpOnly 图片凭据。 */
const TOKEN_PATH = path.join(DATA, ".alongside-token");
let TOKEN_FRESH = false;   /* 本次启动是否新生成了令牌（首次启动时才在终端全量展示） */
function loadOrCreateToken(){
  if(process.env.ALONGSIDE_TOKEN) return String(process.env.ALONGSIDE_TOKEN);
  try{
    const t = fs.readFileSync(TOKEN_PATH, "utf8").trim();
    if(t){
      /* 旧版本或手工创建的 token 可能继承过宽权限；启动时也要收紧已有凭据。 */
      try{ fs.chmodSync(TOKEN_PATH, 0o600); }catch(e){}
      return t;
    }
  }catch(e){}
  const t = crypto.randomBytes(16).toString("hex");
  fs.writeFileSync(TOKEN_PATH, t + "\n", { mode: 0o600 });
  try{ fs.chmodSync(TOKEN_PATH, 0o600); }catch(e){}
  TOKEN_FRESH = true;
  return t;
}
const BRIDGE_TOKEN = loadOrCreateToken();
/* ---- 多用户：主令牌（.alongside-token/env）为 owner；其它用户令牌存 users 表，数据按用户隔离 ---- */
function tokenEqual(a, b){
  const aa = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function authUser(req, u){
  const given = String(req.headers["x-alongside-token"] || u.searchParams.get("token") || "");
  if(tokenEqual(given, BRIDGE_TOKEN)) return "owner";
  /* 成员令牌同样 timing-safe：成员表很小，取回内存逐项比较，不因前缀不同提前终止。
     历史版本曾允许创建名为 owner 的子用户；此类令牌一律吊销，避免继承主用户权限与数据。 */
  for(const row of db.prepare("SELECT name, token FROM users WHERE disabled=0").all())
    if(tokenEqual(given, row.token) && String(row.name).toLowerCase() !== "owner") return row.name;
  return null;
}
const imageSignature = value => crypto.createHmac('sha256',BRIDGE_TOKEN).update('image-only:'+value).digest('base64url');
const imageCookieName = req => req.socket.encrypted?'alongside_image_s':'alongside_image_h';
function issueImageCookie(req,res,user){
  const token=user==='owner'?BRIDGE_TOKEN:db.prepare('SELECT token FROM users WHERE name=? AND disabled=0').get(user)?.token;
  if(!token)return;
  const data=Buffer.from(JSON.stringify({user,credential:imageSignature(token),expires:Date.now()+12*3600000})).toString('base64url');
  res.setHeader('Set-Cookie',imageCookieName(req)+'='+data+'.'+imageSignature(data)+'; Path=/images/; HttpOnly; SameSite=Strict; Max-Age=43200'+(req.socket.encrypted?'; Secure':''));
}
function imageUser(req,u){
  if(req.headers['x-alongside-token']||u.searchParams.has('token'))return authUser(req,u);
  try{
    const entry=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(imageCookieName(req)+'='));
    const [data,sig]=entry.slice(entry.indexOf('=')+1).split('.');
    if(!tokenEqual(sig,imageSignature(data)))return null;
    const c=JSON.parse(Buffer.from(data,'base64url').toString());if(!Number.isFinite(c.expires)||c.expires<Date.now())return null;
    const token=c.user==='owner'?BRIDGE_TOKEN:db.prepare("SELECT token FROM users WHERE name=? AND disabled=0 AND lower(name)<>'owner'").get(c.user)?.token;
    return token&&tokenEqual(c.credential,imageSignature(token))?c.user:null;
  }catch{return null;}
}

function log(...a){ console.log(new Date().toLocaleTimeString("zh-CN", {hour12:false}), ...a); }

/* ---------- 数据库 ---------- */
/* 迁移包收编必须在打开数据库之前：校验 .migrate-pending 整包，旧库先备份，再落位 */
adoptPending(DATA, log);
const db = new DatabaseSync(DB_PATH);
// The database now holds provider API keys as well as member access tokens.
if(process.platform!=='win32')for(const file of [DB_PATH,DB_PATH+'-wal',DB_PATH+'-shm']){
  if(fs.existsSync(file))fs.chmodSync(file,0o600);
}
db.exec("PRAGMA journal_mode = WAL;");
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
  CREATE INDEX IF NOT EXISTS idx_rev_turn ON note_revisions(user, turn_id);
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
/* 陪伴人格从用户级迁到笔记级：旧全局名字/语气展开为每篇现存笔记的独立副本，
   此后各笔记互不影响；新笔记从默认「并肩」开始。 */
try{
  const ddl=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='companion_profiles'").get();
  if(ddl && /user\s+TEXT\s+PRIMARY\s+KEY/i.test(ddl.sql)){
    db.exec(`CREATE TABLE companion_profiles_note(user TEXT NOT NULL, note_uid TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '', persona TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY(user, note_uid))`);
    db.exec(`INSERT INTO companion_profiles_note SELECT n.user,n.note_uid,p.name,p.persona,1
      FROM companion_profiles p JOIN notes n ON n.user=p.user`);
    db.exec('DROP TABLE companion_profiles');
    db.exec('ALTER TABLE companion_profiles_note RENAME TO companion_profiles');
    log('陪伴人格已按笔记迁移：每篇笔记获得独立的名字与语气副本');
  }
}catch(e){ /* 新库建表已是笔记级结构；迁移失败不阻塞启动，旧表保持可用 */ }
/* 增量迁移：旧数据库保留原消息，新字段用于标准工具回合。 */
for(const [name, type] of [
  ["turn_id","TEXT"], ["request_id","TEXT"], ["tool_call_id","TEXT"],
  ["tool_name","TEXT"], ["tool_calls_json","TEXT"], ["status","TEXT"], ["client_id","TEXT"],
]){
  try{ db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${type}`); }catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
}
try{ db.exec(`ALTER TABLE notes ADD COLUMN version INTEGER NOT NULL DEFAULT 1`); }
catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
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
try{ db.exec(`ALTER TABLE notes ADD COLUMN note_uid TEXT`); }
catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
/* note_uid 是笔记不可变身份；旧库逐行回填，不按标题去重、也不删除任何历史记录。 */
db.exec("DROP TRIGGER IF EXISTS notes_note_uid_immutable");
const missingNoteUids = db.prepare("SELECT id, created_at FROM notes WHERE note_uid IS NULL OR note_uid='' ORDER BY id").all();
const fillNoteUid = db.prepare("UPDATE notes SET note_uid=? WHERE id=?");
for(const row of missingNoteUids){
  let uid;
  do{ uid = noteUid(row.created_at); }while(db.prepare("SELECT 1 FROM notes WHERE note_uid=?").get(uid));
  fillNoteUid.run(uid, row.id);
}
/* 若某个早期实验库曾写入重复非空 UID，保留首行身份并给其余行重新编号；内容一行不删。 */
const duplicateUids = db.prepare("SELECT note_uid FROM notes WHERE note_uid IS NOT NULL AND note_uid<>'' GROUP BY note_uid HAVING count(*)>1").all();
for(const group of duplicateUids){
  const rows = db.prepare("SELECT id, created_at FROM notes WHERE note_uid=? ORDER BY id").all(group.note_uid);
  for(const row of rows.slice(1)){
    let uid;
    do{ uid = noteUid(row.created_at); }while(db.prepare("SELECT 1 FROM notes WHERE note_uid=?").get(uid));
    fillNoteUid.run(uid, row.id);
  }
}
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_messages_turn ON messages(session, turn_id, id);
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
for(const column of ["member_id TEXT", "disabled INTEGER NOT NULL DEFAULT 0", "version INTEGER NOT NULL DEFAULT 1"]){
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

/* Bookshelf migration is additive: legacy note-level companion data stays in
   place as a rollback/migration witness, while live identity resolves through
   notes.bookshelf_uid. Each legacy note first becomes its own shelf so startup
   never guesses which different notes shared a role. */
ensureBookshelves(db,log);
ensureBookshelfSessions(db,log);
normalizeBookshelfTitles(db,log);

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
log("数据库就绪:", DB_PATH);

class HttpError extends Error {
  constructor(status, message, fields){ super(message); this.status = status; if(fields) Object.assign(this, fields); }
}
/* CAS 未命中的内部标记：必须在事务回滚后才升级成带 version 的 409。 */
const CAS_MISS = Symbol('cas-miss');
/* H3：请求体读取的两道时间上限。
   BODY_DEADLINE_MS 为 0 时按 body 上限等比推算（见 readBody）：/api/upload_image
   允许到 140MB，固定时限会打断慢速但合法的上传，限速与超时都与合法大包冲突。
   BODY_IDLE_MS 独立于总时限，专抓“发了一个字节就挂住”的最恶劣慢速连接。 */
const BODY_DEADLINE_MS = Math.max(0, parseInt(process.env.ALONGSIDE_BODY_DEADLINE_MS || "0", 10) || 0);
const BODY_IDLE_MS = Math.max(1000, parseInt(process.env.ALONGSIDE_BODY_IDLE_MS || "30000", 10) || 30000);
/* 上限的错误提示不能一律写成 MB：4KB/8KB 这类小上限会显示成“0MB 上限”，
   对着错误信息排查的人完全看不出是哪个上限。 */
function humanBytes(n){
  if(n >= 1024 * 1024) return Math.round(n / 1024 / 1024) + "MB";
  if(n >= 1024) return Math.round(n / 1024) + "KB";
  return n + "B";
}
function readBody(req, limit = 8 * 1024 * 1024){
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0, settled = false, totalTimer, idleTimer;
    /* 放弃后先冻结字节计数：移除 data 监听，剩余上传流不再被吞进内存。 */
    const stop = () => {
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
      clearTimeout(totalTimer); clearTimeout(idleTimer);
    };
    const finish = (err, raw) => {
      if(settled) return;
      settled = true; stop();
      if(err) return reject(err);
      resolve(raw);
    };
    const onData = c => {
      if(settled) return;
      clearTimeout(idleTimer);
      bytes += c.length;
      if(bytes > limit){
        // 超限：标记 aborted 让中央错误处理器发 413 + Connection: close 并销毁连接。
        // 不能只是 reject——请求流还在，服务端会继续为一个永远不接受的请求占着连接。
        req.abortedBody = true;
        return finish(new HttpError(413, "请求体超过 " + humanBytes(limit) + " 上限"));
      }
      chunks.push(c);   // 收 Buffer，结束时一次性解码：多字节 UTF-8 字符跨 chunk 不再损坏
      idleTimer = setTimeout(() => {
        // 空闲超时：收到了部分数据但长时间断流，客户端要么死了要么在无限期占用一个连接。
        req.abortedBody = true;
        finish(new HttpError(408, "请求体读取超时"));
      }, BODY_IDLE_MS);
    };
    const onEnd = () => {
      if(settled)return;
      const raw=Buffer.concat(chunks).toString('utf8');
      try{
        if(raw.trim()){
          const value=JSON.parse(raw),allowArray=new URL(req.url,'http://local').pathname==='/api/logs';
          if(!value || typeof value!=='object' || Array.isArray(value)&&!allowArray)throw new HttpError(400,'请求体必须是 JSON 对象');
          if(allowArray&&Array.isArray(value)&&value.some(x=>!x||typeof x!=='object'||Array.isArray(x)))throw new HttpError(400,'日志条目必须是 JSON 对象');
        }
        finish(null, raw);
      }catch(e){finish(e);}
    };
    const onError = err => finish(err);
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    totalTimer = setTimeout(() => {
      // 发送总时限：无论进度如何，只给 limit 这么多次缓冲的窗口。
      req.abortedBody = true;
      finish(new HttpError(408, "请求体发送超时"));
    }, BODY_DEADLINE_MS || Math.max(60000, Math.ceil(limit / (1024*1024)) * 1000));
  });
}
/* 收到 413/408 时：请求体已被服务器主动放弃，剩下的上传流必须连 socket 一起收掉，
   否则客户端能靠一条永不排空的 keep-alive 连接持续占用内存。响应带 Content-Length，
   并在 flush 完成回调里才 destroy —— 探针实测这是客户端还能完整读到状态码与响应体的前提。 */
function teardownAfterAbort(res, code, obj){
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type":"application/json; charset=utf-8",
    "Content-Length":String(Buffer.byteLength(body)),
    "Connection":"close",
    "Cache-Control":"no-store",
    "X-Content-Type-Options":"nosniff",
  });
  res.end(body, () => { try{ res.req?.destroy(); }catch(e){} try{ res.socket?.destroy(); }catch(e){} });
}
function literalLike(value){ return '%'+String(value).replace(/[\\%_]/g,'\\$&')+'%'; }
function clampLimit(value, fallback, max){
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(1, Math.min(n, max)) : fallback;
}
function json(res, code, obj){
  res.writeHead(code, {"Content-Type": "application/json; charset=utf-8", "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"});
  res.end(JSON.stringify(obj));
}
/* 笔记删除（DELETE /api/notes 与兼容路由 POST /api/notes/delete 共用）。
   USER 必须由调用方显式传入：本函数在模块作用域，看不到请求回调内的 let USER。 */
function deleteNote(USER, { note_uid, id }){
  if(!note_uid && !id) return { status: 400, body: { error: "note_uid required" } };
  if(!note_uid) note_uid = db.prepare("SELECT note_uid FROM notes WHERE id=? AND user=?").pluck().get(Number(id)) || "";
  if(tasks.hasActiveNote(USER,String(note_uid)) || db.prepare("SELECT 1 FROM task_runs WHERE user=? AND note_uid=? AND status='running'").get(USER,String(note_uid)))return {status:409,body:{error:'这篇笔记有任务正在运行或收尾，请先停止任务，稍后再删除。'}};
  db.exec('BEGIN');
  try{
  const r = note_uid
    ? db.prepare("DELETE FROM notes WHERE note_uid=? AND user=?").run(String(note_uid), USER)
    : db.prepare("DELETE FROM notes WHERE id=? AND user=?").run(Number(id), USER);
  if(!r.changes){ db.exec('ROLLBACK');return { status: 404, body: { error: "笔记不存在" } }; }
  /* 修订账本级联删（与笔记硬删策略一致） */
  db.prepare("DELETE FROM note_revisions WHERE note_uid=? AND user=?").run(String(note_uid), USER);
  db.prepare("DELETE FROM note_agreements WHERE note_uid=? AND user=?").run(String(note_uid), USER);
  db.prepare('DELETE FROM note_pages WHERE note_uid=? AND user=?').run(String(note_uid),USER);
  for(const table of ['task_runs','planned_tasks','task_notifications','task_preferences','context_views','context_bindings','context_excluded_turns'])db.prepare('DELETE FROM '+table+' WHERE user=? AND note_uid=?').run(USER,String(note_uid));
  db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
  log("笔记删除 " + (note_uid || ("id=" + id)), "by", USER);
  return { status: 200, body: { ok: true } };
}

/* 字数统计：线性扫描代替 match 巨型数组（长文每次保存都调用）。
   语义与原正则 [\u4e00-\u9fa5a-zA-Z0-9] 逐字符一致（含代理对不计）。 */
function countWords(s){
  let n = 0;
  for(let i = 0; i < s.length; i++){
    const c = s.charCodeAt(i);
    if((c >= 0x4e00 && c <= 0x9fa5) || (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57)) n++;
  }
  return n;
}

/* ---------- Tavily CLI 网络搜索与网页正文提取 ---------- */
const {buildArgs,boundedResult,searchError}=require('./alongside-web.js');
const {tvlyCommand,searchEnvironment}=require('./alongside-skills.js');
function runTvly(kind, input, signal, user='owner'){
  const saved=JSON.parse(db.prepare('SELECT config FROM model_configs WHERE user=?').get(user)?.config||'{}');
  const args=buildArgs(kind,input),command=tvlyCommand();
  if(user!=='owner'&&!saved.tavilyKey)throw Object.assign(new Error('请在设置中配置当前账号的 Tavily API Key。'),{code:'SEARCH_AUTH',status:400});
  return new Promise((resolve, reject) => {
    execFile(command.program, [...command.args,...args],
      /* Windows 上 Python 子进程管道默认按系统 ANSI 代码页（GBK）输出，中文结果会
         被 UTF-8 解码弄坏；PYTHONUTF8=1 强制 UTF-8，对 Linux（本就 UTF-8）无影响 */
      { timeout:90000, maxBuffer:16*1024*1024, signal, cwd:ROOT, windowsHide:true, env:searchEnvironment(saved,user) },
      (err, stdout, stderr) => {
        if(err)return reject(signal?.aborted?signal.reason:searchError(err,stderr,stdout));
        try{const data=JSON.parse(stdout);if(data.error)throw searchError(null,'',JSON.stringify(data.error));const result=boundedResult(data);const raw=JSON.stringify(result);if(Buffer.byteLength(raw)>900000)throw Object.assign(new Error('搜索结果编码后过大，请分批读取。'),{code:'SEARCH_RESULT_TOO_LARGE'});resolve(raw);}
        catch(e){reject(e.code?e:searchError(e));}
      });
  });
}
function webSearch(query, maxResults = 5, signal, user){
  return runTvly('search',typeof query==='object'?query:{query,max_results:maxResults},signal,user);
}
function webExtract(input,signal,user){
  return runTvly('extract',typeof input==='string'?{url:input}:input,signal,user);
}

/* ---------- base64 媒体/附件落盘（P1-3：避免 dataUrl 撑爆 localStorage） ----------
   2026-10-02 扩展：除图片/音频外接受视频与常见文档附件（xlsx/docx/pdf/zip/csv…）。
   安全面排除：text/html、image/svg+xml、xml/xhtml 等可在本源渲染的类型一律拒收，
   防 XSS；file- 前缀附件在 GET /images 时强制 octet-stream + attachment（见下载头）。 */
function saveDataUrlImage(dataUrl,user){
  return new Promise((resolve, reject) => {
    const m = /^data:(image\/(?:png|jpe?g|gif|webp|avif|bmp)|audio\/(?:wav|x-wav|mpeg|mp3|ogg|mp4|m4a|aac|flac|opus|webm)|video\/(?:mp4|quicktime|x-msvideo|ogg)|application\/(?:pdf|zip|x-zip-compressed|json|rtf|msword|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|vnd\.openxmlformats-officedocument\.wordprocessingml\.document|vnd\.openxmlformats-officedocument\.presentationml\.presentation|octet-stream)|text\/(?:csv|plain|markdown|tab-separated-values));base64,(.+)$/i.exec(String(dataUrl || ""));
    if(!m) return reject(new Error("不支持的媒体类型"));
    const mime = m[1].toLowerCase();
    const isAudio = mime.startsWith('audio/');
    const isVideo = mime.startsWith('video/');
    const isImage = mime.startsWith('image/');
    const ext = ({ 'image/jpeg':'jpg','image/bmp':'bmp','audio/mpeg':'mp3','audio/mp3':'mp3','audio/wav':'wav','audio/x-wav':'wav','audio/mp4':'m4a','video/ogg':'ogv',   /* video/ogg 与 audio/ogg 同落 .ogg 会互撞（OCR#27）；tiff 不在受理名单，死条目删除（OCR#29） */
      'video/quicktime':'mov','video/x-msvideo':'avi',
      'application/pdf':'pdf','application/zip':'zip','application/x-zip-compressed':'zip','application/rtf':'rtf','application/msword':'doc',
      'application/vnd.ms-excel':'xls','application/vnd.ms-powerpoint':'ppt',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'xlsx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'docx',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation':'pptx',
      'text/csv':'csv','text/plain':'txt','text/markdown':'md','text/tab-separated-values':'tsv' }[mime]
      || mime.split('/')[1]).toLowerCase().replace(/[^a-z0-9]/g,'').slice(0,12) || 'bin';
    let buf;
    try{ buf = Buffer.from(m[2], "base64"); }catch(e){ return reject(e); }
    if(!buf || !buf.length) return reject(new Error("空媒体数据"));
    if(buf.length > 100*1024*1024) return reject(new Error("文件过大（超过100MB）"));
    let prefix; if(isAudio) prefix='audio-'; else if(isVideo) prefix='vid-'; else if(isImage) prefix='img-'; else prefix='file-';
    const name = prefix + crypto.randomUUID() + '.' + ext;
    fs.mkdir(IMG_DIR, { recursive: true }, (e1) => {
      if(e1) return reject(e1);
      fs.writeFile(path.join(IMG_DIR, name), buf, {flag:'wx',mode:0o600}, (e2) => {
        if(e2) return reject(e2);
        try{db.prepare('INSERT INTO image_owners VALUES(?,?)').run(name,user);}catch(e){return reject(e);}
        resolve("/images/" + name);
      });
    });
  });
}

/* ---------- 静态资源：白名单 + gzip + ETag 协商缓存 ----------
   策略：Cache-Control: no-cache（每次都协商，ETag 命中即 304 空体，绝不陈旧）；
   文本资产（html/js/css，≤8MB）内存缓存原始与 gzip 两份，避免每请求重压；
   字体/图片体积小或已压缩：不 gzip、不驻内存，每次读盘但 304 可免传输。 */
const TEXT_MIME = new Set(["text/html; charset=utf-8", "text/javascript; charset=utf-8", "text/css; charset=utf-8"]);
const staticCache = new Map();   // file -> { mtimeMs, size, raw, gz }
function mimeByExt(p){
  return { ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".mjs":"text/javascript; charset=utf-8", ".wasm":"application/wasm", ".css":"text/css; charset=utf-8",
    ".png":"image/png", ".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".gif":"image/gif", ".webp":"image/webp",
    ".woff":"font/woff", ".woff2":"font/woff2" }[path.extname(p).toLowerCase()] || "application/octet-stream";
}
function serveStatic(req, res, file){
  const full = path.join(ROOT, file);
  let st;
  try{ st = fs.statSync(full); }
  catch(e){ res.writeHead(404, {"Cache-Control":"no-store"}); return res.end("not found"); }
  const etag = 'W/"' + st.size.toString(36) + "-" + Math.ceil(st.mtimeMs).toString(36) + '"';
  const baseHeaders = { "Content-Type": mimeByExt(full), "ETag": etag, "Cache-Control": "no-cache", "X-Content-Type-Options":"nosniff", "Vary":"Accept-Encoding" };
  const inm = req.headers["if-none-match"];
  if(inm && String(inm).split(",").map(s => s.trim()).some(t => t === etag || t === "*")){
    res.writeHead(304, baseHeaders);
    return res.end();
  }
  if(TEXT_MIME.has(mimeByExt(full)) && st.size <= 8 * 1024 * 1024){
    let entry = staticCache.get(file);
    if(!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size){
      const raw = fs.readFileSync(full);
      entry = { mtimeMs: st.mtimeMs, size: st.size, raw, gz: TEXT_MIME.has(mimeByExt(full)) ? zlib.gzipSync(raw) : null };
      staticCache.set(file, entry);
    }
    const canGzip = entry.gz && String(req.headers["accept-encoding"] || "").includes("gzip");
    if(canGzip) baseHeaders["Content-Encoding"] = "gzip";
    res.writeHead(200, baseHeaders);
    return res.end(req.method === "HEAD" ? undefined : (canGzip ? entry.gz : entry.raw));
  }
  fs.readFile(full, (err, buf) => {
    if(err){ res.writeHead(404, {"Cache-Control":"no-store"}); return res.end("not found"); }
    res.writeHead(200, baseHeaders);
    res.end(req.method === "HEAD" ? undefined : buf);
  });
}

/* ---------- 路由表：声明式注册 + 请求上下文 ----------
   handler 统一收到 ctx = { req, res, u, USER }；USER 由入口一次性鉴权解出后显式传入。
   教训：旧实现的 deleteNote 是模块级函数却引用请求回调内的 let USER，
   严格模式必抛 ReferenceError，笔记删除整链 500（隐式共享上下文缺陷类）。
   未匹配路由的请求落到末尾静态白名单分支（与历史行为一致：
   API 路径 + 未注册方法 → 405；GET/HEAD 未注册路径 → 404）。 */
const ROUTES = [];
function route(method, pathname, handler){ ROUTES.push({ method, pathname, handler }); }
const pages=createPages(db);
installBookshelves({db,route,readBody,json});
route('GET','/api/note-pages',({u,res,USER})=>{
  try{
  const n=db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,u.searchParams.get('note_uid')||'');
  if(!n)return json(res,404,{error:'笔记不存在'});
  const id=u.searchParams.get('page_id');
  if(id&&!pages.page(n,id)){
    /* 页不在当前笔记：页 ID 全局唯一（p-+随机 UUID），跨笔记解析出所属笔记只读返回。
       修“new_page 返回的 page_id 在切笔记后查不到、报“笔记页不存在”但数据其实都在”的误导。 */
    if(id!=='page-1'){
      const rows=db.prepare('SELECT nt.* FROM note_pages np JOIN notes nt ON nt.user=np.user AND nt.note_uid=np.note_uid WHERE np.user=? AND np.page_id=? LIMIT 2').all(USER,id);
      if(rows.length===1)return json(res,200,{foreign_page:{note_uid:rows[0].note_uid,note_title:rows[0].title,page:pages.view(rows[0],id)},notice:'此页属于另一篇笔记；此处只读返回，不改变用户当前页。'});
    }
    return json(res,404,{error:'笔记页不存在'});
  }
  const q=u.searchParams.get('q')?.slice(0,200);
  if(u.searchParams.get('full')==='pages')return json(res,200,{note_uid:n.note_uid,title:n.title,version:n.version,documents:pages.markdown(n)});
  if(u.searchParams.get('full')==='blocks')return json(res,200,{note_uid:n.note_uid,title:n.title,version:n.version,pages:pages.jsonPages(n)});
  return json(res,200,{pages:pages.list(n),...(id?{note:pages.view(n,id)}:{}),...(u.searchParams.get('full')==='1'?{markdown:pages.full(n)}:{}),...(q?{matches:pages.search(n,q),notice:'搜索最多返回20页命中；需要时按页读取。'}:{})});
  }catch(e){if(e.status)return json(res,e.status,{error:e.message});throw e;}
});
route('POST','/api/note-pages',async({req,res,USER})=>{
  const b=JSON.parse(await readBody(req,16384));
  const n=db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,b.note_uid||'');
  if(!n)return json(res,404,{error:'笔记不存在'});
  if(!Number.isInteger(b.expected_version)||b.expected_version!==n.version)return json(res,409,{error:'笔记已在其他窗口变化，请先刷新核对。'});
  if(!['create','open'].includes(b.action))return json(res,400,{error:'无效的翻页操作'});
  if(b.action==='open'&&(typeof b.page_id!=='string'||b.page_id.length>100))return json(res,400,{error:'无效的页身份'});
  let id=b.page_id;
  if(b.action==='open'&&(!id||!pages.page(n,id))){
    if(id&&id!=='page-1'){
      const f=db.prepare('SELECT nt.title,nt.note_uid FROM note_pages np JOIN notes nt ON nt.user=np.user AND nt.note_uid=np.note_uid WHERE np.user=? AND np.page_id=? LIMIT 1').get(USER,id);
      if(f)return json(res,404,{error:'笔记页不存在：该页属于另一篇笔记《'+f.title+'》（note_uid='+f.note_uid+'）。要编辑它请先 load_note 加载那篇笔记。'});
    }
    return json(res,404,{error:'笔记页不存在'});
  }
  const count=pages.list(n).length;
  if(b.action==='create'&&count>=1000)return json(res,413,{error:'每篇笔记最多1000页'});
  db.exec('BEGIN IMMEDIATE');
  try{
    if(b.action==='create'){
      id='p-'+crypto.randomUUID();const title='第 '+(count+1)+' 页';
      db.prepare('INSERT INTO note_pages(user,note_uid,page_id,position,title,content_md,content_html) VALUES(?,?,?,?,?,?,?)').run(USER,n.note_uid,id,count+1,title,'# '+title+'\n\n','<h1>'+title+'</h1><p></p>');
    }
    const cas=db.prepare('UPDATE notes SET current_page_id=?,version=version+1 WHERE user=? AND note_uid=? AND version=?').run(id,USER,n.note_uid,n.version);
    /* CAS 命中校验：0 行=version 已被别处推进， COMMIT 会把结构写入当已确认提交
       而版本号没动，后续所有 expected_version 全部错位（与 /api/notes 同判据） */
    if(!cas.changes) throw CAS_MISS;
    db.exec('COMMIT');
    return json(res,200,{note:pages.view(db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,n.note_uid),id)});
  }catch(e){db.exec('ROLLBACK');if(e===CAS_MISS)return json(res,409,{error:'笔记已在其他窗口变化，请刷新后重试。'});throw e;}
});
/* ---- 页序调整/删除页（agent 工具）：结构变更入账本（agent 归因 + 工具名），CAS + 事务 ---- */
route('POST','/api/note-pages/reorder',async({req,res,USER})=>{
  const b=JSON.parse(await readBody(req,16384));
  const n=db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,b.note_uid||'');
  if(!n)return json(res,404,{error:'笔记不存在'});
  if(!Number.isInteger(b.expected_version)||b.expected_version!==n.version)return json(res,409,{error:'笔记已在其他窗口变化，请先刷新核对。'});
  if(b.turn_id!==undefined&&(typeof b.turn_id!=='string'||b.turn_id.length>100))return json(res,400,{error:'无效的 turn_id'});
  db.exec('BEGIN IMMEDIATE');
  try{
    const order=pages.reorder(n,b.order);
    const cas=db.prepare('UPDATE notes SET version=version+1 WHERE user=? AND note_uid=? AND version=?').run(USER,n.note_uid,n.version);
    if(!cas.changes) throw CAS_MISS;   /* 同 /api/notes：0 行即冲突，回滚后带新版本重试 */
    const seq=db.prepare('SELECT max(seq) seq FROM note_revisions WHERE user=? AND note_uid=?').get(USER,n.note_uid).seq||0;
    const summary='调整页序：'+order.map(p=>'第'+p.position+'页「'+p.title+'」').join('、');
    pages.recordRevision(db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,n.note_uid),'page-1',
      {seq:seq+1,origin:'agent',actor:'并肩',turn_id:b.turn_id,tool_name:'reorder_pages',summary,content_md:n.content_md,content_json:n.content_json});
    db.exec('COMMIT');
    return json(res,200,{note:pages.view(db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,n.note_uid),n.current_page_id||'page-1'),order});
  }catch(e){db.exec('ROLLBACK');if(e===CAS_MISS)return json(res,409,{error:'笔记已在其他窗口变化，请刷新后重试。'});throw e;}
});
route('POST','/api/note-pages/delete',async({req,res,USER})=>{
  const b=JSON.parse(await readBody(req,16384));
  const n=db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,b.note_uid||'');
  if(!n)return json(res,404,{error:'笔记不存在'});
  if(!Number.isInteger(b.expected_version)||b.expected_version!==n.version)return json(res,409,{error:'笔记已在其他窗口变化，请先刷新核对。'});
  if(b.turn_id!==undefined&&(typeof b.turn_id!=='string'||b.turn_id.length>100))return json(res,400,{error:'无效的 turn_id'});
  if(b.origin!==undefined&&!['user','agent'].includes(b.origin))return json(res,400,{error:'无效的删除来源'});
  const deleteOrigin=b.origin||'agent';   // 账本归因：用户手删=用户，agent 工具=并肩（默认兼容旧客户端）
  db.exec('BEGIN IMMEDIATE');
  try{
    // 删除当前页时落到它的上一页（首个附加页的上一页即首页）；删非当前页不动
    const order=pages.list(n),idx=order.findIndex(x=>x.page_id===b.page_id);
    const prevId=idx>1?order[idx-1].page_id:'page-1';
    const removed=pages.removePage(n,b.page_id);
    const cas=db.prepare("UPDATE notes SET version=version+1,current_page_id=CASE WHEN current_page_id=? THEN ? ELSE current_page_id END WHERE user=? AND note_uid=? AND version=?").run(removed.page_id,prevId,USER,n.note_uid,n.version);
    if(!cas.changes) throw CAS_MISS;   /* 同 /api/notes：0 行即冲突，回滚后带新版本重试 */
    const fresh=db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,n.note_uid);
    const seq=db.prepare('SELECT max(seq) seq FROM note_revisions WHERE user=? AND note_uid=?').get(USER,n.note_uid).seq||0;
    pages.recordRevision(fresh,'page-1',
      {seq:seq+1,origin:deleteOrigin,actor:deleteOrigin==='user'?'用户':'并肩',turn_id:deleteOrigin==='agent'?b.turn_id:undefined,tool_name:deleteOrigin==='agent'?'delete_page':undefined,summary:'删除第 '+removed.position+' 页「'+removed.title+'」（内容保留在来路账本）',content_md:fresh.content_md,content_json:fresh.content_json});
    db.exec('COMMIT');
    return json(res,200,{note:pages.view(fresh,fresh.current_page_id||'page-1'),removed});
  }catch(e){db.exec('ROLLBACK');if(e===CAS_MISS)return json(res,409,{error:'笔记已在其他窗口变化，请刷新后重试。'});throw e;}
});
/* ---- 把多张附加页合并转移到一个同书架接收笔记：内容保真 + 结构迁移同事务 ---- */
route('POST','/api/note-pages/move-to-note',async({req,res,USER})=>{
  const b=JSON.parse(await readBody(req,16384));
  const sourceUid=String(b.note_uid||'');
  if(!/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(sourceUid))return json(res,400,{error:'无效的源笔记'});
  if(!Array.isArray(b.page_ids)||!b.page_ids.length||b.page_ids.length>50||!b.page_ids.every(id=>typeof id==='string'&&id&&id.length<=100))
    return json(res,400,{error:'page_ids 须为1到50个有效页ID'});
  if(new Set(b.page_ids).size!==b.page_ids.length)return json(res,400,{error:'待转移页不能重复'});
  if(b.page_ids.includes('page-1'))return json(res,400,{error:'第 1 页是源笔记首页，不能转移；请选择第 2 页起的附加页'});
  if(b.turn_id!==undefined&&(typeof b.turn_id!=='string'||b.turn_id.length>100))return json(res,400,{error:'无效的 turn_id'});
  const existingTarget=typeof b.target_note_uid==='string'&&b.target_note_uid;
  if(existingTarget&&!/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(existingTarget))return json(res,400,{error:'无效的目标笔记'});
  if(existingTarget&&existingTarget===sourceUid)return json(res,400,{error:'目标笔记不能是源笔记本身'});
  if(existingTarget&&!Number.isInteger(b.target_expected_version))return json(res,400,{error:'已有目标笔记需要 target_expected_version'});
  const creating=!existingTarget;
  const targetTitle=creating?String(b.target_title||'').trim().slice(0,300):'';
  if(creating&&!targetTitle)return json(res,400,{error:'新建接收笔记需要 target_title'});

  db.exec('BEGIN IMMEDIATE');
  try{
    const source=db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,sourceUid);
    if(!source)throw Object.assign(new Error('笔记不存在'),{status:404});
    if(!Number.isInteger(b.expected_version)||b.expected_version!==source.version)throw Object.assign(new Error('笔记已在其他窗口变化，请先刷新核对。'),{status:409});
    if(!source.bookshelf_uid||!db.prepare('SELECT 1 FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,source.bookshelf_uid))
      throw Object.assign(new Error('源笔记尚未归属有效书架，请刷新后重试。'),{status:409});
    const initialOrder=pages.list(source);
    const selected=new Set(b.page_ids);
    const moving=b.page_ids.map(id=>{
      const page=pages.page(source,id);
      if(!page)throw Object.assign(new Error('笔记页不存在：'+id),{status:404});
      return {...page,source_position:initialOrder.find(p=>p.page_id===id).position};
    });
    if(initialOrder.length-moving.length<1)throw Object.assign(new Error('源笔记至少要保留第 1 页。'),{status:400});

    let target;
    if(existingTarget){
      target=db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,existingTarget);
      if(!target)throw Object.assign(new Error('目标笔记不存在'),{status:404});
      if(target.bookshelf_uid!==source.bookshelf_uid)throw Object.assign(new Error('目标笔记不在源笔记所属书架，不能接收这些页面。'),{status:409});
      if(target.version!==b.target_expected_version)throw Object.assign(new Error('目标笔记已在其他窗口变化，请重新读取后再转移。'),{status:409});
    }
    const targetBaseCount=existingTarget?pages.list(target).length:0;
    if(targetBaseCount+moving.length>1000)throw Object.assign(new Error('目标笔记最多1000页，无法接收这次转移。'),{status:413});

    let current=source.current_page_id||'page-1';
    if(selected.has(current)){
      current=[...initialOrder].reverse().find(p=>p.position<(initialOrder.find(x=>x.page_id===current)?.position||1)&&!selected.has(p.page_id))?.page_id||'page-1';
    }
    /* Conversation ownership is the bookshelf, not either topical note. */
    const shelfSessionId=shelfSession(db,USER,source.bookshelf_uid);
    if(!shelfSessionId)throw Object.assign(new Error('源书架会话缺失，请刷新后重试。'),{status:409});
    let targetUid=existingTarget,targetSession=shelfSessionId,targetVersion=target?.version||0;
    if(creating){
      targetUid=noteUid();
      while(db.prepare('SELECT 1 FROM notes WHERE note_uid=?').get(targetUid))targetUid=noteUid();
      const first=moving[0];
      db.prepare(`INSERT INTO notes(user,note_uid,bookshelf_uid,session,title,icon,content_md,content_html,content_json,words,version,current_page_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,1,'page-1')`)
        .run(USER,targetUid,source.bookshelf_uid,targetSession,targetTitle,source.icon||'notebook',first.content_md,first.content_html,first.content_json,first.words);
      targetVersion=1;
    }
    else if(target.session!==shelfSessionId){
      const cas=db.prepare("UPDATE notes SET session=?,version=version+1,updated_at=datetime('now','localtime') WHERE user=? AND note_uid=? AND version=?")
        .run(shelfSessionId,USER,target.note_uid,target.version);
      if(!cas.changes) throw CAS_MISS;   /* 同 /api/notes：0 行即冲突 */
      targetVersion=target.version+1;
    }

    const insertTargetRevision=(page,targetPageId,position,summary)=>{
      const seq=(db.prepare('SELECT max(seq) seq FROM note_revisions WHERE user=? AND note_uid=?').get(USER,targetUid).seq||0)+1;
      db.prepare(`INSERT INTO note_revisions(user,note_uid,seq,origin,actor,turn_id,request_id,tool_name,summary,content_md,content_len,session,content_json,page_id)
        VALUES(?,?,?,'agent','并肩',?,?,'move_pages_to_note',?,?,?,?,?,?)`)
        .run(USER,targetUid,seq,b.turn_id||null,b.request_id||null,summary,page.content_md,Buffer.byteLength(page.content_md),targetSession,page.content_json,targetPageId);
      return seq;
    };

    const moved=[];
    moving.forEach((page,index)=>{
      const targetPosition=(existingTarget?targetBaseCount:0)+index+1;
      const targetPageId=creating&&index===0?'page-1':page.page_id;
      if(!(creating&&index===0)){
        let safePageId=targetPageId;
        if(existingTarget&&pages.page(target,safePageId))safePageId='p-'+crypto.randomUUID();
        db.prepare('INSERT INTO note_pages(user,note_uid,page_id,position,title,content_md,content_html,content_json,words) VALUES(?,?,?,?,?,?,?,?,?)')
          .run(USER,targetUid,safePageId,targetPosition,page.title,page.content_md,page.content_html,page.content_json,page.words);
        insertTargetRevision(page,safePageId,targetPosition,'从《'+source.title+'》第 '+page.source_position+' 页移入，现为第 '+targetPosition+' 页');
        moved.push({source_page_id:page.page_id,target_page_id:safePageId,source_position:page.source_position,target_position:targetPosition,title:page.title});
      }else{
        insertTargetRevision(page,'page-1',1,'从《'+source.title+'》第 '+page.source_position+' 页移入，作为接收笔记首页');
        moved.push({source_page_id:page.page_id,target_page_id:'page-1',source_position:page.source_position,target_position:1,title:page.title});
      }
      pages.removePage(source,page.page_id);
    });

    if(existingTarget){
      const cas=db.prepare("UPDATE notes SET version=version+1,updated_at=datetime('now','localtime') WHERE user=? AND note_uid=? AND version=?")
        .run(USER,targetUid,targetVersion);
      if(!cas.changes) throw CAS_MISS;   /* 同 /api/notes：0 行即冲突 */
      targetVersion+=1;
    }
    const casSource=db.prepare("UPDATE notes SET current_page_id=?,version=version+1,updated_at=datetime('now','localtime') WHERE user=? AND note_uid=? AND version=?")
      .run(current,USER,source.note_uid,source.version);
    if(!casSource.changes) throw CAS_MISS;   /* 同 /api/notes：0 行即冲突 */
    const fresh=db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,source.note_uid);
    const freshTarget=db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,targetUid);
    const sourceSeq=(db.prepare('SELECT max(seq) seq FROM note_revisions WHERE user=? AND note_uid=?').get(USER,source.note_uid).seq||0)+1;
    db.prepare(`INSERT INTO note_revisions(user,note_uid,seq,origin,actor,turn_id,request_id,tool_name,summary,content_md,content_len,session,content_json,page_id)
      VALUES(?,?,?,'agent','并肩',?,?,'move_pages_to_note',?,?,?,?,?,'page-1')`)
      .run(USER,source.note_uid,sourceSeq,b.turn_id||null,b.request_id||null,
        '移出 '+moving.length+' 页到《'+freshTarget.title+'」（note_uid='+targetUid+'）',
        fresh.content_md,Buffer.byteLength(fresh.content_md),fresh.session,fresh.content_json);
    db.exec('COMMIT');
    return json(res,200,{note:pages.view(fresh,fresh.current_page_id||'page-1'),target:pages.view(freshTarget,freshTarget.current_page_id||'page-1'),moved});
  }catch(e){
    db.exec('ROLLBACK');
    if(e===CAS_MISS)return json(res,409,{error:'笔记已在其他窗口变化，请刷新后重试。'});
    if(e.status)return json(res,e.status,{error:e.message});
    throw e;
  }
});
installReferences({db,route,readBody,json});
require('./alongside-links-store.js').installPageLinks({db,route,readBody,json});
const skills=installSkills({db,route,readBody,json,root:DATA});
require('./alongside-voice.js').installVoice({route,readBody,json,root:DATA});
installContext({db,route,readBody,json,isBusy:(user,uid)=>tasks.isConversationBusy(user,uid)||ferment.hasActiveNote(user,uid)});
const protection=installProtection({db,route,readBody,json,root:DATA,workerFile:path.join(ROOT,'alongside-backup-data.js')});
installMigrate({route,readBody,json,root:DATA,backupDataPath:path.join(ROOT,'alongside-backup-data.js'),log});
const tasks=installTasks({db,route,readBody,json,generate:(...args)=>antigravity.generate(...args),
  writeWake:async(t,r,text,at,audio=[])=>{
    const n=db.prepare(`SELECT * FROM notes WHERE user=? AND note_uid=? AND (
      session=? OR EXISTS(SELECT 1 FROM context_bindings b WHERE b.user=notes.user AND b.note_uid=notes.note_uid AND b.session=?)
      OR EXISTS(SELECT 1 FROM context_scope_bindings b JOIN bookshelves sh ON sh.user=b.user AND sh.bookshelf_uid=b.bookshelf_uid
        WHERE b.user=notes.user AND b.session=? AND sh.bookshelf_uid=notes.bookshelf_uid)
    )`).get(t.user,t.note_uid,t.origin_session,t.origin_session,t.origin_session);
    if(!n)throw Object.assign(new Error('原笔记或会话已变化。'),{status:409});
    /* 无人值守的音频入库：字节经命令运行登记鉴权取出（同 command-audio 端点），
       走与前端 insert_audio 完全相同的 /images/ 长期媒体管道，不依赖临时工作区文件。 */
    /* OCR#30：幂等判据前置——appendWake 的 request_id 去重在音频入库之后才跑，
       任务重试时每段音频都会以新 UUID 再写一遍成为孤儿。先查重再落盘。 */
    if(db.prepare("SELECT 1 FROM note_revisions WHERE user=? AND note_uid=? AND request_id=? AND tool_name='write_wake_page'").get(n.user,n.note_uid,r.id))return null;
    const persisted=[];
    for(const a of audio){
      const picked=skills.wakeCommands?await skills.wakeCommands.audio(t.user,t.note_uid,a.run_id,a.name):null;
      if(!picked)throw Object.assign(new Error('音频文件不存在或已过期：'+a.name),{status:409});
      const url=await saveDataUrlImage('data:'+picked.mime+';base64,'+picked.buf.toString('base64'),t.user);
      persisted.push({url,caption:a.name});
    }
    const p=db.prepare('SELECT p.name FROM notes n JOIN bookshelf_profiles p ON p.user=n.user AND p.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?').get(t.user,t.note_uid);
    /* 修复（审查#1）：appendWake 契约要求调用方持有事务；异步的音频入库完成后，
       此处已不在任务事务内（调用方改为先 await 本函数再开事务），故自持事务
       保证多语句写入原子性；以 request_id 幂等，任务事务失败重试时不会重复追加。 */
    db.exec('BEGIN');
    try{const out=pages.appendWake({...n,session:t.origin_session},r,text,p?.name,at,persisted);db.exec('COMMIT');return out;}
    catch(e){db.exec('ROLLBACK');throw e;}
  },
  connected:user=>{const s=antigravity.status(user);return s.connected&&!s.needsLogin;},search:(q,signal,user)=>webSearch(q,5,signal,user),wakeCommands:skills.wakeCommands});
const embed=installEmbed({db,route,readBody,json,root:DATA,log});
require('./alongside-mcp.js').installMCP({route,readBody,json,db,embed,authUser});
const ferment=installFerment({db,route,readBody,json,generate:(...args)=>antigravity.generate(...args),
  connected:user=>{const s=antigravity.status(user);return s.connected&&!s.needsLogin;},search:(q,signal,user)=>webSearch(q,5,signal,user),
  semantic:(user,q,opts)=>embed.semantic(user,q,opts)});

/* ---------- 随手记收件箱：跨笔记快捕，稍后整理 ----------
   捕捉入口越轻越好：只存原文、不解析、不打扰；整理交给用户或陪伴者。
   与笔记/书架无关，按用户隔离；移动端/浏览器扩展/面板共用同一端点。 */
db.exec(`CREATE TABLE IF NOT EXISTS note_inbox(
  id INTEGER PRIMARY KEY AUTOINCREMENT,user TEXT NOT NULL,text TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'web',status TEXT NOT NULL DEFAULT 'new',
  created_at INTEGER NOT NULL,archived_at INTEGER)`);
route('GET','/api/inbox',async({u,res,USER})=>{
  const status=u.searchParams.get('status')==='archived'?'archived':'new';
  const rows=db.prepare('SELECT id,text,source,status,created_at,archived_at FROM note_inbox WHERE user=? AND status=? ORDER BY id DESC LIMIT 50').all(USER,status);
  return json(res,200,{items:rows});
});
route('POST','/api/inbox',async({req,res,USER})=>{
  const b=JSON.parse(await readBody(req,16384)||'{}');
  const text=String(b.text||'').trim();
  if(!text) return json(res,400,{error:'内容不能为空'});
  if(text.length>2000) return json(res,400,{error:'单条最多 2000 字'});
  const source=['web','mobile','chat','api'].includes(b.source)?b.source:'web';
  const r=db.prepare("INSERT INTO note_inbox(user,text,source,status,created_at) VALUES(?,?,?,'new',?)").run(USER,text,source,Date.now());
  return json(res,200,{ok:true,id:Number(r.lastInsertRowid)});
});
route('POST','/api/inbox/archive',async({req,res,USER})=>{
  const b=JSON.parse(await readBody(req,4096)||'{}');
  const r=db.prepare("UPDATE note_inbox SET status='archived',archived_at=? WHERE id=? AND user=? AND status='new'").run(Date.now(),Number(b.id),USER);
  if(!r.changes) return json(res,404,{error:'条目不存在或已归档'});
  return json(res,200,{ok:true});
});
/* Google credentials never cross the authenticated bridge boundary. */
for(const [method,name,handler] of [
  ['GET','status',({USER})=>antigravity.status(USER)],
  ['POST','login',({USER})=>antigravity.start(USER)],
  ['POST','complete',async({USER,req})=>antigravity.finish(USER,JSON.parse(await readBody(req,16384)).callback)],
  ['POST','logout',({USER})=>antigravity.logout(USER)],
  ['GET','models',async({USER,u})=>{const models=await antigravity.models(USER,{force:u.searchParams.get('refresh')==='1'});return {models:models.map(m=>({id:m.id,name:m.name,thinking_efforts:thinkingEfforts(models,m)}))};}],
]) route(method,'/api/antigravity/'+name,async ctx=>{
  ctx.res.setHeader('Cache-Control','no-store');
  try{return json(ctx.res,200,await handler(ctx));}
  catch(e){return json(ctx.res,e instanceof ProviderError||e instanceof HttpError?e.status:e instanceof SyntaxError?400:500,{error:e instanceof ProviderError||e instanceof HttpError?e.message:'Antigravity 操作未完成，请重试。'});}
});
route('POST','/api/antigravity/chat/completions',async({req,res,USER})=>{
  tasks.foreground(1);
  const controller=new AbortController();
  const abort=()=>controller.abort(new Error('Client disconnected'));
  res.once('close',abort);
  try{
    const body=JSON.parse(await readBody(req,24*1024*1024));
    if(!body || typeof body!=='object')throw new ProviderError('无效的请求。',400);
    const onChunk=body.stream?async chunk=>{
      if(controller.signal.aborted)throw controller.signal.reason;
      if(!res.headersSent)res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no'});
      if(!res.write('data: '+JSON.stringify(chunk)+'\n\n'))await new Promise((resolve,reject)=>{
        const cleanup=()=>{res.off('drain',done);controller.signal.removeEventListener('abort',stopped);};
        const done=()=>{cleanup();resolve();};const stopped=()=>{cleanup();reject(controller.signal.reason);};
        res.once('drain',done);controller.signal.addEventListener('abort',stopped,{once:true});
      });
    }:null;
    const result=await antigravity.generate(USER,body,{signal:controller.signal,onChunk});
    if(body.stream){res.write('data: [DONE]\n\n');res.end();}
    else json(res,200,result);
  }catch(e){
    if(controller.signal.aborted)return;
    const error=e instanceof ProviderError?e.message:'Antigravity 请求失败，请重试。';
    const status=e instanceof ProviderError?e.status:502;
    const payload={error,code:e.code,status,retrySafe:e.retrySafe===true||status===429};
    if(res.headersSent)res.end('data: '+JSON.stringify(payload)+'\n\n');
    else json(res,status,payload);
  }finally{res.off('close',abort);tasks.foreground(-1);}
});

/* ---- 笔记级陪伴身份：称呼与人格随笔记独立保存，显式保存、版本冲突保护 ---- */
db.exec(`CREATE TABLE IF NOT EXISTS user_preferences (
  user TEXT PRIMARY KEY, preferences TEXT NOT NULL
)`);
function preferencesResponse(USER){
  const row=db.prepare('SELECT preferences FROM user_preferences WHERE user=?').get(USER);
  return {preferences:row?JSON.parse(row.preferences):{},exists:!!row,legacy_allowed:USER==='owner'};
}
function validatePreferences(patch){
  if(!patch||typeof patch!=='object'||Array.isArray(patch))throw new HttpError(400,'patch 必须是对象');
  for(const [key,value]of Object.entries(patch)){
    let valid=false;
    if(key==='theme')valid=['auto','paper','sepia','bamboo','night'].includes(value);
    if(key==='epubMode')valid=['original','text'].includes(value);
    if(['focus','review','materialsOpen','pageTail'].includes(key))valid=typeof value==='boolean';
    if(key==='fontsize')valid=Number.isFinite(value)&&value>=13&&value<=26;
    if(key==='materialsWidth')valid=Number.isFinite(value)&&value>=260&&value<=960;
    if(key==='locale')valid=['zh-CN','en-US'].includes(value);   /* 界面语言；新增语言时同步 i18n.js LOCALES */
    if(key==='bubblePos')valid=value&&typeof value==='object'&&!Array.isArray(value)&&Object.entries(value).every(([k,v])=>k==='collapsed'?typeof v==='boolean':['x','y','w','h'].includes(k)&&(v===null||Number.isFinite(v)&&Math.abs(v)<=100000));
    if(key==='bubbleDock')valid=typeof value==='boolean';   /* 页脚长条形态（Riso 三区第三摆） */
    if(key==='voiceReadout')valid=typeof value==='boolean'; /* AI 回复语音播报开关（src/host/readout.js） */
    /* 资料阅读器体验偏好（src/host/references.js bindReferences）：字号档 0-4、纸色三态、沉浸大窗 */
    if(key==='readerFont')valid=Number.isInteger(value)&&value>=0&&value<=4;
    if(key==='readerTheme')valid=['sepia','dark'].includes(value);
    if(key==='readerWide')valid=typeof value==='boolean';
    if(!valid)throw new HttpError(400,'界面偏好字段无效');
  }
  return patch;
}
route('GET','/api/preferences',({res,USER})=>json(res,200,preferencesResponse(USER)));
route('POST','/api/preferences',async({req,res,USER})=>{
  const body=JSON.parse(await readBody(req,8192)||'{}'),patch=validatePreferences(body.patch);
  const current=preferencesResponse(USER);
  // No awaits between the read and write; initial migration never overwrites existing data.
  if(!body.initialize||!current.exists){
    db.prepare('INSERT INTO user_preferences(user,preferences) VALUES(?,?) ON CONFLICT(user) DO UPDATE SET preferences=excluded.preferences')
      .run(USER,JSON.stringify({...current.preferences,...patch}));
  }
  return json(res,200,preferencesResponse(USER));
});

// Model credentials are private account data, never included in logs or public assets.
function modelConfigResponse(USER){
  const row=db.prepare('SELECT config,version FROM model_configs WHERE user=?').get(USER);
  return {config:row?JSON.parse(row.config):{},version:row?.version||0,legacy_allowed:USER==='owner'};
}
function validateModelConfig(input){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new HttpError(400,'config 必须是对象');
  const out={};
  for(const key of ['provider','base','key','model','openaiModel','antigravityModel','reasoning_effort','tavilyKey','anysearchKey']){
    if(input[key]===undefined)continue;
    if(typeof input[key]!=='string'||input[key].length>8192)throw new HttpError(400,'模型配置字段无效');
    out[key]=input[key];
  }
  /* 数值覆盖项：响应头超时（毫秒，慢供应商可调大）、max_tokens、上下文窗口（token 数，
     默认按 1M 预算；小窗口模型必须调小否则会被供应商拒，大窗口可按真实值调大延后压缩）。
     此前白名单只收字符串，这几项随 legacy 导入/保存时被静默丢弃，页面端永远拿不到。 */
  for(const key of ['timeoutMs','max_tokens','contextWindow']){
    if(input[key]===undefined)continue;
    const n=Number(input[key]);
    const lo=key==='timeoutMs'?1000:key==='contextWindow'?32000:1;
    const hi=key==='timeoutMs'?3600000:key==='contextWindow'?10000000:1000000;
    if(!Number.isFinite(n)||n<lo||n>hi)throw new HttpError(400,'模型配置字段无效');
    out[key]=n;
  }
  if(out.provider!==undefined&&!['openai','antigravity'].includes(out.provider))throw new HttpError(400,'模型接入方式无效');
  if(out.reasoning_effort!==undefined&&!['','low','medium','high'].includes(out.reasoning_effort))throw new HttpError(400,'思考等级无效');
  if(input.compression!==undefined){
    const c=input.compression;
    if(!c||typeof c!=='object'||Array.isArray(c)||typeof c.enabled!=='boolean')throw new HttpError(400,'压缩模型配置无效');
    out.compression={...validateModelConfig({...c,compression:undefined}),enabled:c.enabled};
  }
  return out;
}
route('GET','/api/model-config',({res,USER})=>json(res,200,modelConfigResponse(USER)));
route('GET','/api/environment',({res,USER})=>{
  const c=modelConfigResponse(USER).config,ag=antigravity.status(USER);
  const assets=['alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','vendor/pdfjs/pdf.min.mjs','vendor/pdfjs/pdf.worker.min.mjs','vendor','bn-assets'];
  const missing=assets.filter(f=>!fs.existsSync(path.join(ROOT,f)));
  return json(res,200,{features:[
    {name:'编辑、文档与导出',status:missing.length?'缺少程序资源：'+missing.join('、'):'所需资源已内置，无需安装 Node、Python 或 Office'},
    {name:'聊天模型',status:c.provider==='antigravity'?(ag.connected&&!ag.needsLogin?'Google 已授权，需联网':'需要完成 Google 授权'):(c.base&&c.key&&c.model?'已配置，需联网':'尚未配置')},
    {name:'Tavily 搜索与提取',status:fs.existsSync(tvlyCommand().program)?'本地 CLI 已就绪；'+(c.tavilyKey?'已配置当前用户 Key':'未配置当前用户 Key'):'本地 CLI 缺失，请重新安装完整程序'},
    {name:'AnySearch',status:fs.existsSync(path.join(ROOT,'search-tools/anysearch/scripts/anysearch_cli.js'))?'内置技能已就绪；'+(c.anysearchKey?'已配置当前用户 Key':'未配置 Key，可使用服务方匿名额度'):'内置技能资源缺失'},
    {name:'生图与后台研究',status:ag.connected&&!ag.needsLogin?'Google 已授权；模型权限和额度由服务方决定':'需要 Google 授权，不依赖本机 CLI'},
    {name:'技能与命令工具',status:'AnySearch 已内置，在技能库启用即可；其他扩展所需程序须在当前设备另行配置。'},
    {name:'备份到外部目录',status:'需要当前设备可写的目标目录；旧机器的盘符或 NAS 路径需重新检查'}
  ]});
});
route('POST','/api/model-config',async({req,res,USER})=>{
  const body=JSON.parse(await readBody(req,65536)||'{}');
  if(!Number.isSafeInteger(body.expected_version)||body.expected_version<0)return json(res,400,{error:'expected_version required'});
  const config=JSON.stringify(validateModelConfig(body.config));
  const result=body.expected_version===0
    ?db.prepare('INSERT OR IGNORE INTO model_configs(user,config) VALUES(?,?)').run(USER,config)
    :db.prepare("UPDATE model_configs SET config=?,version=version+1,updated_at=datetime('now') WHERE user=? AND version=?").run(config,USER,body.expected_version);
  if(!result.changes)return json(res,409,{error:'模型配置已更新，请重新读取'});
  return json(res,200,modelConfigResponse(USER));
});

route("GET", "/api/companion-profile", async ({ res, USER, u }) => {
  const uid = u.searchParams.get("note_uid") || "";
  if(!/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(uid)) return json(res, 400, { error:"note_uid required" });
  const note = db.prepare("SELECT bookshelf_uid FROM notes WHERE user=? AND note_uid=?").get(USER, uid);
  if(!note) return json(res, 404, { error:"笔记不存在" });
  const row = db.prepare('SELECT name, persona, version FROM bookshelf_profiles WHERE user=? AND bookshelf_uid=?').get(USER, note.bookshelf_uid);
  return json(res, 200, {bookshelf_uid:note.bookshelf_uid,...(row || {name:'',persona:'',version:0}), legacy_allowed:USER === 'owner'});
});
route("POST", "/api/companion-profile", async ({ req, res, USER }) => {
  const b = JSON.parse(await readBody(req,32768));
  if(!b || typeof b.name !== 'string' || typeof b.persona !== 'string' || !Number.isSafeInteger(b.expected_version) || b.expected_version < 0)
    return json(res,400,{error:'name, persona and expected_version required'});
  const uid=String(b.note_uid||'');
  if(!/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(uid)) return json(res,400,{error:'invalid note_uid'});
  const note = db.prepare("SELECT bookshelf_uid FROM notes WHERE user=? AND note_uid=?").get(USER, uid);
  if(!note) return json(res, 404, { error:"笔记尚未存档，请先保存笔记再设置陪伴身份" });
  const name=b.name.trim(), persona=b.persona.trim();
  if([...name].length>32 || /[\x00-\x1f\x7f\u2028\u2029]/.test(name) || persona.length>6000)
    return json(res,400,{error:'名字须为单行且不超过32字，人格不超过6000字'});
  // Synchronous check/write cannot interleave within this bridge process.
  const row=db.prepare('SELECT name, persona, version FROM bookshelf_profiles WHERE user=? AND bookshelf_uid=?').get(USER,note.bookshelf_uid);
  if((row?.version || 0)!==b.expected_version) return json(res,409,{error:'其它页面已更新陪伴设置，请重新读取后核对',profile:row});
  const version=(row?.version || 0)+1;
  db.prepare('INSERT INTO bookshelf_profiles(user,bookshelf_uid,name,persona,version) VALUES (?,?,?,?,?) ON CONFLICT(user,bookshelf_uid) DO UPDATE SET name=excluded.name,persona=excluded.persona,version=excluded.version').run(USER,note.bookshelf_uid,name,persona,version);
  return json(res,200,{bookshelf_uid:note.bookshelf_uid,name,persona,version,legacy_allowed:USER === 'owner'});
});

/* ---- 角色身份属于书架；接口仍以当前 note_uid 定位，避免越权猜测 bookshelf_uid ---- */
const MEMORY_LIMIT=16000, MEMORY_REVISION_LIMIT=100;
function memoryUsage(row={content:''}){return {current_length:row.content.length,limit:MEMORY_LIMIT};}
function memoryMeta(body={}){
  if(body.origin!==undefined&&!['user','agent','system'].includes(body.origin))throw new HttpError(400,'无效的记忆修改来源');
  for(const key of ['summary','tool_name','turn_id','request_id']){
    if(body[key]!==undefined&&(typeof body[key]!=='string'||body[key].length>200))throw new HttpError(400,'无效的记忆修改元数据');
  }
  const origin=body.origin==='agent'?'agent':body.origin==='system'?'system':'user';
  return {
    origin,
    actor:origin==='agent'?'并肩':origin==='system'?'系统':'你',
    tool_name:origin==='agent'?(body.tool_name||'update_memory'):(body.tool_name||''),
    summary:(body.summary||'更新长期记忆').replace(/[\r\n]+/g,' ').slice(0,160),
    turn_id:body.turn_id||'',
    request_id:body.request_id||''
  };
}
function pruneMemoryRevisions(USER,shelfUid){
  db.prepare(`DELETE FROM bookshelf_memory_revisions WHERE user=? AND bookshelf_uid=?
    AND version NOT IN (SELECT version FROM bookshelf_memory_revisions WHERE user=? AND bookshelf_uid=?
    ORDER BY version DESC LIMIT ${MEMORY_REVISION_LIMIT})`).run(USER,shelfUid,USER,shelfUid);
}
route('GET', '/api/companion-memory', ({res,USER,u})=>{
  const uid=u.searchParams.get('note_uid')||'';
  if(!/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(uid))return json(res,400,{error:'note_uid required'});
  const note=db.prepare('SELECT bookshelf_uid FROM notes WHERE user=? AND note_uid=?').get(USER,uid);
  if(!note)return json(res,404,{error:'笔记尚未保存'});
  const row=db.prepare('SELECT content,version,updated_at FROM bookshelf_memories WHERE user=? AND bookshelf_uid=?').get(USER,note.bookshelf_uid);
  return json(res,200,{note_uid:uid,bookshelf_uid:note.bookshelf_uid,...(row||{content:'',version:0,updated_at:null}),...memoryUsage(row||{content:''})});
});
route('POST', '/api/companion-memory', async ({req,res,USER})=>{
  const b=JSON.parse(await readBody(req,128*1024));
  const uid=String(b.note_uid||'');
  const note=db.prepare('SELECT bookshelf_uid FROM notes WHERE user=? AND note_uid=?').get(USER,uid);
  if(!note)return json(res,404,{error:'请先保存当前笔记'});
  const current=db.prepare('SELECT content,version FROM bookshelf_memories WHERE user=? AND bookshelf_uid=?').get(USER,note.bookshelf_uid)||{content:'',version:0};
  if(typeof b?.content!=='string'||b.content.length>MEMORY_LIMIT||!Number.isSafeInteger(b.expected_version)||b.expected_version<0)
    return json(res,400,{error:`记忆不超过 ${MEMORY_LIMIT} 字，且需要读取后的版本号`,...memoryUsage(current)});
  let meta;
  try{meta=memoryMeta(b);}catch(e){return json(res,400,{error:e.message,...memoryUsage(current)});}
  db.exec('BEGIN IMMEDIATE');
  try{
    const row=db.prepare('SELECT content,version FROM bookshelf_memories WHERE user=? AND bookshelf_uid=?').get(USER,note.bookshelf_uid)||{content:'',version:0};
    if(row.version!==b.expected_version){
      db.exec('ROLLBACK');
      return json(res,409,{error:'记忆已在别处更新，请重新读取后合并',...row,...memoryUsage(row)});
    }
    const version=row.version+1;
    db.prepare("INSERT INTO bookshelf_memories(user,bookshelf_uid,content,version) VALUES(?,?,?,?) ON CONFLICT(user,bookshelf_uid) DO UPDATE SET content=excluded.content,version=excluded.version,updated_at=datetime('now','localtime')").run(USER,note.bookshelf_uid,b.content,version);
    db.prepare(`INSERT INTO bookshelf_memory_revisions(user,bookshelf_uid,version,origin,actor,tool_name,summary,turn_id,request_id,content,content_len)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(USER,note.bookshelf_uid,version,meta.origin,meta.actor,meta.tool_name,meta.summary,meta.turn_id,meta.request_id,b.content,b.content.length);
    pruneMemoryRevisions(USER,note.bookshelf_uid);
    db.exec('COMMIT');
    return json(res,200,{ok:true,note_uid:uid,bookshelf_uid:note.bookshelf_uid,content:b.content,version,...memoryUsage({content:b.content})});
  }catch(e){db.exec('ROLLBACK');throw e;}
});
route('GET','/api/companion-memory/revisions',({res,USER,u})=>{
  const uid=u.searchParams.get('note_uid')||'';
  if(!/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(uid))return json(res,400,{error:'note_uid required'});
  const note=db.prepare('SELECT bookshelf_uid FROM notes WHERE user=? AND note_uid=?').get(USER,uid);
  if(!note)return json(res,404,{error:'笔记尚未保存'});
  const limit=clampLimit(u.searchParams.get('limit'),20,100);
  const rows=db.prepare(`SELECT version,origin,actor,tool_name,summary,turn_id,request_id,content_len,created_at,substr(content,1,240) preview
    FROM bookshelf_memory_revisions WHERE user=? AND bookshelf_uid=? ORDER BY version DESC LIMIT ?`).all(USER,note.bookshelf_uid,limit);
  const current=db.prepare('SELECT version FROM bookshelf_memories WHERE user=? AND bookshelf_uid=?').get(USER,note.bookshelf_uid);
  return json(res,200,{note_uid:uid,bookshelf_uid:note.bookshelf_uid,current_version:current?.version||0,revisions:rows});
});
route('POST','/api/companion-memory/restore',async({req,res,USER})=>{
  const b=JSON.parse(await readBody(req,32768));
  if(!b||typeof b!=='object'||Array.isArray(b))
    return json(res,400,{error:'记忆恢复请求必须是对象'});
  const uid=String(b.note_uid||'');
  const note=db.prepare('SELECT bookshelf_uid FROM notes WHERE user=? AND note_uid=?').get(USER,uid);
  if(!note)return json(res,404,{error:'请先保存当前笔记'});
  if(!Number.isSafeInteger(b.version)||b.version<1||!Number.isSafeInteger(b.expected_version)||b.expected_version<0)
    return json(res,400,{error:'需要有效的记忆版本号和当前版本号'});
  db.exec('BEGIN IMMEDIATE');
  try{
    const row=db.prepare('SELECT content,version FROM bookshelf_memories WHERE user=? AND bookshelf_uid=?').get(USER,note.bookshelf_uid)||{content:'',version:0};
    if(row.version!==b.expected_version){
      db.exec('ROLLBACK');
      return json(res,409,{error:'记忆已在别处更新，请重新读取后选择要恢复的版本',...row,...memoryUsage(row)});
    }
    if(b.version===row.version){
      db.exec('ROLLBACK');
      return json(res,409,{error:'这个版本已经是当前记忆',...row,...memoryUsage(row)});
    }
    const target=db.prepare('SELECT content FROM bookshelf_memory_revisions WHERE user=? AND bookshelf_uid=? AND version=?').get(USER,note.bookshelf_uid,b.version);
    if(!target){
      db.exec('ROLLBACK');
      return json(res,404,{error:'记忆版本不存在或已超出保留范围',...row,...memoryUsage(row)});
    }
    const version=row.version+1;
    db.prepare("INSERT INTO bookshelf_memories(user,bookshelf_uid,content,version) VALUES(?,?,?,?) ON CONFLICT(user,bookshelf_uid) DO UPDATE SET content=excluded.content,version=excluded.version,updated_at=datetime('now','localtime')").run(USER,note.bookshelf_uid,target.content,version);
    db.prepare(`INSERT INTO bookshelf_memory_revisions(user,bookshelf_uid,version,origin,actor,tool_name,summary,turn_id,request_id,content,content_len)
      VALUES(?,?,?,'user','你','','恢复记忆版本 '||CAST(? AS INTEGER),?,?,?,?)`).run(USER,note.bookshelf_uid,version,b.version,'','',target.content,target.content.length);
    pruneMemoryRevisions(USER,note.bookshelf_uid);
    db.exec('COMMIT');
    return json(res,200,{ok:true,note_uid:uid,bookshelf_uid:note.bookshelf_uid,content:target.content,version,restored_from:b.version,...memoryUsage(target)});
  }catch(e){db.exec('ROLLBACK');throw e;}
});

// Reuse the durable messages archive, including conversations without edits.
// Source ownership comes from saved sessions/bindings, never a caller's claim.
route('GET','/api/companion-history',({res,USER,u})=>{
  const uid=u.searchParams.get('note_uid')||'';
  const note=db.prepare('SELECT bookshelf_uid FROM notes WHERE user=? AND note_uid=?').get(USER,uid);
  if(!note)return json(res,404,{error:'笔记尚未保存'});
  const sessions=db.prepare(`SELECT session FROM notes WHERE user=? AND bookshelf_uid=?
    UNION SELECT session FROM context_scope_bindings WHERE user=? AND bookshelf_uid=?`).all(USER,note.bookshelf_uid,USER,note.bookshelf_uid).map(r=>r.session);
  if(!sessions.length)return json(res,200,{messages:[],more:false,next_cursor:null});
  const id=Number(u.searchParams.get('id'))||0,q=(u.searchParams.get('q')||'').trim().slice(0,200);
  const before=Number(u.searchParams.get('before'))||Number.MAX_SAFE_INTEGER;
  const offset=Math.max(0,Math.trunc(Number(u.searchParams.get('offset'))||0));
  const limit=clampLimit(u.searchParams.get('limit'),20,40);
  let sql=`SELECT id,session,role,quote,text,meta,turn_id,created_at FROM messages m WHERE user=? AND session IN (${sessions.map(()=>'?').join(',')}) AND role IN ('user','assistant') AND text<>'' AND tool_calls_json IS NULL AND NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=m.user AND e.session=m.session AND e.turn_id=m.turn_id AND e.note_uid IN (SELECT note_uid FROM notes WHERE user=? AND bookshelf_uid=? UNION SELECT bookshelf_uid FROM bookshelves WHERE user=? AND bookshelf_uid=?))`;
  const args=[USER,...sessions,USER,note.bookshelf_uid,USER,note.bookshelf_uid];
  if(id){sql+=' AND id=?';args.push(id);}else{sql+=' AND id<?';args.push(before);}
  if(q){sql+=" AND text LIKE ? ESCAPE '\\'";args.push(literalLike(q));}
  sql+=' ORDER BY id DESC LIMIT ?';args.push(id?1:limit+1);
  const rows=db.prepare(sql).all(...args),more=rows.length>limit;
  const messages=rows.slice(0,limit).map(r=>{
    let meta={};try{meta=JSON.parse(r.meta||'{}');}catch{}
    const start=id?offset:Math.max(0,q?r.text.indexOf(q)-100:0),size=id?12000:700;
    return {id:r.id,role:r.role,turn_id:r.turn_id,created_at:r.created_at,page_id:meta.page_id||null,companion_name:meta.companion_name||null,text:r.text.slice(start,start+size),total:r.text.length,offset:start,next:start+size<r.text.length?start+size:null};
  });
  return json(res,200,{note_uid:uid,messages,more,next_cursor:more?messages.at(-1).id:null});
});

/* Compatibility archive: never injected into a companion's prompt. */
route("GET", "/api/memory", async ({ res, USER }) => {
  const row = db.prepare("SELECT content FROM memories WHERE user = ?").get(USER);
  return json(res, 200, { content: row ? String(row.content) : "" });
});
route("POST", "/api/memory", async ({ req, res, USER }) => {
  const { content, expected_content } = JSON.parse(await readBody(req) || "{}");
  if(typeof content !== "string") return json(res, 400, { error:"content required" });
  if(Buffer.byteLength(content, "utf8") > 256 * 1024) return json(res, 413, { error:"memory too large" });
  const row = db.prepare("SELECT content FROM memories WHERE user = ?").get(USER);
  const current = row ? String(row.content) : "";
  if(typeof expected_content === "string" && expected_content !== current){
    return json(res, 409, { error:"memory changed", content:current });
  }
  db.prepare(`INSERT INTO memories (user, content, updated_at) VALUES (?, ?, datetime('now','localtime'))
              ON CONFLICT(user) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`).run(USER, content);
  log("长期记忆已保存:", content.length + "字符");
  return json(res, 200, { ok:true });
});

/* ---- 对话历史 ---- */
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS messages_client_id ON messages(user,client_id) WHERE client_id IS NOT NULL');
route("GET", "/api/messages/identity", ({res,USER})=>json(res,200,{user:USER}));
route("POST", "/api/messages", async ({ req, res, USER }) => {
  const b = JSON.parse(await readBody(req));
  if(b.client_id!=null&&(typeof b.client_id!=='string'||!/^msg-[a-zA-Z0-9-]{10,100}$/.test(b.client_id)))return json(res,400,{error:'invalid client_id'});
  if(b.client_id){const prior=db.prepare('SELECT id FROM messages WHERE user=? AND client_id=?').get(USER,b.client_id);if(prior)return json(res,200,{ok:true,id:prior.id});}
  if(!['user','assistant','tool','system'].includes(b.role))return json(res,400,{error:'invalid message role'});
  for(const [key,max] of [['text',1048576],['quote',65536]])if(b[key]!=null&&(typeof b[key]!=='string'||Buffer.byteLength(b[key])>max))return json(res,400,{error:key+' 无效或过长'});
  if(b.tool_calls!=null&&!Array.isArray(b.tool_calls))return json(res,400,{error:'tool_calls must be an array'});
  if(Buffer.byteLength(JSON.stringify(b.meta||{}))>65536 || Buffer.byteLength(JSON.stringify(b.tool_calls||[]))>1048576)return json(res,413,{error:'消息附加信息过大'});
  if(!b.role || (!b.text && !b.tool_calls)) return json(res, 400, { error: "role and text/tool_calls required" });
  const messageSession=String(b.session||"default");
  const shelfUid=db.prepare('SELECT bookshelf_uid FROM context_scope_bindings WHERE user=? AND session=?').get(USER,messageSession)?.bookshelf_uid;
  if(shelfUid){
    const shelf=db.prepare('SELECT session FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,shelfUid);
    if(shelf?.session&&shelf.session!==messageSession)
      return json(res,409,{error:'会话已切换，请刷新后继续。',session:shelf.session});
  }
  /* 交接单 P3：check-then-insert 在跨进程同库时可撞 UNIQUE(user,client_id)
     （:1150 索引）抛 500 且 err.message 外泄。OR IGNORE 吸收竞态，插入被忽略
     （id 类型为 number 且 undefined）时回查既有行返回——幂等语义与前置查重一致。 */
  let r = db.prepare(`INSERT OR IGNORE INTO messages
    (user, session, role, quote, text, meta, turn_id, request_id, tool_call_id, tool_name, tool_calls_json, status, client_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(USER, messageSession, String(b.role), b.quote ? String(b.quote) : null,
      String(b.text || ""), b.meta ? JSON.stringify(b.meta) : null,
      b.turn_id ? String(b.turn_id) : null, b.request_id ? String(b.request_id) : null,
      b.tool_call_id ? String(b.tool_call_id) : null, b.tool_name ? String(b.tool_name) : null,
      b.tool_calls ? JSON.stringify(b.tool_calls) : null, b.status ? String(b.status) : null,b.client_id||null);
  if(b.client_id && (r.changes === 0 || r.lastInsertRowid === undefined)){
    const prior=db.prepare('SELECT id FROM messages WHERE user=? AND client_id=?').get(USER,b.client_id);
    if(prior)return json(res,200,{ok:true,id:prior.id});
  }
  return json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
});
/* 工具回合 assistant tool_calls 行的终态回写（审查 #2：pending 悬挂）。
   最小实现：只允许 pending → {complete|paused|aborted}，不开放任意改写。 */
route("POST", "/api/message-status", async ({ req, res, USER }) => {
  const b = JSON.parse(await readBody(req, 16384));
  const id = Number(b.id), status = String(b.status || "");
  if(!Number.isInteger(id) || id <= 0 || !['complete','paused','aborted'].includes(status))
    return json(res, 400, { error: "无效的消息 id 或终态" });
  const r = db.prepare("UPDATE messages SET status=? WHERE id=? AND user=? AND role='assistant' AND status='pending'").run(status, id, USER);
  return json(res, 200, { ok: true, updated: r.changes });
});
route("GET", "/api/messages", async ({ u, res, USER }) => {
  const limit = clampLimit(u.searchParams.get("limit"), 100, 1000);
  const turnLimit = u.searchParams.has("turns") ? clampLimit(u.searchParams.get("turns"), 0, 50) : 0;
  const session = u.searchParams.get("session");
  const display=u.searchParams.get('display')==='1';
  const readable=display?'':" AND NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=messages.user AND e.session=messages.session AND e.turn_id=messages.turn_id)";
  const cols = "id, session, role, quote, text, meta, turn_id, request_id, tool_call_id, tool_name, tool_calls_json, status, created_at";
  let rows = session
    ? db.prepare(`SELECT ${cols} FROM messages WHERE user=? AND session=? ${readable} ORDER BY id DESC LIMIT ?`).all(USER, String(session), limit)
    : db.prepare(`SELECT ${cols} FROM messages WHERE user=? ${readable} ORDER BY id DESC LIMIT ?`).all(USER, limit);
  rows.reverse();
  if(turnLimit && session){
    const ids = [];
    for(let i=rows.length-1; i>=0; i--){
      const id = rows[i].turn_id || "legacy-" + rows[i].id;
      if(!ids.includes(id)) ids.push(id);
      if(ids.length >= turnLimit) break;
    }
    const keep = new Set(ids);
    rows = rows.filter(r => keep.has(r.turn_id || "legacy-" + r.id));
  }
  if(display){
    const states=db.prepare('SELECT session,turn_id,withdrawn,blocked,version FROM context_turn_controls WHERE user=?').all(USER);
    const controls=new Map(states.map(t=>[JSON.stringify([t.session,t.turn_id]),t]));
    const shown=new Set();
    rows=rows.flatMap(m=>{
      const control=controls.get(JSON.stringify([m.session,m.turn_id]));
      if(control?.withdrawn){
        if(shown.has(m.turn_id))return [];shown.add(m.turn_id);
        return [{id:m.id,session:m.session,role:'user',turn_id:m.turn_id,withdrawn:true,turn_version:control.version,created_at:m.created_at}];
      }
      return [{...m,turn_version:control?.version||0}];
    });
  }
  return json(res, 200, { messages: rows,context_epoch:session?(db.prepare('SELECT max(version) n FROM context_archive_epochs WHERE user=? AND scope=?').get(USER,'chat:'+session)?.n||0):0 });
});
// 开新会话（翻篇）：不动旧数据，只是后续消息归属新 session
route("POST", "/api/session", async ({ req, res, USER }) => {
  const { action, session, note_uid, activate = true, expected_version, next_session } = JSON.parse(await readBody(req));
  if(note_uid != null && !/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(String(note_uid)))
    return json(res, 400, { error:"invalid note_uid" });
  const putState = (key, value) => db.prepare("INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key + USER, value);
  if(action === "restart"){
    const note=db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,String(note_uid||''));
    if(!note)return json(res,404,{error:'当前笔记尚未保存。'});
    const shelf=db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,note.bookshelf_uid);
    if(!shelf)return json(res,409,{error:'当前笔记尚未归属有效书架。'});
    if(typeof next_session!=='string'||!/^s-[a-zA-Z0-9-]{12,100}$/.test(next_session)||next_session===session)return json(res,400,{error:'新会话标识无效。'});
    // Retrying an acknowledgement lost after commit must not create another session.
    if(note.session===next_session)return json(res,200,{session:next_session,note_uid,version:note.version});
    if(note.session!==session||note.version!==expected_version)return json(res,409,{error:'笔记或会话已变化，请重新读取后再试。'});
    if(shelf.session!==session)return json(res,409,{error:'书架会话已变化，请重新读取后再试。'});
    for(const value of [session,next_session]){
      const binding=db.prepare('SELECT bookshelf_uid FROM context_scope_bindings WHERE user=? AND session=?').get(USER,value);
      if(binding&&binding.bookshelf_uid!==note.bookshelf_uid)return json(res,409,{error:'会话已属于另一个书架。'});
    }
    if(db.prepare('SELECT 1 FROM messages WHERE user=? AND session=?').get(USER,next_session)||db.prepare('SELECT 1 FROM context_scope_bindings WHERE user=? AND session=?').get(USER,next_session))return json(res,409,{error:'请使用全新的会话标识。'});
    db.exec('BEGIN IMMEDIATE');
    try{
      for(const value of [session,next_session])db.prepare('INSERT OR IGNORE INTO context_scope_bindings(user,session,bookshelf_uid) VALUES(?,?,?)').run(USER,value,note.bookshelf_uid);
      db.prepare('UPDATE bookshelves SET session=?,updated_at=datetime(\'now\',\'localtime\') WHERE user=? AND bookshelf_uid=?').run(next_session,USER,note.bookshelf_uid);
      recordShelfSession(db,USER,note.bookshelf_uid,next_session);
      db.prepare('UPDATE notes SET session=?,version=version+1 WHERE user=? AND bookshelf_uid=?').run(next_session,USER,note.bookshelf_uid);
      putState('cur_session_',next_session);putState('cur_note_uid_',note_uid);
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    return json(res,200,{session:next_session,note_uid,version:note.version+1});
  }
  if(action === "new"){
    const s = "s-" + Date.now() + "-" + crypto.randomBytes(3).toString("hex");
    if(activate !== false){
      putState("cur_session_", s);
      putState("cur_note_uid_", note_uid ? String(note_uid) : "");
    }
    log("新会话:", s, note_uid || "");
    return json(res, 200, { session:s, note_uid:note_uid || null });
  }
  if(action === "set" && session){
    putState("cur_session_", String(session));
    if(note_uid != null) putState("cur_note_uid_", String(note_uid));
    return json(res, 200, { session:String(session), note_uid:note_uid || null });
  }
  return json(res, 400, { error: "unknown action" });
});
route("GET", "/api/session", async ({ res, USER }) => {
  const row = db.prepare("SELECT value FROM state WHERE key=?").get("cur_session_" + USER);
  const note = db.prepare("SELECT value FROM state WHERE key=?").get("cur_note_uid_" + USER);
  return json(res, 200, { session:row?.value || null, note_uid:note?.value || null, instance:INSTANCE_NAME });
});

/* ---- 笔记存取 ---- */
route("POST", "/api/notes", async ({ req, res, USER }) => {
  const b = JSON.parse(await readBody(req));
  if(!b.title || typeof b.content_md !== "string") return json(res, 400, { error: "title and content_md required" });
  if(b.page_id!==undefined&&(typeof b.page_id!=='string'||!b.page_id||b.page_id.length>100))return json(res,400,{error:'无效的页身份'});
  const title = String(b.title).slice(0, 300);
  const session = String(b.session || "default").slice(0, 300);
  const contentMd = String(b.content_md);
  const contentHtml = b.content_html == null ? null : String(b.content_html);
  let contentJson;
  try{ contentJson = DocumentCodec.encode(b.content_json); }
  catch(e){ return json(res, 400, {error:e.message}); }
  const words = countWords(contentMd);
  const expectedVersion = b.expected_version == null ? null : Number(b.expected_version);
  if(expectedVersion != null && (!Number.isInteger(expectedVersion) || expectedVersion < 1))
    return json(res, 400, { error:"expected_version must be a positive integer" });
  const requestedUid = b.note_uid == null ? "" : String(b.note_uid).slice(0, 100);
  if(requestedUid && !/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(requestedUid))
    return json(res, 400, { error:"invalid note_uid" });
  const requestedShelf=b.bookshelf_uid==null?"":String(b.bookshelf_uid);
  if(requestedShelf && !/^bs-\d{8}-\d{6}-[a-f0-9]{8}$/.test(requestedShelf))
    return json(res,400,{error:'invalid bookshelf_uid'});
  if(b.icon!==undefined && !ICONS.includes(b.icon))return json(res,400,{error:'invalid note icon'});
  /* 身份只认 note_uid（旧客户端暂可用 id）。标题和 session 从不参与匹配，
     因而同名同内容笔记也不会互相覆盖。 */
  let existing = requestedUid
    ? db.prepare("SELECT * FROM notes WHERE note_uid=? AND user=?").get(requestedUid, USER)
    : (b.id ? db.prepare("SELECT * FROM notes WHERE id=? AND user=?").get(Number(b.id), USER) : null);
  if(b.id && existing && Number(b.id) !== existing.id)
    return json(res, 409, { error:"note identity mismatch", id:existing.id, note_uid:existing.note_uid });
  if((requestedUid || b.id) && !existing && b.id) return json(res, 404, { error:"note not found" });
  if(existing){
    if(requestedShelf && requestedShelf!==existing.bookshelf_uid)
      return json(res,409,{error:'笔记属于另一个书架，bookshelf_uid 不可替换'});
    const pageId=b.page_id||'page-1',page=pages.page(existing,pageId);
    if(!page)return json(res,404,{error:'笔记页不存在'});
    if(!b.page_id&&pages.list(existing).length>1)return json(res,409,{error:'分页笔记需要新版编辑器，请刷新后保存'});
    if(page.content_json && !contentJson)
      return json(res, 409, {error:'structured document required; refresh the editor before saving'});
    if(expectedVersion == null)
      return json(res, 409, { error:"expected_version required for existing note", id:existing.id, note_uid:existing.note_uid, version:existing.version });
    if(!pages.canSave(existing,expectedVersion,pageId,session))
      return json(res, 409, { error:"note changed", id:existing.id, note_uid:existing.note_uid, version:existing.version });
    db.exec('BEGIN IMMEDIATE');
    try{
      pages.write(existing,pageId,{title,content_md:contentMd,content_html:contentHtml,content_json:contentJson,words});
      // 条件更新必须真的命中一行：pages.write() 是在同一事务内改 pages 表，
      // 若 notes 这一句因 version 已被别处推进而匹配 0 行，直接 COMMIT 会把
      // pages 的写入当成“已保存”返回 200 updated:true（客户端据此推进本地版本），
      // 而 notes.version 根本没动 —— 后续所有 expected_version 全部错位。
      // 与 /api/note-revisions/restore 同一判据：0 行即冲突，回滚后让客户端带最新版本重试。
      const changed = db.prepare("UPDATE notes SET session=?,current_page_id=?,version=version+1,updated_at=datetime('now','localtime') WHERE id=? AND user=? AND version=?").run(existing.session,pageId,existing.id,USER,existing.version);
      if(!changed.changes) throw CAS_MISS;
      db.exec('COMMIT');
    }catch(e){
      db.exec('ROLLBACK');
      // version 必须在 ROLLBACK 之后读：本事务内触发器/并发写的临时推进都不可见，
      // 否则会把一个从未提交过的版本号报给客户端，客户端拿它重试会再次 409（死循环）。
      if(e===CAS_MISS) throw new HttpError(409, 'note changed', {
        id: existing.id, note_uid: existing.note_uid,
        version: (db.prepare("SELECT version FROM notes WHERE id=? AND user=?").get(existing.id, USER) || existing).version,
      });
      throw e;
    }
    return json(res, 200, { ok:true, id:existing.id, note_uid:existing.note_uid, bookshelf_uid:existing.bookshelf_uid, icon:existing.icon, session:existing.session, version:existing.version + 1, pages:pages.list(db.prepare('SELECT * FROM notes WHERE id=? AND user=?').get(existing.id,USER)), updated:true });
  }
  if(requestedUid && db.prepare("SELECT 1 FROM notes WHERE note_uid=?").get(requestedUid))
    return json(res, 409, { error:"note_uid already exists" });
  if(b.page_id&&b.page_id!=='page-1')return json(res,409,{error:'新笔记必须先创建第一页'});
  let uid = requestedUid || noteUid();
  while(db.prepare("SELECT 1 FROM notes WHERE note_uid=?").get(uid)) uid = noteUid();
  let shelf,noteSession;
  if(requestedShelf){
    shelf=db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,requestedShelf);
    if(!shelf)return json(res,404,{error:'书架不存在'});
    noteSession=shelfSession(db,USER,shelf.bookshelf_uid);
  }else{
    const boundShelf=db.prepare(`
      SELECT bookshelf_uid FROM context_scope_bindings WHERE user=? AND session=?
      UNION ALL SELECT bookshelf_uid FROM notes WHERE user=? AND session=? LIMIT 1
    `).get(USER,session,USER,session)?.bookshelf_uid;
    if(boundShelf)
      return json(res,409,{error:'会话已属于另一个书架，不能用来创建新笔记'});
    let shelfUid=createBookshelfUid();
    while(db.prepare('SELECT 1 FROM bookshelves WHERE bookshelf_uid=?').get(shelfUid))shelfUid=createBookshelfUid();
    noteSession=createSessionId();
    db.prepare('INSERT INTO bookshelves(user,bookshelf_uid,title,icon,session) VALUES (?,?,?,?,?)').run(USER,shelfUid,title,'books',noteSession);
    recordShelfSession(db,USER,shelfUid,noteSession);
    shelf=db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,shelfUid);
  }
  const icon=b.icon||'notebook';
  const r = db.prepare("INSERT INTO notes (user, note_uid, bookshelf_uid, session, title, icon, content_md, content_html, content_json, words, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)")
    .run(USER, uid, shelf.bookshelf_uid, noteSession, title, icon, contentMd, contentHtml, contentJson, words);
  const foreignSessionShelf=requestedShelf?db.prepare(`
    SELECT bookshelf_uid FROM context_scope_bindings WHERE user=? AND session=? AND bookshelf_uid<>?
    UNION ALL SELECT bookshelf_uid FROM notes WHERE user=? AND session=? AND bookshelf_uid<>? LIMIT 1
  `).get(USER,session,requestedShelf,USER,session,requestedShelf):null;
  if(b.session && b.session!==noteSession && !foreignSessionShelf)
    db.prepare('UPDATE messages SET session=? WHERE user=? AND session=?').run(noteSession,USER,b.session);
  log("笔记保存:", uid, title.slice(0, 30), words + "字");
  return json(res, 200, { ok:true, id:Number(r.lastInsertRowid), note_uid:uid, bookshelf_uid:shelf.bookshelf_uid, icon, session:noteSession, version:1, updated:false });
});
route("GET", "/api/notes", async ({ u, res, USER }) => {
  // 列表（供 AI 查询"我有哪些笔记"）与搜索
  const q = u.searchParams.get("q");
  const limit = clampLimit(u.searchParams.get("limit"), 50, 200);
  let rows;
  if(q){
    const like = literalLike(q);
    rows = db.prepare(
      "SELECT id, note_uid, bookshelf_uid, session, title, icon, words, substr(content_md,1,500) as excerpt, created_at, updated_at FROM notes WHERE user=? AND (title LIKE ? ESCAPE '\\' OR content_md LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM note_pages p WHERE p.user=notes.user AND p.note_uid=notes.note_uid AND p.content_md LIKE ? ESCAPE '\\')) ORDER BY updated_at DESC LIMIT ?"
    ).all(USER, like, like, like, limit);
  } else {
    rows = db.prepare(
      "SELECT id, note_uid, bookshelf_uid, session, title, icon, words, substr(content_md,1,300) as excerpt, created_at, updated_at FROM notes WHERE user=? ORDER BY updated_at DESC LIMIT ?"
    ).all(USER, limit);
  }
  return json(res, 200, { notes: rows.map(n=>{const extra=db.prepare('SELECT count(*) count,coalesce(sum(words),0) words FROM note_pages WHERE user=? AND note_uid=?').get(USER,n.note_uid);return {...n,words:n.words+extra.words,page_count:1+extra.count};}) });
});
route("POST", "/api/notes/get", async ({ req, res, USER }) => {
  const { note_uid, id, title, session, page_id } = JSON.parse(await readBody(req));
  let row;
  if(note_uid) row = db.prepare("SELECT * FROM notes WHERE note_uid=? AND user=?").get(String(note_uid), USER);
  else if(id) row = db.prepare("SELECT * FROM notes WHERE id=? AND user=?").get(Number(id), USER);
  else if(session){
    const rows = db.prepare("SELECT * FROM notes WHERE user=? AND session=? ORDER BY updated_at DESC, id DESC LIMIT 2").all(USER, String(session));
    if(rows.length > 1) return json(res, 409, { error:"同一会话有多篇笔记，请使用 note_uid", candidates:rows.map(r => ({note_uid:r.note_uid,title:r.title})) });
    row = rows[0];
  }else if(title){
    const rows = db.prepare("SELECT * FROM notes WHERE user=? AND title=? ORDER BY updated_at DESC, id DESC LIMIT 20").all(USER, String(title));
    if(rows.length > 1) return json(res, 409, { error:"存在多篇同名笔记，请使用 note_uid", candidates:rows.map(r => ({note_uid:r.note_uid,title:r.title,updated_at:r.updated_at})) });
    row = rows[0];
  }
  if(!row) return json(res, 404, { error: "笔记不存在" });
  if(page_id&&!pages.page(row,page_id))return json(res,404,{error:'笔记页不存在'});
  return json(res, 200, { note: pages.view(row,page_id||row.current_page_id) });
});

/* 每篇笔记的写作约定：独立于正文版本和个人长期记忆。同步 SQL 段无 await，
   独立 version CAS 防止不同窗口静默覆盖；空字段表示明确清除，省略则保留。 */
function getNoteAgreement(user, uid){
  return db.prepare("SELECT note_uid, audience, intent, preserve, next_step, writing_now, writing_intent, companion_role, version, updated_at FROM note_agreements WHERE user=? AND note_uid=?").get(user, uid)
    || { note_uid:uid, audience:"", intent:"", preserve:"", next_step:"", writing_now:"", writing_intent:"", companion_role:"", version:0, updated_at:null };
}
route("GET", "/api/note-agreement", async ({ u, res, USER }) => {
  const uid = u.searchParams.get("note_uid");
  if(!uid) return json(res, 400, { error:"note_uid required" });
  if(!db.prepare("SELECT 1 FROM notes WHERE user=? AND note_uid=?").get(USER, uid))
    return json(res, 404, { error:"笔记不存在" });
  return json(res, 200, { agreement:getNoteAgreement(USER, uid) });
});
route("POST", "/api/note-agreement", async ({ req, res, USER }) => {
  const b = JSON.parse(await readBody(req) || "{}");
  const uid = b.note_uid;
  if(typeof uid !== "string" || !Number.isInteger(b.expected_version) || b.expected_version < 0)
    return json(res, 400, { error:"note_uid and non-negative expected_version required" });
  const fields = ["audience", "intent", "preserve", "next_step", "writing_now", "writing_intent", "companion_role"];
  if(!b.changes || typeof b.changes !== "object" || Array.isArray(b.changes)
    || !Object.keys(b.changes).length || Object.keys(b.changes).some(k => !fields.includes(k))
    || fields.some(k => k in b.changes && (typeof b.changes[k] !== "string" || b.changes[k].length > 600)))
    return json(res, 400, { error:"changes must contain agreement fields of at most 600 characters each" });
  if(!db.prepare("SELECT 1 FROM notes WHERE user=? AND note_uid=?").get(USER, uid))
    return json(res, 404, { error:"笔记不存在" });
  const old = getNoteAgreement(USER, uid);
  if(old.version !== b.expected_version)
    return json(res, 409, { error:"约定已在其他窗口更新，请重新读取后再保存", agreement:old });
  const next = fields.map(k => k in b.changes ? b.changes[k].trim() : old[k]);
  if(fields.every((k,i) => old[k] === next[i])) return json(res, 200, { ok:true, agreement:old });
  db.prepare(`INSERT INTO note_agreements (user, note_uid, audience, intent, preserve, next_step, writing_now, writing_intent, companion_role, version)
    VALUES (?,?,?,?,?,?,?,?,?,1) ON CONFLICT(user,note_uid) DO UPDATE SET audience=excluded.audience,
    intent=excluded.intent, preserve=excluded.preserve, next_step=excluded.next_step,
    writing_now=excluded.writing_now, writing_intent=excluded.writing_intent, companion_role=excluded.companion_role,
    version=note_agreements.version+1, updated_at=datetime('now','localtime')`).run(USER, uid, ...next);
  return json(res, 200, { ok:true, agreement:getNoteAgreement(USER, uid) });
});

/* ---------- 修订账本：写入（seq 原子分配 / 内容去重 / 保留修剪） ---------- */
route("POST", "/api/note-revisions", async ({ req, res, USER }) => {
  const b = JSON.parse(await readBody(req) || "{}");
  if(!b.note_uid || typeof b.content_md !== "string" || !["user","agent","system"].includes(b.origin))
    return json(res, 400, { error: "note_uid, content_md, origin(user|agent|system) required" });
  let contentJson;
  try{ contentJson = DocumentCodec.encode(b.content_json); }
  catch(e){ return json(res, 400, {error:e.message}); }
  const note = db.prepare("SELECT * FROM notes WHERE note_uid=? AND user=?").get(String(b.note_uid), USER);
  if(!note) return json(res, 404, { error: "笔记不存在，修订不入账（防孤儿账目）" });
  const pageId=b.page_id||'page-1';
  if(!pages.page(note,pageId))return json(res,404,{error:'笔记页不存在'});
  if(!b.page_id&&pages.list(note).length>1)return json(res,409,{error:'分页修订需要page_id'});
  const source = b.source_message_id == null ? null : db.prepare("SELECT id, session, turn_id FROM messages WHERE id=? AND user=? AND role='assistant' AND text!=''").get(Number(b.source_message_id), USER);
  if(b.source_message_id != null && (!source || b.origin !== "user")) return json(res, 400, {error:"无效的收录来源"});
  /* 去重：与该笔记最新修订内容一致则跳过（系统替换/空转/未产生实际变更） */
  const last = db.prepare("SELECT seq, content_md, content_json FROM note_revisions WHERE note_uid=? AND user=? AND page_id=? ORDER BY seq DESC LIMIT 1").get(String(b.note_uid), USER,pageId);
  if(last && last.content_md === b.content_md && DocumentCodec.equal(last.content_json && JSON.parse(last.content_json), contentJson && JSON.parse(contentJson)))
    return json(res, 200, { ok: true, skipped: true, seq: last.seq, revision_seq: db.prepare('SELECT max(seq) seq FROM note_revisions WHERE user=? AND note_uid=?').get(USER,String(b.note_uid)).seq });
  /* 块级绑定：{改:[{id,type,before,after}],增:[{id,type,after}],删:[{id,type,before}]}；
     全量替换（system 代际切换）无意义传 null */
  let blocksJson = null;
  if(b.blocks && typeof b.blocks === "object"){
    try{
      const cap = t => typeof t === "string" ? t.slice(0, 400) : t;
      const trim = arr => (Array.isArray(arr) ? arr.slice(0, 20).map(x => x && typeof x === "object" ? {
        id: String(x.id || "").slice(0, 64), type: String(x.type || "").slice(0, 30),
        ...(x.before != null ? { before: cap(x.before) } : {}), ...(x.after != null ? { after: cap(x.after) } : {}),
      } : null).filter(Boolean) : []);
      blocksJson = JSON.stringify({ 改: trim(b.blocks["改"] || b.blocks.changed), 增: trim(b.blocks["增"] || b.blocks.added), 删: trim(b.blocks["删"] || b.blocks.removed) });
      if(blocksJson.length > 12000) blocksJson = null;   // 超大保护：退回无块级信息
    }catch(e){ blocksJson = null; }
  }
  /* 交接单 P3：max(seq)+1+INSERT 是全仓唯一无事务的修订写入（并发模型含外部写
     进程，:161 注释）；跨进程同库可触发 UNIQUE(user,note_uid,seq) 冲突 500 且
     err.message 外泄。与 :1311 主保存/:656 页操作/:1584 restore 同口径加事务；
     INSERT OR IGNORE 吸收残余竞态（冲突时以既有 seq 返回，语义不变）。 */
  let seq=0;
  db.exec('BEGIN IMMEDIATE');
  try{
    seq = (db.prepare('SELECT max(seq) seq FROM note_revisions WHERE user=? AND note_uid=?').get(USER,String(b.note_uid)).seq||0)+1;
    db.prepare(`INSERT OR IGNORE INTO note_revisions (user, note_uid, seq, origin, actor, turn_id, request_id, tool_name, summary, content_md, content_len, blocks_json, session, source_message_id, content_json,page_id)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(USER, String(b.note_uid), seq, b.origin,
        b.origin === "agent" ? "并肩" : b.origin === "user" ? "你" : "系统",
        source ? source.turn_id : b.turn_id ? String(b.turn_id) : null, b.request_id ? String(b.request_id) : null,
        b.tool_name ? String(b.tool_name) : null, b.summary ? String(b.summary).slice(0, 300) : null,
        b.content_md, b.content_md.length, blocksJson, source?.session || (b.session ? String(b.session) : null), source?.id || null, contentJson,pageId);
    /* 保留策略：每篇笔记最多 500 条，超出修剪最旧 */
    const keep = 500;
    const oldest = db.prepare("SELECT seq FROM note_revisions WHERE note_uid=? AND user=? ORDER BY seq DESC LIMIT 1 OFFSET ?").get(String(b.note_uid), USER, keep - 1);
    if(oldest) db.prepare("DELETE FROM note_revisions WHERE note_uid=? AND user=? AND seq<?").run(String(b.note_uid), USER, oldest.seq);
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
  log("修订 #" + seq + " [" + b.origin + "] " + (b.tool_name || "") + " " + String(b.summary || "").slice(0, 50));
  return json(res, 200, { ok: true, seq, revision_seq: seq });
});

/* 修订列表：不带 content_md（列表载荷控制），seq 倒序 */
route("GET", "/api/note-revisions", async ({ u, res, USER }) => {
  const note_uid = u.searchParams.get("note_uid");
  if(!note_uid) return json(res, 400, { error: "note_uid required" });
  const limit = clampLimit(u.searchParams.get("limit"), 1, 200);
  const before = Number(u.searchParams.get("before_seq")) || null;
  const blockId = u.searchParams.get("block_id");
  const cols = `id, note_uid, page_id, seq, origin, actor, turn_id, request_id, tool_name, summary, content_len, blocks_json, created_at, session, source_message_id, restored_from`;
  const since = Number(u.searchParams.get("since_seq")) || null;
  let rows = db.prepare(
    `SELECT ${cols} FROM note_revisions WHERE user=? AND note_uid=? ${before ? "AND seq<?" : ""} ${since ? "AND seq>?" : ""} ORDER BY seq DESC LIMIT ?`
  ).all(...[USER, String(note_uid), ...(before ? [before] : []), ...(since ? [since] : []), blockId ? 500 : limit]);
  if(blockId) rows = rows.filter(r => r.blocks_json && r.blocks_json.includes(blockId));   // 粗筛无引号（支持前缀），工具层做精确 startsWith
  return json(res, 200, { revisions: rows });
});

/* 修订详情：全量快照 + 前一版（供 diff） + 对话上下文（turn_id join messages） */
route("GET", "/api/note-revisions/get", async ({ u, res, USER }) => {
  const id = Number(u.searchParams.get("id"));
  if(!id) return json(res, 400, { error: "id required" });
  const note_uid = u.searchParams.get("note_uid");
  const row = note_uid
    ? db.prepare("SELECT * FROM note_revisions WHERE id=? AND user=? AND note_uid=?").get(id, USER, String(note_uid))
    : db.prepare("SELECT * FROM note_revisions WHERE id=? AND user=?").get(id, USER);
  if(!row) return json(res, 404, { error: "修订不存在" });
  const ctxN = clampLimit(u.searchParams.get("context"), 3, 10);
  const prev = db.prepare("SELECT content_md FROM note_revisions WHERE note_uid=? AND user=? AND page_id=? AND seq<? ORDER BY seq DESC LIMIT 1").get(row.note_uid, USER,row.page_id, row.seq);
  /* 对话关联：agent 修订取整回合 + 前后近 N 条；user/system 按时间前后 N 条 */
  const stripMsg = m => ({ role: m.role, text: String(m.text || "").slice(0, 800), tool_name: m.tool_name, created_at: m.created_at });
  let context = { turn: null, before: [], after: [] };
  if(row.turn_id){
    context.turn = db.prepare("SELECT role, text, tool_name, tool_call_id, created_at FROM messages WHERE NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=messages.user AND e.session=messages.session AND e.turn_id=messages.turn_id) AND user=? AND turn_id=? ORDER BY id").all(USER, row.turn_id)
      .map(m => ({ ...stripMsg(m), tool_call_id: m.tool_call_id }));
    const anchorMsg = db.prepare("SELECT session, id FROM messages WHERE NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=messages.user AND e.session=messages.session AND e.turn_id=messages.turn_id) AND user=? AND turn_id=? ORDER BY id LIMIT 1").get(USER, row.turn_id);
    if(anchorMsg){
      context.before = db.prepare("SELECT role, text, tool_name, created_at FROM messages WHERE NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=messages.user AND e.session=messages.session AND e.turn_id=messages.turn_id) AND user=? AND session=? AND id<? AND role IN ('user','assistant') AND text!='' ORDER BY id DESC LIMIT ?").all(USER, anchorMsg.session, anchorMsg.id, ctxN).reverse().map(stripMsg);
      context.after = db.prepare("SELECT role, text, tool_name, created_at FROM messages WHERE NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=messages.user AND e.session=messages.session AND e.turn_id=messages.turn_id) AND user=? AND session=? AND id>? AND role IN ('user','assistant') AND text!='' ORDER BY id LIMIT ?").all(USER, anchorMsg.session, anchorMsg.id, ctxN).map(stripMsg);
    }
  }else{
    const near = db.prepare("SELECT session FROM notes WHERE note_uid=? AND user=?").get(row.note_uid, USER);
    if(near){
      context.before = db.prepare("SELECT role, text, tool_name, created_at FROM messages WHERE NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=messages.user AND e.session=messages.session AND e.turn_id=messages.turn_id) AND user=? AND session=? AND created_at<=? AND role IN ('user','assistant') AND text!='' ORDER BY id DESC LIMIT ?").all(USER, near.session, row.created_at, ctxN).reverse().map(stripMsg);
      context.after = db.prepare("SELECT role, text, tool_name, created_at FROM messages WHERE NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=messages.user AND e.session=messages.session AND e.turn_id=messages.turn_id) AND user=? AND session=? AND created_at>? AND role IN ('user','assistant') AND text!='' ORDER BY id LIMIT ?").all(USER, near.session, row.created_at, ctxN).map(stripMsg);
    }
  }
  return json(res, 200, { revision: row, prev_content_md: prev ? prev.content_md : null, context });
});
/* 来路专用完整对话分页；模型工具的800字摘要契约保持不变。 */
route("GET", "/api/note-revisions/conversation", async ({u,res,USER}) => {
  const row = db.prepare("SELECT * FROM note_revisions WHERE id=? AND note_uid=? AND user=?")
    .get(Number(u.searchParams.get("id")), u.searchParams.get("note_uid") || "", USER);
  if(!row) return json(res,404,{error:"修订不存在"});
  const source = row.source_message_id ? db.prepare("SELECT * FROM messages WHERE id=? AND user=?").get(row.source_message_id,USER) : null;
  const anchor = source || (row.turn_id ? db.prepare("SELECT * FROM messages WHERE NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=messages.user AND e.session=messages.session AND e.turn_id=messages.turn_id) AND user=? AND turn_id=?"+(row.session?" AND session=?":"")+" ORDER BY id LIMIT 1").get(USER,row.turn_id,...(row.session?[row.session]:[])) : null);
  const session = anchor?.session || row.session;
  if(!session) return json(res,200,{kind:"none",messages:[]});
  const turn = anchor?.turn_id;
  const direction = u.searchParams.get("direction") || "turn";
  if(!["turn","before","after"].includes(direction)) return json(res,400,{error:"invalid direction"});
  const cursor = Math.max(0,Number(u.searchParams.get("cursor")) || 0), limit=30;
  const cols="id, session, role, text, quote, created_at, turn_id";
  const readable="NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=messages.user AND e.session=messages.session AND e.turn_id=messages.turn_id) AND user=? AND session=? AND role IN ('user','assistant') AND text!='' AND COALESCE(tool_calls_json,'')=''";
  const bounds = turn ? db.prepare("SELECT min(id) lo,max(id) hi FROM messages WHERE NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=messages.user AND e.session=messages.session AND e.turn_id=messages.turn_id) AND user=? AND session=? AND turn_id=?").get(USER,session,turn) : {lo:anchor?.id,hi:anchor?.id};
  const sourceRequest=source && turn ? db.prepare(`SELECT ${cols} FROM messages WHERE ${readable} AND role='user' AND turn_id=? AND id<? ORDER BY id DESC LIMIT 1`).get(USER,session,turn,source.id) : null;
  if(source){bounds.lo=sourceRequest?.id || source.id;bounds.hi=source.id;}
  let messages;
  if(direction === "turn" && source){
    messages=[...(sourceRequest?[sourceRequest]:[]),...db.prepare(`SELECT ${cols} FROM messages WHERE ${readable} AND id=?`).all(USER,session,source.id)];
  }else if(direction === "turn" && anchor){
    messages = turn ? db.prepare(`SELECT ${cols} FROM messages WHERE ${readable} AND turn_id=? AND id>? ORDER BY id LIMIT ?`).all(USER,session,turn,cursor,limit+1)
      : db.prepare(`SELECT ${cols} FROM messages WHERE ${readable} AND id=?`).all(USER,session,anchor.id);
  }else if(direction === "turn"){
    messages = db.prepare(`SELECT ${cols} FROM messages WHERE ${readable} AND created_at<=? ORDER BY id DESC LIMIT ?`).all(USER,session,row.created_at,limit+1);
    messages.reverse();
  }else{
    const edge = cursor || (direction === "before" ? bounds.lo : bounds.hi);
    if(!edge) return json(res,200,{kind:anchor?"linked":"nearby",messages:[]});
    messages = db.prepare(`SELECT ${cols} FROM messages WHERE ${readable} AND id${direction === "before" ? "<" : ">"}? ${turn && !source ? "AND (turn_id IS NULL OR turn_id!=?)" : ""} ORDER BY id ${direction === "before" ? "DESC" : "ASC"} LIMIT ?`)
      .all(USER,session,edge,...(turn && !source?[turn]:[]),limit+1);
  }
  const more=messages.length>limit;
  if(direction === "turn" && !anchor && more) messages.shift();
  else messages=messages.slice(0,limit);
  if(direction === "before") messages.reverse();
  return json(res,200,{kind:anchor?"linked":"nearby",messages,more,
    next_cursor:direction === "before" || !anchor ? messages[0]?.id : messages.at(-1)?.id,
    before_cursor:bounds.lo || messages[0]?.id,after_cursor:bounds.hi || messages.at(-1)?.id,source_message_id:source?.id || null});
});

/* 恢复是新的用户修订。CAS + 同一事务保存恢复前快照和恢复结果，不删除旧版本。 */
route("POST", "/api/note-revisions/restore", async ({req,res,USER}) => {
  const b=JSON.parse(await readBody(req) || "{}");
  const target=db.prepare("SELECT * FROM note_revisions WHERE id=? AND note_uid=? AND user=?").get(Number(b.id),String(b.note_uid || ""),USER);
  const note=db.prepare("SELECT * FROM notes WHERE note_uid=? AND user=?").get(String(b.note_uid || ""),USER);
  if(!target || !note) return json(res,404,{error:"笔记或版本不存在"});
  if(!Number.isInteger(b.expected_version) || b.expected_version !== note.version) return json(res,409,{error:"笔记已变化，请重新打开来路再恢复"});
  const targetJson = DocumentCodec.encode(target.content_json);
  let page=pages.page(note,target.page_id);
  const recreated=!page;
  if(recreated&&pages.list(note).length>=1000) return json(res,413,{error:'每篇笔记最多1000页，无法重建被删除的页'});
  const same = (a,b) => a?.content_md === b.content_md && DocumentCodec.equal(a?.content_json && JSON.parse(a.content_json), b.content_json && JSON.parse(b.content_json));
  if(!recreated && same(page,target)) return json(res,200,{ok:true,unchanged:true,note:pages.view(note,target.page_id)});
  db.exec("BEGIN IMMEDIATE");
  try{
    if(recreated){
      // 重建页与修订、版本更新必须一起提交；后续任何失败都不留下孤页。
      const title=(target.content_md.match(/^#\s+(.+)$/m)?.[1] || '恢复的页').slice(0,300);
      db.prepare("INSERT INTO note_pages(user,note_uid,page_id,position,title,content_md,content_json,content_html) VALUES(?,?,?,?,?,?,?,?)")
        .run(USER,note.note_uid,target.page_id,pages.list(note).length+1,title,target.content_md,targetJson,null);
      page=pages.page(note,target.page_id);
      if(!page)throw new Error('重建页失败，请重试');
    }
    let last=db.prepare("SELECT seq,content_md,content_json FROM note_revisions WHERE user=? AND note_uid=? AND page_id=? ORDER BY seq DESC LIMIT 1").get(USER,note.note_uid,target.page_id);
    let seq=db.prepare('SELECT max(seq) seq FROM note_revisions WHERE user=? AND note_uid=?').get(USER,note.note_uid).seq||0;
    const insert=db.prepare("INSERT INTO note_revisions(user,note_uid,seq,origin,actor,summary,content_md,content_len,session,restored_from,content_json,page_id) VALUES (?,?,?,'user','你',?,?,?,?,?,?,?)");
    if(!recreated && !same(last,page)) insert.run(USER,note.note_uid,++seq,"恢复前的版本",page.content_md,page.content_md.length,note.session,null,page.content_json,target.page_id);
    insert.run(USER,note.note_uid,++seq,"恢复至第 " + target.seq + " 版" + (recreated?"（重建已删除的页）":""),target.content_md,target.content_md.length,note.session,target.id,targetJson,target.page_id);
    const title=(target.content_md.match(/^#\s+(.+)$/m)?.[1] || page.title).slice(0,300);
    pages.write(note,target.page_id,{title,content_md:target.content_md,content_json:targetJson,content_html:null,words:countWords(target.content_md)});
    const changed=db.prepare("UPDATE notes SET current_page_id=?,version=version+1,updated_at=datetime('now','localtime') WHERE id=? AND user=? AND version=?")
      .run(target.page_id,note.id,USER,b.expected_version);
    if(!changed.changes) throw new Error("笔记已变化，恢复未执行");
    db.exec("COMMIT");
    return json(res,200,{ok:true,revision_seq:seq,recreated,note:pages.view(db.prepare("SELECT * FROM notes WHERE id=? AND user=?").get(note.id,USER),target.page_id)});
  }catch(e){ db.exec("ROLLBACK"); throw e; }
});
route("DELETE", "/api/notes", async ({ req, res, USER }) => {
  const r = deleteNote(USER, JSON.parse(await readBody(req) || "{}"));
  return json(res, r.status, r.body);
});
// 兼容路由：历史测试脚本用 POST /api/notes/delete（DELETE 方法在 sendBeacon 等场景不便）；等价转发
route("POST", "/api/notes/delete", async ({ req, res, USER }) => {
  const r = deleteNote(USER, JSON.parse(await readBody(req) || "{}"));
  return json(res, r.status, r.body);
});
route("POST", "/api/notes/search", async ({ req, res, USER }) => {
  // 全文搜索（对话+笔记一起搜，供 AI 回答"我当时写了什么/说过什么"）
  const { q, note_uid } = JSON.parse(await readBody(req) || "{}");
  if(!q) return json(res, 400, { error: "q required" });
  const like = literalLike(q);
  const noteHits = db.prepare(
    "SELECT 'note' as kind, id, note_uid, bookshelf_uid, title as ref, words, substr(content_md, 1, 400) as snippet, updated_at as at FROM notes WHERE user=? AND (content_md LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\') ORDER BY updated_at DESC LIMIT 20"
  ).all(USER, like, like);
  // Companion searches only see this notebook's conversation; an unscoped library
  // request returns documents, never all companions' private conversations.
  const scopedNote = note_uid ? db.prepare('SELECT bookshelf_uid FROM notes WHERE user=? AND note_uid=?').get(USER,String(note_uid)) : null;
  const shelfSessions = scopedNote?.bookshelf_uid
    ? db.prepare(`SELECT session FROM notes WHERE user=? AND bookshelf_uid=?
      UNION SELECT session FROM context_scope_bindings WHERE user=? AND bookshelf_uid=?`).all(USER,scopedNote.bookshelf_uid,USER,scopedNote.bookshelf_uid).map(r=>r.session)
    : [];
  const msgHits = note_uid && shelfSessions.length ? db.prepare(`SELECT 'message' AS kind,m.id,m.role,m.turn_id,m.session AS ref,substr(m.text,1,400) AS snippet,m.created_at AS at FROM messages m WHERE m.user=? AND m.role IN ('user','assistant') AND m.text LIKE ? ESCAPE '\\' AND m.session IN (${shelfSessions.map(()=>'?').join(',')}) AND NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=m.user AND e.session=m.session AND e.turn_id=m.turn_id AND (e.note_uid=? OR EXISTS (SELECT 1 FROM notes scope_n WHERE scope_n.user=e.user AND scope_n.bookshelf_uid=? AND scope_n.note_uid=e.note_uid))) ORDER BY m.id DESC LIMIT 20`).all(USER,like,...shelfSessions,scopedNote.bookshelf_uid,scopedNote.bookshelf_uid) : [];
  const pageHits=db.prepare("SELECT 'note' AS kind,n.id,n.note_uid,n.bookshelf_uid,n.title AS ref,p.words,p.page_id,p.position AS page,substr(p.content_md,1,400) AS snippet,n.updated_at AS at FROM note_pages p JOIN notes n ON n.note_uid=p.note_uid AND n.user=p.user WHERE p.user=? AND (p.content_md LIKE ? ESCAPE '\\' OR p.title LIKE ? ESCAPE '\\') ORDER BY n.updated_at DESC LIMIT 20").all(USER,like,like);
  /* 语义相近段落（可选层）：嵌入服务未配置或失败时安静缺席，LIKE 结果照常返回 */
  let embedHits=[];
  try{embedHits=await embed.semantic(USER,q,{limit:6});}catch(e){log('[embed] search 混入失败',e?.message);}
  return json(res, 200, { notes: [...noteHits,...pageHits].slice(0,40), messages: msgHits, semantic: embedHits });
});

/* ---- 用户管理（仅 owner）---- */
route("POST", "/api/users", async ({ req, res, USER }) => {
  if(USER !== "owner") return json(res, 403, { error: "只有主令牌（owner）可以创建用户" });
  const name = JSON.parse(await readBody(req, 4096) || "{}")?.name;
  const uname = String(name || "").trim();
  if(!/^[a-zA-Z0-9_-]{1,32}$/.test(uname)) return json(res, 400, { error: "用户名只能用字母/数字/_/-，长度 1-32" });
  if(uname.toLowerCase() === "owner") return json(res, 400, { error: "owner 是系统保留用户名" });
  const existing = db.prepare("SELECT token, name FROM users WHERE lower(name)=lower(?) ORDER BY rowid LIMIT 1").get(uname);
  if(existing) return json(res, 409, { error: "成员名已存在，请在列表中管理已有成员" });
  const token = crypto.randomBytes(16).toString("hex");
  const member_id = crypto.randomUUID();
  db.prepare("INSERT INTO users (token, name, member_id) VALUES (?, ?, ?)").run(token, uname, member_id);
  log("创建用户:", uname);
  return json(res, 200, { ok: true, user: uname, member_id, token });
});
route("GET", "/api/users", async ({ res, USER }) => {
  if(USER !== "owner") return json(res, 403, { error: "只有主令牌可以查看用户列表" });
  return json(res, 200, { users: db.prepare("SELECT member_id, name, created_at, disabled, version FROM users WHERE lower(name)!='owner' ORDER BY created_at, rowid").all() });
});
for(const endpoint of ["token", "manage"]){
  route("POST", "/api/users/"+endpoint, async ({ req, res, USER }) => {
    if(USER !== "owner") return json(res, 403, { error: "只有主令牌可以管理成员" });
    const body = JSON.parse(await readBody(req, 4096) || "{}");
    if(!body || typeof body.member_id !== "string" || !Number.isSafeInteger(body.version)) return json(res, 400, { error: "成员标识或版本无效" });
    const member = db.prepare("SELECT * FROM users WHERE member_id=? AND lower(name)!='owner'").get(body.member_id);
    if(!member) return json(res, 404, { error: "成员不存在" });
    if(member.version !== body.version) return json(res, 409, { error: "成员状态已变化，请刷新列表后重试" });
    if(endpoint === "token"){
      if(member.disabled) return json(res, 409, { error: "成员已停用，请先重新启用" });
      return json(res, 200, { token: member.token });
    }
    const action = body.action;
    if(!["rotate", "disable", "enable"].includes(action)) return json(res, 400, { error: "未知操作" });
    if((action === "enable") !== !!member.disabled) return json(res, 409, { error: "成员状态不适合此操作，请刷新列表" });
    const token = action === "disable" ? member.token : crypto.randomBytes(16).toString("hex");
    db.prepare("UPDATE users SET token=?, disabled=?, version=version+1 WHERE member_id=? AND version=?")
      .run(token, action === "disable" ? 1 : 0, member.member_id, member.version);
    return json(res, 200, { ok: true, ...(action === "disable" ? {} : { token }) });
  });
}

/* ---- 运行日志 ---- */
route("POST", "/api/logs", async ({ req, res, USER }) => {
  const entries = JSON.parse(await readBody(req));
  const list = Array.isArray(entries) ? entries : [entries];
  if(list.length > 500) return json(res, 413, { error:"单次最多写入 500 条日志" });
  const stmt = db.prepare("INSERT INTO events (user, level, tag, detail) VALUES (?, ?, ?, ?)");
  db.exec("BEGIN");   // 批量日志一条事务：失败整体回滚，也避免逐条自动提交的开销
  try{
    for(const e of list) stmt.run(USER, String(e.level || "INFO").slice(0,10), String(e.tag || "").slice(0,60), String(e.detail || "").slice(0, 2000));
    db.exec("COMMIT");
  }catch(e){ db.exec("ROLLBACK"); throw e; }
  return json(res, 200, { ok: true, count: list.length });
});
route("GET", "/api/logs", async ({ u, res, USER }) => {
  const limit = clampLimit(u.searchParams.get("limit"), 200, 1000);
  const rows = db.prepare("SELECT level, tag, detail, created_at FROM events WHERE user=? ORDER BY id DESC LIMIT ?").all(USER, limit);
  return json(res, 200, { logs: rows });
});
route("DELETE", "/api/logs", async ({ res, USER }) => {
  db.prepare("DELETE FROM events WHERE user=?").run(USER);
  log("日志已清空:", USER);
  return json(res, 200, { ok: true });
});

/* ---- 网络搜索 ---- */
route("POST", "/api/search", async ({ req, res, USER }) => {
  const controller=new AbortController(),abort=()=>controller.abort();res.once('close',abort);
  try{
    const input=JSON.parse(await readBody(req,65536));
    const raw = await webSearch(input,5,controller.signal,USER);
    return json(res, 200, { raw,result:JSON.parse(raw) });
  }catch(err){
    if(!controller.signal.aborted)return json(res,err.status||502,{error:err.message,code:err.code||'SEARCH_FAILED'});
  }finally{res.off('close',abort);}
});

/* ---- 网页正文提取 ---- */
route("POST", "/api/extract", async ({ req, res, USER }) => {
  const controller=new AbortController(),abort=()=>controller.abort();res.once('close',abort);
  try{
    const input=JSON.parse(await readBody(req,65536));
    const raw = await webExtract(input,controller.signal,USER);
    return json(res, 200, { raw,result:JSON.parse(raw) });
  }catch(err){
    if(!controller.signal.aborted)return json(res,err.status||502,{error:err.message,code:err.code||'SEARCH_FAILED'});
  }finally{res.off('close',abort);}
});

/* ---- 图片生成 ---- */
route("POST", "/api/image", async ({ req, res, USER }) => {
  const controller=new AbortController(),abort=()=>controller.abort(new Error('Client disconnected'));
  res.once('close',abort);res.setHeader('Cache-Control','no-store');
  try{
    const body=JSON.parse(await readBody(req,65536));
    const {dataUrl,model}=await antigravity.generateImage(USER,body?.prompt,{aspectRatio:body?.aspect_ratio,signal:controller.signal});
    controller.signal.throwIfAborted();
    const url=await saveDataUrlImage(dataUrl,USER);
    if(controller.signal.aborted)return;
    log("image OK:",model);
    return json(res,200,{url,model});
  }catch(err){
    if(controller.signal.aborted)return;
    const message=err instanceof ProviderError?err.message:'Google 图片生成未完成，请重试。';
    return json(res,err instanceof ProviderError||err instanceof HttpError?err.status:err instanceof SyntaxError?400:502,{error:message});
  }finally{res.off('close',abort);}
});

/* ---- 图片/语音落盘 ---- */
route("POST", "/api/upload_image", async ({ req, res, USER }) => {
  const { dataUrl } = JSON.parse(await readBody(req, 140 * 1024 * 1024));
  if(!dataUrl) return json(res, 400, { error: "dataUrl required" });
  try{
    const url = await saveDataUrlImage(dataUrl,USER);
    log("upload_image OK:", url);
    return json(res, 200, { url });
  }catch(err){
    log("upload_image FAIL:", String(err.message).slice(0, 150));
    return json(res, 500, { error: err.message });
  }
});

/* ---------- HTTP / HTTPS 共用路由与鉴权 ---------- */
const EXTRA_ORIGINS = new Set(String(process.env.ALONGSIDE_ALLOWED_ORIGINS || "")
  .split(",").map(s => s.trim()).filter(Boolean));
const handleRequest = async (req, res) => {
  try{
    // Use the actual socket, never client-supplied X-Forwarded-Proto.
    const protocol = req.socket.encrypted ? 'https:' : 'http:';
    let u;
    try{ u = new URL(req.url, protocol + "//localhost:" + req.socket.localPort); }
    catch(e){ throw new HttpError(400, "invalid request URL"); }
    res.setHeader("X-Content-Type-Options", "nosniff");
    /* 同源部署无需 CORS。只有当前 Host 对应的 origin 或显式 allowlist（ALONGSIDE_ALLOWED_ORIGINS）
       才允许跨源 API。浏览器扩直存通路已弃用（2026-10-06，改用 WebLink 转 md + 拖拽入库），
       chrome-extension:// 放行一并移除——缩小无谓的跨源攻击面。 */
    const origin = req.headers.origin;
    const sameOrigin = origin && origin === protocol + "//" + req.headers.host;
    const corsAllowed = !origin || sameOrigin || EXTRA_ORIGINS.has(origin);
    if(origin && corsAllowed){
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Alongside-Token");
      res.setHeader("Vary", "Origin");
    }
    if(req.method === "OPTIONS"){
      if(!corsAllowed) return json(res, 403, { error:"origin not allowed" });
      res.writeHead(204); return res.end();
    }
    /* API 鉴权：无/错令牌一律 401；不在 allowlist 的跨源请求直接拒绝。 */
    let USER = null;
    if(u.pathname.startsWith("/api/")){
      if(origin && !corsAllowed) return json(res, 403, { error:"origin not allowed" });
      USER = authUser(req, u);
      if(!USER) return json(res, 401, { error: "unauthorized：缺少或错误的访问令牌" });
      issueImageCookie(req,res,USER);
    }

    const match = ROUTES.find(r => r.pathname === u.pathname && r.method === req.method);
    if(match) return await match.handler({ req, res, u, USER });

    /* ---- 静态文件：严格白名单，运行时数据与源码永不经 HTTP 暴露 ---- */
    if(!["GET", "HEAD"].includes(req.method)) return json(res, 405, { error:"method not allowed" });
    let pathname;
    try{ pathname = decodeURIComponent(u.pathname); }
    catch(e){ throw new HttpError(400, "invalid path encoding"); }
    const publicFiles = new Map([
      ["/", "alongside-notes.html"],
      ["/alongside-notes.html", "alongside-notes.html"],
      ["/alongside-host.js", "alongside-host.js"],
      ["/alongside-host.css", "alongside-host.css"],
      ["/alongside-pm.js", "alongside-pm.js"],
      ["/alongside-md.js", "alongside-md.js"],
      ["/alongside-core.js", "alongside-core.js"],
      ["/alongside-pm.css", "alongside-pm.css"],
      ["/vendor/mermaid.min.js", "vendor/mermaid.min.js"],   // 本地优先：mermaid 11.17.2 已 vendored，离线可用
      ["/vendor/mammoth.browser.min.js", "vendor/mammoth.browser.min.js"], // 本地优先：Word .docx 导入（docx→HTML）
      ["/vendor/turndown.js", "vendor/turndown.js"],          // 本地优先：HTML→Markdown（Word 导入后转正文存储）
    ]);
    let file = publicFiles.get(pathname);
    if(!file && /^\/images\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pathname)){
      const user=imageUser(req,u),name=pathname.slice('/images/'.length);
      if(!user)return json(res,401,{error:'图片需要登录'});
      if(!db.prepare('SELECT 1 FROM image_owners WHERE name=? AND user=?').get(name,user))return json(res,404,{error:'图片不存在或无权访问'});
      const buf=await fs.promises.readFile(path.join(IMG_DIR,name)).catch(()=>null);
      if(!buf)return json(res,404,{error:'图片不存在'});
      const ext=name.split('.').pop().toLowerCase();
      const type=({'png':'image/png','jpg':'image/jpeg','jpeg':'image/jpeg','webp':'image/webp','gif':'image/gif','avif':'image/avif','bmp':'image/bmp','wav':'audio/wav','mp3':'audio/mpeg','ogg':'audio/ogg','ogv':'video/ogg','m4a':'audio/mp4','flac':'audio/flac','aac':'audio/aac','opus':'audio/opus','webm':'audio/webm','mp4':'video/mp4','mov':'video/quicktime','avi':'video/x-msvideo'})[ext]||'application/octet-stream';
      /* file- 前缀附件（xlsx/docx/pdf/zip…）永不内联渲染：强制下载，杜绝上传
         HTML/SVG 变体在本源执行的存储型 XSS；同时绕过 mime 仿百。 */
      const attachment=name.startsWith('file-');
      res.writeHead(200,{'Content-Type':attachment?'application/octet-stream':type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Accept-Ranges':'bytes',...(attachment?{'Content-Disposition':'attachment; filename="'+name+'"'}:{})});
      return res.end(req.method==='HEAD'?undefined:buf);
    }
    // BN 构建产物的哈希名字体：文件名即白名单（哈希名不可预测，禁止路径分隔与点前缀）
    if(!file && /^\/bn-assets\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pathname)) file = pathname.slice(1);
    // 本地优先：Phosphor 图标字体已 vendored，离线可用
    if(!file && /^\/vendor\/phosphor\/(regular|fill)\/(?:style\.css|Phosphor(?:-Fill)?\.(?:woff2|woff|ttf|svg))$/.test(pathname)) file = pathname.slice(1);
    // Only vendored PDF runtime files, not originals, maps, sandbox or node_modules.
    if(!file && /^\/vendor\/pdfjs\/(?:pdf(?:\.worker)?\.min\.mjs|(?:cmaps|standard_fonts|iccs)\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:bcmap|pfb|ttf|icc)|wasm\/(?:jbig2|openjpeg)(?:\.wasm|_nowasm_fallback\.js)|wasm\/qcms_bg\.wasm)$/.test(pathname))file=pathname.slice(1);
    if(!file){ res.writeHead(404, {"Cache-Control":"no-store"}); return res.end("not found"); }
    return serveStatic(req, res, file);
  }catch(err){
    log("ERR:", err.message);
    if(res.headersSent){ try{ res.end(); }catch(e){} return; }
    const status = err.status || (err instanceof SyntaxError ? 400 : 500);
    // CAS 冲突需要带 version 回客户端，形状与前面的 409 {error,id,note_uid,version} 一致。
    if(err.status === 409 && err.version !== undefined)
      return json(res, 409, { error: err.message, id: err.id, note_uid: err.note_uid, version: err.version });
    // 放弃请求体（413/408）时连连接一起收掉：剩下的上传流继续占着 socket 就是攻击面。
    if(req.abortedBody && (status === 413 || status === 408))
      return teardownAfterAbort(res, status, { error: err.message });
    json(res, status, { error: err.message });
  }
};

const listeners = [];
if(tlsOptions) listeners.push({server:https.createServer(tlsOptions, handleRequest), protocol:'https', port:httpsPort});
if(!HTTP_DISABLED) listeners.push({server:http.createServer(handleRequest), protocol:'http', port:PORT});
for(const {server, protocol, port} of listeners){
  // HTTP 端口自适应：被占用（EADDRINUSE）时顺延到下一个端口；HTTPS 保持原行为。
  // ALONGSIDE_STRICT_PORT=1（桌面 server-runner 注入）时禁止顺延：选好的端口绑定失败
  // 就直接退出，避免静默漂到别的端口后、就绪探针被同端口上的其它服务（如 WSL
  // mirrored 网络里的同名服务）代答，造成桌面窗口连到另一个实例的库。
  const STRICT_PORT = process.env.ALONGSIDE_STRICT_PORT === '1';
  const maxPortAttempts = protocol === 'http' && !STRICT_PORT ? (parseInt(process.env.ALONGSIDE_PORT_ATTEMPTS, 10) || 10) : 0;
  let portAttempt = 1;
  const tryListen = p => {
    server.once('error', err => {
      if(err.code === 'EADDRINUSE' && portAttempt++ < maxPortAttempts){
        console.error(protocol.toUpperCase() + ' listener failed: 端口 ' + p + ' 被占用（EADDRINUSE），顺延尝试 ' + (p + 1));
        tryListen(p + 1);
      } else {
        console.error(protocol.toUpperCase() + ' listener failed:', err.code || err.message);
        process.exit(1);
      }
    });
    server.listen(p, HOST, () => {
      const host = HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST.includes(':') ? '[' + HOST + ']' : HOST;
      log("并肩桥接服务已启动（侦听 " + HOST + "）: " + protocol + "://" + host + ":" + p + "/alongside-notes.html");
    });
  };
  tryListen(port);
}
/* 退出时回收后台设施：保护定时器与备份 worker、任务调度定时器与运行中任务中止。
   两个安装器都返回 close()，此前未接线；SIGKILL 之外的所有退出路径都会走到。 */
const shutdown=()=>{try{skills.close();}catch(e){}try{protection.close();}catch(e){}try{tasks.close();}catch(e){}};
process.once('exit',shutdown);
process.once('SIGTERM',()=>{shutdown();process.exit(0);});
/* 兼底（审查#1）：未处理的 rejection 不再按 Node 22 默认行为击落桥接服务；
   记录后继续服务——本地单用户场景下可用性优先，具体错误在日志里可见。 */
process.on('unhandledRejection',e=>{console.error('[bridge] unhandledRejection:',e&&(e.stack||e.message||e));});
process.once('SIGINT',()=>{shutdown();process.exit(0);});
log("数据库: " + DB_PATH + "（完整对话历史 + 笔记 + 运行日志）");
/* 分发安全：令牌只在首次生成时全量展示供保存；此后（及桌面版 bridge.log）一律掩码，
   避免长期驻留在终端日志/截图中。完整令牌始终在 .alongside-token（0600）。 */
log("访问令牌:", process.env.ALONGSIDE_DATA_DIR
  ? BRIDGE_TOKEN.slice(0, 8) + "…（已隐藏；Alt 菜单「复制访问令牌」，或见数据目录 .alongside-token）"
  : TOKEN_FRESH
    ? BRIDGE_TOKEN + "（本次新生成，请立即保存；下次启动起将只显示前 8 位）"
    : BRIDGE_TOKEN.slice(0, 8) + "…（已隐藏；完整令牌见桥接目录 .alongside-token，或 ALONGSIDE_TOKEN 环境变量指定）");
log("  ↑ 浏览器首次打开页面时粘贴一次即可（长期保存在桥接目录 .alongside-token，环境变量 ALONGSIDE_TOKEN 可覆盖）");
