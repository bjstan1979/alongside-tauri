import * as editorAdapter from './editor-adapter.js';
// selection: host-page module. See docs/host-modules.md for ownership and startup.
import { fitPlaceholderHeight, toggleBubble } from './bubble.js';
import { openRevisionHistory } from './history.js';
import { send } from './chat.js';
import { openReference } from './references.js';
import { t } from './i18n.js';
import { $, bInput, bubble, selBtn, showToast } from './dom.js';
import { state, workspaceScope, createClientId } from './state.js';
import { usesNativeTouchSelection } from '../selection-platform.js';
import { inWorkspace } from './workspace.js';

function findParaByQuote(q){
  if(!q) return null;
  // PM：直接高亮并滚动到匹配块；PM 未就绪/加载失败时降级为不跳转，不能抛错打断调用方
  if(!editorAdapter.getPM() || !editorAdapter.getView()) return null;
  const hit = editorAdapter.getPM().pmFlashByQuote(editorAdapter.getView(), q);
  return hit ? { textContent: q, scrollIntoView: ()=>{}, classList: { add(){}, remove(){} } } : null;
}

/* 编辑选区只是候选；仅点击讨论入口才写入待发送引用。 */
let selRange = null, selNoteUid = null;
/* 入口刚放置的时刻：选区自身的 scrollIntoView（键盘扩选/程序定位）会在 120ms
   防抖放置之后仍发出滚动事件（实测 +82ms 到达），若无宽限期，刚出现的入口会被
   同一动作的晚到滚动藏掉且再无事件带回——凭空消失。 */
let selPlacedAt = 0;

// Resolve the editor's actual cursor/selection even after a mobile menu
// takes focus. Never match by text when two paragraphs say the same thing.
export function currentParagraphId(){
  const view=editorAdapter.getView();
  if(!view)return null;
  const { $from, $to }=view.state.selection;
  if(!$from.sameParent($to) || !$from.parent.isTextblock || $from.parent.type.spec.code)return null;
  for(let d=$from.depth;d>0;d--){
    const id=$from.node(d).attrs.id;
    if(id)return id;
  }
  return null;
}

function placeSelectionActions(rect){
  if(window.alongsideDesktop?.selectionMenu || usesNativeTouchSelection()){ selBtn.style.display = "none"; return; }
  $('#selHistoryBtn').hidden=!currentParagraphId();
  selBtn.style.display = "flex";
  selPlacedAt = performance.now();
  const width = selBtn.offsetWidth, height = selBtn.offsetHeight;
  selBtn.style.left = Math.max(8, Math.min(rect.left, innerWidth - width - 8)) + "px";
  // BlockNote 的格式工具栏在选区上方；陪伴入口放下方，避免遮住格式按钮。
  const top = rect.bottom + height + 16 <= innerHeight ? rect.bottom + 8 : rect.top - height - 48;
  selBtn.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + "px";
}

function dragAutoScrollTick(){
  const s = state._dragScroll;
  if(!state.dragSelecting || !s.vy){ s.raf = 0; return; }
  const scroller = document.querySelector(".page");
  if(!scroller){ s.raf = 0; return; }   // 容器未就绪/换布局：重置 raf 标记，后续拖动可重新起帧（否则 raf 残留非零永不自动滚）
  const at = scroller.scrollTop + s.vy;
  scroller.scrollTop = Math.max(0, Math.min(at, scroller.scrollHeight - scroller.clientHeight));
  // 到头/尾后停止 rAF，等鼠标再动再启动
  if(scroller.scrollTop === 0 || scroller.scrollTop === scroller.scrollHeight - scroller.clientHeight){
    s.vy = 0; s.raf = 0; return;
  }
  s.raf = requestAnimationFrame(dragAutoScrollTick);
}

function dragAutoScrollUpdate(e){
  const s = state._dragScroll;
  if(!state.dragSelecting){ s.vy = 0; return; }
  const EDGE = 64, MAXV = 22;
  const fromTop = e.clientY, fromBottom = innerHeight - e.clientY;
  if(fromTop < EDGE){
    s.vy = -Math.ceil((EDGE - fromTop) / EDGE * MAXV);
  } else if(fromBottom < EDGE){
    s.vy = Math.ceil((EDGE - fromBottom) / EDGE * MAXV);
  } else {
    s.vy = 0;
  }
  if(s.vy && !s.raf) s.raf = requestAnimationFrame(dragAutoScrollTick);
}

/* 拖选状态追踪绑在 PM 视图上（旧 editor 无交互）；幂等且守卫：PM 未就绪/重建时不能炸，也不能叠绑监听 */
let dragSelectBound = null;
function bindDragSelecting(){
  const dom = editorAdapter.getView()?.dom;
  if(!dom || dom === dragSelectBound) return;
  dragSelectBound = dom;
  dom.addEventListener("mousedown", ()=>{ state.dragSelecting = true; });
}

/* 引用绑定笔记及稳定块 ID；不按短前缀猜位置，避免跳到重复句子。 */
let discussionQuote = null;

let quoteFlashTimer = null;

const quoteHighlight = document.createElement("style");

const quoteComparable = text => String(text || "").replace(/\s+/g, "");

function quoteBlocks(){
  return [...document.querySelectorAll("#pmHost .bn-block-content")];
}

function showRef(text){
  if(!text) return;
  state.referenceQuote = null;
  const selection = getSelection();
  const range = selection.rangeCount ? selection.getRangeAt(0) : null;
  const matchesSelection = range && inWorkspace(range.commonAncestorContainer) && quoteComparable(selection.toString()) === quoteComparable(text);
  let ids = matchesSelection ? quoteBlocks().filter(node=>range.intersectsNode(node)).map(node=>node.closest("[data-id]")?.dataset.id).filter(Boolean) : [];
  if(!ids.length && discussionQuote?.text === text && discussionQuote.noteUid === state.noteUid) ids = discussionQuote.ids;
  if(!ids.length){
    const matches = quoteBlocks().filter(node=>quoteComparable(node.textContent).includes(quoteComparable(text)));
    if(matches.length === 1) ids = [matches[0].closest("[data-id]")?.dataset.id].filter(Boolean);
  }
  discussionQuote = {text, noteUid:state.noteUid, ids:[...new Set(ids)]};
  state.selection = text;
  const refEl = $("#bRef");
  const refLabel = $("#bRefLabel");
  if(refLabel) refLabel.textContent = t("引用正文");
  $("#bRefText").textContent = text;
  if(refEl.classList.contains("show")){
    refEl.classList.remove("show");
    void refEl.offsetWidth;
  }
  refEl.classList.add("show");
  bInput.placeholder = t("就着这句说点什么，回车一起发送");
  fitPlaceholderHeight();
}

function hideRef(keepDiscussion = false){
  if(keepDiscussion !== true){
    $("#bRef").classList.remove("show");
    discussionQuote = null;
    clearTimeout(quoteFlashTimer);
    quoteHighlight.textContent = "";
  }
  state.selection = null;
  state.referenceQuote = null;
  bInput.placeholder = t("有半个想法，也可以说给我听");
  fitPlaceholderHeight();
}

function showSourceRef(source){
  hideRef();
  state.selection=source.text;state.referenceQuote=source;
  discussionQuote={text:source.text,noteUid:state.noteUid,source};
  const refLabel = $('#bRefLabel');
  if(refLabel) refLabel.textContent = t('引用资料');
  $('#bRefText').textContent=source.title+' · '+source.text;
  $('#bRef').classList.add('show');
  bInput.placeholder=t('就着这段原文，一起聊聊');fitPlaceholderHeight();
}

export function captureSelectionQuote(){
  const selection = getSelection();
  if(!selection || !selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if(!inWorkspace(range.commonAncestorContainer)) return null;
  const text = String(selection).trim();
  if(text.length < 2) return null;
  if(text.length > 2000) return { tooLong: true };
  const ids = quoteBlocks()
    .filter(node => range.intersectsNode(node))
    .map(node => node.closest('[data-id]')?.dataset.id)
    .filter(Boolean);
  return { text, ids: [...new Set(ids)], noteUid: state.noteUid, pageId: state.pageId };
}

function discussSelection(unclear){
    if(unclear && state.generating){ showToast(t("等这次回应结束，再一起聊这句。")); return; }
    if(unclear && bInput.value.trim()){ showToast(t("输入框里还有没发的话，先发送或留空，再聊这句。")); return; }
    selBtn.style.display = "none";
    // 显式确认引用，并在聊天框夺走焦点前捕获原选区的稳定块 ID。
    showRef(selRange);
    toggleBubble(true);
    if(unclear){
      bInput.value = "这里我还说不清。先陪我捋一下，不改正文。";
      send({readOnly:true});
    }
}

// Main-process menu only receives an opaque ticket, never note text. A ticket
// cannot survive a note/document/selection change while the native menu is open.
let menuSelection = null;
function captureDesktopSelection(x, y){
  menuSelection = null;
  const view = editorAdapter.getView();
  if(!view) return null;
  const editorRect=view.dom.getBoundingClientRect();
  if(x<editorRect.left||x>editorRect.right||y<editorRect.top||y>editorRect.bottom) return null;
  const {from,to,empty} = view.state.selection;
  const text = editorAdapter.getPM().pmSelectionText(view).trim();
  if(empty || text.length < 2 || text.length > 2000) return null;
  const token = createClientId();
  menuSelection = {token,view,from,to,text,noteUid:state.noteUid,scope:workspaceScope.capture({revision:true})};
  return token;
}
function runDesktopSelection(token, action){
  const snapshot = menuSelection;
  menuSelection = null;
  if(!snapshot || snapshot.token !== token || !['chat','unclear'].includes(action))return;
  const view=editorAdapter.getView();
  if(view!==snapshot.view || !snapshot.scope.current() || state.noteUid!==snapshot.noteUid ||
    view.state.selection.from!==snapshot.from || view.state.selection.to!==snapshot.to ||
    editorAdapter.getPM().pmSelectionText(view).trim()!==snapshot.text){
    showToast(t('选区已变化，请重新选择。'));return;
  }
  selRange=snapshot.text;selNoteUid=snapshot.noteUid;
  view.focus();
  discussSelection(action==='unclear');
}

export function bindSelection(){
  const history=document.createElement('button');
  history.id='selHistoryBtn';
  history.type='button';
  history.dataset.i18n='看这段的变化';
  history.textContent=t('看这段的变化');
  selBtn.append(history);
  if(window.alongsideDesktop?.selectionMenu){
    window.__alongsideSelectionMenu = {capture:captureDesktopSelection,run:runDesktopSelection};
  }
  const hideActions = () => { selBtn.style.display = 'none'; };
  window.addEventListener('resize', hideActions);
  document.addEventListener("selectionchange", ()=>{
    clearTimeout(document._selT);   // 防抖：拖选期间事件密集，先清旧定时器再排新的
    document._selT = setTimeout(()=>{
      const sel = getSelection();
      // PM 模式：选区来自 ProseMirror
      if(editorAdapter.getView() && editorAdapter.getView().hasFocus()){
        const PM = editorAdapter.getPM();
        const text = PM.pmSelectionText(editorAdapter.getView()).trim();
        const { from, to, empty } = editorAdapter.getView().state.selection;
        if(empty || text.length < 2 || text.length > 2000){
          selBtn.style.display = "none";
          return;
        }
        selRange = text;
        selNoteUid = state.noteUid;
        const coords = editorAdapter.getView().coordsAtPos(from);
        placeSelectionActions({...coords, bottom:editorAdapter.getView().coordsAtPos(to).bottom});
        return;
      }
      if(!sel.rangeCount){ selBtn.style.display = "none"; return; }
      const range = sel.getRangeAt(0);
      if(!inWorkspace(range.commonAncestorContainer)){
        // 焦点去了气泡等地：只隐藏候选入口，不改显式确认的引用。
        selBtn.style.display = "none";
        return;
      }
      const text = sel.toString().trim();
      // 拖选进行中（鼠标未松开）：不弹按钮、不动 placeholder，避免拉长选区时按钮反复闪烁
      if(state.dragSelecting){
        selBtn.style.display = "none";
        return;
      }
      // 上限 2000：允许选中一整节/长段（如整块「参考信息」），之前 400 会把整节选中拒之门外
      if(sel.isCollapsed || text.length < 2 || text.length > 2000){
        selBtn.style.display = "none";
        return;
      }
      selRange = text;
      selNoteUid = state.noteUid;
      const rect = range.getBoundingClientRect();
      placeSelectionActions(rect);
    }, 120);
  });
  /* 拖选状态追踪 + 自绘自动滚动：Firefox 对 overflow 容器的原生拖选自动滚动又慢又卡，
     自己用 rAF 匀速滚动，跨浏览器一致（靠近视口顶/底 64px 内触发，越靠近越快） */
  state._dragScroll = { raf: 0, vy: 0 };
  document.addEventListener("mousemove", dragAutoScrollUpdate);
  document.addEventListener("mouseup", ()=>{ state._dragScroll.vy = 0; });
  document.addEventListener("mouseup", ()=>{
    if(!state.dragSelecting) return;
    state.dragSelecting = false;
    // 松开后立即走一次判定，让按钮在拖选结束后正常出现（不等下一次 selectionchange）
    clearTimeout(document._selT);
    document._selT = setTimeout(()=>{
      const sel = getSelection();
      if(!sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      if(!inWorkspace(range.commonAncestorContainer)) return;
      const text = sel.toString().trim();
      if(sel.isCollapsed || text.length < 2 || text.length > 2000) return;
      selRange = text;
      selNoteUid = state.noteUid;
      const rect = range.getBoundingClientRect();
      placeSelectionActions(rect);
    }, 60);
  });
  document.addEventListener("scroll", ()=>{
    if(selBtn.style.display==='none')return;
    if(performance.now()-selPlacedAt>=350){hideActions();return;}
    // Grace protects late selection scrolling, not stale screen coordinates.
    const placedAt=selPlacedAt, view=editorAdapter.getView();
    let rect;
    if(view?.hasFocus()&&!view.state.selection.empty){
      const {from,to}=view.state.selection;
      rect={...view.coordsAtPos(from),bottom:view.coordsAtPos(to).bottom};
    }else{
      const sel=getSelection();
      if(!sel?.rangeCount||sel.isCollapsed||!inWorkspace(sel.getRangeAt(0).commonAncestorContainer)){hideActions();return;}
      rect=sel.getRangeAt(0).getBoundingClientRect();
    }
    const clip=document.querySelector('.page')?.getBoundingClientRect();
    if(!clip||rect.bottom<=Math.max(0,clip.top)||rect.top>=Math.min(innerHeight,clip.bottom)||rect.right<=clip.left||rect.left>=clip.right){hideActions();return;}
    placeSelectionActions(rect);
    selPlacedAt=placedAt; // Do not extend grace on every scroll event.
  }, true);
  selBtn.addEventListener("mousedown", e => e.preventDefault());
  // 点击入口时保留正文选区
  selBtn.addEventListener("click", e=>{
    // A visible action can outlive its 120ms debounced candidate. Explicit
    // discussion must use the selection at click time, not the previous one.
    if(editorAdapter.getView()?.hasFocus() && !editorAdapter.getView().state.selection.empty){
      const current=editorAdapter.getPM().pmSelectionText(editorAdapter.getView()).trim();
      if(current.length>=2 && current.length<=2000){selRange=current;selNoteUid=state.noteUid;}
      else return;
    }
    if(!selRange || selNoteUid !== state.noteUid) return;
    if(e.target.closest('#selHistoryBtn')){
      hideActions();
      const view=editorAdapter.getView(), id=currentParagraphId();
      if(!id || view.state.selection.empty || editorAdapter.getPM().pmSelectionText(view).trim()!==selRange)
        return showToast(t('选区已变化，请重新选择。'));
      openRevisionHistory(id);
      return;
    }
    discussSelection(!!e.target.closest("#selUnclearBtn"));
  });
  quoteHighlight.id = "discussionHighlight";
  document.head.appendChild(quoteHighlight);
  /* 引用条与占位文案随状态变化，语言切换时按当前状态重写 */
  document.addEventListener('alongside:locale', ()=>{
    if($('#bRef').classList.contains('show')){
      const refLabel = $('#bRefLabel');
      if(refLabel) refLabel.textContent = discussionQuote?.source ? t('引用资料') : t('引用正文');
      bInput.placeholder = discussionQuote?.source ? t('就着这段原文，一起聊聊') : t('就着这句说点什么，回车一起发送');
    } else bInput.placeholder = t('有半个想法，也可以说给我听');
    fitPlaceholderHeight();
  });
  $("#bRefX").addEventListener("click", hideRef);
  $("#bRefText").addEventListener("click", ()=>{
    if(bubble.ownerDocument!==document)window.focus();
    const ref = discussionQuote;
    if(!ref || ref.noteUid !== state.noteUid){ hideRef(); return; }
    if(ref.source){
      openReference(ref.source.id,ref.source.chapter,ref.source.block).catch(e=>showToast(e.message));return;
    }
    const blocks = quoteBlocks();
    const targets = ref.ids.map(id=>blocks.find(node=>node.closest("[data-id]")?.dataset.id === id));
    if(!targets.length || targets.some(node=>!node) || !quoteComparable(targets.map(node=>node.textContent).join("\n")).includes(quoteComparable(ref.text))){
      showToast(t("这段原文已改动或无法定位，请重新选择。")); return;
    }
    targets[0].scrollIntoView({behavior:matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block:"center"});
    // 用宿主样式高亮，不改编辑器 DOM，避免被 ProseMirror 识别为正文变动。
    clearTimeout(quoteFlashTimer);
    quoteHighlight.textContent = ref.ids.map(id=>'#pmHost [data-id="'+CSS.escape(id)+'"] > .bn-block-content').join(",")
      + "{background:var(--accent-soft) !important;outline:2px solid var(--accent-line);outline-offset:3px;}";
    quoteFlashTimer = setTimeout(()=>quoteHighlight.textContent = "", 1400);
  });
}

export { bindDragSelecting, findParaByQuote, hideRef, showRef, showSourceRef };

export function clearSelectionRange(){ selRange = null; }

// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get discussionQuote(){ return discussionQuote; },
  get quoteBlocks(){ return quoteBlocks; },
});
