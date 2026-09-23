import { $,el,showToast } from './dom.js';
import { apiFetch,bridgeAvailable,bridgeToken } from './bridge.js';
import { state,workspaceScope } from './state.js';
import { toolSaveNote } from './workspace.js';
import { cfg } from './model-config.js';
import { refreshReferences,openReference,closeReader } from './references.js';
import { renderChatMarkdown } from './chat-markdown.js';
import { offerReplyAppend } from './messages.js';
import { avoidMaterials } from './bubble.js';

let materials=[],tasks=[],runs=[],owner='',sequence=0,view='materials',openedRun=null,runSignature='',formScope=null;
let refreshing=false,readerSequence=0,listSignature='';
const statusNames={queued:'排队中',scheduled:'已安排',running:'执行中',completed:'已完成',failed:'失败',cancelled:'已停止',interrupted:'已中断',missed:'错过时间'};
const pending=s=>['queued','scheduled','running'].includes(s);
const date=t=>t?new Date(t).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
const identity=()=>bridgeToken()+':'+state.noteUid;
const button=(text,fn,cls='')=>{const b=el('button',cls,text);b.type='button';b.addEventListener('click',()=>Promise.resolve().then(fn).catch(e=>showToast(e.message)));return b;};
async function request(path='',body){
  const r=await apiFetch('/api/tasks'+path,body===undefined?{}:{method:'POST',body:JSON.stringify(body)});
  const d=await r.json();if(!r.ok)throw new Error(d.error||'任务读取失败');return d;
}
function visible(){return !$('#materialsPanel').hidden;}
function setOpen(open){
  const changed=visible()!==open;
  $('#materialsPanel').hidden=!open;document.body.classList.toggle('materials-open',open);
  if(changed&&state.booted)avoidMaterials(open);
  $('#referencesBtn').setAttribute('aria-expanded',String(open));
  try{localStorage.setItem('alongside.materials.open',open?'1':'0');}catch{}
  if(!open){closeReader();readerSequence++;}else refresh().catch(e=>showToast(e.message));
}
function switchView(next){
  closeReader();readerSequence++;view=next;openedRun=null;runSignature='';
  for(const [id,type]of [['materialsListView','materials'],['tasksListView','tasks'],['taskForm','form'],['taskRunView','run']])$('#'+id).hidden=type!==view;
  $('#materialsTab').setAttribute('aria-pressed',String(next==='materials'));
  $('#tasksTab').setAttribute('aria-pressed',String(next!=='materials'));
}
function scopeChanged(){
  if(owner===identity())return false;
  owner=identity();++sequence;readerSequence++;materials=[];tasks=[];runs=[];formScope=null;openedRun=null;refreshing=false;listSignature='';
  switchView('materials');$('#materialsStatus').textContent='';renderMaterials();renderTasks();return true;
}
function renderMaterials(){
  const box=$('#materialsList');box.replaceChildren();const q=$('#materialsFilter').value.trim().toLowerCase();
  for(const [label,result]of [['任务成果',true],['上传资料',false]]){
    const rows=materials.filter(r=>!!r.origin_task_run===result&&r.title.toLowerCase().includes(q));if(!rows.length)continue;
    if(result)rows.sort((a,b)=>(runs.find(r=>r.id===b.origin_task_run)?.finished_at||0)-(runs.find(r=>r.id===a.origin_task_run)?.finished_at||0));
    box.appendChild(el('h3','materials-group',label));
    for(const r of rows){const run=runs.find(x=>x.id===r.origin_task_run);const item=button('',()=>openReference(r.id),'material-item');
      item.append(el('span','material-icon',result?'▤':r.kind==='image'?'▧':'≡'),el('span','material-title',r.title));
      if(run)item.append(el('small','materials-help',date(run.finished_at)));
      if(run&&!run.seen)item.append(el('span','material-unread','未读'));box.append(item);
    }
  }
  if(!box.childElementCount)box.append(el('p','materials-empty',q?'没有匹配的资料。':'把书、图片或摘录放在这里。任务完成后的成果也会留在这里，不会直接写进正文。'));
}
async function runAgain(t,due){await request('/run',{id:t.id,...(due!==undefined?{due_at:due}:{})});await refresh();}
function renderTasks(){
  const box=$('#tasksList');box.replaceChildren();
  for(const t of tasks.filter(t=>!t.archived)){
    const histories=runs.filter(r=>r.task_id===t.id),last=histories[0],busy=histories.some(r=>pending(r.status));
    const row=el('section','task-item');row.append(el('h3','',t.title),el('p','task-description',t.instruction));
    row.append(el('p','task-state',last?(statusNames[last.status]||last.status)+' · '+date(last.status==='scheduled'?last.due_at:last.created_at):'尚未执行'));
    const actions=el('div','task-actions');
    if(busy){const active=histories.find(r=>pending(r.status));actions.append(button(active.status==='running'?'停止':'取消安排',async()=>{await request('/cancel',{id:active.id});await refresh();}));}
    else{
      actions.append(button('立即执行',()=>runAgain(t)),button('定时执行',()=>{
        if(row.querySelector('.task-schedule'))return;
        const area=el('div','task-schedule'),input=el('input');input.type='datetime-local';input.setAttribute('aria-label','任务执行时间（本机时区）');
        area.append(input,button('安排',async()=>{const when=new Date(input.value).getTime();if(!Number.isFinite(when)||when<=Date.now())throw new Error('请选择将来的执行时间');await runAgain(t,when);}),button('取消',()=>area.remove()));row.append(area);
      }),button('归档',async()=>{await request('/archive',{id:t.id});await refresh();}));
    }
    if(last)actions.append(button('查看记录',()=>showRun(last.id)));row.append(actions);
    if(histories.length>1){const details=el('details','task-history'),summary=el('summary','',histories.length+' 次执行');details.append(summary);for(const r of histories)details.append(button(date(r.created_at)+' · '+statusNames[r.status],()=>showRun(r.id)));row.append(details);}
    box.append(row);
  }
  const archived=tasks.filter(t=>t.archived);
  if(archived.length){const d=el('details','task-history');d.append(el('summary','',archived.length+' 个已归档任务'));for(const t of archived){const row=el('div','task-actions');row.append(el('span','',t.title),button('恢复',async()=>{await request('/archive',{id:t.id,archived:false});await refresh();}));const last=runs.find(r=>r.task_id===t.id);if(last)row.append(button('记录',()=>showRun(last.id)));d.append(row);}box.append(d);}
  if(!tasks.length)box.append(el('p','materials-empty','留下一件想做的事：查资料、读一章书，或准备一份报告。你继续写，成果稍后在这里等你。'));
  const unread=runs.filter(r=>r.status==='completed'&&!r.seen).length;
  $('#taskUnread').textContent=unread?String(unread):'';
  $('#referencesBtn').classList.toggle('has-task-results',unread>0);
  $('#referencesBtn').title=unread?'资料与任务 · '+unread+' 份新成果':'这篇的资料与任务';
  $('#agreementTaskCount').textContent=tasks.filter(t=>!t.archived).length+' 个任务 →';
}
async function refresh(){
  if(!state.booted||state.switchingWorkspace||!bridgeAvailable())return;scopeChanged();if(refreshing)return;
  if(state.noteId==null){tasks=[];runs=[];renderTasks();return;}
  const scope=workspaceScope.capture({document:false}),who=owner,seq=++sequence;refreshing=true;
  try{
    const data=await request('?note_uid='+encodeURIComponent(scope.noteUid));if(!scope.current()||who!==identity()||seq!==sequence)return;
    const sig=JSON.stringify(data);tasks=data.tasks;runs=data.runs;
    if(sig!==listSignature){listSignature=sig;renderTasks();renderMaterials();}
    if(view==='run'&&openedRun)await updateRun(openedRun);
    // Completed reports become references even if the browser was closed.
    if(runs.some(r=>r.reference_id&&!materials.some(m=>m.id===r.reference_id)))await refreshReferences();
    if(view!=='form')$('#materialsStatus').textContent='';
  }catch(e){if(scope.current()&&seq===sequence&&visible())$('#materialsStatus').textContent=e.message;}
  finally{if(seq===sequence)refreshing=false;}
}
async function newTask(){
  if(!bridgeAvailable())throw new Error('后台任务需要运行中的桥接服务。');
  if(!state.booted||state.switchingWorkspace)throw new Error('请等笔记加载完成。');
  const scope=workspaceScope.capture({document:false});const saved=await toolSaveNote(null,true);
  if(/^(保存失败|保存冲突)/.test(saved))throw new Error(saved);if(!scope.current())throw new Error('笔记已切换，请重新添加任务');
  await refreshReferences();if(!scope.current())return;
  switchView('form');formScope={scope,who:identity()};const f=$('#taskForm');f.reset();f.elements.due.required=false;$('#taskTimeLabel').hidden=true;
  $('#taskReferences').replaceChildren();for(const r of materials){const label=el('label','task-check'),input=el('input');input.type='checkbox';input.name='reference';input.value=r.id;label.append(input,el('span','',r.title));$('#taskReferences').append(label);}
  if(!materials.length)$('#taskReferences').append(el('p','materials-help','这篇还没有参考资料。任务仍可读取笔记和公开网页。'));
  const select=f.elements.model;select.replaceChildren(new Option('正在读取 Google 模型…',''));$('#taskSave').disabled=true;
  try{
    const response=await apiFetch('/api/antigravity/models');const d=await response.json();if(!response.ok)throw new Error(d.error||'请先连接 Google OAuth');
    if(!scope.current()||view!=='form')return;
    select.replaceChildren(new Option('选择后台任务模型',''));for(const m of d.models)select.add(new Option(m.name||m.id,m.id));
    const c=cfg();if(c.provider==='antigravity'&&d.models.some(m=>m.id===c.model))select.value=c.model;
    const efforts=()=>{const previous=f.elements.effort.value,allowed=d.models.find(m=>m.id===select.value)?.thinking_efforts||[];f.elements.effort.replaceChildren(new Option('模型默认',''));for(const level of allowed)if(['low','medium','high'].includes(level))f.elements.effort.add(new Option({low:'低',medium:'中',high:'高'}[level],level));f.elements.effort.value=allowed.includes(previous)?previous:'';};
    select.onchange=efforts;efforts();if([...f.elements.effort.options].some(o=>o.value===c.reasoning_effort))f.elements.effort.value=c.reasoning_effort;
    $('#materialsStatus').textContent='执行时间按 '+Intl.DateTimeFormat().resolvedOptions().timeZone+' 保存。';
  }catch(e){select.replaceChildren(new Option('请先在设置里连接 Google OAuth',''));$('#materialsStatus').textContent=e.message;}
  finally{if(scope.current()&&view==='form')$('#taskSave').disabled=false;}
}
async function showRun(rid){switchView('run');openedRun=rid;$('#taskRunView').replaceChildren(el('p','materials-help','正在读取执行记录…'));await updateRun(rid);}
async function updateRun(rid){
  const scope=workspaceScope.capture({document:false}),who=identity();const r=await request('/run?id='+encodeURIComponent(rid));
  if(!scope.current()||who!==identity()||openedRun!==rid||view!=='run')return;
  const sig=JSON.stringify(r);if(sig===runSignature)return;
  const sel=getSelection();if(sel&&!sel.isCollapsed&&$('#taskRunView').contains(sel.anchorNode))return;runSignature=sig;
  const box=$('#taskRunView');box.replaceChildren();box.append(button('← 返回任务',()=>switchView('tasks')),el('h3','task-run-title',r.task.title),el('p','task-state',statusNames[r.status]+' · '+date(r.started_at||r.due_at)));
  box.append(el('p','materials-help','模型：'+r.task.model+(r.task.effort?' · '+r.task.effort:'')+(r.snapshot?' · 笔记版本 '+r.snapshot.version:'')));
  if(r.error)box.append(el('p','task-error',r.error));
  if(pending(r.status))box.append(button('停止任务',async()=>{await request('/cancel',{id:rid});runSignature='';await updateRun(rid);}));
  if(r.reference_id){box.append(button('阅读成果',()=>openReference(r.reference_id)));}
  if(r.events.length){const log=el('details','task-history');log.append(el('summary','',r.events.length+' 条运行记录'));for(const e of r.events)log.append(el('p','materials-help',date(e.at)+' · '+e.label+(e.ok===false?' · 未完成':'')));box.append(log);}
  if(r.report){const report=el('article','chat-markdown task-report');report.innerHTML=renderChatMarkdown(r.report);box.append(report);if(r.status!=='completed')box.append(el('p','materials-help','这是未完成内容，不代表任务已完成。'));box.append(button('下载 Markdown',()=>download(r.task.title,r.report)));}
  if(r.status==='completed'&&!r.seen){await request('/seen',{id:rid});const cached=runs.find(x=>x.id===rid);if(cached)cached.seen=1;renderTasks();renderMaterials();}
}
function download(title,body){const blob=new Blob([body],{type:'text/markdown;charset=utf-8'}),url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download=title.replace(/[\\/:*?"<>|]/g,'_')+'.md';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function readerActions(ref){
  const seq=++readerSequence,scope=workspaceScope.capture({document:false}),who=identity();const box=$('#readerTaskActions');box.replaceChildren();box.hidden=true;
  if(!ref.origin_task_run)return;
  const r=await request('/run?id='+encodeURIComponent(ref.origin_task_run));if(seq!==readerSequence||!scope.current()||who!==identity()||view!=='reader')return;
  const actions=el('div','task-actions');box.hidden=false;box.append(actions);
  actions._referenceSources=[{id:ref.id,title:ref.title,chapter:0,block:0}];offerReplyAppend(actions,r.report,{localIcons:true});
  actions.append(button('下载',()=>download(ref.title,r.report)),button('执行记录',()=>showRun(r.id)),button('资料列表',()=>switchView('materials')));
  if(!r.seen){await request('/seen',{id:r.id});const cached=runs.find(x=>x.id===r.id);if(cached)cached.seen=1;renderTasks();renderMaterials();}
}
export function bindMaterials(){
  $('#materialsPanel').appendChild($('#referenceReader'));
  const open=tab=>{scopeChanged();setOpen(true);switchView(tab);refreshReferences().catch(e=>{$('#materialsStatus').textContent=e.message;});};
  document.addEventListener('alongside:open-materials',()=>open('materials'));
  document.addEventListener('alongside:close-materials',()=>setOpen(false));
  document.addEventListener('alongside:materials',e=>{scopeChanged();materials=e.detail;renderMaterials();});
  document.addEventListener('alongside:reader-open',e=>{view='reader';setOpen(true);for(const selector of ['#materialsListView','#tasksListView','#taskForm','#taskRunView'])$(selector).hidden=true;readerActions(e.detail).catch(err=>{$('#materialsStatus').textContent=err.message;});});
  document.addEventListener('alongside:reader-closed',()=>{readerSequence++;if(view==='reader'){view='materials';$('#materialsListView').hidden=false;}});
  $('#materialsClose').addEventListener('click',()=>setOpen(false));
  $('#materialsTab').addEventListener('click',()=>switchView('materials'));$('#tasksTab').addEventListener('click',()=>switchView('tasks'));
  $('#materialsFilter').addEventListener('input',renderMaterials);$('#materialsUpload').addEventListener('click',()=>$('#referenceFile').click());
  $('#taskNew').addEventListener('click',()=>newTask().catch(e=>showToast(e.message)));
  $('#taskFormBack').addEventListener('click',()=>switchView('tasks'));
  $('#agreementTasks').addEventListener('click',()=>{$('#agreementDialog').close();open('tasks');});
  $('#taskForm').elements.when.addEventListener('change',e=>{$('#taskTimeLabel').hidden=e.target.value!=='schedule';$('#taskForm').elements.due.required=e.target.value==='schedule';});
  $('#taskForm').addEventListener('submit',async e=>{
    e.preventDefault();if(!formScope||!formScope.scope.current()||formScope.who!==identity()){showToast('笔记已变化，请重新打开任务表单。');return;}
    const f=e.target,scope=formScope.scope,who=formScope.who,data=new FormData(f),when=data.get('when');
    const payload={title:data.get('title'),instruction:data.get('instruction'),note_uid:scope.noteUid,reference_ids:data.getAll('reference'),web:data.has('web'),model:data.get('model'),effort:data.get('effort'),...(when==='draft'?{due_at:null}:when==='schedule'?{due_at:new Date(data.get('due')).getTime()}:{})};
    if(payload.reference_ids.length>8){showToast('每个任务最多选择8份资料');return;}
    if(when==='schedule'&&(!Number.isFinite(payload.due_at)||payload.due_at<=Date.now())){showToast('请选择将来的执行时间');return;}
    $('#taskSave').disabled=true;
    try{await request('',payload);if(scope.current()&&who===identity()){switchView('tasks');await refresh();showToast(when==='draft'?'任务已保存':'任务已安排，完成后成果会留在资料区。');}}
    catch(err){showToast(err.message);$('#materialsStatus').textContent=err.message;}finally{$('#taskSave').disabled=false;}
  });
  const width=value=>{const w=Math.max(300,Math.min(Number(value)||380,Math.min(760,innerWidth*.58)));document.documentElement.style.setProperty('--materials-width',w+'px');return w;};
  try{width(localStorage.getItem('alongside.materials.width'));if(localStorage.getItem('alongside.materials.open')==='1')setOpen(true);}catch{}
  const grip=$('#materialsResize');let dragging=false;
  grip.addEventListener('pointerdown',e=>{dragging=true;grip.setPointerCapture(e.pointerId);e.preventDefault();});
  grip.addEventListener('pointermove',e=>{if(dragging)width(innerWidth-e.clientX);});
  const done=()=>{if(dragging){dragging=false;try{localStorage.setItem('alongside.materials.width',String($('#materialsPanel').offsetWidth));}catch{}}};
  grip.addEventListener('pointerup',done);grip.addEventListener('pointercancel',done);
  grip.addEventListener('keydown',e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();const w=width($('#materialsPanel').offsetWidth+(e.key==='ArrowLeft'?30:-30));try{localStorage.setItem('alongside.materials.width',String(w));}catch{}}});
  window.addEventListener('resize',()=>width(parseFloat(document.documentElement.style.getPropertyValue('--materials-width'))));
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&visible()&&!document.querySelector('dialog[open]'))setOpen(false);});
  setInterval(()=>{scopeChanged();if(document.visibilityState!=='hidden')refresh().catch(()=>{});},3000);
}
