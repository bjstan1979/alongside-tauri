#!/usr/bin/env node
/* 并肩 · 本地桥接服务（含 SQLite 数据库）
   职责：
   1. 静态托管 alongside-notes.html（含 /images/ 下落盘图片）
   2. 调用本机 mmx CLI 生成图片
   3. anysearch CLI 网络搜索
   4. SQLite 数据库：完整对话历史 + 笔记 + 运行日志（代替浏览器 localStorage）
   用法：node alongside-bridge.js [端口]   （默认 8787）
   浏览器打开 http://localhost:8787/alongside-notes.html
   数据库文件：同目录 alongside.db，可直接用 sqlite3 命令查看 */
"use strict";
const http = require("http");
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");

const PORT = parseInt(process.argv[2]) || 8787;
const ROOT = __dirname;
const DB_PATH = path.join(ROOT, "alongside.db");
const MEMORY_PATH = path.join(ROOT, "memory.md");
function memoryPathFor(uid){ return uid === "owner" ? MEMORY_PATH : path.join(ROOT, "memory-" + uid + ".md"); }
const IMG_DIR = path.join(ROOT, "images");

/* ---------- 访问令牌 ----------
   首次启动自动生成并保存 .alongside-token（0600），环境变量 ALONGSIDE_TOKEN 可覆盖。
   所有 /api/* 请求需带 X-Alongside-Token 头（或 ?token= 查询参数，供 sendBeacon 等
   无法设头的场景）。静态文件（页面/图片）不设防：<img> 无法携带请求头。 */
const TOKEN_PATH = path.join(ROOT, ".alongside-token");
function loadOrCreateToken(){
  if(process.env.ALONGSIDE_TOKEN) return String(process.env.ALONGSIDE_TOKEN);
  try{ const t = fs.readFileSync(TOKEN_PATH, "utf8").trim(); if(t) return t; }catch(e){}
  const t = crypto.randomBytes(16).toString("hex");
  fs.writeFileSync(TOKEN_PATH, t + "\n", { mode: 0o600 });
  try{ fs.chmodSync(TOKEN_PATH, 0o600); }catch(e){}
  return t;
}
const BRIDGE_TOKEN = loadOrCreateToken();
/* ---- 多用户：主令牌（.alongside-token/env）为 owner；其它用户令牌存 users 表，数据按用户隔离 ---- */
function authUser(req, u){
  const given = String(req.headers["x-alongside-token"] || u.searchParams.get("token") || "");
  if(given === BRIDGE_TOKEN) return "owner";
  const row = db.prepare("SELECT name FROM users WHERE token = ?").get(given);
  return row ? row.name : null;
}

function log(...a){ console.log(new Date().toLocaleTimeString("zh-CN", {hour12:false}), ...a); }

/* ---------- 数据库 ---------- */
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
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
    session TEXT NOT NULL,              -- 与对话的 session 一一对应
    title TEXT NOT NULL,
    content_md TEXT NOT NULL,           -- Markdown 全文
    content_html TEXT,                  -- 工作区 HTML（恢复用）
    words INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_notes_session ON notes(session, id);
  CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session, id);
  CREATE INDEX IF NOT EXISTS idx_events_id ON events(id DESC);
`);
/* 增量迁移：旧数据库保留原消息，新字段用于标准工具回合。 */
for(const [name, type] of [
  ["turn_id","TEXT"], ["request_id","TEXT"], ["tool_call_id","TEXT"],
  ["tool_name","TEXT"], ["tool_calls_json","TEXT"], ["status","TEXT"],
]){
  try{ db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${type}`); }catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
}
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_messages_turn ON messages(session, turn_id, id);
`);
/* notes(session,title) 唯一约束：先尝试建索引；老库存在重复行时先去重（保留最新一篇）再建。
   此前的 SELECT-then-INSERT upsert 在并发保存时可产生重复笔记。 */
try{
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_session_title ON notes(session, title)`);
}catch(e){
  if(/UNIQUE constraint failed/i.test(e.message)){
    db.exec(`DELETE FROM notes WHERE id NOT IN (
      SELECT id FROM notes n WHERE NOT EXISTS (
        SELECT 1 FROM notes m WHERE m.session = n.session AND m.title = n.title
          AND (m.updated_at > n.updated_at OR (m.updated_at = n.updated_at AND m.id > n.id))
      )
    )`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_session_title ON notes(session, title)`);
    log("notes 表历史重复行已去重，唯一索引建立完成");
  } else { throw e; }
}
db.exec(`DROP INDEX IF EXISTS idx_events_id;`);   // 冗余：rowid 主键已覆盖同一查询路径

/* ---- 多用户数据迁移：老数据全部归 owner ---- */
db.exec(`CREATE TABLE IF NOT EXISTS users (
  token TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime'))
)`);
for(const tbl of ["notes", "messages"]){
  try{ db.exec(`ALTER TABLE ${tbl} ADD COLUMN user TEXT`); }catch(e){ if(!/duplicate column/i.test(e.message)) throw e; }
}
db.exec(`UPDATE notes SET user='owner' WHERE user IS NULL; UPDATE messages SET user='owner' WHERE user IS NULL;`);
db.exec(`DROP INDEX IF EXISTS idx_notes_session_title;`);
try{
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_user_session_title ON notes(user, session, title)`);
}catch(e){
  if(/UNIQUE constraint failed/i.test(e.message)){
    db.exec(`DELETE FROM notes WHERE id NOT IN (
      SELECT id FROM notes n WHERE NOT EXISTS (
        SELECT 1 FROM notes m WHERE m.user = n.user AND m.session = n.session AND m.title = n.title
          AND (m.updated_at > n.updated_at OR (m.updated_at = n.updated_at AND m.id > n.id))
      )
    )`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_user_session_title ON notes(user, session, title)`);
    log("notes 历史重复行已去重，用户级唯一索引建立完成");
  } else { throw e; }
}
db.exec(`CREATE INDEX IF NOT EXISTS idx_messages_user_session ON messages(user, session, id)`);
db.exec(`INSERT INTO state (key, value) SELECT 'cur_session_owner', value FROM state WHERE key='current_session'
  AND NOT EXISTS (SELECT 1 FROM state WHERE key='cur_session_owner')`);
log("数据库就绪:", DB_PATH);

function readBody(req, limit = 8 * 1024 * 1024){
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", c => {
      body += c;
      if(body.length > limit){
        req.destroy();
        reject(new Error("请求体超过 " + Math.round(limit/1024/1024) + "MB 上限"));   // 立即 settle，避免请求悬挂
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}
function json(res, code, obj){
  res.writeHead(code, {"Content-Type": "application/json; charset=utf-8"});
  res.end(JSON.stringify(obj));
}

/* ---------- AnySearch 网络搜索与网页正文提取 ---------- */
const ANYSEARCH = path.join(os.homedir(), ".agents/skills/anysearch/scripts/anysearch_cli.py");
function runAnySearch(args, timeout = 60000, maxBuffer = 4 * 1024 * 1024){
  return new Promise((resolve, reject) => {
    execFile("python3", [ANYSEARCH, ...args],
      { timeout, maxBuffer, cwd: path.dirname(ANYSEARCH) },
      (err, stdout, stderr) => {
        if(err && !stdout) return reject(new Error(err.message + (stderr ? " " + stderr.slice(0, 300) : "")));
        resolve(stdout || "");
      });
  });
}
function webSearch(query, maxResults = 5){
  return runAnySearch(["search", String(query).slice(0, 300), "--max_results", String(maxResults)]);
}
function webExtract(url){
  let parsed;
  try{ parsed = new URL(String(url)); }
  catch(e){ return Promise.reject(new Error("无效的网址")); }
  if(!["http:", "https:"].includes(parsed.protocol)) return Promise.reject(new Error("只支持 http 或 https 网址"));
  if(parsed.username || parsed.password) return Promise.reject(new Error("网址不能包含登录凭据"));
  return runAnySearch(["extract", "--url", parsed.href], 90000, 8 * 1024 * 1024);
}

/* ---------- mmx 图片生成 ---------- */
function generateImage(prompt){
  return new Promise((resolve, reject) => {
    const out = path.join(os.tmpdir(), "alongside-img-" + Date.now() + "-" + Math.round(Math.random()*1e6) + ".png");
    const args = ["image", "generate", "--prompt", prompt, "--out", out, "--quiet", "--non-interactive", "--timeout", "240"];
    log("mmx:", args.join(" ").slice(0, 120) + "…");
    execFile("mmx", args, { timeout: 250000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if(err) return reject(new Error(err.message + (stderr ? "\n" + stderr.slice(0, 300) : "")));
      fs.readFile(out, (e2, buf) => {
        fs.unlink(out, ()=>{});
        if(e2) return reject(new Error("生成成功但读取图片失败：" + e2.message));
        resolve("data:image/png;base64," + buf.toString("base64"));
      });
    });
  });
}

/* ---------- base64 图片落盘（P1-3：避免 dataUrl 撑爆 localStorage） ---------- */
function saveDataUrlImage(dataUrl){
  return new Promise((resolve, reject) => {
    const m = /^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/.exec(String(dataUrl || ""));
    if(!m) return reject(new Error("无效的 dataUrl"));
    const ext = m[1] === "jpeg" ? "jpg" : m[1];
    let buf;
    try{ buf = Buffer.from(m[2], "base64"); }catch(e){ return reject(e); }
    if(!buf || !buf.length) return reject(new Error("空图片数据"));
    const name = "img-" + Date.now() + "-" + Math.round(Math.random() * 1e6) + "." + ext;
    fs.mkdir(IMG_DIR, { recursive: true }, (e1) => {
      if(e1) return reject(e1);
      fs.writeFile(path.join(IMG_DIR, name), buf, (e2) => {
        if(e2) return reject(e2);
        resolve("/images/" + name);
      });
    });
  });
}

/* ---------- HTTP 服务 ---------- */
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost:" + PORT);
  /* CORS：回显请求来源（含局域网 IP 访问）。
     信任当前网络内来源；静态文件同源无 CORS 需求，此头仅对跨源 API 调用生效 */
  const origin = req.headers.origin;
  if(origin && /^https?:\/\//.test(origin)){
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Alongside-Token");
    res.setHeader("Vary", "Origin");
  }
  if(req.method === "OPTIONS"){ res.writeHead(204); return res.end(); }
  /* API 鉴权：无/错令牌一律 401（静态文件不设防，页面本身要能加载才能出登录框） */
  let USER = null;
  if(u.pathname.startsWith("/api/")){
    USER = authUser(req, u);
    if(!USER) return json(res, 401, { error: "unauthorized：缺少或错误的访问令牌" });
  }

  try{
    /* ---- 跨会话长期记忆 ---- */
    if(u.pathname === "/api/memory" && req.method === "GET"){
      try{
        const content = fs.readFileSync(memoryPathFor(USER), "utf8");
        return json(res, 200, { content });
      }catch(err){
        if(err.code === "ENOENT") return json(res, 200, { content:"" });
        throw err;
      }
    }
    if(u.pathname === "/api/memory" && req.method === "POST"){
      const { content, expected_content } = JSON.parse(await readBody(req) || "{}");
      if(typeof content !== "string") return json(res, 400, { error:"content required" });
      if(Buffer.byteLength(content, "utf8") > 256 * 1024) return json(res, 413, { error:"memory too large" });
      let current = "";
      const memPath = memoryPathFor(USER);
      try{ current = fs.readFileSync(memPath, "utf8"); }catch(err){ if(err.code !== "ENOENT") throw err; }
      if(typeof expected_content === "string" && expected_content !== current){
        return json(res, 409, { error:"memory changed", content:current });
      }
      const tmp = memPath + ".tmp-" + process.pid + "-" + Date.now();
      fs.writeFileSync(tmp, content, "utf8");
      fs.renameSync(tmp, memPath);
      log("长期记忆已保存:", content.length + "字符");
      return json(res, 200, { ok:true });
    }

    /* ---- 对话历史 ---- */
    if(u.pathname === "/api/messages" && req.method === "POST"){
      const b = JSON.parse(await readBody(req));
      if(!b.role || (!b.text && !b.tool_calls)) return json(res, 400, { error: "role and text/tool_calls required" });
      const r = db.prepare(`INSERT INTO messages
        (user, session, role, quote, text, meta, turn_id, request_id, tool_call_id, tool_name, tool_calls_json, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(USER, String(b.session || "default"), String(b.role), b.quote ? String(b.quote) : null,
          String(b.text || ""), b.meta ? JSON.stringify(b.meta) : null,
          b.turn_id ? String(b.turn_id) : null, b.request_id ? String(b.request_id) : null,
          b.tool_call_id ? String(b.tool_call_id) : null, b.tool_name ? String(b.tool_name) : null,
          b.tool_calls ? JSON.stringify(b.tool_calls) : null, b.status ? String(b.status) : null);
      return json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
    }
    if(u.pathname === "/api/messages" && req.method === "GET"){
      const limit = Math.min(parseInt(u.searchParams.get("limit")) || 100, 1000);
      const turnLimit = Math.min(parseInt(u.searchParams.get("turns")) || 0, 50);
      const session = u.searchParams.get("session");
      const cols = "id, session, role, quote, text, meta, turn_id, request_id, tool_call_id, tool_name, tool_calls_json, status, created_at";
      let rows = session
        ? db.prepare(`SELECT ${cols} FROM messages WHERE user=? AND session=? ORDER BY id DESC LIMIT ?`).all(USER, String(session), limit)
        : db.prepare(`SELECT ${cols} FROM messages WHERE user=? ORDER BY id DESC LIMIT ?`).all(USER, limit);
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
      return json(res, 200, { messages: rows });
    }
    // 开新会话（翻篇）：不动旧数据，只是后续消息归属新 session
    if(u.pathname === "/api/session" && req.method === "POST"){
      const { action, session } = JSON.parse(await readBody(req));
      if(action === "new"){
        const s = "s-" + Date.now();
        db.prepare("INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run("cur_session_" + USER, s);
        log("新会话:", s);
        return json(res, 200, { session: s });
      }
      if(action === "set" && session){
        db.prepare("INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run("cur_session_" + USER, String(session));
        return json(res, 200, { session: String(session) });
      }
      return json(res, 400, { error: "unknown action" });
    }
    if(u.pathname === "/api/session" && req.method === "GET"){
      const row = db.prepare("SELECT value FROM state WHERE key=?").get("cur_session_" + USER);
      return json(res, 200, { session: row?.value || null });
    }

    /* ---- 笔记存取 ---- */
    if(u.pathname === "/api/notes" && req.method === "POST"){
      const b = JSON.parse(await readBody(req));
      if(!b.title || !b.content_md) return json(res, 400, { error: "title and content_md required" });
      const words = (String(b.content_md).match(/[\u4e00-\u9fa5a-zA-Z0-9]/g) || []).length;
      // upsert：同 session 已有该标题则更新，否则新建
      const existing = db.prepare("SELECT id FROM notes WHERE user=? AND session=? AND title=?").get(USER, String(b.session||"default"), String(b.title));
      if(existing){
        db.prepare("UPDATE notes SET content_md=?, content_html=?, words=?, updated_at=datetime('now','localtime') WHERE id=?")
          .run(String(b.content_md), b.content_html ? String(b.content_html) : null, words, existing.id);
        return json(res, 200, { ok: true, id: existing.id, updated: true });
      }
      try{
        const r = db.prepare("INSERT INTO notes (user, session, title, content_md, content_html, words) VALUES (?, ?, ?, ?, ?, ?)")
          .run(USER, String(b.session||"default"), String(b.title), String(b.content_md), b.content_html ? String(b.content_html) : null, words);
        log("笔记保存:", String(b.title).slice(0, 30), words + "字");
        return json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
      }catch(e){
        // 唯一索引冲突 = 极端并发下 SELECT-then-INSERT 竞态：改为更新已有行
        if(!/UNIQUE constraint failed/i.test(e.message)) throw e;
        const ex = db.prepare("SELECT id FROM notes WHERE user=? AND session=? AND title=?").get(USER, String(b.session||"default"), String(b.title));
        db.prepare("UPDATE notes SET content_md=?, content_html=?, words=?, updated_at=datetime('now','localtime') WHERE id=?")
          .run(String(b.content_md), b.content_html ? String(b.content_html) : null, words, ex.id);
        return json(res, 200, { ok: true, id: ex.id, updated: true });
      }
    }
    if(u.pathname === "/api/notes" && req.method === "GET"){
      // 列表（供 AI 查询"我有哪些笔记"）与搜索
      const q = u.searchParams.get("q");
      const limit = Math.min(parseInt(u.searchParams.get("limit")) || 50, 200);
      let rows;
      if(q){
        const like = "%" + q + "%";
        rows = db.prepare(
          "SELECT id, session, title, words, substr(content_md,1,500) as excerpt, created_at, updated_at FROM notes WHERE user=? AND (title LIKE ? OR content_md LIKE ?) ORDER BY updated_at DESC LIMIT ?"
        ).all(USER, like, like, limit);
      } else {
        rows = db.prepare(
          "SELECT id, session, title, words, substr(content_md,1,300) as excerpt, created_at, updated_at FROM notes WHERE user=? ORDER BY updated_at DESC LIMIT ?"
        ).all(USER, limit);
      }
      return json(res, 200, { notes: rows });
    }
    if(u.pathname === "/api/notes/get" && req.method === "POST"){
      const { id, title, session } = JSON.parse(await readBody(req));
      let row;
      if(id) row = db.prepare("SELECT * FROM notes WHERE id=? AND user=?").get(Number(id), USER);
      else if(session) row = db.prepare("SELECT * FROM notes WHERE user=? AND session=? ORDER BY updated_at DESC, id DESC LIMIT 1").get(USER, String(session));
      else if(title) row = db.prepare("SELECT * FROM notes WHERE user=? AND title=? ORDER BY updated_at DESC LIMIT 1").get(USER, String(title));
      if(!row) return json(res, 404, { error: "笔记不存在" });
      return json(res, 200, { note: row });
    }
    if(u.pathname === "/api/notes" && req.method === "DELETE"){
      const { id } = JSON.parse(await readBody(req) || "{}");
      if(!id) return json(res, 400, { error: "id required" });
      const r = db.prepare("DELETE FROM notes WHERE id=? AND user=?").run(Number(id), USER);
      if(!r.changes) return json(res, 404, { error: "笔记不存在" });
      log("笔记删除 id=" + id, "by", USER);
      return json(res, 200, { ok: true });
    }
    // 兼容路由：历史测试脚本用 POST /api/notes/delete（DELETE 方法在 sendBeacon 等场景不便）；等价转发
    if(u.pathname === "/api/notes/delete" && req.method === "POST"){
      const { id } = JSON.parse(await readBody(req) || "{}");
      if(!id) return json(res, 400, { error: "id required" });
      const r = db.prepare("DELETE FROM notes WHERE id=? AND user=?").run(Number(id), USER);
      if(!r.changes) return json(res, 404, { error: "笔记不存在" });
      log("笔记删除(兼容路由) id=" + id, "by", USER);
      return json(res, 200, { ok: true });
    }
    if(u.pathname === "/api/notes/search" && req.method === "POST"){
      // 全文搜索（对话+笔记一起搜，供 AI 回答"我当时写了什么/说过什么"）
      const { q } = JSON.parse(await readBody(req) || "{}");
      if(!q) return json(res, 400, { error: "q required" });
      const like = "%" + q + "%";
      const noteHits = db.prepare(
        "SELECT 'note' as kind, id, title as ref, substr(content_md, 1, 400) as snippet, updated_at as at FROM notes WHERE user=? AND (content_md LIKE ? OR title LIKE ?) ORDER BY updated_at DESC LIMIT 20"
      ).all(USER, like, like);
      const msgHits = db.prepare(
        "SELECT 'message' as kind, id, session as ref, substr(text, 1, 400) as snippet, created_at as at FROM messages WHERE user=? AND text LIKE ? ORDER BY id DESC LIMIT 20"
      ).all(USER, like);
      return json(res, 200, { notes: noteHits, messages: msgHits });
    }

    /* ---- 用户管理（仅 owner）---- */
    if(u.pathname === "/api/users" && req.method === "POST"){
      if(USER !== "owner") return json(res, 403, { error: "只有主令牌（owner）可以创建用户" });
      const { name } = JSON.parse(await readBody(req) || "{}");
      const uname = String(name || "").trim();
      if(!/^[a-zA-Z0-9_-]{1,32}$/.test(uname)) return json(res, 400, { error: "用户名只能用字母/数字/_/-，长度 1-32" });
      const existing = db.prepare("SELECT token FROM users WHERE name=?").get(uname);
      if(existing) return json(res, 200, { ok: true, user: uname, token: existing.token, existed: true });
      const token = crypto.randomBytes(16).toString("hex");
      db.prepare("INSERT INTO users (token, name) VALUES (?, ?)").run(token, uname);
      log("创建用户:", uname);
      return json(res, 200, { ok: true, user: uname, token });
    }
    if(u.pathname === "/api/users" && req.method === "GET"){
      if(USER !== "owner") return json(res, 403, { error: "只有主令牌可以查看用户列表" });
      return json(res, 200, { users: db.prepare("SELECT name, token, created_at FROM users ORDER BY created_at").all() });
    }

    /* ---- 运行日志 ---- */
    if(u.pathname === "/api/logs" && req.method === "POST"){
      const entries = JSON.parse(await readBody(req));
      const list = Array.isArray(entries) ? entries : [entries];
      const stmt = db.prepare("INSERT INTO events (level, tag, detail) VALUES (?, ?, ?)");
      db.exec("BEGIN");   // 批量日志一条事务：失败整体回滚，也避免逐条自动提交的开销
      try{
        for(const e of list) stmt.run(String(e.level || "INFO").slice(0,10), String(e.tag || "").slice(0,60), String(e.detail || "").slice(0, 2000));
        db.exec("COMMIT");
      }catch(e){ db.exec("ROLLBACK"); throw e; }
      return json(res, 200, { ok: true, count: list.length });
    }
    if(u.pathname === "/api/logs" && req.method === "GET"){
      const limit = Math.min(parseInt(u.searchParams.get("limit")) || 200, 1000);
      const rows = db.prepare("SELECT level, tag, detail, created_at FROM events ORDER BY id DESC LIMIT ?").all(limit);
      return json(res, 200, { logs: rows });
    }
    if(u.pathname === "/api/logs" && req.method === "DELETE"){
      db.exec("DELETE FROM events");
      log("日志已清空");
      return json(res, 200, { ok: true });
    }

    /* ---- 网络搜索 ---- */
    if(u.pathname === "/api/search" && req.method === "POST"){
      const { query, max_results } = JSON.parse(await readBody(req));
      if(!query) return json(res, 400, { error: "query required" });
      try{
        const raw = await webSearch(query, Math.min(parseInt(max_results) || 5, 10));
        log("search OK:", String(query).slice(0, 50));
        return json(res, 200, { raw });
      }catch(err){
        log("search FAIL:", String(err.message).slice(0, 150));
        return json(res, 500, { error: err.message });
      }
    }

    /* ---- 网页正文提取 ---- */
    if(u.pathname === "/api/extract" && req.method === "POST"){
      const { url } = JSON.parse(await readBody(req) || "{}");
      if(!url) return json(res, 400, { error: "url required" });
      try{
        const raw = await webExtract(url);
        log("extract OK:", String(url).slice(0, 120));
        return json(res, 200, { raw });
      }catch(err){
        log("extract FAIL:", String(err.message).slice(0, 150));
        return json(res, 500, { error: err.message });
      }
    }

    /* ---- 图片生成 ---- */
    if(u.pathname === "/api/image" && req.method === "POST"){
      const { prompt } = JSON.parse(await readBody(req));
      if(!prompt) return json(res, 400, { error: "prompt required" });
      try{
        const dataUrl = await generateImage(String(prompt).slice(0, 2000));
        log("image OK:", String(prompt).slice(0, 60));
        return json(res, 200, { dataUrl });
      }catch(err){
        log("image FAIL:", String(err.message).slice(0, 200));
        return json(res, 500, { error: err.message });
      }
    }

    /* ---- 图片落盘 ---- */
    if(u.pathname === "/api/upload_image" && req.method === "POST"){
      const { dataUrl } = JSON.parse(await readBody(req));
      if(!dataUrl) return json(res, 400, { error: "dataUrl required" });
      try{
        const url = await saveDataUrlImage(dataUrl);
        log("upload_image OK:", url);
        return json(res, 200, { url });
      }catch(err){
        log("upload_image FAIL:", String(err.message).slice(0, 150));
        return json(res, 500, { error: err.message });
      }
    }

    /* ---- 静态文件 ---- */
    let file = u.pathname === "/" ? "/alongside-notes.html" : decodeURIComponent(u.pathname);
    file = path.normalize(file).replace(/^(\.\.[\/\\])+/, "");
    const full = path.join(ROOT, file);
    /* P2-5 路径穿越：path.relative 校验，拒绝 ROOT 之外的任何路径 */
    const rel = path.relative(ROOT, full);
    if(rel.startsWith("..") || path.isAbsolute(rel)){ res.writeHead(403); return res.end(); }
    fs.readFile(full, (err, buf) => {
      if(err){ res.writeHead(404); return res.end("not found"); }
      const ext = path.extname(full).toLowerCase();
      const mime = { ".html":"text/html; charset=utf-8", ".js":"text/javascript", ".css":"text/css", ".png":"image/png", ".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".gif":"image/gif", ".webp":"image/webp", ".md":"text/markdown" }[ext] || "application/octet-stream";
      res.writeHead(200, {"Content-Type": mime, "Cache-Control": "no-store"});
      res.end(buf);
    });
  }catch(err){
    log("ERR:", err.message);
    json(res, 500, { error: err.message });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  log("并肩桥接服务已启动（侦听 0.0.0.0，局域网可访问）: http://localhost:" + PORT + "/alongside-notes.html");
  log("数据库: " + DB_PATH + "（完整对话历史 + 笔记 + 运行日志）");
  log("访问令牌:", BRIDGE_TOKEN);
  log("  ↑ 浏览器首次打开页面时粘贴一次即可（长期保存在桥接目录 .alongside-token，环境变量 ALONGSIDE_TOKEN 可覆盖）");
});
