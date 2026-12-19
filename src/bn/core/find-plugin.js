// In-page Find & Replace plugin: highlights matches via ProseMirror decorations without touching DOM or history.
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

export const findKey = new PluginKey("alongsideFind");

export function findMatchesInDoc(doc, query, caseSensitive) {
  const q = String(query || "");
  if (!q) return [];
  const needle = caseSensitive ? q : q.toLowerCase();
  const matches = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const chunks = [];
    let full = "";
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        chunks.push({ start: full.length, end: full.length + child.text.length, pmPos: pos + 1 + offset });
        full += child.text;
      } else {
        full += "\uFFFC";
      }
    });
    if (!full) return false;
    const hay = caseSensitive ? full : full.toLowerCase();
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
    let at = 0;
    while (at <= hay.length - needle.length) {
      const hit = hay.indexOf(needle, at);
      if (hit < 0) break;
      const from = mapStart(hit);
      const to = mapEnd(hit + needle.length);
      if (from >= 0 && to > from) matches.push({ from, to });
      at = hit + Math.max(1, needle.length);
    }
    return false;
  });
  return matches;
}

const EMPTY = { query: "", caseSensitive: false, matches: [], index: -1 };

export const findPlugin = new Plugin({
  key: findKey,
  state: {
    init: () => EMPTY,
    apply(tr, prev, _oldState, newState) {
      const meta = tr.getMeta(findKey);
      if (meta !== undefined) {
        if (!meta || !meta.query) return EMPTY;
        const query = String(meta.query);
        const caseSensitive = !!meta.caseSensitive;
        const matches = findMatchesInDoc(newState.doc, query, caseSensitive);
        if (!matches.length) return { query, caseSensitive, matches: [], index: -1 };
        let index = typeof meta.index === "number" ? meta.index : 0;
        index = ((index % matches.length) + matches.length) % matches.length;
        return { query, caseSensitive, matches, index };
      }
      if (tr.docChanged && prev.query) {
        const matches = findMatchesInDoc(newState.doc, prev.query, prev.caseSensitive);
        if (!matches.length) return { ...prev, matches: [], index: -1 };
        const index = Math.min(Math.max(0, prev.index), matches.length - 1);
        return { ...prev, matches, index };
      }
      return prev;
    },
  },
  props: {
    decorations(state) {
      const st = findKey.getState(state);
      if (!st || !st.matches.length) return null;
      const decos = st.matches.map((m, i) =>
        Decoration.inline(m.from, m.to, {
          class: i === st.index ? "alongside-find-match current" : "alongside-find-match",
        })
      );
      return DecorationSet.create(state.doc, decos);
    },
  },
});

export const codeCopyKey = new PluginKey("alongsideCodeCopy");

function copyCodeText(str) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(str).then(() => true, () => false);
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = str;
    ta.style.cssText = "position:fixed;left:-9999px;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return Promise.resolve(ok);
  } catch { return Promise.resolve(false); }
}

export const codeCopyPlugin = new Plugin({
  key: codeCopyKey,
  props: {
    decorations(state) {
      const decos = [];
      state.doc.descendants((node, pos) => {
        if (node.type.name !== "codeBlock") return true;
        decos.push(
          Decoration.widget(
            pos + 1,
            (view, getPos) => {
              const btn = document.createElement("button");
              btn.type = "button";
              btn.className = "wc-code-copy";
              btn.textContent = "复制";
              btn.contentEditable = "false";
              btn.addEventListener("mousedown", e => { e.preventDefault(); e.stopPropagation(); });
              btn.addEventListener("click", e => {
                e.preventDefault();
                e.stopPropagation();
                const p = typeof getPos === "function" ? getPos() : null;
                const codeNode = typeof p === "number" ? view.state.doc.nodeAt(p - 1) : null;
                const raw = codeNode ? codeNode.textContent : (btn.closest('[data-content-type="codeBlock"]')?.querySelector("pre")?.textContent || "");
                copyCodeText(raw).then(ok => {
                  if (!ok) return;
                  btn.textContent = "已复制 ✓";
                  btn.classList.add("copied");
                  clearTimeout(btn._t);
                  btn._t = setTimeout(() => {
                    btn.textContent = "复制";
                    btn.classList.remove("copied");
                  }, 1600);
                });
              });
              return btn;
            },
            { side: -1, ignoreSelection: true, key: "code-copy-" + pos }
          )
        );
        return false;
      });
      return decos.length ? DecorationSet.create(state.doc, decos) : null;
    },
  },
});
