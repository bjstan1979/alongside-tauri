import {apiFetch} from './bridge.js';
import {$,esc,showToast} from './dom.js';
import {state} from './state.js';
import {toolNewNote,toolLoadNote} from './notes.js';
import {guideTopics} from './guide-content.js';
import {openBackups} from './protection.js';

const hadDraft=!!(localStorage.getItem('alongside.current_note.v2')||localStorage.getItem('alongside.note'));
let guide=null,ready=false,busy=false,initialRequest;
const request=async(body)=>{
  const r=await apiFetch('/api/guide',body?{method:'POST',body:JSON.stringify(body),quietAuth:true}:{quietAuth:true});
  const data=await r.json();if(!r.ok)throw Error(data.error||'无法读取引导状态');return data;
};
async function save(data){await request(data);guide={...guide,...data};}
function closeSettings(){$('#settings').classList.remove('open');}
function settings(name){closeDialogs();$('[data-settings-view="'+name+'"]').click();$('#settings').classList.add('open');}
function closeDialogs(){for(const id of ['welcomeDialog','helpDialog'])if($('#'+id).open)$('#'+id).close();}
function openWelcome(){closeSettings();closeDialogs();$('#welcomeDialog').showModal();}
export function openGuide(){closeSettings();closeDialogs();$('#helpDialog').showModal();}
function renderStep(){
  const bar=$('#practiceGuide');
  if(!guide?.practice_uid||guide.step>=4){bar.hidden=true;return;}
  bar.hidden=false;
  const steps=[['写下两句话','在“随手记”写下你正在想的事。不必完整，也不必写得漂亮。'],['一起把想法说清','选中一句话，点「说不清这里」即发起讨论。这一轮只讨论，不改正文；还没配置模型也可以跳过。'],['精炼一个想法','自己在“留下的想法”写一句话，或明确请助手精炼到这个区块。看过修改后再应用；不满意就撤销，不必留下整段聊天。'],['回头看看来路','打开「来路」，看刚才文字如何变化，以及当时的讨论。查看不会恢复旧版本。']];
  $('#practiceTitle').textContent=(guide.step+1)+'/4 · '+steps[guide.step][0];
  $('#practiceText').textContent=state.noteUid===guide.practice_uid?steps[guide.step][1]:'你正在写另一篇笔记。练习已暂停，不会影响这篇的内容。';
  $('#practiceReturn').hidden=state.noteUid===guide.practice_uid;
  $('#practiceNext').hidden=state.noteUid!==guide.practice_uid||guide.step===3;
  $('#practiceAction').hidden=state.noteUid!==guide.practice_uid||guide.step===0||guide.step===2;
  $('#practiceAction').textContent=guide.step===3?'打开来路':'连接模型';
}
async function practice(){
  if(busy)return;busy=true;
  try{
    guide=await request();
    if(!window.__alongsideBN?.ready()||!state.booted)throw Error('编辑器还在准备，请稍后再试');
    if(guide.practice_uid&&guide.step<4){
      const r=await apiFetch('/api/notes/get',{method:'POST',body:JSON.stringify({note_uid:guide.practice_uid})});
      if(r.ok){closeDialogs();renderStep();return;}
      if(r.status!==404)throw Error('暂时无法读取练习笔记，请稍后再试');
      await save({practice_uid:null,step:4});
    }
    // Explicit click is the only creation path; the existing save-before-switch
    // implementation refuses to overwrite an unsaved/conflicting workspace.
    const result=await toolNewNote('我的第一篇 · 练习');
    if(!result.startsWith('新笔记《'))throw Error(result);
    const practiceUid=state.noteUid;
    await save({welcomed:true,practice_uid:practiceUid,step:0});closeDialogs();renderStep();if(state.noteUid===practiceUid)window.__alongsidePM.pmFocusTrailing();
  }catch(e){showToast(e.message);}finally{busy=false;}
}
function action(name){
  if(name==='practice')return practice();
  if(name==='model'||name==='persona')return settings(name);
  closeDialogs();
  if(name==='backups'){if(guide?.admin)openBackups();else showToast('整库备份由管理员管理。你可以使用更多菜单导出自己的 Markdown。');return;}
  const ids={history:'historyBtn',materials:'referencesBtn',chat:'orb'};
  if(name==='chat'){if(state.collapsed)$('#orb').click();$('#bInput').focus();return;}
  if(name==='materials'&&!$('#materialsPanel').hidden)return;
  $('#'+ids[name])?.click();
}
async function initialize(){
  if(ready||!state.booted||!window.__alongsideBN?.ready())return;ready=true;
  try{
    guide=await initialRequest||await request();
    $('#adminSettings').hidden=!guide.admin;
    if(!guide.welcomed&&!guide.hasNotes&&!hadDraft&&!state.workspaceConflict&&!$('#tokModal'))openWelcome();
    renderStep();
  }catch{/* Writing stays available offline. Settings offers an explicit retry. */}
}
export function bindGuide(){
  initialRequest=request().catch(()=>null);
  document.body.insertAdjacentHTML('beforeend',`<dialog class="learning-dialog welcome-dialog" id="welcomeDialog" aria-labelledby="welcomeTitle">
    <p class="learning-kicker">并肩陪伴笔记</p><h1 id="welcomeTitle">你慢慢写，<br>我陪你一起想。</h1>
    <p class="welcome-copy">从还说不清的念头，到有自己声音的作品。<br>一路的对话、推敲与改变，都有来路。</p>
    <p class="learning-muted">在这里写下想法，和 AI 一起推敲，把值得留下的理解精炼成笔记。<br>笔记保存在本机；调用模型时，相关内容会发送给你选择的模型服务。</p>
    <div class="learning-actions"><button id="welcomeWrite" class="learning-primary">开始写作</button><button id="welcomePractice">跟着做一遍</button></div><p class="learning-muted">不必现在学会所有功能。使用指南始终在设置里。</p>
  </dialog><dialog class="learning-dialog" id="helpDialog" aria-labelledby="helpTitle"><header><div><p class="learning-kicker">随时回来看看</p><h2 id="helpTitle">使用指南</h2></div><button data-close="helpDialog" aria-label="关闭使用指南">×</button></header><div class="help-layout"><nav aria-label="指南主题" id="helpTopics"></nav><article id="helpArticle"></article></div><footer><button id="showIntro">产品介绍</button><button id="helpPractice">第一篇练习</button></footer></dialog>`);
  $('.topbar').insertAdjacentHTML('afterend',`<section id="practiceGuide" class="practice-guide" aria-label="第一篇笔记练习" hidden><div><strong id="practiceTitle"></strong><p id="practiceText"></p></div><div class="learning-actions"><button id="practiceReturn" hidden>回到练习</button><button id="practiceAction" hidden>连接模型</button><button id="practiceNext">下一步 / 跳过</button><button id="practiceEnd" title="保留笔记，结束引导；刷新后不再自动出现">结束练习</button><button id="practiceHide" aria-label="暂时收起练习引导">×</button></div></section>`);
  const selectTopic=i=>{const t=guideTopics[i];$('#helpArticle').innerHTML='<h3>'+esc(t.title)+'</h3><p>'+esc(t.text)+'</p><button id="helpAction">'+esc(t.label)+'</button>';$('#helpAction').onclick=e=>{e.stopPropagation();action(t.action);};$('#helpTopics').querySelectorAll('button').forEach((b,n)=>b.setAttribute('aria-current',n===i?'page':'false'));};
  guideTopics.forEach((t,i)=>{const b=document.createElement('button');b.textContent=t.title;b.onclick=()=>selectTopic(i);$('#helpTopics').appendChild(b);});selectTopic(0);
  $('#guideSettings').onclick=openGuide;
  $('[data-close="helpDialog"]').onclick=()=>$('#helpDialog').close();
  $('#showIntro').onclick=openWelcome;
  $('#helpPractice').onclick=practice;$('#welcomePractice').onclick=practice;
  const dismiss=async()=>{try{await save({welcomed:true});}catch{showToast('欢迎页偏好尚未同步，下次连接后可再试。');}$('#welcomeDialog').close();window.pmView?.focus();};
  $('#welcomeWrite').onclick=dismiss;
  $('#welcomeDialog').addEventListener('cancel',e=>{e.preventDefault();dismiss();});
  $('#practiceHide').onclick=()=>{$('#practiceGuide').hidden=true;showToast('已收起练习，可从设置 → 使用指南继续。');};
  $('#practiceEnd').onclick=async()=>{if(busy)return;busy=true;const button=$('#practiceEnd');button.disabled=true;try{await save({welcomed:true,practice_uid:null,step:4});renderStep();showToast('练习已结束，写下的笔记会保留。');}catch(e){showToast('尚未结束练习：'+e.message);}finally{busy=false;button.disabled=false;}};
  $('#practiceNext').onclick=async()=>{if(busy||state.noteUid!==guide?.practice_uid)return;busy=true;try{await save({step:guide.step+1});renderStep();}catch(e){showToast(e.message);}finally{busy=false;}};
  $('#practiceAction').onclick=e=>{e.stopPropagation();action(guide.step===3?'history':'model');};
  $('#practiceReturn').onclick=async()=>{if(busy)return;busy=true;try{const r=await toolLoadNote(guide.practice_uid);if(state.noteUid!==guide.practice_uid)showToast(r);renderStep();}finally{busy=false;}};
  // Mutation observer reads identity only; never changes editor content.
  new MutationObserver(()=>{if(!$('#practiceGuide').hidden)renderStep();}).observe($('#noteName'),{childList:true,characterData:true,subtree:true});
  new ResizeObserver(()=>document.body.style.setProperty('--practice-height',($('#practiceGuide').getBoundingClientRect().height+16)+'px')).observe($('#practiceGuide'));
  window.addEventListener('alongside:ready',initialize);
}
