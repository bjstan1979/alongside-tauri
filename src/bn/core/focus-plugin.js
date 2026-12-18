// Focus mode plugin: dims non-active blocks when focus mode is turned on.
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

export const focusKey = new PluginKey("alongsideFocus");

export const focusPlugin = new Plugin({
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
      doc.forEach((group, groupOffset) => {
        if(group.type.name !== "blockGroup") return;
        let pos = groupOffset + 1;
        group.forEach(bc => {
          if(bc.type.name === "blockContainer"){
            const id = bc.attrs && bc.attrs.id;
            let containsCursor = id === v.curId;
            bc.descendants(node => {
              if(node.type.name === "blockContainer" && node.attrs.id === v.curId) containsCursor = true;
            });
            if(id && !containsCursor){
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
