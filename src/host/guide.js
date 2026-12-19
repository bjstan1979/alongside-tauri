import * as editorAdapter from './editor-adapter.js';
import {apiFetch} from './bridge.js';
import {$,esc,showToast} from './dom.js';
import {state} from './state.js';
import {toolNewNote,toolLoadNote} from './notes.js';
import {guideTopics} from './guide-content.js';
import {openShortcutsHelp} from './shortcuts.js';
import {openBackups} from './protection.js';
import {t} from './i18n.js';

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
export function openGuide(){closeSettings();closeDialogs();initialize();$('#helpDialog').showModal();}
const practiceSteps=[
  {title:'先认识书架',text:'这篇练习是当前书架的第一本主题笔记。一个书架对应一位陪伴者；同架笔记共享对话、人格、长期记忆和资料库，页面仍属于具体笔记。',action:'bookshelf',label:'打开书架'},
  {title:'写下两句话',text:'在当前主题笔记写下你正在想的事。不必完整，也不必写得漂亮；翻页或之后新建同架主题笔记，都不会换掉这位陪伴者。'},
  {title:'讨论并留下回应',text:'选中一句话，点「说不清这里」发起只读讨论；觉得回应有用，再点它下方的纸笔图标追加到文末。不点就不会修改正文。',action:'model',label:'连接模型'},
  {title:'看来路与会话',text:'打开「来路」，看文字如何变化以及当时的讨论。要继续历史分支时，用书架的「会话」面板预览并选择；同一书架内切换笔记不会新建会话。',action:'history',label:'打开来路'}
];
let selectedTopic=0;
function renderStep(){
  const bar=$('#practiceGuide');
  if(!guide?.practice_uid||guide.step>=4){bar.hidden=true;return;}
  bar.hidden=false;
  const step=practiceSteps[guide.step]||practiceSteps[0];
  $('#practiceTitle').textContent=t((guide.step+1)+'/4 · '+step.title);
  $('#practiceText').textContent=state.noteUid===guide.practice_uid?t(step.text):t('你正在写另一篇笔记。练习已暂停，不会影响这篇的内容。');
  $('#practiceReturn').hidden=state.noteUid===guide.practice_uid;
  $('#practiceNext').hidden=state.noteUid!==guide.practice_uid||guide.step===3;
  $('#practiceAction').hidden=state.noteUid!==guide.practice_uid||!step.action;
  if(step.action)$('#practiceAction').textContent=t(step.label);
}
async function practice(){
  if(busy)return;busy=true;
  try{
    guide=await request();
    if(!editorAdapter.getBN()?.ready()||!state.booted)throw Error('编辑器还在准备，请稍后再试');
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
    /* 创建已生效（工作区已切换），落账失败重试一次，降低部分失败后下次点击重复建练习笔记的窗口 */
    try{ await save({welcomed:true,practice_uid:practiceUid,step:0}); }
    catch{ await new Promise(r=>setTimeout(r,800)); await save({welcomed:true,practice_uid:practiceUid,step:0}); }
    closeDialogs();renderStep();if(state.noteUid===practiceUid)editorAdapter.getPM()?.pmFocusTrailing?.();
  }catch(e){showToast(e.message);}finally{busy=false;}
}
function action(name){
  if(name==='practice')return practice();
  if(name==='model'||name==='persona')return settings(name);
  if(name==='shortcuts'){closeDialogs();openShortcutsHelp();return;}
  closeDialogs();
  if(name==='backups'){if(guide?.admin)openBackups();else showToast('整库备份由管理员管理。你可以使用更多菜单导出自己的 Markdown。');return;}
  const ids={history:'historyBtn',materials:'referencesBtn',chat:'orb'};
  if(name==='bookshelf'){if($('#bookshelfView').hidden)$('#bookshelfBtn').click();return;}
  if(name==='chat'){if(state.collapsed)$('#orb').click();$('#bInput').focus();return;}
  if(name==='materials'&&!$('#materialsPanel').hidden)return;
  $('#'+ids[name])?.click();
}
async function initialize(){
  if(ready||!state.booted||!editorAdapter.getBN()?.ready())return;ready=true;
  try{
    /* 优先新鲜请求：bindGuide 时刻的 initialRequest 在长 boot 期间可能已过期，
       直接采用会用旧 step/welcomed 覆盖服务端新状态；新鲜请求失败才退回快照。 */
    guide=await request().catch(()=>initialRequest);
    if(!guide)throw Error('引导状态不可读');
    $('#adminSettings').hidden=!guide.admin;
    if(!guide.welcomed&&!guide.hasNotes&&!hadDraft&&!state.workspaceConflict&&!$('#tokModal'))openWelcome();
    renderStep();
  }catch{ready=false;/* 失败时重新武装闩锁：下次 alongside:ready（工作区重建）或打开设置指南时自动重试 */}
}
function renderGuideTopic(){
  const topic=guideTopics[selectedTopic]||guideTopics[0];
  $('#helpArticle').innerHTML='<h3>'+esc(t(topic.title))+'</h3><p>'+esc(t(topic.text))+'</p><button id="helpAction">'+esc(t(topic.label))+'</button>';
  $('#helpAction').onclick=e=>{e.stopPropagation();action(topic.action);};
  $('#helpTopics').querySelectorAll('button').forEach((button,index)=>button.setAttribute('aria-current',index===selectedTopic?'page':'false'));
}
export function bindGuide(){
  initialRequest=request().catch(()=>null);
  document.body.insertAdjacentHTML('beforeend',`<dialog class="learning-dialog welcome-dialog" id="welcomeDialog" aria-labelledby="welcomeTitle">
    <p class="learning-kicker" data-i18n="AI陪伴笔记">AI陪伴笔记</p><h1 id="welcomeTitle"><span data-i18n="你慢慢写，">你慢慢写，</span><br><span data-i18n="我陪你一起想。">我陪你一起想。</span></h1>
    <p class="welcome-copy"><span data-i18n="一个书架是一位陪伴者；书架下的每本笔记是一个主题。">一个书架是一位陪伴者；书架下的每本笔记是一个主题。</span><br><span data-i18n="同架切笔记不换上下文；文字、讨论与改变都有来路。">同架切笔记不换上下文；文字、讨论与改变都有来路。</span></p>
    <p class="learning-muted"><span data-i18n="人格、长期记忆、会话和资料库跟着书架走；页面、修订与双向链接属于具体笔记。">人格、长期记忆、会话和资料库跟着书架走；页面、修订与双向链接属于具体笔记。</span><br><span data-i18n="笔记保存在本机；调用模型时，相关内容会发送给你选择的模型服务。">笔记保存在本机；调用模型时，相关内容会发送给你选择的模型服务。</span></p>
    <div class="learning-actions"><button id="welcomeWrite" class="learning-primary" data-i18n="开始写作">开始写作</button><button id="welcomePractice" data-i18n="跟着做一遍">跟着做一遍</button></div><p class="learning-muted" data-i18n="不必现在学会所有功能。使用指南始终在设置里。">不必现在学会所有功能。使用指南始终在设置里。</p>
  </dialog><dialog class="learning-dialog" id="helpDialog" aria-labelledby="helpTitle"><header><div><p class="learning-kicker" data-i18n="随时回来看看">随时回来看看</p><h2 id="helpTitle" data-i18n="使用指南">使用指南</h2></div><button data-close="helpDialog" aria-label="关闭使用指南" data-i18n-aria="关闭使用指南">×</button></header><div class="help-layout"><nav aria-label="指南主题" id="helpTopics" data-i18n-aria="指南主题"></nav><article id="helpArticle"></article></div><footer><button id="showIntro" data-i18n="产品介绍">产品介绍</button><button id="helpPractice" data-i18n="第一篇练习">第一篇练习</button></footer></dialog>`);
  $('.topbar').insertAdjacentHTML('afterend',`<section id="practiceGuide" class="practice-guide" aria-label="第一篇主题笔记练习" data-i18n-aria="第一篇主题笔记练习" hidden><div><strong id="practiceTitle"></strong><p id="practiceText"></p></div><div class="learning-actions"><button id="practiceReturn" hidden data-i18n="回到练习">回到练习</button><button id="practiceAction" hidden></button><button id="practiceNext" data-i18n="下一步 / 跳过">下一步 / 跳过</button><button id="practiceEnd" title="保留笔记，结束引导；刷新后不再自动出现" data-i18n-title="保留笔记，结束引导；刷新后不再自动出现" data-i18n="结束练习">结束练习</button><button id="practiceHide" aria-label="暂时收起练习引导" data-i18n-aria="暂时收起练习引导">×</button></div></section>`);
  const selectTopic=i=>{selectedTopic=i;renderGuideTopic();};
  const renderGuideNav=()=>{const nav=$('#helpTopics');nav.replaceChildren();guideTopics.forEach((topic,index)=>{const button=document.createElement('button');button.textContent=t(topic.title);button.onclick=()=>selectTopic(index);nav.appendChild(button);});renderGuideTopic();};
  renderGuideNav();
  $('#guideSettings').onclick=openGuide;
  $('[data-close="helpDialog"]').onclick=()=>$('#helpDialog').close();
  $('#showIntro').onclick=openWelcome;
  $('#helpPractice').onclick=practice;$('#welcomePractice').onclick=practice;
  const dismiss=async()=>{try{await save({welcomed:true});}catch{showToast('欢迎页偏好尚未同步，下次连接后可再试。');}$('#welcomeDialog').close();editorAdapter.getView()?.focus();};
  $('#welcomeWrite').onclick=dismiss;
  $('#welcomeDialog').addEventListener('cancel',e=>{e.preventDefault();dismiss();});
  $('#practiceHide').onclick=()=>{$('#practiceGuide').hidden=true;showToast('已收起练习，可从设置 → 使用指南继续。');};
  $('#practiceEnd').onclick=async()=>{if(busy)return;busy=true;const button=$('#practiceEnd');button.disabled=true;try{await save({welcomed:true,practice_uid:null,step:4});renderStep();showToast('练习已结束，写下的笔记会保留。');}catch(e){showToast('尚未结束练习：'+e.message);}finally{busy=false;button.disabled=false;}};
  $('#practiceNext').onclick=async()=>{if(busy||state.noteUid!==guide?.practice_uid)return;busy=true;try{await save({step:guide.step+1});renderStep();}catch(e){showToast(e.message);}finally{busy=false;}};
  $('#practiceAction').onclick=e=>{e.stopPropagation();action(practiceSteps[guide.step]?.action||'model');};
  $('#practiceReturn').onclick=async()=>{if(busy)return;busy=true;try{const r=await toolLoadNote(guide.practice_uid);if(state.noteUid!==guide.practice_uid)showToast(r);renderStep();}finally{busy=false;}};
  // Mutation observer reads identity only; never changes editor content.
  new MutationObserver(()=>{if(!$('#practiceGuide').hidden)renderStep();}).observe($('#noteName'),{childList:true,characterData:true,subtree:true});
  new ResizeObserver(()=>document.body.style.setProperty('--practice-height',($('#practiceGuide').getBoundingClientRect().height+16)+'px')).observe($('#practiceGuide'));
  document.addEventListener('alongside:locale',()=>{renderGuideNav();renderStep();});
  window.addEventListener('alongside:ready',initialize);
}
