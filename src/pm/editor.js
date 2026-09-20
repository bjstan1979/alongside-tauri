/* 并肩 · ProseMirror 编辑器内核（路线A）
   位置模型：整数 pos + posAtCoords 双向映射，锚点/agent 定位全部确定化。
   事务模型：agent 的 edit_workspace 批次 = 一个原子事务，失败自动回滚。 */
import { EditorState, Plugin, PluginKey, TextSelection } from "prosemirror-state";
import { EditorView, Decoration, DecorationSet } from "prosemirror-view";
import { Schema, Node } from "prosemirror-model";
import { history, undo, redo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { baseKeymap, toggleMark, setBlockType } from "prosemirror-commands";
import { inputRules, wrappingInputRule, textblockTypeInputRule, InputRule } from "prosemirror-inputrules";
import prosemirrorViewStyle from "prosemirror-view/style/prosemirror.css";

/* ---------- Schema：现有块类型的 PM 对应 ---------- */
/* blockId：稳定块 ID（edit_workspace 定位用）；art：AI 生成块（tbl/mm/story/todo/img） */
const artNode = (name, spec) => ({ ...spec, name });

function tableRowsFromElement(table) {
  if (!table) return [];
  return [...table.querySelectorAll("tr")].map(tr =>
    [...tr.querySelectorAll(":scope > th, :scope > td")].map(cell => cell.textContent || "")
  ).filter(row => row.length);
}
function storyTextFromElement(dom) {
  const paras = [...dom.querySelectorAll("p")].map(n => n.textContent).filter(Boolean);
  if(paras.length) return paras.join("\n");
  return [...dom.childNodes].filter(n => !(n.nodeType === 1 && n.classList.contains("art-tag")))
    .map(n => n.textContent).filter(Boolean).join("\n").trim();
}
function safeLinkHref(value) {
  const href = String(value || "").trim();
  return /^(https?:\/\/|mailto:|\/|\.\/|\.\.\/|#)/i.test(href) ? href : "";
}

/* 结构块 tag 栏按钮（复制/删除，与旧 art-copy/art-del 同一委托路径） */
function structCopyButton(){
  const copy = document.createElement("button");
  copy.className = "art-copy";
  copy.title = "复制此块 Markdown";
  copy.setAttribute("contenteditable", "false");
  copy.innerHTML = '<i class="ph ph-copy"></i>';
  return copy;
}
function structDelButton(){
  const del = document.createElement("button");
  del.className = "art-del";
  del.title = "删除这个块";
  del.setAttribute("contenteditable", "false");
  del.innerHTML = '<i class="ph ph-x"></i>';
  return del;
}

export const schema = new Schema({
  nodes: {
    doc: { content: "title block+" },
    /* 标题：文档一等公民，独立于正文（模型用 set_title 修改，不走 edit_workspace） */
    title: {
      content: "inline*",
      group: "block",
      defining: true,
      attrs: { blockId: { default: null } },
      parseDOM: [
        { tag: "p.note-title", getAttrs: dom => ({ blockId: dom.getAttribute("data-block-id") }) },
        { tag: "h1.note-title", getAttrs: dom => ({ blockId: dom.getAttribute("data-block-id") }) },
      ],
      toDOM: node => ["p", { class: "note-title", "data-block-id": node.attrs.blockId || undefined }, 0],
    },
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
      attrs: { tone: { default: null }, blockId: { default: null } },   /* tone: 提示块变体 tip|warn|note */
      parseDOM: [{ tag: "blockquote", getAttrs: dom => ({
        tone: [...dom.classList].find(c => ["tip","warn","note"].includes(c)) || null,
        blockId: dom.getAttribute("data-block-id"),
      }) }],
      toDOM: node => ["blockquote", {
        class: node.attrs.tone ? "callout " + node.attrs.tone : undefined,
        "data-block-id": node.attrs.blockId || undefined,
      }, 0],
    },
    /* ---------- 标准结构节点：agent 与用户共用同一套可编辑原语 ----------
       组件不再是一类类带 payload 的 atom；markdown 插入解析为标准节点直接可编辑，
       卡片质感由 CSS/装饰层承担。图片是唯一的原子内容。
       DOM 词汇保持旧版（.art.todo/.todo-row 等），编辑器/导出 CSS 零改动。 */
    checklist: {
      content: "check_item+",
      group: "block",
      defining: true,
      attrs: { blockId: { default: null }, label: { default: "" } },
      parseDOM: [{ tag: "div.art.todo, div.checklist", getAttrs: dom => ({
        blockId: dom.getAttribute("data-block-id"),
        label: dom.getAttribute("data-label") || "",
      }) }],
      toDOM(node) {
        let done = 0, total = 0;
        node.forEach(item => { total++; if(item.attrs.checked) done++; });
        const tag = document.createElement("div");
        tag.className = "art-tag";
        tag.setAttribute("contenteditable", "false");
        tag.textContent = (node.attrs.label || "行动清单") + " · " + done + "/" + total;
        tag.appendChild(structCopyButton());
        tag.appendChild(structDelButton());
        return ["div", {
          class: "art todo checklist",
          "data-block-id": node.attrs.blockId || undefined,
          "data-label": node.attrs.label || undefined,
        }, tag, ["div", { class: "check-body" }, 0]];
      },
    },
    check_item: {
      content: "inline*",
      attrs: { checked: { default: false } },
      defining: true,
      parseDOM: [{ tag: "div.todo-row, li.check-item", getAttrs: dom => ({
        checked: dom.classList.contains("done") || dom.getAttribute("data-checked") === "x",
      }) }],
      toDOM: node => ["div", { class: "todo-row" + (node.attrs.checked ? " done" : ""), "data-checked": node.attrs.checked ? "x" : " " },
        ["span", { class: "todo-box", contenteditable: "false" }],
        ["span", { class: "todo-txt" }, 0]],
    },
    bullet_list: {
      content: "list_item+",
      group: "block",
      attrs: { blockId: { default: null }, kind: { default: "list" } },   /* list | mm */
      parseDOM: [{ tag: "ul", getAttrs: dom => ({
        blockId: dom.getAttribute("data-block-id"),
        kind: dom.classList.contains("mm") || dom.getAttribute("data-kind") === "mm" ? "mm" : "list",
      }) }],
      toDOM: node => ["ul", { class: "note-list" + (node.attrs.kind === "mm" ? " mm" : ""), "data-kind": node.attrs.kind, "data-block-id": node.attrs.blockId || undefined }, 0],
    },
    list_item: {
      content: "paragraph bullet_list*",   /* 嵌套形态与真实数据一致：li>p + li>ul>li；Tab 缩进即插 bullet_list */
      attrs: { blockId: { default: null } },
      defining: true,
      parseDOM: [{ tag: "li", getAttrs: dom => ({ blockId: dom.getAttribute("data-block-id") }) }],
      toDOM: node => ["li", node.attrs.blockId ? { "data-block-id": node.attrs.blockId } : {}, 0],
    },
    table: {
      content: "table_row+",
      group: "block",
      defining: true,
      attrs: { blockId: { default: null }, label: { default: "" } },
      parseDOM: [{ tag: "table", getAttrs: dom => ({
        blockId: (dom.closest && dom.closest("[data-block-id]") ? dom.closest("[data-block-id]").getAttribute("data-block-id") : null) || dom.getAttribute("data-block-id"),
        label: (dom.closest && dom.closest(".art") ? dom.closest(".art").querySelector(".art-tag")?.getAttribute("data-label") : "") || "",
      }) }],
      toDOM(node) {
        const tag = document.createElement("div");
        tag.className = "art-tag";
        tag.setAttribute("contenteditable", "false");
        tag.textContent = node.attrs.label || "表格";
        tag.appendChild(structCopyButton());
        tag.appendChild(structDelButton());
        return ["div", {
          class: "art tbl",
          "data-block-id": node.attrs.blockId || undefined,
        }, tag, ["table", 0]];
      },
    },
    table_row: { content: "(table_header | table_cell)*", parseDOM: [{ tag: "tr" }], toDOM: () => ["tr", 0] },
    table_header: { content: "inline*", parseDOM: [{ tag: "th" }], toDOM: () => ["th", 0] },
    table_cell: { content: "inline*", parseDOM: [{ tag: "td" }], toDOM: () => ["td", 0] },
    image: {
      group: "block",
      atom: true,
      selectable: true,
      attrs: { src: { default: "" }, alt: { default: "" }, label: { default: "" }, blockId: { default: null } },
      parseDOM: [{ tag: "div.art.img", getAttrs: dom => {
        const img = dom.querySelector("img");
        return {
          src: img ? img.getAttribute("src") : "",
          alt: img ? (img.getAttribute("alt") || "") : "",
          label: (dom.querySelector(".art-tag")?.getAttribute("data-label")) || "",
          blockId: dom.getAttribute("data-block-id"),
        };
      } }, { tag: "img", getAttrs: dom => ({ src: dom.getAttribute("src") || "", alt: dom.getAttribute("alt") || "" }) }],
      toDOM(node) {
        const tag = document.createElement("div");
        tag.className = "art-tag";
        tag.setAttribute("contenteditable", "false");
        tag.textContent = node.attrs.label || "图片";
        tag.appendChild(structCopyButton());
        tag.appendChild(structDelButton());
        const cap = node.attrs.alt ? [["div", { class: "art-caption" }, node.attrs.alt]] : [];
        return ["div", {
          class: "art img",
          "data-block-id": node.attrs.blockId || undefined,
        }, tag, ["img", { src: node.attrs.src, alt: node.attrs.alt || "" }], ...cap];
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
    /* 荧光笔四色：schema 带颜色属性，MD 往返用 ==…=={green} 后缀语法 */
    highlight: {
      attrs: { color: { default: "yellow" } },
      parseDOM: [
        { tag: "mark", getAttrs: dom => ({ color: /hl-(\w+)/.exec(dom.className)?.[1] || "yellow" }) },
        ...["yellow", "green", "blue", "pink"].map(c => ({ tag: `mark.hl-${c}`, getAttrs: () => ({ color: c }) })),
      ],
      toDOM: n => ["mark", { class: "hl-" + n.attrs.color }, 0],
    },
    link: {
      attrs: { href: { default: "" } },
      inclusive: false,
      parseDOM: [{ tag: "a[href]", getAttrs: dom => {
        const href = safeLinkHref(dom.getAttribute("href"));
        return href ? { href } : false;
      } }],
      toDOM: node => ["a", { href: safeLinkHref(node.attrs.href) || "#", target: "_blank", rel: "noopener" }, 0],
    },
  },
});

/* ---------- 工具：HTML ↔ PM Doc ---------- */
/* 迁移期桥：复用现有 mdToNoteHTML/noteToMarkdown 的产物作为交换格式，
   避免一次性重写全部序列化逻辑。 */
export function htmlToDoc(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  let json = domToNodeJSON(tpl.content);
  // 首个 .h/heading 提升为独立的 title 节点（标题一等公民），其余保持正文。
  // p.note-title 已由 domToNodeJSON 解析为 title 时（noteTitleIdx !== -1）不再提升 .h，
  // 否则 title 导出的 p.note-title 与正文 .h 并存时首个 .h 会覆盖真标题。
  const noteTitleIdx = json.findIndex(j => j.type === "title");
  if (noteTitleIdx === -1) {
    const firstHeadingIdx = json.findIndex(j => j.type === "heading" && j.attrs?.level === 1);
    if (firstHeadingIdx !== -1) {
      const h = json[firstHeadingIdx];
      json[firstHeadingIdx] = { type: "title", content: h.content || [{ type: "text", text: " " }] };
    }
  }
  // 空笔记是合法状态：doc 要求 title+block，兜底空标题+空段落
  if (!json.length) json = [{ type: "title" }, { type: "paragraph" }];
  if (!json.some(j => j.type === "title")) json.unshift({ type: "title", content: [{ type: "text", text: " " }] });
  // doc 约束 title block+ ：只有 title 没有正文块时补一个空段落（否则整次 setEditorHTML 静默失败）
  if (json.length < 2) json.push({ type: "paragraph" });
  return schema.node("doc", null, json.map(j => Node.fromJSON(schema, j)));
}

/* Markdown 编辑操作处理的是正文片段，不能复用会自动提升/补齐 title 的完整文档转换。 */
export function htmlToFragment(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  let json = domToNodeJSON(tpl.content).map(j => j.type === "title" ? { ...j, type:"heading", attrs:{ ...(j.attrs || {}), level:1 } } : j);
  if(!json.length) json = [{ type:"paragraph" }];
  return json.map(j => Node.fromJSON(schema, j));
}

/* DOM 行内节点 → PM inline JSON（保留 strong/em/u/highlight/code/a，hard_break）。
   blockquote 等块级误入时降级取其文本。 */
function domInlineToPM(el) {
  const out = [];
  el.childNodes.forEach(child => {
    if (child.nodeType === 3) {
      if (child.textContent) out.push({ type: "text", text: child.textContent });
      return;
    }
    if (child.nodeType !== 1) return;
    if (child.tagName === "BR") { out.push({ type: "hard_break" }); return; }
    const tag = child.tagName;
    const inner = domInlineToPM(child);
    const wrapMark = (markName, markAttrs) => {
      inner.forEach(n => {
        if (n.type !== "text") { out.push(n); return; }
        const marks = n.marks || [];
        marks.push(markAttrs ? { type: markName, attrs: markAttrs } : { type: markName });
        out.push({ ...n, marks });
      });
    };
    if (tag === "STRONG" || tag === "B") wrapMark("strong");
    else if (tag === "EM" || tag === "I") wrapMark("em");
    else if (tag === "U") wrapMark("u");
    else if (tag === "MARK") wrapMark("highlight", { color: /hl-(\w+)/.exec(child.className || "")?.[1] || "yellow" });
    else if (tag === "CODE") wrapMark("code");
    else if (tag === "A") {
      const href = safeLinkHref(child.getAttribute("href"));
      if (href) wrapMark("link", { href }); else out.push(...inner);
    }
    else out.push(...inner);   // span 等透传
  });
  return out;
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
    // 列表：标准列表节点（嵌套保真）；旧版曾平铺为段落
    if (["UL","OL"].includes(child.tagName)) {
      const listJSON = listFromDOM(child);
      if(listJSON) nodes.push(listJSON);
      return;
    }
    // 顶层/组件内裸表格：标准表格节点
    if (child.tagName === "TABLE") {
      const tbl = tableFromDOM(child);
      if(tbl) nodes.push(tbl);
      return;
    }
    if (child.tagName === "HR") {
      nodes.push({ type: "paragraph", content: [{ type: "text", text: " " }] });
      return;
    }
    if (child.classList?.contains("art")) {
      /* 旧 art 组件 DOM → 标准节点迁移（mdToNoteHTML 仍产出这些 DOM 作传输语法） */
      const migrated = artToStandardJSON(child);
      if(migrated) nodes.push(...migrated);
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
    if (child.tagName === "BLOCKQUOTE") {
      const tone = [...child.classList].find(c => ["tip","warn","note"].includes(c)) || null;
      if(tone) nodeJSON.attrs = { ...(nodeJSON.attrs || {}), tone };
      const q = domToNodeJSON(child);
      // 空 blockquote（外部 HTML 可能产生）补一个空段落，否则 Node.fromJSON 因 content "block+" 校验失败
      nodeJSON.content = q.length ? q : [{ type: "paragraph" }];
    } else {
      // 行内解析：保留 strong/em/u/highlight/code/a（旧实现 textContent 丢全部格式）
      const inline = domInlineToPM(child);
      nodeJSON.content = inline.length ? inline : undefined;
    }
    if (nodeJSON.type === "paragraph" && !nodeJSON.content) delete nodeJSON.content;
    if (nodeJSON.type === "heading" && !nodeJSON.content) nodeJSON.content = [{ type: "text", text: " " }];
    nodes.push(nodeJSON);
  });
  return nodes;
}

/* UL/OL DOM → bullet_list JSON（list_item 内 paragraph，嵌套递归） */
function listFromDOM(ul){
  const kind = ul.classList?.contains("mm") || ul.getAttribute("data-kind") === "mm" ? "mm" : "list";
  const items = [];
  let lastItem = null;
  [...ul.children].forEach(child => {
    if(child.tagName === "UL" || child.tagName === "OL"){
      /* mdToNoteHTML 的缩进产物：子列表是 li 的兄弟——归入前一个条目 */
      const sub = listFromDOM(child);
      if(sub && lastItem) lastItem.content.push(sub);
      return;
    }
    if(child.tagName !== "LI") return;
    const para = child.ownerDocument.createElement("p");
    const subLists = [];
    [...child.childNodes].forEach(c => {
      if(c.nodeType === 1 && (c.tagName === "UL" || c.tagName === "OL")) subLists.push(c);
      else para.appendChild(c.cloneNode(true));
    });
    const paraJSON = domToNodeJSON(para)[0] || { type: "paragraph", content: [{ type: "text", text: " " }] };
    const item = { type: "list_item", content: [paraJSON] };
    subLists.forEach(sl => { const sub = listFromDOM(sl); if(sub) item.content.push(sub); });
    items.push(item);
    lastItem = item;
  });
  if(!items.length) return null;
  return { type: "bullet_list", attrs: { kind }, content: items };
}

/* table DOM → table 节点 JSON（首行 th → 表头；单元格保留行内格式） */
function tableFromDOM(tblDom){
  const rows = [...tblDom.querySelectorAll("tr")].map(tr => {
    const cells = [...tr.children].filter(c => ["TH","TD"].includes(c.tagName)).map(c => {
      const inline = domInlineToPM(c);
      return { type: c.tagName === "TH" ? "table_header" : "table_cell", content: inline.length ? inline : [] };
    });
    return cells.length ? { type: "table_row", content: cells } : null;
  }).filter(Boolean);
  if(!rows.length) return null;
  return { type: "table", content: rows };
}

/* 旧 art 组件 DOM → 标准节点（统一架构迁移：不留任何 payload blob） */
function artToStandardJSON(artDom){
  const kind = [...artDom.classList].find(c => ["tbl","mm","story","todo","img","callout"].includes(c)) || "story";
  const label = (artDom.getAttribute("data-label") || (artDom.querySelector(".art-tag")?.textContent || "").split(" · ")[0] || "").trim();
  const bid = artDom.getAttribute("data-block-id") || null;
  if(kind === "todo"){
    const items = [...artDom.querySelectorAll(".todo-row")].map(row => {
      const txt = row.querySelector(".todo-txt");
      const p = row.ownerDocument.createElement("p");
      if(txt) [...txt.childNodes].forEach(n => p.appendChild(n.cloneNode(true)));
      const inline = domInlineToPM(p);
      return { type: "check_item", attrs: { checked: row.classList.contains("done") }, content: inline.length ? inline : [{ type: "text", text: " " }] };
    }).filter(it => it.content.length);
    if(!items.length) return null;
    return [{ type: "checklist", attrs: { blockId: bid, label }, content: items }];
  }
  if(kind === "tbl"){
    const tbl = tableFromDOM(artDom.querySelector("table") || artDom);
    if(tbl) return [{ ...tbl, attrs: { ...(tbl.attrs || {}), blockId: bid, label } }];
    return null;
  }
  if(kind === "mm"){
    const ul = artDom.querySelector("ul") || artDom;
    const list = listFromDOM(ul);
    if(list) return [{ ...list, attrs: { ...(list.attrs || {}), blockId: bid, kind: "mm" } }];
    return null;
  }
  if(kind === "img"){
    const img = artDom.querySelector("img");
    if(!img) return null;
    const cap = artDom.querySelector(".art-caption");
    return [{ type: "image", attrs: { src: img.getAttribute("src") || "", alt: img.getAttribute("alt") || (cap ? cap.textContent : ""), label, blockId: bid } }];
  }
  if(kind === "callout"){
    const tone = [...artDom.classList].find(c => ["tip","warn","note"].includes(c)) || "tip";
    const lines = [...artDom.querySelectorAll(".callout-line")].map(n => n.textContent).filter(Boolean);
    const body = (lines.length ? lines : storyTextFromElement(artDom).split("\n")).filter(Boolean);
    const bq = document.createElement("blockquote");
    bq.className = tone;
    body.forEach(l => { const p = document.createElement("p"); p.textContent = l; bq.appendChild(p); });
    const q = domToNodeJSON(bq);
    return [{ type: "blockquote", attrs: { tone, blockId: bid }, content: q.length ? q : [{ type: "paragraph" }] }];
  }
  /* story：纯段落（卡片外观留给 CSS/历史，内容回归普通文档） */
  const paras = [...artDom.querySelectorAll("p")].map(p => domToNodeJSON(p)[0]).filter(Boolean);
  if(paras.length) return paras.map(j => j.type === "paragraph" || j.type === "heading" ? j : { ...j });
  const text = storyTextFromElement(artDom);
  return text.split("\n").filter(l => l.trim()).map(l => ({ type: "paragraph", content: [{ type: "text", text: l }] }));
}

function nodeNameToPMType(el) {
  if (el.tagName === "P") {
    if (el.classList?.contains("note-title")) return "title";   // 标题一等公民的存储格式
    return /^(h|h2|h3|h4)$/.test(el.className) ? "heading" : "paragraph";
  }
  if (el.tagName === "BLOCKQUOTE") return "blockquote";
  if (el.tagName === "UL" || el.tagName === "TABLE") return null;   // 已在前置分支处理
  return null;
}

/* doc → 编辑器 HTML（复用现有 .h/.h2/art CSS 结构） */
/* 行内内容 → HTML：保留 strong/em/u/mark/code/a（docToHTML 用 textContent 会丢全部格式） */
function inlineToHTML(node) {
  let out = "";
  const renderWiki = (escaped) => escaped.replace(/\[\[([^\]\|]+)\]\]/g, (all, name) =>
    '<span class="wikilink" data-target="' + name.trim() + '">' + all + "</span>");
  node.forEach(child => {
    if (child.isText) {
      let t = escapeHTML(child.text);
      const m = child.marks || [];
      const code = m.some(x => x.type.name === "code");
      if (code) t = "<code>" + t + "</code>";
      else {
        t = renderWiki(t);   // [[笔记标题]] 双向链接（code 内不解析）
        if (m.some(x => x.type.name === "strong")) t = "<strong>" + t + "</strong>";
        if (m.some(x => x.type.name === "em")) t = "<em>" + t + "</em>";
        if (m.some(x => x.type.name === "u")) t = "<u>" + t + "</u>";
        if (m.some(x => x.type.name === "highlight")) t = '<mark class="hl-' + (m.find(x => x.type.name === "highlight").attrs.color || "yellow") + '">' + t + "</mark>";
      }
      const link = m.find(x => x.type.name === "link");
      if (link && link.attrs.href) t = '<a href="' + escapeHTML(link.attrs.href) + '">' + t + "</a>";
      out += t;
    } else if (child.type.name === "hard_break") {
      out += "<br>";
    } else {
      out += inlineToHTML(child);
    }
  });
  return out;
}

export function docToHTML(doc) {
  const parts = [];
  doc.forEach(node => {
    const bid = node.attrs?.blockId ? ` data-block-id="${escapeHTML(node.attrs.blockId)}"` : "";
    if (node.type.name === "title") {
      // 标题导出为 p.note-title（htmlToDoc 精确解析回 title，不会与正文 .h 混淆）；空标题跳过
      const t = node.textContent.trim();
      if (t) parts.push(`<p class="note-title"${bid}>${inlineToHTML(node)}</p>`);
    } else if (node.type.name === "heading") {
      const cls = node.attrs.level === 1 ? "h" : "h" + node.attrs.level;
      parts.push(`<p class="${cls}"${bid}>${inlineToHTML(node)}</p>`);
    } else if (node.type.name === "checklist") {
      /* 导出沿用旧 .art.todo DOM 词汇，导出 CSS 零改动 */
      let done = 0, total = 0;
      node.forEach(it => { total++; if(it.attrs.checked) done++; });
      const tag = `<div class="art-tag">${escapeHTML(node.attrs.label || "行动清单")} · ${done}/${total}</div>`;
      const rows = [];
      node.forEach(it => rows.push(
        `<div class="todo-row${it.attrs.checked ? " done" : ""}"><span class="todo-box"></span><span class="todo-txt">${inlineToHTML(it)}</span></div>`));
      parts.push(`<div class="art todo"${bid}>${tag}${rows.join("")}</div>`);
    } else if (node.type.name === "bullet_list") {
      const renderList = (list, depth) => {
        const cls = list.attrs.kind === "mm" ? "note-list mm" : "note-list";
        const items = [];
        list.forEach(item => {
          let inner = "";
          item.forEach((child, _, i) => { inner += i === 0 ? `<p>${inlineToHTML(child)}</p>` : renderList(child, depth + 1); });
          items.push(`<li>${inner}</li>`);
        });
        return `<ul class="${cls}"${list.attrs.blockId ? ` data-block-id="${escapeHTML(list.attrs.blockId)}"` : ""}>${items.join("")}</ul>`;
      };
      parts.push(renderList(node, 0));
    } else if (node.type.name === "table") {
      const rows = [];
      node.forEach(tr => {
        const cells = [];
        tr.forEach(c => cells.push(`<${c.type.name === "table_header" ? "th" : "td"}>${inlineToHTML(c)}</${c.type.name === "table_header" ? "th" : "td"}>`));
        rows.push(`<tr>${cells.join("")}</tr>`);
      });
      parts.push(`<div class="art tbl"${bid}><div class="art-tag">${escapeHTML(node.attrs.label || "表格")}</div><table>${rows.join("")}</table></div>`);
    } else if (node.type.name === "image") {
      const a = node.attrs;
      parts.push(`<div class="art img"${bid}><div class="art-tag">${escapeHTML(a.label || "图片")}</div>` +
        `<img src="${escapeHTML(a.src || "")}" alt="${escapeHTML(a.alt || "")}">` +
        (a.alt ? `<div class="art-caption">${escapeHTML(a.alt)}</div>` : "") + `</div>`);
    } else if (node.type.name === "blockquote") {
      // 逐子块导出：多段落引用不再被压扁成单 <p>（往返保真）；tone → class
      const inner = [];
      node.forEach(p => inner.push(`<p>${inlineToHTML(p)}</p>`));
      const tone = node.attrs?.tone ? ` class="${escapeHTML(node.attrs.tone)}"` : "";
      parts.push(`<blockquote${tone}${bid}>${inner.join("")}</blockquote>`);
    } else {
      parts.push(`<p${bid}>${inlineToHTML(node)}</p>`);
    }
  });
  return parts.join("\n") || "<p></p>";
}

function escapeHTML(s) {
  // 双引号也要转义：href/alt/src 等属性插值点靠它防属性逃逸（"><img onerror=…>）
  return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

/* ---------- edit_workspace → PM 事务映射（任务2核心） ----------
   十一种 op 全部映射为一个事务：任一步抛错则事务不派发，工作区保持原样
   （与旧克隆 DOM 事务语义一致，且由 PM 保证原子性）。
   所有定位先解析为整数 pos（比 blockId+DOM 查找更精确）。 */
let _blockSeq = 0;
function newBlockId(){
  _blockSeq += 1;
  return "b" + Date.now().toString(36) + "-" + _blockSeq.toString(36);
}
function blockIndexAt(doc, targetId) {
  let found = null;
  doc.forEach((node, offset, i) => {
    if (node.attrs?.blockId === targetId) found = { index: i, pos: offset, node };
  });
  if (!found) throw new Error("找不到目标块 " + targetId);
  return found;
}

export { TextSelection };

/* ---------- doc → Markdown 序列化（唯一真相源，替代旧 editor DOM 版 noteToMarkdown） ---------- */
function inlineToMD(node) {
  let out = "";
  node.forEach(child => {
    if (child.isText) {
      let t = child.text;
      const m = child.marks || [];
      // mark 应用顺序：link 最外，code 内部不做嵌套
      const code = m.some(x => x.type.name === "code");
      if (code) t = "`" + t + "`";
      else {
        if (m.some(x => x.type.name === "strong")) t = "**" + t + "**";
        if (m.some(x => x.type.name === "em")) t = "*" + t + "*";
      if (m.some(x => x.type.name === "u")) t = "<u>" + t + "</u>";
        if (m.some(x => x.type.name === "highlight")) {
          const color = m.find(x => x.type.name === "highlight").attrs.color || "yellow";
          t = "==" + t + "==" + (color === "yellow" ? "" : "{" + color + "}");   // 非黄用 ==…=={color} 后缀，往返保真
        }
      }
      const link = m.find(x => x.type.name === "link");
      if (link && link.attrs.href) t = "[" + t + "](" + link.attrs.href + ")";
      out += t;
    } else if (child.type.name === "hard_break") {
      out += "\n";
    } else {
      out += inlineToMD(child);
    }
  });
  return out;
}

export function docToMarkdown(doc) {
  const lines = [];
  doc.forEach(node => {
    const name = node.type.name;
    if (name === "title") {
      // 导出为单个 # ：toolLoadNote 用 content_md 时经 mdToNoteHTML(.h)→htmlToDoc 提升回 title，闭环不丢
      const t = inlineToMD(node).trim();
      if (t) lines.push("# " + t, "");
      return;
    }
    if (name === "heading") {
      const lv = Math.min(node.attrs.level + 1, 6);   // h→##（与旧导出对称）
      lines.push("#".repeat(lv) + " " + inlineToMD(node).trim(), "");
    } else if (name === "blockquote") {
      /* 提示块（tone）导出为 [!tone] 引用，普通引用导出为 > 行，导入端统一闭环 */
      if(node.attrs?.tone) lines.push("> [!" + node.attrs.tone + "] 提示");
      node.forEach(p => { const t = inlineToMD(p).trim(); if (t) lines.push("> " + t); });
      lines.push("");
    } else if (name === "checklist") {
      /* 行动清单：markdown 任务列表，与 mdToNoteHTML 导入闭环 */
      node.forEach(item => {
        const t = inlineToMD(item).trim() || " ";
        lines.push(item.attrs.checked ? "- [x] " + t : "- [ ] " + t);
      });
      lines.push("");
    } else if (name === "bullet_list") {
      /* 导图（kind=mm）用 [!ALONGSIDE] 包装保住卡片身份，与导入端闭环 */
      if(node.attrs.kind === "mm") lines.push("> [!ALONGSIDE] 思维导图");
      const walk = (list, depth) => list.forEach(item => {
        item.forEach((child, _, idx) => {
          if(idx === 0){
            const t = inlineToMD(child).trim() || " ";
            lines.push("  ".repeat(depth) + "- " + t);
          } else walk(child, depth + 1);
        });
      });
      walk(node, 0);
      if(node.attrs.kind === "mm") lines.push("<!-- /ALONGSIDE -->");
      lines.push("");
    } else if (name === "table") {
      /* 管道表：首行统一作表头（导入端 [!ALONGSIDE]/裸表格均按首行 th 解析，闭环） */
      const rows = [];
      node.forEach(tr => {
        const cells = [];
        tr.forEach(c => {
          // \| 转义：单元格含竖线时保住列边界；换行压成空格保住行边界
          cells.push(inlineToMD(c).trim().replace(/\|/g, "\\|").replace(/\s*\n+\s*/g, " ") || " ");
        });
        rows.push(cells);
      });
      if(rows.length){
        lines.push("| " + rows[0].join(" | ") + " |");
        lines.push("|" + rows[0].map(() => " --- ").join("|") + "|");
        rows.slice(1).forEach(r => lines.push("| " + r.join(" | ") + " |"));
      }
      lines.push("");
    } else if (name === "image") {
      /* 图片保留 [!ALONGSIDE] 传输包装：alt/label 走注释行，导入端 P0-2 闭环 */
      lines.push("> [!ALONGSIDE] " + (node.attrs.label || "图片"));
      lines.push("![](" + node.attrs.src + ")");
      if (node.attrs.alt) lines.push("<!-- alongside-img-alt: " + node.attrs.alt + " -->");
      lines.push("<!-- /ALONGSIDE -->", "");
    } else if (name === "paragraph") {
      const t = inlineToMD(node).trim();
      if (t) lines.push(t);
      lines.push("");
    }
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
/* 完整 markdown 转换器注入点：boot 时由主文件注入 mdToNoteHTMLSafe+htmlToDoc 组合，
   使模型 markdown 的表格/待办/引用块等能收敛为对应 PM 节点（art.tbl 等）。
   未注入时退回内置轻量解析（纯文本+标题）。 */
let _mdToPMViaHTML = null;
export function setMdToPMConverter(fn) { _mdToPMViaHTML = fn; }

function mdToPMNode(md) {
  if (_mdToPMViaHTML) {
    try { return _mdToPMViaHTML(md); } catch (e) { /* 落回轻量解析 */ }
  }
  // 轻量 markdown → PM node（段内纯文本 + 标题，v1 范围）
  const out = [];
  const lines = String(md || "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    const hm = L.match(/^(#{1,4})\s+(.*)$/);
    if (hm) {
      const text = hm[2].trim();
      if (text) out.push({ type: "heading", attrs: { level: hm[1].length }, content: [{ type: "text", text }] });
      continue;
    }
    if (/^(-{3,}|\*{3,})\s*$/.test(L)) continue;   // hr 忽略（迁移期）
    const text = L.trim();
    if (text) out.push({ type: "paragraph", content: [{ type: "text", text }] });
  }
  if (!out.length) out.push({ type: "paragraph" });
  return out.map(j => Node.fromJSON(schema, { ...j, attrs: { ...(j.attrs || {}), blockId: newBlockId() } }));
}

/* 返回 null=成功；失败返回错误文本。ops 与旧协议同形。
   注意：ops 序列在同一个事务里逐步应用，每步基于上一步后的文档重新解析位置 */
export function applyWorkspaceOps(view, ops) {
  let doc = view.state.doc;
  const tr = view.state.tr;
  try {
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i] || {};
      const kind = String(op.op || "");
      const target = op.target_id ? blockIndexAt(doc, String(op.target_id)) : null;
      // 空/纯空白 markdown 静默成功会让模型误以为写入了内容（replace 还会把目标块删空）。
      // replace_all 例外：清空笔记是合法操作（系统提示有明确指引）。
      const nodesOf = md => {
        if (kind !== "replace_all" && !String(md || "").trim())
          throw new Error("第 " + (i+1) + " 条操作（" + kind + "）的 markdown 为空——请提供要插入/替换的实际内容");
        return mdToPMNode(md);
      };

      if (kind === "replace_range") {
        if (!op.end_id) throw new Error("第 " + (i+1) + " 条 replace_range 缺少 end_id");
        const end = blockIndexAt(doc, String(op.end_id));
        if (end.index < target.index) throw new Error("第 " + (i+1) + " 条 replace_range 终点在起点之前");
        const from = target.pos, to = end.pos + end.node.nodeSize;
        tr.replaceWith(from, to, nodesOf(op.markdown));
        doc = tr.doc;
        continue;
      }
      if (kind === "replace") {
        const from = target.pos, to = target.pos + target.node.nodeSize;
        const inserted = nodesOf(op.markdown);
        tr.replaceWith(from, to, inserted);
        /* 单块替换保留原 blockId：块身份跨操作连续，agent 后续定位不再漂移 */
        if (inserted.length === 1 && inserted[0].attrs?.blockId !== undefined && target.node.attrs?.blockId)
          tr.setNodeMarkup(from, null, { ...inserted[0].attrs, blockId: target.node.attrs.blockId });
        doc = tr.doc;
        continue;
      }
      if (kind === "delete") {
        tr.delete(target.pos, target.pos + target.node.nodeSize);
        doc = tr.doc;
        continue;
      }
      if (kind === "replace_text") {
        const text = target.node.textContent;
        let find = String(op.find_text || "");
        // 快照里标题带 ## 前缀（markdown 视图），PM textContent 无前缀——兼容两种写法
        const stripped = find.replace(/^(#{1,4})\s+/, "");
        const candidates = find !== stripped && text.includes(stripped) ? [stripped, find] : [find];
        let hitIdx = -1, hitLen = 0, usedFind = null;
        for (const cand of candidates) {
          const hits = cand ? text.split(cand).length - 1 : 0;
          if (hits === 1) { hitIdx = text.indexOf(cand); hitLen = cand.length; usedFind = cand; break; }
        }
        if (hitIdx === -1)
          throw new Error("第 " + (i+1) + " 条块内原文必须唯一命中，实际命中 " +
            (find ? text.split(find).length - 1 : 0) + " 处" +
            (stripped !== find ? "（提示：标题在系统里不带 ## 前缀，请用标题纯文本作为 find_text）" : ""));
        const from = target.pos + 1 + hitIdx, to = from + hitLen;
        const replacement = String(op.text ?? "");
        if(replacement) tr.replaceWith(from, to, schema.text(replacement));
        else tr.delete(from, to);
        doc = tr.doc;
        continue;
      }
      if (kind === "insert_before" || kind === "insert_after") {
        const pos = kind === "insert_before" ? target.pos : target.pos + target.node.nodeSize;
        tr.insert(pos, nodesOf(op.markdown));
        doc = tr.doc;
        continue;
      }
      if (kind === "move_before" || kind === "move_after") {
        if (!op.destination_id) throw new Error("第 " + (i+1) + " 条移动操作缺少 destination_id");
        const dest = blockIndexAt(doc, String(op.destination_id));
        if (dest.index === target.index) throw new Error("移动起点和终点不能相同");
        const size = target.node.nodeSize;
        const slice = doc.slice(target.pos, target.pos + size);
        tr.delete(target.pos, target.pos + size);
        const destPos = blockIndexAt(tr.doc, String(op.destination_id));
        tr.insert(kind === "move_before" ? destPos.pos : destPos.pos + destPos.node.nodeSize, slice.content);
        doc = tr.doc;
        continue;
      }
      if (kind === "append" || kind === "prepend") {
        const titleEnd = doc.firstChild?.type.name === "title" ? doc.firstChild.nodeSize : 0;
        tr.insert(kind === "append" ? doc.content.size : titleEnd, nodesOf(op.markdown));
        doc = tr.doc;
        continue;
      }
      if (kind === "replace_all") {
        const bodyFrom = doc.firstChild?.type.name === "title" ? doc.firstChild.nodeSize : 0;
        tr.replaceWith(bodyFrom, doc.content.size, nodesOf(op.markdown));
        doc = tr.doc;
        continue;
      }
      throw new Error("第 " + (i+1) + " 条操作类型未知：" + kind +
        "。可用操作：insert_before / insert_after / replace / replace_range / replace_text / delete / move_before / move_after / prepend / append / replace_all。");
    }
  } catch (err) {
    return err.message;   // 事务未派发，工作区原样
  }
  view.dispatch(tr.setMeta("alongside-remote", true));   // 整批原子生效；标记为工具写入（不触发停顿观察）
  return null;
}

/* 给文档中缺 blockId 的顶层节点补齐（旧数据/新插入都可能缺） */
let _ensuringIds = false;
export function ensurePMBlockIds(view) {
  if (_ensuringIds) return false;   // 防重入：dispatch 触发的 onTransaction 会再次调用本函数
  const doc = view.state.doc;
  const tr = view.state.tr;
  let changed = false;
  // ① 异常位置 title 降级（可能与 ID 补齐在同一事务会因 pos 偏移出错，故独立先做）
  doc.forEach((node, offset) => {
    if (node.type.name === "title" && offset > 0) {
      const para = schema.nodes.paragraph.create(node.attrs?.blockId ? { blockId: node.attrs.blockId } : {}, node.content);
      tr.replaceWith(offset, offset + node.nodeSize, para);
      changed = true;
    }
  });
  // ② 补齐/去重 blockId（基于降级后的新文档重新定位）
  const doc2 = tr.doc;
  const seen = new Set();
  let offset2 = 0;
  doc2.forEach(node => {
    let bid = node.attrs?.blockId;
    // 缺失或与其他块重复都重新生成——重复 ID 会让 edit_workspace 按ID定位时
    // 永远只命中第一个，其余同名块变成"模型看得见快照却删不掉"的残留
    if (!bid || seen.has(bid)) {
      bid = newBlockId();
      tr.setNodeMarkup(offset2, null, { ...node.attrs, blockId: bid });
      changed = true;
    }
    seen.add(bid);
    offset2 += node.nodeSize;
  });
  if (changed) {
    _ensuringIds = true;
    try { view.dispatch(tr.setMeta("alongside-remote", true)); } finally { _ensuringIds = false; }
  }
  return changed;
}

/* doc → 系统提示 block 快照：带整数位置区间（比旧 [block id] 更精确） */
export function buildBlockSnapshot(doc) {
  const blocks = [];
  doc.forEach((node, offset) => {
    if(node.type.name === "title") return;   // 标题只能通过 set_title 修改，不暴露给 edit_workspace
    const type = node.type.name === "heading" ? "标题" : node.type.name === "art" ? "组件" : "段落";
    const bid = node.attrs?.blockId || "";
    blocks.push(
      "[block id=" + bid + " pos=" + offset + ".." + (offset + node.nodeSize) + " type=" + type + "]\n" +
      node.textContent + "\n[/block]"
    );
  });
  return blocks.join("\n\n");
}

/* ---------- 专注模式：光标所在块之外降透明度 ---------- */
const focusKey = new PluginKey("focus");
export const focusPlugin = new Plugin({
  key: focusKey,
  state: { init: () => ({ on: false }), apply(tr, val) { const m = tr.getMeta(focusPlugin); return m === undefined ? val : { on: Boolean(m) }; } },
  props: {
    decorations(state) {
      if(!focusKey.getState(state).on) return null;
      const { $from, $to } = state.selection;
      const selFrom = $from.before(1), selTo = $to.after(1);
      const decos = [];
      state.doc.forEach((node, offset) => {
        const end = offset + node.nodeSize;
        if(end <= selFrom || offset >= selTo) decos.push(Decoration.node(offset, end, { class: "focus-dim" }));
      });
      return DecorationSet.create(state.doc, decos);
    },
  },
});
/* 开关：写入插件 meta；addToHistory=false 避免污染撤销栈 */
export function pmSetFocus(view, on) {
  view.dispatch(view.state.tr.setMeta(focusPlugin, Boolean(on)).setMeta("addToHistory", false));
  return Boolean(on);
}

/* ---------- 编辑器初始化 ---------- */
function buildPlugins() {
  return [
    trailingParaPlugin,
    structureKeymap,
    anchorPlugin,
    wikilinkPlugin,
    focusPlugin,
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
  ];
}

export function createPMEditor(place, initialHTML, { onTransaction } = {}) {
  const doc = htmlToDoc(initialHTML);
  const state = EditorState.create({ doc, plugins: buildPlugins() });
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

/* 丢弃撤销历史：全量回滚（如「撤销修改」按钮）后调用，
   否则 history 栈里残留与当前文档无关的旧条目，
   后续 Ctrl+Z 会空吞一步甚至穿越到启动种子状态。 */
export function resetHistory(view) {
  view.updateState(EditorState.create({ doc: view.state.doc, plugins: buildPlugins() }));
}


/* ---------- 锚点插件（任务3）：双击下锚，Decoration 徽章，管理面板数据源 ---------- */
export const anchorKey = new PluginKey("anchors");

function anchorInteract(view, node, nodePos, pos, event) {
  const st = anchorKey.getState(view.state);
  /* 只有点中锚点本身才取消：精确位置命中，或事件目标就是锚点徽章（点在徽章 DOM 上时
     posAtCoords 的坐标映射可能有 ±1 抖动，徽章目标是权威信号）。
     同一段落里点到其它位置不再误取消，照常下新锚。 */
  const badge = event?.target instanceof Element ? event.target.closest(".anchor-badge") : null;
  // 锚点存点击的精确位置（行中间点击就在中间显示），钳制在段内文字范围
  const anchorPos = Math.max(nodePos + 1, Math.min(pos, nodePos + node.nodeSize - 1));
  const hitA = st.a != null && (anchorPos === st.a || (badge && badge.textContent === "锚点1"));
  const hitB = st.b != null && (anchorPos === st.b || (badge && badge.textContent === "锚点2"));
  if (hitA) { view.dispatch(view.state.tr.setMeta(anchorKey, { a: null })); (window.showToast || console.log)("锚点1 取消了"); return true; }
  if (hitB) { view.dispatch(view.state.tr.setMeta(anchorKey, { b: null })); (window.showToast || console.log)("锚点2 取消了"); return true; }
  if (st.a == null) {
    view.dispatch(view.state.tr.setMeta(anchorKey, { a: anchorPos }));
    (window.showToast || console.log)("锚点1 下好了，再在结尾处 Ctrl+点击下锚点2");
    return true;
  }
  if (st.b == null) {
    view.dispatch(view.state.tr.setMeta(anchorKey, { b: anchorPos }));
    (window.showToast || console.log)("锚点2 下好了，对我说「补上两个锚点之间的剧情」");
    return true;
  }
  view.dispatch(view.state.tr.setMeta(anchorKey, { a: anchorPos }));
  (window.showToast || console.log)("锚点已重置：这里现在是锚点1");
  return true;
}

/* 双向链接编辑器内高亮：把 [[..]] 文本用 inline decoration 标记为 .wikilink（纯样式，不影响编辑） */
export const wikilinkPlugin = new Plugin({
  props: {
    decorations(state) {
      const decos = [];
      // 逐文本节点扫描 [[..]]
      state.doc.descendants((node, pos) => {
        if (!node.isText || !node.text || !node.text.includes("[[")) return;
        const re = /\[\[([^\]\|]+)\]\]/g;
        let m;
        while ((m = re.exec(node.text))){
          const from = pos + m.index, to = from + m[0].length;
          decos.push(Decoration.inline(from, to, { class: "wikilink", "data-target": m[1].trim() }));
        }
      });
      return DecorationSet.create(state.doc, decos);
    },
  },
});

/* ---------- 结构编辑键位：清单/列表/表格（标准节点直接编辑的核心交互） ---------- */
/* 找到光标所在层级的指定类型祖先：{ depth, node } 或 null */
function ctxAt($pos, typeName){
  for(let d = $pos.depth; d > 0; d--)
    if($pos.node(d).type.name === typeName) return { depth: d, node: $pos.node(d) };
  return null;
}
/* 把光标设到 pos 所在文本块的开头 */
function selectTextStart(view, pos){
  const $p = view.state.doc.resolve(pos);
  view.dispatch(view.state.tr.setSelection(TextSelection.near($p, 1)).scrollIntoView());
}
/* 表格导航：计算目标单元格的起始位置；失败返回 null */
function tableCellPos($from, cellDepth, dRow, dCol){
  const row = $from.node(cellDepth - 1), table = $from.node(cellDepth - 2);
  const rowIdx = $from.index(cellDepth - 1), colIdx = $from.index(cellDepth);
  const rows = table.childCount, cols = row.childCount;
  let r = rowIdx + dRow, c = colIdx + dCol;
  if(r < 0 || r >= rows || c < 0 || c >= cols) return { ok:false, rows, cols, rowIdx, colIdx, table };
  let pos = $from.before(cellDepth - 2) + 1;
  for(let i = 0; i < r; i++) pos += table.child(i).nodeSize;
  pos += 1;   // 进 row
  for(let j = 0; j < c; j++) pos += row.child(j).nodeSize;
  pos += 1;   // 进 cell
  return { ok:true, pos, rows, cols, rowIdx, colIdx, table };
}

export const structureKeymap = new Plugin({
  props: {
    handleKeyDown(view, event) {
      const { state } = view;
      const { $from, empty } = state.selection;
      if(!empty) return false;

      /* ---- 行动清单条目：check_item 是 textblock，非空拆分/合并交给 PM 默认键位；
         这里只处理“空条目”的退出语义（Enter/Backspace 都退出清单） ---- */
      const ci = ctxAt($from, "check_item");
      if(ci){
        const item = ci.node, offset = $from.before(ci.depth);
        const list = $from.node(ci.depth - 1);
        const listStart = $from.before(ci.depth - 1), listEnd = $from.after(ci.depth - 1);
        if((event.key === "Enter" || event.key === "Backspace") && !item.textContent.trim()){
          /* 清单后若已是空段（文末尾段插件常驻），直接删条目并落座该段，避免双空段 */
          const $after = state.doc.resolve(Math.min(listEnd, state.doc.content.size));
          const nextBlock = $after.nodeAfter;
          const reuseEmpty = nextBlock && nextBlock.type.name === "paragraph" && !nextBlock.textContent.trim();
          let tr;
          if(list.childCount === 1) tr = state.tr.replaceWith(listStart, listEnd, schema.nodes.paragraph.createAndFill());
          else tr = state.tr.delete(offset, offset + item.nodeSize);
          view.dispatch(tr);
          if(event.key === "Enter"){
            const at = reuseEmpty ? Math.min(tr.mapping.map(listEnd), view.state.doc.content.size) : Math.min(view.state.tr.selection.from, view.state.doc.content.size);
            view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at), 1)).scrollIntoView());
          }
          return true;
        }
      }

      /* ---- 通用列表条目（导图/普通列表）：Enter 空条目退出，Tab/Shift+Tab 升降级 ---- */
      const li = ctxAt($from, "list_item");
      if(li){
        const item = li.node, offset = $from.before(li.depth);
        const list = $from.node(li.depth - 1);
        const listStart = $from.before(li.depth - 1), listEnd = $from.after(li.depth - 1);
        if((event.key === "Enter" || event.key === "Backspace") && item.childCount === 1 && !item.firstChild.textContent.trim()){
          let tr;
          if(list.childCount === 1) tr = state.tr.replaceWith(listStart, listEnd, schema.nodes.paragraph.createAndFill());
          else tr = state.tr.delete(offset, offset + item.nodeSize);
          view.dispatch(tr);
          return true;
        }
        if(event.key === "Enter" && !event.shiftKey){
          /* 非空条目：把光标后的段落内容拆成新条目 */
          const para = item.firstChild;
          const paraDepth = li.depth + 1;
          if($from.depth >= paraDepth && $from.node(paraDepth) === para){
            const paraOffset = offset + 1;
            const cut = paraOffset + 1 + $from.parentOffset;
            const restPara = para.cut($from.parentOffset);
            const restItem = schema.nodes.list_item.createAndFill(null, restPara.nodeSize
              ? [schema.nodes.paragraph.createAndFill(null, restPara.content) || restPara]
              : undefined)
              || schema.nodes.list_item.createAndFill();
            if(restItem){
              const tr = state.tr.insert(cut, restItem);
              view.dispatch(tr.setSelection(TextSelection.create(tr.doc, cut + 2)).scrollIntoView());
              return true;
            }
          }
        }
        if(event.key === "Tab"){
          const idx = $from.index(li.depth - 1);
          if(!event.shiftKey && idx > 0){
            /* 缩进：包进上一条目（成为其子列表） */
            const prev = list.child(idx - 1);
            const prevOffset = offset - prev.nodeSize;
            const slice = view.state.doc.slice(offset, offset + item.nodeSize);
            const wrapper = schema.nodes.bullet_list.createAndFill({ kind: list.attrs.kind }, slice.content);
            if(wrapper){
              const tr = state.tr.delete(offset, offset + item.nodeSize);
              view.dispatch(tr.insert(tr.mapping.map(prevOffset + prev.nodeSize - 1), wrapper));
              return true;
            }
          }
          if(event.shiftKey){
            /* 升级：嵌套结构 …>list_item(外, d-2)>bullet_list(d-1)>list_item(当前, d)，提升到外层条目之后 */
            if($from.node(li.depth - 1)?.type.name === "bullet_list" && $from.node(li.depth - 2)?.type.name === "list_item"){
              const nestedList = $from.node(li.depth - 1);
              const lifted = view.state.doc.slice(offset, offset + item.nodeSize);
              let delFrom = offset, delTo = offset + item.nodeSize;
              if(nestedList.childCount === 1){   /* 只剩这一项：连嵌套壳一起删，不留空列表 */
                delFrom = $from.before(li.depth - 1);
                delTo = $from.after(li.depth - 1);
              }
              const outerEnd = $from.after(li.depth - 2);
              const tr = state.tr.delete(delFrom, delTo);
              view.dispatch(tr.insert(tr.mapping.map(outerEnd), lifted.content));
              return true;
            }
          }
          return true;   /* 列表内 Tab 不做插入缩进等默认行为 */
        }
      }

      /* ---- 表格：Tab/Shift+Tab 单元格导航（末格自动补行），Enter 下一行 ---- */
      const cellCtx = ctxAt($from, "table_header") || ctxAt($from, "table_cell");
      if(cellCtx){
        if(event.key === "Tab"){
          event.preventDefault();
          const nav = tableCellPos($from, cellCtx.depth, 0, event.shiftKey ? -1 : 1);
          if(nav.ok){ selectTextStart(view, nav.pos); return true; }
          if(event.shiftKey) return true;
          /* 行末：去下一行首格；最后一行则补一行 */
          const down = tableCellPos($from, cellCtx.depth, 1, -99);
          if(down.ok){ const first = tableCellPos($from, cellCtx.depth, 1, -down.colIdx); if(first.ok){ selectTextStart(view, first.pos); return true; } }
          const cols = down.cols || 1;
          const table = down.table;
          const tableOffset = $from.before(cellCtx.depth - 2);
          let rowEnd = tableOffset + 1;
          table.forEach(rowNode => rowEnd += rowNode.nodeSize);
          const newRow = schema.nodes.table_row.createAndFill(null, Array.from({ length: cols }, () =>
            schema.nodes.table_cell.createAndFill()));
          const tr = state.tr.insert(rowEnd, newRow);
          view.dispatch(tr);
          const pos = rowEnd + 2;   // 进新行首格
          selectTextStart(view, pos);
          return true;
        }
        if(event.key === "Enter" && !event.shiftKey){
          event.preventDefault();
          const cur = tableCellPos($from, cellCtx.depth, 0, 0);
          const down = tableCellPos($from, cellCtx.depth, 1, -cur.colIdx);
          if(down.ok){ selectTextStart(view, down.pos); return true; }
          /* 末行：单元格内软换行 */
          view.dispatch(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()));
          return true;
        }
      }
      return false;
    },
  },
});

/* ---------- 文末常驻空段落：清单/表格/图片等非文本块收尾时，点击文末空白会把光标
   挤进块内部（复现：打字进清单末条目）。Notion 式尾段让续写天然可用；
   导出时空段不产出内容，快照里也跳过。 */
export const trailingParaPlugin = new Plugin({
  appendTransaction(trs, oldState, newState){
    if(!trs.some(tr => tr.docChanged)) return null;
    const last = newState.doc.lastChild;
    if(!last || last.type.name === "paragraph") return null;
    const tr = newState.tr.insert(newState.doc.content.size, schema.nodes.paragraph.create());
    tr.setMeta("addToHistory", false);   // 自动补段不进撤销栈，避免空步骤噪音
    return tr;
  },
  props: {
    /* 点击最后一块下方的编辑器空白（容器 padding 区）：光标落到文末尾段，
       否则 posAtCoords 会把光标挤进清单/表格块内部 */
    handleDOMEvents: {
      mousedown(view, event){
        if(!(event.target === view.dom)) return false;
        const lastDOM = view.dom.lastElementChild;
        if(!lastDOM) return false;
        if(event.clientY <= lastDOM.getBoundingClientRect().bottom) return false;
        event.preventDefault();
        const $end = view.state.doc.resolve(Math.max(0, view.state.doc.content.size));
        view.dispatch(view.state.tr.setSelection(TextSelection.near($end, -1)));
        view.focus();
        return true;   // 接管事件：否则 PM 的 mouseup 会用 posAtCoords 把光标挤回块内
      },
    },
  },
});

export const anchorPlugin = new Plugin({
  key: anchorKey,
  state: {
    init: () => ({ a: null, b: null }),   // 各存 pos（文档位置）
    apply(tr, value) {
      // meta 优先（下锚/取消操作）
      const meta = tr.getMeta(anchorKey);
      if (meta) return { a: "a" in meta ? (meta.a ?? null) : value.a, b: "b" in meta ? (meta.b ?? null) : value.b };
      // 文档变化时锚点跟随映射（contenteditable 版做不到：位置随编辑自动修正）。
      // 宿主块被整块删除时（映射后落在删除点附近且原位置内容消失），清锚点而非保守
      // 落到下一块开头——否则快照会把锚点错标到无关块，模型把内容插错位置。
      const map = tr.mapping;
      const remap = (pos) => {
        if (pos == null) return null;
        // 用映射后位置语义判定：落在块缝（depth 0，不在任何文本块内）= 宿主块已消失，清锚点。
        try {
          const $m = tr.doc.resolve(map.map(pos, -1));
          if ($m.depth === 0) return null;   // doc 层缝 = 宿主块已消失
        } catch (e) { return null; }
        return map.map(pos, -1);
      };
      return {
        a: remap(value.a),
        b: remap(value.b),
      };
    },
  },
  props: {
    decorations(state) {
      const { a, b } = anchorKey.getState(state);
      const decos = [];
      const build = (pos, label) => {
        if (pos == null || pos < 0 || pos > state.doc.content.size) return;
        try { state.doc.resolve(pos); } catch (e) { return; }
        // 徽章挂在锚点精确位置（行中间点击就在中间显示）
        decos.push(Decoration.widget(pos, () => {
          const span = document.createElement("span");
          span.className = "anchor-badge";
          span.setAttribute("contenteditable", "false");
          span.textContent = label;
          return span;
        }, { side: 10 }));
      };
      build(a, "锚点1");
      build(b, "锚点2");
      return DecorationSet.create(state.doc, decos);
    },

    handleClickOn(view, pos, node, nodePos, event, direct) {
      // Ctrl/Cmd+点击：保留旧习惯；双击是等价补充
      if (!(event.ctrlKey || event.metaKey)) return false;
      if (!['paragraph', 'heading', 'title'].includes(node.type.name)) return false;
      return anchorInteract(view, node, nodePos, pos, event);
    },
  },
});

/* ---------- 编辑命令集（任务4补全）：工具栏/快捷键/交互全部走 PM 事务 ---------- */
/* 当前光标/选区所在顶层块 */
export function currentPMBlock(view) {
  const { $from } = view.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.attrs?.blockId !== undefined) {
      return { node, pos: $from.before(d), end: $from.after(d) };
    }
  }
  return null;
}

/* 标题分级：cls = "h"/"h2"/"h3"/"h4"/""（正文）。返回错误文本或 null */
export function pmApplyHeading(view, cls) {
  const level = cls === "h" || cls === "" ? 1 : parseInt(String(cls).replace("h", ""), 10);
  const cmd = cls ? setBlockType(schema.nodes.heading, { level }) : setBlockType(schema.nodes.paragraph);
  let ok = false;
  cmd(view.state, tr => { view.dispatch(tr); ok = true; });
  return ok ? null : "把光标放到要变成标题的那一行";
}

/* 行内格式切换 */
export function pmToggleMark(view, kind, color) {
  const markType = { bold: schema.marks.strong, italic: schema.marks.em, underline: schema.marks.u,
    highlight: schema.marks.highlight, code: schema.marks.code }[kind];
  if (!markType) return false;
  if (kind === "highlight" && color) {
    // 四色荧光笔：范围内已有同色 → 取消；否则统一设为该色（一事务内先除后加）
    const { from, to, empty } = view.state.selection;
    if (empty) { toggleMark(markType, { color })(view.state, view.dispatch); return true; }
    let hasSame = false;
    view.state.doc.nodesBetween(from, to, node => {
      if(node.isText && node.marks.some(m => m.type === markType && (m.attrs.color || "yellow") === color)) hasSame = true;
    });
    const tr = view.state.tr;
    if (hasSame) tr.removeMark(from, to, markType);
    else { tr.removeMark(from, to, markType); tr.addMark(from, to, markType.create({ color })); }
    view.dispatch(tr);
    return true;
  }
  toggleMark(markType)(view.state, view.dispatch);
  return true;
}

/* 列表 v1：无序列表转换为"- "前缀段落（保持迁移期纯文本模型一致性） */
export function pmToggleBulletList(view) {
  const { from, to, empty } = view.state.selection;
  if (empty) return false;
  const text = view.state.doc.textBetween(from, to, "\n");
  const lines = text.split("\n").map(l => l.replace(/^[-*+]\s+/, "")).filter(l => l.trim());
  if(!lines.length) return false;
  const list = schema.nodes.bullet_list.createAndFill({ kind: "list" },
    lines.map(l => schema.nodes.list_item.createAndFill(null, [schema.nodes.paragraph.create(null, l ? schema.text(l) : [])])));
  if(!list) return false;
  view.dispatch(view.state.tr.replaceWith(from, to, list));
  return true;
}

/* 选区纯文本（划选即谈用） */
export function pmSelectionText(view) {
  const { from, to } = view.state.selection;
  return view.state.doc.textBetween(from, to, "\n");
}

/* 选区是否在编辑器内且非空 */
export function pmHasSelection(view) {
  const { from, to, empty } = view.state.selection;
  return !empty && from !== to;
}

/* 光标前最近段落文本（停顿评论用） */
export function pmCurrentParaText(view) {
  const { $from } = view.state.selection;
  const para = $from.parent;
  return para.textContent || "";
}

/* 按 quote 定位块并滚动+闪烁（划选定位用） */
export function pmFlashByQuote(view, quote) {
  let found = null;
  view.state.doc.forEach((node, offset) => {
    if (!found && node.textContent.includes(quote)) {
      found = { node, pos: offset };
    }
  });
  if (!found) return false;
  const dom = view.nodeDOM(found.pos);
  if (dom && dom.scrollIntoView) {
    dom.scrollIntoView({ block: "center", behavior: "smooth" });
    dom.classList?.add("flash");
    setTimeout(() => dom.classList?.remove("flash"), 1900);
  }
  return true;
}

/* ---------- 标题专属操作（标题一等公民） ---------- */
/* 获取标题文本 */
export function getTitleText(view) {
  const title = view.state.doc.firstChild;
  return title && title.type.name === "title" ? title.textContent.trim() : "";
}
/* 设置标题文本（原子事务） */
export function setTitleText(view, text) {
  const title = view.state.doc.firstChild;
  if (!title || title.type.name !== "title") throw new Error("doc 结构缺少 title 节点");
  const clean = String(text || "").replace(/^#+\s*/, "").trim();   // 容错：剥掉模型可能带的 ## 前缀
  const from = 1, to = title.content.size + 1;
  view.dispatch(view.state.tr.replaceWith(from, to, clean ? schema.text(clean) : schema.text(" ")).setMeta("alongside-remote", true));
  return clean;
}

/* ---------- PM 模式图片插入（任务4补全） ---------- */
/* anchorPos: 锚点位置（可空）；paraText: 锚点/定位文本（可空）。
   返回 { ok:true, pos } 或 { ok:false, error }。实际生图由调用方等待后调用 insertImageArtAt。 */
export function pmCalcImagePos(view, anchorPos, paraText) {
  // 优先锚点
  if (anchorPos != null) {
    const st = anchorKey.getState(view.state);
    const p = anchorPos === 1 ? st.a : st.b;
    if (p != null) {
      // 锚点所在段落的末尾
      try {
        const $p = view.state.doc.resolve(Math.min(p, view.state.doc.content.size - 1));
        return { ok: true, pos: $p.after(1) };   // 修复：此前误写 $pos（未定义），锚点定位一直静默失败
      } catch (e) { /* 锚点位置非法（如文档刚被改短），走后续定位策略 */ }
    }
  }
  // 次选：按文本匹配段落末尾
  if (paraText) {
    let found = null;
    view.state.doc.forEach((node, offset) => {
      if (!found && node.textContent.includes(paraText)) {
        const $p = view.state.doc.resolve(offset + node.nodeSize - 1);
        try { found = $p.after(1); } catch (e) {}
      }
    });
    if (found) return { ok: true, pos: found };
  }
  // 兜底：文档末尾
  return { ok: true, pos: view.state.doc.content.size };
}

/* 在指定 pos 插入图片 art 节点 */
export function pmInsertImageArt(view, pos, src, alt, prompt) {
  /* 统一架构：图片是唯一原子节点；prompt 作为 alt 保留（快照/导出可见，模型下轮可识别） */
  const node = schema.nodes.image.create({
    src, alt: alt || "", label: "图片", blockId: newBlockId(),
  });
  view.dispatch(view.state.tr.insert(pos, node).setMeta("alongside-remote", true));
  return true;
}
