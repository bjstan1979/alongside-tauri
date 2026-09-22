// appearance: host-page module. See docs/host-modules.md for ownership and startup.
import { $, showToast } from './dom.js';
import { beautifyNote } from './formatting.js';

/* ---------- 主题预设 ---------- */
const THEMES = ["auto","paper","sepia","bamboo","night"];

function applyTheme(t){
  if(!THEMES.includes(t)) t = "auto";
  if(t === "auto") delete document.body.dataset.theme;
  else document.body.dataset.theme = t;
  try{ localStorage.setItem("alongside.theme", t); }catch(e){}
}

function currentTheme(){
  let t = "auto";
  try{ t = localStorage.getItem("alongside.theme") || "auto"; }catch(e){}
  return THEMES.includes(t) ? t : "auto";
}

function syncThemeUI(){
  const cur = document.body.dataset.theme || "auto";
  document.querySelectorAll("#themeGrid [data-theme-set]").forEach(b => b.classList.toggle("on", b.dataset.themeSet === cur));
}

let focusOn = false;

function applyFocusPref(){
  let on = false;
  try{ on = localStorage.getItem("alongside.focus") === "1"; }catch(e){}
  focusOn = on;
  if(window.pmView) window.__alongsidePM.pmSetFocus(window.pmView, on);
  $("#focusBtn")?.classList.toggle("on", on);
}

/* ---------- 工作区字体大小 ---------- */
const FS_MIN = 13, FS_MAX = 26, FS_STEP = 0.5, FS_DEF = 15.5;

let curFontSize = FS_DEF;

function applyFontSize(px){
  curFontSize = px;
  const scale = px / 15.5;
  document.documentElement.style.setProperty("--efs", scale.toFixed(3));
  $("#fontVal").textContent = px;
  try{ localStorage.setItem("alongside.fontsize", String(px)); }catch(e){}
}

export function bindAppearance(){
  /* 主题切换挂网格本体：设置面板对内部 click 有 stopPropagation（防误关面板），
     document 级委托收不到面板内的点击——此前四个主题按钮点了没反应就是这个原因 */
  $("#themeGrid").addEventListener("click", e => {
    const b = e.target.closest("[data-theme-set]");
    if(!b) return;
    applyTheme(b.dataset.themeSet);
    syncThemeUI();
    showToast("主题已切换");
  });
  /* 专注模式（顶栏快捷键，与设置面板开关同源） */
  /* 专注模式唯一入口：顶栏按钮（设置面板里的开关已移除——同一功能不重复放两处） */
  $("#focusBtn").addEventListener("click", () => {
    focusOn = !focusOn;
    try{ localStorage.setItem("alongside.focus", focusOn ? "1" : "0"); }catch(err){}
    if(window.pmView) window.__alongsidePM.pmSetFocus(window.pmView, focusOn);
    $("#focusBtn").classList.toggle("on", focusOn);
    showToast(focusOn ? "专注模式：其它段落已调暗" : "已退出专注模式");
  });
  /* 原子美化：一句话让 AI 重排当前笔记（edit_workspace 原子事务 + 快照可撤销） */
  $("#beautifyBtn").addEventListener("click", beautifyNote);
  $("#fontPlus").addEventListener("click", ()=>{
    applyFontSize(Math.min(FS_MAX, +(curFontSize + FS_STEP).toFixed(1)));
  });
  $("#fontMinus").addEventListener("click", ()=>{
    applyFontSize(Math.max(FS_MIN, +(curFontSize - FS_STEP).toFixed(1)));
  });
  $("#fontReset").addEventListener("click", ()=> applyFontSize(FS_DEF));
}

export { FS_MAX, FS_MIN, applyFocusPref, applyFontSize, applyTheme, currentTheme, syncThemeUI };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get applyTheme(){ return applyTheme; },
});
