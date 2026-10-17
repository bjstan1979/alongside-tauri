// Anchor badge plugin: tracks block-referenced anchors and attaches decoration badges.
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

export const anchorPluginKey = new PluginKey("alongsideAnchors");

export function blockIdAtPos(doc, pos){
  let found = null;
  doc.descendants((node, nodePos) => {
    if(node.type.name === "blockContainer" && pos >= nodePos && pos < nodePos + node.nodeSize)
      found = node.attrs && node.attrs.id;
  });
  return found;
}

export function findBlockDeep(blocks, predicate){
  for(const block of (blocks || [])){
    if(predicate(block)) return block;
    const nested = findBlockDeep(block.children, predicate);
    if(nested) return nested;
  }
  return null;
}

export const anchorPlugin = new Plugin({
  key: anchorPluginKey,
  state: {
    init: () => ({ a: null, b: null }),
    apply(tr, val){
      const m = tr.getMeta(anchorPluginKey);
      if(m !== undefined) return { a: m.a || null, b: m.b || null };
      if(!tr.docChanged) return val;

      const mapOne = an => {
        if(!an) return null;
        const mapped = tr.mapping.mapResult(an.pos);
        if(mapped.deleted) return null;
        const pos = mapped.pos;
        const id = blockIdAtPos(tr.doc, pos);
        return id ? { id, pos } : null;
      };
      return { a: mapOne(val.a), b: mapOne(val.b) };
    },
  },
  props: {
    decorations(state){
      const v = anchorPluginKey.getState(state);
      if(!v || (!v.a && !v.b)) return null;
      const decos = [];
      const build = (an, label, which) => {
        if(!an) return;
        const doc = state.doc;
        const id = blockIdAtPos(doc, an.pos);
        if(!id || id !== an.id) return;
        const pos = Math.max(1, Math.min(an.pos, doc.content.size));
        decos.push(Decoration.widget(pos, () => {
          const span = document.createElement("span");
          span.className = "anchor-badge";
          span.setAttribute("contenteditable", "false");
          span.setAttribute("data-anchor-which", which);
          span.textContent = label;
          return span;
        }, { side: 10 }));
      };
      build(v.a, "锚点1", "a");
      build(v.b, "锚点2", "b");
      return DecorationSet.create(state.doc, decos);
    },
  },
});
