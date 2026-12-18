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
  if(name === "memory"&&!preserveDraft) loadMemory();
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
  $("#memorySave").disabled=true;
  $("#memoryEditor").disabled=true;
  $("#memoryEditor").value='';
  $("#memoryStatus").textContent = t("读取中");
  $("#memoryEditor").placeholder=t("正在读取长期记忆…");
  $("#memoryEditor").setAttribute("aria-busy","true");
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
  document.addEventListener("mousedown", e => {
    const inside = settings.contains(e.target) || !!e.target.closest?.('.ask-confirm-dialog');
    settingsDownIn = inside;
    if (!inside && !e.target.closest?.('#settingsBtn') && settings.classList.contains('open')) {
      closeSettings({ restoreFocus: false });
    }
  }, true);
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
      tavilyKey:$('#cfgTavilyKey').value.trim(),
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
    try{await saveModelConfig({...cfg(),tavilyKey:$('#cfgTavilyKey').value.trim()});showToast(t('搜索 Key 已保存到当前账号'));}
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
    for(const id of ['memorySave','memoryEditor','memoryReload'])$('#'+id).disabled=true;
    $("#memoryStatus").textContent = t("保存中");
    try{
      memoryDraft=await saveCompanionMemory(content,expected,{origin:'user',summary:memorySaveSummary});
      $("#memoryStatus").textContent = t("已保存");
      $("#memoryUsage").textContent=memoryUsageText(memoryDraft);
      showToast(t("这位陪伴者的长期记忆已保存"));
      if($('#settingsMemoryHistory').classList.contains('open'))await loadMemoryHistory().catch(()=>{});
      memorySaveSummary='手动编辑长期记忆';
    }catch(err){
      $("#memoryStatus").textContent = t("保存失败");
      showToast("长期记忆保存失败：" + friendlyError(err));
    }finally{
      memorySaving=false;
      for(const id of ['memorySave','memoryEditor','memoryReload'])$('#'+id).disabled=false;
    }
  });
  $('#memoryReload').addEventListener('click',()=>loadMemory());
  $('#memoryHistory').addEventListener('click',()=>showSettingsView('memoryHistory'));
  $('#memoryHistoryBack').addEventListener('click',()=>showSettingsView('memory',{preserveDraft:true}));
  $('#memoryHistoryReload').addEventListener('click',()=>loadMemoryHistory().catch(()=>{}));
}

export { loadMemory, showSettingsView };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get settings(){ return settings; },
  get showSettingsView(){ return showSettingsView; },
});
