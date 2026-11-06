import {persistPreference,preference,savePreference} from './preferences.js';
import { locale, t } from './i18n.js';
// settings: host-page module. See docs/host-modules.md for ownership and startup.
import { syncThemeUI } from './appearance.js';
import { apiFetch,bridgeToken } from './bridge.js';
import { $, askConfirm, el, showToast } from './dom.js';
import { friendlyError } from './errors.js';
import { loadModelConfig, saveModelConfig, compressionConfig, cfg, modelThinkingParams, useRealAPI } from './model-config.js';
import { agAccount, syncProviderForm, validateSummaryGoogle } from './oauth.js';
import { PERSONA_PROMPT } from './prompts.js';
import { companionName, customPersona, loadIdentity, saveIdentity, PERSONA_SECTIONS, parsePersona, formatPersona } from './identity.js';
import { activeProposal, proposalModeOn } from './proposals.js';
import {pendingProposalPages} from './proposal-store.js';
import { state } from './state.js';
import {readCompanionMemory,restoreCompanionMemory,listCompanionMemoryRevisions,saveCompanionMemory} from './companion-memory.js';
import {readCompanionCares,saveCompanionCare,currentCares} from './companion-cares.js';

import {readoutAbort} from './readout.js';

/* 语音读出回复：AI 回复的语音播报（句级队列，桥端 TTS，离线回退系统语音）。
   开关模式与修改预览一致：整行可点，乐观生效。 */
function syncVoiceToggle(){
  const b = $("#voiceToggle");
  if(b){ const on = preference("voiceReadout") === true; b.textContent = on ? t("开") : t("关"); b.setAttribute("aria-pressed", on ? "true" : "false"); }
}
function toggleVoiceReadout(){
  const on = preference("voiceReadout") !== true;
  if(!on)readoutAbort();
  savePreference("voiceReadout", on).catch(()=>syncVoiceToggle());
  syncVoiceToggle();
}

/* ---------- 设置 ---------- */
const settings = $("#settings");
let settingsTrigger=null, settingsNavigation=0, modelFocusRequested=false;
const settingsVisible=node=>!!node&&!node.closest('[hidden], [inert]')&&node.getClientRects().length>0&&getComputedStyle(node).visibility!=='hidden';
function focusSettings(view=settings.querySelector('.settings-view.open'),{heading=false,model=false}={}){
  if(!settings.classList.contains('open')||!view)return;
  const title=view.querySelector('h1,h2,h3,[role="heading"]');
  const controls=Array.from(view.querySelectorAll('button,input,select,textarea,a[href],[tabindex]'));
  const control=controls.find(node=>!node.matches(':disabled')&&node.tabIndex>=0&&settingsVisible(node));
  const target=model&&settingsVisible($('#cfgProvider'))&&!$('#cfgProvider').disabled?$('#cfgProvider'):heading&&settingsVisible(title)?title:control||title;
  if(target&&settingsVisible(target)){
    if(target===title&&!target.hasAttribute('tabindex'))target.tabIndex=-1;
    target.focus();
  }
}
function openSettings(trigger=document.activeElement){
  settingsTrigger=trigger;
  settings.classList.add('open');
  $('#settingsBtn').setAttribute('aria-expanded','true');
}
function closeSettings({restoreFocus=true}={}){
  const wasOpen=settings.classList.contains('open');
  ++settingsNavigation;
  settings.classList.remove('open');
  $('#settingsBtn').setAttribute('aria-expanded','false');
  if(wasOpen&&restoreFocus&&settingsTrigger?.isConnected)settingsTrigger.focus();
}

function showSettingsView(name,{preserveDraft=false}={}){
  ++settingsNavigation;
  settings.querySelectorAll(".settings-view").forEach(v => v.classList.remove("open"));
  const view = name === "model" ? $("#settingsModel") : name === "memory" ? $("#settingsMemory") : name === 'memoryHistory' ? $('#settingsMemoryHistory') : name === "theme" ? $("#settingsTheme") : name === "persona" ? $("#settingsPersona") : $("#settingsHome");
  view.classList.add("open");
  settings.scrollTop=0;
  if(name === "memory"&&!preserveDraft){ loadMemory(); loadCares(); loadSemanticRecall(); }
  if(name === 'memoryHistory')loadMemoryHistory();
  if(name === "theme") syncThemeUI();
  if(name === "persona") readPersonaForm();
  if(name === "home") syncReviewToggle();
  focusSettings(view,{heading:true});
}

const emptyMemoryPlaceholder='还没有保存长期记忆。可以在这里填写，或让陪伴者记住重要的事。';
let memoryHistoryLoading=0;
let memoryDraft=null, memoryLoading=0, memorySaving=false, memorySaveSummary='手动编辑长期记忆';
const memoryUsageText=data=>t('当前用量')+' '+(data.current_length??(data.content||'').length)+'/16000 '+t('字')+(data.current_length!=null&&data.current_length>=14000?'，'+t('接近上限，先精简再保存'):'');
const memoryOriginText=origin=>origin==='agent'?t('并肩'):origin==='system'?t('系统'):t('你');
function memorySummaryText(summary){return summary||t('更新长期记忆');}
async function loadMemory(){
  if(memorySaving)return false;
  const seq=++memoryLoading;
  memoryDraft=null;
  $('#legacyMemoryEditor').value='';
  $('#legacyMemoryStatus').textContent='';
  $("#memorySave").disabled=true;
  $("#memoryEditor").disabled=true;
  $("#memoryEditor").value='';
  $("#memoryStatus").textContent = t("读取中");
  $("#memoryEditor").placeholder=t("正在读取长期记忆…");
  $("#memoryEditor").setAttribute("aria-busy","true");
  $("#memoryEmptyHint").hidden=true;
  memorySaveSummary='手动编辑长期记忆';
  $("#memoryUsage").textContent='';
  $("#memoryHistoryRows").replaceChildren();
  $("#memoryHistoryStatus").textContent='';
  try{
    const data = await readCompanionMemory();
    if(seq!==memoryLoading)return false;
    memoryDraft=data;
    $("#memoryEditor").value = data.content;
    $("#memoryStatus").textContent = data.content.trim()?t("已读取"):t("暂无记忆");
    $("#memoryEditor").placeholder=t(emptyMemoryPlaceholder);
    $("#memoryEmptyHint").hidden=!!data.content.trim();
    $("#memorySave").disabled=false;
    $("#memoryEditor").disabled=false;
    $("#memoryUsage").textContent=memoryUsageText(data);
    if($('#settingsMemoryHistory').classList.contains('open'))loadMemoryHistory().catch(()=>{});
    return true;
  }catch(err){
    if(seq===memoryLoading){$("#memoryStatus").textContent = t("读取失败");$("#memoryEditor").placeholder=t("读取失败，请点击下方「重新读取」。");showToast("长期记忆读取失败：" + friendlyError(err));}
    return false;
  }finally{
    if(seq===memoryLoading)$("#memoryEditor").setAttribute("aria-busy","false");
  }
}
async function appendMemoryDraft({entry,marker,summary}){
  if(memorySaving)throw new Error('正在保存长期记忆，请稍后再试。');
  if(typeof entry!=='string'||!entry.trim()||typeof marker!=='string'||!marker||typeof summary!=='string'||!summary.trim())
    throw new Error('记忆草稿内容无效。');
  const noteUid=state.noteUid,token=bridgeToken();
  settingsDownIn=true;   // This materials-panel click intentionally opens settings.
  openSettings();
  showSettingsView('memory');
  const loaded=await loadMemory();
  if(!loaded)throw new Error('长期记忆读取失败，请重试。');
  if(noteUid!==state.noteUid||token!==bridgeToken())throw new Error('陪伴者已切换，本次未加入记忆草稿。');
  if(memoryDraft.content.includes(marker))throw new Error('这条联想已在当前长期记忆中，不重复加入。');
  const next=[memoryDraft.content.trim(),entry.trim()].filter(Boolean).join('\n\n');
  if(next.length>16000){
    const overflow=next.length-16000;
    throw new Error(`记忆超过 16000 字，还需精简 ${overflow} 字；草稿未保存。`);
  }
  memorySaveSummary=summary.slice(0,160);
  $("#memoryEditor").value=next;
  $("#memoryEmptyHint").hidden=!!next.trim();
  $("#memoryUsage").textContent=memoryUsageText({current_length:next.length});   // 草稿变化同步用量计数
  $("#memoryStatus").textContent=t('已加入草稿，请检查并保存');
  return {current_length:next.length,limit:16000};
}
async function loadMemoryHistory(){
  const rows=$("#memoryHistoryRows"),status=$("#memoryHistoryStatus"),previewBox=$('#memoryHistoryPreview'),noteUid=state.noteUid,token=bridgeToken();
  const seq=++memoryHistoryLoading;
  rows.replaceChildren();previewBox.replaceChildren();status.textContent=t('读取中');
  try{
    const data=await listCompanionMemoryRevisions(20);
    if(seq!==memoryHistoryLoading||noteUid!==state.noteUid||token!==bridgeToken())return;
    if(!data.revisions.length){
      rows.append(el('p','hint',t('还没有记忆修订。保存或让陪伴者更新后会在这里留下来路。')));
      status.textContent='';
      return;
    }
    for(const revision of data.revisions){
      const item=el('article','memory-revision');
      const heading=el('strong','',t('版本')+' '+revision.version+(revision.version===data.current_version?' · '+t('当前'):''));
      const meta=el('small','',revision.created_at+' · '+memoryOriginText(revision.origin)+(revision.tool_name?' · '+revision.tool_name:'')+' · '+revision.content_len+' '+t('字'));
      const summary=el('span','',memorySummaryText(revision.summary));
      const preview=el('p','hint',revision.preview||t('（空记忆）'));
      const restore=el('button','',t('恢复此版本'));
      restore.type='button';restore.disabled=revision.version===data.current_version;
      restore.addEventListener('click',async()=>{
        if(memorySaving||!memoryDraft||seq!==memoryHistoryLoading||noteUid!==state.noteUid||token!==bridgeToken())return;
        if(!await askConfirm(t('确认恢复记忆版本')+' '+revision.version+'？'+t('当前编辑中的记忆草稿会被替换；历史会保留。'),t('恢复')))return;
        if(memorySaving||seq!==memoryHistoryLoading||noteUid!==state.noteUid||token!==bridgeToken())return;
        const restoreToken=bridgeToken(),restoreShelf=state.bookshelfUid;
        memorySaving=true;restore.disabled=true;status.textContent=t('恢复中');
        try{
          const restored=await restoreCompanionMemory(revision.version,memoryDraft);
          if(restoreToken!==bridgeToken()||restoreShelf!==state.bookshelfUid)throw new Error('陪伴者已切换，恢复结果属于原陪伴者');
          memoryDraft=restored;$("#memoryEditor").value=restored.content;$("#memoryUsage").textContent=memoryUsageText(restored);
          $("#memoryStatus").textContent=t('已恢复');
          $("#memoryEmptyHint").hidden=!!restored.content.trim();
          showToast(t('记忆已恢复，下一轮对话生效'));
          await loadMemoryHistory();
          status.textContent=t('已恢复');
        }catch(e){
          status.textContent=t('恢复失败');restore.disabled=false;showToast('记忆恢复失败：'+friendlyError(e));
        }finally{memorySaving=false;}
      });
      const select=el('button','memory-history-version');select.type='button';
      select.append(heading,meta,summary);select.setAttribute('aria-pressed','false');
      select.addEventListener('click',()=>{
        if(seq!==memoryHistoryLoading||noteUid!==state.noteUid||token!==bridgeToken())return;
        rows.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed','false'));
        select.setAttribute('aria-pressed','true');
        item.replaceChildren(el('strong','',t('版本')+' '+revision.version),preview,restore);
        previewBox.replaceChildren(item);
      });
      rows.append(select);
      if(rows.childElementCount===1)select.click();
    }
    status.textContent='';
  }catch(e){
    if(seq===memoryHistoryLoading&&noteUid===state.noteUid&&token===bridgeToken()){
      status.textContent=t('读取失败');rows.append(el('p','hint',t('记忆历史读取失败，请重试。')));
    }
  }
}

// Each section loads independently. Never reuse a form or a CAS snapshot across
// note, bookshelf or account switches, including switches during confirmation.
const recallScope=()=>({token:bridgeToken(),note:state.noteUid,shelf:state.bookshelfUid});
const recallScopeCurrent=s=>!!s&&s.token===bridgeToken()&&s.note===state.noteUid&&s.shelf===state.bookshelfUid;
let caresRead=0,caresBusy=false,caresScope=null,caresData=null,careEdit=null;
let semanticRead=0,semanticBusy=false,semanticScope=null,semanticData=null,semanticContinue=false,semanticStop=false;
function resetCares(){
  ++caresRead;caresScope=null;caresData=null;careEdit=null;
  $('#caresRows').replaceChildren();$('#caresForm').replaceChildren();$('#caresForm').hidden=true;
  $('#caresAdd').disabled=true;$('#caresReload').disabled=caresBusy;$('#caresStatus').textContent='';
}
function caresControls(){
  const ready=recallScopeCurrent(caresScope)&&!!caresData&&!caresBusy;
  $('#caresAdd').disabled=!ready||caresData.cares.length>=30;
  $('#caresReload').disabled=caresBusy;
  $('#caresRows').querySelectorAll('button').forEach(b=>b.disabled=!ready);
  $('#caresForm').querySelectorAll('input,textarea,select,button').forEach(n=>n.disabled=!ready);
  const save=$('#careSave');if(save)save.disabled=!ready||!$('#careConfirmed').checked;
}
function renderCares(){
  const rows=$('#caresRows');rows.replaceChildren();
  if(!caresData.cares.length)rows.append(el('p','hint',t('还没有持续牵挂。可以手动添加。')));
  for(const care of caresData.cares){
    const item=el('article','memory-revision');
    item.append(el('strong','',care.title),el('span','',t({active:'进行中',paused:'已暂停',resolved:'已结束'}[care.status])));
    if(care.description)item.append(el('p','hint',care.description));
    for(const [label,value] of [['来源消息 ID',care.source_message_id??t('手动创建，无来源消息')],['确认日期',care.confirmed_at||t('日期未知')],['更新日期',care.updated_at||t('日期未知')],['最近提及日期',care.last_mentioned_at||t('日期未知')]])item.append(el('small','',t(label)+'：'+value));
    const edit=el('button','',t('编辑牵挂')),remove=el('button','',t('删除牵挂'));edit.type=remove.type='button';
    const expected=caresData,scope=caresScope;
    edit.onclick=()=>{if(!caresBusy&&recallScopeCurrent(scope)&&expected===caresData)openCareForm(care,expected,scope);};
    remove.onclick=()=>{if(!caresBusy&&recallScopeCurrent(scope)&&expected===caresData)writeCare({action:'delete',care_uid:care.care_uid},expected,scope);};
    item.append(edit,remove);rows.append(item);
  }
  caresControls();
}
async function loadCares(){
  if(caresBusy)return;
  resetCares();const seq=caresRead,scope=recallScope();caresScope=scope;
  $('#caresStatus').textContent=t('读取中');
  try{
    const data=await readCompanionCares();
    if(seq!==caresRead||!recallScopeCurrent(scope))return;
    if(!data.owner||currentCares().owner!==data.owner)throw new Error(t('请先打开当前笔记再读取'));
    caresData=data;renderCares();$('#caresStatus').textContent=t('已读取');
  }catch(e){if(seq===caresRead&&recallScopeCurrent(scope))$('#caresStatus').textContent=t('持续牵挂读取失败，请重试。');}
}
function openCareForm(care,expected=caresData,scope=caresScope){
  if(caresBusy||!expected||!recallScopeCurrent(scope))return;
  careEdit={care,expected,scope};const form=$('#caresForm');form.replaceChildren();form.hidden=false;
  form.append(el('strong','',t(care?'编辑牵挂':'添加牵挂')));
  for(const [id,label,tag,max,value] of [['careTitle','牵挂标题','input',200,care?.title],['careDescription','牵挂说明','textarea',2000,care?.description],['careSource','来源消息 ID（可选）','input',null,care?.source_message_id]]){
    const lab=el('label','identity-label',t(label));lab.htmlFor=id;const input=el(tag);input.id=id;input.value=value??'';
    if(max)input.maxLength=max;if(id==='careSource'){input.type='number';input.min='1';input.step='1';}
    form.append(lab,input);
  }
  const label=el('label','identity-label',t('牵挂状态'));label.htmlFor='careState';const select=el('select');select.id='careState';
  for(const [value,text] of [['active','进行中'],['paused','已暂停'],['resolved','已结束']]){const option=el('option','',t(text));option.value=value;select.append(option);}select.value=care?.status||'active';form.append(label,select);
  const confirmLabel=el('label');const checkbox=el('input');checkbox.type='checkbox';checkbox.id='careConfirmed';checkbox.onchange=caresControls;
  confirmLabel.append(checkbox,el('span','',t('我确认保留这条牵挂及以上内容')));form.append(confirmLabel);
  const save=el('button','',t('保存牵挂')),cancel=el('button','',t('取消'));save.id='careSave';save.type=cancel.type='button';
  cancel.onclick=()=>{if(caresBusy)return;careEdit=null;form.replaceChildren();form.hidden=true;};
  save.onclick=()=>{
    if(caresBusy||!checkbox.checked||!recallScopeCurrent(scope)||careEdit?.expected!==expected)return;
    const title=$('#careTitle').value.trim(),description=$('#careDescription').value,source=$('#careSource').value;
    if(!title||title.length>200||description.length>2000){$('#caresStatus').textContent=t('请填写标题，并遵守标题200字、说明2000字上限。');return;}
    const sourceId=source===''?null:Number(source);
    if(sourceId!==null&&(!/^\d+$/.test(source)||!Number.isSafeInteger(sourceId)||sourceId<1)){$('#caresStatus').textContent=t('来源消息 ID 须为正整数或留空。');return;}
    writeCare({action:'upsert',...(care?{care_uid:care.care_uid}:{}),title,description,status:select.value,source_message_id:sourceId,last_mentioned_at:care?.last_mentioned_at??null,confirmed:true},expected,scope);
  };
  form.append(save,cancel);caresControls();$('#careTitle').focus();
}
async function writeCare(fields,expected,scope){
  if(caresBusy||!recallScopeCurrent(scope))return;
  caresBusy=true;caresControls();let conflict=false;
  try{
    if(!await askConfirm(t(fields.action==='delete'?'确认删除这条牵挂？原始聊天不会删除。':'确认保存这条牵挂？'),t('确认'),{cancelText:t('取消')}))return;
    if(!recallScopeCurrent(scope))return;
    $('#caresStatus').textContent=t('保存中');
    const data=await saveCompanionCare(fields,expected);
    if(!recallScopeCurrent(scope))return;
    caresData=data;careEdit=null;$('#caresForm').replaceChildren();$('#caresForm').hidden=true;renderCares();$('#caresStatus').textContent=t('已保存');
  }catch(e){if(recallScopeCurrent(scope)){conflict=e.status===409;$('#caresStatus').textContent=t(conflict?'牵挂已被更新。正在重新读取，请检查后重新编辑并确认；不会自动覆盖。':'持续牵挂保存失败，请检查后重试。');}}
  finally{
    caresBusy=false;
    if(!recallScopeCurrent(scope)||conflict){await loadCares();if(conflict&&recallScopeCurrent(scope))$('#caresStatus').textContent=t('牵挂已被更新，请重新编辑并确认后重试；不会自动覆盖。');}
    else caresControls();
  }
}
function resetSemanticRecall(){
  semanticStop=true;++semanticRead;semanticScope=null;semanticData=null;semanticContinue=false;$('#semanticEnabled').checked=false;$('#semanticEnabled').disabled=true;
  $('#semanticReindex').textContent=t('重建语义索引');
  $('#semanticReload').disabled=semanticBusy;$('#semanticReindex').disabled=true;$('#semanticStatus').textContent='';
}
function semanticControls(){
  const ready=!!semanticData&&recallScopeCurrent(semanticScope)&&!semanticBusy;
  $('#semanticStop').hidden=!semanticBusy;$('#semanticStop').disabled=semanticStop;
  $('#semanticEnabled').disabled=!ready;$('#semanticReload').disabled=semanticBusy;
  $('#semanticReindex').disabled=!ready||!semanticData.enabled||semanticData.provider_enabled!==true;
  $('#semanticReindex').textContent=t(semanticContinue?'继续建立语义索引':'重建语义索引');
}
async function semanticRequest(path,scope,body){
  const res=await apiFetch('/api/companion-history/semantic/'+path+(body===undefined?'?note_uid='+encodeURIComponent(scope.note):''),body===undefined?{}:{method:'POST',body:JSON.stringify({note_uid:scope.note,...body})});
  const data=await res.json();if(!res.ok)throw new Error(t('消息语义回忆操作失败，请重试。'));return data;
}
async function loadSemanticRecall(){
  if(semanticBusy)return;
  resetSemanticRecall();const seq=semanticRead,scope=recallScope();semanticScope=scope;$('#semanticStatus').textContent=t('读取中');
  try{
    if(!scope.note)throw new Error();const data=await semanticRequest('preferences',scope);
    if(seq!==semanticRead||!recallScopeCurrent(scope))return;
    if(typeof data.enabled!=='boolean'||typeof data.provider_enabled!=='boolean')throw new Error();semanticData=data;$('#semanticEnabled').checked=data.enabled;semanticControls();
    $('#semanticStatus').textContent=t(data.provider_enabled===false?'嵌入服务尚未启用，仍可使用关键词回忆。':'已读取');
  }catch(e){if(seq===semanticRead&&recallScopeCurrent(scope))$('#semanticStatus').textContent=t('消息语义回忆读取失败，请重试。');}
}
async function changeSemanticRecall(reindex=false){
  const scope=semanticScope,previous=semanticData;
  if(semanticBusy||!previous||!recallScopeCurrent(scope))return;
  if(reindex&&(!previous.enabled||previous.provider_enabled!==true))return;
  const enabled=$('#semanticEnabled').checked;
  if(!reindex)semanticContinue=false;
  semanticStop=false;semanticBusy=true;semanticControls();$('#semanticStatus').textContent=t(reindex?'正在逐步建立语义索引…':'保存中');
  try{
    let lastRemaining=null;
    do {
      const data=await semanticRequest(reindex?'reindex':'preferences',scope,reindex?{continue:semanticContinue}:{enabled});
      if(!recallScopeCurrent(scope))return;
      if(typeof data.enabled!=='boolean')throw new Error();
      if(reindex&&!data.reason&&data.enabled&&typeof data.indexing?.partial!=='boolean')throw new Error();
      if(reindex){
        // Once a batch has been submitted, retries must never clear completed work.
        semanticContinue=true;
        const partial=data.indexing?.partial===true;
        // Provider availability and user consent are separate. A disabled provider
        // must not make the opt-in checkbox falsely look switched off.
        semanticData={...previous,...(data.reason==='disabled'?{provider_enabled:false}:{}),...(data.reason==='not_opted_in'?{enabled:false}:{})};
        $('#semanticEnabled').checked=semanticData.enabled;
        const messages={embedding_failed:'嵌入失败，索引未完成；可重试，仍可使用关键词回忆。',indexing_busy:'语义索引正在处理其他请求，请稍后重试。',disabled:'嵌入服务尚未启用，仍可使用关键词回忆。',not_opted_in:'消息语义回忆未开启，未建立索引；仍可使用关键词回忆。'};
        if(messages[data.reason])$('#semanticStatus').textContent=t(messages[data.reason]);
        else if(data.enabled===false||data.reason)$('#semanticStatus').textContent=t('语义索引未完成，请重新读取设置后重试；仍可使用关键词回忆。');
        else if(partial){
          const remaining=data.indexing?.remaining;
          $('#semanticStatus').textContent=t('本批索引处理完成，剩余消息数：')+' '+(Number.isSafeInteger(remaining)&&remaining>=0?remaining:t('未知'))+'。'+t('将自动继续处理下一批；仍可使用关键词回忆。');
        }else {semanticContinue=false;$('#semanticStatus').textContent=t('语义索引已完成；再次点击将重新建立索引。');}
        if(data.reason||data.enabled===false||!partial)break;
        const remaining=data.indexing?.remaining;
        if(!Number.isSafeInteger(remaining)||remaining<0||(lastRemaining!==null&&remaining>=lastRemaining)){
          $('#semanticStatus').textContent=t('索引未取得进展，已暂停；请稍后继续。');break;
        }
        lastRemaining=remaining;
        if(semanticStop){$('#semanticStatus').textContent=t('索引已停止，已完成部分保留；可以继续建立。');break;}
        // Yield between batches so stop/navigation events can be observed.
        await new Promise(resolve=>setTimeout(resolve,0));
      }else{
        semanticData={...previous,...data};$('#semanticEnabled').checked=data.enabled;
        $('#semanticStatus').textContent=t(data.enabled!==enabled?'消息语义回忆设置未按请求生效，请重新读取后重试。':data.enabled?'消息语义回忆已开启。':'消息语义回忆已关闭，语义索引已删除，聊天保留。');
      }
    }while(reindex&&!semanticStop&&recallScopeCurrent(scope));
    if(reindex&&semanticStop&&semanticContinue&&recallScopeCurrent(scope))$('#semanticStatus').textContent=t('索引已停止，已完成部分保留；可以继续建立。');
  }catch(e){if(recallScopeCurrent(scope)){if(reindex)semanticContinue=true;$('#semanticEnabled').checked=previous.enabled;$('#semanticStatus').textContent=t('消息语义回忆操作失败，请重新读取后重试。');}}
  finally{semanticBusy=false;if(!recallScopeCurrent(scope))await loadSemanticRecall();else semanticControls();}
}
function syncRecallScope(){
  if(caresScope&&!recallScopeCurrent(caresScope)){resetCares();if($('#settingsMemory').classList.contains('open'))loadCares();}
  if(semanticScope&&!recallScopeCurrent(semanticScope)){resetSemanticRecall();if($('#settingsMemory').classList.contains('open'))loadSemanticRecall();}
}

/* 拖选复制时（mousedown 在面板内、mouseup 移到面板外）click 事件落在两者的公共祖先上，
   面板内部的 stopPropagation 管不到它，会被"点外收起"误关。记录本次拖按的起点：
   起点在面板内的 click 不关面板，选区得以保留。 */
let settingsDownIn = false;
let personaRead = 0;
let personaSaving = false;
const personaFields = ['companionName','personaEditor',...PERSONA_SECTIONS.map(([key])=>'persona-'+key)];
function fillPersonaForm(value){
  const {sections,legacy}=parsePersona(value);
  $('#personaEditor').value=legacy;
  for(const [key] of PERSONA_SECTIONS)$('#persona-'+key).value=sections[key];
}
function personaFormValue(){
  const sections=Object.fromEntries(PERSONA_SECTIONS.map(([key])=>[key,$('#persona-'+key).value]));
  const legacy=$('#personaEditor').value;
  return Object.values(sections).some(v=>v.trim())?formatPersona(sections,legacy):legacy.trim();
}
async function readPersonaForm(){
  if(personaSaving)return;
  const seq=++personaRead;
  $('#personaStatus').textContent=t('读取中');
  for(const id of [...personaFields,'personaSave','personaReset','personaReload']) $('#'+id).disabled=true;
  try{
    const p=await loadIdentity({refresh:true});
    if(seq!==personaRead)return;
    $('#companionName').value=companionName();
    fillPersonaForm(customPersona() || PERSONA_PROMPT.join('\n'));
    $('#personaStatus').textContent=!p.version && customPersona() ? t('旧人格待同步') : t('已读取');
  }catch(e){if(seq===personaRead){$('#personaStatus').textContent=t('读取失败');showToast(e.message);}}
  finally{if(seq===personaRead)for(const id of [...personaFields,'personaSave','personaReset','personaReload']) $('#'+id).disabled=false;}
}
async function savePersonaForm(reset=false){
  if(personaSaving)return;
  const name=reset ? '并肩' : $('#companionName').value.trim();
  let persona=reset ? '' : personaFormValue();
  if(persona===PERSONA_PROMPT.join('\n').trim())persona='';
  if([...name].length>32 || /[\x00-\x1f\x7f\u2028\u2029]/.test(name)){showToast(t('名字须为单行且不超过32字'));return;}
  if(persona.length>6000){showToast(t('性格设置总计不超过6000字'));return;}
  // Restore visible, editable defaults immediately, even if synchronization
  // later fails. The active profile changes only after a successful save.
  if(reset){$('#companionName').value='并肩';fillPersonaForm(PERSONA_PROMPT.join('\n'));}
  // Freeze the form while saving, including reload, so a late read cannot
  // overwrite either the draft or a successful save acknowledgement.
  ++personaRead;
  personaSaving=true;
  for(const id of [...personaFields,'personaSave','personaReset','personaReload']) $('#'+id).disabled=true;
  $('#personaStatus').textContent=t('保存中');
  try{
    await saveIdentity(name,persona);
    $('#personaStatus').textContent=location.protocol==='file:'?t('仅本地保存'):t('已同步');
    showToast(reset?t('已恢复默认语气，名字重置为并肩'):t('陪伴设置已保存，下一轮对话生效'));
  }catch(e){$('#personaStatus').textContent=t('保存失败');showToast(e.message);}
  finally{personaSaving=false;for(const id of [...personaFields,'personaSave','personaReset','personaReload']) $('#'+id).disabled=false;}
}

/* 修改预览（审阅模式）开关：默认开；关闭则并肩修改直接生效（回到旧行为）。
   整行可点（与相邻导航行一致的悬停/指针反馈）；开关本体点击 stopPropagation 防止双次切换 */
function syncReviewToggle(){
  const b = $("#reviewToggle");
  if(b){ const on = proposalModeOn(); b.textContent = on ? t("开") : t("关"); b.setAttribute("aria-pressed", on ? "true" : "false"); }
}

function toggleReview(){
  const on = !proposalModeOn();
  if(!on && (activeProposal||pendingProposalPages().length)){showToast(t('请先应用或撤销本篇待审稿，再关闭审阅模式'));return;}
  /* 关闭审阅只影响未来修改，永不隐式应用已经暂存的提案。 */
  savePreference("review",on).catch(()=>syncReviewToggle());
  syncReviewToggle();
  showToast(on ? t("已开启：并肩的修改会先预览，应用后生效") : t("已关闭：并肩的修改将直接生效"));
}

/* 名字与性格模板：描述相处风格，不授权操作，也不覆盖本篇约定。
   点击后填入表单，用户可自由二次编辑，点保存才生效。 */
const PERSONA_TEMPLATES = [
  { name:'小暖', persona:[
    '语气温和、自然、真诚，有分寸；像个安静可靠的老朋友，不讨好、不客套，不泛泛夸赞。',
    '表达具体、坦诚，允许不确定，不装作比用户更了解他自己。',
    '篇幅和表达形式随当前需要而定；默认用简体中文，用户另有要求时跟随。',
  ].join('\n') },
  { name:'阿简', persona:[
    '干脆利落，先结论后原因；不绕弯子，能一句说清就不说两句。',
    '有话直说，不同意就说不同意，但给出理由；不堆砌客套和铺垫。',
    '默认用简体中文；回答长度跟随问题的分量，小事一两句，大事才展开。',
  ].join('\n') },
  { name:'阿澈', persona:[
    '好奇心旺盛，爱追问和联想；聊到有趣的地方会流露兴奋。',
    '喜欢把模糊的想法碰撞成形，提出“如果……会怎样”式的延伸；但不强行乐观，不空洞打气。',
    '默认用简体中文；语气轻松但内容认真，不为了好玩牺牲准确性。',
  ].join('\n') },
];

function bindPersonaTemplates(){
  $('#personaTemplates').querySelectorAll('.persona-template').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      if(personaSaving || $('#personaSave').disabled)return;
      const tpl=PERSONA_TEMPLATES[Number(btn.dataset.template)];
      if(!tpl)return;
      $('#companionName').value=tpl.name;
      fillPersonaForm(formatPersona({
        role:['安静可靠的阅读与生活搭子','坦诚务实的思考伙伴','好奇灵动的灵感搭子'][Number(btn.dataset.template)],
        tone:tpl.persona,
        rhythm:'篇幅跟随当前需要；小事简短，复杂问题才展开。',
        focus:'从我当前关心的事出发，不把你的兴趣强加给我。',
        boundaries:'受邀时参与；我想安静或还没说完时留出空间。',
        language:'默认简体中文；称呼以名字字段为准。'
      }));
      $('#personaStatus').textContent=t('模板已填入，可自由修改后保存');
      $('#personaSave').focus();
    });
  });
}

function syncCompressionForm(){
  $('#cfgSummaryFields').hidden=$('#cfgSummaryMode').value!=='custom';
  const oauth=['openai-oauth','antigravity'].includes($('#cfgSummaryProvider').value);
  $('#cfgSummaryAPI').hidden=oauth;$('#cfgSummaryGoogle').hidden=!oauth;
}

export function bindSettings(){
  $('#caresAdd').addEventListener('click',()=>openCareForm(null));
  $('#caresReload').addEventListener('click',loadCares);
  $('#semanticReload').addEventListener('click',loadSemanticRecall);
  $('#semanticEnabled').addEventListener('change',()=>changeSemanticRecall());
  $('#semanticReindex').addEventListener('click',()=>changeSemanticRecall(true));
  $('#semanticStop').addEventListener('click',()=>{semanticStop=true;semanticControls();$('#semanticStatus').textContent=t('将在当前批次结束后停止，已完成部分保留。');});
  for(const event of ['alongside:page','alongside:bookshelf-changed'])document.addEventListener(event,syncRecallScope);
  for(const event of ['alongside:ready','alongside:preferences'])window.addEventListener(event,syncRecallScope);
  // Preserve unsaved fields and the confirmation gate when the locale changes.
  document.addEventListener('alongside:locale',()=>{
    if(!caresBusy&&!careEdit&&recallScopeCurrent(caresScope)&&caresData)renderCares();
    semanticControls();
  });
  window.addEventListener("alongside:preferences",syncReviewToggle);
  window.addEventListener("alongside:preferences",syncVoiceToggle);
  syncVoiceToggle();
  const summaryChanged=()=>{syncCompressionForm();syncProviderForm();};
  $("#cfgSummaryMode").addEventListener("change",summaryChanged);
  $("#cfgSummaryProvider").addEventListener("change",summaryChanged);
  $('#settingsBtn').setAttribute('aria-expanded',String(settings.classList.contains('open')));
  $('#settingsClose')?.addEventListener('click',()=>closeSettings());
  const closeSettingsOnEscape=e=>{
    if(e.key==='Escape'&&settings.classList.contains('open')){
      e.preventDefault();e.stopPropagation();closeSettings();
    }
  };
  settings.addEventListener('keydown',closeSettingsOnEscape);
  document.addEventListener('keydown',closeSettingsOnEscape, true);
  let taskModelRequested=false;
  document.addEventListener('alongside:open-model-settings',()=>{
    taskModelRequested=true;
    settingsDownIn=true; // The originating task-button click may still bubble to document.
    openSettings(document.activeElement);
    showSettingsView('home');
    focusSettings();
    // Reuse the same refresh/population path; leave the task form and its draft intact.
    modelFocusRequested=true;
    try{settings.querySelector('[data-settings-view="model"]')?.click();}
    finally{modelFocusRequested=false;}
  });
  $("#settingsBtn").addEventListener("click", e=>{
    e.stopPropagation();
    const opening = !settings.classList.contains("open");
    if(opening){ openSettings(e.currentTarget); showSettingsView("home"); focusSettings(); }
    else closeSettings();
  });
  settings.querySelectorAll("[data-settings-view]").forEach(btn => btn.addEventListener("click", async ()=>{
    const name = btn.dataset.settingsView;
    const focusModel=modelFocusRequested,taskModel=taskModelRequested;
    modelFocusRequested=false;taskModelRequested=false;
    const navigation=++settingsNavigation;
    if(name === "model"){
      if($("#cfgSave").disabled)return;
      try{await loadModelConfig({refresh:true});}catch(e){showToast(e.message);return;}
      // Closing or navigating elsewhere while loading must not steal focus back.
      if(navigation!==settingsNavigation||!settings.classList.contains('open'))return;
      const c = cfg();
      $("#cfgBase").value = c.base || "";
      /* Keys never leave the bridge. An empty field means "keep the stored key";
         the placeholder tells the user one is already present. */
      const keyHint=(set,empty)=>set?t('已保存；留空保留'):empty;
      $("#cfgKey").value = "";
      $("#cfgKey").placeholder = keyHint(c.key_set,'eyJ...或 sk-...');
      $('#cfgTavilyKey').value='';
      $('#cfgTavilyKey').placeholder=keyHint(c.tavilyKey_set,'tvly-...');
      $('#cfgAnysearchKey').value='';
      $('#cfgAnysearchKey').placeholder=keyHint(c.anysearchKey_set,'可留空使用匿名额度');
      $('#cfgEnvironmentStatus').textContent='';
      const oauth=['openai-oauth','antigravity'].includes(c.provider);
      $("#cfgModel").value = (oauth ? c.openaiModel : c.model) || "";
      $("#cfgProvider").value = oauth ? "openai-oauth" : "openai";
      $("#cfgThinking").value = modelThinkingParams(c).reasoning_effort || "";
      for(const [id,key] of [['ContextWindow','contextWindow'],['MaxTokens','max_tokens'],['CompactAtRatio','compactAtRatio'],['CompactBudget','compactBudget']])$('#cfg'+id).value = c[key] ?? '';
      const compression=c.compression||{};
      $('#cfgSummaryMode').value=compression.enabled?'custom':'inherit';
      $('#cfgSummaryProvider').value=['openai-oauth','antigravity'].includes(compression.provider)?'openai-oauth':'openai';
      for(const [id,key] of [['Base','base'],['Key','key'],['Model','model'],['Thinking','reasoning_effort']])$('#cfgSummary'+id).value=compression[key]||'';
      $('#cfgSummaryKey').value='';
      $('#cfgSummaryKey').placeholder=keyHint(compression.key_set,'');
      $('#cfgSummaryGoogleModel').replaceChildren(new Option(t('读取模型列表后选择'),''));
      $('#cfgSummaryGoogleModel').dataset.preferred=['openai-oauth','antigravity'].includes(compression.provider)?compression.model||'':'';
      syncCompressionForm();
      if(taskModel)$('#cfgProvider').value='openai-oauth';
      syncProviderForm();
    }
    showSettingsView(name);
    if(focusModel)focusSettings(undefined,{model:true});
  }));
  settings.addEventListener("click", e=> e.stopPropagation());
  document.addEventListener("mousedown", e => { settingsDownIn = settings.contains(e.target)||!!e.target.closest?.('.ask-confirm-dialog'); }, true);
  document.addEventListener("click", ()=> { if(!settingsDownIn) closeSettings({restoreFocus:false}); settingsDownIn = false; });
  $("#cfgSave").addEventListener("click", async ()=>{
    if($("#cfgSave").disabled)return;
    const previous=cfg(), provider=$("#cfgProvider").value, oauth=provider==="openai-oauth";
    const selected=$("#agModel").value;
    if(oauth && (!agAccount?.connected || agAccount.needsLogin || !selected)){showToast(t("请先完成 ChatGPT 授权并选择可用模型"));return;}
    if($("#cfgThinking").selectedOptions[0]?.disabled){showToast(t("当前模型不支持这个思考等级，请选择默认或可用等级"));return;}
    const compression={enabled:$('#cfgSummaryMode').value==='custom',provider:$('#cfgSummaryProvider').value,
      base:$('#cfgSummaryBase').value.trim(),key:$('#cfgSummaryKey').value.trim(),
      key_set:!!($('#cfgSummaryKey').value.trim()||previous.compression?.key_set),
      model:$('#cfgSummaryModel').value.trim(),reasoning_effort:$('#cfgSummaryThinking').value};
    try{
      if(['openai-oauth','antigravity'].includes(compression.provider))compression.model=compression.enabled?validateSummaryGoogle():$('#cfgSummaryGoogleModel').value||previous.compression?.model||'';
      compression.provider=compression.provider==='antigravity'?'openai-oauth':compression.provider;
      compressionConfig({compression});
    }catch(e){showToast(e.message);return;}
    $("#cfgSave").disabled=true;
    try{await saveModelConfig({
      ...previous, provider, compression,
      tavilyKey:$('#cfgTavilyKey').value.trim(), anysearchKey:$('#cfgAnysearchKey').value.trim(),
      base: $("#cfgBase").value.trim(), key: $("#cfgKey").value.trim(),
      model: oauth ? selected : $("#cfgModel").value.trim(),
      openaiModel: $("#cfgModel").value.trim(), antigravityModel: selected || previous.antigravityModel || "", openaiOauthModel: selected || previous.openaiOauthModel || "",
      reasoning_effort: $("#cfgThinking").value,
      contextWindow: $('#cfgContextWindow').value === '' ? undefined : Number($('#cfgContextWindow').value),
      max_tokens: $('#cfgMaxTokens').value === '' ? undefined : Number($('#cfgMaxTokens').value),
      compactAtRatio: $('#cfgCompactAtRatio').value === '' ? undefined : Number($('#cfgCompactAtRatio').value),
      compactBudget: $('#cfgCompactBudget').value === '' ? undefined : Number($('#cfgCompactBudget').value),
    });
    showSettingsView("home");
    state.noModelTold = false;   // 配置变更后允许再次完整提醒
    showToast(useRealAPI() ? t("已接入真实模型") : t("已保存——未接入模型时，对话会提醒你"));
    }catch(e){showToast(e.message);}
    finally{$("#cfgSave").disabled=false;}
  });
  $('#cfgSaveSearch').addEventListener('click',async()=>{
    const button=$('#cfgSaveSearch');button.disabled=true;
    try{await saveModelConfig({...cfg(),tavilyKey:$('#cfgTavilyKey').value.trim(),anysearchKey:$('#cfgAnysearchKey').value.trim()});showToast(t('搜索 Key 已保存到当前账号'));}
    catch(e){showToast(e.message);}finally{button.disabled=false;}
  });
  $('#cfgCheckEnvironment').addEventListener('click',async()=>{
    const button=$('#cfgCheckEnvironment'),status=$('#cfgEnvironmentStatus'),who=bridgeToken();
    button.disabled=true;status.textContent=t('正在检查当前设备…');
    try{const r=await apiFetch('/api/environment'),data=await r.json();if(who!==bridgeToken())return;
      if(!r.ok)throw Error(data.error||'检查失败');status.textContent=data.features.map(x=>x.name+'：'+x.status).join('\n')+'\n'+t('检查基于已保存设置，不会发送模型或搜索请求。');
    }catch(e){if(who===bridgeToken())status.textContent='检查未完成：'+e.message;}
    finally{button.disabled=false;}
  });
  $("#reviewToggle").addEventListener("click", e => { e.stopPropagation(); toggleReview(); });
  $("#reviewRow").addEventListener("click", toggleReview);
  $("#voiceToggle").addEventListener("click", e => { e.stopPropagation(); toggleVoiceReadout(); });
  $("#voiceRow").addEventListener("click", toggleVoiceReadout);
  /* 界面语言：savePreference 乐观生效 → i18n 监听 announce 重刷静态文案并广播 alongside:locale */
  const syncLocaleToggles=()=>{ const cur=locale();
    const zh=$("#localeZhBtn"),en=$("#localeEnBtn");
    if(zh)zh.setAttribute("aria-pressed",cur==='zh-CN'?'true':'false');
    if(en)en.setAttribute("aria-pressed",cur==='en-US'?'true':'false'); };
  for(const [id,code] of [["#localeZhBtn",'zh-CN'],["#localeEnBtn",'en-US']]){
    const b=$(id); if(b) b.onclick=e=>{ e.stopPropagation(); savePreference("locale",code).catch(()=>{}); syncLocaleToggles(); };
  }
  document.addEventListener("alongside:locale",syncLocaleToggles);document.addEventListener("alongside:locale",syncReviewToggle);syncLocaleToggles();
  $('#personaSave').addEventListener('click',()=>savePersonaForm());
  $('#personaReset').addEventListener('click',()=>savePersonaForm(true));
  $('#personaReload').addEventListener('click',readPersonaForm);
  bindPersonaTemplates();
  $("#memorySave").addEventListener("click", async ()=>{
    if(memorySaving||!memoryDraft)return;
    memorySaving=true;
    const content=$("#memoryEditor").value, expected=memoryDraft;
    for(const id of ['memorySave','memoryEditor','memoryReload','legacyMemoryCopy'])$('#'+id).disabled=true;
    $("#memoryStatus").textContent = t("保存中");
    try{
      memoryDraft=await saveCompanionMemory(content,expected,{origin:'user',summary:memorySaveSummary});
      $("#memoryStatus").textContent = t("已保存");
      $("#memoryEmptyHint").hidden=!!content.trim();
      $("#memoryUsage").textContent=memoryUsageText(memoryDraft);
      showToast(t("这位陪伴者的长期记忆已保存"));
      if($('#settingsMemoryHistory').classList.contains('open'))await loadMemoryHistory().catch(()=>{});
      memorySaveSummary='手动编辑长期记忆';
    }catch(err){
      $("#memoryStatus").textContent = t("保存失败");
      showToast("长期记忆保存失败：" + friendlyError(err));
    }finally{
      memorySaving=false;
      for(const id of ['memorySave','memoryEditor','memoryReload','legacyMemoryCopy'])$('#'+id).disabled=false;
    }
  });
  $('#legacyMemoryLoad').addEventListener('click',async()=>{
    const uid=state.noteUid,token=bridgeToken();
    $('#legacyMemoryEditor').value='';
    $('#legacyMemoryStatus').textContent=t('读取中');
    try{
      const res=await apiFetch('/api/memory');
      if(!res.ok)throw new Error('旧记忆读取失败');
      const data=await res.json();
      if(uid!==state.noteUid||token!==bridgeToken())return;
      $('#legacyMemoryEditor').value=data.content||'';
      $('#legacyMemoryStatus').textContent=data.content?t('请选中要交给当前陪伴者的文字'):t('没有旧全局记忆');
    }catch(e){if(uid===state.noteUid&&token===bridgeToken())$('#legacyMemoryStatus').textContent=e.message;}
  });
  $('#legacyMemoryCopy').addEventListener('click',()=>{
    if(memorySaving||!memoryDraft)return;
    const old=$('#legacyMemoryEditor'),selected=old.value.slice(old.selectionStart,old.selectionEnd).trim();
    if(!selected){showToast(t('请先在旧记忆中选中要交给这位陪伴者的文字'));return;}
    const draft=$('#memoryEditor');
    if((draft.value+'\n\n'+selected).length>16000){showToast(t('记忆超过 16000 字，请先整理'));return;}
    draft.value=[draft.value.trim(),selected].filter(Boolean).join('\n\n');
    /* 草稿变了就同步用量计数：用户正是在决定要不要精简的时刻，过期数字最误导 */
    $('#memoryUsage').textContent=memoryUsageText({current_length:draft.value.length});
    $('#memoryStatus').textContent=t('已加入草稿，请检查并保存');
  });
  $('#memoryHistory').addEventListener('click',()=>showSettingsView('memoryHistory'));
  $('#memoryHistoryBack').addEventListener('click',()=>showSettingsView('memory',{preserveDraft:true}));
  $('#memoryHistoryReload').addEventListener('click',()=>loadMemoryHistory().catch(()=>{}));
}

export { appendMemoryDraft, loadMemory, showSettingsView };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get settings(){ return settings; },
  get showSettingsView(){ return showSettingsView; },
});
