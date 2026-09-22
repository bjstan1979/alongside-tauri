---
type: workflow
title: "Startup: loadNote → boot → restoreWorkspaceForSession → Conflict Prompt"
description: "End-to-end boot sequence: loadNote restores the schema-2/3 envelope and possibly upgrades legacy Markdown; restorePersistentSession reconciles the bridge session; restoreWorkspaceForSession compares md-vs-md (or document equality) and emits a user-driven conflict prompt with two actions; restoreHistory replays the last 20 turns; the editor island is mounted via #pmHost after alongside-pm.js loads; microstate N/M is primed after restoreHistory."
tags: [boot, startup, envelope, schema-3, legacy-markdown, session-restore, workspace-conflict, restore-history, editor-island, pmHost, alongside-pm, microstate, md-vs-md, workspace-scope]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-1fd26a428007e120f6a1d154
    resource: repo://alongside-core.js
  - id: openwiki-source-a3003b1d429b4ed0a09aa823
    resource: repo://alongside-md.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-7cb52088178fd8f8a0cd0be7
    resource: repo://docs/upgrade-policy.md
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
---

# Startup: `loadNote` → `boot` → `restoreWorkspaceForSession` → Conflict Prompt

`alongside-notes.html` boots in a fixed, deliberate order: identity is restored from the **local** envelope first (so the screen has content before any network call), then the bridge session is reconciled, then the bridge is consulted for a possible DB-side note and the local HTML is diffed against it, and only after all of that has settled does the editor island get loaded asynchronously. When local and DB diverge, the user is asked — there is no auto-pick (`/openwiki/concepts/identity-and-snapshot.md` lines 91-99).

The single entry point that ties the five stages together is the bottom of the page:

```js
restorePersistentSession().then(boot).catch(e => {
  dlogErr("boot", "启动失败: " + (e && e.message || e));
  console.error("[boot] 启动失败:", e);
  showToast("启动出错，部分功能可能不可用，请刷新重试");
});
```

(`alongside-notes.html` lines 5706-5710.) `boot` itself contains the rest.

## The full sequence

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: a semicolon inside a label breaks rendering; rephrase the label. -->
```text
sequenceDiagram
  participant U as User (tab open)
  participant H as Host (alongside-notes.html)
  participant LS as localStorage
  participant B as Bridge (alongside-bridge.js)
  participant DB as SQLite
  participant PM as Editor Island (alongside-pm.js)

  Note over H: top-level init (line 1380)<br/>initialEnvelope = readCurrentNoteEnvelope()<br/>seeds state.session/noteUid/noteId/noteVersion/<br/>workspaceGeneration/workspaceRevision
  H->>LS: readCurrentNoteEnvelope() → seeds state
  H->>H: restorePersistentSession()<br/>POST /api/session {action:set, session, note_uid}<br/>or {action:new, note_uid} for legacy-only
  H->>H: boot() starts
  H->>H: loadNote()<br/>reads envelope/html → state + editorSeed<br/>reads envelope.document → editorDocumentSeed<br/>upgradeLegacyMarkdown() if seed looks like Markdown
  H->>B: GET /api/memory → state.memory (loadMemory)
  H->>B: POST /api/notes/get {note_uid} (restoreWorkspaceForSession)
  alt md equal / document equal / html equal
    H->>H: setEditorHTML(dbHtml, "恢复会话工作区", dbDocument)<br/>persistCurrentWorkspace(workspaceHTML())<br/>setSavePhase('synced') / updateWatch
  else mismatch
    H->>H: keep editorSeed = local HTML<br/>set state._conflictPending + state.workspaceConflict<br/>setSavePhase('conflict')<br/>schedule 1500ms showWorkspaceConflict timer<br/>return false (default keep local)
  end
  H->>H: readNoteAgreement(state.noteUid)<br/>loadBubblePos + placeBubbleDefault + updateWatch
  H->>H: create #pmHost element (prepend to .page)
  H->>H: append <script src="./alongside-pm.js">
  H->>PM: script.onload → __alongsidePM.createPMEditor(pmHost, editorSeed, {document:editorDocumentSeed, onTransaction, onReplaced})
  PM-->>H: shell (window.pmView)
  H->>H: ensurePMBlockIds + applyTheme + applyFocusPref<br/>bindDragSelecting + focus()
  H->>B: GET /api/messages?limit=500&turns=20&session=… (restoreHistory)
  B-->>H: messages[] filtered (no tool_calls, no tool_claim, no ok:false)
  H->>H: re-render each user/assistant row (skipLog:true)
  H->>H: state.booted = true<br/>loadAgentReadSeq() (M)<br/>refreshRevisionSeq() (N + 水合 unreadBlockEvents)
  alt state._conflictPending still set
    H->>H: showWorkspaceConflict() (race winner; clears flag)
  else setTimeout already fired during restoreHistory
    Note over H: showWorkspaceConflict saw flag null and returned early
  end
  H->>H: fitPlaceholderHeight() + resetProactiveContext()
```

*Caption: Each numbered stage is owned by a single function in `alongside-notes.html`; stages are chained so the editor never mounts until both the envelope and (when possible) the DB row have been consulted, and the user always sees a screen with content even before the editor JS finishes loading. The microstate N/M primers (`refreshRevisionSeq`, `loadAgentReadSeq`) run strictly after the chat history is replayed so that the unread-block window does not include the seeded snapshot itself.*

## Stage 0 — top-level identity seed

The page's top-level script runs `readCurrentNoteEnvelope()` once and uses it to populate `state` *before* `restorePersistentSession` or `boot` is reached (`alongside-notes.html` lines 1380-1410). This is what lets later code read `state.noteUid`, `state.session`, etc. without first awaiting anything:

```js
const initialEnvelope = readCurrentNoteEnvelope();
const state = {
  ...
  session: initialEnvelope?.session || localStorage.getItem("alongside.session") || ("s-" + Date.now()),
  noteUid: initialEnvelope?.noteUid || null,
  noteId: initialEnvelope?.id || null,
  noteVersion: initialEnvelope?.version || null,
  workspaceGeneration: 0,
  workspaceRevision: 0,
  ...
};
```

The reader (`alongside-notes.html` lines 1365-1371) accepts **schema 2 and schema 3** envelopes — `v && [2,3].includes(v.schema) && typeof v.html === "string"` — any other JSON in `alongside.current_note.v2` is silently dropped and treated as no envelope. Schema 3 (`persistCurrentWorkspace` lines 1766-1788) additionally carries `md` (paragraph-level Markdown) and `document` (BN block-JSON) so the conflict comparator can match like-for-like instead of normalizing two independently-built HTML strings. Legacy keys (`alongside.note`, `alongside.session`) are mirrors only, written as a compatibility cache from `persistCurrentWorkspace` (line 1781); the envelope is the only authoritative source of identity (`/openwiki/concepts/persistence.md` lines 102-107).

`workspaceScope` (`alongside-core.js` lines 58-75) is initialized once at module load (`alongside-notes.html` line 1411); every async boot path captures a scope and re-checks `scope.current()` before mutating `state` so a late-resolved callback from a previous boot doesn't trample the next.

## Stage 1 — `loadNote()`: envelope, seed, legacy Markdown upgrade

`loadNote()` (`alongside-notes.html` lines 1821-1849) is the synchronous heart of boot. It does five things, in order:

1. **Read the envelope**, falling back to the legacy `alongside.note` HTML mirror (`alongside-notes.html` line 1823).
2. **Restore identity** from the envelope when present (`alongside-notes.html` lines 1824-1828): `noteUid / noteId / noteVersion` are written into `state` and `setSession(envelope.session)` is called. The schema-2/3 contract is the only accepted shape — the reader silently drops anything else (`alongside-notes.html` lines 1365-1371).
3. **Assign a fresh UID** when only legacy HTML exists (`alongside-notes.html` lines 1829-1832). The comment is explicit about why: *"旧草稿没有可证明的数据库身份：立即给它独立 UID，绝不绑定 bridge 的另一篇笔记"* — a legacy mirror cannot prove which `note_uid` it belongs to, so binding it to the bridge's last-known UID would silently merge drafts.
4. **Set `editorSeed`** from the saved HTML (or `SEED` if nothing was ever saved; line 1835) **and `editorDocumentSeed`** from `AlongsideCore.document(envelope?.document)` (line 1836) — the BN document is the authoritative mount payload when the envelope carries one, and `null` otherwise.
5. **Run `upgradeLegacyMarkdown()`** when the seed still looks like Markdown (line 1841), then re-persist a fresh envelope if none was present (line 1846), then restore the companion mode from `alongside.mode` validated against the `COOLDOWN` whitelist (lines 1847-1848).

The "use saved if saved, otherwise `SEED`" rule (line 1835) is what allows a refresh of a tab with a corrupt or empty-looking save to fall back to the demonstration seed rather than silently dropping the user's draft — the prior behavior of "silently dropping an archive that didn't parse cleanly" is explicitly called out as a regression that this rule prevents (`alongside-notes.html` line 1834 comment).

### `upgradeLegacyMarkdown()`

`upgradeLegacyMarkdown()` (`alongside-notes.html` lines 1812-1820) is a conservative re-render of legacy archives. It only fires when the seed string contains Markdown-shaped lines (a single regex covers `### / - / 1. / > ` prefixes; line 1814) **and** only replaces the seed when the parsed output actually contains a `class=` attribute, which means a real HTML archive is never double-parsed into nonsense:

```js
function upgradeLegacyMarkdown(){
  const html = editorSeed;
  if(!html || !/(^|[>\n])(#{1,4}\s|[-*+]\s|\d+\.\s|>\s)/.test(html.replace(/<[^>]*>/g, "\n"))) return false;
  const upgraded = mdToNoteHTMLSafe(html.replace(/<[^>]*>/g, "\n"));
  if(!upgraded.includes("class=")) return false;
  editorSeed = upgraded;
  dlogRes("upgrade", "旧版 Markdown 遗留已重渲染");
  return true;
}
```

The single-source parser is `mdToNoteHTMLSafe` exported from `src/bn/md-import.js` via `src/entry-md.js` (`alongside-md.js` line 4), so an upgrade never re-implements Markdown parsing; the same import path used by `loadMDFile` (`/openwiki/workflows/import-export-md.md` lines 84-111) is the only route. `loadNote` wraps the call in `try/catch` and surfaces a "已自动格式化旧版 Markdown 标记" toast on success (`alongside-notes.html` lines 1841-1845); an upgrade failure logs but never corrupts the load.

## Stage 2 — `restorePersistentSession()`: reconcile the session with the bridge

`restorePersistentSession()` (`alongside-notes.html` lines 5499-5528) runs *before* `boot` (line 5706), so its effects are visible by the time `loadNote` reads `state`. It has three branches, decided by what's already in the envelope:

| Local state | Action | Source |
|---|---|---|
| Schema-2/3 envelope present | `setSession(local)` then `POST /api/session {action:"set", session:local, note_uid:state.noteUid}` | `alongside-notes.html` lines 5505-5508 |
| Only legacy `alongside.note` HTML | Mint `state.noteUid = createNoteUid()` if missing, mint a fresh local `s-local-<ts>-<rand>` session id, and `POST /api/session {action:"new", note_uid}` | `alongside-notes.html` lines 5511-5517 |
| Neither | `GET /api/session` for the bridge's stored `cur_session_<user>` / `cur_note_uid_<user>` pointers; fall back to the legacy `alongside.session` mirror | `alongside-notes.html` lines 5519-5523 |

The branch isolation is the load-bearing rule: legacy HTML has no session proof, so a stale `alongside.session` would let the user continue a conversation about a different note (`alongside-notes.html` line 5510 comment: "旧版只有 HTML，无法证明旧 session 属于这份草稿：两者同时换新，避免正文与旧对话错绑"). The catch at lines 5524-5527 falls back to local-only state so a bridge outage at boot doesn't freeze the tab — both the bridge call and the local seed are independent.

## Stage 3 — `restoreWorkspaceForSession()`: local vs. DB diff and the conflict prompt

`restoreWorkspaceForSession()` (`alongside-notes.html` lines 5529-5582) is the only stage that can change the visible HTML during boot. It runs *after* `loadNote` (which set `editorSeed = local HTML`) and *before* the editor is mounted (so any `setEditorHTML` it issues just updates `editorSeed` and `editorDocumentSeed` for the upcoming mount).

The procedure is:

1. **Look up the DB row.** `POST /api/notes/get` with `{note_uid: state.noteUid}` when available, falling back to `{session: state.session}` (`alongside-notes.html` lines 5533-5536). The bridge handler (`alongside-bridge.js` lines 576-592) accepts `{note_uid}`, `{id}`, `{session}`, or `{title}`; the session and title paths return `409` with a `candidates` array if more than one row matches — that is the only path that ever disambiguates by content; the host keeps the unique-row path quiet and lets the user re-issue from the note list.
2. **Validate the BN document** via `AlongsideCore.document(note.content_json)` (`alongside-notes.html` line 5541); an unparseable document sets `state.persistenceBlocked` and surfaces an explicit error rather than silently corrupting the load.
3. **Normalize `state`** from the row — `noteUid / noteId / noteVersion / session` (lines 5543-5546).
4. **Diff local against DB** with a three-tier fallback that prefers structural equality (lines 5557-5561):
   - If both sides carry a BN document, use `AlongsideCore.equal(envelope.document, dbDocument)` — block-level structural equality that ignores reorder noise.
   - Else, if the envelope carries `md`, compare `localMd !== dbMd` — Markdown round-trip equality. `envelope.md` and `note.content_md` are written in the same instant at every `saveAll` / `performSaveNote`, so a structural match is byte-equal.
   - Else, fall back to the legacy HTML normalization (`norm(localHtml) !== norm(dbHtml)`, line 5553), which strips `data-block-id` attributes that the BN island regenerates on remount.
   - Stripping the per-block `data-block-id` attribute in the HTML tier is what makes "same content, freshly re-rendered" compare equal; without it, every reload would be flagged as a conflict because the BN island regenerates block ids on remount.
5. **If they match**, `await setEditorHTML(dbHtml || mdToNoteHTMLSafe(note.content_md), "恢复会话工作区", dbDocument)`, persist the envelope, set `setSavePhase('synced')`, refresh the watch panel, and return `true` (`alongside-notes.html` lines 5574-5577).
6. **If they don't match**, leave the local HTML on the screen (`editorSeed` is unchanged), record `state._conflictPending = { noteTitle, updatedAt, dbHtml, dbDocument, scope }` plus `state.workspaceConflict = true`, set `setSavePhase('conflict', ...)`, schedule `showWorkspaceConflict()` in 1500 ms (`alongside-notes.html` lines 5562-5572), and return `false`. The function never picks a side for the user; the comment at lines 5547-5549 names the rule: *"旧版静默保本地会丢掉用户在其他设备/标签页的更新，静默换库则会丢本地未保存修改。"*

### `showWorkspaceConflict()` — the unified conflict prompt

The prompt is emitted by a single function, `showWorkspaceConflict()` (`alongside-notes.html` lines 5583-5604), which is called from both prompt sites — the deferred timer set by `restoreWorkspaceForSession` (line 5570) and the post-`restoreHistory` check in `boot` (line 5701). Whichever site wins, the other exits via the early-return at the top: `showWorkspaceConflict()` clears the flag on entry (`c = state._conflictPending; state._conflictPending = null;`, line 5584), so a second call sees `_conflictPending === null` and bails before emitting a duplicate.

The prompt body, action labels, and `meta:{kind:"conflict_prompt"}` / `skipLog:true` shape are identical between the two call sites because both routes funnel through the same function:

```text
"这篇笔记有两个不同的版本：屏幕上是本地草稿，数据库版本更新于 <updated_at>。用哪个？"
[保留本地草稿]   [用数据库版本]
```

Both buttons render the prompt as an assistant chat row via `addAIMsg` with `meta:{kind:"conflict_prompt"}` and `skipLog:true` — opening a tab doesn't replay "用数据库版本?" as if the model had asked.

- **"保留本地草稿"** clears `state.workspaceConflict`, sets `setSavePhase('local')`, calls `saveAll()` (which writes the schema-2/3 envelope and arms the 5 s debounced CAS save), and acknowledges: *"继续用本地草稿，将同步到数据库。"* (`alongside-notes.html` line 5594). The local HTML stays on screen and gets pushed to the DB by the debounced save — this is *not* a no-op, it explicitly commits to the local side.
- **"用数据库版本"** awaits `setEditorHTML(c.dbHtml, '冲突切换到数据库版本', c.dbDocument)` (which on failure toasts and aborts without switching), clears `state.workspaceConflict`, calls `persistCurrentWorkspace()`, `setSavePhase('synced')`, `updateWatch()`, and acknowledges: *"已切换到数据库版本。"* (`alongside-notes.html` lines 5595-5601). The local HTML is overwritten in the seed and the BN document at this point; the DB becomes the new floor.

A `c.scope.current()` guard at entry (line 5585) refuses to emit if the user has already switched workspaces during the 1500 ms window, and the per-button `valid()` closure (lines 5587-5590) refuses to act on a click that has gone stale.

### Race with `restoreHistory`

Because the user is staring at a chat stream, a conflict prompt that fires *before* the chat history is restored would be buried under twenty replayed assistant rows. To avoid that, `restoreWorkspaceForSession` doesn't emit the prompt synchronously: it sets `state._conflictPending` and starts a `setTimeout(..., 1500)` (`alongside-notes.html` lines 5568-5571). The 1500 ms window is the heuristic "wait long enough for `restoreHistory` to finish replaying its rows, then ask".

After `await restoreHistory()` resolves, `boot` re-checks the same flag and calls `showWorkspaceConflict()` directly (`alongside-notes.html` lines 5700-5702). Because `showWorkspaceConflict` clears the flag at its first line, whichever site wins, the other exits cleanly so the user sees exactly one prompt.

## Stage 4 — bubble geometry and the editor island mount

With the workspace HTML settled, `boot` configures the bubble (`loadBubblePos`, `placeBubbleDefault`, `updateWatch`, `alongside-notes.html` lines 5614-5618), primes the note agreement (`readNoteAgreement(state.noteUid)` at line 5613), and then mounts the BlockNote React island. The mount is a synchronous DOM setup followed by an asynchronous script load — the page is fully usable while `alongside-pm.js` is still being fetched:

```js
const pmHost = document.createElement("div");
pmHost.id = "pmHost";
$(".page").prepend(pmHost);
const script = document.createElement("script");
script.src = "./alongside-pm.js";
script.onload = () => {
  try{
    const PMV = window.__alongsidePM && window.__alongsidePM.contractVersion;
    if(!window.__alongsidePM || typeof PMV !== "number")
      console.warn("[PM] 编辑器契约无版本号（产物可能过旧），建议重建 alongside-pm.js");
    else if(PMV < 3)
      console.warn("[PM] 编辑器契约版本 " + PMV + " 低于宿主预期，部分功能可能不可用");
    window.pmView = window.__alongsidePM.createPMEditor(
      pmHost,
      editorSeed,
      { document: editorDocumentSeed, onReplaced: (replacedHtml) => {
          editorSeed = replacedHtml ?? workspaceHTML();
          state.workspaceRevision++;
          updateWatch();
          resetProactiveContext();
        },
        onTransaction: (tr) => {
          if (tr.docChanged) {
            cancelProactive();
            state.workspaceRevision++;
            if(!tr.getMeta("alongside-remote") && !state.toolExecuting && !state.systemReplacing && state.generating && state.activeAbort){
              state.activeAbort.abort("workspace edited");
              showToast("工作区已变化，已停止旧上下文回复");
            }
            window.__alongsidePM.ensurePMBlockIds(window.pmView);
            if(!state.switchingWorkspace){
              updateWatch(); saveAll();
            }
            if(!tr.getMeta("alongside-remote")) onPossibleUserEdit();
            if(activeProposal && !tr.getMeta("alongside-remote")) enforceProposalGuard(tr);
            if(state.toolExecuting || state.systemReplacing) resetProactiveContext();
            else scheduleProactive();
          }
        } }
    );
    window.__alongsidePM.ensurePMBlockIds(window.pmView);
    try{ applyTheme(currentTheme()); }catch(e){}
    try{ applyFocusPref(); }catch(e){}
    console.log("[PM] ProseMirror 主编辑器已启动，doc节点数:", window.pmView.state.doc.childCount);
    bindDragSelecting();
    window.pmView.focus();
  }catch(e){ ... }
};
script.onerror = () => { ... };
document.head.appendChild(script);
```

(`alongside-notes.html` lines 5622-5692.)

Five details matter:

- **`editorSeed` and `editorDocumentSeed` are the contract.** Whatever pair `loadNote` and `restoreWorkspaceForSession` left is what the editor island receives as `seedHtml` and `seedDocument`. The BlockNote island seeds itself asynchronously inside `EditorIsland`'s mount effect (`src/bn/island.jsx` lines 473-486), and the host treats the moment `__alongsidePM.createPMEditor` returns as the new document epoch (`state.docEpoch++`). `editorDocumentSeed` is the BN block-JSON produced by `AlongsideCore.document(envelope?.document)` (`alongside-notes.html` line 1836) and is the mount path of choice whenever the envelope carries one — the HTML is only the fallback used for archives predating schema 3.
- **Capability probe, not feature detection.** The boot script warns but never fails if `__alongsidePM.contractVersion` is missing or older than expected — current threshold is 3 (`alongside-notes.html` lines 5635-5639; `src/bn/island.jsx` line 920 sets `api.contractVersion = 3` for v3 of the PM contract, including the location-level anchors and the `pmGetAnchorsDetail` extension). `__alongsidePM.supports(name)` is the runtime capability probe (`src/bn/island.jsx` line 921). The contract version rule is documented at `/openwiki/concepts/contracts.md` lines 14-19 and at `docs/upgrade-policy.md` lines 30-58.
- **The `onTransaction` hook arms every downstream concern.** On every BN transaction with `tr.docChanged`, the host (a) calls `cancelProactive()` to suppress the proactive-companion hook (`alongside-notes.html` line 1496), (b) bumps `state.workspaceRevision`, (c) aborts an in-flight model call if the user typed during generation (the `!state.toolExecuting && !state.systemReplacing` guard makes sure tool/system windows don't mistakenly cancel their own work), (d) calls `ensurePMBlockIds` (a no-op under BN because block ids are assigned natively; `src/bn/island.jsx` line 380), (e) when not in the middle of a workspace switch, calls `updateWatch()` and `saveAll()` (which persists the envelope and arms the 5-second debounced bridge save at `/openwiki/workflows/save-and-cas.md` lines 69-82), (f) when the change isn't marked remote, calls `onPossibleUserEdit()` to schedule an 800 ms-merged revision entry into the change ledger (`alongside-notes.html` line 2473), (g) when a proposal is active and the change isn't remote, calls `enforceProposalGuard(tr)` to revert any non-proposal edits to the active preview (`alongside-notes.html` line 2273), and (h) re-schedules the proactive companion timer — `resetProactiveContext()` when the change happened inside a tool/system window, `scheduleProactive()` otherwise (`alongside-notes.html` lines 5669-5670). This is the same callback path that feeds the save pipeline at `/openwiki/workflows/save-and-cas.md`.
- **The `onReplaced` hook updates both seeds and the proactive context.** It writes `editorSeed = replacedHtml ?? workspaceHTML()` (so `setEditorHTML`'s seed-only path doesn't leave a stale `null` behind), bumps `workspaceRevision`, refreshes the watch panel, and resets the proactive-companion context (`alongside-notes.html` lines 5644-5650). This is the path that fires after `setEditorHTML`'s hard-remount lands.
- **`script.onerror`** (`alongside-notes.html` lines 5687-5691) writes an error block into `pmHost` and toasts; the page never crashes if `alongside-pm.js` is missing because the chat thread, the bubble, and the conflict prompt all keep working with `editorSeed` as the data.

## Stage 5 — `restoreHistory()`: replay the last 20 turns

`restoreHistory()` (`alongside-notes.html` lines 5406-5429) is the only bridge call that fires after the editor island has been mounted. It asks for a generous window of rows and a strict turn budget:

```js
const res = await apiFetch("/api/messages?limit=500&turns=20&session=" + encodeURIComponent(session));
```

The bridge handler (`alongside-bridge.js` lines 462-482) reads up to `limit` rows (clamped to 100..1000, default 100), reverses to chronological order, then — only when `turns` is present — keeps the rows belonging to the last `turns` distinct `turn_id` values (falling back to `legacy-<id>` for rows missing a turn id, line 474). The combined effect: a long conversation over weeks can be fetched with `limit=500` and trimmed to the most recent 20 turns before the response leaves the bridge, so the host doesn't have to filter 500 rows client-side.

The host's per-row policy is to render only the rows the user would have seen live:

| Row shape | Action | Source |
|---|---|---|
| `role:"user"`, `text` present | `addUserMsg(text, quote, true)` | `alongside-notes.html` line 5417 |
| `role:"assistant"`, `text` present, **no** `tool_calls_json` | `addAIMsg({ quote, body, skipLog:true, time, sourceId, meta })` *unless* `meta.kind === "tool_claim"` or `meta.ok === false` | `alongside-notes.html` lines 5418-5422 |
| `role:"tool"` | skipped entirely (tool rows are model-side artifacts, never user-visible text) | implicit; loop has no branch for `role:"tool"` |

The `skipLog:true` flag on both `addUserMsg` and `addAIMsg` is critical: replaying history must not write a fresh row to `messages` for each replayed message, or a refresh would double-count the conversation. `meta.kind === "tool_claim"` and `meta.ok === false` rows are likewise skipped — those are the model's failed-tool-claim or error rows that should never re-appear in the chat stream (`alongside-notes.html` lines 5420-5421).

The boolean return value (`true` if at least one row was rendered) is intentionally **ignored** in the current boot flow — `boot` no longer schedules `startupGreeting()` based on whether history was restored, because that synthetic opener was retired and the bubble's `b-empty` ("我在这里，你慢慢写。") now handles the empty state. The function still returns a boolean for callers that need it (e.g., the revision-restore path at lines 5316-5318).

## Stage 6 — microstate N/M priming and boot completion

After `restoreHistory()` resolves, `boot` performs the post-replay priming that the chat replay was waiting on (`alongside-notes.html` lines 5696-5698):

```js
state.booted = true;            // 启动播种期结束 — setEditorHTML/用户编辑开始入账
loadAgentReadSeq();             // M：恢复 agent 上次读到哪一条修订号（跨刷新持久化）
refreshRevisionSeq();           // N：刷当前 seq + 水合 since_seq 之间的块事件为 unreadBlockEvents
```

`refreshRevisionSeq()` (`alongside-notes.html` lines 2411-2441) does two things in a single round trip:

1. **Reads the latest seq for `state.noteUid`** from `GET /api/note-revisions?note_uid=…&limit=1` and writes it into `state.revisionSeq`. This is **N**, the freshness signal the agent uses to decide whether its cached view is stale.
2. **Hydrates `state.unreadBlockEvents`** by re-reading revisions since `state.agentReadSeq` (`GET /api/note-revisions?…&since_seq=…&limit=30`) and flattening the `改 / 增 / 删` block deltas into a flat array of `{ seq, id, type, act, origin }` records. After this step the microstate renderer can paint the "M 自上次读取以来改了 N 个块" badge correctly even after a tab refresh.

Both calls happen *strictly after* `restoreHistory()` so that the unread-block window excludes the seed itself — if `N` were primed first, the seeded snapshot would look like an unread mass edit.

`loadAgentReadSeq()` (`alongside-notes.html` lines 2453-2456) is a local-only step: it reads `alongside.readSeq` (a `{ schema:2, notes: { [note_uid]: seq } }` map, persisted by `saveAgentReadSeq` at line 2457) and writes the per-note value into `state.agentReadSeq` — **M**, the cursor the agent reads with `read_workspace`.

`fitPlaceholderHeight()` (line 5703) reflows the bubble's input row to the right height for the current textarea content; `resetProactiveContext()` (line 5704) takes a baseline snapshot of the editor so the proactive-companion hook doesn't fire on the seed text the user just watched the editor receive.

## State the boot sequence populates

By the time `boot` returns, `state` is fully populated for normal operation:

| Field | Set by | Source |
|---|---|---|
| `session` | `initialEnvelope?.session` → `alongside.session` → `"s-" + Date.now()` at module init; overwritten by `restorePersistentSession` via `setSession` | `alongside-notes.html` lines 1380-1391; `setSession` at lines 1576-1580 |
| `noteUid` | envelope seed; else `createNoteUid()` from `loadNote` (legacy only) or `restorePersistentSession` (legacy only) | `alongside-notes.html` lines 1380-1394, 1829-1832, 5511-5512 |
| `noteId`, `noteVersion` | envelope seed; otherwise null until the next save's response | `alongside-notes.html` lines 1404-1405 |
| `editorSeed` | `loadNote` (local HTML or `SEED`); may be replaced by `restoreWorkspaceForSession` via `setEditorHTML`; updated by every `onReplaced` callback | `alongside-notes.html` lines 1835, 5574, 5644-5646 |
| `editorDocumentSeed` | `AlongsideCore.document(envelope?.document)` in `loadNote`; replaced by `setEditorHTML` in `restoreWorkspaceForSession` | `alongside-notes.html` lines 1836, 5574 |
| `mode` | `alongside.mode` if it matches a `COOLDOWN` key | `alongside-notes.html` lines 1847-1848 |
| `memory` | `loadMemory` from `GET /api/memory` | `alongside-notes.html` line 5611, 4443-4458 |
| `agreement` | `readNoteAgreement` from `GET /api/note-agreement` | `alongside-notes.html` line 5613, 3352-3415 |
| `docEpoch` | starts at 0; `setEditorHTML` (matched-DB case in restore) bumps it to 1 | `alongside-notes.html` lines 1395, 1404 |
| `workspaceRevision` | starts at 0; bumped by `setEditorHTML` and by every BN transaction | `alongside-notes.html` lines 1406, 1414-1418, 5646-5648, 5655 |
| `workspaceGeneration` | starts at 0; bumped on note switch; checked by `workspaceScope` to invalidate stale callbacks | `alongside-notes.html` lines 1407, 1411; `alongside-core.js` lines 60-72 |
| `revisionSeq` (N) | `refreshRevisionSeq()` post-replay; `null` until primed | `alongside-notes.html` lines 1396, 2411-2441 |
| `agentReadSeq` (M) | `loadAgentReadSeq()` post-replay; persisted in `alongside.readSeq` | `alongside-notes.html` lines 1397, 2453-2456 |
| `unreadBlockEvents` | hydrated by `refreshRevisionSeq` from `since_seq = agentReadSeq` | `alongside-notes.html` lines 1399, 2423-2440 |
| `booted` | set `true` after `restoreHistory` so the change ledger starts recording edits | `alongside-notes.html` lines 1403, 5696 |
| `fontSize` | `alongside.fontsize` parsed value | `alongside-notes.html` lines 5607-5609 |
| Bubble geometry | `alongside.bubblePos` | `loadBubblePos` at `alongside-notes.html` lines 1861-1863, 5614-5618 |

## Invariants and failure modes

- **Envelope is the boot authority.** Legacy keys (`alongside.note`, `alongside.session`) are mirrors only; a tab without an envelope cannot prove identity and gets a fresh UID (`alongside-notes.html` lines 1829-1832; `/openwiki/concepts/persistence.md` lines 104-107).
- **Schema 3 is the current persistence format.** Schema 2 envelopes are still readable (so older tabs that haven't refreshed don't lose their state), but every new `persistCurrentWorkspace` call writes schema 3 with `md` and `document` populated alongside `html` (`alongside-notes.html` lines 1766-1776, 1366-1371).
- **`editorSeed` and `editorDocumentSeed` are the editor's contract.** Whatever pair `loadNote`/`restoreWorkspaceForSession` left is what the island receives; subsequent edits write back through `setEditorHTML`'s `onReplaced` callback to keep both seeds current (`alongside-notes.html` lines 5644-5650).
- **No auto-resolution on conflict.** `restoreWorkspaceForSession` always returns `false` on mismatch and surfaces a two-button prompt. The local HTML stays on screen until the user clicks "用数据库版本" — the default is *not* silently picking the DB version (`alongside-notes.html` lines 5547-5549, 5572).
- **Prompt emission is race-aware via `showWorkspaceConflict()`.** The 1500 ms `setTimeout` in `restoreWorkspaceForSession` and the post-`restoreHistory` check in `boot` share `state._conflictPending`; the unified function clears the flag on entry, so whichever fires first emits the prompt and the other returns early so the user sees exactly one prompt (`alongside-notes.html` lines 5568-5571, 5700-5702, 5583-5604).
- **Conflict comparison prefers structural equality.** When both sides carry a BN document, the comparator uses `AlongsideCore.equal` (block-level); when both sides carry Markdown, the comparator compares `envelope.md` vs `note.content_md` byte-equal (both written in the same instant at every save); only when neither is available does it fall back to HTML normalization with `data-block-id` stripping (`alongside-notes.html` lines 5553-5561).
- **`upgradeLegacyMarkdown` is conservative.** It requires both a Markdown-shaped regex match *and* a `class=` attribute in the parsed output before replacing the seed (`alongside-notes.html` lines 1812-1820); a real HTML archive is never double-parsed.
- **`restoreHistory` does not double-log.** Every replayed row passes `skipLog:true` to `addUserMsg`/`addAIMsg`, and the bridge already truncates to the last 20 turns before the response leaves the bridge (`alongside-notes.html` lines 5417-5422; `alongside-bridge.js` lines 462-482).
- **Editor mount failures are non-fatal.** If `alongside-pm.js` fails to load or `createPMEditor` throws, the page falls back to `editorSeed`-as-data, the chat thread keeps working, and the conflict prompt can still fire from the deferred timer (`alongside-notes.html` lines 5680-5691).
- **Bridge outage at boot is recoverable.** Both `restorePersistentSession` and `restoreWorkspaceForSession` are wrapped in `try/catch` that falls back to local state; the schema-2/3 envelope ensures the visible HTML survives even with the bridge unreachable (`alongside-notes.html` lines 5524-5527, 5578-5581).
- **Conflict prompts do not pollute the message log.** The unified `showWorkspaceConflict` passes `skipLog:true` to `addAIMsg`, and `meta.kind === "tool_claim"`/`ok === false` rows are filtered out of `restoreHistory` so future refreshes don't replay the prompt as if it were a model message (`alongside-notes.html` lines 5591-5603, 5420-5421).
- **Microstate primers run strictly after the chat replay.** `loadAgentReadSeq` and `refreshRevisionSeq` are sequenced behind `await restoreHistory()` so that the "M 自上次读以来改了 N 个块" badge excludes the seed itself; running them earlier would make every refresh look like an unread mass edit (`alongside-notes.html` lines 5694-5698).
- **Stale callbacks are dropped.** `workspaceScope.capture()` snapshots `{noteUid, session, docEpoch, workspaceGeneration, workspaceRevision}` at every async entry point, and `scope.current()` re-checks before mutating `state`; an in-flight `restoreWorkspaceForSession` whose tab has switched notes won't apply its DB row to the wrong note (`alongside-core.js` lines 60-75; `alongside-notes.html` lines 5530, 5541-5542, 5565).

## See also

- `/openwiki/concepts/identity-and-snapshot.md` — `noteUid`, `version` CAS, schema-2/3 envelope, and `docEpoch` invalidation; this page assumes the envelope contract from there.
- `/openwiki/concepts/persistence.md` — full layout of `alongside.db`, `memory*.md`, and the `localStorage` envelope; the lines cited above for `persistCurrentWorkspace`, `readCurrentNoteEnvelope`, and the schema-2/3 reader are documented there.
- `/openwiki/concepts/contracts.md` — `__alongsidePM.contractVersion` rule and the capability-probe pattern that the editor-mount warning at boot follows.
- `/openwiki/workflows/save-and-cas.md` — how the envelope written by `flushBeforeUnload` becomes the boot authority for the next tab; covers the `saveChain` and `state.noteVersion` updates that the boot prompt's "用数据库版本" branch eventually relies on.
- `/openwiki/workflows/import-export-md.md` — the `upgradeLegacyMarkdown` / `mdToNoteHTMLSafe` chain is the same parser used by `loadMDFile`; documented in detail there.
- `/openwiki/architecture/editor-island.md` — how the React island mounts inside `#pmHost` and what `__alongsidePM.setEditorHTML` / `settle()` do once the script has loaded.
- `/openwiki/workflows/streaming-and-think.md` — the proactive-companion timer that `cancelProactive()` / `scheduleProactive()` / `resetProactiveContext()` feed from the editor's `onTransaction` callback.
- `docs/upgrade-policy.md` lines 30-58 — the `__alongsidePM` contract-version ledger (currently `v3`); every boot mounts against this version and warns when running behind.
