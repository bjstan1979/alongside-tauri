/* 并肩 · ProseMirror 编辑器内核（路线A）
   位置模型：整数 pos + posAtCoords 双向映射，锚点/agent 定位全部确定化。
   事务模型：agent 的 edit_workspace 批次 = 一个原子事务，失败自动回滚。 */
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { Schema, Node } from "prosemirror-model";
import { history, undo, redo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { baseKeymap, toggleMark, setBlockType } from "prosemirror-commands";
import { inputRules, wrappingInputRule, textblockTypeInputRule, InputRule } from "prosemirror-inputrules";
import prosemirrorViewStyle from "prosemirror-view/style/prosemirror.css";

/* ---------- Schema：现有块类型的 PM 对应 ---------- */
/* blockId：稳定块 ID（edit_workspace 定位用）；art：AI 生成块（tbl/mm/story/todo/img） */
const artNode = (name, spec) => ({ ...spec, name });

export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      content: "inline*",
      group: "block",
      attrs: { blockId: { default: null } },
      parseDOM: [{ tag: "p", getAttrs: dom => ({ blockId: dom.getAttribute("data-block-id") }) }],
      toDOM(node) {
        return ["p", node.attrs.blockId ? { "data-block-id": node.attrs.blockId } : {}, 0];
      },
    },
    heading: {
      content: "inline*",
      group: "block",
      attrs: {
        level: { default: 1 },
        blockId: { default: null },
      },
      defining: true,
      parseDOM: [
        { tag: "p.h", attrs: { level: 1 } },
        { tag: "p.h2", attrs: { level: 2 } },
        { tag: "p.h3", attrs: { level: 3 } },
        { tag: "p.h4", attrs: { level: 4 } },
        { tag: "h1", attrs: { level: 1 } },
        { tag: "h2", attrs: { level: 2 } },
        { tag: "h3", attrs: { level: 3 } },
        { tag: "h4", attrs: { level: 4 } },
      ].map(rule => ({
        ...rule,
        getAttrs: dom => ({ level: rule.attrs.level, blockId: dom.getAttribute && dom.getAttribute("data-block-id") }),
      })),
      toDOM(node) {
        const cls = node.attrs.level === 1 ? "h" : "h" + node.attrs.level;
        return ["p", { class: cls, "data-block-id": node.attrs.blockId || undefined }, 0];
      },
    },
    blockquote: {
      content: "block+",
      group: "block",
      defining: true,
      parseDOM: [{ tag: "blockquote" }],
      toDOM: () => ["blockquote", 0],
    },
    /* art 块：AI 生成的结构化组件。atom：内部不暴露可编辑文本（v1 简化，
       表格编辑走"重新生成"路径；后续版本可升级为 content: "block+" 嵌套） */
    art: {
      attrs: {
        kind: { default: "story" },      // tbl | mm | story | todo | img
        label: { default: "" },
        blockId: { default: null },
        /* kind 专属载荷：表格行/导图列表/图片 src 等，JSON 存储 */
        payload: { default: {} },
      },
      group: "block",
      atom: true,
      selectable: true,
      parseDOM: [{
        tag: "div.art",
        getAttrs: dom => {
          const kind = [...dom.classList].find(c => ["tbl","mm","story","todo","img"].includes(c)) || "story";
          const img = dom.querySelector("img");
          return {
            kind,
            label: (dom.querySelector(".art-tag")?.textContent || "").split(" · ")[0],
            payload: img ? { src: img.getAttribute("src"), alt: img.getAttribute("alt") || "" } : { text: dom.textContent.slice(0, 2000) },
          };
        },
      }],
      toDOM(node) {
        // 复用现有 .art CSS；v1 渲染为只读快照样式
        const { kind, label, payload } = node.attrs;
        let inner = "";
        if (kind === "img" && payload.src) {
          inner = `<img src="${payload.src}" alt="${payload.alt || ""}" style="max-width:100%;border-radius:8px;display:block">`;
        } else if (kind === "tbl" && payload.html) {
          inner = payload.html;
        } else if (payload.text) {
          inner = `<div style="white-space:pre-wrap">${payload.text}</div>`;
        }
        return ["div", { class: "art " + kind, contenteditable: "false", "data-block-id": node.attrs.blockId || undefined },
          ["div", { class: "art-tag" }, (label || "组件") + " · 并肩生成"], inner];
      },
    },
    text: { group: "inline" },
    hard_break: { inline: true, group: "inline", selectable: false, parseDOM: [{ tag: "br" }], toDOM: () => ["br", 0] },
  },
  marks: {
    strong: { parseDOM: ["strong", "b"], toDOM: () => ["strong", 0] },
    em: { parseDOM: ["em", "i"], toDOM: () => ["em", 0] },
    u: { parseDOM: ["u"], toDOM: () => ["u", 0] },
    code: { parseDOM: ["code"], toDOM: () => ["code", 0] },
    highlight: { parseDOM: [{ tag: "mark" }], toDOM: () => ["mark", { class: "hl-yellow" }, 0] },
    link: {
      attrs: { href: { default: "" } },
      inclusive: false,
      parseDOM: [{ tag: "a[href]", getAttrs: dom => ({ href: dom.getAttribute("href") }) }],
      toDOM: node => ["a", { href: node.attrs.href, target: "_blank", rel: "noopener" }, 0],
    },
  },
});

/* ---------- 工具：HTML ↔ PM Doc ---------- */
/* 迁移期桥：复用现有 mdToNoteHTML/noteToMarkdown 的产物作为交换格式，
   避免一次性重写全部序列化逻辑。 */
export function htmlToDoc(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  return schema.node("doc", null, domToNodeJSON(tpl.content).map(j => Node.fromJSON(schema, j)));
}

function domToNodeJSON(fragment) {
  const nodes = [];
  fragment.childNodes.forEach(child => {
    if (child.nodeType === 3) {
      // 裸文本节点：contenteditable 删空重写的遗留。doc 只收 block，
      // 有内容的包成 paragraph，纯换行空白丢弃
      const text = child.textContent;
      if (text.trim()) nodes.push({ type: "paragraph", content: [{ type: "text", text }] });
      return;
    }
    if (child.nodeType !== 1) return;
    // 列表先处理：v1 平铺为段落（保留文字，后续版本升级列表 node）
    if (["UL","OL"].includes(child.tagName)) {
      child.querySelectorAll(":scope > li").forEach(li => {
        const textNodes = [];
        li.childNodes.forEach(c => {
          if (c.nodeType === 3 && c.textContent.trim()) textNodes.push({ type: "text", text: c.textContent });
        });
        if (textNodes.length) nodes.push({ type: "paragraph", content: textNodes });
      });
      return;
    }
    if (child.tagName === "HR") {
      nodes.push({ type: "paragraph", content: [{ type: "text", text: " " }] });
      return;
    }
    const type = nodeNameToPMType(child);
    if (!type) {
      // 容器（未知标签）：递归展开
      nodes.push(...domToNodeJSON(child));
      return;
    }
    const nodeJSON = { type };
    if (child.tagName === "P" && /^(h|h2|h3|h4)$/.test(child.className)) {
      nodeJSON.type = "heading";
      nodeJSON.attrs = { level: child.className === "h" ? 1 : +child.className.slice(1) };
    }
    if (child.dataset?.blockId) {
      nodeJSON.attrs = { ...(nodeJSON.attrs || {}), blockId: child.dataset.blockId };
    }
    if (child.classList?.contains("art")) {
      const kind = [...child.classList].find(c => ["tbl","mm","story","todo","img"].includes(c)) || "story";
      const img = child.querySelector("img");
      nodeJSON.attrs = { kind, label: (child.querySelector(".art-tag")?.textContent || "").split(" · ")[0],
        payload: img ? { src: img.getAttribute("src"), alt: img.getAttribute("alt") || "" } : { html: child.querySelector("table")?.outerHTML || "", text: child.textContent } };
    } else if (child.tagName === "BLOCKQUOTE") {
      nodeJSON.content = domToNodeJSON(child);
    } else {
      const text = child.textContent;
      nodeJSON.content = text.trim() ? [{ type: "text", text }] : undefined;
    }
    if (nodeJSON.type === "paragraph" && !nodeJSON.content) delete nodeJSON.content;
    if (nodeJSON.type === "heading" && !nodeJSON.content) nodeJSON.content = [{ type: "text", text: " " }];
    nodes.push(nodeJSON);
  });
  return nodes;
}

function nodeNameToPMType(el) {
  if (el.tagName === "P") return /^(h|h2|h3|h4)$/.test(el.className) ? "heading" : "paragraph";
  if (el.tagName === "BLOCKQUOTE") return "blockquote";
  if (el.classList?.contains("art")) return "art";
  return null;
}

/* doc → 编辑器 HTML（复用现有 .h/.h2/art CSS 结构） */
export function docToHTML(doc) {
  const parts = [];
  doc.forEach(node => {
    const bid = node.attrs?.blockId ? ` data-block-id="${node.attrs.blockId}"` : "";
    if (node.type.name === "heading") {
      const cls = node.attrs.level === 1 ? "h" : "h" + node.attrs.level;
      parts.push(`<p class="${cls}"${bid}>${escapeHTML(node.textContent)}</p>`);
    } else if (node.type.name === "art") {
      parts.push(artToHTML(node));
    } else if (node.type.name === "blockquote") {
      parts.push(`<blockquote><p>${escapeHTML(node.textContent)}</p></blockquote>`);
    } else {
      parts.push(`<p${bid}>${escapeHTML(node.textContent)}</p>`);
    }
  });
  return parts.join("\n") || "<p></p>";
}

function artToHTML(node) {
  const { kind, label, payload, blockId } = node.attrs;
  let inner = "";
  if (kind === "img" && payload.src) inner = `<img src="${payload.src}" alt="${payload.alt || ""}" style="max-width:100%;border-radius:8px;display:block">`;
  else if (kind === "tbl" && payload.html) inner = payload.html;
  else if (payload.text) inner = `<div style="white-space:pre-wrap">${escapeHTML(payload.text)}</div>`;
  return `<div class="art ${kind}" contenteditable="false"${blockId ? ` data-block-id="${blockId}"` : ""}><div class="art-tag">${label || "组件"} · 并肩生成</div>${inner}</div>`;
}

function escapeHTML(s) {
  return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
}

/* ---------- 编辑器初始化 ---------- */
export function createPMEditor(place, initialHTML, { onTransaction } = {}) {
  const doc = htmlToDoc(initialHTML);
  const state = EditorState.create({
    doc,
    plugins: [
      history(),
      keymap({ "Mod-z": undo, "Mod-y": redo, "Shift-Mod-z": redo }),
      keymap(baseKeymap),
      inputRules({
        rules: [
          // "# 文字" → H1（Notion 式快捷，替代旧 mdHeadingShortcut）
          textblockTypeInputRule(/^#\s$/, schema.nodes.heading, { level: 1 }),
          textblockTypeInputRule(/^##\s$/, schema.nodes.heading, { level: 2 }),
          textblockTypeInputRule(/^###\s$/, schema.nodes.heading, { level: 3 }),
          textblockTypeInputRule(/^####\s$/, schema.nodes.heading, { level: 4 }),
        ],
      }),
    ],
  });
  const view = new EditorView(place, {
    state,
    attributes: { class: "editor pm-editor" },
    dispatchTransaction(tr) {
      const newState = view.state.apply(tr);
      view.updateState(newState);
      if (onTransaction && (tr.docChanged || tr.selectionSet)) onTransaction(tr, newState);
    },
  });
  return view;
}

