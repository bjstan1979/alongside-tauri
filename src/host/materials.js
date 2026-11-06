import {preference,persistPreference} from './preferences.js';
import {loadCommandLibrary} from './commands.js';
import {loadSkillLibrary} from './skills.js';
import { t as tr } from './i18n.js';
import { $,askConfirm,bInput,el,showToast } from './dom.js';
import { apiFetch,bridgeAvailable,bridgeToken } from './bridge.js';
import { state,workspaceScope } from './state.js';
import { refreshReferences,openReference,closeReader,closeReaderAndSaveProgress,isReferencePending,toggleReferencePending,deleteReference } from './references.js';
import { renderChatMarkdown } from './chat-markdown.js';
import { offerReplyAppend } from './messages.js';
import { avoidMaterials } from './bubble.js';
import { relayoutPaper } from './layout.js';
import { setNoteWidth } from './workspace-layout.js';
import { openTaskForm,bindTaskForm,invalidateTaskForm } from './task-form.js';
import { toggleBubble } from './bubble.js';
import { showFermentRef } from './selection.js';
import { diffRevisionText } from '../revision-diff.js';
import {toolSaveNote} from './workspace.js';
import {cfg as modelCfg} from './model-config.js';

let materials=[],tasks=[],runs=[],owner='',sequence=0,view='materials',openedRun=null,runSignature='';
/* 两击删除的武装状态：挂在模块级而非 DOM，避免 3 秒轮询重渲染时丢失
   （任务运行中时 run 计数频繁变化，列表频繁重建，会打断正在进行的确认） */
let armedDelete=null;
let refreshing=false,readerSequence=0,listSignature='';
const statusNames=()=>({queued:tr('排队中'),scheduled:tr('已安排'),running:tr('执行中'),retrying:tr('等待重试'),awaiting_confirmation:tr('等待确认'),paused:tr('已暂停'),completed:tr('已完成'),failed:tr('失败'),cancelled:tr('已停止'),interrupted:tr('已中断'),missed:tr('已跳过')});
const pending=s=>['queued','scheduled','running','retrying','awaiting_confirmation','paused'].includes(s);
/* 状态色彩只做语义提示：运行/完成/需确认/失败，视觉强度都低于标题。 */
const toneOf=s=>({running:'running',completed:'done',queued:'running',scheduled:'running',retrying:'warn',awaiting_confirmation:'warn',paused:'warn',failed:'error',interrupted:'warn',cancelled:'error',missed:'warn'})[s]||'';
const date=t=>t?new Date(t).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
const identity=()=>bridgeToken()+':'+state.noteUid;
const button=(text,fn,cls='')=>{const b=el('button',cls,text);b.type='button';b.addEventListener('click',()=>Promise.resolve().then(fn).catch(e=>showToast(e.message)));return b;};
async function request(path='',body){
  const r=await apiFetch('/api/tasks'+path,body===undefined?{}:{method:'POST',body:JSON.stringify(body)});
  const d=await r.json();if(!r.ok)throw new Error(d.error||'任务读取失败');return d;
}
function visible(){return !$('#materialsPanel').hidden;}
function setOpen(open,persist=true){
  const panel=$('#materialsPanel'),reopen=$('#materialsReopen');
  const changed=visible()!==open,focusWasInside=panel.contains(document.activeElement),focusWasReopen=document.activeElement===reopen;
  panel.hidden=!open;reopen.hidden=open;document.body.classList.toggle('materials-open',open);
  if(changed&&state.booted)avoidMaterials(open,persist);
  relayoutPaper();
  $('#referencesBtn').setAttribute('aria-expanded',String(open));
  reopen.setAttribute('aria-expanded',String(open));
  if(persist)persistPreference('materialsOpen',open);
  if(!open){closeReaderAndSaveProgress();readerSequence++;}else refresh().catch(e=>showToast(e.message));
  if(changed&&focusWasInside&&!open)reopen.focus({preventScroll:true});
  if(changed&&focusWasReopen&&open)$('#materialsClose').focus({preventScroll:true});
}
/* 五个页签常驻：不再把工具收进「更多工具」折叠项。表单与执行详情
   属于任务页签的子视图，页签保持按下态，标题随之说明当前位置。 */
const VIEW_TITLES={materials:'资料库',tasks:'任务',form:'任务',run:'任务',skills:'技能库',commands:'命令工具',inbox:'收件箱'};
function switchView(next){
  if(next!=='form')invalidateTaskForm();
  closeReader();readerSequence++;view=next;openedRun=null;runSignature='';
  for(const [id,type]of [['materialsListView','materials'],['tasksListView','tasks'],['skillsListView','skills'],['commandsListView','commands'],['inboxListView','inbox'],['taskForm','form'],['taskRunView','run']])$('#'+id).hidden=type!==view;
  $('#skillsTab').setAttribute('aria-pressed',String(next==='skills'));
  if(next==='skills')loadSkillLibrary();
  $('#commandsTab').setAttribute('aria-pressed',String(next==='commands'));
  if(next==='commands')loadCommandLibrary();
  $('#inboxTab').setAttribute('aria-pressed',String(next==='inbox'));
  if(next==='inbox')loadInbox();
  $('#materialsTab').setAttribute('aria-pressed',String(next==='materials'));
  $('#tasksTab').setAttribute('aria-pressed',String(['tasks','form','run'].includes(next)));
  const title=$('#materialsTitle');if(title)title.textContent=tr(VIEW_TITLES[next]||'资料与任务');
}
function scopeChanged(){
  if(owner===identity())return false;
  owner=identity();++sequence;readerSequence++;materials=[];tasks=[];runs=[];openedRun=null;refreshing=false;listSignature='';
  fermentData=null;fermentOpen=false;materialGroupState.clear();
  switchView('materials');$('#materialsStatus').textContent='';renderMaterials();renderTasks();return true;
}
function renderMaterials(){
  const box=$('#materialsList');box.replaceChildren();const q=$('#materialsFilter').value.trim().toLowerCase();
  const runOf=r=>runs.find(x=>x.id===r.origin_task_run);
  const finishOf=r=>r.origin_task_finished_at||(runOf(r)?.finished_at)||r.created_at;
  const seenOf=r=>runOf(r)?.seen!==undefined?!!runOf(r).seen:(r.origin_task_seen!=null?!!r.origin_task_seen:true);
  const materialRow=(r,result)=>{const run=runOf(r),row=el('div','material-row');const item=button('',()=>openReference(r.id),'material-item');
    item.append(el('span','material-icon',result?'▤':r.kind==='image'?'▧':r.kind==='webpage'?'↗':'≡'),el('span','material-title',r.title));
    const when=finishOf(r);if(when)item.append(el('small','materials-help',date(when)));
    // Results remain in chronological history without unread obligations.
    const actions=el('div','material-row-actions');
    const selected=isReferencePending(r.id);
    const attach=button(selected?tr('取消引用'):tr('引用'),()=>toggleReferencePending(r.id),'material-select');
    attach.setAttribute('aria-label',(selected?tr('取消本次引用'):tr('在下一条消息引用'))+'：'+r.title);
    const consequence=r.shared?tr('历史引用的原件仍保留。'):r.origin_task_run?tr('对应任务记录和成果原件仍保留。'):tr('原文件会被删除，无法从资料库恢复。');
    const remove=button(tr('删除'),async()=>{
      if(remove.dataset.armed!=='1'){armedDelete={id:r.id,expires:Date.now()+3000};remove.dataset.armed='1';remove.classList.add('arm');remove.title=tr('再次点击确认删除。')+consequence;remove.textContent=tr('确认删除');remove.setAttribute('aria-label',tr('确认删除')+'：'+r.title);setTimeout(()=>{if(remove.isConnected&&remove.dataset.armed==='1'){remove.dataset.armed='0';disarmDelete(remove,r.title);if(armedDelete&&armedDelete.id===r.id)armedDelete=null;}},3000);return;}
      remove.dataset.armed='0';if(armedDelete&&armedDelete.id===r.id)armedDelete=null;
      await deleteReference(r.id);
    },'material-delete');
    remove.setAttribute('aria-label',tr('从资料库删除')+'：'+r.title);
    /* 轮询重建后恢复未过期的武装态（含剩余倒计时）；行已消失则丢弃 */
    if(armedDelete&&armedDelete.id===r.id){
      if(Date.now()<armedDelete.expires){
        remove.dataset.armed='1';remove.classList.add('arm');remove.title=tr('再次点击确认删除。')+consequence;remove.textContent=tr('确认删除');remove.setAttribute('aria-label',tr('确认删除')+'：'+r.title);
        setTimeout(()=>{if(remove.isConnected&&remove.dataset.armed==='1'){remove.dataset.armed='0';disarmDelete(remove,r.title);if(armedDelete&&armedDelete.id===r.id)armedDelete=null;}},armedDelete.expires-Date.now());
      }else armedDelete=null;
    }
    actions.append(attach,remove);row.append(item,actions);return row;};
  for(const [label,result]of [[tr('任务成果'),true],[tr('上传资料'),false]]){
    const rows=materials.filter(r=>!!r.origin_task_run===result&&r.title.toLowerCase().includes(q));if(!rows.length)continue;
    const groupHead=el('h3','materials-group',label);
    groupHead.append(el('span','materials-group-count',String(rows.length)));
    box.appendChild(groupHead);
    if(result){
      /* 同一任务的成果收拢成组：组键为 task_id；旧成果缺失关联时各自成组，不误合并。 */
      const groups=new Map();
      for(const r of rows){
        const run=runOf(r);const key=run?.task_id||r.origin_task_id||null;
        const gid=key?'task:'+key:'run:'+(r.origin_task_run||r.id);
        const g=groups.get(gid)||{gid,title:run?.task_id?null:r.origin_task_title,count:0,latest:0,rows:[]};
        if(run?.task_id){g.title=null;}
        else if(r.origin_task_title){g.title=r.origin_task_title;}
        if(!g.title&&key)g.title=null;
        g.rows.push(r);g.count++;g.latest=Math.max(g.latest,finishOf(r)||0);
        groups.set(gid,g);
      }
      const ordered=[...groups.values()].sort((a,b)=>b.latest-a.latest);
      for(const g of ordered){
        g.rows.sort((a,b)=>(finishOf(b)||0)-(finishOf(a)||0));
        const group=el('details','material-group');group.dataset.taskGroup=g.gid;
        group.open=materialGroupState.has(g.gid)?materialGroupState.get(g.gid):(ordered.indexOf(g)===0&&g.gid.startsWith('task:'));
        group.addEventListener('toggle',()=>materialGroupState.set(g.gid,group.open));
        const sum=el('summary');
        const task=g.title?null:tasks.find(t=>t.id===(runOf(g.rows[0])?.task_id||g.rows[0].origin_task_id));
        const label2=g.title||task?.title||g.rows[0].title;
        sum.append(el('span','material-group-title',label2),el('small','materials-help',g.count+' '+tr('份成果')+' · '+date(g.latest)));group.append(sum);
        for(const r of g.rows)group.append(materialRow(r,result));
        box.append(group);
      }
    }else{
      const container=el('div','materials-upload-list mp-list');
      for(const r of rows)container.append(materialRow(r,result));
      box.append(container);
    }
  }
  if(!box.childElementCount)box.append(el('p','materials-empty',q?tr('没有匹配的资料。'):tr('把书、图片或摘录放在这里。任务完成后的成果也会留在这里，不会直接写进正文。')));
}
function disarmDelete(btn,title){
  btn.classList.remove('arm');btn.title=tr('从资料库删除')+'：'+title;btn.textContent=tr('删除');btn.setAttribute('aria-label',tr('从资料库删除')+'：'+title);
}
async function runAgain(t,due){await request('/run',{id:t.id,...(due!==undefined?{due_at:due}:{})});await refresh();}
function renderTasks(){
  const box=$('#tasksList');box.replaceChildren();
  for(const t of tasks.filter(t=>!t.archived)){
    const histories=runs.filter(r=>r.task_id===t.id),last=histories[0],busy=histories.some(r=>pending(r.status));
    const row=el('details','task-item');row.dataset.taskId=t.id;
    const taskSummary=el('summary');taskSummary.append(el('span','task-summary-title',t.title));row.append(taskSummary);
    row.addEventListener('toggle',()=>{if(row.open)for(const other of box.querySelectorAll('.task-item[open]'))if(other!==row)other.open=false;});
    const stateLabel=t.paused?tr('任务已暂停'):last?(statusNames()[last.status]||last.status):tr('尚未执行');
    const stateWhen=last?date(last.status==='scheduled'?last.due_at:last.created_at):'';
    /* 状态只出现一次：收起的行靠摘要里的胶囊，展开后靠正文首行。 */
    const chip=(text,tone)=>{const n=el('span','task-state',text);n.dataset.tone=tone;return n;};
    const tone=toneOf(t.paused?'paused':last?.status);
    taskSummary.append(chip(stateLabel,tone));
    const stateRow=el('p','task-state-row');
    if(stateWhen)stateRow.append(el('span','materials-help',stateWhen));
    row.append(el('p','task-description',t.instruction),stateRow);
    if(!stateWhen)stateRow.remove();
    if(t.schedule.kind!=='once')row.append(el('p','materials-help',(t.schedule.kind==='daily'?tr('每天'):'每周'+'日一二三四五六'[t.schedule.weekday])+' '+t.schedule.time+' · '+t.schedule.timezone+(t.next_due&&!t.paused?' · '+tr('下次（本机）')+date(t.next_due):'')));
    row.append(el('p','materials-help',(t.created_by==='agent'?tr('陪伴者安排')+' · ':'')+(t.execution_mode==='wake'?tr('唤醒本篇陪伴者'):tr('独立后台执行者'))+(t.notify?' · '+tr('完成后唤醒'):'')));
    if(t.paused&&t.pause_reason)row.append(el('p','task-error',t.pause_reason));
    const actions=el('div','task-actions');
    if(busy){const active=histories.find(r=>pending(r.status));actions.append(button(active.status==='running'?tr('停止'):tr('取消安排'),async()=>{await request('/cancel',{id:active.id});await refresh();}));}
    else if(!t.paused){
      actions.append(button(tr('立即执行'),()=>runAgain(t)),button(tr('定时执行'),()=>{
        if(row.querySelector('.task-schedule'))return;
        const area=el('div','task-schedule'),input=el('input');input.type='datetime-local';input.setAttribute('aria-label',tr('任务执行时间（本机时区）'));
        const hint=el('p','materials-help',tr('只安排这一次。需要反复执行（每天/每周）：点「编辑」→ 执行方式选「每天」或「每周」。'));
        hint.style.flexBasis='100%';
        area.append(input,button(tr('安排'),async()=>{const when=new Date(input.value).getTime();if(!Number.isFinite(when)||when<=Date.now())throw new Error('请选择将来的执行时间');await runAgain(t,when);}),button(tr('取消'),()=>area.remove()),hint);row.append(area);
      }));
    }
    actions.append(button(t.paused?tr('恢复任务'):tr('暂停任务'),async()=>{await request('/pause',{id:t.id,expected_version:t.version,paused:!t.paused});await refresh();}));
    actions.append(button(tr('编辑'),()=>newTask({edit:t})));
    if(!busy)actions.append(button(tr('归档'),async()=>{await request('/archive',{id:t.id});await refresh();}));
    if(last)actions.append(button(tr('查看记录'),()=>showRun(last.id)));row.append(actions);
    if(histories.length>1){const details=el('details','task-history'),summary=el('summary','',histories.length+' 次执行');details.append(summary);for(const r of histories)details.append(button(date(r.created_at)+' · '+statusNames()[r.status],()=>showRun(r.id)));row.append(details);}
    box.append(row);
  }
  const archived=tasks.filter(t=>t.archived);
  if(archived.length){const d=el('details','task-history');d.append(el('summary','',archived.length+' 个已归档任务'));for(const t of archived){const row=el('div','task-actions');row.append(el('span','',t.title),button(tr('恢复'),async()=>{await request('/archive',{id:t.id,archived:false});await refresh();}));const last=runs.find(r=>r.task_id===t.id);if(last)row.append(button(tr('记录'),()=>showRun(last.id)));d.append(row);}box.append(d);}
  if(!tasks.length)box.append(el('p','materials-empty',tr('留下一件想做的事：查资料、读一章书，或准备一份报告。你继续写，成果稍后在这里等你。')));
  $('#taskUnread').textContent='';
  $('#referencesBtn').classList.remove('has-task-results');
  $('#referencesBtn').title=tr('这本书架的资料与任务');
  $('#agreementTaskCount').textContent=tasks.filter(t=>!t.archived).length+' 个任务 →';
  renderFermentSection(box);
}
/* ---------- 后台发酵（认知循环）：默认关闭，按篇显式开启 ---------- */
let fermentData=null,fermentOpen=false;
/* 任务成果分组的折叠状态：轮询重渲染时恢复用户选择，不强制重新展开。 */
const materialGroupState=new Map();
const fermentOutcome=()=>({
  attribution_rejected:tr('归属核对未通过：未将这条联想带回'),session_changed:tr('会话已变化：本轮联想未投递'),
  generated:tr('生成了联想'),no_new_evidence:tr('暂无新证据：本轮未重复调用模型'),duplicate_candidate:tr('候选重复：未重复加入相同联想'),no_association:tr('暂无联想：这次没有发现值得带回的新联系'),
  quote_rejected:tr('引用校验未通过：引用未能对应本轮原文，联想未展示'),
  invalid_output:tr('执行失败：模型返回格式不完整或内容不符合要求'),
  failed:tr('执行失败：本次未能完成，请检查模型连接；后台会按间隔再试'),
  unknown:tr('已运行，结果原因未记录（旧版本记录）')
});
const fermentRequest=async(path='',body)=>{
  const r=await apiFetch('/api/ferment'+path,body===undefined?{}:{method:'POST',body:JSON.stringify(body)});
  const d=await r.json();if(!r.ok)throw new Error(d.error||'发酵设置读取失败');return d;
};
async function trackFermentQuestion(item) {
  const config = modelCfg() || {};
  const model = String(config.model || fermentData?.config?.model || '').trim();
  if (!model) throw new Error(tr('当前没有可用模型，无法创建追踪任务。'));
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const schedule = { kind: 'daily', time: '09:00', timezone, missed: 'skip' };
  const title = ('持续追踪：' + item.title).slice(0, 120);
  const instruction = [
    '持续追踪这个尚未解决的问题或待验证假设：',
    item.title,
    item.body,
    '',
    '原来源：' + (item.old_quote || '（未记录）'),
    '',
    '每期只报告新增证据、反例、适用边界和结论变化；没有新进展就明确说没有新进展，不重复旧内容。不要修改本页正文。',
  ].join('\n');
  const task = await request('', {
    note_uid: state.noteUid,
    title,
    instruction,
    reference_ids: [],
    model,
    effort: config.reasoning_effort || fermentData?.config?.effort || '',
    web: !!fermentData?.config?.web,
    schedule,
    execution_mode: 'background',
    notify: false,
    created_by: 'user',
  });
  try {
    await fermentRequest('/track', { note_uid: state.noteUid, id: item.id, task_id: task.id });
  } catch (error) {
    /* 任务已经创建成功，标记失败只影响卡片状态，不谎报任务失败。 */
    showToast(tr('追踪任务已创建，但联想标记未保存；请在任务区确认。'));
  }
  showToast(tr('已交给后台持续追踪：每天 09:00 检查。完成后在任务区查看。'));
  switchView('tasks');
  await refresh();
}

async function loadFermentBody(body){
  const scope=workspaceScope.capture({document:false});
  body.replaceChildren(el('p','materials-help',tr('读取中…')));
  try{
    const data=await fermentRequest('?note_uid='+encodeURIComponent(scope.noteUid));
    if(!scope.current())return;
    fermentData=data;
  }catch(e){if(scope.current())body.replaceChildren(el('p','task-error',e.message));return;}
  body.replaceChildren();
  const cfg=fermentData.config,queue=fermentData.queue||[];
  body.append(el('p','materials-help',tr('你离线的时候，后台会定期把这篇的旧思考（历史对话、笔记旧段、约定与记忆）与可选的网页新资料静默碰撞。碰出有据可依的联想时排入队列，最多留 5 条；你回来后以系统事件进入会话，陪伴者在合适的时机自然提起——不是用户发言，也不会改正文。每天最多循环 3 次、投递 1 条；只在离线半小时后运行。搜索的查询词由笔记内容提炼，会发给搜索服务。')));
  const history=fermentData.runs||[];
  if(history.length){
    body.append(el('p','materials-help',tr('上次结果')+'：'+(fermentOutcome()[history[0].outcome]||fermentOutcome().unknown)));
    const details=el('details','task-history');details.append(el('summary','',tr('运行记录（最近 20 次）')));
    for(const run of history)details.append(el('p','materials-help',date(run.started_at)+' · '+(fermentOutcome()[run.outcome]||fermentOutcome().unknown)));
    body.append(details);
  }
  if(!cfg||!cfg.enabled){
    const form=el('div','task-actions');
    const interval=el('select');interval.setAttribute('aria-label',tr('发酵间隔'));interval.style.flex='0 1 9em';
    for(const [v,label] of [[2,tr('每 2 小时')],[6,tr('每 6 小时')],[12,tr('每 12 小时')],[24,tr('每天一次')]])interval.append(new Option(label,String(v)));interval.value='6';
    const web=el('input');web.type='checkbox';web.id='fermentWeb';web.checked=true;
    const webLabel=el('label','', '');webLabel.append(web,document.createTextNode(' '+tr('结合网页新资料')));webLabel.style.flex='0 1 auto';
    const model=el('select');model.setAttribute('aria-label',tr('发酵模型'));model.style.flex='1 1 12em';
    const effort=el('select');effort.setAttribute('aria-label',tr('思考力度'));effort.style.flex='0 1 7em';
    form.append(interval,webLabel,model,effort);
    body.append(form,button(tr('开启后台发酵'),async()=>{
      if(!model.value)throw new Error('请选择发酵模型');
      await fermentRequest('',{note_uid:state.noteUid,enabled:true,interval_hours:Number(interval.value),web:web.checked,model:model.value,effort:effort.value});
      showToast(tr('后台发酵已开启'));await loadFermentBody(body);
    },''));
    model.replaceChildren(new Option(tr('正在读取模型…'),''));
    if(modelCfg().provider==='openai'){
      const c=modelCfg(),current=String(c.model||'').trim();
      if(!(c.base&&(c.key||c.key_set)&&current)){
        model.replaceChildren(new Option(tr('请先配置兼容接口模型'),''));
        body.append(el('p','task-error',tr('开启前请先在设置里填写 Base URL、Key 与模型名。')));
        return;
      }
      model.replaceChildren(new Option(current,current));
      effort.replaceChildren(new Option(tr('模型默认'),''));
      for(const level of ['low','medium','high'])effort.add(new Option({low:tr('低'),medium:tr('中'),high:tr('高')}[level],level));
      if(['low','medium','high'].includes(c.reasoning_effort||''))effort.value=c.reasoning_effort;
      body.append(el('p','materials-help',tr('使用设置中的兼容接口模型；开启后可随时在此停止。')));
      return;
    }
    body.append(el('p','materials-help',tr('模型列表来自设置里的 ChatGPT 账号。开启后可随时在此停止。')));
    try{
      const r=await apiFetch('/api/openai-oauth/models');const d=await r.json();if(!r.ok)throw new Error(d.error||'请先完成 Sign in with ChatGPT');
      model.replaceChildren(new Option(tr('选择发酵模型'),''));
      for(const m of d.models)model.add(new Option(m.name||m.id,m.id));
      effort.replaceChildren(new Option(tr('模型默认'),''));
      for(const level of (d.models.find(x=>x.id===model.value)?.thinking_efforts||[]))if(['low','medium','high'].includes(level))effort.add(new Option({low:tr('低'),medium:tr('中'),high:tr('高')}[level],level));
      model.addEventListener('change',()=>{effort.replaceChildren(new Option(tr('模型默认'),''));for(const level of (d.models.find(x=>x.id===model.value)?.thinking_efforts||[]))if(['low','medium','high'].includes(level))effort.add(new Option({low:tr('低'),medium:tr('中'),high:tr('高')}[level],level));});
    }catch(e){model.replaceChildren(new Option(tr('模型列表读取失败'),''));body.append(el('p','task-error',e.message+'（开启前请先在设置里完成 ChatGPT 授权）'));}
    return;
  }
  const status=el('p','materials-help',tr('已开启')+' · '+(cfg.interval_hours>=24?tr('每天一次'):'每 '+cfg.interval_hours+' 小时')+' · 今日循环 '+cfg.cycles_today+'/3'+(cfg.last_cycle_at?' · 上次循环 '+date(cfg.last_cycle_at):' · '+tr('等待第一次离线循环'))+(cfg.web?' · '+tr('结合网页资料'):' · '+tr('不搜网页')));
  body.append(status);
  body.append(el('p','materials-help',cfg.running?tr('正在发酵…'):!cfg.connected?tr('等待配置聊天模型后继续。'):
    '下次最早运行：'+date(cfg.next_cycle_at)+'。需保持应用运行，且本篇至少半小时无活动；继续使用本篇会推迟运行。'));
  if(history[0]?.outcome==='no_new_evidence')body.append(el('p','materials-help',tr('本篇已扫描过当前证据，新增消息、正文、约定或记忆后才会再次请求模型。')));
  const actions=el('div','task-actions');
  actions.append(button(tr('刷新状态'),()=>loadFermentBody(body)));
  actions.append(button(tr('停止发酵'),async()=>{
    if(!await askConfirm(tr('停止后不再循环，已排队的联想保留。确认停止？')))return;
    await fermentRequest('',{note_uid:state.noteUid,enabled:false,interval_hours:cfg.interval_hours,web:cfg.web,model:cfg.model,effort:cfg.effort});
    await loadFermentBody(body);
  }));
  body.append(actions);
  if(!queue.length)body.append(el('p','materials-empty',history.length?tr('当前没有可展示的联想，运行结果见上方记录。'):tr('尚未开始第一次发酵。达到上方运行条件后，后台会尝试寻找联想。')));
  for(const item of queue){
    const row=el('section','task-item');
    row.append(el('h3','',item.title+(item.kind==='question'?' · '+tr('未解问题'):'')+(item.status==='delivered'?'（'+tr('已提起')+'）':'（'+tr('待提起')+'）')));
    row.append(el('p','task-description',item.body));
    row.append(el('p','materials-help',tr('原文来源')+'：'+({human:tr('人类消息（转述不等于认同）'),agent:tr('agent 的表达（不代表用户认同）'),unknown:tr('笔记正文，作者不明')}[item.source_role]||tr('旧记录，作者未核实'))+'\n'+item.old_quote));
    if(item.new_title)row.append(el('p','materials-help',tr('新材料')+'：'+item.new_title+(item.new_url?'（'+item.new_url+'）':'')));
    row.append(el('p','materials-help',date(item.created_at)+(item.delivered_at?' · '+tr('投递于')+' '+date(item.delivered_at):'')));
    const actions=el('div','task-actions');
    actions.append(button(tr('引用到对话'),()=>{
      if(state.generating||state.switchingWorkspace){showToast(tr('请等当前操作结束，再引用发酵候选。'));return;}
      showFermentRef(item);
      toggleBubble(true);
      bInput.focus();
      showToast(tr('已放入对话引用。请补充你想讨论的方向后发送。'));
    }));
    if(item.kind==='question'){
      if(item.tracked_task_id)actions.append(el('span','materials-help',tr('已交给后台追踪')));
      else actions.append(button(tr('交给后台持续追踪'),()=>trackFermentQuestion(item)));
    }
    if(item.status==='queued')actions.append(button(tr('忽略这条'),async()=>{await fermentRequest('/dismiss',{note_uid:state.noteUid,id:item.id});await loadFermentBody(body);}));
    row.append(actions);
    body.append(row);
  }
}
function renderFermentSection(box){
  const details=el('details','task-history');details.open=fermentOpen;
  details.append(el('summary','',tr('后台发酵（离线认知循环）')));
  const body=el('div');details.append(body);
  details.addEventListener('toggle',()=>{fermentOpen=details.open;if(details.open)loadFermentBody(body).catch(e=>showToast(e.message));});
  if(fermentOpen)loadFermentBody(body).catch(e=>showToast(e.message));
  box.append(details);
}
async function refresh(){
  if(!state.booted||state.switchingWorkspace||!bridgeAvailable())return;scopeChanged();if(refreshing)return;
  if(state.noteId==null){tasks=[];runs=[];renderTasks();return;}
  const scope=workspaceScope.capture({document:false}),who=owner,seq=++sequence;refreshing=true;
  try{
    const data=await request('?note_uid='+encodeURIComponent(scope.noteUid));if(!scope.current()||who!==identity()||seq!==sequence)return;
    const expandedTasks=new Set([...document.querySelectorAll('#tasksList .task-item[open]')].map(node=>node.dataset.taskId));
    const sig=JSON.stringify(data);tasks=data.tasks;runs=data.runs;
    if(!$('#taskAllowAIWake').disabled)$('#taskAllowAIWake').checked=!!data.preferences?.allow_ai_wake;
    if(sig!==listSignature){listSignature=sig;renderTasks();for(const id of expandedTasks){const node=document.querySelector('#tasksList .task-item[data-task-id="'+CSS.escape(id)+'"]');if(node)node.open=true;}renderMaterials();}
    if(view==='run'&&openedRun)await updateRun(openedRun);
    // Completed reports become references even if the browser was closed.
    if(runs.some(r=>r.reference_id&&!materials.some(m=>m.id===r.reference_id)))await refreshReferences();
    if(view!=='form')$('#materialsStatus').textContent='';
  }catch(e){if(scope.current()&&seq===sequence&&visible())$('#materialsStatus').textContent=e.message;}
  finally{if(seq===sequence)refreshing=false;}
}
function newTask(options={}){return openTaskForm({...options,scheduled:options.edit?runs.find(r=>r.task_id===options.edit.id&&['queued','scheduled'].includes(r.status)):null,materials:()=>materials,show:()=>switchView('form'),request,refresh});}
async function showRun(rid){switchView('run');openedRun=rid;$('#taskRunView').replaceChildren(el('p','materials-help',tr('正在读取执行记录…')));await updateRun(rid);}
function markRunSeen(rid){
  const cached=runs.find(x=>x.id===rid);if(cached)cached.seen=1;
  for(const material of materials)if(material.origin_task_run===rid)material.origin_task_seen=1;
  renderTasks();renderMaterials();
}
async function updateRun(rid){
  const scope=workspaceScope.capture({document:false}),who=identity();const r=await request('/run?id='+encodeURIComponent(rid));
  if(!scope.current()||who!==identity()||openedRun!==rid||view!=='run')return;
  const sig=JSON.stringify(r);if(sig===runSignature)return;
  const sel=getSelection();if(sel&&!sel.isCollapsed&&$('#taskRunView').contains(sel.anchorNode))return;runSignature=sig;
  const box=$('#taskRunView');box.replaceChildren();box.append(button(tr('← 返回任务'),()=>switchView('tasks')));
  box.append(el('h3','task-run-title',r.task.title),el('p','task-state',statusNames()[r.status]+' · '+date(r.started_at||r.due_at)));
  const meta=el('section','task-run-meta');meta.append(el('h4','',tr('执行说明')),el('p','materials-help',(r.task.execution_mode==='wake'?tr('主会话唤醒')+' · ':tr('独立后台执行者')+' · ')+tr('模型')+'：'+r.task.model+(r.task.effort?' · '+r.task.effort:'')+(r.snapshot?' · '+tr('笔记版本')+' '+r.snapshot.version:'')),el('p','materials-help',(r.recoverable?tr('进度已保存')+' · ':'')+'模型请求 '+r.round_count+'/'+r.task.max_rounds+' · 工具 '+r.tool_count+'/'+(r.task.max_tools||16)+' · 重试 '+r.retry_count+' · 已记录 '+Math.ceil(r.elapsed_ms/1000)+' 秒 / '+r.task.budget_ms/60000+' 分钟'));
  if(r.error)meta.append(el('p','task-error',r.error));box.append(meta);
  if(pending(r.status)||r.recoverable)box.append(button(tr('停止任务'),async()=>{await request('/cancel',{id:rid});runSignature='';await updateRun(rid);}));
  if(['awaiting_confirmation','failed','interrupted','missed'].includes(r.status)&&(r.recoverable||!r.started_at))box.append(button(r.recoverable?tr('继续执行'):tr('确认补执行'),async()=>{
    const uncertain=['model_pending','search_pending'].includes(r.phase);
    if(uncertain&&!await askConfirm(tr('上次模型或搜索请求的结果不确定，可能已经消耗额度。继续会再次请求，但保留已完成的阅读进度。确认继续？')))return;
    await request('/resume',{id:rid,confirm:uncertain});runSignature='';await updateRun(rid);
  }));
  if(r.reference_id){box.append(button(tr('阅读成果'),()=>openReference(r.reference_id)),button(tr('继续研究'),()=>newTask({parent:r})));}
  if(r.related?.length){const links=el('div','task-lineage');links.append(el('h4','',tr('相关研究')));for(const other of r.related)links.append(button((other.id===r.previous_run_id?tr('上次成果'):other.id===r.task.parent_run_id?tr('研究起点'):tr('后续研究'))+' · '+other.title,()=>showRun(other.id)));box.append(links);}
  if(r.previous_run_id&&r.status==='completed'){
    const details=el('details','task-history'),body=el('div','task-diff');details.append(el('summary','',tr('与上次成果对照')),body);box.append(details);
    // A single request per mounted comparison, including its cached success.
    let requested=false;details.addEventListener('toggle',async()=>{if(!details.open||requested)return;requested=true;body.textContent=tr('正在读取…');try{const previous=await request('/run?id='+encodeURIComponent(r.previous_run_id));if(!scope.current()||who!==identity()||!details.isConnected)return;body.replaceChildren();for(const p of diffRevisionText(previous.report,r.report).parts)body.append(el(p.type==='insert'?'ins':p.type==='delete'?'del':'span','',p.text));}catch(e){if(details.isConnected)body.textContent=e.message;requested=false;}});
  }
  if(r.events.length){const log=el('details','task-history');log.append(el('summary','',r.events.length+' 条运行记录'));for(const e of r.events)log.append(el('p','materials-help',date(e.at)+' · '+e.label+(e.ok===false?' · '+tr('未完成'):'')));box.append(log);}
  if(r.report){const report=el('article','chat-markdown task-report');report.innerHTML=renderChatMarkdown(r.report);box.append(report);if(r.status!=='completed')box.append(el('p','materials-help',tr('这是未完成内容，不代表任务已完成。')));box.append(button(tr('下载 Markdown'),()=>download(r.task.title,r.report)));}
  if(r.status==='completed'&&!r.seen){await request('/seen',{id:rid});if(scope.current()&&who===identity())markRunSeen(rid);}
}
function download(title,body){const blob=new Blob([body],{type:'text/markdown;charset=utf-8'}),url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download=title.replace(/[\\/:*?"<>|]/g,'_')+'.md';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function readerActions(ref){
  const seq=++readerSequence,scope=workspaceScope.capture({document:false}),who=identity();const box=$('#readerTaskActions');box.replaceChildren();box.hidden=true;
  if(!ref.origin_task_run)return;
  const r=await request('/run?id='+encodeURIComponent(ref.origin_task_run));if(seq!==readerSequence||!scope.current()||who!==identity())return;   /* 浮窗后无面板视图概念，只验会话与身份 */
  const actions=el('div','task-actions');box.hidden=false;box.append(actions);
  actions._referenceSources=[{id:ref.id,title:ref.title,chapter:0,block:0}];offerReplyAppend(actions,r.report,{localIcons:true});
  /* OCR#3：浮窗可在面板关闭时打开（聊天引用/托盘直开）——视图类按钮先开面板，
     否则 switchView/showRun 在不可见面板上换视图，点了像没反应。 */
  const withPanel=fn=>()=>{setOpen(true);fn();};
  actions.append(button(tr('下载'),()=>download(ref.title,r.report)),button(tr('继续研究'),()=>newTask({parent:r})),button(tr('执行记录'),withPanel(()=>showRun(r.id))),button(tr('资料列表'),withPanel(()=>switchView('materials'))));
  if(!r.seen){await request('/seen',{id:r.id});if(scope.current()&&who===identity())markRunSeen(r.id);}
}
/* ---------- 随手记收件箱：捕捉框 + 新条目列表（归档；填入对话输入框） ---------- */
async function loadInbox(){
  const body=$('#inboxBody');if(!body)return;
  body.replaceChildren();
  const ta=el('textarea','inbox-input');ta.maxLength=2000;ta.rows=2;
  ta.placeholder=tr('随手丢一句话、一个念头。稍后在这里整理。');
  const btn=el('button','inbox-send',tr('收进收件箱'));btn.type='button';
  const status=el('p','materials-status','');
  const list=el('div','inbox-list');
  const capture=async()=>{
    const text=ta.value.trim();
    if(!text){status.textContent=tr('先写点什么。');return;}
    btn.disabled=true;
    try{
      const r=await apiFetch('/api/inbox',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text})});
      if(!r.ok){const d=await r.json().catch(()=>({}));throw Error(d.error||('HTTP '+r.status));}
      ta.value='';status.textContent='';await refreshInbox(list);
    }catch(e){status.textContent=e.message;}
    finally{btn.disabled=false;}
  };
  btn.addEventListener('click',capture);
  ta.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();capture();}});
  body.append(ta,btn,status,list);
  await refreshInbox(list);
}
async function refreshInbox(list){
  list=list||$('#inboxBody .inbox-list');if(!list)return;
  try{
    const r=await apiFetch('/api/inbox');
    const d=await r.json().catch(()=>({}));
    if(!r.ok)throw Error(d.error||('HTTP '+r.status));
    list.replaceChildren();
    const items=d.items||[];
    if(!items.length){list.append(el('p','materials-empty',tr('收件箱是空的。想到什么，随手丢进来。')));return;}
    for(const it of items){
      const row=el('div','inbox-item');
      row.append(el('p','inbox-text',it.text));
      const acts=el('div','task-actions');
      const put=el('button','',tr('填入对话'));put.type='button';
      put.addEventListener('click',()=>{if(!bInput){showToast(tr('对话输入框未就绪。'));return;}bInput.value=bInput.value?bInput.value+'\n'+it.text:it.text;bInput.focus();bInput.dispatchEvent(new Event('input',{bubbles:true}));});
      const arc=el('button','',tr('归档'));arc.type='button';
      arc.addEventListener('click',async()=>{
        arc.disabled=true;
        try{const r=await apiFetch('/api/inbox/archive',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:it.id})});
          if(!r.ok){const d=await r.json().catch(()=>({}));throw Error(d.error||('HTTP '+r.status));}
          await refreshInbox(list);
        }catch(e){arc.disabled=false;showToast(e.message);}
      });
      acts.append(put,arc);
      row.append(acts);
      list.append(row);
    }
  }catch(e){list.replaceChildren(el('p','task-error',e.message));}
}
export function bindMaterials(){
  document.addEventListener('alongside:tasks-changed',()=>refresh().catch(()=>{}));
  $('#taskAllowAIWake').addEventListener('change',async e=>{
    const input=e.target,scope=workspaceScope.capture({document:false}),who=identity(),value=input.checked;input.disabled=true;
    try{const saved=await toolSaveNote(null,true);if(/^(保存失败|保存冲突)/.test(saved))throw new Error(saved);if(!scope.current()||who!==identity())return;await request('/preferences',{note_uid:scope.noteUid,allow_ai_wake:value});}
    catch(err){if(scope.current()&&who===identity()){input.checked=!value;showToast(err.message);}}
    finally{input.disabled=false;refresh().catch(()=>{});}
  });
  /* 阅读器已是 body 顶层独立浮窗（2026-10-06 用户设计）：点资料标题弹出，不再搬进面板——面板保持标题列表可继续切换 */
  const open=tab=>{scopeChanged();setOpen(true);switchView(tab);refreshReferences().catch(e=>{$('#materialsStatus').textContent=e.message;});};
  document.addEventListener('alongside:open-commands',()=>open('commands'));
  document.addEventListener('alongside:open-skills',()=>open('skills'));
  document.addEventListener('alongside:open-materials',()=>open('materials'));
  /* 工具栏同一颗按钮开与收：已在资料视图就收起，否则切到资料视图。 */
  document.addEventListener('alongside:toggle-materials',()=>{if(visible()&&view==='materials')setOpen(false);else open('materials');});
  document.addEventListener('alongside:close-materials',()=>setOpen(false));
  document.addEventListener('alongside:materials',e=>{scopeChanged();materials=e.detail;renderMaterials();});
  /* 阅读器是独立浮窗（2026-10-06 用户设计）：弹出时不占面板视图——标题列表保持可见可继续切换；
     只做任务成果动作条（readerActions）刷新 */
  document.addEventListener('alongside:reader-open',e=>{readerActions(e.detail).catch(err=>{$('#materialsStatus').textContent=err.message;});});
  document.addEventListener('alongside:reader-closed',()=>{readerSequence++;});
  $('#materialsClose').addEventListener('click',()=>setOpen(false));
  $('#materialsReopen').addEventListener('click',()=>setOpen(true));
  $('#commandsTab').addEventListener('click',()=>switchView('commands'));
  $('#inboxTab').addEventListener('click',()=>switchView('inbox'));
  $('#skillsTab').addEventListener('click',()=>switchView('skills'));
  $('#materialsTab').addEventListener('click',()=>switchView('materials'));$('#tasksTab').addEventListener('click',()=>switchView('tasks'));
  $('#materialsFilter').addEventListener('input',renderMaterials);$('#materialsUpload').addEventListener('click',()=>$('#referenceFile').click());
  $('#taskNew').addEventListener('click',()=>newTask().catch(e=>showToast(e.message)));
  $('#taskFormBack').addEventListener('click',()=>switchView('tasks'));
  $('#agreementTasks').addEventListener('click',()=>{$('#agreementDialog').close();open('tasks');});
  bindTaskForm(()=>switchView('tasks'));
  /* 语言切换时重渲染动态面板（资料/任务列表与可见的技能面板） */
  document.addEventListener('alongside:locale',()=>{renderMaterials();renderTasks();if(!$('#skillsListView').hidden)loadSkillLibrary();if(view==='inbox')loadInbox();});
  /* 双栏里抽屉占右栏：改宽度即改分栏（左缘就是中缝）。窄屏仍保留独立宽度。 */
  const splitMode=()=>!!$('#workspaceShell')&&window.matchMedia('(min-width: 901px)').matches;
  const width=value=>{if(splitMode()){const note=setNoteWidth(innerWidth-(Number(value)||380));relayoutPaper();return innerWidth-note;}const w=Math.max(300,Math.min(Number(value)||380,Math.min(760,innerWidth*.58)));document.documentElement.style.setProperty('--materials-width',w+'px');relayoutPaper();return w;};
  window.addEventListener('alongside:preferences',e=>{
    /* 双栏里宽度归分栏（localStorage 的 split）管：启动时别用旧的固定宽度把它覆盖掉。 */
    if((!e.detail?.keys||e.detail.keys.includes('materialsWidth'))&&!splitMode())width(preference('materialsWidth'));
    if((!e.detail?.keys||e.detail.keys.includes('materialsOpen'))&&visible()!==preference('materialsOpen'))setOpen(preference('materialsOpen'),false);
  });
  const grip=$('#materialsResize');let dragging=false;
  grip.addEventListener('pointerdown',e=>{dragging=true;grip.setPointerCapture(e.pointerId);e.preventDefault();});
  grip.addEventListener('pointermove',e=>{if(dragging)width(innerWidth-e.clientX);});
  const done=()=>{if(dragging){dragging=false;relayoutPaper();if(!splitMode())persistPreference('materialsWidth',$('#materialsPanel').offsetWidth);}};
  grip.addEventListener('pointerup',done);grip.addEventListener('pointercancel',done);
  grip.addEventListener('keydown',e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();const w=width($('#materialsPanel').offsetWidth+(e.key==='ArrowLeft'?30:-30));if(!splitMode())persistPreference('materialsWidth',w);}});
  window.addEventListener('resize',()=>{if(splitMode())return;width(parseFloat(document.documentElement.style.getPropertyValue('--materials-width')));});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented&&visible()&&!document.querySelector('dialog[open]')&&!$('#settings').classList.contains('open')){e.preventDefault();setOpen(false);}});
  setInterval(()=>{scopeChanged();if(document.visibilityState!=='hidden')refresh().catch(()=>{});},3000);
}
