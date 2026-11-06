import { $,el,showToast } from './dom.js';
import { apiFetch,bridgeAvailable,bridgeToken } from './bridge.js';
import { state,workspaceScope } from './state.js';
import { toolSaveNote } from './workspace.js';
import { cfg } from './model-config.js';
import { refreshReferences } from './references.js';
import { t } from './i18n.js';

// The form owns its async identity: a late model/catalog response cannot replace a newer form.
let current=null,serial=0,bound=false;
function prerequisite(status,text,{connect=false,retry=false,pending=false}={}){
  const box=$('#taskPrerequisite'),message=$('#taskPrerequisiteText');
  if(box){box.hidden=false;box.dataset.state=status;box.setAttribute('aria-busy',String(pending));}
  if(message)message.textContent=text;
  const connectButton=$('#taskConnectModel'),retryButton=$('#taskRetryModels');
  if(connectButton){connectButton.hidden=!connect;connectButton.disabled=pending;}
  if(retryButton){retryButton.hidden=!retry;retryButton.disabled=pending;}
}
function permissionSummary(){
  const f=$('#taskForm'),summary=$('#taskPermissionSummary');if(!summary)return;
  const count=f.querySelectorAll('input[name="reference"]:checked').length,wake=f.elements.execution_mode.value==='wake';
  summary.textContent=[t(wake?'唤醒本篇陪伴者':'独立后台执行者'),t('可读取本篇笔记'),wake?t('可按需读取本书架已共享资料'):t('仅使用所选资料')+' · '+count+'/8',t(f.elements.web.checked?'允许访问公开网页':'不访问公开网页'),!wake&&f.elements.notify.checked?t('完成后唤醒'):t('成果留在资料区')].join(' · ');
}
const identity=()=>bridgeToken()+':'+state.noteUid;
function timing(){
  const f=$('#taskForm'),when=f.elements.when.value,repeat=['daily','weekly'].includes(when);
  $('#taskTimeLabel').hidden=when!=='schedule';f.elements.due.required=when==='schedule';
  const missed=$('#taskMissedLabel');if(missed)missed.hidden=['draft','now'].includes(when);
  $('#taskRecurrence').hidden=!repeat;$('#taskWeekday').hidden=when!=='weekly';
  f.elements.time.required=repeat;f.elements.timezone.required=repeat;
  $('#taskNotifyLabel').hidden=f.elements.execution_mode.value==='wake';
  $('#taskReferencesLegend').textContent=f.elements.execution_mode.value==='wake'?t('额外指定资料（最多8份；本书架已共享资料可按需读取）'):t('允许使用的资料（最多8份）');
  permissionSummary();
}
export function invalidateTaskForm(){current=null;serial++;}
export async function openTaskForm({edit=null,parent=null,scheduled=null,materials,show,request,refresh}){
  if(!bridgeAvailable())throw new Error('后台任务需要运行中的桥接服务。');
  if(!state.booted||state.switchingWorkspace)throw new Error('请等笔记加载完成。');
  const n=++serial,scope=workspaceScope.capture({document:false}),who=identity();
  const valid=()=>n===serial&&scope.current()&&who===identity();
  const saved=await toolSaveNote(null,true);
  if(/^(保存失败|保存冲突)/.test(saved))throw new Error(saved);if(!valid())return;
  await refreshReferences();if(!valid())return;
  show();const ctx=current={scope,who,edit,parent,request,refresh,valid,ready:false,loading:false,saving:false,retry:null};
  const f=$('#taskForm');f.reset();$('#taskFormTitle').textContent=edit?'编辑任务':parent?'继续研究':'预先安排的任务';
  $('#taskParent').hidden=!parent&&!edit?.parent_run_id;
  $('#taskParent').textContent=parent?'基于「'+parent.task.title+'」。原成果保留；下方列出本次继承的资料，可调整。':edit?.parent_run_id?'这是关联研究任务，原成果仍作为本次资料。':'';
  f.elements.timezone.value=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const source=edit||parent?.task;
  f.elements.execution_mode.value=source?.execution_mode||'background';f.elements.notify.checked=!!source?.notify;
  if(source){f.elements.title.value=edit?source.title:('继续：'+source.title).slice(0,120);f.elements.instruction.value=edit?source.instruction:'';f.elements.web.checked=!!source.web;f.elements.minutes.value=source.budget_ms/60000;f.elements.rounds.value=source.max_rounds;f.elements.tools.value=source.max_tools||16;f.elements.tokens.value=source.max_output_tokens;}
  if(edit){const s=edit.schedule;f.elements.when.value=s.kind==='once'?'draft':s.kind;f.elements.missed.value=s.missed;f.elements.time.value=s.time||'09:00';f.elements.timezone.value=s.timezone||f.elements.timezone.value;f.elements.weekday.value=String(s.weekday??1);}
  if(edit?.schedule.kind==='once'&&scheduled){
    f.elements.when.value=scheduled.due_at>Date.now()?'schedule':'now';
    const local=new Date(scheduled.due_at);f.elements.due.value=new Date(local.getTime()-local.getTimezoneOffset()*60000).toISOString().slice(0,16);
  }
  $('#taskReferences').replaceChildren();timing();$('#taskSave').disabled=true;
  const select=f.elements.model;select.disabled=true;select.onchange=null;
  select.replaceChildren(new Option(t('正在读取模型…'),''));f.elements.effort.disabled=true;
  $('#materialsStatus').textContent='';
  prerequisite('loading',t('正在准备任务资料…'),{pending:true});
  const selected=new Set(edit?.reference_ids|| (parent?[parent.reference_id,...(parent.snapshot?.reference_ids||[])].slice(0,8):[]));
  try{
    const refs=[...materials()];
    for(const id of selected)if(!refs.some(r=>r.id===id)){
      const response=await apiFetch('/api/references/read?id='+encodeURIComponent(id));const d=await response.json();
      if(!response.ok)throw new Error('继承的资料已不可用，请重新选择来源。');refs.push(d.reference);
    }
    if(!valid())return;
    const picker=el('details','task-reference-picker'),trigger=el('summary'),list=el('div','task-reference-options');
    const update=()=>{
      const inputs=[...list.querySelectorAll('input')],chosen=inputs.filter(input=>input.checked);
      trigger.textContent=chosen.length?t('已选资料')+' · '+chosen.length+'/8':t('选择资料')+' · 0/8';
      for(const input of inputs)input.disabled=!input.checked&&chosen.length>=8;
      permissionSummary();
    };
    for(const r of refs){const label=el('label','task-check'),input=el('input');input.type='checkbox';input.name='reference';input.value=r.id;input.checked=selected.has(r.id);label.append(input,el('span','',r.title));list.append(label);input.addEventListener('change',update);}
    if(!refs.length)list.append(el('p','materials-help',t('这本书架还没有参考资料。任务仍可读取笔记和公开网页。')));
    picker.append(trigger,list);$('#taskReferences').append(picker);update();
    picker.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();picker.open=false;trigger.focus();}});
    $('#materialsStatus').textContent=edit?t('编辑会替换尚未开始的安排，已有报告与执行配置不变。'):'';
  }catch(e){
    if(valid()){
      select.replaceChildren(new Option(t('任务资料不可用'),''));
      prerequisite('error',t('任务资料加载失败，请重新打开表单。'));
      $('#materialsStatus').textContent=e.message;
    }
    return;
  }
  let catalogSerial=0,initialized=false,preferredModel='',preferredEffort='';
  const reloadModels=async()=>{
    if(!valid()||ctx.loading||ctx.saving)return;
    const load=++catalogSerial,c=cfg();
    if(!initialized){preferredModel=source?.model||c.model||'';preferredEffort=source?.effort??c.reasoning_effort;}
    else if(ctx.ready){preferredModel=select.value;preferredEffort=f.elements.effort.value;}
    ctx.loading=true;ctx.ready=false;select.disabled=true;select.onchange=null;
    f.elements.effort.disabled=true;$('#taskSave').disabled=true;
    select.replaceChildren(new Option(t('正在读取模型…'),''));
    prerequisite('loading',t('正在读取模型…'),{retry:true,pending:true});
    let connectRequired=false;
    try{
      /* 兼容接口只有一个当前配置模型：不请求模型目录，也不要求 OAuth。 */
      if(c.provider==='openai'){
        const model=String(c.model||'').trim();
        if(!(c.base&&(c.key||c.key_set)&&model)){
          select.replaceChildren(new Option(t('请先配置兼容接口模型'),''));
          prerequisite('connect-required',t('请先在设置中填写 Base URL、Key 与模型名。'),{connect:true});
          return;
        }
        select.replaceChildren(new Option(model,model));select.value=model;
        f.elements.effort.replaceChildren(new Option(t('模型默认'),''));
        for(const level of ['low','medium','high'])f.elements.effort.add(new Option(t({low:'低',medium:'中',high:'高'}[level]),level));
        f.elements.effort.disabled=false;
        if(['low','medium','high'].includes(preferredEffort))f.elements.effort.value=preferredEffort;
        initialized=true;ctx.ready=true;select.disabled=false;
        prerequisite('ready',t('将使用设置中的兼容接口模型。'));
        return;
      }
      // Catalog availability is rendered inside this prerequisite; never interrupt the task draft with the bridge-token modal.
      const response=await apiFetch('/api/openai-oauth/models',{quietAuth:true});
      connectRequired=[401,403,409].includes(response.status);
      const d=await response.json();
      if(!response.ok)throw new Error(d.error||t(connectRequired?'请先完成 Sign in with ChatGPT':'模型目录暂时不可用，请重试。'));
      if(!valid()||load!==catalogSerial)return;
      if(!Array.isArray(d.models))throw new Error(t('模型目录格式无效，请重试。'));
      const models=d.models.filter(m=>m&&typeof m.id==='string'&&m.id.trim());
      if(!models.length){
        select.replaceChildren(new Option(t('没有可用的 OpenAI 模型'),''));
        prerequisite('empty',t('没有可用的 OpenAI 模型。请检查模型连接后重试。'),{connect:true,retry:true});
        return;
      }
      select.replaceChildren(new Option(t('选择后台任务模型'),''));
      for(const m of models)select.add(new Option(m.name||m.id,m.id));
      if(models.some(m=>m.id===preferredModel))select.value=preferredModel;
      const efforts=()=>{
        const previous=f.elements.effort.value,levels=models.find(m=>m.id===select.value)?.thinking_efforts,allowed=Array.isArray(levels)?levels:[];
        f.elements.effort.replaceChildren(new Option(t('模型默认'),''));
        for(const level of allowed)if(['low','medium','high'].includes(level))f.elements.effort.add(new Option(t({low:'低',medium:'中',high:'高'}[level]),level));
        f.elements.effort.value=allowed.includes(previous)?previous:'';
      };
      select.onchange=efforts;efforts();
      if([...f.elements.effort.options].some(o=>o.value===preferredEffort))f.elements.effort.value=preferredEffort;
      initialized=true;ctx.ready=true;select.disabled=false;f.elements.effort.disabled=false;
      prerequisite('ready',t('模型已就绪，请选择本次任务使用的模型。'));
    }catch(e){
      if(!valid()||load!==catalogSerial)return;
      select.replaceChildren(new Option(t(connectRequired?'请先完成 Sign in with ChatGPT':'OpenAI 模型暂时不可用'),''));
      const needsConnection=connectRequired||[401,403,409].includes(e.status);
      prerequisite(needsConnection?'connect-required':'error',t(needsConnection?'请先完成 Sign in with ChatGPT，再重试读取模型。':'模型目录读取失败，请检查连接后重试。')+(e.message?' '+e.message:''),{connect:needsConnection,retry:true});
    }finally{
      if(valid()&&load===catalogSerial){ctx.loading=false;$('#taskSave').disabled=!ctx.ready||ctx.saving;}
    }
  };
  ctx.retry=reloadModels;
  await reloadModels();
}
export function bindTaskForm(done){
  if(bound)return;bound=true;
  $('#taskRetryModels')?.addEventListener('click',e=>{e.preventDefault();if(current?.valid())void current.retry?.();});
  $('#taskConnectModel')?.addEventListener('click',e=>{e.preventDefault();if(current?.valid()&&!current.loading&&!current.saving)document.dispatchEvent(new CustomEvent('alongside:open-model-settings',{bubbles:true}));});
  $('#taskForm').addEventListener('change',permissionSummary);
  document.addEventListener('pointerdown',e=>{
    const picker=$('#taskReferences .task-reference-picker');
    if(picker?.open&&!picker.contains(e.target))picker.open=false;
  });
  $('#taskForm').elements.execution_mode.addEventListener('change',timing);
  $('#taskForm').elements.when.addEventListener('change',timing);
  $('#taskForm').addEventListener('submit',async e=>{
    e.preventDefault();const ctx=current;if(!ctx?.valid()){showToast('笔记已变化，请重新打开任务表单。');return;}
    if(!ctx.ready||ctx.loading||ctx.saving){showToast(t('请先等待模型就绪。'));return;}
    const {edit,parent,scope,request,refresh}=ctx,data=new FormData(e.target),when=data.get('when'),repeat=['daily','weekly'].includes(when);
    const payload={title:data.get('title'),instruction:data.get('instruction'),note_uid:scope.noteUid,reference_ids:data.getAll('reference'),web:data.has('web'),model:data.get('model'),effort:data.get('effort'),
      schedule:{kind:repeat?when:'once',missed:data.get('missed'),...(repeat?{time:data.get('time'),timezone:data.get('timezone').trim(),...(when==='weekly'?{weekday:Number(data.get('weekday'))}:{})}:{})},
      execution_mode:data.get('execution_mode'),notify:data.get('execution_mode')==='background'&&data.has('notify'),
      budget_ms:Number(data.get('minutes'))*60000,max_rounds:Number(data.get('rounds')),max_tools:Number(data.get('tools')),max_output_tokens:Number(data.get('tokens')),
      ...(when==='draft'?{due_at:null}:when==='schedule'?{due_at:new Date(data.get('due')).getTime()}:{}),
      ...(edit?{id:edit.id,expected_version:edit.version}:parent?{parent_run_id:parent.id}:{})};
    if(payload.reference_ids.length>8){showToast('每个任务最多选择8份资料');return;}
    if(when==='schedule'&&(!Number.isFinite(payload.due_at)||payload.due_at<=Date.now())){showToast('请选择将来的执行时间');return;}
    ctx.saving=true;$('#taskSave').disabled=true;
    const retryButton=$('#taskRetryModels'),connectButton=$('#taskConnectModel');
    if(retryButton)retryButton.disabled=true;if(connectButton)connectButton.disabled=true;
    try{await request(edit?'/edit':'',payload);if(ctx.valid()){done();await refresh();showToast(when==='draft'?'任务已保存':'任务已安排，成果会留在资料区。');}}
    catch(err){if(ctx.valid()){showToast(err.message);$('#materialsStatus').textContent=err.message;}}
    finally{if(ctx.valid()){ctx.saving=false;$('#taskSave').disabled=!ctx.ready||ctx.loading;if(retryButton)retryButton.disabled=ctx.loading;if(connectButton)connectButton.disabled=ctx.loading;}}
  });
}
