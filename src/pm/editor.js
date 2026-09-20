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
function tableRowsFromPayload(payload) {
  if (Array.isArray(payload?.rows)) return payload.rows.map(row => Array.isArray(row) ? row.map(String) : []);
  if (payload?.html) {
    const doc = new DOMParser().parseFromString(String(payload.html), "text/html");
    return tableRowsFromElement(doc.querySelector("table"));
  }
  return [];
}
function tableHasHeader(payload) {
  if(typeof payload?.header === "boolean") return payload.header;
  if(payload?.html) return !!new DOMParser().parseFromString(String(payload.html), "text/html").querySelector("tr:first-child th");
  return false;
}
function tablePayloadFromElement(table) {
  return { rows: tableRowsFromElement(table), header: !!table?.querySelector("tr:first-child th") };
}
function todoTextFromElement(dom) {
  return [...dom.querySelectorAll(".todo-row")].map(row =>
    (row.classList.contains("done") ? "☑ " : "☐ ") + (row.querySelector(".todo-txt")?.textContent || "")
  ).join("\n");
}
function mindmapTextFromElement(dom) {
  const lines = [];
  const walk = (list, depth) => {
    [...(list?.children || [])].forEach(el => {
      if(["UL","OL"].includes(el.tagName)){ walk(el, depth + 1); return; }
      if(el.tagName !== "LI") return;
      const own = [...el.childNodes].filter(n => !(n.nodeType === 1 && ["UL","OL"].includes(n.tagName)))
        .map(n => n.textContent).join("").trim();
      if(own) lines.push("  ".repeat(depth) + own);
      [...el.children].filter(child => ["UL","OL"].includes(child.tagName)).forEach(child => walk(child, depth + 1));
    });
  };
  const root = dom.querySelector("ul,ol");
  if(root) walk(root, 0);
  return lines.length ? lines.join("\n") : [...dom.childNodes]
    .filter(n => !(n.nodeType === 1 && n.classList.contains("art-tag")))
    .map(n => n.textContent).join("\n").trim();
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
function appendSafeTable(parent, rows, hasHeader = false) {
  const table = document.createElement("table");
  rows.forEach((cells, rowIndex) => {
    const tr = document.createElement("tr");
    cells.forEach(value => {
      const cell = document.createElement(hasHeader && rowIndex === 0 ? "th" : "td");
      cell.textContent = String(value);
      tr.appendChild(cell);
    });
    table.appendChild(tr);
  });
  parent.appendChild(table);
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
          const kind = [...dom.classList].find(c => ["tbl","mm","story","todo","img","callout"].includes(c)) || "story";
          const img = dom.querySelector("img");
          const table = dom.querySelector("table");
          const tone = ([...dom.classList].find(c => ["tip","warn","note"].includes(c))) || "tip";
          return {
            kind,
            label: (dom.querySelector(".art-tag")?.textContent || "").split(" · ")[0],
            payload: img ? { src: img.getAttribute("src"), alt: img.getAttribute("alt") || "" }
              : kind === "callout" ? { tone, text: [...dom.querySelectorAll(".callout-line")].map(n => n.textContent).join("\n").slice(0, 2000) }
              : table ? tablePayloadFromElement(table)
              : kind === "todo" ? { text: todoTextFromElement(dom).slice(0, 2000) }
              : kind === "mm" ? { text: mindmapTextFromElement(dom).slice(0, 2000) }
              : { text: storyTextFromElement(dom).slice(0, 2000) },
          };
        },
      }],
      toDOM(node) {
        // 复用 .art CSS；卡片质感、徽章、待办交互、图注均由样式层与事件委托处理
        const { kind, label, payload } = node.attrs;
        const wrap = document.createElement("div");
        wrap.className = "art " + kind + (kind === "callout" ? " " + (payload.tone || "tip") : "");
        wrap.setAttribute("contenteditable", "false");
        if (node.attrs.blockId) wrap.setAttribute("data-block-id", node.attrs.blockId);
        const tag = document.createElement("div");
        tag.className = "art-tag";
        let tagText = (label || (kind === "callout" ? "提示" : "组件"));
        if (kind === "todo" && payload.text) {
          const lines = payload.text.split("\n").filter(l => l.trim());
          tagText += " · " + lines.filter(l => /^\s*☑/.test(l)).length + "/" + lines.length;
        }
        tag.textContent = tagText;
        const copy = document.createElement("button");
        copy.className = "art-copy";
        copy.title = "复制此块 Markdown";
        copy.setAttribute("contenteditable", "false");
        copy.innerHTML = '<i class="ph ph-copy"></i>';
        tag.appendChild(copy);
        const del = document.createElement("button");
        del.className = "art-del";
        del.title = "删除这个块";
        del.setAttribute("contenteditable", "false");
        del.innerHTML = '<i class="ph ph-x"></i>';
        tag.appendChild(del);
        wrap.appendChild(tag);
        if (kind === "img" && payload.src) {
          const img = document.createElement("img");
          img.src = payload.src; img.alt = payload.alt || "";
          wrap.appendChild(img);
          if (payload.alt) {
            const cap = document.createElement("div");
            cap.className = "art-caption";
            cap.textContent = payload.alt;
            wrap.appendChild(cap);
          }
        } else if (kind === "todo" && payload.text) {
          payload.text.split("\n").filter(l => l.trim()).forEach(line => {
            const row = document.createElement("div");
            row.className = "todo-row" + (/^\s*☑/.test(line) ? " done" : "");
            const box = document.createElement("span"); box.className = "todo-box";
            const txt = document.createElement("span"); txt.className = "todo-txt";
            txt.textContent = line.replace(/^\s*[☐☑]\s*/, "");
            row.appendChild(box); row.appendChild(txt);
            wrap.appendChild(row);
          });
        } else if (kind === "callout" && payload.text) {
          payload.text.split("\n").filter(l => l.trim()).forEach(line => {
            const ln = document.createElement("div");
            ln.className = "callout-line";
            ln.textContent = line;
            wrap.appendChild(ln);
          });
        } else if (kind === "tbl") {
          appendSafeTable(wrap, tableRowsFromPayload(payload), tableHasHeader(payload));
        } else if (payload.text) {
          const pre = document.createElement("div");
          pre.style.whiteSpace = "pre-wrap";
          pre.textContent = payload.text;
          wrap.appendChild(pre);
        }
        return wrap;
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
      const kind = [...child.classList].find(c => ["tbl","mm","story","todo","img","callout"].includes(c)) || "story";
      const img = child.querySelector("img");
      const tone = ([...child.classList].find(c => ["tip","warn","note"].includes(c))) || "tip";
      // 剥 art-tag；块级子元素间补换行，保证 todo/mm/story 文本可逐行解析
      const artBody = [...child.childNodes]
        .filter(n => !(n.nodeType === 1 && n.classList.contains("art-tag")))
        .map(n => n.nodeType === 1 && /^(P|DIV|UL|LI|TABLE)$/.test(n.tagName) ? n.textContent + "\n" : n.textContent)
        .join("").replace(/\n{2,}/g, "\n").trim();
      let payload;
      if (img) payload = { src: img.getAttribute("src"), alt: img.getAttribute("alt") || "" };
      else if (kind === "todo" && child.querySelector(".todo-row"))
        // 待办交互行：从 DOM 结构重建 ☐/☑ 文本（样式化圆圈不携带符号，避免污染 textContent）
        payload = { text: todoTextFromElement(child) };
      else if (kind === "callout")
        payload = { tone, text: [...child.querySelectorAll(".callout-line")].map(n => n.textContent).join("\n") };
      else if (kind === "tbl") payload = tablePayloadFromElement(child.querySelector("table"));
      else if (kind === "mm") payload = { text: mindmapTextFromElement(child) };
      else if (kind === "story") payload = { text: storyTextFromElement(child) };
      else payload = { text: artBody };
      nodeJSON.attrs = { kind, label: (child.querySelector(".art-tag")?.textContent || "").split(" · ")[0], payload,
        ...(nodeJSON.attrs?.blockId ? { blockId: nodeJSON.attrs.blockId } : {}) };   /* 保留 data-block-id，art 身份不随重建丢失 */
    } else if (child.tagName === "BLOCKQUOTE") {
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

function nodeNameToPMType(el) {
  if (el.tagName === "P") {
    if (el.classList?.contains("note-title")) return "title";   // 标题一等公民的存储格式
    return /^(h|h2|h3|h4)$/.test(el.className) ? "heading" : "paragraph";
  }
  if (el.tagName === "BLOCKQUOTE") return "blockquote";
  if (el.classList?.contains("art")) return "art";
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
    } else if (node.type.name === "art") {
      parts.push(artToHTML(node));
    } else if (node.type.name === "blockquote") {
      // 逐子块导出：多段落引用不再被压扁成单 <p>（往返保真）
      const inner = [];
      node.forEach(p => inner.push(`<p>${inlineToHTML(p)}</p>`));
      parts.push(`<blockquote>${inner.join("")}</blockquote>`);
    } else {
      parts.push(`<p${bid}>${inlineToHTML(node)}</p>`);
    }
  });
  return parts.join("\n") || "<p></p>";
}

function artToHTML(node) {
  const { kind, label, payload, blockId } = node.attrs;
  const tone = kind === "callout" ? " " + (payload.tone || "tip") : "";
  let inner = "";
  // src/alt 均转义：alt 含 \"><img onerror=…> 时可逃逸属性结构
  if (kind === "img" && payload.src) {
    inner = `<img src="${escapeHTML(payload.src)}" alt="${escapeHTML(payload.alt || "")}">`;
    if (payload.alt) inner += `<div class="art-caption">${escapeHTML(payload.alt)}</div>`;
  }
  else if (kind === "todo" && payload.text)
    inner = payload.text.split("\n").filter(l => l.trim()).map(l => {
      const done = /^\s*☑/.test(l);
      return `<div class="todo-row${done ? " done" : ""}"><span class="todo-box"></span><span class="todo-txt">${escapeHTML(l.replace(/^\s*[☐☑]\s*/, ""))}</span></div>`;
    }).join("");
  else if (kind === "callout" && payload.text)
    inner = payload.text.split("\n").filter(l => l.trim()).map(l => `<div class="callout-line">${escapeHTML(l)}</div>`).join("");
  else if (kind === "tbl") {
    const rows = tableRowsFromPayload(payload);
    const hasHeader = tableHasHeader(payload);
    inner = "<table>" + rows.map((row, rowIndex) => "<tr>" + row.map(value =>
      `<${hasHeader && rowIndex === 0 ? "th" : "td"}>${escapeHTML(value)}</${hasHeader && rowIndex === 0 ? "th" : "td"}>`
    ).join("") + "</tr>").join("") + "</table>";
  }
  else if (payload.text) inner = `<div style="white-space:pre-wrap">${escapeHTML(payload.text)}</div>`;
  const tagText = kind === "todo" && payload.text
    ? (label || "行动清单") + " · " + payload.text.split("\n").filter(l => /^\s*☑/.test(l)).length + "/" + payload.text.split("\n").filter(l => l.trim()).length
    : (label || (kind === "callout" ? "提示" : "组件")) + " · 并肩生成";
  return `<div class="art ${kind}${tone}" contenteditable="false"${blockId ? ` data-block-id="${escapeHTML(blockId)}"` : ""}><div class="art-tag">${escapeHTML(tagText)}</div>${inner}</div>`;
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
      node.forEach(p => { const t = inlineToMD(p).trim(); if (t) lines.push("> " + t); });
      lines.push("");
    } else if (name === "art") {
      const { kind, label, payload } = node.attrs;
      if (kind === "callout") {
        // callout 导出为 [!tone] 引用块，与导入端闭环
        lines.push("> [!" + (payload.tone || "tip") + "] " + (label || ""));
        (payload.text || "").split("\n").filter(l => l.trim()).forEach(l => lines.push("> " + l));
        lines.push("");
        return;
      }
      lines.push("> [!ALONGSIDE] " + (label || "组件"));
      if (kind === "img" && payload.src) {
        lines.push("![](" + payload.src + ")");
        if (payload.alt) lines.push("<!-- alongside-img-alt: " + payload.alt + " -->");
      } else if (kind === "tbl") {
        tableRowsFromPayload(payload).forEach((row, i) => {
          // \| 转义：单元格含竖线时保住列边界；换行压成空格保住行边界
          const cells = row.map(value => String(value).trim().replace(/\|/g, "\\|").replace(/\s*\n+\s*/g, " "));
          lines.push("| " + cells.join(" | ") + " |" + (i === 0 ? "\n|" + cells.map(() => " --- ").join("|") + "|" : ""));
        });
      } else if (kind === "mm" && payload.text) {
        payload.text.split("\n").filter(Boolean).forEach(l => {
          const indent = /^\s*/.exec(l)?.[0] || "";
          lines.push(indent + "- " + l.trim());
        });
      } else if (kind === "todo" && payload.text) {
        payload.text.split("\n").filter(l => l.trim()).forEach(l =>
          lines.push(l.replace(/^\s*☐\s*/, "- [ ] ").replace(/^\s*☑\s*/, "- [x] ")));
      } else if (payload.text) {
        payload.text.split("\n").filter(l => l.trim()).forEach(l => lines.push(l));
      }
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
        tr.replaceWith(from, to, nodesOf(op.markdown));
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
  const tr = view.state.tr;
  if (empty) return false;
  const text = view.state.doc.textBetween(from, to, "\n");
  const lines = text.split("\n").map(l => l.replace(/^[-*+]\s+/, ""));
  tr.replaceWith(from, to, lines.map(l =>
    Node.fromJSON(schema, { type: "paragraph", content: [{ type: "text", text: "- " + l }] })));
  view.dispatch(tr);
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
  const node = Node.fromJSON(schema, {
    type: "art", attrs: { kind: "img", label: "图片", payload: { src, alt: alt || "", prompt: prompt || "" }, blockId: newBlockId() },
  });
  view.dispatch(view.state.tr.insert(pos, node).setMeta("alongside-remote", true));
  return true;
}
