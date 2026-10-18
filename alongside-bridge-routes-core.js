'use strict';
// 由 alongside-bridge.js 拆分而来（2026-10-08，项目评估 P2-9 唯一遗留结构项）。
// 行为与拆分前逐行等价；归属调整说明见各模块头注释与主文件。
/* 域安装器装配区：书架/引用/页链/技能/语音/上下文/保护/迁移/任务/嵌入/MCP/发酵，
   以及 note-pages 路由（跨笔记页转移等）。返回主文件与后续路由模块依赖的实例。 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createPages } = require('./alongside-pages.js');
const { createNoteSearch } = require('./alongside-search-index.js');
const { installReferences } = require('./alongside-references.js');
const { installTasks } = require('./alongside-tasks.js');
const { installFerment } = require('./alongside-ferment.js');
const { installEmbed } = require('./alongside-embed.js');
const { installSkills } = require('./alongside-skills.js');
const { installProtection } = require('./alongside-protection.js');
const { installMigrate } = require('./alongside-migrate.js');
const { installContext } = require('./alongside-context-store.js');
const { installBookshelves } = require('./alongside-bookshelves.js');
const { createLLM } = require('./alongside-llm.js');

module.exports = function installRoutesCore({ db, route, readBody, json, HttpError, CAS_MISS, log, ROOT, DATA, antigravity, authUser, webSearch, saveDataUrlImage, noteUid, shelfSession, secrets }){
const pages=createPages(db);
/* FTS5 trigram：notes 首页 + note_pages 后续页统一索引；不可用时各搜索端点自动回落 LIKE。 */
const noteSearch=createNoteSearch({db,log});
/* 后台任务/发酵与聊天共用「用户当前配置的模型」，不再硬绑 Google OAuth。 */
const llm=createLLM({db,antigravity,secrets});
require('./alongside-proposals.js').installProposals({db,route,readBody,json,pages});
installBookshelves({db,route,readBody,json,root:DATA});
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
const refSemantic={fn:null};   // embed 装配后回填（装配顺序：references 在 embed 之前）
const references=installReferences({db,route,readBody,json,root:DATA,semanticReferences:(...a)=>refSemantic.fn?refSemantic.fn(...a):[]});
require('./alongside-links-store.js').installPageLinks({db,route,readBody,json});
const skills=installSkills({db,route,readBody,json,root:DATA,vault:secrets});
require('./alongside-voice.js').installVoice({route,readBody,json,root:DATA});
installContext({db,route,readBody,json,isBusy:(user,uid)=>tasks.isConversationBusy(user,uid)||ferment.hasActiveNote(user,uid)});
const protection=installProtection({db,route,readBody,json,root:DATA,workerFile:path.join(ROOT,'alongside-backup-data.js')});
installMigrate({route,readBody,json,root:DATA,backupDataPath:path.join(ROOT,'alongside-backup-data.js'),log});
const tasks=installTasks({db,route,readBody,json,root:DATA,indexReference:references.indexReference,generate:(...args)=>llm.generate(...args),
  writeWake:async(t,r,text,at,audio=[])=>{
    /* 跨 await 中止竞态（2026-10-09 外部报告#2）：本函数含多次 await（音频入库），
       期间用户点停止/暂停（/cancel、/pause 先 UPDATE status 再 abort）——落笔前在
       每个 await 边界重读 DB 权威状态，非 running 立即中止，不写专属页。 */
    const wakeStatus=()=>db.prepare('SELECT status FROM task_runs WHERE id=?').get(r.id)?.status;
    const stopIfCancelled=()=>{ if(wakeStatus()!=='running') throw Object.assign(new Error('任务已停止，本轮唤醒页不写入。'),{status:409}); };
    stopIfCancelled();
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
    stopIfCancelled();
    const persisted=[];
    for(const a of audio){
      const picked=skills.wakeCommands?await skills.wakeCommands.audio(t.user,t.note_uid,a.run_id,a.name):null;
      if(!picked)throw Object.assign(new Error('音频文件不存在或已过期：'+a.name),{status:409});
      const url=await saveDataUrlImage('data:'+picked.mime+';base64,'+picked.buf.toString('base64'),t.user);
      persisted.push({url,caption:a.name});
      stopIfCancelled();   /* 每段音频入库后复查：await 期间到达的停止在这里生效 */
    }
    const p=db.prepare('SELECT p.name FROM notes n JOIN bookshelf_profiles p ON p.user=n.user AND p.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?').get(t.user,t.note_uid);
    /* 修复（审查#1）：appendWake 契约要求调用方持有事务；异步的音频入库完成后，
       此处已不在任务事务内（调用方改为先 await 本函数再开事务），故自持事务
       保证多语句写入原子性；以 request_id 幂等，任务事务失败重试时不会重复追加。 */
    db.exec('BEGIN');
    try{stopIfCancelled();const out=pages.appendWake({...n,session:t.origin_session},r,text,p?.name,at,persisted);db.exec('COMMIT');return out;}
    catch(e){db.exec('ROLLBACK');throw e;}
  },
  connected:user=>llm.connected(user),search:(q,signal,user)=>webSearch(q,5,signal,user),wakeCommands:skills.wakeCommands});
const embed=installEmbed({db,route,readBody,json,root:DATA,log});
refSemantic.fn=embed.semanticReferences;   // 资料语义检索回落（2026-10-08）
require('./alongside-mcp.js').installMCP({route,readBody,json,db,embed,authUser,pages});
const ferment=installFerment({db,route,readBody,json,generate:(...args)=>llm.generate(...args),
  connected:user=>llm.connected(user),search:(q,signal,user)=>webSearch(q,5,signal,user),
  semantic:(user,q,opts)=>embed.semantic(user,q,opts)});

/* ---------- 随手记收件箱：跨笔记快捕，稍后整理 ----------
   捕捉入口越轻越好：只存原文、不解析、不打扰；整理交给用户或陪伴者。
   与笔记/书架无关，按用户隔离；移动端/浏览器扩展/面板共用同一端点。 */
  return { pages, skills, protection, tasks, embed, ferment, llm, noteSearch };
};
