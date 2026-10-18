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
const { execFile, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");
const {createPages}=require('./alongside-pages.js');

const PORT = parseInt(process.argv[2]) || 8787;
/* 独立任务 worker：主进程只负责 HTTP，调度交给子进程（显式 ALONGSIDE_TASK_WORKER=1）。 */
const TASK_WORKER = process.env.ALONGSIDE_TASK_WORKER === '1';
if(TASK_WORKER) process.env.ALONGSIDE_TASKS_IN_PROCESS = '0';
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
/* users 表高频读的语句提升：鉴权与图片 cookie 签发每请求都要读（旧实现每请求
   fresh prepare 重新编译 SQL）。只提升编译、不做行缓存——外部进程（sqlite3 CLI、
   测试夹具）直接写 users 表是受支持场景（见 schema busy_timeout 注释），任何行
   缓存指纹都难以覆盖不走本进程端点的写入（实测 SET disabled=1 不动 version），
   宁可每请求直查可见最新状态；成员表极小，行读取本身近零成本。 */
let _usersStmt = null;
function activeUsers(){
  return (_usersStmt ||= db.prepare("SELECT name, token, token_sealed FROM users WHERE disabled=0")).all();
}
function userTokenByName(name){
  const row=activeUsers().find(r => r.name === name && String(r.name).toLowerCase() !== "owner");
  if(!row) return null;
  /* 新库只存哈希 + 密文；外部直接写入的明文令牌优先按明文处理（同时使旧图片 cookie 失效）。 */
  if(row.token_sealed && /^[a-f0-9]{64}$/.test(String(row.token))) return secrets.open(row.token_sealed);
  return row.token;
}
function authUser(req, u){
  const given = String(req.headers["x-alongside-token"] || u.searchParams.get("token") || "");
  /* 空令牌永远不是有效身份：users 表允许 NULL/空 token（外部 sqlite3 写入、旧迁移），
     不能让它和空请求头 timingSafeEqual("", "") 意外匹配。 */
  if(!given) return null;
  if(tokenEqual(given, BRIDGE_TOKEN)) return "owner";
  /* 成员令牌同样 timing-safe：取回内存逐项比较，不因前缀不同提前终止。
     历史版本曾允许创建名为 owner 的子用户；此类令牌一律吊销，避免继承主用户权限与数据。
     新库存 SHA-256；兼容外部直接写入的明文令牌（本进程内仍可登录，下次启动时迁移）。 */
  const hashed = secrets.hashToken(given);
  for(const row of activeUsers())
    if(row.token && (tokenEqual(given, row.token) || tokenEqual(hashed, row.token)) && String(row.name).toLowerCase() !== "owner") return row.name;
  return null;
}
const imageSignature = value => crypto.createHmac('sha256',BRIDGE_TOKEN).update('image-only:'+value).digest('base64url');
const imageCookieName = req => req.socket.encrypted?'alongside_image_s':'alongside_image_h';
function issueImageCookie(req,res,user){
  const token=user==='owner'?BRIDGE_TOKEN:userTokenByName(user);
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
    const token=c.user==='owner'?BRIDGE_TOKEN:userTokenByName(c.user);
    return token&&tokenEqual(c.credential,imageSignature(token))?c.user:null;
  }catch{return null;}
}

function log(...a){ console.log(new Date().toLocaleTimeString("zh-CN", {hour12:false}), ...a); }

/* ---------- 数据库 ---------- */
/* 迁移包收编必须在打开数据库之前：校验 .migrate-pending 整包，旧库先备份，再落位 */
adoptPending(DATA, log);
/* ---------- 数据库（schema/迁移见 alongside-bridge-schema.js）---------- */
const db = require('./alongside-bridge-schema.js')({ DB_PATH, DATA, ROOT, IMG_DIR, noteUid, ensureBookshelves, ensureBookshelfSessions, normalizeBookshelfTitles, log });

/* 凭据密钥与一次性迁移：成员令牌转 SHA-256 + 密文，模型配置密钥转 AES-GCM。
   主密钥在 DATA/.alongside-secret（0600）；丢失只影响已保存的 Key/令牌可读性。 */
const { createSecrets } = require('./alongside-secrets.js');
const secrets = createSecrets({ root: DATA, log });
function migrateSecrets(){
  let changed = 0;
  db.exec('BEGIN');
  try{
    for(const row of db.prepare('SELECT rowid,token,token_algo FROM users').all()){
      const raw = String(row.token || '');
      if(!raw){ db.prepare('UPDATE users SET disabled=1 WHERE rowid=?').run(row.rowid); changed++; continue; }
      if(row.token_algo === 'sha256' && /^[a-f0-9]{64}$/.test(raw)) continue;
      db.prepare("UPDATE users SET token=?,token_sealed=?,token_algo='sha256' WHERE rowid=?").run(secrets.hashToken(raw), secrets.seal(raw), row.rowid);
      changed++;
    }
    for(const row of db.prepare('SELECT user,config FROM model_configs').all()){
      let parsed;try{ parsed = JSON.parse(row.config || '{}'); }catch{ continue; }
      const sealed = JSON.stringify(secrets.sealConfig(parsed));
      if(sealed !== row.config){ db.prepare('UPDATE model_configs SET config=? WHERE user=?').run(sealed, row.user); changed++; }
    }
    db.exec('COMMIT');
  }catch(e){ try{ db.exec('ROLLBACK'); }catch{} log('凭据迁移失败：' + (e.message || e)); return; }
  if(changed) log('凭据迁移完成：' + changed + ' 项已加密/哈希');
}
migrateSecrets();

/* ---------- HTTP 基础设施（readBody/CAS/json 等，见 alongside-bridge-httputil.js）---------- */
const { HttpError, CAS_MISS, readBody, teardownAfterAbort, json, literalLike, clampLimit } = require('./alongside-bridge-httputil.js')();

/* ---------- 搜索/媒体/静态（见 alongside-bridge-web/media/static.js）---------- */
const { webSearch, webExtract } = require('./alongside-bridge-web.js')({ db, ROOT, secrets });
const { saveDataUrlImage } = require('./alongside-bridge-media.js')({ db, IMG_DIR });
const { serveStatic } = require('./alongside-bridge-static.js')({ ROOT });

/* ---------- 路由表：声明式注册 + 请求上下文 ----------
   handler 统一收到 ctx = { req, res, u, USER }；USER 由入口一次性鉴权解出后显式传入。
   教训：旧实现的 deleteNote 是模块级函数却引用请求回调内的 let USER，
   严格模式必抛 ReferenceError，笔记删除整链 500（隐式共享上下文缺陷类）。
   未匹配路由的请求落到末尾静态白名单分支（与历史行为一致：
   API 路径 + 未注册方法 → 405；GET/HEAD 未注册路径 → 404）。 */
const ROUTES = new Map();   // method+' '+path → handler；查找 O(1)（旧数组 find 每请求线性扫 100+ 项）
function route(method, pathname, handler){ ROUTES.set(method + " " + pathname, handler); }
/* ---------- 域安装器装配与路由注册（拆分见 alongside-bridge-routes-*.js）---------- */
const { pages, skills, protection, tasks, embed, ferment, noteSearch } = require('./alongside-bridge-routes-core.js')({ db, route, readBody, json, HttpError, CAS_MISS, log, ROOT, DATA, antigravity, authUser, webSearch, saveDataUrlImage, noteUid, shelfSession, secrets });
const { deleteNote, countWords } = require('./alongside-bridge-notefns.js')({ db, log, getTasks: () => tasks });
/* 任务 worker 监督：崩溃自动拉起；主进程退出时一并回收。 */
let taskWorker=null, shuttingDown=false;
function startTaskWorker(){
  if(!TASK_WORKER||shuttingDown)return;
  taskWorker=spawn(process.execPath,[path.join(ROOT,'alongside-task-worker.js')],{cwd:ROOT,env:{...process.env,ALONGSIDE_TASK_WORKER_ONLY:'1'},stdio:'inherit'});
  taskWorker.on('exit',code=>{ if(!shuttingDown){ log('任务 worker 退出（'+code+'），1 秒后重启'); setTimeout(startTaskWorker,1000); } });
}
startTaskWorker();

require('./alongside-bridge-routes-companion.js')({ db, route, readBody, json, HttpError, log, antigravity, ProviderError, thinkingEfforts, tasks, ferment, ROOT, secrets });
require('./alongside-bridge-routes-notes.js')({ db, route, readBody, json, HttpError, CAS_MISS, clampLimit, literalLike, countWords, deleteNote, webSearch, webExtract, saveDataUrlImage, embed, antigravity, ProviderError, crypto, log, DocumentCodec, pages, noteUid, recordShelfSession, shelfSession, createBookshelfUid, createSessionId, ICONS, INSTANCE_NAME, ferment, secrets, noteSearch });

const EXTRA_ORIGINS = new Set(String(process.env.ALONGSIDE_ALLOWED_ORIGINS || "")
  .split(",").map(s => s.trim()).filter(Boolean));
/* 单区间 Range（音频/视频 seek 需要）。多区间不展开，返回 false 让客户端拿 416；
   malformed/越界也返回 false；无 Range 返回 null。 */
function parseByteRange(value,size){
  if(!value)return null;
  const m=/^bytes=(\d*)-(\d*)$/.exec(String(value).trim());
  if(!m)return false;
  let start,end;
  if(m[1]===''){
    if(m[2]==='')return false;
    const suffix=Number(m[2]);
    if(!Number.isSafeInteger(suffix)||suffix<=0)return false;
    start=Math.max(0,size-suffix);end=size-1;
  }else{
    start=Number(m[1]);
    end=m[2]===''?size-1:Number(m[2]);
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||start>=size)return false;
    end=Math.min(end,size-1);
  }
  if(size<=0)return false;
  return {start,end};
}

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
    /* 跨源来源在进入任何路由之前统一拒绝。此前该判断只包在 /api/ 分支里，
       /mcp 与静态路径漏在门外（任意网页都能发起 POST /mcp 并用 no-cors 触发执行）。
       浏览器 <img>/<script> 不发送 Origin，因此不影响正常静态资源加载。 */
    if(origin && !corsAllowed) return json(res, 403, { error:"origin not allowed" });
    /* API 鉴权：无/错令牌一律 401。 */
    let USER = null;
    if(u.pathname.startsWith("/api/")){
      USER = authUser(req, u);
      if(!USER) return json(res, 401, { error: "unauthorized：缺少或错误的访问令牌" });
      issueImageCookie(req,res,USER);
    }

    const match = ROUTES.get(req.method + " " + u.pathname);
    if(match) return await match({ req, res, u, USER });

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
      const filePath=path.join(IMG_DIR,name);
      let stat;
      try{ stat=await fs.promises.stat(filePath); }catch{ return json(res,404,{error:'图片不存在'}); }
      if(!stat.isFile())return json(res,404,{error:'图片不存在'});
      const size=stat.size;
      const ext=name.split('.').pop().toLowerCase();
      const type=({'png':'image/png','jpg':'image/jpeg','jpeg':'image/jpeg','webp':'image/webp','gif':'image/gif','avif':'image/avif','bmp':'image/bmp','wav':'audio/wav','mp3':'audio/mpeg','ogg':'audio/ogg','ogv':'video/ogg','m4a':'audio/mp4','flac':'audio/flac','aac':'audio/aac','opus':'audio/opus','webm':'audio/webm','mp4':'video/mp4','mov':'video/quicktime','avi':'video/x-msvideo'})[ext]||'application/octet-stream';
      /* file- 前缀附件（xlsx/docx/pdf/zip…）永不内联渲染：强制下载，杜绝上传
         HTML/SVG 变体在本源执行的存储型 XSS；同时绕过 mime 仿百。 */
      const attachment=name.startsWith('file-');
      const headers={'Content-Type':attachment?'application/octet-stream':type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Accept-Ranges':'bytes',...(attachment?{'Content-Disposition':'attachment; filename="'+name+'"'}:{})};
      const range=parseByteRange(req.headers.range,size);
      if(range===false){
        res.writeHead(416,{...headers,'Content-Range':'bytes */'+size});
        return res.end();
      }
      if(range){
        headers['Content-Range']='bytes '+range.start+'-'+range.end+'/'+size;
        headers['Content-Length']=String(range.end-range.start+1);
        res.writeHead(206,headers);
        if(req.method==='HEAD')return res.end();
        const stream=fs.createReadStream(filePath,{start:range.start,end:range.end});
        stream.on('error',()=>{try{res.destroy();}catch{}});
        return stream.pipe(res);
      }
      headers['Content-Length']=String(size);
      res.writeHead(200,headers);
      if(req.method==='HEAD')return res.end();
      const stream=fs.createReadStream(filePath);
      stream.on('error',()=>{try{res.destroy();}catch{}});
      return stream.pipe(res);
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
const shutdown=()=>{shuttingDown=true;try{taskWorker?.kill('SIGTERM');}catch(e){}try{skills.close();}catch(e){}try{protection.close();}catch(e){}try{tasks.close();}catch(e){}};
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
