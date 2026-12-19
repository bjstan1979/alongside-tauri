// Editorial proposal highlight plugin: renders human-friendly track-changes
// (soft margin bars, inline phrase insert/delete marks, per-hunk intent notes,
// per-hunk accept/reject controls, and ghost cards for deleted blocks) as pure
// ProseMirror Decorations without mutating the document.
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

function buildHunkActs(id, kind, onAction){
  if(typeof onAction !== "function") return null;
  const acts = document.createElement("span");
  acts.className = "proposal-hunk-acts";

  const mkBtn = (cls, label, title, action) => {
    const btn = document.createElement("span");
    btn.className = "ph-btn " + cls;
    btn.setAttribute("role", "button");
    btn.setAttribute("tabindex", "0");
    btn.setAttribute("data-ph-action", action);
    btn.title = title;
    btn.textContent = label;
    const fire = ev => {
      ev.preventDefault();
      ev.stopPropagation();
      onAction(action, id, kind);
    };
    btn.addEventListener("mousedown", ev => { ev.preventDefault(); ev.stopPropagation(); });
    btn.addEventListener("click", fire);
    btn.addEventListener("keydown", ev => { if(ev.key === "Enter" || ev.key === " ") fire(ev); });
    return btn;
  };

  acts.append(
    mkBtn("ph-accept", "✓ 留用", kind === "del" ? "确认删除此段" : "留用此处修改", "accept"),
    mkBtn("ph-reject", "✕ 退回", kind === "del" ? "退回删除（恢复原文）" : "退回此处修改", "reject")
  );
  return acts;
}

function makeHunkBarWidget(id, kind, label, reason, onAction){
  return () => {
    const bar = document.createElement("span");
    bar.className = "proposal-hunk-bar proposal-hunk-bar-" + kind;
    bar.setAttribute("contenteditable", "false");
    bar.setAttribute("data-proposal-hunk-id", id);

    const tag = document.createElement("span");
    tag.className = "proposal-hunk-tag";
    tag.textContent = label;
    bar.appendChild(tag);

    if(reason){
      const r = document.createElement("span");
      r.className = "proposal-hunk-reason";
      r.textContent = reason;
      r.title = reason;
      bar.appendChild(r);
    }

    const acts = buildHunkActs(id, kind, onAction);
    if(acts) bar.appendChild(acts);
    return bar;
  };
}

function makeDeletedBlockWidget(del, idx, onAction){
  return () => {
    const wrap = document.createElement("div");
    wrap.className = "proposal-del-block";
    wrap.setAttribute("contenteditable", "false");
    wrap.setAttribute("data-proposal-kind", "del");
    wrap.setAttribute("data-proposal-del-id", del.id || String(idx));

    const head = document.createElement("div");
    head.className = "proposal-del-head";

    const meta = document.createElement("span");
    meta.className = "proposal-del-meta";

    const badge = document.createElement("span");
    badge.className = "proposal-del-badge";
    badge.textContent = "已删 · " + (del.label || "内容");
    meta.appendChild(badge);

    if(del.reason){
      const r = document.createElement("span");
      r.className = "proposal-hunk-reason";
      r.textContent = del.reason;
      r.title = del.reason;
      meta.appendChild(r);
    }

    head.appendChild(meta);
    const acts = buildHunkActs(del.id, "del", onAction);
    if(acts) head.appendChild(acts);

    const body = document.createElement("div");
    body.className = "proposal-del-body";
    const text = String(del.text || "").trim();
    body.textContent = text || ("（" + (del.label || "内容") + "已删除）");

    if(text.length > 180){
      wrap.classList.add("is-long");
      body.title = "点击展开或收起已删除内容";
      body.addEventListener("click", () => wrap.classList.toggle("expanded"));
    }

    wrap.append(head, body);
    return wrap;
  };
}

export function computeProposalDecorations(doc, payload){
  if(!payload || !payload.active || payload.visible === false) return DecorationSet.empty;

  const addedIds = payload.addedIds instanceof Set ? payload.addedIds : new Set(payload.addedIds || []);
  const acceptedIds = payload.acceptedIds instanceof Set ? payload.acceptedIds : new Set(payload.acceptedIds || []);
  const modifiedMap = payload.modifiedMap instanceof Map
    ? payload.modifiedMap
    : new Map(Object.entries(payload.modifiedMap || {}));
  const blockReasons = payload.blockReasons && typeof payload.blockReasons === "object" ? payload.blockReasons : {};
  const deletedItems = Array.isArray(payload.deletedItems) ? payload.deletedItems : [];
  const onAction = typeof payload.onAction === "function" ? payload.onAction : null;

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
    if(!id || acceptedIds.has(id)) continue;

    if(addedIds.has(id)){
      const reason = blockReasons[id] || "";
      decos.push(Decoration.node(pos, pos + size, {
        class: "proposal-block proposal-block-add",
        "data-proposal-kind": "add",
      }));
      decos.push(Decoration.widget(pos + 1, makeHunkBarWidget(id, "add", "新增", reason, onAction), {
        side: -2,
        key: "phbar:add:" + id + ":" + reason,
        stopEvent: () => true,
        ignoreSelection: true,
      }));
      continue;
    }

    const mod = modifiedMap.get(id);
    if(!mod) continue;

    const reason = blockReasons[id] || "";
    decos.push(Decoration.node(pos, pos + size, {
      class: "proposal-block proposal-block-mod",
      "data-proposal-kind": "mod",
    }));
    decos.push(Decoration.widget(pos + 1, makeHunkBarWidget(id, "mod", "已改", reason, onAction), {
      side: -2,
      key: "phbar:mod:" + id + ":" + reason,
      stopEvent: () => true,
      ignoreSelection: true,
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
    if(del.id && acceptedIds.has(del.id)) continue;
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
      decos.push(Decoration.widget(widgetPos, makeDeletedBlockWidget(del, i, onAction), {
        side,
        key: "proposal-del-block:" + (del.id || i) + ":" + (del.reason || ""),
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
