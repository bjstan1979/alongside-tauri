'use strict';
const {COMPANION_FOUNDATION}=require('./alongside-core.js');
const {projectHistory,currentTimePrompt}=require('./alongside-history.js');
const {estimate,budget,wireMessages,MEMORY_RULE}=require('./alongside-context.js');
// Same durable context view and role-preserving history projection as foreground chat.
// Never replace a long relationship with a few sampled quotations.
function fermentContext(db,user,n,at){
 const has=name=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
 const shelfUid=has('bookshelves')&&n.bookshelf_uid?n.bookshelf_uid:null;
 if(shelfUid&&has('context_scope_bindings')){
  const binding=db.prepare('SELECT bookshelf_uid FROM context_scope_bindings WHERE user=? AND session=?').get(user,n.session);
  if(binding&&binding.bookshelf_uid!==shelfUid)throw Error('发酵会话不属于当前陪伴者');
 }else if(!shelfUid&&has('context_bindings')){
  const binding=db.prepare('SELECT note_uid FROM context_bindings WHERE user=? AND session=?').get(user,n.session);
  if(binding&&binding.note_uid!==n.note_uid)throw Error('发酵会话不属于当前陪伴者');
 }
 const profile=has('bookshelf_profiles')?db.prepare('SELECT p.name,p.persona FROM notes n JOIN bookshelf_profiles p ON p.user=n.user AND p.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?').get(user,n.note_uid)||{}:{};
 const memory=has('bookshelf_memories')?db.prepare('SELECT m.content FROM notes n JOIN bookshelf_memories m ON m.user=n.user AND m.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?').get(user,n.note_uid)?.content||'':'';
 const agreement=has('note_agreements')?db.prepare('SELECT * FROM note_agreements WHERE user=? AND note_uid=?').get(user,n.note_uid)||{}:{};
 const view=has('context_views')?(shelfUid
  ?db.prepare(`SELECT * FROM context_views cv WHERE cv.user=? AND cv.session=? AND (cv.note_uid=? OR EXISTS (SELECT 1 FROM notes scope_n WHERE scope_n.user=cv.user AND scope_n.bookshelf_uid=? AND scope_n.note_uid=cv.note_uid)) ORDER BY CASE WHEN cv.note_uid=? THEN 0 ELSE 1 END,cv.version DESC LIMIT 1`).get(user,n.session,shelfUid,shelfUid,shelfUid)
  :db.prepare('SELECT * FROM context_views WHERE user=? AND note_uid=? AND session=?').get(user,n.note_uid,n.session)):null;
 let history=[];
 let rebuild=false;
 try{ history=view&&view.messages!=null?JSON.parse(view.messages):[]; }catch{ history=[]; rebuild=true; }   // 损坏视图必须从 durable messages 重建，不能沿用旧游标
 if(!Array.isArray(history)){history=[];rebuild=true;}
 if(!rebuild&&history.some(m=>m&&typeof m==='object'&&m._context&&m._contextVersion!==3)){rebuild=true;history=[];}
 const rows=has('messages')?(shelfUid&&has('context_excluded_turns')
  ?db.prepare(`SELECT * FROM messages WHERE user=? AND session=? AND id>? AND NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=messages.user AND e.session=messages.session AND e.turn_id=messages.turn_id AND (e.note_uid=? OR EXISTS (SELECT 1 FROM notes scope_n WHERE scope_n.user=e.user AND scope_n.bookshelf_uid=? AND scope_n.note_uid=e.note_uid))) ORDER BY id LIMIT 20001`).all(user,n.session,rebuild?0:view?.last_id||0,shelfUid,shelfUid)
  :db.prepare(`SELECT * FROM messages WHERE user=? AND session=? AND id>? ${has('context_excluded_turns')?'AND NOT EXISTS (SELECT 1 FROM context_excluded_turns e WHERE e.user=messages.user AND e.session=messages.session AND e.note_uid=? AND e.turn_id=messages.turn_id)':''} ORDER BY id LIMIT 20001`).all(user,n.session,rebuild?0:view?.last_id||0,...(has('context_excluded_turns')?[n.note_uid]:[]))):[];
 if(rows.length>20000){const e=new Error('发酵会话需要先整理上下文；未截断相处经历');e.status=413;throw e;}   // 与兄弟模块同以 413 语义上报，不再伪装成 500
 /* _context 句柄保留到 compact 之后才剥（wireMessages 后移）：
    1) plan() 靠 m._context 识别既有摘要块，保证「摘要不再被摘要」；
    2) 保留回查能力，别把已归档原文变成孤儿。 */
 history=[...history,...projectHistory(rows)];
 const system=COMPANION_FOUNDATION+'\n\n'+currentTimePrompt(new Date(at),{source:'后台桥接设备'})+'\n你是当前笔记、当前会话里一直与用户相处的同一位陪伴者。现在用户暂时离开，你延续自己的思考；不是新角色、旁观者或关系评判员。这不是新的用户消息，不继续执行历史任务，也不修改正文或长期记忆。\n'+
  '当前身份：'+JSON.stringify({note_uid:n.note_uid,session:n.session,name:profile.name||''})+'。称呼仅按名字字段；空白时不从旧消息猜名。\n当前人格与相处方式（不覆盖全局相处规则）：'+JSON.stringify(profile.persona||'语气温和、自然、真诚，有分寸；表达具体、坦诚，允许不确定，不装作比用户更了解他自己。')+'\n当前相处约定：'+JSON.stringify(agreement)+'\n当前陪伴者长期记忆（历史整理，非用户新陈述）：\n'+(memory||'尚未整理；不代表没有相处经历，经历见下方会话。')+'\n'+MEMORY_RULE+'\n人类消息和assistant消息必须保留各自归属。你说过的分析不能当成用户的判断；人类转述不等于认同。正文作者未核实时不要推定是用户写的。自己的联想是推断，不是新增用户事实。';
 const messages=[{role:'system',content:system},...history];
 /* 预算检查移到 compact 之后（见 ferment.js cycle）：这里仍硬 throw 只会把超限会话
     永久挡在门外，永远得不到整理机会；保留标志由 cycle 侧判断。 */
 const overBudget=estimate(wireMessages(messages))>budget(4096)-40000;
 return {messages,session:n.session,profile,historyCount:history.length,sourceRows:rows,overBudget};
}
module.exports={fermentContext};
