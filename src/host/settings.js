// settings: host-page module. See docs/host-modules.md for ownership and startup.
import { syncThemeUI } from './appearance.js';
import { apiFetch } from './bridge.js';
import { resetProactiveContext } from './companion.js';
import { $, showToast } from './dom.js';
import { friendlyError } from './errors.js';
import { cfg, modelThinkingParams, useRealAPI } from './model-config.js';
import { agAccount, syncProviderForm } from './oauth.js';
import { PERSONA_PROMPT } from './prompts.js';
import { companionName, customPersona, loadIdentity, saveIdentity } from './identity.js';
import { activeProposal, confirmProposal, proposalModeOn } from './proposals.js';
import { state } from './state.js';

/* ---------- 设置 ---------- */
const settings = $("#settings");

function showSettingsView(name){
  settings.querySelectorAll(".settings-view").forEach(v => v.classList.remove("open"));
  const view = name === "model" ? $("#settingsModel") : name === "memory" ? $("#settingsMemory") : name === "theme" ? $("#settingsTheme") : name === "persona" ? $("#settingsPersona") : $("#settingsHome");
  view.classList.add("open");
  if(name === "memory") loadMemory();
  if(name === "theme") syncThemeUI();
  if(name === "persona") readPersonaForm();
  if(name === "home") syncReviewToggle();
}

async function loadMemory(){
  $("#memoryStatus").textContent = "读取中";
  try{
    const res = await apiFetch("/api/memory");
    const data = await res.json();
    if(!res.ok) throw new Error(data.error || ("HTTP " + res.status));
    state.memory = data.content || "";
    $("#memoryEditor").value = state.memory;
    $("#memoryStatus").textContent = "已读取";
    return true;
  }catch(err){
    $("#memoryStatus").textContent = "读取失败";
    showToast("长期记忆读取失败：" + friendlyError(err));
    return false;
  }
}

/* 拖选复制时（mousedown 在面板内、mouseup 移到面板外）click 事件落在两者的公共祖先上，
   面板内部的 stopPropagation 管不到它，会被"点外收起"误关。记录本次拖按的起点：
   起点在面板内的 click 不关面板，选区得以保留。 */
let settingsDownIn = false;
let personaRead = 0;
let personaSaving = false;
async function readPersonaForm(){
  if(personaSaving)return;
  const seq=++personaRead;
  $('#personaStatus').textContent='读取中';
  for(const id of ['companionName','personaEditor','personaSave','personaReset']) $('#'+id).disabled=true;
  try{
    const p=await loadIdentity({refresh:true});
    if(seq!==personaRead)return;
    $('#companionName').value=companionName();
    $('#personaEditor').value=customPersona() || PERSONA_PROMPT.join('\n');
    $('#personaStatus').textContent=!p.version && customPersona() ? '旧人格待同步' : '已读取';
  }catch(e){if(seq===personaRead){$('#personaStatus').textContent='读取失败';showToast(e.message);}}
  finally{if(seq===personaRead)for(const id of ['companionName','personaEditor','personaSave','personaReset']) $('#'+id).disabled=false;}
}
async function savePersonaForm(reset=false){
  if(personaSaving)return;
  const name=reset ? '并肩' : $('#companionName').value.trim();
  let persona=reset ? '' : $('#personaEditor').value.trim();
  if(persona===PERSONA_PROMPT.join('\n').trim())persona='';
  if([...name].length>32 || /[\x00-\x1f\x7f\u2028\u2029]/.test(name)){showToast('名字须为单行且不超过32字');return;}
  if(persona.length>6000){showToast('人格不超过6000字');return;}
  // Restore visible, editable defaults immediately, even if synchronization
  // later fails. The active profile changes only after a successful save.
  if(reset){$('#companionName').value='并肩';$('#personaEditor').value=PERSONA_PROMPT.join('\n');}
  // Freeze the form while saving, including reload, so a late read cannot
  // overwrite either the draft or a successful save acknowledgement.
  ++personaRead;
  personaSaving=true;
  for(const id of ['companionName','personaEditor','personaSave','personaReset','personaReload']) $('#'+id).disabled=true;
  $('#personaStatus').textContent='保存中';
  resetProactiveContext();
  try{
    await saveIdentity(name,persona);
    $('#personaStatus').textContent=location.protocol==='file:'?'仅本地保存':'已同步';
    showToast(reset?'已恢复默认人格，名字重置为并肩':'陪伴设置已保存，下一轮对话生效');
  }catch(e){$('#personaStatus').textContent='保存失败';showToast(e.message);}
  finally{personaSaving=false;for(const id of ['companionName','personaEditor','personaSave','personaReset','personaReload']) $('#'+id).disabled=false;}
}

/* 修改预览（审阅模式）开关：默认开；关闭则并肩修改直接生效（回到旧行为）。
   整行可点（与相邻导航行一致的悬停/指针反馈）；开关本体点击 stopPropagation 防止双次切换 */
function syncReviewToggle(){
  const b = $("#reviewToggle");
  if(b){ const on = proposalModeOn(); b.textContent = on ? "开" : "关"; b.setAttribute("aria-pressed", on ? "true" : "false"); }
}

function toggleReview(){
  const on = !proposalModeOn();
  localStorage.setItem("alongside.review", on ? "1" : "0");
  if(!on && activeProposal) confirmProposal("applied");   // 关审阅：未决提案立即转正，不丢修改
  syncReviewToggle();
  showToast(on ? "已开启：并肩的修改会先预览，应用后生效" : "已关闭：并肩的修改将直接生效");
}

export function bindSettings(){
  $("#settingsBtn").addEventListener("click", e=>{
    e.stopPropagation();
    const opening = !settings.classList.contains("open");
    if(opening){ showSettingsView("home"); settings.classList.add("open"); }
    else settings.classList.remove("open");
  });
  settings.querySelectorAll("[data-settings-view]").forEach(btn => btn.addEventListener("click", ()=>{
    const name = btn.dataset.settingsView;
    if(name === "model"){
      const c = cfg();
      $("#cfgBase").value = c.base || "";
      $("#cfgKey").value = c.key || "";
      $("#cfgModel").value = (c.provider === "antigravity" ? c.openaiModel : c.model) || "";
      $("#cfgProvider").value = c.provider === "antigravity" ? "antigravity" : "openai";
      $("#cfgThinking").value = modelThinkingParams(c).reasoning_effort || "";
      syncProviderForm();
    }
    showSettingsView(name);
  }));
  settings.addEventListener("click", e=> e.stopPropagation());
  document.addEventListener("mousedown", e => { settingsDownIn = settings.contains(e.target); }, true);
  document.addEventListener("click", ()=> { if(!settingsDownIn) settings.classList.remove("open"); settingsDownIn = false; });
  $("#cfgSave").addEventListener("click", ()=>{
    const previous=cfg(), provider=$("#cfgProvider").value, google=provider==="antigravity";
    const selected=$("#agModel").value;
    if(google && (!agAccount?.connected || agAccount.needsLogin || !selected)){showToast("请先完成 Google 授权并选择可用模型");return;}
    if($("#cfgThinking").selectedOptions[0]?.disabled){showToast("当前模型不支持这个思考等级，请选择默认或可用等级");return;}
    localStorage.setItem("alongside.cfg", JSON.stringify({
      ...previous, provider,
      base: $("#cfgBase").value.trim(), key: $("#cfgKey").value.trim(),
      model: google ? selected : $("#cfgModel").value.trim(),
      openaiModel: $("#cfgModel").value.trim(), antigravityModel: selected || previous.antigravityModel || "",
      reasoning_effort: $("#cfgThinking").value,
    }));
    resetProactiveContext();
    showSettingsView("home");
    state.noModelTold = false;   // 配置变更后允许再次完整提醒
    showToast(useRealAPI() ? "已接入真实模型" : "已保存——未接入模型时，对话会提醒你");
  });
  $("#reviewToggle").addEventListener("click", e => { e.stopPropagation(); toggleReview(); });
  $("#reviewRow").addEventListener("click", toggleReview);
  $('#personaSave').addEventListener('click',()=>savePersonaForm());
  $('#personaReset').addEventListener('click',()=>savePersonaForm(true));
  $('#personaReload').addEventListener('click',readPersonaForm);
  $("#memorySave").addEventListener("click", async ()=>{
    $("#memoryStatus").textContent = "保存中";
    try{
      const res = await apiFetch("/api/memory", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({ content:$("#memoryEditor").value, expected_content:state.memory }),
      });
      const data = await res.json();
      if(!res.ok) throw new Error(data.error || ("HTTP " + res.status));
      state.memory = $("#memoryEditor").value;
      $("#memoryStatus").textContent = "已保存";
      showToast("长期记忆已保存");
    }catch(err){
      $("#memoryStatus").textContent = "保存失败";
      showToast("长期记忆保存失败：" + friendlyError(err));
    }
  });
}

export { loadMemory, showSettingsView };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get settings(){ return settings; },
  get showSettingsView(){ return showSettingsView; },
});
