---
type: Reference
title: WikiLinks [[…]] & Backlinks Panel
description: How [[title]] in the note body becomes a clickable chip, how the click handler resolves the title via /api/notes/search and calls toolLoadNote by note_uid, how refreshBacklinks lists both outgoing targets from the live PM doc and incoming references via title LIKE search, and where the "multiple notes with the same title" conflict is raised.
tags: [wikilinks, backlinks, notes, search, toolLoadNote, panel]
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-1fd26a428007e120f6a1d154
    resource: repo://alongside-core.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-6cd3e5d30b45e69bc96285e5
    resource: repo://src/bn/md-import.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# WikiLinks `[[…]]` & Backlinks Panel

This page covers the user-facing double-bracket linking: typing `[[Title]]` in the note body renders a chip on screen; clicking the chip (or an item in the `#backlinks` panel) navigates to the target note by `note_uid`. The whole feature is a thin browser shell around three pieces — a regex that lifts targets from markdown, a single bridge endpoint that resolves titles, and a delegated click handler — so the page is short by design.

## What the user sees

```text
…参考 [[读书会成员名单]] 里的分工。
              ┗━━━━━━━━━━━━━━━┛
                  chip (clickable)
```

Inside the editor body, every occurrence of `[[Title]]` is rendered as a `.wikilink` span with a `::after` arrow glyph (the CSS lives at `repo://alongside-notes.html#L155-L166` and the print/CLI variant at `repo://alongside-notes.html#L4636`). The chip is the *only* visible difference between `[[Title]]` and a plain string; the markdown source stored in `notes.content_md` is unchanged (`repo://alongside-notes.html#L1933-L1936`).

Below the editor, a `#backlinks` panel (`repo://alongside-notes.html#L168-L179`) lists:

- **Outgoing targets** (`链接到 →`) — every distinct title in the *current live PM doc*, so unsaved `[[…]]` edits show up immediately.
- **Incoming references** (`← 被这些笔记引用`) — every other note whose body contains `[[<current title>]]`, found by a `LIKE` title/content search and re-filtered in JS to exclude self-matches (`repo://alongside-notes.html#L1938-L1965`).

## End-to-end flow

```mermaid
sequenceDiagram
  participant U as User
  participant Editor as Editor (PM island)
  participant Host as Host (alongside-notes.html)
  participant Bridge as Bridge (alongside-bridge.js)

  Note over Editor: every [[Title]] in the doc<br/>is rendered as a .wikilink chip
  U->>Host: click on .wikilink / .bl-item
  Host->>Bridge: POST /api/notes/search {q:Title}
  Bridge-->>Host: { notes: [{ ref:Title, note_uid, ... }, ...] }
  alt exactly 1 match where ref === Title
    Host->>Host: toolLoadNote(note_uid)
    Host->>Bridge: POST /api/notes/get {note_uid}
    Bridge-->>Host: { note: {content_md, content_html, session, version} }
    Host->>Editor: setEditorHTML(mdToNoteHTMLSafe(content_md))
    Host->>U: toast "已打开《Title》"
  else 0 matches
    Host->>U: toast "没找到《Title》"
  else >1 matches
    Host->>U: toast "有多篇同名笔记，请从搜索结果选择"
  end

  Note over Host: refreshBacklinks (debounced 2s in updateWatch, generation guard)
  Host->>Editor: read pmView.state.doc.textContent
  Host->>Host: wikiTargets(curMd) → outgoing targets
  Host->>Bridge: GET /api/notes?q=[[Title]]
  Bridge-->>Host: notes with excerpt containing "[[Title]]"
  Host->>Host: inbounds = filter out self, re-check scope + noteUid + title
  Host->>U: render #backlinks with two sections
```

*Caption: A wikilink click resolves the title through `/api/notes/search`, switches the workspace via `toolLoadNote`, and surfaces "no match" / "ambiguous title" as toasts. `refreshBacklinks` keeps the panel current on every editor change, guarded by a generation counter and a workspace-scope check so a slow fetch can never clobber a newer workspace.*

## 1. `WIKI_RE` and `wikiTargets` — extracting targets from markdown

`repo://alongside-notes.html#L1933` defines the regex:

```js
const WIKI_RE = /\[\[([^\]\|]+)\]\]/g;
```

- The capture group is `[^\]\|]+` — every char except `]` and `|`. This means `[[A|B]]` matches as `A` (the `|` is the wiki-pipe convention for "show A but link to B" used by some wikis; alongside reads only the left half) and `[[A]B]]` stops at the first `]`.
- `wikiTargets(md)` (lines 1934-1936) runs the regex on the *current live PM doc text* via `window.pmView.state.doc.textContent`, trims whitespace, drops empties, and de-duplicates via `Set`. The result is the outgoing-target list that the panel renders as `链接到 →`.

```js
function wikiTargets(md){
  return [...new Set([...String(md || "").matchAll(WIKI_RE)].map(m => m[1].trim()).filter(Boolean))];
}
```

(`repo://alongside-notes.html#L1934-L1936`.) `String(md || "")` makes the helper safe to call before `pmView` exists.

## 2. Chip rendering

The `.wikilink` class is styled as a chip — accent-colored, rounded, with a `↗` glyph — and the chip itself is produced by the editor's decoration layer when it walks the live ProseMirror state and applies the class to inline content matching `[[Title]]`. The chip is not produced by `inlineMD` or any other markdown rewriter; the decoration is overlay-only and never lands in `notes.content_md`.

What `inlineMD` (`repo://src/bn/md-import.js#L21-L36`) does *not* do is touch `[[…]]`. A user typing `[[…]]` in the editor sees the chip; the `content_md` column in SQLite stores the literal `[[…]]` text. The round-trip therefore survives the editor ↔ markdown ↔ editor cycle without any special handling for wikilinks — `mdToNoteHTMLSafe` (`repo://src/bn/md-import.js#L304-L308`) preserves the literal `[[Title]]` text and `noteToMarkdown()` (`repo://alongside-notes.html#L4355-L4359`) reads it back from the PM doc via `window.__alongsidePM.docToMarkdown(window.pmView.state.doc)`.

```css
.editor .wikilink{
  color: var(--accent);
  background: var(--accent-soft);
  border-radius: 6px;
  padding: 1px 7px 2px; margin: 0 1px;
  font-weight: 500;
  cursor: pointer;
  text-decoration: none;
  transition: transform .15s ease, box-shadow .15s ease;
}
.editor .wikilink::after{ content: "↗"; font-size: .75em; margin-left: 3px; opacity: .65; }
.editor .wikilink:hover{ transform: translateY(-1px); box-shadow: 0 2px 10px color-mix(in srgb, var(--accent) 20%, transparent); }
```

(`repo://alongside-notes.html#L155-L166`; the print/CLI variant at line 4636 — a stripped-down chip rule for the standalone export themes.)

## 3. The click handler — `openWikiTarget`

`repo://alongside-notes.html#L1967-L1978`:

```js
async function openWikiTarget(name){
  const clean = String(name || "").trim();
  if(!clean) return;
  try{
    const res = await apiFetch("/api/notes/search", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({q:clean}) });
    const data = await res.json();
    const exact = (data.notes || []).filter(n => n.ref === clean);
    if(exact.length !== 1){ showToast(exact.length ? "有多篇同名笔记，请从搜索结果选择" : "没找到《" + clean + "》"); return; }
    const msg = await toolLoadNote(exact[0].note_uid);
    showToast(msg.startsWith("《") ? "已打开《" + clean + "》" : msg);
  }catch(e){ showToast("打开失败：" + e.message); }
}
```

Three properties to preserve:

1. **Title equality, not `LIKE` match.** `/api/notes/search` does a substring match internally (see §5); the host then post-filters by `n.ref === clean` so `[[读书会成员名单]]` cannot accidentally jump to `读书会筹备` or any other note whose body mentions it.
2. **Single-match hard gate.** Exactly one row whose `ref` equals the target is required. Zero matches → toast `"没找到《…》"`. Multiple matches → toast `"有多篇同名笔记，请从搜索结果选择"`. Both toasts return without touching the workspace; the chip click is a no-op when the title is ambiguous, *not* a "pick the first" path.
3. **`toolLoadNote` does the actual switch.** `toolLoadNote` aborts the active stream (`state.activeAbort.abort("workspace switched")`), fetches the target row from the bridge, then pre-emptively saves the outgoing note (`toolSaveNote(null, true)`); only on a successful save does it call `commitWorkspace`, which `setEditorHTML`s the new note and updates `state.noteUid` / `state.noteSession` / `state.noteVersion` / `state.docEpoch` (`repo://alongside-notes.html#L5286-L5325`; full round-trip in `/openwiki/workflows/save-and-cas.md` Stage 6).

The toast at the bottom chooses its wording from `msg`:

- If `msg` starts with `《` (the success line is `"《<title>》已加载到当前可见工作区（note_uid=…，N 字）"`), the chip click shows `"已打开《Title》"` — purely cosmetic.
- Otherwise `msg` is an error (`"加载失败：…"`, `"保存冲突：…"`, `"加载已取消：…"`) and is shown verbatim so the user can see why nothing happened.

The click itself is delegated through a single document-level listener:

```js
document.addEventListener("click", e => {
  const wl = e.target.closest(".wikilink");
  if(wl && inWorkspace(e.target)){ e.preventDefault(); openWikiTarget(wl.dataset.target); return; }
  const bl = e.target.closest("#backlinks .bl-item");
  if(bl){ openWikiTarget(bl.dataset.target); }
});
```

(`repo://alongside-notes.html#L1979-L1984`.) Two paths converge on `openWikiTarget`:

- A chip inside the editor: `e.target.closest(".wikilink")`, gated by `inWorkspace(e.target)` (`repo://alongside-notes.html#L1757-L1759`, `window.pmView && window.pmView.dom && window.pmView.dom.contains(node)`) so clicks outside the editor body (e.g. inside the bubble thread) do not navigate.
- An item in the `#backlinks` panel: `e.target.closest("#backlinks .bl-item")`. The `bl-item` span carries `data-target="<title>"` (lines 1979-1980), the same field the chip carries, so the resolver is reused as-is.

## 4. The backlinks panel — `refreshBacklinks`

`repo://alongside-notes.html#L1938-L1965`:

```js
async function refreshBacklinks(generation){
  const panel = $("#backlinks");
  if(!panel) return;
  if(generation == null){
    generation = (refreshBacklinks._generation || 0) + 1;
    refreshBacklinks._generation = generation;
  }
  const curTitle = (NOTE_NAME || "").replace(/ · 草稿$/, "");
  const noteUid = state.noteUid;
  const scope = workspaceScope.capture({lane:'backlinks'});
  if(!curTitle){ panel.innerHTML = ""; return; }
  try{
    // 链接目标优先从当前 PM doc 实时取（未保存的 [[ ]] 也能看到）
    const curMd = window.pmView ? window.pmView.state.doc.textContent : "";
    const targets = wikiTargets(curMd);
    // 反向链接：搜其它笔记里引用当前标题的（排除自身）
    const back = await apiFetch("/api/notes?q=" + encodeURIComponent("[[" + curTitle + "]]"));
    const { notes = [] } = back.ok ? await back.json() : { notes: [] };
    if(!scope.current() || generation !== refreshBacklinks._generation || state.noteUid !== noteUid ||
       (NOTE_NAME || "").replace(/ · 草稿$/, "") !== curTitle) return;
    // 列表接口返回的是 excerpt（content_md 前300字）不是 content_md
    const inbounds = notes.filter(n => n.title !== curTitle && (n.content_md || n.excerpt || "").includes("[[" + curTitle + "]]"));
    let html = "";
    if(targets.length) html += '<div class="bl-head">链接到 →</div>' + targets.map(t => '<span class="bl-item" data-target="' + esc(t) + '">' + esc(t) + "</span>").join("");
    if(inbounds.length) html += '<div class="bl-head" style="margin-top:8px">← 被这些笔记引用</div>' + inbounds.map(n => '<span class="bl-item" data-target="' + esc(n.title) + '">' + esc(n.title) + "</span>").join("");
    panel.innerHTML = html;
  }catch(e){ /* 桥接不在：面板留空 */ }
}
```

Six properties matter for a correct panel:

1. **Outgoing targets are read from the live PM doc, not the database.** `window.pmView.state.doc.textContent` is the in-memory document; the user sees unsaved `[[…]]` edits in the panel without needing to save first (the comment at line 1950 makes the contract explicit).
2. **The current title strips the `· 草稿` suffix.** Default untitled notes have the suffix appended for display; the panel must search by the unsuffixed form, otherwise self-references via the title would always miss. The fixed form is `/ · 草稿$/` (line 1945) and is re-applied after the await (line 1957) so a note renamed mid-flight does not get its outgoing list painted with the old title.
3. **A per-call generation token + workspace-scope lane guard against stale writes.** `refreshBacklinks._generation` is incremented inside the throttler and again on direct calls; `workspaceScope.capture({lane:'backlinks'})` (`repo://alongside-core.js#L60-L75`) freezes a `noteUid / session / docEpoch / workspaceGeneration / workspaceRevision` snapshot. After the await, the function returns early unless all of `scope.current()`, `generation === refreshBacklinks._generation`, `state.noteUid === noteUid`, and the post-stripped `NOTE_NAME === curTitle` still hold. Any toolLoadNote that lands while the bridge query is in flight invalidates the lane token and the new note's backlinks render first; the late response then drops on the floor.
4. **Incoming references go through `GET /api/notes?q=[[Title]]`, then a JS-side `String.includes` re-filter.** The bridge's `LIKE '%[[Title]]%'` matches against both `title` and `content_md` (the SQL is at `repo://alongside-bridge.js#L599-L615`); the host then keeps only rows that *contain the literal `[[Title]]` token* and whose title is not the current note. This double-filter is the only thing standing between the user and a panel full of false positives (e.g. a note titled `Title — revisited` whose body happens to mention the word "title").
5. **Bridge down → empty panel.** The outer `try { … } catch(e) { /* 桥接不在：面板留空 */ }` swallows the rejection from `apiFetch` (which `throw`s on a non-2xx network failure) and leaves the previous DOM untouched or empty depending on `back.ok`. The user sees no panel rather than a JS error.
6. **`wikiTargets` is run before the await.** Outgoing links are derived from `pmView.state.doc.textContent` synchronously and rendered together with the inbound list when the response returns, so both halves of the panel update atomically.

The panel is re-rendered on a 2-second debounce, fired from `updateWatch()` (`repo://alongside-notes.html#L1916-L1930`):

```js
// 反链面板节流刷新：[[ ]] 增删、笔记标题变化都会影响
clearTimeout(refreshBacklinks._t);
const generation = (refreshBacklinks._generation || 0) + 1;
refreshBacklinks._generation = generation;   // 立即废止仍在途的旧笔记查询
refreshBacklinks._t = setTimeout(() => refreshBacklinks(generation), 2000);
```

The throttle is therefore two-tier: a 2 s `setTimeout` prevents per-keystroke network traffic, and the generation counter immediately invalidates any earlier in-flight `refreshBacklinks` so a slow bridge query can never paint into a workspace that has since been replaced. `updateWatch()` is the bubble "watching" recompute (chars/paragraphs/title) that runs on every editor change; piggybacking the panel refresh on that path means the panel is bounded by editor activity, not by a polling interval. `refreshBacklinks` is also called synchronously after a successful `toolLoadNote` (line 5320: `clearTimeout(refreshBacklinks._t); refreshBacklinks();`) so opening another note from a wikilink click does not show stale backlinks for the previous title.

## 5. The bridge endpoint — `POST /api/notes/search`

`repo://alongside-bridge.js#L840-L852`:

```js
route("POST", "/api/notes/search", async ({ req, res, USER }) => {
  // 全文搜索（对话+笔记一起搜，供 AI 回答"我当时写了什么/说过什么"）
  const { q } = JSON.parse(await readBody(req) || "{}");
  if(!q) return json(res, 400, { error: "q required" });
  const like = "%" + q + "%";
  const noteHits = db.prepare(
    "SELECT 'note' as kind, id, note_uid, title as ref, words, substr(content_md, 1, 400) as snippet, updated_at as at FROM notes WHERE user=? AND (content_md LIKE ? OR title LIKE ?) ORDER BY updated_at DESC LIMIT 20"
  ).all(USER, like, like);
  const msgHits = db.prepare(
    "SELECT 'message' as kind, id, session as ref, substr(text, 1, 400) as snippet, created_at as at FROM messages WHERE user=? AND text LIKE ? ORDER BY id DESC LIMIT 20"
  ).all(USER, like);
  return json(res, 200, { notes: noteHits, messages: msgHits });
});
```

Three contract details that the host relies on:

- The `title` column is projected as `ref`. `openWikiTarget` filters `n.ref === clean` — the field name must stay `ref` (or the equality check breaks and every search hit becomes a candidate).
- Results are scoped by `user=?` (lines 845-849). A wikilink `[[X]]` opened by `alice` only resolves to notes owned by `alice`; this is the same per-user isolation rule that protects every other `/api/notes*` route.
- The endpoint also searches `messages`, which is irrelevant for the wikilink click (the host only iterates `data.notes`) but is what makes `/api/notes/search` usable as the "what did I write / say?" tool for the AI round-trip.

The wikilink click passes `q: <title>`, so the bridge returns rows whose `content_md` *or* `title` contains the title as a substring. The post-filter `n.ref === clean` then keeps only exact title matches, which is how `[[读书会成员名单]]` lands on the note titled `读书会成员名单` and not on `读书会成员名单（v2）` (the latter would have its own `note_uid` if it existed).

## 6. The list endpoint — `GET /api/notes?q=…`

`refreshBacklinks` uses a different endpoint — `GET /api/notes?q=[[Title]]` (line 1954), not `POST /api/notes/search` — because it wants notes only, not messages, and because the response shape includes `excerpt` instead of `snippet`:

```js
route("GET", "/api/notes", async ({ u, res, USER }) => {
  // 列表（供 AI 查询"我有哪些笔记"）与搜索
  const q = u.searchParams.get("q");
  const limit = clampLimit(u.searchParams.get("limit"), 50, 200);
  let rows;
  if(q){
    const like = "%" + q + "%";
    rows = db.prepare(
      "SELECT id, note_uid, session, title, words, substr(content_md,1,500) as excerpt, created_at, updated_at FROM notes WHERE user=? AND (title LIKE ? OR content_md LIKE ?) ORDER BY updated_at DESC LIMIT ?"
    ).all(USER, like, like, limit);
  } else {
    rows = db.prepare(
      "SELECT id, note_uid, session, title, words, substr(content_md,1,300) as excerpt, created_at, updated_at FROM notes WHERE user=? ORDER BY updated_at DESC LIMIT ?"
    ).all(USER, limit);
  }
  return json(res, 200, { notes: rows });
});
```

(`repo://alongside-bridge.js#L599-L615`.) The panel's JS-side `includes("[[Title]]")` check (line 1959) is what makes the `LIKE '%[[Title]]%'` search safe: even if a note titled `X` has a paragraph that *mentions* the word `X`, only rows where the body contains the literal `[[X]]` survive the filter. The host comment at line 1958 explicitly notes that the list endpoint returns `excerpt` (first 500 chars with `q`, 300 without) rather than the full `content_md`, so the JS-side check is robust enough — `[[Title]]` is unlikely to appear *and* be truncated out within the first 500 characters.

## 7. `toolLoadNote` — the actual workspace switch

`toolLoadNote(noteUid)` is the only function that loads a different note into the editor (`repo://alongside-notes.html#L5286-L5325`); the wikilink click reaches it via `openWikiTarget` (`repo://alongside-notes.html#L1975`). Six properties matter for wikilink use:

1. **Concurrent-load guard.** `state.switchingWorkspace || state.restoringRevision` short-circuits to `'加载失败：工作区正在切换，请稍后重试。'` (line 5287) before any work happens, so two overlapping wikilink clicks cannot race each other.
2. **Same-`noteUid` early return.** When `noteUid === state.noteUid` (lines 5292-5293), the function returns `"《<title>》已加载到当前可见工作区（note_uid=…），保留当前未保存修改，无需重复加载。"` without aborting the active stream or re-fetching. This is the model-side companion to the human-side "already here" case — a chip click on the current note no longer wipes an unsaved edit just to reload the same bytes.
3. **Stream abort happens first, after the same-UID guard.** `state.activeAbort.abort("workspace switched")` at line 5294 runs *before* the bridge fetch, the pre-emptive save, or the workspace commit. Cancelling the in-flight model request up-front guarantees its `tool(result)` rows cannot land in the new note even if a save stalls. The bridge-side search/wikilink click path never *starts* a model request, but `toolLoadNote` is shared with `load_note`, where this guarantee matters.
4. **Workspace-scope + save-fence after the target fetch.** Once `/api/notes/get` returns the target row (lines 5296-5300), the function captures `workspaceScope.capture({revision:true})` (line 5307) as a draft fence, then `noteDocument(note)` parses the embedded `content_json` (line 5304; rejects invalid JSON *before* saving/replacing anything), and only then runs `clearTimeout(dbSaveTimer)` + `toolSaveNote(null, true)` (lines 5306-5308). If the save returns a string matching `/^(保存失败|保存冲突)/`, `toolLoadNote` returns the error string *with* `"当前笔记仍保留在工作区，未切换。"` appended (line 5310) and never calls `commitWorkspace` — the user's in-flight edits survive a wikilink click that races with a concurrent save. The post-save scope check (line 5309) additionally aborts if any identity dimension moved during the await (`!scope.current() || !draft.current()`), in which case the message is `'加载已取消：保存期间工作区发生变化，请重试。'`. Ordering matters: the save is gated on a successful fetch, so the bridge is never asked to write to a `note_uid` that does not exist.
5. **Markdown-first parse.** `note.content_md ? mdToNoteHTMLSafe(note.content_md) : (note.content_html || '<p class="note-title"></p><p></p>')` (line 5311) prefers the markdown column. `mdToNoteHTMLSafe` (`repo://src/bn/md-import.js#L304-L308`) replaces `\n` with the `\u0001ALN_NL\u0001` placeholder before parsing and restores it after, so a note that contains the literal two characters `\` + `n` round-trips unchanged. `[[Title]]` is plain text to `inlineMD` (`repo://src/bn/md-import.js#L21-L36`), so the saved markdown survives the parse.
6. **`commitWorkspace` bumps `docEpoch`.** Inside `commitWorkspace` (`repo://alongside-notes.html#L1737-L1762`), `setEditorHTML(html)` (`repo://alongside-notes.html#L1686-L1700`) increments `state.docEpoch` (line 1692), so any prior `tool(result)` row whose `meta.epoch` is older than the current epoch is now stale — `fetchHistory` rewrites those rows' inline `当前文档前12块` index lists with an expiry notice (`repo://alongside-notes.html#L4150`). `commitWorkspace` is called with the merged envelope `{...note, version: note.version || 1, reason:"加载笔记《<title>》"}` (line 5312) and its boolean return is checked: a `false` reply means "目标笔记无法解析" and `toolLoadNote` returns an error *without* touching `state.noteUid`, so the workspace identity survives. The wikilink click does not directly hit this path on its own note, but a model-driven `load_note` call that targets the same `note_uid` does, and they share the same code path.

After the commit, `syncSessionPointer()` aligns the bridge-side `cur_session_` / `cur_note_uid_` state rows, the bubble thread is cleared with a "《<title>》已打开。" notice, and `restoreHistory()` (line 5350) replays the new note's session log into the bubble; `updateWatch()` (line 5319) refreshes chars/paragraphs/title stats; `clearTimeout(refreshBacklinks._t); refreshBacklinks();` (line 5320) fires the panel immediately so the new note's backlinks are visible without waiting for the 2-second debounce.

## 8. Conflict on multiple matches — where it surfaces

Two places raise "multiple notes share this title":

- **`openWikiTarget` — chip-click ambiguity.** When `data.notes.filter(n => n.ref === clean).length` is `> 1` (line 1974), the chip click shows the toast `"有多篇同名笔记，请从搜索结果选择"` and returns without calling `toolLoadNote`. This is the *user-facing* conflict path: the host cannot disambiguate, so it does not pick. The user is expected to rename one of the duplicates and try again, or to use the AI's `load_note` tool (which takes `note_uid`, not a title, and therefore cannot hit this conflict).
- **`POST /api/notes/get` by `title` — AI/load path ambiguity.** `repo://alongside-bridge.js#L625-L628` returns `409 { error: "存在多篇同名笔记，请使用 note_uid", candidates: [{ note_uid, title, updated_at }, ...] }` when more than one row matches `user=? AND title=?`. This is the bridge-side analog: callers that look up by title see the same "use `note_uid`" message. The wikilink click does not hit this branch directly (it always sends `note_uid`), but a model that calls `load_note` with only a title — or `toolLoadNote` invoked with a title string instead of a UID, as some early regression scripts did — can.

The two messages differ in form ("请从搜索结果选择" vs "请使用 note_uid") because the two paths have different options: a human can rename, an AI caller can re-issue with the unambiguous `note_uid`. The shared invariant is that the workspace never silently switches to "the wrong note".

## 9. Configuration and lifecycle

- **Debounce window** — `refreshBacklinks` runs at most every 2 seconds (`repo://alongside-notes.html#L1929`). The throttle is per-tab; multiple tabs each maintain their own `refreshBacklinks._t` and `refreshBacklinks._generation` so they refresh independently.
- **Generation counter** — `refreshBacklinks._generation` is incremented on every debounced kick (`repo://alongside-notes.html#L1927-L1928`) and on every direct call (lines 1942-1943). A direct call after a toolLoadNote lands with a generation strictly greater than any in-flight query, so the in-flight response's post-await guard returns early (`repo://alongside-notes.html#L1956`).
- **Panel DOM** — `#backlinks` is rendered as a normal block under the editor (CSS at lines 168-179). When `curTitle` is empty (no current note) the panel clears itself rather than displaying empty headings (line 1948).
- **Empty panel on bridge failure** — the `catch(e)` at line 1964 swallows any fetch error and leaves the panel in its previous state. The user sees no error toast for a panel failure; they see one only when the chip click itself fails inside `openWikiTarget`.
- **Print/CLI styles** — the `.wikilink` chip is also styled in the standalone export theme at `repo://alongside-notes.html#L4636`, so the chip is visually consistent across the dark/light/sepia/bamboo/night themes.

## 10. End-to-end invariants

Six properties hold across the feature and are what a reader of this page can rely on:

- **Wikilink identity is `note_uid`, not title.** `openWikiTarget` resolves a title through `/api/notes/search`, then hands the *single matched row's* `note_uid` to `toolLoadNote`. Two notes with the same title cannot both be opened from one chip click; the title path refuses rather than guesses.
- **Outgoing list reads the live doc.** `refreshBacklinks` reads `window.pmView.state.doc.textContent` so unsaved `[[…]]` edits are visible immediately. The 2-second debounce is the only latency.
- **Incoming list is double-filtered.** The bridge `LIKE '%[[Title]]%'` plus the host's `String.includes("[[Title]]")` plus the `n.title !== curTitle` self-exclusion are three independent gates; any one of them alone would let false positives through.
- **Panel writes are scope-gated.** After every `await` inside `refreshBacklinks`, the post-conditions `scope.current() && generation === refreshBacklinks._generation && state.noteUid === noteUid && currentTitle === curTitle` must all hold before the panel DOM is mutated. A toolLoadNote that lands mid-flight invalidates the lane token, so a late response can never paint backlinks for a workspace the user has already left.
- **Panel is non-blocking.** A bridge outage does not crash the host; the panel silently empties and the chip click toasts the failure. A failed `toolLoadNote` inside `openWikiTarget` does not corrupt the current workspace because `commitWorkspace` runs only after a successful save and its boolean return is checked.
- **Workspace identity survives a chip click.** `toolLoadNote` aborts the in-flight stream, saves before it switches, refuses to switch on a save conflict (`repo://alongside-notes.html#L5306-L5310`), and short-circuits when the requested UID is already on screen (`repo://alongside-notes.html#L5292-L5293`). A wikilink click cannot lose unsaved edits to the outgoing note, and a chip click on the current note cannot lose them to a reload.

## 11. Tests that exercise this flow

The wikilink/backlinks paths are exercised end-to-end by the Playwright-driven regression scripts in `docs/`:

- `repo://docs/bughunt5-wiki.js` — builds a source note `读书会筹备` whose body references `[[读书会成员名单]]`, then asserts (a) a `.wikilink` span exists in the rendered PM doc, (b) the backlinks panel of the target note shows the source title, (c) clicking a `bl-item` lands on the source note, (d) clicking the chip lands on the target note.
- `repo://docs/bughunt5-clean.js` — the equivalent check under the cleaner `__tb` boot path (token injection + `waitSettled`); uses timestamp-suffixed titles to avoid colliding with prior fixtures.
- `repo://docs/bughunt5-final.js` — same check as the final acceptance gate; re-uses `读书会筹备` / `读书会成员名单` and verifies the chip click and the backlinks panel under the production boot sequence.

These three scripts are one-shot debugging artifacts preserved as regression raw material; their assumptions about the editor and bridge DOM match the production paths described on this page. The `_tb` helper (`repo://docs/_tb.js`) injects the bridge token into `localStorage` plus a `window.fetch` patch that adds `X-Alongside-Token` to same-origin requests, and its `waitSettled` polls `workspaceHTML()` until three consecutive samples are identical so the assertions do not race boot recovery.

## See also

- `/openwiki/concepts/persistence.md` — `note_uid`, `version` CAS, and the schema-3 envelope that `toolLoadNote` writes back to localStorage.
- `/openwiki/workflows/ai-tool-roundtrip.md` — the model-driven `load_note` tool that shares its `toolLoadNote` implementation with the wikilink click.
- `/openwiki/workflows/save-and-cas.md` — the save protocol that gates `toolLoadNote`'s pre-emptive save (`toolSaveNote(null, true)`) and the result-string prefixes that abort the switch on conflict.
