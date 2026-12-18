'use strict';
// 由 alongside-bridge.js 拆分而来（2026-10-08，项目评估 P2-9 唯一遗留结构项）。
// 行为与拆分前逐行等价；归属调整说明见各模块头注释与主文件。
/* 笔记删除（含修订/约定/页/任务/上下文级联）与字数统计。
   deleteNote 依赖 tasks（活动任务检查）；经 getTasks() 延迟解引用，
   与主文件装配顺序解耦（请求期才调用，时序与拆分前一致）。 */
/* 字数统计：线性扫描代替 match 巨型数组（长文每次保存都调用）。
   语义与原正则 [\u4e00-\u9fa5a-zA-Z0-9] 逐字符一致（含代理对不计）。
   提到模块层（2026-10-09 建议工程#7a）：与 alongside-pages.appendWake 共用同一实现，
   工厂返回引用同一函数（旧调用方 install({...}).countWords 不变）。 */
function countWords(s){
  let n = 0;
  for(let i = 0; i < s.length; i++){
    const c = s.charCodeAt(i);
    if((c >= 0x4e00 && c <= 0x9fa5) || (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57)) n++;
  }
  return n;
}
const createNoteFns=({ db, log, getTasks })=>{
/* 笔记删除（DELETE /api/notes 与兼容路由 POST /api/notes/delete 共用）。
   USER 必须由调用方显式传入：本函数在模块作用域，看不到请求回调内的 let USER。 */
function deleteNote(USER, { note_uid, id }){
  if(!note_uid && !id) return { status: 400, body: { error: "note_uid required" } };
  if(!note_uid) note_uid = db.prepare("SELECT note_uid FROM notes WHERE id=? AND user=?").get(Number(id), USER)?.note_uid || "";
  db.exec('BEGIN IMMEDIATE');
  try{
  if(getTasks()?.hasActiveNote(USER,String(note_uid)) || db.prepare("SELECT 1 FROM task_runs WHERE user=? AND note_uid=? AND status='running'").get(USER,String(note_uid))){db.exec('ROLLBACK');return {status:409,body:{error:'这篇笔记有任务正在运行或收尾，请先停止任务，稍后再删除。'}};}
  const r = note_uid
    ? db.prepare("DELETE FROM notes WHERE note_uid=? AND user=?").run(String(note_uid), USER)
    : db.prepare("DELETE FROM notes WHERE id=? AND user=?").run(Number(id), USER);
  if(!r.changes){ db.exec('ROLLBACK');return { status: 404, body: { error: "笔记不存在" } }; }
  /* 修订账本级联删（与笔记硬删策略一致） */
  db.prepare("DELETE FROM note_revisions WHERE note_uid=? AND user=?").run(String(note_uid), USER);
  db.prepare("DELETE FROM note_agreements WHERE note_uid=? AND user=?").run(String(note_uid), USER);
  db.prepare('DELETE FROM note_pages WHERE note_uid=? AND user=?').run(String(note_uid),USER);
  for(const table of ['task_runs','planned_tasks','task_notifications','task_preferences','context_views','context_bindings','context_excluded_turns','note_embed_chunks','note_embed_meta'])if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))db.prepare('DELETE FROM '+table+' WHERE user=? AND note_uid=?').run(USER,String(note_uid));
  if(getTasks()?.hasActiveNote(USER,String(note_uid))){db.exec('ROLLBACK');return {status:409,body:{error:'这篇笔记有任务正在运行或收尾，请先停止任务，稍后再删除。'}};}
  db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
  log("笔记删除 " + (note_uid || ("id=" + id)), "by", USER);
  return { status: 200, body: { ok: true } };
}


  return { deleteNote, countWords };
};
module.exports=createNoteFns;
module.exports.countWords=countWords;
