// Edit guard plugin: limits edits during proposal preview to affected blocks.
import { Plugin, PluginKey } from "prosemirror-state";

export const editGuardKey = new PluginKey("alongsideEditGuard");

export const editGuardPlugin = new Plugin({
  key: editGuardKey,
  state: {
    init: () => ({ active: false, allowedIds: null }),
    apply(tr, val){
      const m = tr.getMeta(editGuardKey);
      if(m !== undefined) return { active: !!m.active, allowedIds: m.allowedIds || null };
      return val;
    },
  },
  filterTransaction(tr, state){
    const g = editGuardKey.getState(state);
    if(!g || !g.active || !g.allowedIds) return true;
    if(!tr.docChanged) return true;
    if(tr.getMeta("alongside-remote")) return true;

    const topBlocks = doc => {
      const tops = [];
      doc.forEach((group, groupOffset) => {
        if(group.type.name !== "blockGroup") return;
        let pos = groupOffset + 1;
        group.forEach(block => {
          if(block.type.name === "blockContainer")
            tops.push({ id: block.attrs && block.attrs.id, abs: pos, size: block.nodeSize });
          pos += block.nodeSize;
        });
      });
      return tops;
    };

    const allowed = new Set(g.allowedIds);
    for(let i = 0; i < tr.steps.length; i++){
      const step = tr.steps[i], tops = topBlocks(tr.docs[i]);
      const affected = new Set();
      const touch = (oldStart, oldEnd) => {
        const end = Math.max(oldEnd, oldStart + 1);
        for(const t of tops){
          if(oldStart < t.abs + t.size && end > t.abs && t.id) affected.add(t.id);
        }
      };
      let mapped = false;
      step.getMap().forEach((oldStart, oldEnd) => {
        mapped = true; touch(oldStart, oldEnd);
      });
      if(!mapped){
        if(Number.isInteger(step.from) && Number.isInteger(step.to)) touch(step.from, step.to);
        else if(Number.isInteger(step.pos)) touch(step.pos, step.pos + 1);
        else return false;
      }
      if(!affected.size || [...affected].some(id => !allowed.has(id))) return false;
      const previous = new Set(tops.map(t => t.id));
      for(const t of topBlocks(tr.docs[i + 1] || tr.doc)) if(!previous.has(t.id)) allowed.add(t.id);
    }

    if(g.allowedIds && typeof g.allowedIds.add === "function"){
      for(const id of allowed) if(!g.allowedIds.has(id)) g.allowedIds.add(id);
    }
    return true;
  },
});
