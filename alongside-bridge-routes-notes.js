'use strict';
// 由 alongside-bridge.js 拆分而来（2026-10-08，项目评估 P2-9 唯一遗留结构项）。
// 行为与拆分前逐行等价；归属调整说明见各模块头注释与主文件。
/* 记忆域（书架级陪伴记忆+修订）、消息与会话、笔记存取与约定、修订账本、
   用户管理、运行日志、搜索/提取/图片生成/上传落盘、笔记删除。 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { rrfMerge } = require('./alongside-search-index.js');
module.exports = function installRoutesNotes({ db, route, readBody, json, HttpError, CAS_MISS, clampLimit, literalLike, countWords, deleteNote, webSearch, webExtract, saveDataUrlImage, embed, antigravity, ProviderError, log, DocumentCodec, pages, noteUid, recordShelfSession, shelfSession, createBookshelfUid, createSessionId, ICONS, INSTANCE_NAME, ferment, secrets, noteSearch }){
// Explicit authenticated UI requests only; deliberately not registered as a
// model tool and never folded into the existing companion-memory ledger.
const CARE_UID=/^care-[a-f0-9]{32}$/;
const CARE_NOTE_UID=/^n-\d{8}-\d{6}-[a-f0-9]{8}$/;
function careSnapshot(user,note){
  return {note_uid:note.note_uid,bookshelf_uid:note.bookshelf_uid,
    version:db.prepare('SELECT version FROM bookshelf_care_versions WHERE user=? AND bookshelf_uid=?').get(user,note.bookshelf_uid)?.version||0,
    cares:db.prepare('SELECT * FROM bookshelf_cares WHERE user=? AND bookshelf_uid=? ORDER BY created_at,care_uid').all(user,note.bookshelf_uid)};
}
function careNote(user,uid){
  return db.prepare(`SELECT n.note_uid,n.bookshelf_uid FROM notes n JOIN bookshelves b
    ON b.user=n.user AND b.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?`).get(user,uid);
}
route('GET','/api/companion-cares',({res,USER,u})=>{
  res.setHeader('Cache-Control','no-store');
  const uid=u.searchParams.get('note_uid');
  if(typeof uid!=='string'||!CARE_NOTE_UID.test(uid))return json(res,400,{error:'有效 note_uid 必填'});
  const note=careNote(USER,uid);
  if(!note)return json(res,404,{error:'笔记不存在'});
  return json(res,200,careSnapshot(USER,note));
});
route('POST','/api/companion-cares',async({req,res,USER})=>{
  res.setHeader('Cache-Control','no-store');
  let b;
  try{b=JSON.parse(await readBody(req,32768));}catch(e){
    if(e instanceof SyntaxError)return json(res,400,{error:'无效 JSON'});
    throw e;
  }
  const base=['note_uid','action','expected_version','care_uid'];
  const fields=['confirmed','title','description','next_step','status','source_message_id','last_mentioned_at'];
  if(!b||typeof b!=='object'||Array.isArray(b)||!['upsert','delete'].includes(b.action)
    ||Object.keys(b).some(k=>![...base,...(b.action==='upsert'?fields:[])].includes(k))
    ||typeof b.note_uid!=='string'||!CARE_NOTE_UID.test(b.note_uid)
    ||!Number.isSafeInteger(b.expected_version)||b.expected_version<0||b.expected_version>=Number.MAX_SAFE_INTEGER
    ||(b.care_uid!==undefined&&(typeof b.care_uid!=='string'||!CARE_UID.test(b.care_uid)))
    ||(b.action==='delete'&&b.care_uid===undefined))return json(res,400,{error:'无效的关心事项请求'});
  if(b.action==='upsert'){
    if(b.confirmed!==true)return json(res,400,{error:'保存需要用户明确确认'});
    if(typeof b.title!=='string'||!b.title.trim()||b.title.length>200
      ||[['description',2000],['next_step',1000]].some(([k,max])=>b[k]!==undefined&&(typeof b[k]!=='string'||b[k].length>max))
      ||(b.status!==undefined&&!['active','paused','resolved'].includes(b.status))
      ||(b.source_message_id!==undefined&&b.source_message_id!==null&&(!Number.isSafeInteger(b.source_message_id)||b.source_message_id<1))
      ||(b.last_mentioned_at!==undefined&&b.last_mentioned_at!==null&&(typeof b.last_mentioned_at!=='string'
        ||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(b.last_mentioned_at)
        ||!Number.isFinite(Date.parse(b.last_mentioned_at))||new Date(b.last_mentioned_at).toISOString()!==b.last_mentioned_at)))
      return json(res,400,{error:'无效的关心事项字段或长度'});
  }
  // Ownership, source visibility, cap and version all read inside the write
  // transaction, including note moves. No asynchronous gap before commit.
  db.exec('BEGIN IMMEDIATE');
  try{
    const fail=(status,error,extra={})=>{db.exec('ROLLBACK');return json(res,status,{error,...extra});};
    const note=careNote(USER,b.note_uid);
    if(!note)return fail(404,'笔记不存在');
    const current=careSnapshot(USER,note);
    if(current.version!==b.expected_version)return fail(409,'关心事项已更新，请重新读取',current);
    const uid=b.care_uid||'care-'+crypto.randomBytes(16).toString('hex');
    const old=current.cares.find(c=>c.care_uid===uid);
    if(b.action==='delete'){
      if(!old)return fail(404,'关心事项不存在');
      db.prepare('DELETE FROM bookshelf_cares WHERE user=? AND bookshelf_uid=? AND care_uid=?').run(USER,note.bookshelf_uid,uid);
    }else{
      if(!old&&current.cares.length>=30)return fail(400,'每个书架最多 30 条关心事项');
      const source=b.source_message_id===undefined?(old?.source_message_id??null):b.source_message_id;
      if(source!==null){
        const owned=db.prepare(`SELECT m.id FROM messages m WHERE m.id=? AND m.user=?
          AND m.role IN ('user','assistant') AND m.text<>'' AND m.tool_calls_json IS NULL
          AND m.session IN (SELECT session FROM notes WHERE user=? AND bookshelf_uid=?
            UNION SELECT session FROM context_scope_bindings WHERE user=? AND bookshelf_uid=?)
          AND NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=m.user AND e.session=m.session AND e.turn_id=m.turn_id
            AND (e.note_uid=? OR e.note_uid IN (SELECT note_uid FROM notes WHERE user=? AND bookshelf_uid=?)))`).get(
          source,USER,USER,note.bookshelf_uid,USER,note.bookshelf_uid,note.bookshelf_uid,USER,note.bookshelf_uid);
        if(!owned)return fail(400,'来源消息不属于当前书架或已被排除');
      }
      db.prepare(`INSERT INTO bookshelf_cares(user,bookshelf_uid,care_uid,title,description,next_step,status,source_message_id,last_mentioned_at)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(user,bookshelf_uid,care_uid) DO UPDATE SET
        title=excluded.title,description=excluded.description,next_step=excluded.next_step,status=excluded.status,
        source_message_id=excluded.source_message_id,last_mentioned_at=excluded.last_mentioned_at,
        confirmed_at=datetime('now','localtime'),updated_at=datetime('now','localtime')`).run(
        USER,note.bookshelf_uid,uid,b.title.trim(),b.description??old?.description??'',b.next_step??old?.next_step??'',
        b.status??old?.status??'active',source,b.last_mentioned_at===undefined?(old?.last_mentioned_at??null):b.last_mentioned_at);
    }
    const changed=db.prepare(`INSERT INTO bookshelf_care_versions(user,bookshelf_uid,version) VALUES(?,?,1)
      ON CONFLICT(user,bookshelf_uid) DO UPDATE SET version=version+1 WHERE version=?`).run(USER,note.bookshelf_uid,b.expected_version);
    if(!changed.changes)return fail(409,'关心事项已更新，请重新读取');
    const result=careSnapshot(USER,note);
    db.exec('COMMIT');
    return json(res,200,{ok:true,care_uid:uid,...result});
  }catch(e){db.exec('ROLLBACK');throw e;}
});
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
  const { content, expected_content } = JSON.parse(await readBody(req, 1024 * 1024) || "{}");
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
  ferment?.touch?.(USER);
  const b = JSON.parse(await readBody(req, 4 * 1024 * 1024));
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
  const { action, session, note_uid, activate = true, expected_version, next_session } = JSON.parse(await readBody(req, 32768));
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
      const shelfChanged=db.prepare('UPDATE bookshelves SET session=?,updated_at=datetime(\'now\',\'localtime\') WHERE user=? AND bookshelf_uid=? AND session=?').run(next_session,USER,note.bookshelf_uid,session);
      if(!shelfChanged.changes)throw Object.assign(new Error('书架会话已变化，请重新读取后再试。'),{status:409});
      recordShelfSession(db,USER,note.bookshelf_uid,next_session);
      const notesChanged=db.prepare('UPDATE notes SET session=?,version=version+1 WHERE user=? AND bookshelf_uid=? AND session=? AND version=?').run(next_session,USER,note.bookshelf_uid,session,expected_version);
      if(!notesChanged.changes)throw Object.assign(new Error('笔记或会话已变化，请重新读取后再试。'),{status:409});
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
  ferment?.touch?.(USER);
  const b = JSON.parse(await readBody(req, 16 * 1024 * 1024));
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
    return json(res, 200, { ok:true, id:existing.id, note_uid:existing.note_uid, bookshelf_uid:existing.bookshelf_uid, icon:existing.icon, session:existing.session, version:existing.version + 1,
      // list() 只读 user/note_uid/title/words；本事务内可能变化的仅首页 title/words（pages.write），
      // 用请求值补齐即可，免为四字段重读整行大 blob。
      pages:pages.list(pageId==='page-1'?{...existing,title,words}:existing), updated:true });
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
    const fts = noteSearch ? noteSearch.search(USER, q, limit) : null;
    if(fts){
      /* FTS5 trigram：命中任意页都不再全表 LIKE 扫描；同一篇只返回一条。 */
      const uids = [...new Set(fts.map(hit => hit.note_uid))];
      const found = uids.length ? db.prepare(`SELECT id, note_uid, bookshelf_uid, session, title, icon, words, substr(content_md,1,500) as excerpt, created_at, updated_at FROM notes WHERE user=? AND note_uid IN (${uids.map(()=>'?').join(',')})`).all(USER, ...uids) : [];
      const byUid = new Map(found.map(row => [row.note_uid, row]));
      const snippets = new Map();
      for(const hit of fts) if(!snippets.has(hit.note_uid)) snippets.set(hit.note_uid, hit.snippet);
      rows = uids.map(uid => { const row = byUid.get(uid); return row ? {...row, excerpt: snippets.get(uid) || row.excerpt} : null; }).filter(Boolean);
    } else {
      const like = literalLike(q);
      rows = db.prepare(
        "SELECT id, note_uid, bookshelf_uid, session, title, icon, words, substr(content_md,1,500) as excerpt, created_at, updated_at FROM notes WHERE user=? AND (title LIKE ? ESCAPE '\\' OR content_md LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM note_pages p WHERE p.user=notes.user AND p.note_uid=notes.note_uid AND p.content_md LIKE ? ESCAPE '\\')) ORDER BY updated_at DESC LIMIT ?"
      ).all(USER, like, like, like, limit);
    }
  } else {
    rows = db.prepare(
      "SELECT id, note_uid, bookshelf_uid, session, title, icon, words, substr(content_md,1,300) as excerpt, created_at, updated_at FROM notes WHERE user=? ORDER BY updated_at DESC LIMIT ?"
    ).all(USER, limit);
  }
  // Aggregate only the returned notes: scanning every page for this user makes
  // limit=1/search requests slower as unrelated notebooks grow. Keep two queries.
  const extraRows=rows.length?db.prepare(`SELECT note_uid,count(*) count,coalesce(sum(words),0) words FROM note_pages WHERE user=? AND note_uid IN (${rows.map(()=>'?').join(',')}) GROUP BY note_uid`).all(USER,...rows.map(n=>n.note_uid)):[];
  const extraByUid=new Map(extraRows.map(r=>[r.note_uid,r]));
  return json(res, 200, { notes: rows.map(n=>{const extra=extraByUid.get(n.note_uid)||{count:0,words:0};return {...n,words:n.words+extra.words,page_count:1+extra.count};}) });
});
route("POST", "/api/notes/get", async ({ req, res, USER }) => {
  const { note_uid, id, title, session, page_id } = JSON.parse(await readBody(req, 32768));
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
  const changed=db.prepare(`INSERT INTO note_agreements (user, note_uid, audience, intent, preserve, next_step, writing_now, writing_intent, companion_role, version)
    VALUES (?,?,?,?,?,?,?,?,?,1) ON CONFLICT(user,note_uid) DO UPDATE SET audience=excluded.audience,
    intent=excluded.intent, preserve=excluded.preserve, next_step=excluded.next_step,
    writing_now=excluded.writing_now, writing_intent=excluded.writing_intent, companion_role=excluded.companion_role,
    version=note_agreements.version+1, updated_at=datetime('now','localtime')
    WHERE note_agreements.version=?`).run(USER, uid, ...next, b.expected_version);
  if(!changed.changes)return json(res,409,{error:'约定已在其他窗口更新，请重新读取后再保存',agreement:getNoteAgreement(USER,uid)});
  return json(res, 200, { ok:true, agreement:getNoteAgreement(USER, uid) });
});

/* ---------- 修订账本：写入（seq 原子分配 / 内容去重 / 保留修剪） ---------- */
route("POST", "/api/note-revisions", async ({ req, res, USER }) => {
  const b = JSON.parse(await readBody(req) || "{}");
  if(b.origin === "user") ferment?.touch?.(USER);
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
  /* 去重：与该笔记最新修订内容一致则跳过（系统替换/空转/未产生实际变更）。
     字符串相同则文档必相同，免两次 JSON.parse + 两次排序序列化（无改动自动保存的常规路径）。 */
  const last = db.prepare("SELECT seq, content_md, content_json FROM note_revisions WHERE note_uid=? AND user=? AND page_id=? ORDER BY seq DESC LIMIT 1").get(String(b.note_uid), USER,pageId);
  if(last && last.content_md === b.content_md && (last.content_json === contentJson || DocumentCodec.equal(last.content_json && JSON.parse(last.content_json), contentJson && JSON.parse(contentJson))))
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
  const { q, note_uid } = JSON.parse(await readBody(req, 256 * 1024) || "{}");
  if(!q) return json(res, 400, { error: "q required" });
  const like = literalLike(q);
  const ftsHits = noteSearch ? noteSearch.search(USER, q, 40) : null;
  let noteHits, pageHits;
  if(ftsHits){
    const metaUids = [...new Set(ftsHits.map(hit => hit.note_uid))];
    const meta = metaUids.length ? db.prepare(`SELECT id,note_uid,bookshelf_uid,title,words,updated_at FROM notes WHERE user=? AND note_uid IN (${metaUids.map(()=>'?').join(',')})`).all(USER, ...metaUids) : [];
    const byUid = new Map(meta.map(row => [row.note_uid, row]));
    const withNote = hit => {
      const n = byUid.get(hit.note_uid);
      if(!n) return null;
      if(hit.page_id === 'page-1') return {kind:'note',id:n.id,note_uid:n.note_uid,bookshelf_uid:n.bookshelf_uid,ref:n.title,words:n.words,snippet:hit.snippet,at:n.updated_at};
      const p = db.prepare('SELECT words,position FROM note_pages WHERE user=? AND note_uid=? AND page_id=?').get(USER, hit.note_uid, hit.page_id);
      return {kind:'note',id:n.id,note_uid:n.note_uid,bookshelf_uid:n.bookshelf_uid,ref:n.title,words:p?.words||0,page_id:hit.page_id,page:p?.position||0,snippet:hit.snippet,at:n.updated_at};
    };
    noteHits = ftsHits.filter(hit => hit.page_id === 'page-1').map(withNote).filter(Boolean);
    pageHits = ftsHits.filter(hit => hit.page_id !== 'page-1').map(withNote).filter(Boolean);
  } else {
    noteHits = db.prepare(
      "SELECT 'note' as kind, id, note_uid, bookshelf_uid, title as ref, words, substr(content_md, 1, 400) as snippet, updated_at as at FROM notes WHERE user=? AND (content_md LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\') ORDER BY updated_at DESC LIMIT 20"
    ).all(USER, like, like);
    pageHits = db.prepare("SELECT 'note' AS kind,n.id,n.note_uid,n.bookshelf_uid,n.title AS ref,p.words,p.page_id,p.position AS page,substr(p.content_md,1,400) AS snippet,n.updated_at AS at FROM note_pages p JOIN notes n ON n.note_uid=p.note_uid AND n.user=p.user WHERE p.user=? AND (p.content_md LIKE ? ESCAPE '\\' OR p.title LIKE ? ESCAPE '\\') ORDER BY n.updated_at DESC LIMIT 20").all(USER,like,like);
  }
  // Companion searches only see this notebook's conversation; an unscoped library
  // request returns documents, never all companions' private conversations.
  const scopedNote = note_uid ? db.prepare('SELECT bookshelf_uid FROM notes WHERE user=? AND note_uid=?').get(USER,String(note_uid)) : null;
  const shelfSessions = scopedNote?.bookshelf_uid
    ? db.prepare(`SELECT session FROM notes WHERE user=? AND bookshelf_uid=?
      UNION SELECT session FROM context_scope_bindings WHERE user=? AND bookshelf_uid=?`).all(USER,scopedNote.bookshelf_uid,USER,scopedNote.bookshelf_uid).map(r=>r.session)
    : [];
  const msgHits = note_uid && shelfSessions.length ? db.prepare(`SELECT 'message' AS kind,m.id,m.role,m.turn_id,m.session AS ref,substr(m.text,1,400) AS snippet,m.created_at AS at FROM messages m WHERE m.user=? AND m.role IN ('user','assistant') AND m.text LIKE ? ESCAPE '\\' AND m.session IN (${shelfSessions.map(()=>'?').join(',')}) AND NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=m.user AND e.session=m.session AND e.turn_id=m.turn_id AND (e.note_uid=? OR EXISTS (SELECT 1 FROM notes scope_n WHERE scope_n.user=e.user AND scope_n.bookshelf_uid=? AND scope_n.note_uid=e.note_uid))) ORDER BY m.id DESC LIMIT 20`).all(USER,like,...shelfSessions,scopedNote.bookshelf_uid,scopedNote.bookshelf_uid) : [];
  /* 语义相近段落（可选层）：嵌入服务未配置或失败时安静缺席，LIKE 结果照常返回 */
  let embedHits=[];
  try{embedHits=await embed.semantic(USER,q,{limit:6});}catch(e){log('[embed] search 混入失败',e?.message);}
  const hybrid=rrfMerge([...noteHits,...pageHits],embedHits,{limit:40});
  return json(res, 200, { notes: [...noteHits,...pageHits].slice(0,40), messages: msgHits, semantic: embedHits, hybrid });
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
  /* 令牌只存 SHA-256（鉴权）与 AES-GCM 密文（owner 查看）；原始值仅在此响应返回一次。 */
  db.prepare("INSERT INTO users (token, name, member_id, token_sealed, token_algo) VALUES (?, ?, ?, ?, 'sha256')")
    .run(secrets.hashToken(token), uname, member_id, secrets.seal(token));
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
      const token = member.token_sealed ? secrets.open(member.token_sealed) : member.token;
      return json(res, 200, { token });
    }
    const action = body.action;
    if(!["rotate", "disable", "enable"].includes(action)) return json(res, 400, { error: "未知操作" });
    if((action === "enable") !== !!member.disabled) return json(res, 409, { error: "成员状态不适合此操作，请刷新列表" });
    const token = action === "disable" ? null : crypto.randomBytes(16).toString("hex");
    if(action === "disable"){
      db.prepare("UPDATE users SET disabled=1, version=version+1 WHERE member_id=? AND version=?").run(member.member_id, member.version);
      return json(res, 200, { ok: true });
    }
    db.prepare("UPDATE users SET token=?, token_sealed=?, token_algo='sha256', disabled=0, version=version+1 WHERE member_id=? AND version=?")
      .run(secrets.hashToken(token), secrets.seal(token), member.member_id, member.version);
    return json(res, 200, { ok: true, token });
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
  const { dataUrl } = (await readBody(req, 140 * 1024 * 1024, { json: true })) || {};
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
};
