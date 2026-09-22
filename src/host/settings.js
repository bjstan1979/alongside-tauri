// settings: host-page module. See docs/host-modules.md for ownership and startup.
import { syncThemeUI } from './appearance.js';
import { apiFetch } from './bridge.js';
import { resetProactiveContext } from './companion.js';
import { $, showToast } from './dom.js';
import { friendlyError } from './errors.js';
import { cfg, modelThinkingParams, useRealAPI } from './model-config.js';
import { agAccount, syncProviderForm } from './oauth.js';
import { PERSONA_PROMPT, personaText } from './prompts.js';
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
  if(name === "persona"){ $("#personaEditor").value = personaText(); $("#personaStatus").textContent = (localStorage.getItem("alongside.persona") || "").trim() ? "自定义" : "默认"; }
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
  /* 陪伴人格：自定义存 localStorage（清空＝默认）；操作段永不受影响 */
  $("#personaSave").addEventListener("click", ()=>{
    resetProactiveContext();
    const t = $("#personaEditor").value.trim().slice(0, 6000);
    if(t && t === PERSONA_PROMPT.join("\n").trim()){
      localStorage.removeItem("alongside.persona");
      $("#personaStatus").textContent = "默认";
      showToast("人格与默认一致，已回落默认");
      return;
    }
    if(t) localStorage.setItem("alongside.persona", t);
    else localStorage.removeItem("alongside.persona");
    $("#personaStatus").textContent = t ? "自定义" : "默认";
    showToast(t ? "陪伴人格已保存，下句话生效" : "已清空，恢复默认人格「并肩」");
  });
  $("#personaReset").addEventListener("click", ()=>{
    resetProactiveContext();
    localStorage.removeItem("alongside.persona");
    $("#personaEditor").value = personaText();
    $("#personaStatus").textContent = "默认";
    showToast("已恢复默认人格「并肩」");
  });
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
