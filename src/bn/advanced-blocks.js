/**
 * alongside Advanced BlockNote Blocks & Extended Schema
 * Reference: docs/BN_advanced.md
 *
 * Implements 16 core & advanced block types:
 * - Built-in: paragraph, heading (toggleable), quote, bulletListItem, numberedListItem,
 *             checkListItem, toggleListItem, codeBlock, table, divider, file, image, video, audio
 * - Custom / First-class: diagram (Mermaid / SourceBlockWithPreview), mindmap
 * - Rich styles: bold, italic, underline, strike, code, textColor, backgroundColor, link
 * - Extended Slash Menu items
 */

import React, { useState, useEffect, useRef } from "react";
import { diagramTone, mermaidThemeConfig, styleMindmapSVG, MINDMAP_PALETTES } from "./diagram-theme.js";
import {
  createBlockConfig,
  BlockNoteSchema,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
  insertOrUpdateBlockForSlashMenu,
} from "@blocknote/core";
import {
  createReactBlockSpec,
  getDefaultReactSlashMenuItems,
} from "@blocknote/react";

/* ------------------------------------------------------------------ */
/* 1. Mermaid Diagram Block Spec (SourceBlockWithPreview pattern)      */
/* ------------------------------------------------------------------ */

export function renderMermaidSVG(code, id = "diagram") {
  // 同步降级占位（Node 测试/mermaid 未加载/渲染失败时使用）
  const lines = code.trim().split("\n").filter(Boolean);
  const cleanCode = lines.map(l => l.trim()).join(" \u2192 ");
  const escaped = cleanCode.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 90" width="100%" height="90" style="background:#f8fafc;border-radius:6px;border:1px solid #e2e8f0;">
    <rect x="10" y="10" width="380" height="70" rx="6" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5"/>
    <text x="20" y="32" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif" font-size="12" font-weight="600" fill="#3b82f6">\u25C6 Mermaid Diagram</text>
    <text x="20" y="56" font-family="monospace" font-size="11" fill="#475569">${escaped.slice(0, 50)}${escaped.length > 50 ? "..." : ""}</text>
  </svg>`;
}

/* 异步渲染真实图表：等待页面 <script> 加载的 mermaid（CDN 慢/离线容忍 waitMs）。
   成功返回 SVG 字符串；mermaid 不可用或语法错误抛 Error，由调用方降级到占位/错误提示。 */
let mermaidQueue = Promise.resolve();
let mermaidRenderId = 0;
/* 岛内 mermaid 按需加载（与宿主 vendor.js 同型；依赖隔离不得互 import）：
   并发去重，失败可重试。mermaid 不再启动即载，首次画图才拉（首屏免 3.4MB）。 */
const mermaidPending = new Map();
function loadMermaid(waitMs){
  const valid=()=>typeof window !== 'undefined'&&typeof window.mermaid?.render==='function'&&typeof window.mermaid?.initialize==='function';
  if(valid()) return Promise.resolve(window.mermaid);
  if(mermaidPending.has("mermaid")) return mermaidPending.get("mermaid");
  const p = new Promise((ok, bad) => {
    const s = document.createElement("script");
    let settled=false;
    const finish=error=>{
      if(settled)return;settled=true;
      clearTimeout(timer);s.onload=s.onerror=null;mermaidPending.delete('mermaid');
      if(error){s.remove();bad(error);}else ok(window.mermaid);
    };
    const timer=setTimeout(()=>finish(new Error('mermaid 脚本加载超时')),waitMs);
    s.src = "./vendor/mermaid.min.js";
    s.onload = () => finish(valid()?null:new Error('mermaid 初始化失败'));
    s.onerror = () => finish(new Error("mermaid 脚本加载失败"));
    document.head.append(s);
  });
  mermaidPending.set("mermaid", p);
  return p;
}
export async function renderMermaidSVGAsync(code, id = "diagram", waitMs = 8000, options = {}) {
  // Each caller retains its deadline even when joining an earlier shared load.
  let timer;
  try{
    await Promise.race([loadMermaid(waitMs),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('mermaid 库加载超时')),waitMs);})]);
  }finally{clearTimeout(timer);}
  if (typeof window === "undefined" || !window.mermaid || typeof window.mermaid.render !== "function") {
    throw new Error("mermaid 库未加载（离线或 CDN 失败）");
  }
  // initialize is global. Serialize it WITH render so adjacent diagrams/themes
  // cannot borrow another block's config; a syntax error must not poison the queue.
  const task = mermaidQueue.then(async () => {
    window.mermaid.initialize(mermaidThemeConfig(options.tone || "light", options.mindmap));
    const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, "_");
    const { svg } = await window.mermaid.render(`mermaid_${safeId}_${++mermaidRenderId}`, String(code || ""));
    if (!svg) throw new Error("mermaid 渲染结果为空");
    return options.mindmap ? styleMindmapSVG(svg, options.tone || "light") : svg;
  });
  mermaidQueue = task.catch(() => {});
  return task;
}

function useDiagramTone() {
  /* 防御性读取：SSR/headless/极早期挂载时 document.body 或 matchMedia 可能不可用，useState 初始化器抛错会崩整个编辑器 bundle */
  const read = () => {
    try {
      return diagramTone(typeof document !== "undefined" && document.body ? document.body.dataset.theme : undefined, typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)").matches : false);
    } catch { return diagramTone(undefined, false); }
  };
  const [tone, setTone] = useState(read);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setTone(read());
    const observer = new MutationObserver(update);
    observer.observe(document.body, { attributes: true, attributeFilter: ["data-theme"] });
    media.addEventListener("change", update);
    update();
    return () => { observer.disconnect(); media.removeEventListener("change", update); };
  }, []);
  return tone;
}

/* 块正文 → 纯源码文本。正常情况 content 是含 "\n" 的单段 text；历史脏数据/极端编辑
   可能产生硬换行节点（type 含 "break"），按 "\n" 还原，避免源码丢行。 */
export function blockSourceText(content){
  const arr = Array.isArray(content) ? content : [content];
  return arr.map((c) => {
    if(c == null) return "";
    if(typeof c === "string") return c;
    if(typeof c.text === "string") return c.text;
    if(String(c.type || "").includes("break")) return "\n";
    return "";
  }).join("");
}

/* mermaid mindmap 节点行的显示文字：剥掉 id 前缀与形状括号。
   root((中心))/((中心))/root(圆角)/root[方角]/root{六角} → 中心/圆角/方角/六角。
   解析规则与 mermaid 自身一致：首个非括号 token 是 id，其余整体是形状包裹的文字。 */
function mindmapNodeLabel(raw){
  const line = String(raw).trim();
  const m = line.match(/^(?:[^\s()[\]{}"']+[ \t]*)?(\(\((.*)\)\)|\((.*)\)|\[(.*)\]|\{(.*)\})$/);
  if(m){
    return (m[2] || m[3] || m[4] || m[5] || "").trim();
  }
  return line;
}

/* mermaid mindmap 大纲（缩进分层）→ flowchart LR 方块结点树源码。
   只读缩进与文字，不改存储内容：同一份源码在放射/树形两种布局间无损。 */
export function mindmapOutlineToFlowchartLR(code, tone = "light"){
  const lines = String(code || "").replace(/\r/g, "").split("\n");
  let start = 0;
  while(start < lines.length && !lines[start].trim()) start++;
  if(!/^mindmap(\s|$)/.test((lines[start] || "").trim())) return null;
  const nodes = [], edges = [], stack = [];
  let branchIndex = -1;
  for(let i = start + 1; i < lines.length; i++){
    const raw = lines[i];
    if(!raw.trim() || raw.trimStart().startsWith("%%")) continue;
    // Advanced native syntax must not silently become visible node text.
    // Leave it to the native renderer and show the fallback in the UI.
    if(/::|`/.test(raw)) return null;
    const depth = raw.match(/^[ \t]*/)[0].replace(/\t/g, "  ").length;
    const id = "mn" + nodes.length;
    while(stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
    const parent = stack[stack.length - 1];
    const level = stack.length;
    const branch = level === 1 ? ++branchIndex : parent?.branch ?? 0;
    if(stack.length) edges.push({ text: parent.id + " --- " + id, branch });
    else if(nodes.length) return null;   // 出现第二个根：不是合法 mindmap 大纲
    nodes.push({ id, label: mindmapNodeLabel(raw), level, branch });
    stack.push({ depth, id, branch });
  }
  if(!nodes.length) return null;
  const q = (s) => '"' + String(s).replace(/&/g, "#38;").replace(/</g, "#60;").replace(/>/g, "#62;").replace(/"/g, "#34;") + '"';
  const palette = MINDMAP_PALETTES[tone] || MINDMAP_PALETTES.light;
  return "flowchart LR\n" +
    nodes.map((n) => "    " + n.id + "(" + q(n.label) + "):::" + (n.level === 0 ? "am-root" : "am-depth-" + n.level + ",am-branch-" + n.branch))
      .concat(edges.map((e) => "    " + e.text), edges.map((e, i) => "    linkStyle " + i + " stroke:" + palette.lines[e.branch % palette.lines.length])).join("\n");
}

/* 源码型自定义块（diagram/mindmap）的 Enter 拦截：BN/PM 默认把 Enter 当"拆块"，源码里应为换行。
   keydown 的 target 是 contenteditable 根（view.dom）而非内层 pre，所以守卫必须挂 view.dom 捕获阶段；
   仅当光标位于源码型块内部时接管，直接向 PM 插入 "\n"（spec.code 下原样保留）。 */
// Each mounted source block owns one reference to the shared view listener.
const sourceEnterGuards = new WeakMap();
export function attachSourceEnterGuard(editor){
  const ed = (editor && editor._tiptapEditor) || editor;
  const view = ed && ed.view;
  if(!view || !view.dom) return;
  let guard = sourceEnterGuards.get(view);
  if(!guard){
    const dom = view.dom;
    const handler = (e) => {
      if(e.key !== "Enter" || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
      if(view.composing) return;   // IME 组字期间绝不插入事务（Firefox 确认键序列可能漏过 229 检查）
      const { $from } = view.state.selection;
      let inSourceBlock = false;
      for(let d = $from.depth; d > 0; d--){
        const name = $from.node(d).type.name;
        if(name === "diagram" || name === "mindmap"){ inSourceBlock = true; break; }
      }
      if(!inSourceBlock) return;
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      view.dispatch(view.state.tr.insertText("\n"));
    };
    dom.addEventListener("keydown", handler, true);
    guard = { dom, handler, references: 0 };
    sourceEnterGuards.set(view, guard);
  }
  guard.references++;
  let released = false;
  return () => {
    if(released) return;
    released = true;
    if(--guard.references === 0){
      guard.dom.removeEventListener("keydown", guard.handler, true);
      sourceEnterGuards.delete(view);
    }
  };
}

export const diagramBlockConfig = createBlockConfig(() => ({
  type: "diagram",
  propSchema: {
    engine: { default: "mermaid", values: ["mermaid", "plantuml", "graphviz"] },
    caption: { default: "" },
    previewMode: { default: "preview", values: ["preview", "source", "split"] },
    layout: { default: "tree", values: ["radial", "tree"] },
  },
  content: "plain",
}));

export const diagramBlockSpec = createReactBlockSpec(diagramBlockConfig, {
  /* meta.code → TipTap 节点 spec.code → PM 编辑解析按 whitespace:"full" 保留换行与缩进。
     mermaid 源码全靠行首缩进分层，缺了这个，编辑一个字整份源码就会塌掉。 */
  meta: { code: true },
  /* BN 官方序列化兑底（剪贴板/未来调用方）：输出结构化 pre 而非 React 界面文字。
     实测事故：任何走 BN 默认导出的路径都会把部件 UI 文案序列化进文档且不可往返。
     主保存路径 docToHTML 不经过这里，但这是同类事故的朋底防线。 */
  toExternalHTML: (props) => {
    const code = blockSourceText(props.block.content);
    return React.createElement("pre", {
      ref: props.contentRef,
      className: "alongside-mermaid",
      "data-layout": props.block.props.layout === "radial" ? "radial" : "tree",
      style: { fontFamily: "monospace", fontSize: 13, lineHeight: 1.6, whiteSpace: "pre-wrap", padding: 10, background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 6 },
    }, code);
  },
  render: (props) => {
    const tone = useDiagramTone();
    const code = blockSourceText(props.block.content) || "graph TD\n  A[想法] --> B[行动]\n  B --> C[结果]";
    const isMindmap = /^mindmap(\s|$)/.test(code.trimStart());
    const layout = props.block.props.layout === "radial" ? "radial" : "tree";
    /* 树形布局：同一份 mindmap 大纲实时转 flowchart LR 方块结点树渲染（只影响渲染，不改存储源码） */
    const converted = layout === "tree" && isMindmap ? mindmapOutlineToFlowchartLR(code) : null;
    const convErr = layout === "tree" && isMindmap && !converted ? "这份源码包含树形暂不支持的语法，已保留放射预览。" : "";
    const renderCode = converted || code;

    const [mode, setMode] = useState(props.block.props.previewMode || "preview");
    const renderKey = tone + "\n" + renderCode;
    const [result, setResult] = useState({});
    const lastMap = useRef(null);
    const svg = result.key === renderKey ? result.svg : "";
    const err = result.key === renderKey ? result.err : "";
    /* Enter 在源码里应为换行，而不是 BN 默认的拆块 */
    useEffect(() => attachSourceEnterGuard(props.editor), [props.editor]);
    useEffect(() => {
      let alive = true;
      // A theme switch changes paint, not geometry. Native radial layout has a
      // random initial placement; rerunning it here would shuffle the user's map.
      if (isMindmap && lastMap.current?.code === renderCode) {
        setResult({ key: renderKey, svg: styleMindmapSVG(lastMap.current.svg, tone) });
        return;
      }
      const timer = setTimeout(() => {   // 防抖：源码逐字编辑时不要每键重渲染
        renderMermaidSVGAsync(renderCode, props.block.id, 8000, { tone, mindmap: isMindmap })
          .then(svg => { if(alive) {
            if (isMindmap) lastMap.current = { code: renderCode, svg };
            setResult({ key: renderKey, svg });
          } })
          .catch(e => { if(alive) setResult({ key: renderKey, err: String((e && e.message) || e) }); });
      }, 300);
      return () => { alive = false; clearTimeout(timer); };
    }, [renderCode, tone, isMindmap, props.block.id]);

    return React.createElement(
      "div",
      {
        className: "bn-diagram-block",
        "data-block-id": props.block.id,
        "data-diagram-tone": tone,
        "data-diagram-mode": mode,
      },
      React.createElement(
        "div",
        {
          className: "bn-diagram-header",
        },
        React.createElement(
          "span",
          { style: { fontWeight: 600 } },
          isMindmap ? "思维导图" : "图表"
        ),
        React.createElement(
          "div",
          { className: "bn-diagram-controls" },
          isMindmap && React.createElement(
            "div",
            { className: "bn-diagram-layout", role: "group", "aria-label": "思维导图布局" },
            ["radial", "tree"].map((ly) =>
              React.createElement(
                "button",
                {
                  key: ly,
                  type: "button",
                  onClick: () => props.editor.updateBlock(props.block, { props: { layout: ly } }),
                  "aria-pressed": layout === ly,
                },
                ly === "radial" ? "放射" : "树形"
              )
            )
          ),
          ["preview", "split", "source"].map((m) =>
            React.createElement(
              "button",
              {
                key: m,
                type: "button",
                onClick: () => setMode(m),
                "aria-pressed": mode === m,
              },
              m === "preview" ? "预览" : m === "split" ? "分栏" : "源码"
            )
          )
        )
      ),
      React.createElement(
        "div",
        {
          className: "bn-diagram-body",
        },
        // content:"plain" 的块必须在所有模式下挂载 contentRef，否则 ProseMirror
        // 找不到内容挂载点，会把源码文本直接渲染进块外壳（泄漏在图表上方，
        // 且删除这段"泄漏文本"等于删除块内容，整张图随之消失）。
        // 预览模式仅隐藏源码，不再卸载挂载点。
        React.createElement("pre", {
          ref: props.contentRef,
          className: "bn-diagram-source",
          style: {
            flex: 1,
            margin: 0,
            display: mode === "preview" ? "none" : "block",
          },
        }),
      (mode === "preview" || mode === "split") &&
        React.createElement(
          "div",
          {
            className: "bn-diagram-preview",
            "aria-label": isMindmap ? "思维导图预览，点击放大" : "图表预览，点击放大",
          },
          convErr && React.createElement("div", { className: "bn-diagram-status", role: "status" }, convErr),
          err
            ? React.createElement(
                "div",
                { className: "bn-diagram-status", role: "alert" },
                "图表渲染失败：" + err.slice(0, 200) + "（源码仍保留，修改后自动重绘）"
              )
            : svg ? React.createElement("div", {
                style: { width: "100%" },
                dangerouslySetInnerHTML: { __html: svg },
              }) : React.createElement("div", { className: "bn-diagram-status", role: "status" }, "正在绘制…")
        )
      )
    );
  },
})();

/* ------------------------------------------------------------------ */
/* 2. Custom Mindmap Block Spec                                       */
/* ------------------------------------------------------------------ */

export const mindmapBlockConfig = createBlockConfig(() => ({
  type: "mindmap",
  propSchema: {
    title: { default: "思维导图" },
    theme: { default: "default", values: ["default", "compact", "tree"] },
  },
  content: "plain",
}));

export const mindmapBlockSpec = createReactBlockSpec(mindmapBlockConfig, {
  meta: { code: true },   // 同 diagram：编辑时保留缩进与换行（大纲结构依赖缩进）
  /* BN 官方序列化兑底：大纲存结构化 pre（htmlToBlocks 认识 alongside-mindmap），不泄露界面文字 */
  toExternalHTML: (props) => {
    const text = blockSourceText(props.block.content);
    return React.createElement("pre", {
      ref: props.contentRef,
      className: "alongside-mindmap",
      style: { fontFamily: "monospace", fontSize: 13, lineHeight: 1.6, whiteSpace: "pre-wrap", padding: 10, background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 6 },
    }, text);
  },
  render: (props) => {
    const text = blockSourceText(props.block.content) || "中心主题\n  分支一\n    子项甲\n  分支二";

    useEffect(() => attachSourceEnterGuard(props.editor), [props.editor]);

    return React.createElement(
      "div",
      {
        className: "bn-mindmap-block",
        "data-block-id": props.block.id,
        style: {
          border: "1px solid #e0e7ff",
          borderRadius: 8,
          background: "#fdfefe",
          margin: "8px 0",
          padding: 12,
        },
      },
      React.createElement(
        "div",
        {
          style: {
            fontSize: 12,
            fontWeight: 700,
            color: "#4338ca",
            marginBottom: 6,
            display: "flex",
            alignItems: "center",
            gap: 6,
          },
        },
        React.createElement("span", null, `\u25C8 ${props.block.props.title}`),
        React.createElement(
          "span",
          { style: { fontSize: 10, color: "#818cf8", fontWeight: 400 } },
          "(缩进即层级，支持 Tab/Shift+Tab)"
        )
      ),
      React.createElement("pre", {
        ref: props.contentRef,
        style: {
          margin: 0,
          fontFamily: "monospace",
          fontSize: 13,
          lineHeight: 1.6,
          padding: "8px 10px",
          background: "#f8fafc",
          borderRadius: 6,
          outline: "none",
          border: "1px solid #e2e8f0",
          whiteSpace: "pre-wrap",
        },
      })
    );
  },
})();

/* ------------------------------------------------------------------ */
/* 3. The 16 Block Types Extended Schema                              */
/* ------------------------------------------------------------------ */

export const alongsideBlockSpecs = {
  ...defaultBlockSpecs,
  diagram: diagramBlockSpec,
  mindmap: mindmapBlockSpec,
};

export const alongsideSchema = BlockNoteSchema.create({
  blockSpecs: alongsideBlockSpecs,
  inlineContentSpecs: defaultInlineContentSpecs,
  styleSpecs: defaultStyleSpecs,
});

export const ALL_16_BLOCK_TYPES = Object.keys(alongsideBlockSpecs).sort();

/* ------------------------------------------------------------------ */
/* 4. Extended Slash Menu Items                                        */
/* ------------------------------------------------------------------ */

export function getAlongsideSlashMenuItems(editor) {
  const defaultItems = getDefaultReactSlashMenuItems(editor);

  const customItems = [
    {
      title: "Diagram 图表",
      subtext: "插入 Mermaid 流程图或时序图",
      aliases: ["diagram", "mermaid", "flowchart", "tubiao", "liucheng"],
      group: "高级卡片",
      icon: null,
      onItemClick: () => {
        insertOrUpdateBlockForSlashMenu(editor, {
          type: "diagram",
          props: { engine: "mermaid", previewMode: "split" },
          content: "graph TD\n  A[起点] --> B(处理)\n  B --> C{判定}\n  C -->|是| D[终点]\n  C -->|否| B",
        });
      },
    },
    {
      title: "Mindmap 思维导图",
      subtext: "插入大纲式思维导图（自动对齐树级）",
      aliases: ["mindmap", "daotu", "tree", "outline"],
      group: "高级卡片",
      icon: null,
      onItemClick: () => {
        insertOrUpdateBlockForSlashMenu(editor, {
          type: "mindmap",
          props: { title: "核心主题" },
          content: "核心主题\n  第一分支\n    子要点A\n    子要点B\n  第二分支\n    子要点C",
        });
      },
    },
  ];

  return [...defaultItems, ...customItems];
}

/* ------------------------------------------------------------------ */
/* 5. Validation & Compatibility Helper                                */
/* ------------------------------------------------------------------ */

export function validate16BlockTypes(schema = alongsideSchema) {
  const present = Object.keys(schema.blockSpecs).sort();
  const expected = [
    "audio",
    "bulletListItem",
    "checkListItem",
    "codeBlock",
    "diagram",
    "divider",
    "file",
    "heading",
    "image",
    "mindmap",
    "numberedListItem",
    "paragraph",
    "quote",
    "table",
    "toggleListItem",
    "video",
  ].sort();

  const missing = expected.filter((t) => !present.includes(t));
  return {
    valid: missing.length === 0,
    total: present.length,
    missing,
    types: present,
  };
}
