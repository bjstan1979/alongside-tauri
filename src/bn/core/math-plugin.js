// Live KaTeX math rendering (inline $...$, single-block $$...$$, and multi-block $$\n...\n$$) with Typora-style cursor-aware editing.
import katex from "katex";
import "katex/dist/katex.min.css";
import { Plugin, PluginKey, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

export const mathKey = new PluginKey("alongsideMath");

function renderTex(tex, displayMode) {
  try {
    return katex.renderToString(tex, { displayMode: !!displayMode, throwOnError: false, strict: "ignore", trust: false });
  } catch { return ""; }
}

function extractTextblock(node, pos) {
  const chunks = [];
  let full = "";
  node.forEach((child, offset) => {
    const isCode = child.marks && child.marks.some(m => m.type.name === "code");
    if (child.isText && child.text && !isCode) {
      chunks.push({ start: full.length, end: full.length + child.text.length, pmPos: pos + 1 + offset });
      full += child.text;
    } else if (child.type && child.type.name === "hardBreak") {
      chunks.push({ start: full.length, end: full.length + 1, pmPos: pos + 1 + offset });
      full += "\n";
    } else {
      full += "\uFFFC";
    }
  });
  return { chunks, full };
}

const PROSE_MATH_TYPES = new Set([
  "paragraph", "heading", "bulletListItem", "numberedListItem",
  "checkListItem", "toggleListItem", "quote", "tableParagraph",
]);

export function findMathInDoc(doc) {
  const results = [];
  const rawBlocks = [];
  doc.descendants((node, pos) => {
    if (node.type.spec?.code || node.type.name === "codeBlock" || node.type.name === "diagram" || node.type.name === "mindmap") {
      rawBlocks.push({ isBreak: true });
      return false;
    }
    if (node.type.name === "blockContainer") {
      node.descendants((child, relPos) => {
        const absPos = pos + 1 + relPos;
        if (child.type.name === "blockContainer") return false;
        if (child.type.spec?.code || child.type.name === "codeBlock" || child.type.name === "diagram" || child.type.name === "mindmap") {
          rawBlocks.push({ isBreak: true });
          return false;
        }
        if (child.isTextblock) {
          if (!PROSE_MATH_TYPES.has(child.type.name)) {
            rawBlocks.push({ isBreak: true });
            return false;
          }
          const { chunks, full } = extractTextblock(child, absPos);
          rawBlocks.push({
            isBreak: false, typeName: child.type.name, pos: absPos, endPos: absPos + child.nodeSize,
            contentStart: absPos + 1, contentEnd: absPos + child.nodeSize - 1,
            containerPos: pos, containerEnd: pos + node.nodeSize, chunks, full,
          });
          return false;
        }
        return true;
      });
      return true;
    }
    return true;
  });

  const seenPos = new Set();
  const ordered = [];
  for (const b of rawBlocks) {
    if (b.isBreak) { ordered.push(b); continue; }
    if (seenPos.has(b.pos)) continue;
    seenPos.add(b.pos);
    ordered.push(b);
  }

  // Pass 1: Multi-block display math ($$\n...\n$$ across consecutive paragraphs)
  const consumed = new Set();
  for (let i = 0; i < ordered.length; i++) {
    const b = ordered[i];
    if (b.isBreak || consumed.has(i) || b.typeName !== "paragraph") continue;
    const trimmed = b.full.trim();
    if (!trimmed.startsWith("$$")) continue;
    const afterOpen = trimmed.slice(2);
    if (afterOpen.includes("$$")) continue;

    let closeIdx = -1;
    const limit = Math.min(ordered.length, i + 15);
    for (let j = i + 1; j < limit; j++) {
      const nb = ordered[j];
      if (nb.isBreak || nb.typeName !== "paragraph") break;
      const nt = nb.full.trim();
      if (nt === "$$" || (nt.endsWith("$$") && !nt.startsWith("$$"))) { closeIdx = j; break; }
      if (nt.startsWith("$$")) break;
    }
    if (closeIdx > i) {
      const parts = [];
      if (afterOpen.trim()) parts.push(afterOpen.trim());
      for (let k = i + 1; k < closeIdx; k++) parts.push(ordered[k].full);
      const closeTrim = ordered[closeIdx].full.trim();
      if (closeTrim.length > 2) parts.push(closeTrim.slice(0, -2).trim());
      const tex = parts.join("\n").trim();
      if (tex && !tex.includes("\uFFFC")) {
        const spanBlocks = ordered.slice(i, closeIdx + 1);
        const first = spanBlocks[0];
        const last = spanBlocks[spanBlocks.length - 1];
        const clickBlock = spanBlocks.length > 2 ? spanBlocks[1] : first;
        results.push({
          multiBlock: true, from: first.contentStart, to: last.contentEnd,
          clickPos: clickBlock.contentStart, blocks: spanBlocks, tex, display: true, delim: 2,
        });
        for (let k = i; k <= closeIdx; k++) consumed.add(k);
        i = closeIdx;
      }
    }
  }

  // Pass 2: Single-block inline ($...$) and display ($$...$$, including <br> hardBreaks)
  for (let idx = 0; idx < ordered.length; idx++) {
    const b = ordered[idx];
    if (b.isBreak || consumed.has(idx)) continue;
    const { chunks, full } = b;
    if (!full || !full.includes("$")) continue;

    const mapStart = (p) => { for (const c of chunks) if (p >= c.start && p < c.end) return c.pmPos + (p - c.start); return -1; };
    const mapEnd = (p) => { for (const c of chunks) if (p > c.start && p <= c.end) return c.pmPos + (p - c.start); return -1; };

    const len = full.length;
    let i = 0;
    while (i < len) {
      if (full[i] !== "$" || (i > 0 && full[i - 1] === "\\")) { i++; continue; }
      if (i + 1 < len && full[i + 1] === "$") {
        let j = i + 2;
        while (j + 1 < len && !(full[j] === "$" && full[j + 1] === "$" && full[j - 1] !== "\\")) j++;
        if (j + 1 < len && full[j] === "$" && full[j + 1] === "$") {
          const tex = full.slice(i + 2, j).trim();
          if (tex && !tex.includes("\uFFFC")) {
            const from = mapStart(i);
            const to = mapEnd(j + 2);
            if (from >= 0 && to > from) results.push({ multiBlock: false, from, to, tex, display: true, delim: 2 });
          }
          i = j + 2;
          continue;
        }
        i += 2;
        continue;
      }
      if (i + 1 >= len || /\s/.test(full[i + 1]) || full[i + 1] === "\uFFFC") { i++; continue; }
      let j = i + 1;
      let found = -1;
      while (j < len) {
        if (full[j] === "\uFFFC" || full[j] === "\n") break;
        if (full[j] === "$" && full[j - 1] !== "\\" && !/\s/.test(full[j - 1]) && !(j + 1 < len && /\d/.test(full[j + 1]))) {
          found = j; break;
        }
        j++;
      }
      if (found > i + 1) {
        const tex = full.slice(i + 1, found).trim();
        if (tex) {
          const from = mapStart(i);
          const to = mapEnd(found + 1);
          if (from >= 0 && to > from) results.push({ multiBlock: false, from, to, tex, display: false, delim: 1 });
        }
        i = found + 1;
      } else { i++; }
    }
  }
  return results;
}

function makeMathWidget(m, targetPos) {
  return (view) => {
    const el = document.createElement("span");
    el.className = m.display ? "alongside-math-render display" : "alongside-math-render inline";
    el.contentEditable = "false";
    el.title = "点击编辑公式";
    el.innerHTML = renderTex(m.tex, m.display);
    el.addEventListener("mousedown", e => {
      e.preventDefault();
      e.stopPropagation();
      try {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, targetPos)));
        view.focus();
      } catch {}
    });
    return el;
  };
}

function makePreviewWidget(tex) {
  return () => {
    const box = document.createElement("span");
    box.className = "alongside-math-preview";
    box.contentEditable = "false";
    box.innerHTML = renderTex(tex, true);
    return box;
  };
}

export const mathPlugin = new Plugin({
  key: mathKey,
  props: {
    decorations(state) {
      const items = findMathInDoc(state.doc);
      if (!items.length) return null;
      const sel = state.selection;
      const decos = [];
      for (const m of items) {
        const editing = sel.from <= m.to && sel.to >= m.from;
        if (m.multiBlock) {
          if (editing) {
            for (const b of m.blocks) {
              if (b.contentEnd > b.contentStart) decos.push(Decoration.inline(b.contentStart, b.contentEnd, { class: "alongside-math-editing" }));
            }
            decos.push(Decoration.widget(m.to, makePreviewWidget(m.tex), { side: 1, ignoreSelection: true, key: `math-mprev-${m.from}-${m.tex}` }));
          } else {
            const first = m.blocks[0];
            if (first.contentEnd > first.contentStart) decos.push(Decoration.inline(first.contentStart, first.contentEnd, { class: "alongside-math-hidden" }));
            decos.push(Decoration.widget(first.contentEnd, makeMathWidget(m, m.clickPos), { side: 1, ignoreSelection: true, key: `math-m-${first.pos}-${m.tex}` }));
            for (let k = 1; k < m.blocks.length; k++) {
              decos.push(Decoration.node(m.blocks[k].containerPos, m.blocks[k].containerEnd, { class: "alongside-math-block-folded" }));
            }
          }
          continue;
        }
        if (editing) {
          decos.push(Decoration.inline(m.from, m.to, { class: "alongside-math-editing" }));
          if (m.display) decos.push(Decoration.widget(m.to, makePreviewWidget(m.tex), { side: 1, ignoreSelection: true, key: `math-prev-${m.from}-${m.tex}` }));
        } else {
          decos.push(Decoration.inline(m.from, m.to, { class: "alongside-math-hidden" }));
          const targetPos = Math.min(m.to - m.delim, m.from + m.delim);
          decos.push(Decoration.widget(m.to, makeMathWidget(m, targetPos), { side: 1, ignoreSelection: true, key: `math-${m.from}-${m.display ? "d" : "i"}-${m.tex}` }));
        }
      }
      return DecorationSet.create(state.doc, decos);
    },
  },
});
