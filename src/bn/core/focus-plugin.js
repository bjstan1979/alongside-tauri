// Focus mode plugin: dims non-active blocks (paragraph mode) or non-active sentences (sentence mode).
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

export const focusKey = new PluginKey("alongsideFocus");

function splitSentenceSpans(full) {
  // Split on CJK sentence terminators, !/?/newline, or English '.' not inside decimals (e.g. 3.14 / v1.2)
  const spans = [];
  const re = /[^。！？!?\n.]+(?:\.(?=\d)[^。！？!?\n.]*)*(?:(?:[。！？!?\n]+|\.(?!\d)(?=\s|$|["”’」』）)]))+["”’」』）)]*)?|[。！？!?\n]+|\.(?!\d)/g;
  let m;
  while ((m = re.exec(full)) !== null) {
    if (!m[0]) { re.lastIndex++; continue; }
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  return spans;
}

function addSentenceDimDecos(doc, selPos, decos) {
  let targetBlock = null;
  let targetPos = -1;
  doc.descendants((node, pos) => {
    if (targetBlock) return false;
    if (node.isTextblock && selPos >= pos && selPos <= pos + node.nodeSize) {
      targetBlock = node;
      targetPos = pos;
      return false;
    }
    return true;
  });
  if (!targetBlock || targetPos < 0) return;

  const chunks = [];
  const pieces = [];
  let full = "";
  targetBlock.forEach((child, offset) => {
    const pmStart = targetPos + 1 + offset;
    const pmEnd = pmStart + child.nodeSize;
    if (child.isText && child.text) {
      const start = full.length;
      const end = start + child.text.length;
      chunks.push({ start, end, pmPos: pmStart });
      pieces.push({ start, end, pmStart, pmEnd });
      full += child.text;
    } else {
      const start = full.length;
      const end = start + 1;
      pieces.push({ start, end, pmStart, pmEnd });
      full += "\uFFFC";
    }
  });
  if (!full.trim()) return;

  // Map cursor pmPos -> character offset in `full` across both text and inline non-text nodes
  let caretIdx = full.length;
  for (const p of pieces) {
    if (selPos >= p.pmStart && selPos <= p.pmEnd) {
      caretIdx = p.start + Math.min(p.end - p.start, selPos - p.pmStart);
      break;
    }
  }

  const spans = splitSentenceSpans(full);
  if (spans.length <= 1) return;

  // Half-open [start, end) for non-last spans so cursor right after a period highlights the next sentence
  let activeSpan = spans[spans.length - 1];
  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    const isLast = i === spans.length - 1;
    if (caretIdx >= sp.start && (isLast ? caretIdx <= sp.end : caretIdx < sp.end)) {
      activeSpan = sp;
      break;
    }
  }

  // Emit per-chunk inline decorations intersecting [dimStart, dimEnd) — never breaks on \uFFFC nodes
  const dimRange = (dimStart, dimEnd) => {
    if (dimEnd <= dimStart) return;
    for (const c of chunks) {
      const s = Math.max(c.start, dimStart);
      const e = Math.min(c.end, dimEnd);
      if (e > s) {
        decos.push(Decoration.inline(c.pmPos + (s - c.start), c.pmPos + (e - c.start), { class: "focus-dim" }));
      }
    }
  };
  dimRange(0, activeSpan.start);
  dimRange(activeSpan.end, full.length);
}

export const focusPlugin = new Plugin({
  key: focusKey,
  state: {
    init: () => ({ on: false, mode: "paragraph", curId: null }),
    apply(tr, val) {
      const m = tr.getMeta(focusKey);
      if (m !== undefined) {
        return {
          on: !!m.on,
          mode: m.mode || val.mode || "paragraph",
          curId: m.curId !== undefined ? m.curId : null,
        };
      }
      return val;
    },
  },
  props: {
    decorations(state) {
      const v = focusKey.getState(state);
      if (!v || !v.on || !v.curId) return null;
      const decos = [];
      const doc = state.doc;
      doc.forEach((group, groupOffset) => {
        if (group.type.name !== "blockGroup") return;
        let pos = groupOffset + 1;
        group.forEach(bc => {
          if (bc.type.name === "blockContainer") {
            const id = bc.attrs && bc.attrs.id;
            let containsCursor = id === v.curId;
            bc.descendants(node => {
              if (node.type.name === "blockContainer" && node.attrs.id === v.curId) containsCursor = true;
            });
            if (id && !containsCursor) {
              decos.push(Decoration.node(pos, pos + bc.nodeSize, { class: "focus-dim" }));
            }
          }
          pos += bc.nodeSize;
        });
      });
      if (v.mode === "sentence") {
        addSentenceDimDecos(doc, state.selection.from, decos);
      }
      return DecorationSet.create(doc, decos);
    },
  },
});
