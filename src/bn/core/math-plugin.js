// Live KaTeX math rendering plugin (inline $...$ and display $$...$$) with Typora-style cursor-aware editing.
import katex from "katex";
import "katex/dist/katex.min.css";
import { Plugin, PluginKey, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

export const mathKey = new PluginKey("alongsideMath");

function renderTex(tex, displayMode) {
  try {
    return katex.renderToString(tex, {
      displayMode: !!displayMode,
      throwOnError: false,
      strict: "ignore",
      trust: false,
    });
  } catch {
    return "";
  }
}

export function findMathInDoc(doc) {
  const results = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") return false;
    if (!node.isTextblock) return true;
    const chunks = [];
    let full = "";
    node.forEach((child, offset) => {
      const isCode = child.marks && child.marks.some(m => m.type.name === "code");
      if (child.isText && child.text && !isCode) {
        chunks.push({ start: full.length, end: full.length + child.text.length, pmPos: pos + 1 + offset });
        full += child.text;
      } else {
        full += "\uFFFC";
      }
    });
    if (!full || !full.includes("$")) return false;

    const mapStart = (idx) => {
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i];
        if (idx >= c.start && idx < c.end) return c.pmPos + (idx - c.start);
      }
      return -1;
    };
    const mapEnd = (idx) => {
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i];
        if (idx > c.start && idx <= c.end) return c.pmPos + (idx - c.start);
      }
      return -1;
    };

    const len = full.length;
    let i = 0;
    while (i < len) {
      if (full[i] !== "$" || (i > 0 && full[i - 1] === "\\")) { i++; continue; }
      // Display math $$...$$
      if (i + 1 < len && full[i + 1] === "$") {
        let j = i + 2;
        while (j + 1 < len) {
          if (full[j] === "$" && full[j + 1] === "$" && full[j - 1] !== "\\") break;
          j++;
        }
        if (j + 1 < len && full[j] === "$" && full[j + 1] === "$") {
          const tex = full.slice(i + 2, j).trim();
          if (tex && !tex.includes("\uFFFC")) {
            const from = mapStart(i);
            const to = mapEnd(j + 2);
            if (from >= 0 && to > from) {
              results.push({ from, to, tex, display: true, delim: 2 });
            }
          }
          i = j + 2;
          continue;
        }
        i += 2;
        continue;
      }
      // Inline math $...$ (Pandoc/Typora rules: no space after opening $, no space before closing $, no digit right after closing $)
      if (i + 1 >= len || /\s/.test(full[i + 1]) || full[i + 1] === "\uFFFC") { i++; continue; }
      let j = i + 1;
      let found = -1;
      while (j < len) {
        if (full[j] === "\uFFFC" || full[j] === "\n") break;
        if (full[j] === "$" && full[j - 1] !== "\\") {
          if (!/\s/.test(full[j - 1]) && !(j + 1 < len && /\d/.test(full[j + 1]))) {
            found = j;
            break;
          }
        }
        j++;
      }
      if (found > i + 1) {
        const tex = full.slice(i + 1, found).trim();
        if (tex) {
          const from = mapStart(i);
          const to = mapEnd(found + 1);
          if (from >= 0 && to > from) {
            results.push({ from, to, tex, display: false, delim: 1 });
          }
        }
        i = found + 1;
      } else {
        i++;
      }
    }
    return false;
  });
  return results;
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
        if (editing) {
          decos.push(Decoration.inline(m.from, m.to, { class: "alongside-math-editing" }));
          if (m.display) {
            decos.push(
              Decoration.widget(
                m.to,
                () => {
                  const box = document.createElement("span");
                  box.className = "alongside-math-preview";
                  box.contentEditable = "false";
                  box.innerHTML = renderTex(m.tex, true);
                  return box;
                },
                { side: 1, ignoreSelection: true, key: `math-prev-${m.from}-${m.tex}` }
              )
            );
          }
        } else {
          decos.push(Decoration.inline(m.from, m.to, { class: "alongside-math-hidden" }));
          decos.push(
            Decoration.widget(
              m.to,
              (view) => {
                const el = document.createElement("span");
                el.className = m.display ? "alongside-math-render display" : "alongside-math-render inline";
                el.contentEditable = "false";
                el.title = "点击编辑公式";
                el.innerHTML = renderTex(m.tex, m.display);
                el.addEventListener("mousedown", e => {
                  e.preventDefault();
                  e.stopPropagation();
                  try {
                    const targetPos = Math.min(m.to - m.delim, Math.max(m.from + m.delim, m.from + m.delim));
                    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, targetPos)));
                    view.focus();
                  } catch {}
                });
                return el;
              },
              { side: 1, ignoreSelection: true, key: `math-${m.from}-${m.display ? "d" : "i"}-${m.tex}` }
            )
          );
        }
      }
      return DecorationSet.create(state.doc, decos);
    },
  },
});
