// bubble: host-page module. See docs/host-modules.md for ownership and startup.
import { apiFetch } from './bridge.js';
import { noModelNotice } from './chat.js';
import { $, bInput, bThread, bubble, el, orb, showToast, timeStr } from './dom.js';
import { friendlyError } from './errors.js';
import { beginGenerating, finishGenerating, isGenerationStopped, showGenerationStopped } from './generation.js';
import { addAIMsg, addStreamingMsg, offerReplyAppend, removeMsgRow } from './messages.js';
import { callRealAPI } from './model.js';
import { setChatBody } from './chat-markdown.js';
import { setReasoning } from './reasoning.js';
import { followChat, resetChatScroll } from './chat-scroll.js';
import { useRealAPI } from './model-config.js';
import { workspaceSnapshotText } from './prompts.js';
import { hideRef } from './selection.js';
import { clearBubbleThread, logExchange, setSession, syncSessionPointer } from './sessions.js';
import { state, workspaceScope } from './state.js';
import { saveAll, updateWatch } from './workspace.js';

let materialPlacement=null;
const temporaryPlacement=()=>materialPlacement&&bubble.style.left===materialPlacement.shifted&&bubble.style.top===materialPlacement.top;
// A one-time courtesy move on opening the material panel, never a docking rule.
// Manual dragging remains unrestricted. Closing restores an untouched position.
export function avoidMaterials(open){
  if(!open){
    if(temporaryPlacement()){bubble.style.left=materialPlacement.left;orb.style.left=materialPlacement.orbLeft;}
    materialPlacement=null;return;
  }
  if(innerWidth<=900){if(!state.collapsed)toggleBubble(false);return;}
  const panel=$('#materialsPanel').getBoundingClientRect(),rect=bubble.getBoundingClientRect();
  const left=parseFloat(bubble.style.left)||rect.left,w=parseFloat(bubble.style.width)||340;
  if(left+w<=panel.left-12)return;
  const x=Math.max(8,panel.left-w-16)+'px';
  materialPlacement={left:bubble.style.left,top:bubble.style.top,orbLeft:orb.style.left,shifted:x};
  bubble.style.left=x;orb.style.left=(parseFloat(x)+w-66)+'px';
}

function saveBubblePos(){
  try{
    localStorage.setItem("alongside.bubblePos", JSON.stringify({
      x: parseInt(temporaryPlacement()?materialPlacement.left:bubble.style.left) || null,
      y: parseInt(bubble.style.top) || null,
      w: parseInt(bubble.style.width) || null,
      h: parseInt(bubble.style.height) || null,
      collapsed: state.collapsed,
    }));
  }catch(e){}
}

function loadBubblePos(){
  try{ return JSON.parse(localStorage.getItem("alongside.bubblePos") || "{}"); }catch(e){ return {}; }
}

/* ---------- 拖动 ---------- */
const handle = $("#dragHandle");

let dragging = false, dx = 0, dy = 0;

function clamp(x, y, w, h){
  return {
    x: Math.max(8, Math.min(x, innerWidth - w - 8)),
    y: Math.max(8, Math.min(y, innerHeight - h - 8)),
  };
}

/* ---------- 展开 / 收起 ---------- */
function placeBubbleDefault(){
  const pos = loadBubblePos();
  const minW = Math.min(280, innerWidth - 16);
  const w = Math.max(minW, Math.min(pos.w || 340, innerWidth - 16));
  const minH = Math.min(280, innerHeight - 16);
  const h = Math.max(minH, Math.min(pos.h || 420, innerHeight - 16));
  bubble.style.width = w + "px";
  bubble.style.height = h + "px";
  bubble.style.setProperty("--bs", Math.min(w/340, 1.9).toFixed(3));
  if(pos.h) bubble.style.maxHeight = "none";
  const x = pos.x != null ? pos.x : innerWidth - w - 28;
  const y = pos.y != null ? pos.y : 88;
  const p = clamp(x, y, w, h);
  bubble.style.left = p.x + "px";
  bubble.style.top = p.y + "px";
  orb.style.left = (p.x + w - 66) + "px";
  orb.style.top = p.y + "px";
  if(!$('#materialsPanel')?.hidden&&!materialPlacement)avoidMaterials(true);
}

function toggleBubble(force){
  const show = force != null ? force : state.collapsed;
  state.collapsed = !show;
  bubble.style.display = show ? "flex" : "none";
  orb.style.display = show ? "none" : "grid";
  orb.classList.remove("has-new");
  if(show){ bInput.focus(); }
  saveBubblePos();
}

/* ---------- 调整大小（右下角手柄） ---------- */
const resizeH = $("#resizeH");

let resizing = false;

const finishResize = ()=>{
  if(resizing){ resizing = false; saveBubblePos(); }
};

/* ---------- 输入框占位文字自适应高度 ----------
   placeholder 长（如"说一句，或让我在光标处插入：表格、大纲、待办"）
   在窄气泡下会截断。按内容估行数动态增高（最多3行）。 */
function fitPlaceholderHeight(){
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
  handle.addEventListener("pointerup", ()=>{
    if(dragging){ dragging = false; saveBubblePos(); }
  });
  /* 圆球也能拖 */
  orb.addEventListener("pointerdown", e=>{
    if(e.button !== 0) return;
    const ox = e.clientX - orb.offsetLeft, oy = e.clientY - orb.offsetTop;
    let moved = false;
    const move = ev=>{
      moved = true;
      const p = clamp(ev.clientX - ox, ev.clientY - oy, orb.offsetWidth, orb.offsetHeight);
      orb.style.left = p.x + "px"; orb.style.top = p.y + "px";
    };
    const cancel = ()=>{   // pointercancel：系统手势/Esc 打断拖拽时清理监听，避免卡在拖拽态
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
    const up = ()=>{
      cancel();
      if(moved) saveBubblePos();
      else toggleBubble();      // 原地点击 = 展开
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  });
  orb.addEventListener("keydown", e => {
    if(e.key === "Enter" || e.key === " "){ e.preventDefault(); toggleBubble(); }
  });
  $("#minBtn").addEventListener("click", ()=> bubble.ownerDocument!==document ? bubble.ownerDocument.defaultView.close() : toggleBubble(false));
  /* 刷新：清空对话流，让并肩重读当前笔记并就最新内容重新开口 */
  $("#refreshBtn").addEventListener("click", async ()=>{
    if(state.generating) return;
    beginGenerating();
    const scope = workspaceScope.capture();
    try{
      bThread.innerHTML = '<div class="b-empty" id="bEmpty"><b>好的，我重新读了你的笔记。</b><br>划选、下锚点，或直接在这里说话。</div>';
      resetChatScroll();
      // 翻篇 = 开新会话：旧对话永久留在数据库，之后的消息归属新会话
      try{
        const r = await apiFetch("/api/session", {
          method: "POST", headers: {"Content-Type": "application/json"},
          body: JSON.stringify({ action: "new", activate:false }),
        });
        if(!r.ok) throw new Error("HTTP " + r.status);
        const d = await r.json();
        if(!scope.current()) return;
        if(!d.session) throw new Error("桥接未返回新会话");
        setSession(d.session);
        clearBubbleThread('<b>好的，我重新读了你的笔记。</b><br>划选、下锚点，或直接在这里说话。');
        syncSessionPointer();
        saveAll();
      }catch(e){ showToast("刷新失败：无法创建新会话"); return; }
      hideRef();
      updateWatch();
      // 点按“重新阅读”是用户的明确邀请，按本篇意图回应。
      if(useRealAPI()){
        const m = addStreamingMsg();
        let partial='';setChatBody(m,'');
        try{
          const reply=await callRealAPI(
            "我重写了笔记，上面是最新全文。请先用两三句话告诉我你现在看到的核心内容和你注意到的一两个值得展开的点，不要复述全文。"
              + "\n\n" + workspaceSnapshotText(),
            null,
            t => { partial=t;setChatBody(m,t);followChat(); },
            {onReasoning:text=>setReasoning(m,text,{pending:true})}
          );
          const body=reply.body||partial;
          setChatBody(m,body);setReasoning(m,reply.reasoning);
          m.appendChild(el("div", "b-time", timeStr()));
          m._sourcePromise=logExchange("assistant", { text:body,meta:{kind:'response',reasoning:reply.reasoning} });
          offerReplyAppend(m,body);
        }catch(err){
          if(isGenerationStopped(err)) {showGenerationStopped(m,partial);setReasoning(m,m._reasoning);}
          else {
            removeMsgRow(m);
            addAIMsg({ body: "重新阅读失败了：" + friendlyError(err) + "\n笔记内容没问题，重试一次或检查设置。" });
          }
        }
      } else {
        noModelNotice(true);
      }
    } finally {
      finishGenerating();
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
  });
  // placeholder 赋值时自动触发（用属性代理太重，改为在所有赋值点后调用 fitPlaceholderHeight）
  window.addEventListener("resize", fitPlaceholderHeight);
}

export { fitPlaceholderHeight, loadBubblePos, placeBubbleDefault, toggleBubble };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get handle(){ return handle; },
});
