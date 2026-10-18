// Shared files, companion-specific selection and execution records.
import {apiFetch,bridgeToken} from './bridge.js';
import {state} from './state.js';
import {$,el,showToast} from './dom.js';
import { t } from './i18n.js';
import { renderVoiceList } from './voice.js';
const identity=()=>bridgeToken()+'@'+state.noteUid;
async function request(path,data){
  const r=await apiFetch('/api/skills'+path,data===undefined?{}:{method:'POST',body:JSON.stringify(data)}),out=await r.json();
  if(!r.ok)throw new Error(out.error||'技能操作未完成');return out;
}
export async function skillTool(kind,args={}){
  const key=identity(),uid=state.noteUid;let out;
  const query=a=>'?'+new URLSearchParams({...a,note_uid:uid});
  if(kind==='list_skills'){out=await request(query({}));out.skills=out.skills.map(s=>({...s,enabled:out.config.enabled.includes(s.id)}));}
  else if(kind==='read_skill')out=await request('/read'+query(args));
  else if(kind==='skill_command_status')out=await request('/run'+query(args));
  else if(kind==='recall_skill_runs')out=await request('/history'+query(args));
  else out=await request('/'+({check_skill:'check',run_skill_command:'run',cancel_skill_command:'cancel'}[kind]),{...args,note_uid:uid});
  if(identity()!==key)throw new Error('陪伴者已切换，结果留在原陪伴者的技能经历中。');
  if(kind==='run_skill_command'&&out.status==='pending')document.dispatchEvent(new CustomEvent('alongside:open-skills'));
  return {ok:true,...out};
}
const button=(label,fn)=>{const b=el('button','revision-action',label);b.type='button';b.addEventListener('click',async()=>{b.disabled=true;try{await fn();}catch(e){showToast(e.message);}finally{b.disabled=false;}});return b;};
const names=()=>({pending:t('等待确认'),queued:t('等待启动'),running:t('运行中'),completed:t('已完成'),failed:t('执行失败'),cancelled:t('已取消'),timed_out:t('已超时'),interrupted:t('已中断')});
let loadSeq=0;
function runCard(r,uid,current){
  const card=el('details','skill-card run-card'),title=el('summary','',names()[r.status]||r.status),output=el('pre','skill-output'),voice=el('div');
  card.append(title,el('p','hint',(r.source_kind==='command'?t('命令工具')+' · ':t('技能')+' · ')+r.skill_id+' · '+new Date(r.created_at).toLocaleString()));
  card.append(el('pre','skill-output',JSON.stringify({program:r.command.program,args:r.command.args,cwd:r.command.cwd,timeout_ms:r.command.timeout_ms,...(r.command.shell_env?{shell_env:t('加载 Bash 用户环境')}:{}),...(r.command.stdin?{stdin:r.command.stdin}:{})},null,2)));
  const controls=el('div','skill-actions');card.append(controls,output,voice);
  const drawVoice=d=>{voice.replaceChildren();if(d.audio?.length)renderVoiceList(voice,d.audio,r.id,uid);};
  drawVoice(r);
  const query=offset=>'/run?'+new URLSearchParams({note_uid:uid,id:r.id,offset});
  const detail=async(offset=0)=>{const d=await request(query(offset));if(!current())return;title.textContent=(names()[d.status]||d.status)+(d.exit_code!=null?' · 退出码 '+d.exit_code:'');
    if(!offset)output.textContent='';output.textContent+=(d.stdout||'')+(d.stderr?'\n'+t('标准错误')+'：\n'+d.stderr:'')+(d.truncated?'\n（'+t('输出过长，已截断')+'）':'');
    controls.replaceChildren();renderActions(d);drawVoice(d);
    if(d.next!=null)controls.append(button(t('读取后续输出'),()=>detail(d.next)));
  };
  const renderActions=d=>{
    if(d.status==='pending')controls.append(button(t('确认运行'),async()=>{if(!current())return;await request('/approve',{note_uid:uid,id:r.id});if(current())await detail();}));
    if(['pending','running'].includes(d.status))controls.append(button(d.status==='pending'?t('取消'):t('停止运行'),async()=>{if(!current())return;await request('/cancel',{note_uid:uid,id:r.id});if(current())await detail();}));
    controls.append(button(t('查看 / 刷新结果'),()=>{if(current())return detail();}));
  };
  renderActions(r);return card;
}
export async function loadSkillLibrary(runtime){
  const seq=++loadSeq,key=identity(),uid=state.noteUid,box=$('#skillsBody');
  const current=()=>seq===loadSeq&&identity()===key&&!$('#skillsListView').hidden;
  box.replaceChildren(el('p','materials-help',t('正在读取技能库…')));
  try{
    const d=await request('?'+new URLSearchParams({note_uid:uid,...(runtime?{runtime}:{})}));if(!current())return;
    if(d.environment_error){
      /* 环境不可达（如 WSL 未运行）：仍渲染运行环境切换，保证能切回本机，而不是只剩错误文本。 */
      box.replaceChildren(el('h3','mp-view-title',t('给这位陪伴者的技能')),el('p','materials-help',d.environment_error));
      const settings=el('div','skill-settings'),runtimeLabel=el('label','',t('运行环境')),runtimeSelect=el('select');
      runtimeSelect.id='skillRuntime';runtimeLabel.htmlFor=runtimeSelect.id;
      for(const v of (d.runtimes||['native']))runtimeSelect.add(new Option(v==='wsl'?t('WSL（Linux 技能）'):t('本机'),v));runtimeSelect.value=d.runtime;
      runtimeSelect.addEventListener('change',()=>loadSkillLibrary(runtimeSelect.value));
      settings.append(runtimeLabel,runtimeSelect);
      box.append(settings,el('p','materials-help',t('当前运行环境不可用。切换运行环境后重新读取；本机环境无需 WSL。')),button(t('重新读取'),()=>loadSkillLibrary()));
      return;
    }
    box.replaceChildren();
    const enabled=new Set(d.runtime===d.config.runtime?d.config.enabled:[]),form=el('form','skill-form'),settings=el('div','skill-settings');
    /* 头行只放标题和保存：三项环境设置与说明收进「运行环境」，
       列表才是这一页的主体。 */
    const head=el('div','mp-view-head'),headTitle=el('h3','mp-view-title',t('给这位陪伴者的技能'));
    const save=el('button','revision-action mp-btn--primary',t('保存技能设置'));save.type='submit';save.id='skillSave';
    head.append(headTitle,save);form.append(head);
    const runtimeLabel=el('label','',t('运行环境')),runtimeSelect=el('select');runtimeSelect.id='skillRuntime';runtimeLabel.htmlFor=runtimeSelect.id;
    for(const v of d.runtimes)runtimeSelect.add(new Option(v==='wsl'?t('WSL（Linux 技能）'):t('本机'),v));runtimeSelect.value=d.runtime;
    runtimeSelect.addEventListener('change',()=>loadSkillLibrary(runtimeSelect.value));settings.append(runtimeLabel,runtimeSelect);
    const policyLabel=el('label','',t('命令执行')),policy=el('select');policy.id='skillPolicy';policyLabel.htmlFor=policy.id;
    for(const [v,text]of [['ask',t('运行前由我确认')],['auto',t('允许自动执行')],['disabled',t('仅阅读技能说明')]])policy.add(new Option(text,v));policy.value=d.config.policy;settings.append(policyLabel,policy);
    const shellLabel=el('label','',t('命令环境')),shell=el('select');shell.id='skillShellEnv';shellLabel.htmlFor=shell.id;
    shell.add(new Option(t('继承应用环境'),'false'));if(d.runtime==='wsl'||d.platform!=='win32')shell.add(new Option(t('加载 Bash 用户环境'),'true'));shell.value=String(!!d.config.shell_env);settings.append(shellLabel,shell);
    /* 运行环境与执行策略是安全控制，保持在首屏可见；说明文字收进折叠注。 */
    const settingsBox=el('section','mp-settings');
    settingsBox.append(settings);
    const boundary=el('details','mp-note');
    boundary.append(el('summary','',t('权限与执行说明')),
      el('p','materials-help',t('勾选后，陪伴者可以按需阅读技能，并调用它要求的命令。每位陪伴者分别设置。')),
      el('p','materials-help',t('命令使用当前系统用户的权限，可访问文件和网络。只启用你信任的技能。')),
      el('p','materials-help',t('依赖 Bash 中凭据的技能请选择加载 Bash 用户环境。添加技能不等于认证成功；先检查依赖并执行只读验证。凭据不要放进参数或发给模型。')));
    form.append(settingsBox,boundary);
    const search=el('input','skill-search');search.type='search';search.placeholder=t('搜索技能');search.setAttribute('aria-label',t('搜索技能'));form.append(search);
    const list=el('div','skill-list');
    const rows=[];
    for(const skill of d.skills){
      const card=el('section','skill-card'),label=el('label','skill-toggle'),check=el('input');check.type='checkbox';check.checked=enabled.has(skill.id);check.dataset.skillId=skill.id;
      check.addEventListener('change',()=>{check.checked?enabled.add(skill.id):enabled.delete(skill.id);save.textContent=t('保存技能设置');});
      label.append(check,document.createTextNode(skill.name+(skill.builtin?' · '+t('内置'):skill.source==='portable'?' · '+t('便携目录'):'')));card.append(label,el('p','materials-help',skill.description));
      const docs=el('details'),summary=el('summary','',t('查看技能说明')),content=el('pre','skill-output');docs.append(summary,content);
      docs.addEventListener('toggle',async()=>{if(!docs.open||content.textContent)return;content.textContent=t('正在读取…');try{const result=await request('/describe?'+new URLSearchParams({note_uid:uid,id:skill.id,runtime:d.runtime}));if(current())content.textContent=result.content;}catch(e){if(current())content.textContent=e.message;}});card.append(docs);list.append(card);rows.push({card,text:(skill.name+' '+skill.id+' '+skill.description).toLowerCase()});
    }
    const empty=el('p','materials-help',d.skills.length?t('没有匹配的技能。'):t('此环境还没有技能。将技能文件夹放入下方目录，再刷新即可。'));empty.hidden=!!d.skills.length;
    search.addEventListener('input',()=>{let count=0;for(const r of rows){r.card.hidden=!r.text.includes(search.value.trim().toLowerCase());if(!r.card.hidden)count++;}empty.hidden=!!count;});
    const skillListDetails=el('details','skill-section');skillListDetails.open=true;skillListDetails.append(el('summary','',t('可用技能')+'（'+d.skills.length+'）'),list,empty);form.append(skillListDetails);
    form.addEventListener('submit',async e=>{e.preventDefault();if(!current())return;save.disabled=true;try{await request('',{note_uid:uid,enabled:[...enabled],runtime:d.runtime,policy:policy.value,shell_env:shell.value==='true',expected_version:d.config.version});if(current()){showToast(t('这位陪伴者的技能设置已保存'));await loadSkillLibrary();}}catch(e){if(current())showToast(e.message);}finally{save.disabled=false;}});
    box.append(form);
    const locations=el('details','mp-note');
    locations.append(el('summary','',t('技能目录与工作目录')),el('p','materials-help',t('技能目录共享；工作目录按陪伴者分开保存，不是系统沙箱。')),el('pre','skill-output',t('技能（按优先顺序）')+'：\n'+(d.skill_roots||[d.skill_root]).join('\n')+(d.portable_cli?'\n'+t('便携 CLI')+'：'+d.portable_cli:'')+'\n'+t('工作目录')+'：'+d.workspace));
    box.append(locations);
    const toolbar=el('div','materials-actions');toolbar.append(button(t('刷新技能库'),()=>loadSkillLibrary(d.runtime)));box.append(toolbar);
    const history=el('div','skill-history-list');
    const historyDetails=el('details','skill-history');historyDetails.append(el('summary','',t('执行记录')),history);
    box.append(historyDetails);
    const pendingBox=el('div','skill-pending');box.insertBefore(pendingBox,form);await renderHistory(history,uid,current,'',undefined,pendingBox,'skill');
  }catch(e){if(current())box.replaceChildren(el('p','materials-help',e.message),button(t('重新读取'),()=>loadSkillLibrary()));}
}
export async function renderHistory(box,uid,current,q,before,pendingBox,kind=''){
  const d=await request('/history?'+new URLSearchParams({note_uid:uid,q,kind,...(before?{before}:{})}));if(!current())return;
  if(!before)box.replaceChildren();if(!d.records.length&&!before)box.append(el('p','materials-help',t('还没有执行记录。启用工具后，可以让陪伴者试着使用它。')));
  if(pendingBox){const pending=d.records.filter(r=>r.status==='pending');if(pending.length)pendingBox.append(el('h3','skill-heading',t('等待你确认')),el('p','materials-help',t('以下命令尚未运行。核对后可以确认或取消。')));for(const r of pending){const card=runCard(r,uid,current);card.open=true;pendingBox.append(card);}}
  for(const r of d.records)if(!pendingBox||r.status!=='pending'){const card=runCard(r,uid,current);if(!pendingBox)card.open=true;box.append(card);}
  if(d.more){const more=button(t('更早的执行记录'),async()=>{await renderHistory(box,uid,current,q,d.next_cursor,undefined,kind);if(current())more.remove();});box.append(more);}
}
let historySeq=0;
export async function loadSkillHistory(){
  const seq=++historySeq,key=identity(),uid=state.noteUid,box=$('#externalHistoryRows');
  const current=()=>seq===historySeq&&identity()===key&&!$('#externalHistory').hidden&&$('#revisionDialog').open;
  box.replaceChildren(el('p','materials-help',t('正在读取工具经历…')));
  try{await renderHistory(box,uid,current,$('#externalHistoryQuery').value.trim());}catch(e){if(current())box.replaceChildren(el('p','materials-help',e.message));}
}
