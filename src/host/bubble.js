import {preference,persistPreference} from './preferences.js';
import { t } from './i18n.js';
// bubble: host-page module. See docs/host-modules.md for ownership and startup.
import {apiFetch,bridgeToken} from './bridge.js';
import {flushMessages} from './message-outbox.js';
import {acquireTaskForeground} from './task-session.js';
import { noModelNotice, aiRespond } from './chat.js';
import { $, bInput, bubble, orb, showToast } from './dom.js';
import { beginGenerating, finishGenerating } from './generation.js';
import { useRealAPI } from './model-config.js';
import { hideRef } from './selection.js';
import { beginVoicePress, endVoicePress } from './voice-input.js';
import { clearBubbleThread, logExchange, newId, setSession, syncSessionPointer } from './sessions.js';
import { state, workspaceScope } from './state.js';
import { dbSaveTimer, persistCurrentWorkspace, toolSaveNote, updateWatch } from './workspace.js';

let materialPlacement=null;
import { relayoutPaper } from './layout.js';
const temporaryPlacement=()=>materialPlacement&&bubble.style.left===materialPlacement.shifted&&bubble.style.top===materialPlacement.top;

/* ---------- 收起泊位：任何路径收起后，圆球都是顶栏固定图标 ----------
   纵轴沿用既有定位（顶栏行内）；横轴与顶栏马克笔（fmtBar 首个高亮按钮）
   水平平齐——落在其左侧空旷位，不随悬浮几何漂移。 */
function parkOrb(){
  const bar=document.querySelector('.topbar');
  const fmt=document.getElementById('fmtBar');
  const mark=fmt&&fmt.querySelector('button[data-cmd="highlight"]');
  /* 铁锚点：马克笔按钮自身中心。纵轴必须与它平齐（同一条水平线），
     不能用顶栏整体中心——fmtBar 在栏内靠下，对栏心会高出马克笔一截并压上缘线。 */
  const a=mark?mark.getBoundingClientRect():(fmt?fmt.getBoundingClientRect():null);
  if(a){
    orb.style.left=Math.max(8,Math.round(a.left-10-orb.offsetWidth))+'px';
    orb.style.top=Math.round(a.top+(a.height-orb.offsetHeight)/2)+'px';
  }else{
    const br=bar?bar.getBoundingClientRect():{bottom:52,left:24};
    orb.style.left=Math.max(8,Math.round(br.left+120))+'px';
    orb.style.top=Math.max(6,Math.round(br.bottom-orb.offsetHeight-6))+'px';
  }
}

// A one-time courtesy move on opening the material panel, never a docking rule.
// Manual dragging remains unrestricted. Closing restores an untouched position.
export function avoidMaterials(open,persist=true){
  if(!open){
    if(temporaryPlacement()){
      bubble.style.left=materialPlacement.left;
      /* 收起态的圆球泊在顶栏马克笔旁，不在拖拽流里——不能被陈旧的让位坐标拽走；
         展开时的位置恢复只属于气泡本体。 */
      if(!state.collapsed)orb.style.left=materialPlacement.orbLeft;
    }
    materialPlacement=null;return;
  }
  if(innerWidth<=900){if(!state.collapsed)toggleBubble(false,persist);return;}
  const panel=$('#materialsPanel').getBoundingClientRect(),rect=bubble.getBoundingClientRect();
  const left=parseFloat(bubble.style.left)||rect.left,w=parseFloat(bubble.style.width)||340;
  if(left+w<=panel.left-12)return;
  // The supplement pane owns the right edge. Move the companion to a left
  // margin note instead of crowding the seam beside the pane.
  const x='24px';
  materialPlacement={left:bubble.style.left,top:bubble.style.top,orbLeft:orb.style.left,shifted:x};
  bubble.style.left=x;orb.style.left=(parseFloat(x)+w-66)+'px';
}

function saveBubblePos(){
  try{
    const px=v=>{const n=parseInt(v);return Number.isFinite(n)?n:null;};
    persistPreference("bubblePos", {
      x: px(temporaryPlacement()?materialPlacement.left:bubble.style.left),
      y: px(bubble.style.top),
      w: px(bubble.style.width),
      h: px(bubble.style.height),
      collapsed: state.collapsed,
    });
  }catch(e){}
}

function loadBubblePos(){
  return preference("bubblePos");
}

/* ---------- 拖动 ---------- */
const handle = $("#dragHandle");

let dragging = false, dx = 0, dy = 0;

function clamp(x, y, w, h){
  const topInset=innerWidth<=900 ? Math.min(innerHeight-h-8, parseFloat(getComputedStyle(document.body).getPropertyValue('--toolbar-height'))||0)+8 : 8;
  return {
    x: Math.max(8, Math.min(x, innerWidth - w - 8)),
    y: Math.max(topInset, Math.min(y, innerHeight - h - 8)),
  };
}
function keepBubbleInViewport(){
  if(state.collapsed||bubble.style.display==='none')return;
  const p=clamp(bubble.offsetLeft,bubble.offsetTop,bubble.offsetWidth,bubble.offsetHeight);
  bubble.style.left=p.x+'px';bubble.style.top=p.y+'px';
  orb.style.left=(p.x+bubble.offsetWidth-66)+'px';orb.style.top=p.y+'px';
  relayoutPaper();
}

/* ---------- 展开 / 收起 ---------- */
function placeBubbleDefault(){
  const pos = loadBubblePos();
  const minW = Math.min(280, innerWidth - 16);
  const w = Math.max(minW, Math.min(pos.w || 340, innerWidth - 16));
  const minH = Math.min(280, innerHeight - 16);
  const h = Math.max(minH, Math.min(pos.h || 420, innerHeight - 16));
  const responsive = innerWidth <= 900;
  bubble.style.width = w + "px";
  bubble.style.height = responsive ? "" : h + "px";
  bubble.style.setProperty("--bs", Math.min(w/340, 1.9).toFixed(3));
  bubble.style.maxHeight = responsive ? "" : (pos.h ? "none" : "");
  const x = pos.x != null ? pos.x : Math.max(24, innerWidth - w - 48);
  const y = pos.y != null ? pos.y : 88;
  const p = clamp(x, y, w, h);
  bubble.style.left = p.x + "px";
  bubble.style.top = p.y + "px";
  orb.style.left = (p.x + w - 66) + "px";
  orb.style.top = p.y + "px";
  if(!$('#materialsPanel')?.hidden&&!materialPlacement)avoidMaterials(true,false);
  relayoutPaper();
}

/* 收起泊位：泊位坐标统一在这里（toggleBubble 与 boot 恢复都调用）。 */
function parkOrbAt(){ parkOrb(); }

function toggleBubble(force,persist=true){
  const show = force != null ? force : state.collapsed;
  state.collapsed = !show;
  bubble.style.display = show ? "flex" : "none";
  orb.style.display = show ? "none" : "grid";
  orb.classList.remove("has-new");
  /* 收起一律泊入顶栏固定位（马克笔左侧，横轴与其平齐） */
  if(!show){
    parkOrbAt();
  }
  if(show){
    bInput.focus();
    requestAnimationFrame(()=>fitPlaceholderHeight());
  }
  if(persist)saveBubblePos();
  relayoutPaper();   // 可见性切换后再测量，避免用旧状态算让位（长条重显亦由此让出正文底部）
}

/* ---------- 调整大小（右下角手柄） ---------- */
const resizeH = $("#resizeH");

let resizing = false;

const finishResize = ()=>{
  relayoutPaper();
  if(resizing){ resizing = false; saveBubblePos(); }
};

/* ---------- 输入框占位文字自适应高度 ----------
   placeholder 长（如"说一句，或让我在光标处插入：表格、大纲、待办"）
   在窄气泡下会截断。按内容估行数动态增高（最多3行）。 */
function fitPlaceholderHeight(){
  // display:none 时 scrollHeight 不代表可见布局，禁止把隐藏态测量结果写回行内高度。
  if(bubble.style.display === "none") return;
  // 输入框里有内容时，高度由内容决定（与 input 事件的 scrollHeight 逻辑一致）。
  // 不能按 placeholder 估行——否则打字后光标一动，selectionchange 触发本函数把高度压回去，文字上下跳。
  if(bInput.value){
    bInput.style.height = "auto";
    bInput.style.height = Math.min(bInput.scrollHeight, 100) + "px";
    return;
  }
  const ph = bInput.placeholder || "";
  // 大致估算：每行可容纳 (气泡宽-按钮-边距) / 字号 的中文字符
  const perLine = Math.max(8, Math.floor((bubble.clientWidth - 90) / (12.5 * (parseFloat(bubble.style.getPropertyValue("--bs")) || 1))));
  const lines = Math.min(3, Math.max(1, Math.ceil(ph.length / perLine)));
  const lineH = 12.5 * (parseFloat(bubble.style.getPropertyValue("--bs")) || 1) * 1.6;
  bInput.style.height = Math.min(100, 8 + lines * lineH + 6) + "px";
}

export function bindBubble(){
  handle.addEventListener("pointerdown", e=>{
    if(bubble.ownerDocument!==document)return;
    if(e.target.closest("button")) return;
    dragging = true;
    handle.setPointerCapture(e.pointerId);
    dx = e.clientX - bubble.offsetLeft;
    dy = e.clientY - bubble.offsetTop;
  });
  handle.addEventListener("pointermove", e=>{
    if(!dragging) return;
    materialPlacement=null;
    const p = clamp(e.clientX - dx, e.clientY - dy, bubble.offsetWidth, bubble.offsetHeight);
    bubble.style.left = p.x + "px";
    bubble.style.top = p.y + "px";
    orb.style.left = (p.x + bubble.offsetWidth - 66) + "px";
    orb.style.top = p.y + "px";
  });
  handle.addEventListener("pointerup", e=>{
    if(!dragging)return;
    dragging=false;
    saveBubblePos();relayoutPaper();
  });
  /* 收起态：主体点击展开，长按调用现有 push-to-talk；右下角 handler 只负责拖动。 */
  const orbHandle = orb.querySelector('.orb-handle');
  let orbPressTimer = 0;
  let orbVoice = false;
  let orbMoved = false;
  const endOrbPress = cancelled => {
    clearTimeout(orbPressTimer); orbPressTimer = 0;
    window.removeEventListener('pointermove', moveOrb);
    window.removeEventListener('pointerup', upOrb);
    window.removeEventListener('pointercancel', cancelOrb);
    const wasVoice = orbVoice;
    if(orbVoice){ orbVoice = false; endVoicePress(); }
    if(!cancelled && !orbMoved && !wasVoice) toggleBubble();
  };
  const moveOrb = e => {
    if(Math.hypot(e.clientX - orbPressX, e.clientY - orbPressY) > 8) orbMoved = true;
  };
  const cancelOrb = () => endOrbPress(true);
  const upOrb = () => endOrbPress(false);
  orb.addEventListener('pointerdown', e=>{
    if(e.button !== 0 || e.target.closest('.orb-handle')) return;
    e.preventDefault();
    orbMoved = false; orbPressX = e.clientX; orbPressY = e.clientY;
    orbPressTimer = setTimeout(()=>{ if(!orbMoved){ orbVoice = true; beginVoicePress(); } }, 450);
    window.addEventListener('pointermove', moveOrb);
    window.addEventListener('pointerup', upOrb);
    window.addEventListener('pointercancel', cancelOrb);
  });
  let orbPressX = 0, orbPressY = 0;
  orbHandle?.addEventListener('pointerdown', e=>{
    if(e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const ox = e.clientX - orb.offsetLeft, oy = e.clientY - orb.offsetTop;
    const move = ev => {
      const p = clamp(ev.clientX - ox, ev.clientY - oy, orb.offsetWidth, orb.offsetHeight);
      orb.style.left = p.x + 'px'; orb.style.top = p.y + 'px';
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    };
    const up = () => { cleanup(); saveBubblePos(); relayoutPaper(); };
    const cancel = () => cleanup();
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  });
  orb.addEventListener("keydown", e => {
    if(e.key === "Enter" || e.key === " "){ e.preventDefault(); toggleBubble(); }
  });
  $("#minBtn").addEventListener("click", ()=> bubble.ownerDocument!==document ? bubble.ownerDocument.defaultView.close() : toggleBubble(false));
  /* 新会话重读当前页；旧会话保留在同一陪伴者的来路中。 */
  $("#refreshBtn").addEventListener("click", async ()=>{
    if(state.generating||state.turningPage||state.switchingWorkspace) return;
    beginGenerating();
    state.activeTurn=newId('turn');state.activeRequest=newId('req');
    try{
      await acquireTaskForeground();
      const scope=workspaceScope.capture({document:false}),who=bridgeToken();
      clearTimeout(dbSaveTimer);
      await flushMessages(scope.session);
      const saved=await toolSaveNote(null,true);
      if(!/^(已保存|已更新)/.test(saved))throw new Error(saved);
      if(!scope.current()||who!==bridgeToken())throw new Error('笔记已变化，未切换当前对话。');
      await syncSessionPointer();
      const body=JSON.stringify({action:'restart',note_uid:scope.noteUid,session:scope.session,expected_version:state.noteVersion,next_session:newId('s')});
      let response;
      for(let attempt=0;attempt<2;attempt++){
        try{response=await apiFetch('/api/session',{method:'POST',body});break;}catch(e){if(attempt||!scope.current()||who!==bridgeToken())throw e;}
      }
      const result=await response.json();
      if(!response.ok)throw new Error(result.error||'新会话创建失败');
      if(!scope.current()||who!==bridgeToken())throw new Error('笔记已切换，新会话留在原笔记。');
      state.workspaceGeneration++;
      setSession(result.session);state.noteVersion=result.version;
      persistCurrentWorkspace();
      clearBubbleThread(t('已开启新会话，正在重新阅读当前页。此前的相处记录仍可在“来路”回看。'));
      await acquireTaskForeground();
      hideRef();
      updateWatch();
      // 点按“重新阅读”是用户的明确邀请，按本篇意图回应。
      if(useRealAPI()){
        const prompt='这是同一位陪伴者的新会话。请重新读取当前页的最新正文，用两三句话说说你看到的核心内容和值得继续想的地方；不要修改正文。';
        await logExchange('user',{text:prompt,meta:{kind:'request',readOnly:true}});
        await aiRespond(prompt,null,{readOnly:true});
      } else {
        noModelNotice(true);
      }
    } catch(e){showToast('重新阅读未完成：'+e.message);} finally {
      finishGenerating();state.activeTurn=null;state.activeRequest=null;
    }
  });
  resizeH.addEventListener("pointerdown", e=>{
    if(bubble.ownerDocument!==document)return;
    resizing = true;
    resizeH.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  resizeH.addEventListener("pointermove", e=>{
    if(!resizing) return;
    materialPlacement=null;
    const minW = Math.min(280, innerWidth - 16);
    const w = Math.max(minW, Math.min(e.clientX - bubble.offsetLeft + 12, innerWidth - bubble.offsetLeft - 8));
    const minH = Math.min(280, innerHeight - 16);
    const h = Math.max(minH, Math.min(e.clientY - bubble.offsetTop + 12, innerHeight - bubble.offsetTop - 8));
    bubble.style.width = w + "px";
    bubble.style.height = h + "px";
    bubble.style.maxHeight = "none";
    bubble.style.setProperty("--bs", Math.min(w/340, 1.9).toFixed(3));
  });
  resizeH.addEventListener("pointerup", finishResize);
  resizeH.addEventListener("pointercancel", finishResize);
  resizeH.addEventListener("lostpointercapture", finishResize);
  resizeH.addEventListener("keydown", e => {
    if(bubble.ownerDocument!==document)return;
    const dx = e.key === "ArrowRight" ? 16 : e.key === "ArrowLeft" ? -16 : 0;
    const dy = e.key === "ArrowDown" ? 16 : e.key === "ArrowUp" ? -16 : 0;
    if(!dx && !dy) return;
    materialPlacement=null;
    e.preventDefault();
    const w = Math.max(Math.min(280, innerWidth - 16), Math.min(bubble.offsetWidth + dx, innerWidth - bubble.offsetLeft - 8));
    const h = Math.max(Math.min(280, innerHeight - 16), Math.min(bubble.offsetHeight + dy, innerHeight - bubble.offsetTop - 8));
    bubble.style.width = w + "px"; bubble.style.height = h + "px";
    bubble.style.maxHeight = "none"; saveBubblePos();
    relayoutPaper();
  });
  // placeholder 赋值时自动触发（用属性代理太重，改为在所有赋值点后调用 fitPlaceholderHeight）
  window.addEventListener("resize",()=>{
    fitPlaceholderHeight();
    keepBubbleInViewport();
    if(!$('#materialsPanel')?.hidden)avoidMaterials(true,false);
  });

  }

export { fitPlaceholderHeight, loadBubblePos, placeBubbleDefault, toggleBubble, parkOrb };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get handle(){ return handle; },
});
