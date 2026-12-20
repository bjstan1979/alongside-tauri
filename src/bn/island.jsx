import { exportProse } from './prose-export.js';
import { indexBlocks, siblingRange } from '../workspace-blocks.js';
import { getTiptapEditor, getProseMirrorView, destroyBlockNoteEditor } from "./bn-adapter.js";
import { MOBILE_SELECTION_QUERY, usesNativeTouchSelection } from '../selection-platform.js';
/* BlockNote 编辑器岛：React 只活在 #pmHost 内，气泡/桥接/会话层保持原生。
   对外维持 window.__alongsidePM 契约（旧主文件渐进迁移），同时暴露 window.__alongsideBN（AI Block Protocol）。 */
import { createRoot } from "react-dom/client";
import React, { useEffect, useRef, useState } from "react";
import { useCreateBlockNote, SuggestionMenuController, FormattingToolbarController, SideMenuController, getDefaultReactSlashMenuItems } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import { BlockNoteEditor } from "@blocknote/core";
import { TrailingNodeExtension } from "@blocknote/core/extensions";
import Persistence from '../../alongside-core.js';
import { toggleList } from './list-format.js';
import { markdownToBlockNoteHTML } from "./md-import.js";
import "@blocknote/core/fonts/inter.css";
import "@blocknote/core/style.css";   /* BN 调色板：data-style-type 颜色/高亮的视觉规则（缺它高亮无色） */
import "@blocknote/mantine/style.css";
import "./ui-overrides.css";            /* 正文排版 + 行内荧光笔加深 + 显式光标兜底（须在 core/mantine 样式之后导入） */
import * as AIProtocol from "./ai-protocol.js";
import { alongsideSchema, getAlongsideSlashMenuItems, blockSourceText } from "./advanced-blocks.js";
import { exportBlocksToDocxBlob, exportPagesToDocxBlob } from "./docx-export.js";
import { similarIdHint } from "./block-id-hint.js";
import { installDragMenuBoundarySense } from "./drag-menu-boundary.js";
import { cellText, htmlTableRows, rowsFromTsv, rowsFromMarkdownTable } from "./core/table-paste.js";
import { editGuardKey, editGuardPlugin } from "./core/edit-guard-plugin.js";
import { proposalHighlightKey, proposalHighlightPlugin } from "./core/proposal-highlight-plugin.js";
import { focusKey, focusPlugin } from "./core/focus-plugin.js";
import { Fragment, Slice } from "prosemirror-model";
import { findKey, findPlugin, findMatchesInDoc, codeCopyKey, codeCopyPlugin } from "./core/find-plugin.js";
import { mathKey, mathPlugin } from "./core/math-plugin.js";
import { anchorPluginKey, anchorPlugin, blockIdAtPos, findBlockDeep } from "./core/anchor-plugin.js";
import { normalizeLegacyHTML, htmlToBlocks, blockToPlainText } from "./core/html-normalize.js";

/* ---------- 兼容层状态 ---------- */
const ctx = {
  editor: null,          // BlockNote editor 实例（创建即有，view 挂载后才可访问 PM 层）
  host: null,
  lockHint: null,        // Owned sibling node; panel layout may reorder siblings.
  callbacks: {},
  pendingHtml: null,
  pendingDocument: null,
  settled: false,        // 播种完成且视图挂载：此后 onChange 才向主文件发事务回调
  settleWaiters: [],     // 等待播种/全量替换真正落地的 settle 队列（settle() 用）
  settleError: null,
  focusOn: false,        // 专注模式
  root: null,            // React root（硬重挂复用）
  shell: null,
  remountCounter: 0,
  anchors: { a: null, b: null },   // 锚点：{ 块id, 精确文本位置 }｜null——徽章落在点击处（posAtCoords），随编辑经 mapping 保位
  collapsedHeadings: new Set(),    // 正文章节折叠，仅视图状态，不进入正文文档
  ctrlDown: false,
  ctrlAtDown: false,
};

/* 播种/替换落地完成：记录撤销基线并唤醒所有 settle() 等待者 */
function markSettled(){
  ctx.settled = true;
  ctx.settleError = null;
  try{ ctx.lastDocJson=JSON.stringify(ctx.editor.document); }catch{}
  undoBaseline = historyDepths() || { done: 0, undone: 0 };
  const waiters = ctx.settleWaiters.splice(0);
  waiters.forEach(({ resolve }) => { try{ resolve(true); }catch(e){} });
}
function markSettleFailed(error){
  const failure = error instanceof Error ? error : new Error(String(error || "编辑器载入失败"));
  ctx.settled = false;
  ctx.settleError = failure;
  const waiters = ctx.settleWaiters.splice(0);
  waiters.forEach(({ reject }) => { try{ reject(failure); }catch(e){} });
  console.error("[BN] 编辑器播种失败:", failure.message);
}

/* 撤销栈基线：全量替换（播种/切笔记/撤销恢复）后记录 history 深度，
   undo 深度回到基线以下即拒绝（对齐旧内核 resetHistory：跨文档不穿越） */
function historyDepths(){
  try{
    const v = viewOf(ctx.editor);
    if(!v) return null;
    const hist = v.state.plugins.find(p => p.key && p.key.startsWith("history"));
    if(!hist) return null;
    const st = hist.getState(v.state);
    if(!st || !st.done) return null;
    return { done: st.done.eventCount || 0, undone: st.undone ? (st.undone.eventCount || 0) : 0 };
  }catch(e){ return null; }
}
let undoBaseline = { done: 0, undone: 0 };

/* 专注模式：PM decoration 实现（与旧内核 focusPlugin 同构）。
   React 重渲染会重置块 DOM className，DOM 手涂会被清——decoration 由 PM 渲染层管理，稳定。 */
import { AllSelection, Plugin, PluginKey, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { addRowAfter } from "prosemirror-tables";
import { closeHistory } from "prosemirror-history";

const collapseKey = new PluginKey("alongsideHeadingCollapse");

function flattenedBlocks(blocks, out = []){
  for(const block of blocks || []){
    out.push(block);
    flattenedBlocks(block.children, out);
  }
  return out;
}

/* 计算 heading 以下的可见区间。折叠只影响 DOM decoration，BlockNote 文档和 AI 快照保持完整。 */
function collapsedBlockIds(blocks, collapsed){
  const flat = flattenedBlocks(blocks);
  const hidden = new Set();
  for(let i = 0; i < flat.length; i++){
    const heading = flat[i];
    if(heading.type !== "heading" || !collapsed.has(heading.id)) continue;
    const level = Number(heading.props?.level) || 1;
    for(let j = i + 1; j < flat.length; j++){
      const next = flat[j];
      if(next.type === "heading" && (Number(next.props?.level) || 1) <= level) break;
      hidden.add(next.id);
    }
  }
  return hidden;
}

function foldBlocksFromDoc(doc){
  const blocks=[];
  doc.descendants(node=>{
    if(node.type.name === "blockContainer"){
      blocks.push({id:node.attrs.id,type:node.firstChild?.type.name,props:{level:node.firstChild?.attrs.level}});
    }
  });
  return blocks;
}

function toggleCollapsedHeading(view, id){
  const current = collapseKey.getState(view.state);
  const ids = new Set(current?.ids || []);
  if(ids.has(id)) ids.delete(id); else ids.add(id);
  let tr=view.state.tr;
  const hidden=collapsedBlockIds(foldBlocksFromDoc(view.state.doc),ids);
  let cursorId=null;
  for(let d=view.state.selection.$from.depth;d>0;d--){
    const node=view.state.selection.$from.node(d);
    if(node.type.name==='blockContainer'){cursorId=node.attrs.id;break;}
  }
  if(hidden.has(cursorId)) view.state.doc.descendants((node,pos)=>{
    if(node.type.name==='blockContainer' && node.attrs.id===id)
      tr=tr.setSelection(TextSelection.near(view.state.doc.resolve(pos+2)));
  });
  view.dispatch(tr.setMeta(collapseKey, { ids: [...ids] }).setMeta("addToHistory", false));
  try{ window.dispatchEvent(new CustomEvent("alongside:heading-fold-change", { detail: { ids: [...ids] } })); }catch{}
}

const collapsePlugin = new Plugin({
  key: collapseKey,
  state: {
    init: () => ({ ids: new Set(), hidden: new Set() }),
    apply(tr, value){
      const meta = tr.getMeta(collapseKey);
      if(meta !== undefined){
        const ids = new Set(meta.ids || []);
        return { ids, hidden: collapsedBlockIds(foldBlocksFromDoc(tr.doc), ids) };
      }
      if(tr.docChanged) return { ids:value.ids, hidden:collapsedBlockIds(foldBlocksFromDoc(tr.doc), value.ids) };
      return value;
    },
  },
  appendTransaction(transactions, oldState, newState){
    if(!transactions.some(tr => tr.selectionSet)) return null;
    const value = collapseKey.getState(newState);
    if(!value?.hidden?.size) return null;
    let blockId = null;
    for(let d = newState.selection.$from.depth; d > 0; d--){
      const id = newState.selection.$from.node(d).attrs?.id;
      if(id){ blockId = id; break; }
    }
    if(!blockId || !value.hidden.has(blockId)) return null;
    const flat = foldBlocksFromDoc(newState.doc);
    const ids = new Set(value.ids);
    for(const id of value.ids){
      if(collapsedBlockIds(flat,new Set([id])).has(blockId)) ids.delete(id);
    }
    return newState.tr.setMeta(collapseKey, { ids }).setMeta("addToHistory", false);
  },
  view(){
    return { update(view, previous){
      const before=collapseKey.getState(previous), after=collapseKey.getState(view.state);
      if(!ctx.settled || !before || !after || [...before.ids].join('\n') === [...after.ids].join('\n')) return;
      ctx.collapsedHeadings=new Set(after.ids);
      // Only selection-driven expansion needs reverse sync; host-set folds are already persisted.
      if([...before.ids].some(id=>!after.ids.has(id)))
        queueMicrotask(()=>{
          if(viewOf(ctx.editor) === view && collapseKey.getState(view.state) === after)
            window.dispatchEvent(new CustomEvent('alongside:heading-fold-change',{detail:{ids:[...after.ids]}}));
        });
    } };
  },
  props: {
    decorations(state){
      const value = collapseKey.getState(state) || { ids: new Set(), hidden: new Set() };
      const decorations = [];
      const foldedBlocks = foldBlocksFromDoc(state.doc);
      const hidden = collapsedBlockIds(foldedBlocks, value.ids);
      const firstBlockId = foldedBlocks[0]?.id;
      state.doc.descendants((node, pos) => {
        if(node.type.name === "blockContainer" && hidden.has(node.attrs?.id))
          decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "alongside-heading-hidden" }));
        if(node.type.name === "heading"){
          const $pos = state.doc.resolve(pos);
          let blockId = null;
          for(let d = $pos.depth; d > 0; d--){
            const ancestor = $pos.node(d);
            if(ancestor.type.name === "blockContainer"){ blockId = ancestor.attrs?.id; break; }
          }
          if(!blockId || blockId === firstBlockId) return;
          const button = document.createElement("button");
          button.type = "button";
          button.className = "alongside-heading-toggle";
          button.contentEditable = "false";
          button.dataset.headingId = blockId;
          button.setAttribute("aria-expanded", String(!value.ids.has(blockId)));
          button.setAttribute("aria-label", value.ids.has(blockId) ? "展开章节" : "折叠章节");
          button.textContent = value.ids.has(blockId) ? "▸" : "▾";
          button.addEventListener("mousedown", event => event.preventDefault());
          button.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); toggleCollapsedHeading(viewOf(ctx.editor), blockId); });
          decorations.push(Decoration.widget(pos + 1, button, { side: -1, key: "heading-toggle:" + blockId + ":" + (value.ids.has(blockId) ? "closed" : "open"), stopEvent: () => true }));
        }
      });
      return DecorationSet.create(state.doc, decorations);
    },
  },
});

/* 光标/开关变化 → dispatch meta 更新 decoration（无 doc 变化，不进撤销栈） */
function refreshFocusDecorations(){
  if(!ctx.editor) return;
  const view = getProseMirrorView(ctx.editor);
  if(!view || !view.state) return;
  let curId = null;
  try{ curId = ctx.editor.getTextCursorPosition().block.id; }catch(e){}
  const mode = ctx.focusMode || "paragraph";
  const prev = focusKey.getState(view.state) || {};
  if(prev.on === !!ctx.focusOn && prev.curId === curId && prev.mode === mode) return;
  view.dispatch(view.state.tr.setMeta(focusKey, { on: !!ctx.focusOn, mode, curId }).setMeta("addToHistory", false));
}

/* ---------- 锚点（块 id 引用版）---------- */
/* 锚点徽章：PM decoration widget（React 抹不掉；与专注模式同构） */
/* 提案期编辑守卫：宿主经 window.__alongsideEditGuard 暴露 {allowedIds:Set, active:true}。
   提案期间只放行"涉及块"内的编辑事务（含其子内容），其余事务整体拒绝——
   避免"预览期用户改了别处"导致提案与应用边界混乱（用户需求：只允许改提案涉及的部分）。 */
/* 锚点唯一写入口：先 dispatch 插件态（真相源），ctx 只作镜像同步 */
function setAnchors(a, b){
  const tt = getTiptapEditor(ctx.editor);
  if(tt && tt.view){
    try{ tt.view.dispatch(tt.view.state.tr.setMeta(anchorPluginKey, { a: a || null, b: b || null }).setMeta("addToHistory", false)); }catch(e){}
  }
  ctx.anchors.a = a || null;
  ctx.anchors.b = b || null;
  anchorsChanged();
  refreshAnchorBadges();
}
function refreshAnchorBadges(){
  if(!ctx.editor) return;
  const tt = getTiptapEditor(ctx.editor);
  if(!tt || !tt.view) return;
  const prev = anchorPluginKey.getState(tt.view.state) || {};
  const sameAnchor = (x, y) => !x === !y && (!x || (x.id === y.id && x.pos === y.pos));
  if(sameAnchor(prev.a, ctx.anchors.a) && sameAnchor(prev.b, ctx.anchors.b)) return;
  tt.view.dispatch(tt.view.state.tr.setMeta(anchorPluginKey, { a: ctx.anchors.a, b: ctx.anchors.b }).setMeta("addToHistory", false));
}
function anchorsChanged(){
  try{ window.__alongsidePM && window.__alongsidePM.pmGetAnchors && ctx.callbacks.onAnchorsChanged && ctx.callbacks.onAnchorsChanged(window.__alongsidePM.pmGetAnchors()); }catch(e){}
}
/* 锚点维护：插件态为唯一真相——先把经 mapping 重解析的 {id,pos} 回灌 ctx（否则打字后
   ctx 持旧 id，取消判定永不匹配），再清已删宿主块的锚 + 刷新徽章 */
function ensureAnchorBadges(){
  if(!ctx.editor) return;
  const tt = getTiptapEditor(ctx.editor);
  if(tt && tt.view){
    const live = anchorPluginKey.getState(tt.view.state) || {};
    let drifted = false;
    ["a", "b"].forEach(which => {
      const cur = ctx.anchors[which], now = live[which] || null;
      const same = !cur === !now && (!cur || (cur.id === now.id && cur.pos === now.pos));
      if(!same){ ctx.anchors[which] = now; drifted = true; }
    });
    if(drifted) anchorsChanged();
  }
  let dirty = false;
  ["a", "b"].forEach(which => {
    const id = ctx.anchors[which] && ctx.anchors[which].id;
    if(id && !findBlockDeep(ctx.editor.document, b => b.id === id)){ ctx.anchors[which] = null; dirty = true; }
  });
  if(dirty) anchorsChanged();
  refreshAnchorBadges();
}
/* Ctrl+点击下锚：capture click，光标落点块。点中已有徽章 → 取消该锚。 */
function bindAnchorEvents(){
  if(bindAnchorEvents.done) return;
  bindAnchorEvents.done = true;
  document.addEventListener("keydown", e => { ctx.ctrlDown = !!(e.ctrlKey || e.metaKey); }, true);
  document.addEventListener("keyup", e => { ctx.ctrlDown = !!(e.ctrlKey || e.metaKey); }, true);
  const clearModifierState = () => { ctx.ctrlDown = false; ctx.ctrlAtDown = false; };
  window.addEventListener("blur", clearModifierState, true);
  document.addEventListener("visibilitychange", clearModifierState, true);
  /* mousedown 时刻的 Ctrl 留档：keyup 若抢在 mouseup 前到达（输入事件乱序），
     click 的 ctrlKey 已失真——以按下时刻兜底 */
  /* 徽章取消在 mousedown 处理（click 版实测两种失灵）：① 编辑打字后 Firefox 对
     widget 元素只派发 mousedown/mouseup、不派发 click（元素同一性已验证非重渲染所致），
     挂在 click 上的取消逻辑根本收不到事件；② 无 Ctrl 纯点击徽章也应取消（点击锚点=
     取消是基本语义），而 click 处理器入口的 Ctrl 门槛会先把纯点击挡掉。
     另：纯按下（潜在选区手势）时 Firefox 把 user-select:none 徽章的 mousedown
     目标重定到可选中的段落上——徽章判定必须加坐标层 elementFromPoint 兜底 */
  const badgeFromEvent = e => {
    if(!(e.target instanceof Element)) return null;
    const hit = e.target.closest(".anchor-badge");
    if(hit) return hit;
    try{
      const top = document.elementFromPoint(e.clientX, e.clientY);
      return top instanceof Element ? top.closest(".anchor-badge") : null;
    }catch(e9){ return null; }
  };
  document.addEventListener("mousedown", e => {
    ctx.ctrlAtDown = !!(e.ctrlKey || e.metaKey);
    if(!ctx.host || !(e.target instanceof Element) || !ctx.host.contains(e.target)) return;
    const badge = badgeFromEvent(e);
    /* 非徽章 mousedown：清守卫——手势隔离（取消手势的 click 被吞后，
       新手势的下锚不受影响；不用时间/距离窗口，快速二次点击也不会误吞） */
    if(!badge){
      ctx.badgeCancelGuard = null;
      /* Ctrl+按下即抑制原生选区变化：Linux Firefox Ctrl+点击=选词，留下的非空选区
         会弹出 BN 格式化工具栏盖住徽章（点击被工具栏吃掉，即“取消不了”现象之一）；
         下锚是 UI 手势，不应动光标/选区 */
      if(e.ctrlKey || e.metaKey) e.preventDefault();
      return;
    }
    /* 先回灌插件态（与 click 处理器同源）：编辑后块 id/位置可能已映射变化 */
    try{
      const tt = getTiptapEditor(ctx.editor);
      if(tt && tt.view){
        const live = anchorPluginKey.getState(tt.view.state) || {};
        ctx.anchors.a = live.a || null;
        ctx.anchors.b = live.b || null;
      }
    }catch(e0){}
    const which = badge.getAttribute("data-anchor-which");
    setAnchors(which === "a" ? null : ctx.anchors.a, which === "b" ? null : ctx.anchors.b);
    /* 吞掉本手势的 click：徽章移除后 click 可能落到下方文本，Ctrl 按住会被当成重新下锚；
       下一个非徽章 mousedown 会清除本守卫（见上） */
    ctx.badgeCancelGuard = { t: Date.now() };
    e.preventDefault();
    e.stopPropagation();
  }, true);
  document.addEventListener("click", e => {
    if(!(ctx.ctrlDown || ctx.ctrlAtDown || e.ctrlKey || e.metaKey)) return;
    /* 徽章取消已在 mousedown 完成：取消手势的 click 一律吞掉，防“取消即重下”
       （Firefox 编辑后对 widget 不派发 click 时，守卫由下一次 mousedown 清除） */
    const g = ctx.badgeCancelGuard;
    if(g){
      ctx.badgeCancelGuard = null;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if(!ctx.host || !(e.target instanceof Element) || !ctx.host.contains(e.target)) return;
    const badge = badgeFromEvent(e);
    if(badge){
      const which = badge.getAttribute("data-anchor-which");
      setAnchors(which === "a" ? null : ctx.anchors.a, which === "b" ? null : ctx.anchors.b);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    try{
      const editor = ctx.editor;
      const tt = getTiptapEditor(editor);
      /* 先回灌插件态：编辑/打字后块 id 可能被重解析，判定必须用最新值 */
      {
        const live = anchorPluginKey.getState(tt.view.state) || {};
        ["a", "b"].forEach(w => { ctx.anchors[w] = live[w] || null; });
      }
      /* 块判定以 DOM 为准（BN 块节点原生带 data-id）——posAtCoords 在自定义块/表格/
         视口边缘可能解析失败或漂移；DOM closest 永远指向用户眼中所点的块 */
      const idEl = e.target.closest("[data-id]");
      const domBid = idEl && idEl.getAttribute("data-id");
      /* 精确落点：posAtCoords 取点击处文档位置（点在哪个字锚就下在那里）；
         逐级兜底：光标位置 → DOM 块在文档中的起点 */
      let pos = null;
      try{
        const hit = tt.view.posAtCoords({ left: e.clientX, top: e.clientY });
        if(hit && hit.pos != null) pos = hit.pos;
      }catch(e2){}
      if(pos == null){ try{ pos = tt.view.state.selection.from; }catch(e3){} }
      let bid = null;
      try{ bid = blockIdAtPos(tt.view.state.doc, pos); }catch(e4){}
      bid = domBid || bid;
      if(!bid){ try{ bid = editor.getTextCursorPosition().block.id; }catch(e5){} }
      if(!bid) return;   // 块解析不出：无从下锚/取消（位置缺失可由徽章渲染端兜底）
      if(pos == null){
        /* 位置彻底取不到：锚在 DOM 块的文档起点——保证功能可用，牺牲落点精度 */
        try{
          tt.view.state.doc.descendants((node, nodePos) => {
            if(pos == null && node.type.name === "blockContainer" && node.attrs && node.attrs.id === bid)
              pos = nodePos + 1;
          });
        }catch(e6){}
        if(pos == null) return;
      }
      const anchorVal = { id: bid, pos };
      /* 位置级语义（与位置级徽章一致）：同位（同块且位置相近）再点 = 取消该锚；
         异位（哪怕同一块——表格内换格、段内换句）= 新锚位：a 空填 a，b 空填 b，
         两锚都在 = 替换 b（最新指向优先）。取消的精确入口是点徽章。
         按块判定的旧语义在表格里表现混乱：整表一个块 id，换格点击被当成
         "再点已下锚的块"而误取消——用户实测报告的"锚点跳来跳去"根因 */
      const NEAR = 3;
      const hitAt = an => an && an.id === bid && Math.abs(pos - an.pos) <= NEAR;
      let na = ctx.anchors.a, nb = ctx.anchors.b;
      if(hitAt(na)) na = null;
      else if(hitAt(nb)) nb = null;
      else if(!na) na = anchorVal;
      else if(!nb) nb = anchorVal;
      else nb = anchorVal;
      setAnchors(na, nb);
      /* mousedown 已 preventDefault 抑制选区/聚焦（防选词工具栏盖徽章）：补聚焦，
         保证“下锚后继续打字”不断流（focus 只恢复旧选区，不移动光标） */
      try{ tt.view.focus(); }catch(e8){}
    }catch(err){
      /* 静默吞错曾让"取消不了"无从排查——至少留控制台痕迹 */
      try{ console.warn("[锚点] Ctrl+点击处理失败:", err && (err.stack || err)); }catch(e7){}
    }
  }, true);
}

/* 专注模式事件源：selectionchange（光标移动）与 host 点击（聚焦）时刷新 decoration */
function bindFocusEvents(){
  if(bindFocusEvents.done) return;
  bindFocusEvents.done = true;
  document.addEventListener("selectionchange", () => {
    if(ctx.focusOn) refreshFocusDecorations();
  });
  document.addEventListener("click", e => {
    if(ctx.focusOn && ctx.host && ctx.host.contains(e.target)) setTimeout(refreshFocusDecorations, 30);
  }, true);
}

let focusStyleInjected = false;
function injectFocusStyle(){
  if(focusStyleInjected) return;
  focusStyleInjected = true;
  const st = document.createElement("style");
  st.textContent = ".focus-dim{opacity:.35;transition:opacity .2s}";
  document.head.appendChild(st);
}

function withEditor(fn, fallback){
  if(ctx.editor) return fn(ctx.editor);
  return fallback;
}
/* Validate against the real schema before unmounting a working editor. Never
   accept a "valid" JSON snapshot that the editor would silently normalize away. */
function validateDocument(value){
  const doc = Persistence.document(value);
  if(!doc) return null;
  const probe = BlockNoteEditor.create({schema:alongsideSchema, initialContent:doc.blocks});
  try{
    if(!Persistence.equal(JSON.parse(JSON.stringify(probe.document)), doc.blocks))
      throw new Error('文档结构与当前编辑器不兼容，请更新编辑器后重试');
    return doc;
  }finally{ destroyBlockNoteEditor(probe); }
}

/* ---------- 对外 API：window.__alongsidePM 兼容面 ---------- */
/* BlockNote 0.58+ 的 blocksToMarkdownLossy 会把 [[标题]] 转义成 \[\[标题\]\]；
   仅在非围栏代码块、非行内代码片段中还原成对转义，保留手写转义与代码原样。 */
const unescapeWikiLinks = md => {
  const src = String(md || "");
  const parts = [];
  let buf = [], fenced = null;
  const flush = isCode => {
    if (!buf.length) return;
    const text = buf.join("\n");
    buf = [];
    parts.push(isCode ? text : text.replace(/(?<!\\)(`+)([\s\S]*?)(?<!\\)\1|(?<!\\)\\\[\\\[([^\]\n]+?)\\\]\\\]/g, (m, tick, _code, inner) => {
      if (tick) return m;
      return "[[" + inner.replace(/\\\|/g, "|") + "]]";
    }));
  };
  for (const line of src.split("\n")) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fenced) { flush(false); fenced = f[1]; buf.push(line); }
      else if (f[1][0] === fenced[0] && f[1].length >= fenced.length) { buf.push(line); flush(true); fenced = null; }
      else buf.push(line);
    } else buf.push(line);
  }
  flush(!!fenced);
  return parts.join("\n");
};

const api = {
  /* 启动：同步返回 shell；BN 异步挂载完成后回放种子内容并开始回调 */
  createPMEditor(host, seedHtml, { onTransaction, onReplaced, document: seedDocument } = {}){
    seedDocument = validateDocument(seedDocument);
    ctx.host = host;
    ctx.callbacks.onTransaction = onTransaction;
    ctx.callbacks.onReplaced = onReplaced || null;
    ctx.pendingHtml = seedHtml || null;
    ctx.pendingDocument = seedDocument || null;
    ctx.settled = false;
    ctx.settleError = null;
    ctx.root = createRoot(host);
    /* 锁定提示条在挂载期预创建（host 的**后续兄弟**——React root 容器内手动子节点
       会被 reconcile 清掉，2026-10-08 controls 实测）。setWorkspaceLocked 只 toggle
       hidden/textContent，同步路径零 DOM 增删。 */
    const lockHint=document.createElement('div');
    lockHint.className='workspace-lock-hint'; lockHint.hidden=true;
    ctx.lockHint?.remove();
    ctx.lockHint=lockHint;
    host.after(lockHint);
    const shell = makeShell();
    ctx.shell = shell;
    ctx.root.render(React.createElement(EditorIsland, { shell }));
    return shell;
  },
  /* 生成中锁定（2026-10-08 用户反馈）：agent 回应期间锁正文编辑，防误动中断生成。
     BN 的 isEditable 只锁 UI 输入，内部 API（applyWorkspaceOps/setEditorHTML 等
     agent 写回通道）不受影响——锁定与工具写回可安全并存。 */
  setWorkspaceLocked: (locked, hintText) => {
    ctx.locked=!!locked;
    withEditor(e => { try{ e.isEditable=!ctx.locked; }catch(err){ console.error("[BN] isEditable 设置失败:",err.message); } });
    const host=ctx.host;
    if(host){
      host.classList.toggle('workspace-locked',ctx.locked);
      /* 提示条在挂载期预创建（createPMEditor），这里只 toggle hidden/textContent——
         beginGenerating 同步路径零 DOM 增删（antigravity 回归 beautify 场景教训：
         锁路径抢注入型测试的"第一次 createElement"会改变异常传播、消息翻倍）。 */
      // backlinks/pageInsights may be inserted between host and its hint.
      // Keep ownership, not adjacency, as the identity of the precreated node.
      const hint=ctx.lockHint;
      if(hint){ hint.hidden=!locked; if(locked)hint.textContent=hintText||''; }
    }
    return true;
  },
  isWorkspaceLocked: () => !!ctx.locked,
  /* 编辑器实例只读暴露（诊断/回归探针用；调用方不得缓存——重挂后实例更换） */
  get editor(){ return ctx.editor || null; },
  /* 全量替换：硬重挂编辑器岛（新文档新撤销栈，等价旧内核 resetHistory；主文件 setEditorHTML/切笔记/撤销共用）。
     同步返回 true，落地异步；落地后回调 onReplaced(原始 html) 供主文件更新种子与修订。 */
  setEditorHTML: (html) => {
    if(!ctx.root || !ctx.shell) return false;
    ctx.pendingHtml = html == null ? "" : String(html);
    ctx.pendingDocument = null;
    ctx.settled = false;
    ctx.settleError = null;
    ctx.remountCounter++;
    ctx.root.render(React.createElement(EditorIsland, { key: "bn-" + ctx.remountCounter, shell: ctx.shell }));
    return true;
  },
  setDocument: (doc) => {
    if(!ctx.root || !ctx.shell) return false;
    ctx.pendingDocument = validateDocument(doc);
    ctx.pendingHtml = null;
    ctx.settled = false;
    ctx.settleError = null;
    ctx.remountCounter++;
    ctx.root.render(React.createElement(EditorIsland, {key:'bn-' + ctx.remountCounter, shell:ctx.shell}));
    return true;
  },
  /* 等待当前播种/全量替换真正落地（setEditorHTML 为异步重挂）。已落地时立即 resolve。
     调用方（保存/切笔记/撤销）必须等它再读文档，否则会读到旧文档（新笔记竞态根因）。 */
  settle: (timeoutMs = 15000) => {
    if(ctx.settled) return Promise.resolve(true);
    if(ctx.settleError) return Promise.reject(ctx.settleError);
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      const finish = (fn, value) => {
        if(waiter.timer) clearTimeout(waiter.timer);
        const i = ctx.settleWaiters.indexOf(waiter);
        if(i >= 0) ctx.settleWaiters.splice(i, 1);
        fn(value);
      };
      waiter.resolve = value => finish(resolve, value);
      waiter.reject = error => finish(reject, error);
      waiter.timer = setTimeout(() => waiter.reject(new Error("编辑器载入超时，请重新打开笔记")), timeoutMs);
      ctx.settleWaiters.push(waiter);
    });
  },
  getTitleText: () => withEditor(editor => {
    const first = editor.document[0];
    return first && first.type === "heading" ? blockToPlainText(first) : "";
  }, ""),
  /* set_title 工具入口（宿主以 const { setTitleText } = __alongsidePM 解构调用） */
  setTitleText: (view, text) => withEditor(editor => {
    const first = editor.document[0];
    if(first && first.type === "heading") editor.updateBlock(first, { content: text });
    else editor.insertBlocks([{ type: "heading", props: { level: 1 }, content: text }], editor.document[0], "before");
    return text;
  }, text),
  docToMarkdown: () => withEditor(editor => {
    /* 分块导出：标准块走 BN 序列化，自定义块（diagram/mindmap）走 AI 可读词汇（blockToMarkdown 同款）。
       连续标准块合并给 BN（保列表/表格结构），遇自定义块切分。 */
    const customTypes = new Set(["diagram", "mindmap"]);
    /* BN 的 markdown 导出（blocksToMarkdownLossy）会丢弃 backgroundColor 行内样式——
       fmt-bar 划的高亮落库即消失。送 BN 前把该样式改写成字面 ==句子=={color} 文本
       （md-import 侧再转回原生样式 span，ui-overrides 深色渲染），闭环往返。
       递归覆盖表格（content.rows[].cells[] 嵌套），否则表格内高亮照样被 BN 丢弃 */
    const hlItems = items => items.map(item => {
      if(item?.type === "link") return { ...item, content: hlItems(item.content || []) };
      const bg = item && item.styles && item.styles.backgroundColor;
      if(!bg || typeof item.text !== "string") return item;
      const styles = { ...item.styles };
      delete styles.backgroundColor;
      return { ...item, styles, text: "==" + item.text + "=={" + bg + "}" };
    });
    const hlContent = c => {
      if(Array.isArray(c)) return hlItems(c);
      return c;
    };
    const highlightToText = b => ({ ...b, content: hlContent(b.content), children: (b.children || []).map(highlightToText) });
    /* 表格走自有序列化：BN 的表格 markdown 导出不读传入块克隆里的行内容改写
       （实测表格内高亮被丢），单元格手工拼管道行——==高亮==/粗斜体代码/竖线转义。
       形状按 core/types：rows[].cells = TableCell（{content: InlineContent[]}）或裸
       InlineContent[] 两种形态 */
    const tableToMd = b => {
      const content = b.content || {};
      const rows = Array.isArray(content.rows) ? content.rows : [];
      const cellsOf = r => Array.isArray(r) ? r : (r.cells || []);
      const itemsOf = cell => Array.isArray(cell) ? cell
        : (cell && Array.isArray(cell.content) ? cell.content : []);
      const inline = items => items.map(it => {
        if(it.type === "link"){
          const label = inline(it.content || []);
          const href = String(it.href || "").replace(/[()\s]/g, c => encodeURIComponent(c).replace(/\(/g,"%28").replace(/\)/g,"%29"));
          return "[" + label + "](" + href + ")";
        }
        if(typeof it.text !== "string") return "";
        // Escape source punctuation before adding intentional style markers. A cell
        // newline becomes an explicit HTML break so it cannot terminate the row.
        /* BN 的 tableContent HTML 解析（documentFromHTML → FpA）已经把单元格里的 |
           存成 \|，导出再无条件转义就会层层叠加（实测每次往返反斜杠翻倍，表格内容
           逐轮损坏）。最后一步把所有「反斜杠组 + |」折叠成单层 \|：无论输入来自
           BN 内部（已转义）还是 API content_json（未转义），输出都收敛到同一形态。 */
        const st = it.styles || {};
        if(st.code){
          const codeText = it.text
            .replace(/\r?\n/g, "<br>")
            .replace(/\|/g, "\\|")
            .replace(/\\+\|/g, "\\|");
          let fenceLen = 1;
          for(const m of codeText.matchAll(/`+/g)){
            if(m[0].length >= fenceLen) fenceLen = m[0].length + 1;
          }
          const fence = "`".repeat(fenceLen);
          const pad = (codeText.startsWith("`") || codeText.endsWith("`")) ? " " : "";
          let t = fence + pad + codeText + pad + fence;
          if(st.backgroundColor) t = "==" + t + "=={" + st.backgroundColor + "}";
          if(st.bold) t = "**" + t + "**";
          if(st.italic) t = "*" + t + "*";
          return t;
        }
        let t = it.text
          .replace(/\r?\n/g, "<br>")
          .replace(/[\\*`_=~\[\]]/g, "\\$&")
          .replace(/\|/g, "\\|")
          /* 必须放在最后：无论输入来自 BN 内部（已转义 \|）还是 API content_json（未转义 |），
             折叠所有「反斜杠组 + |」为单层 \| 避免往返翻倍 */
          .replace(/\\+\|/g, "\\|");
        if(st.backgroundColor) t = "==" + t + "=={" + st.backgroundColor + "}";
        if(st.bold) t = "**" + t + "**";
        if(st.italic) t = "*" + t + "*";
        return t;
      }).join("");
      const cellOf = cell => inline(itemsOf(cell));
      const lines = rows.map(r => "| " + cellsOf(r).map(cellOf).join(" | ") + " |");
      if(lines.length){
        const cols = Math.max(...rows.map(r => cellsOf(r).length), 1);
        lines.splice(1, 0, "|" + Array.from({ length: cols }, () => " --- ").join("|") + "|");
      }
      return lines.join("\n");
    };
    const doc = editor.document;
    const fn = editor.blocksToMarkdownLossy || editor.blocksToMarkdown;
    const plain = c => blockSourceText(c);
    const parts = [];
    let buf = [];

    const flush = () => {
      if(!buf.length) return;
      try{ parts.push(unescapeWikiLinks(exportProse(editor, buf, "md", group =>
        fn.call(editor, group.map(highlightToText)).trim()))); }
      catch(e){
        // Never report a complete export after silently dropping a batch.
        parts.push(buf.map(b => plain(b.content)).filter(Boolean).join("\n\n"));
      }
      buf = [];
    };
    for(const b of doc){
      if(customTypes.has(b.type)){
        flush();
        if(b.type === "diagram") parts.push("<!-- alongside-diagram-layout: " + (b.props.layout === "radial" ? "radial" : "tree") + " -->\n```mermaid\n" + plain(b.content).trim() + "\n```");
        else{
          const mm = mindmapLinesToMermaid(plain(b.content).split("\n"));
          /* 带 layout 注释：mindmap 块导入后即 diagram(tree)，导出与其同形才能幂等 */
          if(mm) parts.push("<!-- alongside-diagram-layout: tree -->\n```mermaid\n" + mm.join("\n") + "\n```");
        }
      } else if(b.type === "table"){
        flush();
        const t = tableToMd(b);
        if(t) parts.push(t);
      } else buf.push(b);
    }
    flush();
    return parts.filter(Boolean).join("\n\n") + "\n";
  }, "\n"),
  docToHTML: () => withEditor(editor => {
    /* DB 的 content_html 与本地信封草稿。自定义块不能走 BN 官方导出——它序列化的是
       React 渲染后的界面文字（"⊞ 图表""预览分栏源码"），mermaid 源码会彻底丢失，
       刷新恢复时导图退化成界面文案段落（实测事故）。改用与 docToMarkdown 同款的
       分段方案：标准块走 BN，diagram/mindmap 输出结构化 pre（htmlToBlocks 认识，
       可无损重建块）。 */
    const plain = b => blockSourceText(b.content);
    const escH = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const fn = editor.blocksToHTMLLossy || editor.blocksToHTML;
    const customTypes = new Set(["diagram", "mindmap"]);
    const parts = [];
    let buf = [];
    const flush = () => {
      if(!buf.length) return;
      try{
        const html = exportProse(editor, buf, "html", group => fn.call(editor, group.slice()));
        if(html) parts.push(html);
      }catch(e){ parts.push(buf.map(b => "<p>" + escH(plain(b)) + "</p>").join("\n")); }
      buf = [];
    };
    for(const b of editor.document){
      if(customTypes.has(b.type)){
        flush();
        if(b.type === "diagram") parts.push('<pre class="alongside-mermaid" data-layout="' + (b.props?.layout === "radial" ? "radial" : "tree") + '">' + escH(plain(b).trim()) + "</pre>");
        else{
          const mm = mindmapLinesToMermaid(plain(b).split("\n"));
          if(mm) parts.push('<pre class="alongside-mermaid">' + escH(mm.join("\n")) + "</pre>");
        }
      } else buf.push(b);
    }
    flush();
    const body = parts.filter(Boolean).join("\n");
    if(body) return body;
    return editor.document.map(b => "<p>" + escH(blockToPlainText(b)) + "</p>").join("\n") || "<p></p>";
  }, "<p></p>"),
  pmSelectionText: () => withEditor(editor => {
    const view = viewOf(editor);
    if(!view) return "";
    const sel = view.state.selection;
    return view.state.doc.textBetween(sel.from, sel.to, "\n");
  }, ""),
  pmCaptureLinkSelection: (x,y) => withEditor(editor => {
    const view=viewOf(editor);if(!view?.editable)return null;
    let {from,to}=view.state.selection;
    if(from===to && Number.isFinite(x) && Number.isFinite(y)){
      const hit=view.posAtCoords({left:x,top:y});if(hit)from=to=hit.pos;
    }
    const a=view.state.doc.resolve(from),b=view.state.doc.resolve(to);
    if(!a.parent.isTextblock||a.parent.type.spec.code||a.parent!==b.parent)return null;
    return {from,to,text:view.state.doc.textBetween(from,to,'\n')};
  },null),
  /* 右键点击处是媒体块（image/audio/video/file）→ 返回块 id 与类型。
     供宿主右键菜单提供块操作（复制/剪切/移动）：2026-10-01 用户报告无法
     对图片做任何操作——pmCaptureLinkSelection 只认文本块，媒体块上
     capture 返回 null → 菜单不弹；BN side menu（拖拽句柄）也未挂载。 */
  pmCaptureMediaAt: (x,y) => withEditor(editor => {
    const view=viewOf(editor);if(!view?.editable||!Number.isFinite(x)||!Number.isFinite(y))return null;
    const hit=view.posAtCoords({left:x,top:y});if(!hit)return null;
    /* 从命中点逐层向外：找到带 id 的块容器节点，再经 editor.getBlock 核对
       块类型确属媒体（image/audio/video/file）。文本块/表格等不命中。 */
    const $=view.state.doc.resolve(hit.pos);
    for(let d=$.depth;d>0;d--){
      const n=$.node(d);
      const id=n.attrs&&n.attrs.id;
      if(!id)continue;
      try{
        const blk=editor.getBlock(id);
        if(blk&&['image','audio','video','file'].includes(blk.type))return {blockId:id,blockType:blk.type};
      }catch(e){}
    }
    return null;
  },null),
  pmInsertPageLink: ({from,to,text},href,label) => withEditor(editor => {
    const view=viewOf(editor);if(!view?.editable||view.state.doc.textBetween(from,to,'\n')!==text)return false;
    const type=view.state.schema.marks.link;if(!type)return false;
    let tr=view.state.tr;
    const mark=type.create({href});
    if(from!==to&&label===text)tr=tr.addMark(from,to,mark);
    else tr=tr.replaceWith(from,to,view.state.schema.text(label,[...view.state.doc.resolve(from).marks().filter(m=>m.type!==type),mark]));
    tr.removeStoredMark(type);view.dispatch(tr.scrollIntoView());editor.focus();return true;
  },false),
  pmHasSelection: () => withEditor(editor => { const v = viewOf(editor); return !!(v && !v.state.selection.empty); }, false),
  pmSetFocus: (view, on) => {
    ctx.focusOn = !!on;
    /* 只在无有效光标时才 focus：主动 focus 会把用户/测试已放好的光标重置回文首 */
    if(on && ctx.editor){
      let hasCursor = false;
      try{ hasCursor = !!ctx.editor.getTextCursorPosition().block.id; }catch(e){}
      if(!hasCursor) ctx.editor.focus();
    }
    refreshFocusDecorations();
    return !!on;
  },
  pmSetFocusMode: (view, mode) => {
    const m = mode === "sentence" ? "sentence" : (mode === "paragraph" ? "paragraph" : "off");
    ctx.focusOn = m !== "off";
    if (m !== "off") ctx.focusMode = m;
    if (ctx.focusOn && ctx.editor) {
      let hasCursor = false;
      try { hasCursor = !!ctx.editor.getTextCursorPosition().block.id; } catch {}
      if (!hasCursor) ctx.editor.focus();
    }
    refreshFocusDecorations();
    return m;
  },
  pmMoveSection: (view, fromId, toId, place = "before") => withEditor(editor => {
    const v = viewOf(editor);
    if (!v || !fromId || !toId || fromId === toId) return false;
    const doc = v.state.doc;
    let groupPos = -1, groupNode = null;
    doc.forEach((n, off) => { if (!groupNode && n.type.name === "blockGroup") { groupNode = n; groupPos = off; } });
    if (!groupNode) return false;
    const items = [];
    let pos = groupPos + 1;
    groupNode.forEach(bc => {
      const first = bc.firstChild;
      const isH = first && first.type.name === "heading";
      items.push({ id: bc.attrs?.id || "", node: bc, pos, end: pos + bc.nodeSize, isH, level: isH ? Number(first.attrs?.level || 1) : 99 });
      pos += bc.nodeSize;
    });
    const srcIdx = items.findIndex(x => x.id === fromId);
    const dstIdx = items.findIndex(x => x.id === toId);
    if (srcIdx < 0 || dstIdx < 0) return false;
    const srcLvl = items[srcIdx].level;
    let srcEndIdx = srcIdx + 1;
    while (srcEndIdx < items.length && items[srcEndIdx].level > srcLvl) srcEndIdx++;
    if (dstIdx >= srcIdx && dstIdx < srcEndIdx) return false;
    let targetIdx = dstIdx;
    if (place === "after") {
      const dstLvl = items[dstIdx].level;
      targetIdx = dstIdx + 1;
      if (dstLvl >= srcLvl) {
        while (targetIdx < items.length && items[targetIdx].level > dstLvl) targetIdx++;
      }
    }
    if (targetIdx === srcIdx || targetIdx === srcEndIdx) return false;
    const srcFrom = items[srcIdx].pos;
    const srcTo = items[srcEndIdx - 1].end;
    const insertPos = targetIdx < items.length ? items[targetIdx].pos : items[items.length - 1].end;
    const sliceNodes = items.slice(srcIdx, srcEndIdx).map(x => x.node);
    const slice = new Slice(Fragment.from(sliceNodes), 0, 0);
    let tr = v.state.tr.delete(srcFrom, srcTo);
    const mappedInsert = tr.mapping.map(insertPos);
    tr = tr.replace(mappedInsert, mappedInsert, slice);
    const prevDoc = v.state.doc;
    v.dispatch(tr.scrollIntoView());
    return v.state.doc !== prevDoc;
  }, false),
  pmCutSelectionText: () => withEditor(editor => {
    const v = viewOf(editor);
    if (!v || !v.editable || v.state.selection.empty) return { ok: false, text: "", anchor: null };
    const { from, to, $from, $to } = v.state.selection;
    const text = v.state.doc.textBetween(from, to, "\n\n", "\n").trim();
    if (!text) return { ok: false, text: "", anchor: null };
    const blocks = [];
    v.state.doc.descendants((node, pos) => {
      if (node.type.name === "blockContainer" && node.firstChild) {
        blocks.push({ id: node.attrs?.id || "", pos, tb: node.firstChild, tbPos: pos + 1 });
      }
    });
    const findBlockId = ($pos) => {
      for (let d = $pos.depth; d > 0; d--) {
        const n = $pos.node(d);
        if (n.type.name === "blockContainer") return n.attrs?.id || "";
      }
      return "";
    };
    const blockId = findBlockId($from);
    const endBlockId = findBlockId($to);
    const sIdx = blocks.findIndex(b => b.id && b.id === blockId);
    const eIdx = blocks.findIndex(b => b.id && b.id === endBlockId);
    const prevBlockId = sIdx > 0 ? blocks[sIdx - 1].id : "";
    const nextBlockId = eIdx >= 0 && eIdx + 1 < blocks.length ? blocks[eIdx + 1].id : "";
    let before = "", after = "", offset = 0;
    if (sIdx >= 0) {
      const sb = blocks[sIdx];
      const cs = sb.tbPos + 1;
      const clampedFrom = Math.max(cs, Math.min(from, cs + sb.tb.content.size));
      const fullBefore = v.state.doc.textBetween(cs, clampedFrom, "", "\n");
      offset = fullBefore.length;
      before = fullBefore.slice(-36);
    }
    if (eIdx >= 0) {
      const eb = blocks[eIdx];
      const cs = eb.tbPos + 1;
      const ce = cs + eb.tb.content.size;
      const clampedTo = Math.max(cs, Math.min(to, ce));
      after = v.state.doc.textBetween(clampedTo, ce, "", "\n").slice(0, 36);
    }
    const anchor = { blockId, prevBlockId, nextBlockId, before, after, offset, from };
    v.dispatch(v.state.tr.deleteSelection().scrollIntoView());
    return { ok: true, text, anchor };
  }, { ok: false, text: "", anchor: null }),
  pmRestoreScrap: (text, anchor) => withEditor(editor => {
    const v = viewOf(editor);
    if (!v || !v.editable || !text) return { ok: false, mode: "none" };
    const raw = String(text);
    const paras = raw.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
    const blocks = [];
    v.state.doc.descendants((node, pos) => {
      if (node.type.name === "blockContainer" && node.firstChild) {
        blocks.push({ id: node.attrs?.id || "", pos, tb: node.firstChild, tbPos: pos + 1 });
      }
    });
    const posAtTextOffset = (tb, contentStart, targetOff) => {
      let acc = 0, resolved = contentStart + tb.content.size, done = false;
      tb.descendants((child, relPos) => {
        if (done) return false;
        if (child.isText) {
          const len = child.text.length;
          if (acc + len >= targetOff) { resolved = contentStart + relPos + Math.max(0, targetOff - acc); done = true; return false; }
          acc += len;
        } else if (child.type.name === "hardBreak") {
          if (acc + 1 >= targetOff) { resolved = contentStart + relPos + 1; done = true; return false; }
          acc += 1;
        }
      });
      return resolved;
    };
    const insertInBlock = (blk, insertOff) => {
      const cs = blk.tbPos + 1;
      const tbEnd = cs + blk.tb.content.size;
      const pmPos = posAtTextOffset(blk.tb, cs, insertOff);
      if (paras.length > 1 && typeof editor.insertBlocks === "function" && blk.id && pmPos < tbEnd) {
        const tailSlice = v.state.doc.slice(pmPos, tbEnd);
        let inserted;
        try {
          inserted = editor.insertBlocks(paras.slice(1).map(p => ({ type: "paragraph", content: p })), blk.id, "after");
        } catch {
          return { ok: false, mode: "none" };
        }
        const lastId = Array.isArray(inserted) && inserted.length ? inserted[inserted.length - 1]?.id : "";
        let tr = v.state.tr.delete(pmPos, tbEnd).insertText(paras[0], pmPos);
        if (lastId && tailSlice.size > 0) {
          let lastEnd = -1;
          tr.doc.descendants((node, pos) => {
            if (lastEnd >= 0) return false;
            if (node.type.name === "blockContainer" && node.attrs?.id === lastId && node.firstChild) {
              lastEnd = pos + 1 + 1 + node.firstChild.content.size;
              return false;
            }
          });
          if (lastEnd >= 0) tr = tr.replace(lastEnd, lastEnd, tailSlice);
        }
        v.dispatch(tr.scrollIntoView());
        v.focus();
        return { ok: true, mode: "origin" };
      }
      const firstText = paras.length > 1 ? paras[0] : raw;
      const tr = v.state.tr.insertText(firstText, pmPos);
      tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pmPos + firstText.length, tr.doc.content.size))));
      v.dispatch(tr.scrollIntoView());
      if (paras.length > 1 && typeof editor.insertBlocks === "function" && blk.id) {
        try { editor.insertBlocks(paras.slice(1).map(p => ({ type: "paragraph", content: p })), blk.id, "after"); } catch { return { ok: false, mode: "none" }; }
      }
      v.focus();
      return { ok: true, mode: "origin" };
    };
    const findOff = (tbText, a) => {
      if (a.before && a.after) { const i = tbText.indexOf(a.before + a.after); if (i >= 0) return i + a.before.length; }
      if (a.before) { const i = tbText.indexOf(a.before); if (i >= 0) return i + a.before.length; }
      if (a.after) { const i = tbText.indexOf(a.after); if (i >= 0) return i; }
      return -1;
    };
    if (anchor && typeof anchor === "object") {
      if (anchor.blockId) {
        const blk = blocks.find(b => b.id === anchor.blockId);
        if (blk && blk.tb.isTextblock) {
          const cs = blk.tbPos + 1;
          const tbText = v.state.doc.textBetween(cs, cs + blk.tb.content.size, "", "\n");
          let off = findOff(tbText, anchor);
          if (off < 0) off = tbText.trim() === "" ? 0 : Math.min(Math.max(0, anchor.offset || 0), tbText.length);
          return insertInBlock(blk, off);
        }
      }
      if (typeof editor.insertBlocks === "function") {
        if (anchor.prevBlockId && blocks.some(b => b.id === anchor.prevBlockId)) {
          try { editor.insertBlocks((paras.length ? paras : [raw]).map(p => ({ type: "paragraph", content: p })), anchor.prevBlockId, "after"); v.focus(); return { ok: true, mode: "origin" }; } catch {}
        }
        if (anchor.nextBlockId && blocks.some(b => b.id === anchor.nextBlockId)) {
          try { editor.insertBlocks((paras.length ? paras : [raw]).map(p => ({ type: "paragraph", content: p })), anchor.nextBlockId, "before"); v.focus(); return { ok: true, mode: "origin" }; } catch {}
        }
      }
      if ((anchor.before && anchor.after) || (anchor.before && anchor.before.length >= 4) || (anchor.after && anchor.after.length >= 4)) {
        for (const blk of blocks) {
          if (!blk.tb.isTextblock) continue;
          const cs = blk.tbPos + 1;
          const tbText = v.state.doc.textBetween(cs, cs + blk.tb.content.size, "", "\n");
          const off = findOff(tbText, anchor);
          if (off >= 0) return insertInBlock(blk, off);
        }
      }
    }
    if (paras.length > 1 && typeof editor.insertBlocks === "function") {
      try {
        const cur = editor.getTextCursorPosition()?.block;
        if (cur) { editor.insertBlocks(paras.map(p => ({ type: "paragraph", content: p })), cur, "after"); v.focus(); return { ok: true, mode: "fallback" }; }
      } catch {}
    }
    v.dispatch(v.state.tr.insertText(raw).scrollIntoView());
    v.focus();
    return { ok: true, mode: "fallback" };
  }, { ok: false, mode: "none" }),
  pmInsertText: (text) => withEditor(editor => {
    const v = viewOf(editor);
    if (!v || !v.editable || !text) return false;
    const raw = String(text);
    const paras = raw.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
    if (paras.length > 1 && typeof editor.insertBlocks === "function") {
      try {
        const cur = editor.getTextCursorPosition()?.block;
        if (cur) {
          editor.insertBlocks(paras.map(p => ({ type: "paragraph", content: p })), cur, "after");
          v.focus();
          return true;
        }
      } catch {}
    }
    const tr = v.state.tr.insertText(raw);
    v.dispatch(tr.scrollIntoView());
    v.focus();
    return true;
  }, false),
  pmSetCollapsedHeadings: (view, ids) => {
    ctx.collapsedHeadings = new Set(ids || []);
    try{
      const v = viewOf(ctx.editor);
      if(!v?.state || typeof v.dispatch !== "function") return [...ctx.collapsedHeadings];
      if(!Array.isArray(v.state.plugins) || !v.state.plugins.some(p => p.key === collapseKey.key)) return [...ctx.collapsedHeadings];
      const current = collapseKey.getState(v.state);
      const next = [...ctx.collapsedHeadings];
      if(JSON.stringify([...(current?.ids || [])].sort()) !== JSON.stringify([...next].sort()))
        v.dispatch(v.state.tr.setMeta(collapseKey, { ids: next }).setMeta("addToHistory", false));
    }catch(e){ console.warn("[BN] heading collapse unavailable", e); }
    return [...ctx.collapsedHeadings];
  },
  /* 光标移到文档末尾（新笔记落焦） */
  pmMoveCursorToEnd: () => withEditor(editor => {
    try{
      const last = editor.document[editor.document.length - 1];
      if(last) editor.setTextCursorPosition(last, "end");
      editor.focus();
      return true;
    }catch(e){ return false; }
  }, false),
  /* ---------- 锚点 API（块 id 引用版） ---------- */
  /* 读锚点；设锚/清锚走岛内 Ctrl+点击（bindAnchorEvents），不经兼容面 */
  pmGetAnchors: () => ({ a: ctx.anchors.a && ctx.anchors.a.id, b: ctx.anchors.b && ctx.anchors.b.id }),
  /* 锚点明细（v3）：{ id, text }——text 为锚点处起 24 字符，系统提示据此告知 agent 用户指的是哪句 */
  pmGetAnchorsDetail: () => {
    const out = { a: null, b: null };
    try{
      const tt = getTiptapEditor(ctx.editor);
      if(!tt || !tt.view) return out;
      const v = anchorPluginKey.getState(tt.view.state) || {};
      const doc = tt.view.state.doc;
      for(const which of ["a", "b"]){
        const an = v[which];
        if(!an) continue;
        const id = blockIdAtPos(doc, an.pos);
        if(!id || id !== an.id) continue;
        const text = doc.textBetween(an.pos, Math.min(an.pos + 24, doc.content.size), "\n", " ").trim();
        out[which] = { id, text };
      }
    }catch(e){}
    return out;
  },
  /* insert_image 定位：锚点序号 → 锚点块 id；锚点未设时按文本片段匹配块。
     2026-10-01 修复：模型从 read_workspace（blockToMarkdown 序列化）看到的是带
     markdown 语法的文本（**加粗**、# 标题等），照抄作 anchor_text；而匹配域是
     content[].text 纯文本——含标记的锚点必然 includes 失败（当晚 6 次
     “找不到锚点”全属此）。现在剥掉 markdown 语法后再匹配，两侧都归一到
     纯文本域比对。 */
  pmCalcImageAnchor: (anchorPos, paraText) => withEditor(editor => {
    if(anchorPos === 1 || anchorPos === 2){
      const an = ctx.anchors[anchorPos === 1 ? "a" : "b"];
      const id = an && an.id;
      if(id && findBlockDeep(editor.document, b => b.id === id)) return { ok: true, blockId: id };
    }
    if(paraText){
      const strip = s => String(s)
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")            /* 图片 */
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")              /* 链接 */
        .replace(/(^|\s)(#{1,6})\s+/g, "$1")                     /* 标题前缀 */
        .replace(/\*\*([^*]+)\*\*/g, "$1")                       /* 加粗 */
        /* OCR：不用 lookbehind（ES2018，旧 Safari 上是整包解析错误）——
           捕获前一字符吞掉斜体开标记，非首字符时回填 */
        .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, (m,p1,p2)=>p1+p2)        /* 斜体 */
        .replace(/`([^`]*)`/g, "$1")                              /* 行内码 */
        .replace(/^>\s?/gm, "");                                   /* 引用 */
      const frag = strip(paraText).slice(0, 24);
      if(frag){
        const hit = findBlockDeep(editor.document, b => {
          const t = Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "";
          return t.includes(frag);
        });
        if(hit) return { ok: true, blockId: hit.id };
      }
    }
    return { ok: false };
  }, { ok: false }),

  /* 页内查找与替换（ProseMirror decoration，原子事务可 Ctrl+Z 撤销） */
  pmFindSet: (query, opts = {}) => withEditor(editor => {
    try {
      const view = editor?._tiptapEditor?.view;
      if (!view) return { count: 0, index: -1 };
      const q = String(query || "");
      const caseSensitive = !!opts.caseSensitive;
      if (!q) {
        view.dispatch(view.state.tr.setMeta(findKey, null).setMeta("addToHistory", false));
        return { count: 0, index: -1 };
      }
      const matches = findMatchesInDoc(view.state.doc, q, caseSensitive);
      let idx = 0;
      if (matches.length && typeof opts.index === "number") {
        idx = ((opts.index % matches.length) + matches.length) % matches.length;
      } else if (matches.length) {
        const curPos = view.state.selection.from;
        const near = matches.findIndex(m => m.from >= curPos);
        idx = near >= 0 ? near : 0;
      }
      view.dispatch(view.state.tr.setMeta(findKey, { query: q, caseSensitive, index: idx }).setMeta("addToHistory", false));
      const st = findKey.getState(view.state);
      if (st?.matches?.length && opts.scroll !== false) {
        requestAnimationFrame(() => {
          view.dom.querySelector(".alongside-find-match.current")?.scrollIntoView?.({ behavior: "smooth", block: "center" });
        });
      }
      return { count: st?.matches?.length || 0, index: st?.index ?? -1 };
    } catch { return { count: 0, index: -1 }; }
  }, { count: 0, index: -1 }),
  pmFindStep: (delta = 1) => withEditor(editor => {
    try {
      const view = editor?._tiptapEditor?.view;
      if (!view) return { count: 0, index: -1 };
      const st = findKey.getState(view.state);
      if (!st || !st.query || !st.matches.length) return { count: 0, index: -1 };
      const next = ((st.index + delta) % st.matches.length + st.matches.length) % st.matches.length;
      view.dispatch(view.state.tr.setMeta(findKey, { query: st.query, caseSensitive: st.caseSensitive, index: next }).setMeta("addToHistory", false));
      requestAnimationFrame(() => {
        view.dom.querySelector(".alongside-find-match.current")?.scrollIntoView?.({ behavior: "smooth", block: "center" });
      });
      return { count: st.matches.length, index: next };
    } catch { return { count: 0, index: -1 }; }
  }, { count: 0, index: -1 }),
  pmFindReplace: (replacement) => withEditor(editor => {
    try {
      const view = editor?._tiptapEditor?.view;
      if (!view) return { count: 0, index: -1, replaced: 0 };
      const st = findKey.getState(view.state);
      if (!st || !st.query || !st.matches.length || st.index < 0) return { count: 0, index: -1, replaced: 0 };
      const m = st.matches[st.index];
      view.dispatch(view.state.tr.insertText(String(replacement ?? ""), m.from, m.to));
      const after = findKey.getState(view.state);
      if (after?.matches?.length) {
        requestAnimationFrame(() => {
          view.dom.querySelector(".alongside-find-match.current")?.scrollIntoView?.({ behavior: "smooth", block: "center" });
        });
      }
      return { count: after?.matches?.length || 0, index: after?.index ?? -1, replaced: 1 };
    } catch { return { count: 0, index: -1, replaced: 0 }; }
  }, { count: 0, index: -1, replaced: 0 }),
  pmFindReplaceAll: (replacement) => withEditor(editor => {
    try {
      const view = editor?._tiptapEditor?.view;
      if (!view) return { count: 0, index: -1, replaced: 0 };
      const st = findKey.getState(view.state);
      if (!st || !st.query || !st.matches.length) return { count: 0, index: -1, replaced: 0 };
      const rep = String(replacement ?? "");
      let tr = view.state.tr;
      for (let i = st.matches.length - 1; i >= 0; i--) {
        tr = tr.insertText(rep, st.matches[i].from, st.matches[i].to);
      }
      view.dispatch(tr);
      const after = findKey.getState(view.state);
      return { count: after?.matches?.length || 0, index: after?.index ?? -1, replaced: st.matches.length };
    } catch { return { count: 0, index: -1, replaced: 0 }; }
  }, { count: 0, index: -1, replaced: 0 }),
  pmFindClear: () => withEditor(editor => {
    try {
      const view = editor?._tiptapEditor?.view;
      if (!view) return false;
      view.dispatch(view.state.tr.setMeta(findKey, null).setMeta("addToHistory", false));
      return true;
    } catch { return false; }
  }, false),

  /* 分区全选：仅选中当前笔记页编辑器全部内容并聚焦，确保 Delete / Backspace 可直接删除 */
  pmSelectAll: () => withEditor(editor => {
    try {
      const tt = editor?._tiptapEditor;
      const view = tt?.view;
      if (!view) return false;
      view.dom?.focus?.();
      view.focus();
      if (tt?.commands?.selectAll) {
        tt.commands.selectAll();
      } else {
        view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
      }
      return true;
    } catch {
      try { editor.focus(); return document.execCommand("selectAll"); } catch { return false; }
    }
  }, false),
  pmClearSelection: () => withEditor(editor => {
    try {
      const view = editor?._tiptapEditor?.view;
      let cleared = false;
      if (view && !view.state.selection.empty) {
        view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
        cleared = true;
      }
      const domSel = window.getSelection?.();
      if (domSel && !domSel.isCollapsed) {
        domSel.removeAllRanges();
        cleared = true;
      }
      return cleared;
    } catch { return false; }
  }, false),
  pmClearIfAllSelected: () => withEditor(editor => {
    try {
      const view = editor?._tiptapEditor?.view;
      if (!view) return false;
      const sel = view.state.selection;
      const docSize = view.state.doc.content.size;
      const isAll = sel instanceof AllSelection || (!sel.empty && sel.from <= 4 && sel.to >= Math.max(0, docSize - 4));
      if (!isAll) return false;
      const domSel = window.getSelection?.();
      const domInEditor = !!(domSel && !domSel.isCollapsed && domSel.rangeCount > 0 && view.dom.contains(domSel.anchorNode));
      if (!view.hasFocus() && !domInEditor) return false;
      const docs = editor.document;
      if (!docs || !docs.length) return false;
      const res = editor.replaceBlocks(docs, [{ type: "paragraph" }]);
      const empty = Array.isArray(res) ? res[0] : (res?.insertedBlocks?.[0] || editor.document?.[0]);
      if (empty) editor.setTextCursorPosition(empty, "start");
      editor.focus();
      return true;
    } catch { return false; }
  }, false),

  /* 尾段续写：末块非空段落时在文档末尾追加段落并聚焦（旧 trailingParaPlugin + 点击空白的等价） */
  pmFocusTrailing: () => withEditor(editor => {
    try{
      const plain = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "";
      const last = editor.document[editor.document.length - 1];
      if(last && last.type === "paragraph" && !plain(last).trim()){
        editor.setTextCursorPosition(last, "start");
      } else {
        const [np] = editor.insertBlocks([{ type: "paragraph" }], last, "after");
        editor.setTextCursorPosition(np, "start");
      }
      editor.focus();
      return true;
    }catch(e){ return false; }
  }, false),
  pmCurrentParaText: () => withEditor(editor => {
    const block = editor.getTextCursorPosition().block;
    return blockToPlainText(block);
  }, ""),
  resetHistory: () => {},   /* 撤销栈隔离已由 setEditorHTML 硬重挂覆盖；独立调用无操作 */
  ensurePMBlockIds: () => false,   /* BN 块自带稳定 id */
  /* AI 工具批量操作管线：语义与旧 PM applyWorkspaceOps 一致，块身份用 BN 原生 id。
     异步解析 Markdown 后核对块版本，全部操作在同一个编辑器事务中提交。
     返回 null=成功，字符串=给模型的错误。async：md 解析需要 await。 */
  applyWorkspaceOps: (view, ops, verify) => withEditor(async editor => {
    const doc = () => editor.document;
    const findBlock = (index, id, i, what) => {
      const b = index.get(String(id))?.block;
      if(!b){
        const e = new Error("第 " + (i+1) + " 条" + what + "找不到目标块（id=" + id + "）。这个 id 来自历史消息（可能是已删除页面上的块，或审阅模式下被撤销提案的预览 id），重试同一个 id 必然再次失败；先 read_workspace 取当前页的权威块 id 再操作");
        e.wrongBlockId = id;   // catch 层有全文档，用它做相似 id 匹配
        throw e;
      }
      return b;
    };
    const mdBlocks = async (md, i, kind) => {
      if(kind !== "replace_all" && !String(md || "").trim())
        throw new Error("第 " + (i+1) + " 条操作（" + kind + "）的 markdown 为空——请提供要插入/替换的实际内容");
      return mdToBlocks(editor, md);
    };
    const singleTypoRange = (text, find, replacement) => {
      // Rare CJK glyphs can be visible to the model but cannot always be
      // reproduced token-for-token. Only repair an unambiguous one-character
      // substitution; every other approximate match remains an error.
      const chars=[...String(text)], needle=[...String(find)], next=[...String(replacement)];
      if(needle.length < 2 || needle.length !== next.length) return null;
      let changed=-1;
      for(let i=0;i<needle.length;i++){
        if(needle[i] === next[i]) continue;
        if(changed !== -1) return null;
        changed=i;
      }
      if(changed === -1) return null;
      let hit=-1;
      for(let start=0;start+needle.length<=chars.length;start++){
        let diff=-1, ambiguous=false;
        for(let i=0;i<needle.length;i++){
          if(chars[start+i] === needle[i]) continue;
          if(diff !== -1 || i !== changed){ ambiguous=true; break; }
          diff=i;
        }
        if(ambiguous || diff === -1) continue;
        if(hit !== -1) return null;
        hit=start;
      }
      if(hit === -1) return null;
      let start=0;
      for(let i=0;i<hit;i++)start+=chars[i].length;
      return {start,length:needle.reduce((n,c)=>n+c.length,0)};
    };
    const parsedBlocks = new Map();
    for(let i = 0; i < ops.length; i++){
      const op = ops[i] || {};
      const kind = String(op.op || "");
      if(["replace_all","replace","replace_range","insert_before","insert_after","append","prepend"].includes(kind))
        parsedBlocks.set(i, await mdBlocks(op.markdown, i, kind));
    }
    const blocksFor = i => parsedBlocks.get(i) || [];
    let activeTr = null;
    try{
      // Markdown parsing can yield. Validate against the live tree immediately before dispatch.
      if(ctx.editor !== editor) throw new Error("编辑器已切换，请重新 read_workspace");
      verify?.(doc());
      editor.transact(tr => {
        activeTr = tr;
        for(let i = 0; i < ops.length; i++){
        const op = ops[i] || {};
        const kind = String(op.op || "");
        if(!kind) throw new Error("第 " + (i+1) + " 条操作缺少 op 字段");
        if(kind === "replace_all"){
          const blocks = blocksFor(i);
          const keepTitle = doc()[0] && doc()[0].type === "heading" ? [doc()[0]] : [];
          const targets=doc().slice(keepTitle.length), replacements=blocks.length ? blocks : [{ type: "paragraph" }];
          // A brand-new note may contain only its title (empty HTML paragraphs
          // are normalized away). BlockNote cannot replace an empty block set.
          if(targets.length)editor.replaceBlocks(targets,replacements);
          else editor.insertBlocks(replacements,keepTitle[0],'after');
          continue;
        }
        const needsTarget = !["append", "prepend"].includes(kind);
        if(needsTarget && !op.target_id) throw new Error("第 " + (i+1) + " 条操作（" + kind + "）缺少 target_id");
        const index = needsTarget ? indexBlocks(doc()) : null;
        const target = needsTarget ? findBlock(index, op.target_id, i, "操作") : null;
        if(kind === "replace"){
          const blocks = blocksFor(i);
          if(!blocks.length) throw new Error("第 " + (i+1) + " 条 replace 的 markdown 解析为空");
          if(blocks.length === 1){
            /* 单块替换保留原块 id：身份跨操作连续（updateBlock 原地更新不改 id） */
            editor.updateBlock(target, { type: blocks[0].type, props: blocks[0].props, content: blocks[0].content, children: blocks[0].children });
          } else {
            editor.replaceBlocks([target], blocks);
          }
          continue;
        }
        if(kind === "replace_range"){
          if(!op.end_id) throw new Error("第 " + (i+1) + " 条 replace_range 缺少 end_id");
          const last = findBlock(index, op.end_id, i, "终点");
          const targets = siblingRange(index.get(target.id), index.get(last.id));
          const blocks = blocksFor(i);
          editor.replaceBlocks(targets, blocks.length ? blocks : [{ type: "paragraph" }]);
          continue;
        }
        if(kind === "delete"){
          editor.removeBlocks([target]);   /* BN 0.54 API 是 removeBlocks（deleteBlocks 不存在，delete 必失败） */
          continue;
        }
        if(kind === "replace_text"){
          // Operate on the exact PM inline range. Rebuilding the whole block
          // from a plain-text projection destroys unrelated links and marks.
          let inlineNode = null, contentStart = null;
          if(!activeTr) throw new Error("编辑事务未初始化");
          activeTr.doc.descendants((node, pos) => {
            if(node.type.name === "blockContainer" && node.attrs.id === target.id && node.firstChild?.inlineContent){
              inlineNode = node.firstChild; contentStart = pos + 2;
              return false;
            }
          });
          if(!inlineNode) throw new Error("replace_text 仅支持行内文本块，请使用 replace 修改此块");
          const text = inlineNode.textBetween(0, inlineNode.content.size, "\n", "\n");
          const find = String(op.find_text || "");
          const stripped = find.replace(/^(#{1,4})\s+/, "");
          // Prefer literal text. Count overlapping matches too (e.g. "aa" in "aaa").
          const needle = text.includes(find) ? find : stripped;
          let hitIdx = needle ? text.indexOf(needle) : -1, hitLen = needle.length;
          if(hitIdx >= 0){
            let count = 1;
            for(let pos = text.indexOf(needle, hitIdx + 1); pos >= 0; pos = text.indexOf(needle, pos + 1)) count++;
            if(count > 1) throw new Error("第 " + (i+1) + " 条块内原文必须唯一命中，实际命中 " + count + " 处，请补充上下文");
          }
          const replacement = String(op.text ?? "");
          if(hitIdx === -1){
            const typo=singleTypoRange(text,find,replacement);
            if(typo){ hitIdx=typo.start; hitLen=typo.length; }
            else{
              const preview=text.length>480 ? text.slice(0,480)+"…" : text;
              throw new Error("第 " + (i+1) + " 条块内原文必须唯一命中，实际命中 0 处" +
                (stripped !== find ? "（提示：标题在系统里不带 ## 前缀，请用标题纯文本作为 find_text）" : "") +
                "。目标块[" + target.id + "]当前原文：「" + preview + "」；请逐字复制其中唯一原文，或改用 replace 提交整块新内容。");
            }
          }
          activeTr.insertText(replacement, contentStart + hitIdx, contentStart + hitIdx + hitLen);
          continue;
        }
        if(kind === "insert_before" || kind === "insert_after"){
          const blocks = blocksFor(i);
          if(blocks.length) editor.insertBlocks(blocks, target, kind === "insert_before" ? "before" : "after");
          continue;
        }
        if(kind === "move_before" || kind === "move_after"){
          if(!op.destination_id) throw new Error("第 " + (i+1) + " 条移动操作缺少 destination_id");
          if(op.destination_id === op.target_id) throw new Error("移动起点和终点不能相同");
          const dest = findBlock(index, op.destination_id, i, "移动");
          if(index.get(target.id).siblings !== index.get(dest.id).siblings)
            throw new Error("移动仅支持同一父块下的同级块");
          const origId = target.id;
          editor.removeBlocks([target]);
          const destNow = findBlockDeep(doc(), x => x.id === dest.id);
          if(!destNow) throw new Error("移动后目标块丢失");
          const [ins] = editor.insertBlocks([{ ...target }], destNow, kind === "move_before" ? "before" : "after");
          try{ editor.updateBlock(ins, { id: origId }); }catch(e){}
          continue;
        }
        if(kind === "append" || kind === "prepend"){
          const blocks = blocksFor(i);
          if(!blocks.length) continue;
          if(kind === "append"){
            const last = doc()[doc().length - 1];
            editor.insertBlocks(blocks, last, "after");
          } else {
            const hasTitle = doc()[0] && doc()[0].type === "heading";
            if(hasTitle) editor.insertBlocks(blocks, doc()[0], "after");
            else editor.insertBlocks(blocks, doc()[0], "before");
          }
          continue;
        }
        throw new Error("第 " + (i+1) + " 条操作 op=" + kind + " 不被支持（支持 replace/replace_range/replace_text/delete/insert_before/insert_after/move_before/move_after/append/prepend/replace_all）");
        }
      });
      activeTr = null;
      ensureAnchorBadges();   // 目标块可能被删：宿主已删的锚点清掉，徽章即时消失
      return null;
    }catch(e){
      activeTr = null;
      ensureAnchorBadges();
      /* 相似 id 提示：错误 id 与真实块仅差 1-2 字符时，直接给出正确 id + 逐字符复制指引，
         把模型纠错从"自行重读快照"压缩为"当轮一次成功"（2026-10-08 Windows 现场 4 连败的教训）。 */
      const hint = e && e.wrongBlockId ? similarIdHint(e.wrongBlockId, editor.document) : "";
      if(hint) return hint + ((e && e.message) || String(e));
      /* 自愈支持：错误里内嵌当前块索引（id + 开头文字），模型不用等下一轮刷新快照
         就能拿到正确 id 立即重试——用户的一次请求因此能当轮完成 */
      const idx = editor.document.slice(0, 12)
        .map(b => "[" + b.id + "]" + (plainOf(b).trim().slice(0, 20) || ("（" + b.type + "）")))
        .join("；");
      return ((e && e.message) || String(e)) + "。当前文档前12块：" + idx;
    }
  }, "编辑器未初始化"),

  /* 格式工具条：加粗/斜体/下划线/删除线/代码/高亮 */
  pmToggleMark: (view, mark, param) => withEditor(editor => {
    const styles = { bold: { bold: true }, italic: { italic: true }, underline: { underline: true }, strike: { strike: true }, code: { code: true } }[mark];
    if(styles) editor.toggleStyles(styles);
    else if(mark === "highlight") editor.toggleStyles({ backgroundColor: param || "yellow" });
    else return "不支持的格式: " + mark;
    return null;
  }, "编辑器未初始化"),
  pmToggleBulletList: () => withEditor(editor => toggleList(editor, "bulletListItem"), "编辑器未初始化"),
  pmToggleOrderedList: () => withEditor(editor => toggleList(editor, "numberedListItem"), "编辑器未初始化"),
  pmApplyHeading: (view, cls) => withEditor(editor => {
    const b = editor.getTextCursorPosition().block;
    if(cls === "para"){ editor.updateBlock(b, { type: "paragraph" }); return null; }
    const level = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 }[cls];
    if(!level) return "不支持的标题级别: " + cls;
    editor.updateBlock(b, { type: "heading", props: { level } });
    return null;
  }, "编辑器未初始化"),

  /* 引用定位闪现：找到含引用文本的块并视觉提示 */
  pmFlashByQuote: (view, q) => withEditor(editor => {
    const quote = String(q || "").trim();
    const doc = editor.document;
    for(const b of doc){
      if(plainOf(b).includes(quote)){
        try{ editor.setTextCursorPosition(b, "end"); }catch(e){}
        const dom = viewOf(editor)?.dom.querySelector('[data-id="' + b.id + '"]');
        if(dom){
          dom.scrollIntoView({ behavior: "smooth", block: "center" });
          dom.style.transition = "background .25s";
          dom.style.background = "rgba(255,213,79,.45)";
          setTimeout(() => { dom.style.background = ""; }, 900);
        }
        return true;
      }
    }
    return false;
  }, false),
  TextSelection: null,   /* 旧 PM 构造器：主文件划选相关路径在插件任务中改造 */
  /* 主文件 setEditorHTML 走旧管线 htmlToDoc+dispatch：把替换引到 BN replaceBlocks，
     返回空 content 的伪 doc 让随后的 replaceWith(0, 0, 空) 成为 no-op */
  htmlToDoc: html => api.setEditorHTML(html) && { content: { size: 0, content: [] } },
};
window.__alongsidePM = api;
window.dispatchEvent(new CustomEvent('alongside:bn-ready'));
/* 提案期编辑守卫句柄：宿主设 {active, allowedIds}，editGuardPlugin 按其过滤事务 */
window.__alongsideEditGuard = { active: false, allowedIds: null };
try{
  Object.defineProperty(window.__alongsideEditGuard, "active", {
    get(){ const v = getProseMirrorView(ctx.editor); const st = v ? editGuardKey.getState(v.state) : null; return !!(st && st.active); },
    set(v){ const view = getProseMirrorView(ctx.editor); if(view) view.dispatch(view.state.tr.setMeta(editGuardKey, { active: !!v, allowedIds: window.__alongsideEditGuard.__ids || null }).setMeta("addToHistory", false)); },
  });
  Object.defineProperty(window.__alongsideEditGuard, "allowedIds", {
    set(v){
      window.__alongsideEditGuard.__ids = v;
      const tt = getTiptapEditor(ctx.editor);
      const st = tt && tt.view ? editGuardKey.getState(tt.view.state) : null;
      if(st && st.active)
        tt.view.dispatch(tt.view.state.tr.setMeta(editGuardKey, { active:true, allowedIds:v || null }).setMeta("addToHistory", false));
    },
    get(){ return window.__alongsideEditGuard.__ids; },
  });
}catch(e){}

/* ---- 契约版本与能力探测：宿主可据此降级，方法增删/语义变更须递增 contractVersion 并同步 docs/upgrade-policy.md ---- */
api.contractVersion = 5;   // v5：+setWorkspaceLocked / isWorkspaceLocked（生成中锁正文编辑，2026-10-08 用户反馈）；v4：+docxExportBlocks / docxExportPages
api.supports = name => typeof api[name] === "function";
api.setProposalHighlight = payload => {
  ctx.proposalHighlight = payload && payload.active ? payload : null;
  const view = getProseMirrorView(ctx.editor);
  if(view){
    try{
      view.dispatch(view.state.tr.setMeta(proposalHighlightKey, ctx.proposalHighlight).setMeta("addToHistory", false));
    }catch(e){}
  }
  return !!ctx.proposalHighlight;
};

/* Word .docx 导出（块结构直转，官方导出器）：宿主传块数组与标题，拿回 Blob。
   单页传当前文档，多页传各页 content_json 反序列化的 blocks。 */
api.docxExportBlocks = (blocks, title) => {
  if(!ctx.editor) return Promise.reject(new Error('编辑器尚未就绪，请稍后重试'));
  return exportBlocksToDocxBlob(ctx.editor, blocks || ctx.editor.document, { title });
};
api.docxExportPages = (pages, title) => {
  if(!ctx.editor) return Promise.reject(new Error('编辑器尚未就绪，请稍后重试'));
  return exportPagesToDocxBlob(ctx.editor, pages, { title });
};

/* ---------- AI Block Protocol（阶段 1 最小面，工具接线在协议任务中扩展） ---------- */
/* 协议块投影：BN block ↔ {id, type, data}（block_design.md v0.1 形状） */

/* 协议 data → BN 块（toId 传入时保留原 id 用于 updateBlock） */

/* patch 深路径（data.text / data.checked / data.level / data.source...）应用到协议块 */


window.__alongsideBN = {
  ready: () => !!ctx.editor,
  get _editor(){ return ctx.editor; },        /* 调试/协议层内部通道 */
  /* 单块 md 导出：系统提示快照与工具回显共用（与 edit_workspace 的 markdown 参数同一语法）。
     自定义块（diagram/mindmap）BN 默认序列化会把 React 组件 UI 文案卷进来——改为 AI 可读的源码形态。 */
  blockToMarkdown: b => withEditor(editor => {
    try{
      const plain = c => blockSourceText(c);
      if(b.type === "diagram"){
        const code = plain(b.content).trim();
        return "```mermaid\n" + code + "\n```";
      }
      if(b.type === "mindmap"){
        /* 旧词汇存量块导出也统一为 mermaid mindmap（快照与工具回显同词汇；重存后即迁移为 diagram 块） */
        const mm = mindmapLinesToMermaid(plain(b.content).split("\n"));
        return mm ? "```mermaid\n" + mm.join("\n") + "\n```" : "";
      }
      return unescapeWikiLinks((editor.blocksToMarkdownLossy || editor.blocksToMarkdown).call(editor, [b]).trim());
    }
    catch(e){ return ""; }
  }, ""),
  getDocument: () => withEditor(editor => editor.document, []),
  /* 用户主动收录回复：解析不改正文，提交时验证编辑器身份；独立撤销事件。 */
  prepareNoteAppend: markdown => withEditor(async editor => {
    const blocks = await mdToBlocks(editor, markdown);
    if(!blocks.length) throw new Error("回复中没有可加入的内容");
    return () => {
      if(ctx.editor !== editor || !ctx.settled) throw new Error("笔记已切换，请重新点击加入");
      const view = viewOf(editor);
      view.dispatch(closeHistory(view.state.tr));
      const inserted = editor.insertBlocks(blocks, editor.document.at(-1), "after");
      view.dispatch(closeHistory(view.state.tr));
      return inserted.map(b => b.id);
    };
  }, null),
  getBlock: id => withEditor(editor => editor.getBlock(String(id)) || null, null),
  toMarkdown: api.docToMarkdown,
  insertBlocks: (blocks, reference, pos) => withEditor(editor => editor.insertBlocks(blocks, reference, pos), []),
  updateBlock: (id, patch) => withEditor(editor => {
    const b = editor.getBlock(id);
    return b ? (editor.updateBlock(b, patch), true) : false;
  }, false),
  deleteBlock: id => withEditor(editor => {
    const b = editor.getBlock(id);
    return b ? (editor.removeBlocks([b]), true) : false;
  }, false),
  protocol: AIProtocol,
  toAIContext: AIProtocol.toAIContext,
  /* 协议投影助手（工具面内部用，调试亦可见） */
  _protoBlock: (b, includeData) => AIProtocol.bnBlockToProto(b, includeData !== false),
  _protoToBN: (p, keepId) => AIProtocol.protoBlockToBN(p, keepId),
  _applyPatch: (b, patch) => AIProtocol.applyProtoPatch(AIProtocol.bnBlockToProto(b, true), patch),

  /* 高级块 Slash 菜单（阶段2 接 UI；协议层先行暴露）。双签名：(editor, query?) */
  getSlashMenuItems: (editor, query) => buildSlashMenuItems(editor, query || ""),

  /* ================== AI Block Protocol 工具面（block_design.md v0.1 §4-9） ==================
     BN 编辑器为存储后端；协议块形状 {id, type, data}（data 按块类型定制）。 */

  /* §4.1 get_blocks：ids 缺省=全文档；includeData=false 时只回 id/type */
  get_blocks: (args = {}) => withEditor(editor => {
    const { ids, includeData = true } = args;
    const proj = b => window.__alongsideBN._protoBlock(b, includeData);
    let doc = editor.document;
    if(ids && ids.length){
      const set = new Set(ids.map(String));
      doc = doc.filter(b => set.has(b.id));
    }
    return doc.map(proj);
  }, []),

  /* §4.2 insert_block：position {before|after|inside?}，block {type, data} */
  insert_block: (args = {}) => withEditor(editor => {
    const { position = {}, block } = args;
    if(!block || !block.type) return { ok: false, error: "block.type 必填" };
    const bnBlock = window.__alongsideBN._protoToBN(block);
    if(!bnBlock) return { ok: false, error: "不支持的块类型: " + block.type };
    const doc = editor.document;
    let reference = doc[doc.length - 1], pos = "after";
    if(position.after){
      const t = doc.find(b => b.id === position.after);
      if(!t) return { ok: false, error: "position.after 找不到块: " + position.after };
      reference = t; pos = "after";
    } else if(position.before){
      const t = doc.find(b => b.id === position.before);
      if(!t) return { ok: false, error: "position.before 找不到块: " + position.before };
      reference = t; pos = "before";
    }
    const [inserted] = editor.insertBlocks([bnBlock], reference, pos);
    return { ok: true, block: window.__alongsideBN._protoBlock(inserted, true) };
  }, { ok: false, error: "编辑器未初始化" }),

  /* §5 update_block：patch 深路径（data.text 等），默认 patch 不 replace */
  update_block: (args = {}) => withEditor(editor => {
    const { id, patch } = args;
    if(!id || !patch) return { ok: false, error: "id 与 patch 必填" };
    const b = editor.document.find(x => x.id === id);
    if(!b) return { ok: false, error: "找不到块: " + id };
    const next = window.__alongsideBN._applyPatch(b, patch);
    const bnBlock = window.__alongsideBN._protoToBN(next, b.id);
    if(!bnBlock) return { ok: false, error: "patch 后类型不支持: " + next.type };
    /* 类型不可逆保护：file/video/audio/toggleListItem 等未建投影分支的块若被降级成段落，
       内容会被整体销毁——投影结果类型变化且原类型不在安全集合内时拒绝 */
    const patchable = ["paragraph","heading","quote","checkListItem","bulletListItem","numberedListItem","codeBlock","diagram","mindmap","image","table"];
    if(bnBlock.type !== b.type && !patchable.includes(b.type))
      return { ok: false, error: "块 " + id + "（" + b.type + "）不支持 update_block 修改，请保留或删除后重建" };
    editor.updateBlock(b, bnBlock);
    const updated = editor.document.find(x => x.id === id);
    return { ok: true, block: window.__alongsideBN._protoBlock(updated, true) };
  }, { ok: false, error: "编辑器未初始化" }),

  /* §6 delete_block */
  delete_block: (args = {}) => withEditor(editor => {
    const { id } = args;
    const b = editor.document.find(x => x.id === id);
    if(!b) return { ok: false, error: similarIdHint(id, editor.document) + "找不到块: " + id };
    editor.removeBlocks([b]);
    return { ok: true };
  }, { ok: false, error: "编辑器未初始化" }),

  /* §7 move_block：position {before|after}。BN 0.54 无任意位置移动 API——
     删除+插入+id 回写合成（身份经 updateBlock patch id 保留）。 */
  move_block: (args = {}) => withEditor(editor => {
    const { id, position = {} } = args;
    const doc = editor.document;
    const b = doc.find(x => x.id === id);
    if(!b) return { ok: false, error: similarIdHint(id, doc) + "找不到块: " + id };
    const targetId = position.before || position.after;
    if(!targetId) return { ok: false, error: "position.before/after 必填一个" };
    if(targetId === id) return { ok: false, error: "移动起点和终点相同" };
    const dest = doc.find(x => x.id === targetId);
    if(!dest) return { ok: false, error: similarIdHint(targetId, doc) + "找不到目标块: " + targetId };
    const origId = b.id;
    editor.removeBlocks([b]);
    const destNow = editor.document.find(x => x.id === targetId);
    if(!destNow){
      editor.insertBlocks([b], editor.document[0], "before");
      return { ok: false, error: "移动后目标块丢失，已恢复原位" };
    }
    const [ins] = editor.insertBlocks([{ ...b }], destNow, position.before ? "before" : "after");
    try{ editor.updateBlock(ins, { id: origId }); }catch(e){}
    return { ok: true };
  }, { ok: false, error: "编辑器未初始化" }),

  /* §8 transform_block：段落/文本 ↔ mindmap/diagram/heading/quote/表格等表示形式切换 */
  transform_block: (args = {}) => withEditor(editor => {
    const { id, targetType } = args;
    const b = editor.document.find(x => x.id === id);
    if(!b) return { ok: false, error: "找不到块: " + id };
    const plain = window.__alongsideBN._protoBlock(b, true).data;
    let bnBlock = null;
    const textSrc = typeof plain.text === "string" ? plain.text : "";
    if(targetType === "mindmap") bnBlock = { type: "mindmap", content: textSrc };
    else if(targetType === "diagram") bnBlock = { type: "diagram", props: { engine: "mermaid" }, content: textSrc };
    else if(targetType === "heading") bnBlock = { type: "heading", props: { level: (plain.level || 2) }, content: textSrc };
    else if(targetType === "paragraph") bnBlock = { type: "paragraph", content: textSrc };
    else if(targetType === "quote") bnBlock = { type: "quote", content: textSrc };
    else if(targetType === "checkListItem") bnBlock = { type: "checkListItem", content: textSrc };
    else if(targetType === "bulletListItem") bnBlock = { type: "bulletListItem", content: textSrc };
    else if(targetType === "numberedListItem") bnBlock = { type: "numberedListItem", content: textSrc };
    else if(targetType === "codeBlock") bnBlock = { type: "codeBlock", content: textSrc };
    if(!bnBlock) return { ok: false, error: "不支持的 transform 目标: " + targetType };
    /* 单块 transform 用 updateBlock（保 id 身份，符合 §8 "Runtime 完成"语义） */
    editor.updateBlock(b, bnBlock);
    const updated = editor.document.find(x => x.id === id);
    return { ok: true, block: window.__alongsideBN._protoBlock(updated, true) };
  }, { ok: false, error: "编辑器未初始化" }),

  /* §9 batch：预演（全部 op 先校验可执行）→ 依序执行 → 任一失败回滚快照。
     返回 {ok, results} 或 {ok:false, error, failedIndex}。 */
  batch: (args = {}) => withEditor(editor => {
    const { operations } = args;
    if(!Array.isArray(operations) || !operations.length) return { ok: false, error: "operations 必须是非空数组" };
    const snapshot = JSON.parse(JSON.stringify(editor.document));
    const proto = window.__alongsideBN;
    /* 预演：逐 op 校验（只查目标存在性，不落盘） */
    const docNow = () => editor.document;
    for(let i = 0; i < operations.length; i++){
      const op = operations[i] || {};
      const name = op.op;
      if(["update_block", "delete_block", "move_block", "transform_block"].includes(name)){
        if(!op.id || !docNow().find(x => x.id === op.id))
          return { ok: false, error: "第 " + (i+1) + " 条操作找不到块: " + op.id, failedIndex: i };
      }
      if(name === "insert_block" && (!op.block || !op.block.type))
        return { ok: false, error: "第 " + (i+1) + " 条 insert_block 缺 block.type", failedIndex: i };
      if(name === "move_block" && op.position && op.position.before === op.id && op.position.after === op.id)
        return { ok: false, error: "第 " + (i+1) + " 条移动起点终点相同", failedIndex: i };
    }
    /* 执行 */
    const results = [];
    for(let i = 0; i < operations.length; i++){
      const op = operations[i];
      try{
        let res;
        if(op.op === "insert_block") res = proto.insert_block(op);
        else if(op.op === "update_block") res = proto.update_block(op);
        else if(op.op === "delete_block") res = proto.delete_block(op);
        else if(op.op === "move_block") res = proto.move_block(op);
        else if(op.op === "transform_block") res = proto.transform_block(op);
        else res = { ok: false, error: "不支持的操作: " + op.op };
        if(!res.ok){
          /* 回滚 */
          const restored = snapshot.map(b => b);   // BN 块 JSON
          editor.replaceBlocks(editor.document, restored);
          return { ok: false, error: res.error, failedIndex: i, results };
        }
        results.push(res);
      }catch(e){
        editor.replaceBlocks(editor.document, JSON.parse(JSON.stringify(snapshot)));
        return { ok: false, error: (e && e.message) || String(e), failedIndex: i, results };
      }
    }
    return { ok: true, results };
  }, { ok: false, error: "编辑器未初始化" }),
};

/* Slash 菜单：默认项 + 高级块（diagram/mindmap），按查询过滤 */
function buildSlashMenuItems(editor, query){
  const defaults = getDefaultReactSlashMenuItems(editor);
  const custom = getAlongsideSlashMenuItems(editor).filter(it => !defaults.some(d => d.title === it.title));
  const all = [...defaults, ...custom];
  if(!query) return all;
  const q = query.toLowerCase();
  return all.filter(it =>
    it.title.toLowerCase().includes(q) ||
    (it.aliases || []).some(a => a.toLowerCase().includes(q)) ||
    (it.subtext || "").toLowerCase().includes(q)
  );
}

/* ---------- shell：主文件持有的"pmView"替身 ---------- */
/* markdown → BN blocks（走 core 的 markdownToHTML + 编辑器 HTML 导入，保真度最好）。
   自定义块词汇：```mermaid 围栏 → diagram 块；【思维导图（缩进即层级）】头 → mindmap 块
   （与 blockToMarkdown 的导出形态互为逆变换）。 */
function extractCustomBlocks(md){
  const out = [];
  const lines = String(md || "").split("\n");
  let i = 0;
  while(i < lines.length){
    const L = lines[i];
    if(/^<!-- alongside-diagram-layout: (tree|radial) -->$/.test(L.trim()) && /^(?:`{3,}|~{3,})\s*mermaid(?:\s.*)?$/i.test((lines[i + 1] || "").trim())){ i++; continue; }
    const mf = L.trim().match(/^(`{3,}|~{3,})\s*mermaid(?:\s.*)?$/i);
    if(mf){
      const fChar = mf[1][0], fLen = mf[1].length;
      const closeRe = new RegExp("^" + fChar + "{" + fLen + ",}\\s*$");
      const layout = (lines[i - 1] || "").trim() === "<!-- alongside-diagram-layout: radial -->" ? "radial" : "tree";
      const code = [];
      i++;
      while(i < lines.length && !closeRe.test(lines[i].trim())){ code.push(lines[i]); i++; }
      i++;   // 跳过收尾围栏
      out.push({ type: "diagram", props: { engine: "mermaid", layout }, content: code.join("\n") });
      continue;
    }
    if(/^【思维导图（缩进即层级）】\s*$/.test(L.trim())){
      const body = [];
      i++;
      while(i < lines.length && lines[i].trim() && !/^```/.test(lines[i].trim())){ body.push(lines[i]); i++; }
      out.push({ type: "mindmap", content: body.join("\n") });
      continue;
    }
    out.push({ __raw: L });
    i++;
  }
  return out;
}
/* 缩进文本（旧导图词汇的 body）→ mermaid mindmap 语法行。
   ()[]{} 在 mindmap 语法里是节点形状记号，正文出现会破坏解析——替换为全角。 */
function mindmapLinesToMermaid(body){
  const clean = body.filter(l => l.trim());
  if(!clean.length) return null;
  const shapeSafe = t => t.replace(/[()[\]{}]/g, m => ({ "(": "（", ")": "）", "[": "【", "]": "】", "{": "｛", "}": "｝" }[m]));
  const nodes = clean.map(l => {
    const ws = ((l.match(/^\s*/) || [""])[0]).replace(/\t/g, "  ");
    return { level: Math.floor(ws.length / 2), text: shapeSafe(l.trim()) || "…" };
  });
  const base = nodes[0].level;
  const out = ["mindmap", "  root((" + nodes[0].text + "))"];
  for(let k = 1; k < nodes.length; k++){
    const rel = Math.max(1, nodes[k].level - base);
    out.push("  ".repeat(rel + 1) + nodes[k].text);
  }
  return out;
}

/* 模型 markdown 预归一（edit_workspace 的 markdown 参数）：
   1. `> [!ALONGSIDE] 导图` 块引用词汇 → 【思维导图（缩进即层级）】（extractCustomBlocks 识别）
   2. `> [!tip|warn|note] 标题` 提示块 → 普通引用 + 粗体首行（标记本身不泄漏为可见正文）
   3. 表格容错：行间夹空行合并；缺分隔行时按表头列数自动补 `| --- |` */
function normalizeToolMarkdown(md){
  const lines = String(md || "").split("\n");
  const out = [];
  const isPipe = s => /^\s*\|/.test(s);
  const isSep = s => /^\s*\|?[\s:|-]+\|?\s*$/.test(s) && /[-:]/.test(s);
  let i = 0;
  while(i < lines.length){
    const L = lines[i];
    /* 1. 思维导图块引用词汇（统一译成 mermaid mindmap——不再落地原始缩进 markdown） */
    if(/^\s*>\s*\[!ALONGSIDE\]/i.test(L)){
      i++;
      const body = [];
      while(i < lines.length && /^\s*>/.test(lines[i])){
        const raw = lines[i].replace(/^\s*>\s?/, "");
        if(/^<!--\s*\/ALONGSIDE\s*-->$/.test(raw.trim())){ i++; break; }
        const m = raw.match(/^(\s*)[-*+]\s+(.*)$/);
        if(m) body.push("  ".repeat(Math.floor(m[1].replace(/\t/g, "  ").length / 2)) + m[2].trim());
        else if(raw.trim()) body.push(/^\s*\|/.test(raw) ? raw : raw.trim());
        i++;
      }
      /* 表格被 [!ALONGSIDE] 包装：解包为普通表格行，别做成导图 */
      const nonEmpty = body.filter(l => l.trim());
      const pipeRows = nonEmpty.filter(l => /^\s*\|/.test(l));
      if(pipeRows.length && pipeRows.length === nonEmpty.length){ out.push(...pipeRows); continue; }
      const mm = mindmapLinesToMermaid(body);
      if(mm){ out.push("```mermaid", ...mm, "```"); }
      continue;
    }
    /* 1b. 旧导出词汇【思维导图（缩进即层级）】同样译成 mermaid（历史快照回喂不吃亏） */
    if(/^【思维导图（缩进即层级）】\s*$/.test(L.trim())){
      i++;
      const body = [];
      while(i < lines.length && lines[i].trim() && !/^```/.test(lines[i].trim())){ body.push(lines[i]); i++; }
      const mm = mindmapLinesToMermaid(body);
      if(mm){ out.push("```mermaid", ...mm, "```"); }
      continue;
    }
    /* 2. 提示块标记 → 粗体标题（tone 语义在 BN 内核里由 quote 承载，标记不留正文） */
    const cm = L.match(/^\s*>\s*\[!(tip|warn|warning|note|info)\]\s*(.*)$/i);
    if(cm){
      const title = cm[2].trim();
      const zh = { tip: "提示", warn: "注意", warning: "注意", note: "说明", info: "说明" }[cm[1].toLowerCase()];
      out.push("> **" + (title || zh) + "**");
      i++;
      continue;
    }
    /* 3. 表格容错：连续 | 行收拢（去掉中间空行），缺分隔行补 */
    if(isPipe(L)){
      const tbl = [];
      while(i < lines.length){
        if(isPipe(lines[i])){ tbl.push(lines[i]); i++; continue; }
        if(!lines[i].trim() && isPipe(lines[i + 1] || "")){ i++; continue; }   // 行间空行：后面还是 | 行则并入
        break;
      }
      if(tbl.length >= 2 && !isSep(tbl[1])){
        const cols = tbl[0].replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").length;
        tbl.splice(1, 0, "|" + Array(Math.max(1, cols)).fill(" --- ").join("|") + "|");
      }
      out.push(...tbl);
      continue;
    }
    out.push(L);
    i++;
  }
  return out.join("\n");
}
/* ==高亮== / ==高亮=={color} 不是标准 markdown，marked 原样放行会泄漏成正文。
   HTML 层转成 BN 原生高亮语法（span style background-color，取值用 BN 调色板色名；
   实测 BN 0.54 只认 style，不认 data-background-color/mark）。 */
function withHighlightHTML(md){
  return markdownToBlockNoteHTML(md);
}
/* 判断纯文本剪贴板是否包含明确的 Markdown 结构（用于从 Typora/ChatGPT/VS Code 粘贴时自动富文本化）。
   仅在含明确块级语法（标题/列表/引用/围栏/表格/分隔线）或成对行内强调/链接时触发，普通纯文本不劫持。 */
function looksLikeRichMarkdown(text){
  const s = String(text || "").replace(/\r\n?/g, "\n").trim();
  if(!s) return false;
  const lines = s.split("\n");
  if(lines.length >= 2){
    let signals = 0;
    for(const l of lines){
      if(/^ {0,3}#{1,6}\s+\S/.test(l)) signals += 2;
      else if(/^ {0,3}(?:`{3,}|~{3,})/.test(l)) signals += 2;
      else if(/^ {0,3}>\s+\S/.test(l)) signals += 1;
      else if(/^ {0,3}(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)\S/.test(l)) signals += 1;
      else if(/^\s*\|?[\s:|-]+\|?\s*$/.test(l) && l.includes("|") && l.includes("-")) signals += 2;
      else if(/^ {0,3}(?:---+|\*\*\*+|___+)\s*$/.test(l)) signals += 1;
      if(signals >= 2) return true;
    }
  }
  return /\*\*[^*\n]+\*\*|~~[^~\n]+~~|==[^=\n]+==|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/.test(s);
}
async function mdToBlocks(editor, md){
  const text = normalizeToolMarkdown(String(md || ""));
  if(!text.trim()) return [];
  /* 先切自定义块段，剩余 markdown 走标准链路再按原顺序拼回 */
  const segs = extractCustomBlocks(text);
  if(segs.some(s2 => s2.type)){
    const out = [];
    let rawBuf = [];
    const flush = async () => {
      if(!rawBuf.length) return;
      const raw = rawBuf.join("\n");
      rawBuf = [];
      if(!raw.trim()) return;
      try{
        const blocks = await editor.tryParseHTMLToBlocks(withHighlightHTML(raw));
        if(blocks && blocks.length){ out.push(...blocks); return; }
      }catch(e){}
      raw.trim().split(/\n/).filter(Boolean).forEach(t => out.push({ type: "paragraph", content: t }));
    };
    for(const seg of segs){
      if(seg.type){ await flush(); out.push(seg); }
      else rawBuf.push(seg.__raw);
    }
    await flush();
    return out;
  }
  try{
    const blocks = await editor.tryParseHTMLToBlocks(withHighlightHTML(text));
    if(blocks && blocks.length) return blocks;
  }catch(e){ console.warn("[BN] markdown→blocks 失败，按行拆段:", e && e.message); }
  return text.split(/\n{2,}/).filter(Boolean).map(t => ({ type: "paragraph", content: t }));
}
const plainOf = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : String(b.content || "");

/* BN 0.54 的 PM EditorView 藏在 _tiptapEditor 下 */
const viewOf = getProseMirrorView;

const stubDoc = {
  childCount: 0,
  forEach(){},
  textContent: "",
  content: { size: 0, content: [] },
  resolve(){ throw new Error("编辑器未就绪"); },
};
function makeShell(){
  return {
    /* 启动期主文件会同步读 state.doc（日志/判断）：未就绪时给桩，避免启动分支误判失败 */
    get state(){ return withEditor(e => (viewOf(e) ? viewOf(e).state : { doc: stubDoc }), { doc: stubDoc }); },
    get dom(){ return ctx.host?.querySelector(".bn-container") || ctx.host; },
    focus(){ withEditor(e => e.focus()); },
    hasFocus(){ return withEditor(e => { const v = viewOf(e); return !!(v && v.hasFocus && v.hasFocus()); }, false); },
    /* BN 底层就是 PM：挂载后直通其 EditorView（dispatch/posAtDOM/coordsAtPos 等） */
    dispatch(...a){ return withEditor(e => { const v = viewOf(e); return v ? v.dispatch(...a) : undefined; }, undefined); },
    posAtDOM(...a){ return withEditor(e => { const v = viewOf(e); return v ? v.posAtDOM(...a) : 0; }, 0); },
    coordsAtPos(...a){ return withEditor(e => { const v = viewOf(e); return v ? v.coordsAtPos(...a) : { left: 0, top: 0, bottom: 0, right: 0 }; }, { left: 0, top: 0, bottom: 0, right: 0 }); },
  };
}

/* ---------- HTML/markdown → blocks ---------- */
/* 旧笔记传输语法 → 标准 HTML（统一架构：组件词汇只活在传输层，落地即标准节点）。
   BN HTML 导入的 checklist 语法是 <li><input type="checkbox" checked>。 */
/* ---------- React 岛 ---------- */
function EditorIsland({ shell }){
  const [nativeTouchSelection, setNativeTouchSelection] = useState(usesNativeTouchSelection);
  useEffect(() => {
    /* 块菜单避让聊天气泡：floating-ui 感知不到 bubble，见 drag-menu-boundary.js */
    return installDragMenuBoundarySense();
  }, []);
  useEffect(() => {
    const query = matchMedia(MOBILE_SELECTION_QUERY);
    const update = () => setNativeTouchSelection(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, []);
  /* TrailingNodeExtension：文末常驻空段（旧行为——点击尾段续写）；BN 默认不启用。
     alongsideSchema：16 种块（默认块 + diagram Mermaid 图表 + mindmap 思维导图） */
  const editor = useCreateBlockNote({
    schema: alongsideSchema,
    extensions: [new TrailingNodeExtension()],
    /* BlockNote 0.58 默认 hoverMargin=0；编辑器 .bn-editor padding-inline:0 时
       左侧六点拖拽句柄落在编辑器边界外，需留出左侧悬停感应带。 */
    sideMenu: { hoverMargin: 56 },
    /* 空段落不放占位提示（"输入 / 使用命令"干扰心流；斜杠菜单仍正常弹出）。
       类型占位（标题/列表）保留：只在用户已显式建块时出现，是上下文不是广告。 */
    placeholders: { default: "", emptyDocument: "" },
    /* 粘贴/拖放文件上传（2026-10-02 用户反馈：桌面复制图片无法粘贴——
       BN 的 handleFileInsertion 在无 uploadFile 时静默 return，仅 console.warn）。
       File → dataUrl → POST /api/upload_image（桥接侧写 IMG_DIR + image_owners
       归属，与 AI 插图同一媒体管道）→ 返回 /images/... 稳定地址。
       图片/音视频由 BN 自动选对应块型；其余文件（xlsx/docx/pdf/zip…）
       落通用 file 附件块，服务端强下载不内联渲染。 */
    uploadFile: async (file, blockId) => {
      try {
        if (file.size > 100 * 1024 * 1024) throw new Error("附件超过 100MB 上传上限");   /* fail fast（OCR#25）：先编码再被服务端拒绝会白耗 ~2 倍内存 */
        const mime = file.type || "application/octet-stream";   /* 未知扩展名文件 FileReader 会产出 data:;base64，服务端拒收——补缺省 */
        const dataUrl = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.onerror = () => reject(new Error("读取文件失败"));
          r.readAsDataURL(file);
        });
        /* 统一重建前缀（OCR#23）：旧条件 replace 对 data:;base64, 产出双分号
           （data:mime;;base64,），服务端必拒——恰好是缺省分支要救的场景 */
        const tok = localStorage.getItem("alongside_bridge_token") || "";
        const res = await fetch("/api/upload_image", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Alongside-Token": tok },
          signal: AbortSignal.timeout(120000),   /* OCR#35：裸 fetch 无超时会永久锁死占位块 */
          body: JSON.stringify({ dataUrl: "data:" + mime + ";base64," + dataUrl.split(",").pop() }),
        });
        if (!res.ok) {
          let msg = "附件上传失败(" + res.status + ")";
          try { msg = (await res.json()).error || msg; } catch {}
          throw new Error(msg);
        }
        const data = await res.json();
        if (!data || !data.url) throw new Error("文件上传返回无效");
        return data.url;
      } catch (err) {
        /* BN 粘贴流程先插无 URL 占位块再等 uploadFile；拒绝时占位块残留成坏图块，
           这里自行清掉，并经宿主 toast 提示（BN 内部 void 掉了拒绝，只会打 console）。 */
        try {
          const block = blockId && editor.getBlock(blockId);
          if (block && !block.props.url) editor.removeBlocks([block]);
        } catch {}
        try { window.dispatchEvent(new CustomEvent("alongside-toast", { detail: "附件粘贴失败：" + (err && err.message || err) })); } catch {}
        throw err;
      }
    },
  });
  /* Excel/网页表格粘贴预处理（2026-10-02）：BN 0.54 的 HTML→块转换器无法把
     外部 <table> 转成表格块（实测静默丢弃），TSV 也只落纯文本。独立 effect 在
     document 捕获阶段先于 BN 处理：识别 HTML 表格/规整 TSV/Markdown 表格，
     自行转成可编辑的 BN table 块。光标已在表格内/选区非折叠/代码块内/
     BN 内部回传（blocknote/html）/含文件时让路，不劫持。
     注意：绝不可并入下方挂载 effect——那里 early-return 会把种子回放/Tab 补行
     等后续逻辑全部变成死代码（2026-10-02 事故：恢复后编辑器恒为空段）。 */
  useEffect(() => {
    const tablePaste = (ev) => {
      try {
        if (!editor.isEditable || ctx.locked) return;                   /* 只读/生成锁定期间禁止劫持粘贴 */
        const dt = ev.clipboardData;
        if (!dt || dt.types.includes("Files") || dt.types.includes("blocknote/html") || dt.types.includes("vscode-editor-data")) return;
        if (!dt.types.includes("text/html") && !dt.types.includes("text/plain")) return;
        const sel = window.getSelection();
        const anchorEl = sel && sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
        if (!anchorEl || !editor.domElement || !editor.domElement.contains(anchorEl)) return;
        if (!sel.isCollapsed) return;                                  /* 带选区替换的粘贴交还原生 */
        if (anchorEl.closest("table, textarea, input")) return;         /* 光标已在表格或源码输入框内 */
        const cur = editor.getTextCursorPosition().block;
        if (!cur) return;                                               /* OCR#34：光标块缺失时不许劫持粘贴 */
        if (cur.type === "codeBlock" || cur.type === "diagram" || cur.type === "mindmap") return; /* 代码/图表/导图块保持原样 */
        let rows = null;
        const html = dt.types.includes("text/html") ? dt.getData("text/html") : "";
        if (html && /<table[\s>]/i.test(html)) {
          rows = htmlTableRows(html);
          if (!rows) return; // 混合 HTML 交给原生粘贴，不再取纯文本副本覆盖。
        }
        if (!rows) {
          const text = dt.types.includes("text/plain") ? dt.getData("text/plain") : "";
          rows = rowsFromTsv(text) || rowsFromMarkdownTable(text);
        }
        const empty = cur.type === "paragraph"
          && (!Array.isArray(cur.content) || cur.content.length === 0 || cur.content.every(c => c.type === "text" && !(c.text || "").length))
          && (!cur.children || !cur.children.length);
        if (rows && rows.length && rows[0].length) {
          /* OCR#34：纯构造全部完成后再 preventDefault——构造失败仍走原生粘贴 */
          const rowsData = rows.map(r => ({ cells: r.map(cell => [{ type: "text", text: cell, styles: {} }]) }));
          const block = { type: "table", content: { type: "tableContent", headerRows: rows.length >= 2 ? 1 : 0, columnWidths: rows[0].map(() => undefined), rows: rowsData } };
          ev.preventDefault();
          ev.stopPropagation();
          if (empty) editor.replaceBlocks([cur], [block]);
          else editor.insertBlocks([block], cur, "after");
          return;
        }
        /* 纯文本 Markdown 粘贴（如从 Typora/AI 对话/VS Code 复制整段含标题、表格、列表、CJK 加粗的 Markdown）：
           仅在无 text/html 时接管，走与导入同源的 CJK+GFM 管线，避免粘贴成满屏 # 和 **。 */
        const plain = dt.types.includes("text/plain") ? dt.getData("text/plain") : "";
        if (!html && looksLikeRichMarkdown(plain)) {
          ev.preventDefault();
          ev.stopPropagation();
          mdToBlocks(editor, plain).then(blocks => {
            if (!blocks || !blocks.length) return;
            // 解析期间可能继续输入，不能用过期的空段落快照覆盖新内容。
            const live = editor.getBlock(cur.id);
            if (!live) return;
            if (empty && live.type === "paragraph" && !live.content?.length && !live.children?.length)
              editor.replaceBlocks([live], blocks);
            else editor.insertBlocks(blocks, live, "after");
          }).catch(() => {});
        }
      } catch (e) { /* 预处理失败不阻断原生粘贴 */ }
    };
    document.addEventListener("paste", tablePaste, true);
    return () => document.removeEventListener("paste", tablePaste, true);
  }, [editor]);
  const mounted = useRef(false);
  useEffect(() => {
    if(mounted.current) return;
    mounted.current = true;
    ctx.editor = editor;
    /* 生成锁跨重挂恢复（2026-10-09 用户反馈：生成中仍可编辑）：setEditorHTML/
       setDocument 重挂后新 editor 实例默认 isEditable=true，若不在此恢复 ctx.locked，
       生成期间任何重挂（冲突恢复/撤销/示例笔记）都会静默解锁。 */
    if(ctx.locked){ try{ editor.isEditable=false; }catch(e){} }
    injectFocusStyle();
    bindFocusEvents();
    bindAnchorEvents();
    /* 表格末格 Tab 补行（structureKeymap BN 版）：BN 免费版不含此键位 */
    try{
      const _keyView = getProseMirrorView(editor); if(_keyView) _keyView.dom.addEventListener("keydown", ev => {
        if(ev.key !== "Tab" || ev.shiftKey) return;
        const tt = getTiptapEditor(editor);
        const view = tt.view;
        const state = view.state;
        /* 当前选区是否在表格最后一行的最后一格 */
        const $from = state.selection.$from;
        let depth = $from.depth, tableInfo = null;
        for(; depth > 0; depth--){
          const node = $from.node(depth);
          if(node.type.name === "table" || node.type.name === "tableRow"){
            /* 向上找 table 节点与行/格索引 */
            let tableDepth = depth, rowDepth = null;
            for(let d = depth; d > 0; d--){
              const n2 = $from.node(d);
              if(n2.type.name === "table"){ tableDepth = d; }
              if(n2.type.name === "tableRow" && rowDepth === null){ rowDepth = d; }
            }
            if(tableDepth && rowDepth){
              const table = $from.node(tableDepth);
              const rowIndex = $from.index(tableDepth);
              const cellIndex = $from.index(rowDepth);
              const rows = table.childCount;
              const row = $from.node(rowDepth);
              if(rowIndex === rows - 1){
                /* 是最后一行：rowDepth 下的 index 才是格索引 */
                const cols = row.childCount;
                if(cellIndex === cols - 1){
                  addRowAfter(state, view.dispatch);
                  ev.preventDefault();
                }
              }
            }
            break;
          }
        }
      });
    }catch(e){}
    try{ editor.onSelectionChange(refreshFocusDecorations); }catch(e){}
    /* undo 门控：深度不高于基线（全量替换后）时不允许穿越撤销 */
    const rawUndo = editor.undo.bind(editor);
    const gatedUndo = () => {
      const cur = historyDepths();
      if(!cur || cur.done <= undoBaseline.done) return false;
      rawUndo();
      return true;
    };
    try{ editor.undo = gatedUndo; }catch(e){}

    /* 专注模式 decoration 插件：tiptap Editor.registerPlugin（view.registerPlugin 不存在于 tiptap 封装） */
    const gen = ctx.remountCounter;   // 重挂代际：播种完成前若有更新的重挂，本岛静默退出
    (async () => {
      for(let i = 0; i < 50 && !getProseMirrorView(editor); i++) await new Promise(r => setTimeout(r, 50));
      try{
        const tt = getTiptapEditor(editor);
        if(tt && tt.registerPlugin && !tt.view.state.plugins.some(p => p.key === focusKey.key)) tt.registerPlugin(focusPlugin);
        if(tt && tt.registerPlugin && !tt.view.state.plugins.some(p => p.key === findKey.key)) tt.registerPlugin(findPlugin);
        if(tt && tt.registerPlugin && !tt.view.state.plugins.some(p => p.key === codeCopyKey.key)) tt.registerPlugin(codeCopyPlugin);
        if(tt && tt.registerPlugin && !tt.view.state.plugins.some(p => p.key === mathKey.key)) tt.registerPlugin(mathPlugin);
        if(tt && tt.registerPlugin && !tt.view.state.plugins.some(p => p.key === collapseKey.key)) tt.registerPlugin(collapsePlugin);
        if(tt && tt.registerPlugin && !tt.view.state.plugins.some(p => p.key === editGuardKey.key)) tt.registerPlugin(editGuardPlugin);
        if(tt && tt.registerPlugin && !tt.view.state.plugins.some(p => p.key === anchorPluginKey.key)) tt.registerPlugin(anchorPlugin);
        if(tt && tt.registerPlugin && !tt.view.state.plugins.some(p => p.key === proposalHighlightKey.key)) tt.registerPlugin(proposalHighlightPlugin);
        if(ctx.proposalHighlight && tt && tt.view){
          tt.view.dispatch(tt.view.state.tr.setMeta(proposalHighlightKey, ctx.proposalHighlight).setMeta("addToHistory", false));
        }
      }catch(e){ console.error("[BN] decoration 插件注册失败: " + (e && e.message)); }
      if(ctx.remountCounter !== gen) return;   // 已被更新的 setEditorHTML 接管
      if(ctx.pendingHtml != null || ctx.pendingDocument){
        const seed = ctx.pendingHtml;
        const blocks = ctx.pendingDocument ? ctx.pendingDocument.blocks : await htmlToBlocks(editor, seed);
        if(ctx.remountCounter !== gen) return;
        editor.replaceBlocks(editor.document, blocks);
        ctx.pendingHtml = null;
        ctx.pendingDocument = null;
        markSettled();
        try{ ctx.callbacks.onReplaced && ctx.callbacks.onReplaced(seed); }catch(e){ console.error("[BN] onReplaced 回调失败: " + (e && e.message)); }
        return;
      }
      markSettled();
    })().catch(markSettleFailed);
  }, [editor]);
  return React.createElement(BlockNoteView, {
    editor,
    theme: "light",
    slashMenu: false,
    formattingToolbar: false,
    /* 修复（回归 formatting）：桌面分支我们自绘 SideMenuController（56cce34，
       为了 zIndex 44 压过讨论按钮），需禁用内建否则双份句柄 portal；
       移动端（nativeTouchSelection）不渲染自绘控制器，内建必须保留——
       窄屏六点色盘菜单靠它（regression-formatting 162 行场景）。 */
    sideMenu: nativeTouchSelection ? undefined : false,
    onChange: () => {
      /* 文档变化后块 id 集合可能变化：刷新专注 decoration */
      if(ctx.focusOn) setTimeout(refreshFocusDecorations, 30);
      /* 播种/挂载期间的变更不外发：主文件的保存/停顿观察只关心用户与工具的真实修改 */
      if(!ctx.settled) return;
      /* 内容等值守卫（2026-10-08）：isEditable 切换（生成锁定/解锁）会让 BN/PM 发出
         docChanged=true 的空 transaction（尾段扩展重算），内容实际未变——不过滤会让
         主文件把它计为用户编辑（revision++，workspaceScope 失效→工具续跑被拒，
         toolctx 回归实锚）并在生成中误触旧中断兜底。序列化对比，相同即丢弃。 */
      try{
        const docJson=JSON.stringify(editor.document);
        if(ctx.lastDocJson===docJson) return;
        ctx.lastDocJson=docJson;
      }catch(e){ /* 序列化失败不阻断主路径 */ }
      /* 兼容旧签名 (tr, newState)：主文件回调读 state.doc 等 PM 字段 */
      try{ ctx.callbacks.onTransaction?.({ docChanged: true, getMeta: () => null }, viewOf(editor) ? viewOf(editor).state : undefined); }catch(e){ console.error("[BN] onTransaction 回调失败: " + (e && (e.message || e)) + " @ " + (e && e.stack && String(e.stack).split("\n")[1] || "")); }
    },
  }, nativeTouchSelection ? null : React.createElement(FormattingToolbarController, {
    // Above the host discussion buttons (40), including the nested heading menu.
    floatingUIOptions: { elementProps: { style: { zIndex: 44 } } },
  }), nativeTouchSelection ? null : React.createElement(SideMenuController, {
    /* BN 拖拽句柄（块左侧六点）：此前未挂载——图片只能右键操作不能拖动
       （2026-10-01 用户报告拖不动）。zIndex 与格式栏同级，低于讨论按钮。 */
    floatingUIOptions: { elementProps: { style: { zIndex: 44 } } },
  }), React.createElement(SuggestionMenuController, {
    triggerCharacter: "/",
    getItems: async query => buildSlashMenuItems(editor, query),
  }));
}
