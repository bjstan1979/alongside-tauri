/* BlockNote 编辑器岛：React 只活在 #pmHost 内，气泡/桥接/会话层保持原生。
   对外维持 window.__alongsidePM 契约（旧主文件渐进迁移），同时暴露 window.__alongsideBN（AI Block Protocol）。 */
import { createRoot } from "react-dom/client";
import React, { useEffect, useRef } from "react";
import { useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import { blocksToMarkdown, markdownToBlocks, markdownToHTML, TrailingNodeExtension } from "@blocknote/core";
import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
import * as AIProtocol from "./ai-protocol.js";
import { alongsideSchema, getAlongsideSlashMenuItems } from "./advanced-blocks.js";

/* ---------- 兼容层状态 ---------- */
const ctx = {
  editor: null,          // BlockNote editor 实例（创建即有，view 挂载后才可访问 PM 层）
  host: null,
  callbacks: {},
  pendingHtml: null,
  settled: false,        // 播种完成且视图挂载：此后 onChange 才向主文件发事务回调
  focusOn: false,        // 专注模式
  root: null,            // React root（硬重挂复用）
  shell: null,
  remountCounter: 0,
};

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
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { addRowAfter } from "prosemirror-tables";

const focusKey = new PluginKey("alongsideFocus");
const focusPlugin = new Plugin({
  key: focusKey,
  state: {
    init: () => ({ on: false, curId: null }),
    apply(tr, val){
      const m = tr.getMeta(focusKey);
      if(m !== undefined) return { on: !!m.on, curId: m.curId !== undefined ? m.curId : null };
      return val;
    },
  },
  props: {
    decorations(state){
      const v = focusKey.getState(state);
      if(!v || !v.on || !v.curId) return null;
      const decos = [];
      const doc = state.doc;
      /* 顶层结构：doc > blockGroup > blockContainer(firstChild.attrs.id = BN 块 id) */
      doc.forEach(group => {
        if(group.type.name !== "blockGroup") return;
        /* blockGroup 在 doc 中占 pos 0..group.nodeSize（开标签 1），其 children 从绝对 pos 1 开始 */
        let pos = 1;
        group.forEach(bc => {
          if(bc.type.name === "blockContainer"){
            const id = bc.attrs && bc.attrs.id;
            if(id && id !== v.curId){
              /* node decoration 的范围是节点自身 [pos, pos+nodeSize]，
                 blockContainer 的 wrapper 层不透明，dim 加在其上即整个块降透明 */
              decos.push(Decoration.node(pos, pos + bc.nodeSize, { class: "focus-dim" }));
            }
          }
          pos += bc.nodeSize;
        });
      });
      return DecorationSet.create(doc, decos);
    },
  },
});

/* 光标/开关变化 → dispatch meta 更新 decoration（无 doc 变化，不进撤销栈） */
function refreshFocusDecorations(){
  if(!ctx.editor) return;
  const view = ctx.editor._tiptapEditor && ctx.editor._tiptapEditor.view;
  if(!view || !view.state) return;
  let curId = null;
  try{ curId = ctx.editor.getTextCursorPosition().block.id; }catch(e){}
  const prev = focusKey.getState(view.state) || {};
  if(prev.on === !!ctx.focusOn && prev.curId === curId) return;
  view.dispatch(view.state.tr.setMeta(focusKey, { on: !!ctx.focusOn, curId }).setMeta("addToHistory", false));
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

/* ---------- 对外 API：window.__alongsidePM 兼容面 ---------- */
const api = {
  schema: null,   /* BN 默认 schema：协议工具直接走 editor.blockSchema */
  /* 启动：同步返回 shell；BN 异步挂载完成后回放种子内容并开始回调 */
  createPMEditor(host, seedHtml, { onTransaction, onReplaced } = {}){
    ctx.host = host;
    ctx.callbacks.onTransaction = onTransaction;
    ctx.callbacks.onReplaced = onReplaced || null;
    ctx.pendingHtml = seedHtml || null;
    ctx.settled = false;
    ctx.root = createRoot(host);
    const shell = makeShell();
    ctx.shell = shell;
    ctx.root.render(React.createElement(EditorIsland, { shell }));
    return shell;
  },
  /* 全量替换：硬重挂编辑器岛（新文档新撤销栈，等价旧内核 resetHistory；主文件 setEditorHTML/切笔记/撤销共用）。
     同步返回 true，落地异步；落地后回调 onReplaced(原始 html) 供主文件更新种子与修订。 */
  setEditorHTML: (html) => {
    if(!ctx.root || !ctx.shell) return false;
    ctx.pendingHtml = html == null ? "" : String(html);
    ctx.settled = false;
    ctx.remountCounter++;
    ctx.root.render(React.createElement(EditorIsland, { key: "bn-" + ctx.remountCounter, shell: ctx.shell }));
    return true;
  },
  getTitleText: () => withEditor(editor => {
    const first = editor.document[0];
    return first && first.type === "heading" ? blockToPlainText(first) : "";
  }, ""),
  setTitleText: (view, text) => withEditor(editor => {
    const first = editor.document[0];
    if(first && first.type === "heading") editor.updateBlock(first, { content: text });
    else editor.insertBlocks([{ type: "heading", props: { level: 1 }, content: text }], editor.document[0], "before");
    return text;
  }, text),
  docToMarkdown: () => withEditor(editor => {
    const fn = editor.blocksToMarkdownLossy || editor.blocksToMarkdown;
    return fn ? fn.call(editor, editor.document) : "\n";
  }, "\n"),
  docToHTML: () => withEditor(editor => {
    /* DB 的 content_html 字段：BN 官方 HTML 导出（lossy；恢复优先走 content_md） */
    const fn = editor.blocksToHTMLLossy || editor.blocksToHTML;
    if(fn){ try{ const html = fn.call(editor, editor.document); if(html) return html; }catch(e){} }
    const parts = editor.document.map(b => '<p class="bn-' + b.type + '">' + blockToPlainText(b) + "</p>");
    return parts.join("\n") || "<p></p>";
  }, "<p></p>"),
  /* 兼容主文件读 workspaceHTML 的旧入口 */
  workspaceHTMLAlias: () => api.docToHTML(),
  pmSelectionText: () => withEditor(editor => {
    const view = viewOf(editor);
    if(!view) return "";
    const sel = view.state.selection;
    return view.state.doc.textBetween(sel.from, sel.to, "\n");
  }, ""),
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
  /* 光标移到文档末尾（新笔记落焦） */
  pmMoveCursorToEnd: () => withEditor(editor => {
    try{
      const last = editor.document[editor.document.length - 1];
      if(last) editor.setTextCursorPosition(last, "end");
      editor.focus();
      return true;
    }catch(e){ return false; }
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
     返回 null=成功，字符串=给模型的错误。async：md 解析需要 await。 */
  applyWorkspaceOps: (view, ops) => withEditor(async editor => {
    const doc = () => editor.document;
    const findBlock = (id, i, what) => {
      const b = doc().find(x => x.id === String(id));
      if(!b) throw new Error("第 " + (i+1) + " 条" + what + "找不到目标块（id=" + id + "），请先用 workspace 快照核对");
      return b;
    };
    const mdBlocks = async (md, i, kind) => {
      if(kind !== "replace_all" && !String(md || "").trim())
        throw new Error("第 " + (i+1) + " 条操作（" + kind + "）的 markdown 为空——请提供要插入/替换的实际内容");
      return mdToBlocks(editor, md);
    };
    try{
      for(let i = 0; i < ops.length; i++){
        const op = ops[i] || {};
        const kind = String(op.op || "");
        if(!kind) throw new Error("第 " + (i+1) + " 条操作缺少 op 字段");
        if(kind === "replace_all"){
          const blocks = await mdBlocks(op.markdown, i, kind);
          const keepTitle = doc()[0] && doc()[0].type === "heading" ? [doc()[0]] : [];
          editor.replaceBlocks(doc().slice(keepTitle.length), blocks.length ? blocks : [{ type: "paragraph" }]);
          continue;
        }
        const needsTarget = !["append", "prepend"].includes(kind);
        if(needsTarget && !op.target_id) throw new Error("第 " + (i+1) + " 条操作（" + kind + "）缺少 target_id");
        const target = needsTarget ? findBlock(op.target_id, i, "操作") : null;
        if(kind === "replace"){
          const blocks = await mdBlocks(op.markdown, i, kind);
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
          const a = doc().findIndex(x => x.id === target.id);
          const b = doc().findIndex(x => x.id === String(op.end_id));
          if(b < a) throw new Error("第 " + (i+1) + " 条 replace_range 终点在起点之前");
          const blocks = await mdBlocks(op.markdown, i, kind);
          editor.replaceBlocks(doc().slice(a, b + 1), blocks.length ? blocks : [{ type: "paragraph" }]);
          continue;
        }
        if(kind === "delete"){
          editor.deleteBlocks([target]);
          continue;
        }
        if(kind === "replace_text"){
          const text = plainOf(target);
          const find = String(op.find_text || "");
          const stripped = find.replace(/^(#{1,4})\s+/, "");
          const candidates = find !== stripped && text.includes(stripped) ? [stripped, find] : [find];
          let hitIdx = -1, hitLen = 0, used = null;
          for(const cand of candidates){
            if(cand && text.split(cand).length - 1 === 1){ hitIdx = text.indexOf(cand); hitLen = cand.length; used = cand; break; }
          }
          if(hitIdx === -1)
            throw new Error("第 " + (i+1) + " 条块内原文必须唯一命中，实际命中 " + (find ? text.split(find).length - 1 : 0) + " 处" +
              (stripped !== find ? "（提示：标题在系统里不带 ## 前缀，请用标题纯文本作为 find_text）" : ""));
          const replacement = String(op.text ?? "");
          const newText = text.slice(0, hitIdx) + replacement + text.slice(hitIdx + hitLen);
          /* 空结果用空 text 数组（content: "" 会被 BN 忽略） */
          editor.updateBlock(target, { content: [{ type: "text", text: newText, styles: {} }] });
          continue;
        }
        if(kind === "insert_before" || kind === "insert_after"){
          const blocks = await mdBlocks(op.markdown, i, kind);
          if(blocks.length) editor.insertBlocks(blocks, target, kind === "insert_before" ? "before" : "after");
          continue;
        }
        if(kind === "move_before" || kind === "move_after"){
          if(!op.destination_id) throw new Error("第 " + (i+1) + " 条移动操作缺少 destination_id");
          if(op.destination_id === op.target_id) throw new Error("移动起点和终点不能相同");
          const dest = findBlock(op.destination_id, i, "移动");
          editor.moveBlockOnNest? null : null;
          const moved = editor.moveBlock ? null : null;
          try{
            editor.moveBlock(target, dest, kind === "move_before" ? "before" : "after");
          }catch(e){
            /* 0.5x 某些版本方法名不同：退回删除+插入（跨块移动语义等价） */
            const [block] = editor.removeBlocks ? editor.removeBlocks([target]) : [target];
            editor.insertBlocks([block], dest, kind === "move_before" ? "before" : "after");
          }
          continue;
        }
        if(kind === "append" || kind === "prepend"){
          const blocks = await mdBlocks(op.markdown, i, kind);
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
      return null;
    }catch(e){ return (e && e.message) || String(e); }
  }, "编辑器未初始化"),

  /* 光标所在块：供锚点定位/当前段落读取 */
  currentPMBlock: () => withEditor(editor => {
    const b = editor.getTextCursorPosition().block;
    return { id: b.id, type: b.type };
  }, null),

  /* 格式工具条：加粗/斜体/删除线/代码/高亮 */
  pmToggleMark: (view, mark, param) => withEditor(editor => {
    const styles = { bold: { bold: true }, italic: { italic: true }, strike: { strike: true }, code: { code: true } }[mark];
    if(styles) editor.toggleStyles(styles);
    else if(mark === "highlight") editor.toggleStyles({ backgroundColor: param || "yellow" });
    else return "不支持的格式: " + mark;
    return null;
  }, "编辑器未初始化"),
  pmToggleBulletList: () => withEditor(editor => { editor.toggleBulletList(); return null; }, "编辑器未初始化"),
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

  setMdToPMConverter: () => {},   /* 协议任务中接 markdownToBlocks */
  /* 主文件 setEditorHTML 走旧管线 htmlToDoc+dispatch：把替换引到 BN replaceBlocks，
     返回空 content 的伪 doc 让随后的 replaceWith(0, 0, 空) 成为 no-op */
  htmlToDoc: html => api.setEditorHTML(html) && { content: { size: 0, content: [] } },
  htmlToFragment: html => api.htmlToDoc(html),
  /* 其余 PM 专属 API（锚点 keymap 等）在交互插件任务中补齐 */
};
window.__alongsidePM = api;

/* ---------- AI Block Protocol（阶段 1 最小面，工具接线在协议任务中扩展） ---------- */
window.__alongsideBN = {
  ready: () => !!ctx.editor,
  get _editor(){ return ctx.editor; },        /* 调试/协议层内部通道 */
  /* 单块 md 导出：系统提示快照与工具回显共用（与 edit_workspace 的 markdown 参数同一语法） */
  blockToMarkdown: b => withEditor(editor => {
    try{ return (editor.blocksToMarkdownLossy || editor.blocksToMarkdown).call(editor, [b]).trim(); }
    catch(e){ return ""; }
  }, ""),
  getDocument: () => withEditor(editor => editor.document, []),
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
  createAIProtocolEngine: AIProtocol.createAIProtocolEngine,
  /* 高级块 Slash 菜单（阶段2 接 UI；协议层先行暴露） */
  getSlashMenuItems: editor => getAlongsideSlashMenuItems(editor),
};

/* ---------- shell：主文件持有的"pmView"替身 ---------- */
/* markdown → BN blocks（走 core 的 markdownToHTML + 编辑器 HTML 导入，保真度最好） */
async function mdToBlocks(editor, md){
  const text = String(md || "");
  if(!text.trim()) return [];
  try{
    const html = markdownToHTML(text);
    const blocks = await editor.tryParseHTMLToBlocks(html);
    if(blocks && blocks.length) return blocks;
  }catch(e){ console.warn("[BN] markdown→blocks 失败，按行拆段:", e && e.message); }
  return text.split(/\n{2,}/).filter(Boolean).map(t => ({ type: "paragraph", content: t.replace(/^#再到$/, "") }));
}
const plainOf = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : String(b.content || "");

/* BN 0.54 的 PM EditorView 藏在 _tiptapEditor 下 */
const viewOf = editor => (editor && editor._tiptapEditor && editor._tiptapEditor.view) || null;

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
function normalizeLegacyHTML(html){
  const tpl = document.createElement("template");
  tpl.innerHTML = String(html || "");
  const frag = tpl.content;
  frag.querySelectorAll("p.note-title, p.h").forEach(p => {
    const h = document.createElement("h1");
    h.innerHTML = p.innerHTML;
    p.replaceWith(h);
  });
  frag.querySelectorAll(".art").forEach(art => {
    const kind = [...art.classList].find(c => ["tbl","mm","story","todo","img","callout"].includes(c)) || "story";
    const out = document.createDocumentFragment();
    const makeP = inner => { const p = document.createElement("p"); p.innerHTML = inner; return p; };
    if(kind === "todo"){
      const ul = document.createElement("ul");
      art.querySelectorAll(".todo-row").forEach(row => {
        const li = document.createElement("li");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        if(row.classList.contains("done")) cb.setAttribute("checked", "");
        li.appendChild(cb);
        const txt = row.querySelector(".todo-txt");
        li.appendChild(document.createTextNode(txt ? txt.textContent : row.textContent));
        ul.appendChild(li);
      });
      if(ul.children.length) out.appendChild(ul);
    } else if(kind === "tbl"){
      const t = art.querySelector("table");
      if(t) out.appendChild(t.cloneNode(true));
    } else if(kind === "mm"){
      const ul = art.querySelector("ul");
      if(ul) out.appendChild(ul.cloneNode(true));
    } else if(kind === "img"){
      const img = art.querySelector("img");
      if(img) out.appendChild(img.cloneNode(true));
    } else {
      /* story / callout → blockquote：callout 行转段，story 取段落 */
      const bq = document.createElement("blockquote");
      const lines = kind === "callout" ? [...art.querySelectorAll(".callout-line")] : [];
      if(lines.length) lines.forEach(l => bq.appendChild(makeP(l.textContent)));
      else {
        art.querySelectorAll("p").forEach(p => bq.appendChild(makeP(p.innerHTML)));
        if(!bq.children.length && art.textContent.trim()) bq.appendChild(makeP(art.textContent.trim()));
      }
      if(bq.children.length) out.appendChild(bq);
    }
    art.replaceWith(out);
  });
  frag.querySelectorAll("hr").forEach(hr => hr.replaceWith(document.createElement("p")));
  const div = document.createElement("div");
  div.appendChild(frag);
  return div.innerHTML;
}

async function htmlToBlocks(editor, html){
  const normalized = normalizeLegacyHTML(html);
  try{
    const blocks = await editor.tryParseHTMLToBlocks(normalized);
    if(blocks && blocks.length){
      /* 首块若非 heading（旧笔记无标题），不强行造标题 */
      return blocks;
    }
  }catch(e){ console.warn("[BN] HTML 解析失败，退回纯文本段落:", e.message); }
  const text = normalized.replace(/<[^>]*>/g, "\n").trim();
  return text ? [{ type: "paragraph", content: text }] : [{ type: "paragraph" }];
}


function blockToPlainText(block){
  if(typeof block.content === "string") return block.content;
  if(Array.isArray(block.content)) return block.content.map(c => (c.type === "text" ? c.text : "")).join("");
  if(Array.isArray(block.children)) return block.children.map(blockToPlainText).join(" ");
  return "";
}

/* ---------- React 岛 ---------- */
function EditorIsland({ shell }){
  /* TrailingNodeExtension：文末常驻空段（旧行为——点击尾段续写）；BN 默认不启用。
     alongsideSchema：16 种块（默认块 + diagram Mermaid 图表 + mindmap 思维导图） */
  const editor = useCreateBlockNote({
    schema: alongsideSchema,
    extensions: [new TrailingNodeExtension()],
  });
  const mounted = useRef(false);
  useEffect(() => {
    if(mounted.current) return;
    mounted.current = true;
    ctx.editor = editor;
    injectFocusStyle();
    bindFocusEvents();
    /* 表格末格 Tab 补行（structureKeymap BN 版）：BN 免费版不含此键位 */
    try{
      editor._tiptapEditor.view.dom.addEventListener("keydown", ev => {
        if(ev.key !== "Tab" || ev.shiftKey) return;
        const tt = editor._tiptapEditor;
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
              const rowIndex = $from.index(rowDepth);
              const rows = table.childCount;
              const row = $from.node(rowDepth);
              const colIndex = $from.index(rowDepth - 0) || 0;
              if(rowIndex === rows - 1){
                /* 是最后一行：判最后一格 */
                const cols = row.childCount;
                const colIdx = (() => {
                  /* $from.index(rowDepth) 给格索引 */
                  return $from.index(rowDepth);
                })();
                if(colIdx === cols - 1){
                  const tablePos = $from.before(tableDepth);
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
    (async () => {
      for(let i = 0; i < 50 && !(editor._tiptapEditor && editor._tiptapEditor.view); i++) await new Promise(r => setTimeout(r, 50));
      try{
        const tt = editor._tiptapEditor;
        if(tt && tt.registerPlugin && !tt.view.state.plugins.some(p => p.key === focusKey.key)) tt.registerPlugin(focusPlugin);
      }catch(e){ console.error("[BN] focusPlugin 注册失败: " + (e && e.message)); }
      if(ctx.pendingHtml){
        const seed = ctx.pendingHtml;
        const blocks = await htmlToBlocks(editor, seed);
        editor.replaceBlocks(editor.document, blocks);
        ctx.pendingHtml = null;
        ctx.settled = true;
        undoBaseline = historyDepths() || { done: 0, undone: 0 };
        try{ ctx.callbacks.onReplaced && ctx.callbacks.onReplaced(seed); }catch(e){ console.error("[BN] onReplaced 回调失败: " + (e && e.message)); }
        return;
      }
      ctx.settled = true;
      undoBaseline = historyDepths() || { done: 0, undone: 0 };
    })();
  }, [editor]);
  return React.createElement(BlockNoteView, {
    editor,
    theme: "light",
    slashMenu: true,
    formattingToolbar: true,
    onChange: () => {
      /* 文档变化后块 id 集合可能变化：刷新专注 decoration */
      if(ctx.focusOn) setTimeout(refreshFocusDecorations, 30);
      /* 播种/挂载期间的变更不外发：主文件的保存/停顿观察只关心用户与工具的真实修改 */
      if(!ctx.settled) return;
      /* 兼容旧签名 (tr, newState)：主文件回调读 state.doc 等 PM 字段 */
      try{ ctx.callbacks.onTransaction?.({ docChanged: true, getMeta: () => null }, viewOf(editor) ? viewOf(editor).state : undefined); }catch(e){ console.error("[BN] onTransaction 回调失败: " + (e && (e.message || e)) + " @ " + (e && e.stack && String(e.stack).split("\n")[1] || "")); }
    },
  });
}
