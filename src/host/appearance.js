import * as editorAdapter from './editor-adapter.js';
import {preference,savePreference,persistPreference} from './preferences.js';
// appearance: host-page module. See docs/host-modules.md for ownership and startup.
import { t } from './i18n.js';
import { $, showToast } from './dom.js';
import { beautifyNote } from './formatting.js';

/* ---------- 主题预设 ---------- */
const THEMES = ["auto","paper","stone","sepia","bamboo","night"];

function applyTheme(t){
  if(!THEMES.includes(t)) t = "auto";
  if(t === "auto") delete document.body.dataset.theme;
  else document.body.dataset.theme = t;
}

function currentTheme(){
  return preference("theme");
}

function syncThemeUI(){
  const cur = document.body.dataset.theme || "auto";
  document.querySelectorAll("#themeGrid [data-theme-set]").forEach(b => b.classList.toggle("on", b.dataset.themeSet === cur));
}

let focusOn = false;
let handHeld = false;
let handDrag = null;
const page = document.querySelector(".page");

function stopHandDrag(){
  if(!handDrag)return;
  handDrag.scroller.classList.remove("hand-grabbing");
  try{handDrag.scroller.releasePointerCapture(handDrag.pointerId);}catch{}
  handDrag=null;
}

function setHandHeld(on){
  handHeld=on;
  document.body.classList.toggle("hand-scroll",handHeld);
  if(!handHeld)stopHandDrag();
}

function setFocus(on,{save=true,announce=false}={}){
  focusOn=on;
  /* 两个全局都必须在：pmView 在而 editorAdapter.getPM() 缺席/重挂时，旧写法会在设置面板同步路径上抛 TypeError，
     跳过按钮态/持久化/toast，让 UI 与状态脱节 */
  if(editorAdapter.getView() && editorAdapter.getPM()) editorAdapter.getPM().pmSetFocus(editorAdapter.getView(), on);
  $("#focusBtn")?.classList.toggle("on", on);
  if(save)savePreference("focus",on).catch(()=>{});
  if(announce)showToast(on ? t("专注模式已保存") : t("已退出专注模式并保存"));
}

function applyFocusPref(){
  setFocus(!!preference("focus"),{save:false});
}

/* ---------- 工作区字体大小 ---------- */
const FS_MIN = 13, FS_MAX = 26, FS_STEP = 0.5, FS_DEF = 15.5;

let curFontSize = FS_DEF;

function applyFontSize(px){
  /* 服务端偏好路径无校验：损坏/过期值（null/NaN/超界）会直写 --efs；这里夹紧到与按钮一致的合法区间 */
  px = Number(px);
  if(!Number.isFinite(px)) px = FS_DEF;
  px = Math.min(FS_MAX, Math.max(FS_MIN, px));
  curFontSize = px;
  const scale = px / FS_DEF;
  document.documentElement.style.setProperty("--efs", scale.toFixed(3));
  $("#fontVal").textContent = px;

}

export function bindAppearance(){
  window.addEventListener("alongside:preferences",e=>{
    const changed=key=>!e.detail?.keys||e.detail.keys.includes(key);
    if(changed('theme')){applyTheme(currentTheme());syncThemeUI();}
    if(changed('fontsize'))applyFontSize(preference('fontsize'));
    if(changed('focus'))applyFocusPref();
  });
  /* 主题切换挂网格本体：设置面板对内部 click 有 stopPropagation（防误关面板），
     document 级委托收不到面板内的点击——此前四个主题按钮点了没反应就是这个原因 */
  $("#themeGrid").addEventListener("click", e => {
    const b = e.target.closest("[data-theme-set]");
    if(!b) return;
    applyTheme(b.dataset.themeSet);
    syncThemeUI();
    savePreference("theme",b.dataset.themeSet).then(()=>showToast(t("主题已保存"))).catch(()=>{});
  });
  /* 专注模式（顶栏快捷键，与设置面板开关同源） */
  /* 专注模式唯一入口：顶栏按钮（设置面板里的开关已移除——同一功能不重复放两处） */
  $("#focusBtn").addEventListener("click", () => {
    setFocus(!focusOn,{save:true,announce:true});
  });
  const handInteractive=e=>e.target.closest("button,a,input,textarea,select,summary,dialog,#backlinks,[role=button]");
  const surface=page?.closest('.workspace-note-column')||page;
  const blank=e=>!handInteractive(e)&&!e.target.closest('[contenteditable=true],.bn-block-content,#pageInsights');
  const scrollHost=()=>surface;
  surface?.addEventListener('pointermove',e=>{
    if(e.pointerType==='touch')return;
    surface.classList.toggle('hand-blank',blank(e));
  });
  surface?.addEventListener('pointerleave',()=>surface.classList.remove('hand-blank'));
  surface?.addEventListener("pointerdown",e=>{
    if(!(handHeld||e.altKey||blank(e))||handDrag||e.pointerType==="touch"||e.button!==0||handInteractive(e))return;
    const scroller=scrollHost();
    handDrag={pointerId:e.pointerId,startY:e.clientY,startTop:scroller.scrollTop,scroller,moved:false};
    if(!handHeld&&!e.altKey&&blank(e)){
      editorAdapter.clearSelection();
      const sel=window.getSelection?.();
      if(sel&&!sel.isCollapsed)sel.removeAllRanges();
    }
    e.preventDefault();
    try{surface.setPointerCapture(e.pointerId);}catch{}
  });
  surface?.addEventListener("pointermove",e=>{
    if(!handDrag||e.pointerId!==handDrag.pointerId)return;
    const dy=e.clientY-handDrag.startY;
    if(!handDrag.moved&&Math.abs(dy)<4)return;
    handDrag.moved=true;
    surface.classList.add("hand-grabbing");
    handDrag.scroller.scrollTop=handDrag.startTop-dy;
  });
  const endHandDrag=e=>{
    if(!handDrag||e.pointerId!==handDrag.pointerId)return;
    if(handDrag.moved)e.preventDefault();
    stopHandDrag();
  };
  surface?.addEventListener("pointerup",endHandDrag,{passive:false});
  surface?.addEventListener("pointercancel",endHandDrag);
  surface?.addEventListener('lostpointercapture',endHandDrag);
  window.addEventListener("blur",()=>setHandHeld(false));
  document.addEventListener("keydown",e=>{
    if(e.key==="Alt"&&!e.repeat)setHandHeld(true);
  });
  document.addEventListener("keyup",e=>{
    if(e.key==="Alt")setHandHeld(false);
  });
  document.addEventListener("keydown",e=>{
    if(e.key!=="Escape"||!focusOn)return;
    const visibleDetails=[...document.querySelectorAll("details.document-actions[open]")].some(el=>(el.offsetWidth||el.offsetHeight)&&!el.closest('.page'));
    if(document.querySelector("dialog[open]")||visibleDetails||$("#settings")?.classList.contains("open")||!$("#materialsPanel")?.hidden||!$("#bookshelfView")?.hidden||!$("#referenceReader")?.hidden)return;
    e.preventDefault();
    setFocus(false,{save:true,announce:true});
  },true);
  /* 原子美化：一句话让 AI 重排当前笔记（edit_workspace 原子事务 + 快照可撤销） */
  $("#beautifyBtn").addEventListener("click", beautifyNote);
  $("#fontPlus").addEventListener("click", ()=>{
    applyFontSize(Math.min(FS_MAX, +(curFontSize + FS_STEP).toFixed(1)));
    persistPreference("fontsize",curFontSize);
  });
  $("#fontMinus").addEventListener("click", ()=>{
    applyFontSize(Math.max(FS_MIN, +(curFontSize - FS_STEP).toFixed(1)));
    persistPreference("fontsize",curFontSize);
  });
}

export { FS_MAX, FS_MIN, applyFocusPref, applyFontSize, applyTheme, currentTheme, syncThemeUI };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get applyTheme(){ return applyTheme; },
});
