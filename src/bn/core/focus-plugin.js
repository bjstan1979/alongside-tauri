// Focus mode plugin: dims non-active blocks (paragraph mode) or non-active sentences (sentence mode).
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

export const focusKey = new PluginKey("alongsideFocus");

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
  let full = "";
  targetBlock.forEach((child, offset) => {
    if (child.isText && child.text) {
      chunks.push({ start: full.length, end: full.length + child.text.length, pmPos: targetPos + 1 + offset });
      full += child.text;
    } else {
      full += "\uFFFC";
    }
  });
  if (!full.trim()) return;

  // Map cursor pmPos -> character offset in `full`
  let caretIdx = full.length;
  for (const c of chunks) {
    if (selPos >= c.pmPos && selPos <= c.pmPos + (c.end - c.start)) {
      caretIdx = c.start + (selPos - c.pmPos);
      break;
    }
  }

  // Split into sentences on Chinese/English sentence terminators
  const spans = [];
  const re = /[^。！？!?\n]+(?:[。！？!?\n]+["”’」』）)]*)?|[。！？!?\n]+/g;
  let m;
  while ((m = re.exec(full)) !== null) {
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  if (spans.length <= 1) return;

  let activeSpan = spans[spans.length - 1];
  for (const sp of spans) {
    if (caretIdx >= sp.start && caretIdx <= sp.end) {
      activeSpan = sp;
      break;
    }
  }

  const mapStart = (idx) => {
    for (const c of chunks) if (idx >= c.start && idx < c.end) return c.pmPos + (idx - c.start);
    return -1;
  };
  const mapEnd = (idx) => {
    for (const c of chunks) if (idx > c.start && idx <= c.end) return c.pmPos + (idx - c.start);
    return -1;
  };

  if (activeSpan.start > 0) {
    const f = mapStart(0);
    const t = mapEnd(activeSpan.start);
    if (f >= 0 && t > f) decos.push(Decoration.inline(f, t, { class: "focus-dim" }));
  }
  if (activeSpan.end < full.length) {
    const f = mapStart(activeSpan.end);
    const t = mapEnd(full.length);
    if (f >= 0 && t > f) decos.push(Decoration.inline(f, t, { class: "focus-dim" }));
  }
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
