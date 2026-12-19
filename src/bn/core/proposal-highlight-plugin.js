// Editorial proposal highlight plugin: renders human-friendly track-changes
// (soft margin bars, inline phrase insert/delete marks, and ghost cards for
// deleted blocks) as pure ProseMirror Decorations without mutating the document.
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { diffRevisionText } from "../../revision-diff.js";

export const proposalHighlightKey = new PluginKey("alongsideProposalHighlight");

const INLINE_DIFF_TYPES = new Set([
  "paragraph",
  "heading",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "quote",
  "codeBlock",
]);

function collectTextSegments(contentNode, contentStartPos){
  const segments = [];
  contentNode.descendants((node, relPos) => {
    if(node.isText){
      segments.push({ text: node.text, from: contentStartPos + relPos, to: contentStartPos + relPos + node.text.length });
    }else if(node.type && node.type.name === "hardBreak"){
      segments.push({ text: "\n", from: contentStartPos + relPos, to: contentStartPos + relPos + node.nodeSize, isBreak: true });
    }
  });
  return segments;
}

function offsetToPmPos(segments, offset, fallbackPos){
  if(!segments.length) return fallbackPos;
  let acc = 0;
  for(const seg of segments){
    const len = seg.text.length;
    if(offset <= acc + len){
      if(seg.isBreak) return offset <= acc ? seg.from : seg.to;
      return seg.from + (offset - acc);
    }
    acc += len;
  }
  return segments[segments.length - 1].to;
}

function emitInlineInsert(segments, startOff, endOff, decos){
  let acc = 0;
  for(const seg of segments){
    const len = seg.text.length;
    const segStart = acc;
    const segEnd = acc + len;
    acc = segEnd;
    if(seg.isBreak) continue;
    const ovStart = Math.max(startOff, segStart);
    const ovEnd = Math.min(endOff, segEnd);
    if(ovEnd > ovStart){
      decos.push(Decoration.inline(
        seg.from + (ovStart - segStart),
        seg.from + (ovEnd - segStart),
        { class: "proposal-ins" }
      ));
    }
  }
}

function makeInlineDeleteWidget(text){
  return () => {
    const span = document.createElement("span");
    span.className = "proposal-del";
    span.setAttribute("contenteditable", "false");
    span.setAttribute("data-proposal-del-inline", "1");
    span.textContent = text;
    return span;
  };
}

function makeDeletedBlockWidget(del, idx){
  return () => {
    const wrap = document.createElement("div");
    wrap.className = "proposal-del-block";
    wrap.setAttribute("contenteditable", "false");
    wrap.setAttribute("data-proposal-kind", "del");
    wrap.setAttribute("data-proposal-del-id", del.id || String(idx));

    const badge = document.createElement("span");
    badge.className = "proposal-del-badge";
    badge.textContent = "已删 · " + (del.label || "内容");

    const body = document.createElement("div");
    body.className = "proposal-del-body";
    const text = String(del.text || "").trim();
    body.textContent = text || ("（" + (del.label || "内容") + "已删除）");

    if(text.length > 180){
      wrap.classList.add("is-long");
      wrap.title = "点击展开或收起已删除内容";
      wrap.addEventListener("click", () => wrap.classList.toggle("expanded"));
    }

    wrap.append(badge, body);
    return wrap;
  };
}

export function computeProposalDecorations(doc, payload){
  if(!payload || !payload.active || payload.visible === false) return DecorationSet.empty;

  const addedIds = payload.addedIds instanceof Set ? payload.addedIds : new Set(payload.addedIds || []);
  const modifiedMap = payload.modifiedMap instanceof Map
    ? payload.modifiedMap
    : new Map(Object.entries(payload.modifiedMap || {}));
  const deletedItems = Array.isArray(payload.deletedItems) ? payload.deletedItems : [];

  const curBlocks = [];
  const curById = new Map();
  doc.forEach((group, groupOffset) => {
    if(group.type.name !== "blockGroup") return;
    let pos = groupOffset + 1;
    group.forEach(bc => {
      if(bc.type.name === "blockContainer"){
        const id = bc.attrs && bc.attrs.id;
        const entry = { id, pos, size: bc.nodeSize, node: bc };
        curBlocks.push(entry);
        if(id) curById.set(id, entry);
      }
      pos += bc.nodeSize;
    });
  });

  const decos = [];

  for(const entry of curBlocks){
    const { id, pos, size, node: bc } = entry;
    if(!id) continue;

    if(addedIds.has(id)){
      decos.push(Decoration.node(pos, pos + size, {
        class: "proposal-block proposal-block-add",
        "data-proposal-kind": "add",
        "data-proposal-label": "新增",
      }));
      continue;
    }

    const mod = modifiedMap.get(id);
    if(!mod) continue;

    decos.push(Decoration.node(pos, pos + size, {
      class: "proposal-block proposal-block-mod",
      "data-proposal-kind": "mod",
      "data-proposal-label": "已改",
    }));

    const first = bc.firstChild;
    if(first && INLINE_DIFF_TYPES.has(first.type.name) && typeof mod.beforeText === "string"){
      const contentStartPos = pos + 2;
      const segments = collectTextSegments(first, contentStartPos);
      const curText = segments.map(s => s.text).join("");
      if(mod.beforeText !== curText){
        const { parts } = diffRevisionText(mod.beforeText, curText);
        let cursor = 0;
        let delIdx = 0;
        for(const part of parts){
          if(part.type === "equal"){
            cursor += part.text.length;
          }else if(part.type === "insert"){
            emitInlineInsert(segments, cursor, cursor + part.text.length, decos);
            cursor += part.text.length;
          }else if(part.type === "delete" && part.text){
            const pmPos = offsetToPmPos(segments, cursor, contentStartPos);
            const wKey = "pdel:" + id + ":" + (delIdx++) + ":" + pmPos;
            decos.push(Decoration.widget(pmPos, makeInlineDeleteWidget(part.text), {
              side: -1,
              key: wKey,
              stopEvent: () => true,
              ignoreSelection: true,
            }));
          }
        }
      }
    }
  }

  for(let i = 0; i < deletedItems.length; i++){
    const del = deletedItems[i];
    let widgetPos = null;
    let side = -1000 + i;
    if(del.anchorAfterId && curById.has(del.anchorAfterId)){
      widgetPos = curById.get(del.anchorAfterId).pos;
      side = -1000 + i;
    }else if(del.anchorBeforeId && curById.has(del.anchorBeforeId)){
      const prev = curById.get(del.anchorBeforeId);
      widgetPos = prev.pos + prev.size;
      side = 1000 + i;
    }else if(curBlocks.length){
      widgetPos = curBlocks[0].pos;
      side = -1000 + i;
    }
    if(widgetPos != null && widgetPos >= 0 && widgetPos <= doc.content.size){
      decos.push(Decoration.widget(widgetPos, makeDeletedBlockWidget(del, i), {
        side,
        key: "proposal-del-block:" + (del.id || i),
        stopEvent: () => true,
        ignoreSelection: true,
      }));
    }
  }

  return DecorationSet.create(doc, decos);
}

export const proposalHighlightPlugin = new Plugin({
  key: proposalHighlightKey,
  state: {
    init: () => ({ payload: null, decorations: DecorationSet.empty }),
    apply(tr, val, _oldState, newState){
      const meta = tr.getMeta(proposalHighlightKey);
      if(meta !== undefined){
        const payload = meta && meta.active ? meta : null;
        return { payload, decorations: computeProposalDecorations(newState.doc, payload) };
      }
      if(!val.payload) return val;
      if(tr.docChanged){
        return { payload: val.payload, decorations: computeProposalDecorations(newState.doc, val.payload) };
      }
      return val;
    },
  },
  props: {
    decorations(state){
      const st = proposalHighlightKey.getState(state);
      return st ? st.decorations : null;
    },
  },
});
