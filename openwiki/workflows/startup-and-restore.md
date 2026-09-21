---
type: workflow
title: "Startup: loadNote → boot → restoreWorkspaceForSession → Conflict Prompt"
description: "End-to-end boot sequence: loadNote restores the schema-2 envelope and possibly upgrades legacy Markdown; restorePersistentSession reconciles the bridge session; restoreWorkspaceForSession compares local HTML to the DB row and emits a user-driven conflict prompt with two actions; restoreHistory replays the last 20 turns; the editor island is mounted via #pmHost after alongside-pm.js loads."
tags: [boot, startup, envelope, legacy-markdown, session-restore, workspace-conflict, restore-history, editor-island, pmHost, alongside-pm]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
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

(`alongside-notes.html` lines 3940-3944.) `boot` itself contains the rest.

## The full sequence

```mermaid
sequenceDiagram
  participant U as User (tab open)
  participant H as Host (alongside-notes.html)
  participant LS as localStorage
  participant B as Bridge (alongside-bridge.js)
  participant DB as SQLite
  participant PM as Editor Island (alongside-pm.js)

  Note over H: top-level init (line 1062)<br/>initialEnvelope = readCurrentNoteEnvelope()<br/>seeds state.session/noteUid/noteId/noteVersion
  H->>LS: readCurrentNoteEnvelope() → seeds state
  H->>H: restorePersistentSession()<br/>POST /api/session {action:set, session, note_uid}<br/>or {action:new, note_uid} for legacy-only
  H->>H: boot() starts
  H->>H: loadNote()<br/>reads envelope/html → state + editorSeed<br/>upgradeLegacyMarkdown() if seed looks like Markdown
  H->>B: GET /api/memory → state.memory (loadMemory)
  H->>B: POST /api/notes/get {note_uid} (restoreWorkspaceForSession)
  alt normalized local == db
    H->>H: setEditorHTML(dbHtml)<br/>persistCurrentWorkspace<br/>editorSeed = dbHtml
  else mismatch
    H->>H: keep editorSeed = local HTML<br/>set state._conflictPending<br/>schedule 1500ms prompt timer<br/>return false (default keep local)
  end
  H->>H: loadBubblePos + placeBubbleDefault + updateWatch
  H->>H: create #pmHost element (prepend to .page)
  H->>H: append <script src="./alongside-pm.js">
  H->>PM: script.onload → __alongsidePM.createPMEditor(pmHost, editorSeed, {onTransaction, onReplaced})
  PM-->>H: shell (window.pmView)
  H->>H: ensurePMBlockIds + applyTheme + applyFocusPref<br/>bindDragSelecting + focus()
  H->>B: GET /api/messages?limit=500&turns=20&session=… (restoreHistory)
  B-->>H: messages[] filtered (no tool_calls, no tool_claim, no ok:false)
  H->>H: re-render each user/assistant row (skipLog:true)
  alt state._conflictPending still set
    H->>H: emit "保留本地草稿 / 用数据库版本" prompt in chat
  else setTimeout already fired during restoreHistory
    Note over H: setTimeout saw _conflictPending=null and returned early
  end
  H->>H: fitPlaceholderHeight()
  alt no history rendered
    H->>H: setTimeout(startupGreeting, 1100ms)
  end
```

*Caption: Each numbered stage is owned by a single function in `alongside-notes.html`; stages are chained so the editor never mounts until both the envelope and (when possible) the DB row have been consulted, and the user always sees a screen with content even before the editor JS finishes loading.*

## Stage 0 — top-level identity seed

The page's top-level script runs `readCurrentNoteEnvelope()` once and uses it to populate `state` *before* `restorePersistentSession` or `boot` is reached (`alongside-notes.html` lines 1062-1082). This is what lets later code read `state.noteUid`, `state.session`, etc. without first awaiting anything:

```js
const initialEnvelope = readCurrentNoteEnvelope();
const state = {
  ...
  session: initialEnvelope?.session || localStorage.getItem("alongside.session") || ("s-" + Date.now()),
  noteUid: initialEnvelope?.noteUid || null,
  noteId: initialEnvelope?.id || null,
  noteVersion: initialEnvelope?.version || null,
  ...
};
```

The reader (`alongside-notes.html` lines 1048-1053) accepts *only* the schema-2 envelope — any other JSON in `alongside.current_note.v2` is silently dropped and treated as no envelope. Legacy keys (`alongside.note`, `alongside.session`) are mirrors only (`/openwiki/concepts/persistence.md` lines 102-107).

## Stage 1 — `loadNote()`: envelope, seed, legacy Markdown upgrade

`loadNote()` (`alongside-notes.html` lines 1251-1276) is the synchronous heart of boot. It does four things, in order:

1. **Read the envelope**, falling back to the legacy `alongside.note` HTML mirror (`alongside-notes.html` line 1253).
2. **Restore identity** from the envelope when present (`alongside-notes.html` lines 1254-1258): `noteUid / noteId / noteVersion / session` are written into `state` and `setSession(envelope.session)` is called. The schema-2 contract is the only accepted shape — the reader silently drops anything else (`alongside-notes.html` lines 1048-1053).
3. **Assign a fresh UID** when only legacy HTML exists (`alongside-notes.html` lines 1259-1262). The comment is explicit about why: *"旧草稿没有可证明的数据库身份：立即给它独立 UID，绝不绑定 bridge 的另一篇笔记"* — a legacy mirror cannot prove which `note_uid` it belongs to, so binding it to the bridge's last-known UID would silently merge drafts.
4. **Set `editorSeed`** from the saved HTML (or `SEED` if nothing was ever saved), call `upgradeLegacyMarkdown()` (see below), and re-persist a new envelope if one wasn't already present (`alongside-notes.html` lines 1265-1273). The companion mode is also restored from `alongside.mode`, validated against the `COOLDOWN` whitelist (`alongside-notes.html` lines 1274-1275; `alongside-notes.html` lines 1090).

The "use saved if saved, otherwise `SEED`" rule (line 1265) is what allows a refresh of a tab with a corrupt or empty-looking save to fall back to the demonstration seed rather than silently dropping the user's draft.

### `upgradeLegacyMarkdown()`

`upgradeLegacyMarkdown()` (`alongside-notes.html` lines 1242-1250) is a conservative re-render of legacy archives. It only fires when the seed string contains Markdown-shaped lines (a single regex covers `### / - / 1. / > ` prefixes; line 1244) **and** only replaces the seed when the parsed output actually contains a `class=` attribute, which means a real HTML archive is never double-parsed into nonsense:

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

The single-source parser is `mdToNoteHTMLSafe` from `src/bn/md-import.js` (`alongside-notes.html` line 1245), so an upgrade never re-implements Markdown parsing; the same import path used by `loadMDFile` (`/openwiki/workflows/import-export-md.md` lines 84-111) is the only route. `loadNote` wraps the call in `try/catch` and surfaces a "已自动格式化旧版 Markdown 标记" toast on success (`alongside-notes.html` lines 1267-1272); an upgrade failure logs but never corrupts the load.

## Stage 2 — `restorePersistentSession()`: reconcile the session with the bridge

`restorePersistentSession()` (`alongside-notes.html` lines 3746-3775) runs *before* `boot` (line 3940), so its effects are visible by the time `loadNote` reads `state`. It has three branches, decided by what's already in the envelope:

| Local state | Action | Source |
|---|---|---|
| Schema-2 envelope present | `setSession(local)` then `POST /api/session {action:"set", session:local, note_uid:state.noteUid}` | `alongside-notes.html` lines 3752-3755 |
| Only legacy `alongside.note` HTML | Mint `state.noteUid = createNoteUid()` (re-using any prior session's UID via the `state` already seeded at line 1062), `POST /api/session {action:"new", note_uid}`, and assign a fresh local `s-local-<ts>-<rand>` session id | `alongside-notes.html` lines 3758-3764 |
| Neither | `GET /api/session` for the bridge's stored `cur_session_<user>` / `cur_note_uid_<user>` pointers; fall back to the legacy `alongside.session` mirror | `alongside-notes.html` lines 3766-3770 |

The branch isolation is the load-bearing rule: legacy HTML has no session proof, so a stale `alongside.session` would let the user continue a conversation about a different note (`alongside-notes.html` line 3757 comment: "旧版只有 HTML，无法证明旧 session 属于这份草稿：两者同时换新，避免正文与旧对话错绑"). The catch at line 3771-3774 falls back to local-only state so a bridge outage at boot doesn't freeze the tab — both the bridge call and the local seed are independent.

## Stage 3 — `restoreWorkspaceForSession()`: local vs. DB diff and the conflict prompt

`restoreWorkspaceForSession()` (`alongside-notes.html` lines 3776-3822) is the only stage that can change the visible HTML during boot. It runs *after* `loadNote` (which set `editorSeed = local HTML`) and *before* the editor is mounted (so any `setEditorHTML` it issues just updates `editorSeed` for the upcoming mount).

The procedure is:

1. **Look up the DB row.** `POST /api/notes/get` with `{note_uid: state.noteUid}` when available, falling back to `{session: state.session}` (`alongside-notes.html` lines 3779-3782). The bridge handler (`alongside-bridge.js` lines 501-516) returns `409` with a `candidates` array if more than one row matches the session/title lookup — that is the only path that ever disambiguates by content; the host keeps the unique-row path quiet and lets the user re-issue from the note list.
2. **Normalize both sides** by collapsing whitespace and stripping `data-block-id` attributes (`alongside-notes.html` line 3795):
   ```js
   const norm = h => (h || "").replace(/\s+/g, " ").replace(/ data-block-id="[^"]*"/g, "").trim();
   ```
   Stripping the per-block `data-block-id` attribute is what makes "same content, freshly re-rendered" compare equal; without it, every reload would be flagged as a conflict because the BN island regenerates block ids on remount.
3. **If they match**, replace the seed with the DB HTML (`setEditorHTML(dbHtml || mdToNoteHTMLSafe(note.content_md))`), persist the envelope, refresh the watch panel, and return `true` (`alongside-notes.html` lines 3818-3820).
4. **If they don't match**, leave the local HTML on the screen (`editorSeed` is unchanged), schedule a user-driven prompt in 1500 ms (`alongside-notes.html` lines 3796-3816), and return `false`. The function never picks a side for the user; the comment at lines 3790-3792 names the rule: *"旧版静默保本地会丢掉用户在其他设备/标签页的更新，静默换库则会丢本地未保存修改。"*

### The conflict prompt itself

The prompt is rendered as an assistant chat row with two action buttons (`alongside-notes.html` lines 3802-3813). Both buttons are `skipLog:true` and carry `meta:{kind:"conflict_prompt"}` so the prompt is *not* persisted to the `messages` table — opening a tab doesn't replay "用数据库版本?" as if the model had asked:

```text
"这篇笔记有两个不同的版本：屏幕上正在显示的是本地草稿，数据库里还有一份不同的版本（更新于 <updated_at>）。用哪个？"
[保留本地草稿]   [用数据库版本]
```

- **"保留本地草稿"** replies once with *"好，继续用本地草稿。数据库版本还留着，随时可以在笔记列表里打开对比。"* (`alongside-notes.html` line 3805). No state mutation; local HTML stays on screen, DB version is still in SQLite.
- **"用数据库版本"** awaits `setEditorHTML(dbHtml)` (which bumps `state.docEpoch`), then `saveAll()` (which writes the schema-2 envelope to localStorage and arms the 5 s debounced CAS save), then `updateWatch()` (refreshes the "在看 · N字 · N段" indicator), then acknowledges: *"已切换到数据库版本，本地草稿已被覆盖。"* (`alongside-notes.html` lines 3806-3810). The original local HTML is lost from `editorSeed` at this point.

### Race with `restoreHistory`

Because the user is staring at a chat stream, a conflict prompt that fires *before* the chat history is restored would be buried under twenty replayed assistant rows. To avoid that, `restoreWorkspaceForSession` doesn't emit the prompt synchronously: it sets `state._conflictPending = { noteTitle, updatedAt, dbHtml }` and starts a `setTimeout(..., 1500)` (`alongside-notes.html` lines 3799-3815). The 1500 ms window is the heuristic "wait long enough for `restoreHistory` to finish replaying its rows, then ask".

After `await restoreHistory()` resolves, `boot` re-checks the same flag and emits the prompt itself if it is still set (`alongside-notes.html` lines 3922-3936). The check at line 3801 (`if(!state._conflictPending) return`) is the mirror half: if `boot`'s check fires first, the deferred `setTimeout` sees `_conflictPending === null` and returns early. Whichever side wins, the other exits cleanly. The two prompt sites share the exact same body text, action labels, and `meta:{kind:"conflict_prompt"}` / `skipLog:true` shape — a deliberate redundancy so that a future change to either prompt has to be mirrored to keep the wording identical.

## Stage 4 — bubble geometry and the editor island mount

With the workspace HTML settled, `boot` configures the bubble (`loadBubblePos`, `placeBubbleDefault`, `updateWatch`, `alongside-notes.html` lines 3831-3835) and then mounts the BlockNote React island. The mount is a synchronous DOM setup followed by an asynchronous script load — the page is fully usable while `alongside-pm.js` is still being fetched:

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
    else if(PMV < 1)
      console.warn("[PM] 编辑器契约版本 " + PMV + " 低于宿主预期，部分功能可能不可用");
    window.pmView = window.__alongsidePM.createPMEditor(
      pmHost,
      editorSeed,
      { onReplaced: (replacedHtml) => {
          editorSeed = replacedHtml;
          state.workspaceRevision++;
        },
        onTransaction: (tr, state) => {
          if (tr.docChanged) {
            state.workspaceRevision++;
            if(!tr.getMeta("alongside-remote") && state.generating && state.activeAbort){
              state.activeAbort.abort("workspace edited");
              showToast("工作区已变化，已停止旧上下文回复");
            }
            window.__alongsidePM.ensurePMBlockIds(window.pmView);
            if(!state.switchingWorkspace){
              updateWatch(); saveAll();
              if(!tr.getMeta("alongside-remote")) armPauseTimer();
            }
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

(`alongside-notes.html` lines 3839-3896.)

Three details matter:

- **`editorSeed` is the contract.** Whatever HTML `loadNote` and `restoreWorkspaceForSession` left in `editorSeed` is what the editor island receives as `seedHtml`. The BlockNote island seeds itself asynchronously inside `EditorIsland`'s mount effect (`src/bn/island.jsx` lines 1156-1166), and the host treats the moment `__alongsidePM.createPMEditor` returns as the new document epoch (`state.docEpoch++`).
- **Capability probe, not feature detection.** The boot script warns but never fails if `__alongsidePM.contractVersion` is missing or older than expected (`alongside-notes.html` lines 3847-3852); the contract version rule lives at `src/bn/island.jsx` lines 548-550 and is documented in `/openwiki/concepts/contracts.md` lines 14-19. `__alongsidePM.supports(name)` is the runtime capability probe (`src/bn/island.jsx` line 550).
- **The `onTransaction` hook arms every downstream concern.** On every BN transaction with `tr.docChanged`, the host (a) bumps `state.workspaceRevision`, (b) aborts an in-flight model call if the user typed during generation, (c) calls `ensurePMBlockIds` (a no-op under BN because block ids are assigned natively; `src/bn/island.jsx` line 380), and (d) when not in the middle of a workspace switch, calls `updateWatch()`, `saveAll()`, and arms `armPauseTimer` (`alongside-notes.html` lines 3861-3874). This is the same callback path that feeds the 5-second debounced bridge save in `saveAll` (`alongside-notes.html` lines 1220-1238; `/openwiki/workflows/save-and-cas.md` lines 69-82).

`script.onerror` (`alongside-notes.html` lines 3890-3894) writes an error block into `pmHost` and toasts; the page never crashes if `alongside-pm.js` is missing because the chat thread, the bubble, and the conflict prompt all keep working with `editorSeed` as the data.

## Stage 5 — `restoreHistory()`: replay the last 20 turns

`restoreHistory()` (`alongside-notes.html` lines 3899-3919) is the only bridge call that fires after the editor island has been mounted. It asks for a generous window of rows and a strict turn budget:

```js
const res = await apiFetch("/api/messages?limit=500&turns=20&session=" + encodeURIComponent(state.session));
```

The bridge handler (`alongside-bridge.js` lines 394-414) reads up to `limit` rows (clamped to 100..1000, default 100), reverses to chronological order, then — only when `turns` is present — keeps the rows belonging to the last `turns` distinct `turn_id` values (falling back to `legacy-<id>` for rows missing a turn id, line 406). The combined effect: a long conversation over weeks can be fetched with `limit=500` and trimmed to the most recent 20 turns before the response leaves the bridge, so the host doesn't have to filter 500 rows client-side.

The host's per-row policy is to render only the rows the user would have seen live:

| Row shape | Action | Source |
|---|---|---|
| `role:"user"`, `text` present | `addUserMsg(text, quote, true)` | `alongside-notes.html` line 3907 |
| `role:"assistant"`, `text` present, **no** `tool_calls_json` | `addAIMsg({ quote, body, skipLog:true, time })` *unless* `meta.kind === "tool_claim"` or `meta.ok === false` | `alongside-notes.html` lines 3908-3912 |
| `role:"tool"` | skipped entirely (tool rows are model-side artifacts, never user-visible text) | implicit; loop has no branch for `role:"tool"` |

The `skipLog:true` flag on both `addUserMsg` and `addAIMsg` is critical: replaying history must not write a fresh row to `messages` for each replayed message, or a refresh would double-count the conversation. `meta.kind === "tool_claim"` and `meta.ok === false` rows are likewise skipped — those are the model's failed-tool-claim or error rows that should never re-appear in the chat stream (`alongside-notes.html` lines 3910-3911).

The boolean return value (`true` if at least one row was rendered) drives the final decision: when `restoreHistory` returns `false`, `boot` schedules `startupGreeting()` after 1100 ms (`alongside-notes.html` lines 3920, 3938). This is the "fresh tab, no prior conversation" path that produces the opening *关心他本人，而不是点评笔记结构* prompt (`alongside-notes.html` lines 3948-3978). A tab restoring history skips the greeting entirely so the user is dropped into mid-conversation rather than receiving a synthetic opener.

## State the boot sequence populates

By the time `boot` returns, `state` is fully populated for normal operation:

| Field | Set by | Source |
|---|---|---|
| `session` | `initialEnvelope?.session` → `alongside.session` → `"s-" + Date.now()` at module init; overwritten by `restorePersistentSession` via `setSession` | `alongside-notes.html` lines 1062, 1072; `setSession` at lines 1576-1580 |
| `noteUid` | envelope seed; else `createNoteUid()` from `loadNote` (legacy only) or `restorePersistentSession` (legacy only) | `alongside-notes.html` lines 1062, 1075, 1261, 3759 |
| `noteId`, `noteVersion` | envelope seed; otherwise null until the next save's response | `alongside-notes.html` lines 1077-1078 |
| `editorSeed` | `loadNote` (local HTML or `SEED`); may be replaced by `restoreWorkspaceForSession` via `setEditorHTML` | `alongside-notes.html` lines 1265, 3818 |
| `mode` | `alongside.mode` if it matches a `COOLDOWN` key | `alongside-notes.html` lines 1274-1275 |
| `memory` | `loadMemory` from `GET /api/memory` | `alongside-notes.html` line 3829, 3146-3161 |
| `docEpoch` | starts at 0; `setEditorHTML` (matched-DB case in restore) bumps it to 1 | `alongside-notes.html` lines 1076, 1156 |
| `workspaceRevision` | starts at 0; bumped by `setEditorHTML` and by every BN transaction | `alongside-notes.html` lines 1079, 1178, 1182, 3859, 3864 |
| `fontSize` | `alongside.fontsize` parsed value | `alongside-notes.html` lines 3825-3826 |
| Bubble geometry | `alongside.bubblePos` | `loadBubblePos` at `alongside-notes.html` lines 1288-1290 |

## Invariants and failure modes

- **Envelope is the boot authority.** Legacy keys (`alongside.note`, `alongside.session`) are mirrors only; a tab without an envelope cannot prove identity and gets a fresh UID (`alongside-notes.html` lines 1259-1262; `/openwiki/concepts/persistence.md` lines 104-107).
- **`editorSeed` is the editor's contract.** Whatever seed `loadNote`/`restoreWorkspaceForSession` left is what the island receives; subsequent edits write back through `setEditorHTML`'s `onReplaced` callback to keep `editorSeed` current (`alongside-notes.html` lines 3857-3860).
- **No auto-resolution on conflict.** `restoreWorkspaceForSession` always returns `false` on mismatch and surfaces a two-button prompt. The local HTML stays on screen until the user clicks "用数据库版本" — the default is *not* silently picking the DB version (`alongside-notes.html` lines 3790-3796, 3816).
- **Prompt emission is race-aware.** The 1500 ms `setTimeout` in `restoreWorkspaceForSession` and the post-`restoreHistory` check in `boot` share `state._conflictPending`; whichever fires first emits the prompt and clears the flag, the other returns early so the user sees exactly one prompt (`alongside-notes.html` lines 3799-3815, 3922-3936).
- **`upgradeLegacyMarkdown` is conservative.** It requires both a Markdown-shaped regex match *and* a `class=` attribute in the parsed output before replacing the seed (`alongside-notes.html` lines 1242-1250); a real HTML archive is never double-parsed.
- **`restoreHistory` does not double-log.** Every replayed row passes `skipLog:true` to `addUserMsg`/`addAIMsg`, and the bridge already truncates to the last 20 turns before the response leaves the bridge (`alongside-notes.html` lines 3907-3911; `alongside-bridge.js` lines 403-411).
- **Editor mount failures are non-fatal.** If `alongside-pm.js` fails to load or `createPMEditor` throws, the page falls back to `editorSeed`-as-data, the chat thread keeps working, and the conflict prompt can still fire from the deferred timer (`alongside-notes.html` lines 3883-3894, 3890-3894).
- **Bridge outage at boot is recoverable.** Both `restorePersistentSession` and `restoreWorkspaceForSession` are wrapped in `try/catch` that falls back to local state; the schema-2 envelope ensures the visible HTML survives even with the bridge unreachable (`alongside-notes.html` lines 3771-3774, 3821).
- **Conflict prompts do not pollute the message log.** Both prompt sites pass `skipLog:true` to `addAIMsg`, and `meta.kind === "tool_claim"`/`ok === false` rows are filtered out of `restoreHistory` so future refreshes don't replay the prompt as if it were a model message (`alongside-notes.html` lines 3802-3813, 3910-3912).

## See also

- `/openwiki/concepts/identity-and-snapshot.md` — `noteUid`, `version` CAS, schema-2 envelope, and `docEpoch` invalidation; this page assumes the envelope contract from there.
- `/openwiki/concepts/persistence.md` — full layout of `alongside.db`, `memory*.md`, and the `localStorage` envelope; the lines cited above for `persistCurrentWorkspace`, `readCurrentNoteEnvelope`, and the schema-2 reader are documented there.
- `/openwiki/concepts/contracts.md` — `__alongsidePM.contractVersion` rule and the capability-probe pattern that the editor-mount warning at boot follows.
- `/openwiki/workflows/save-and-cas.md` — how the envelope written by `flushBeforeUnload` becomes the boot authority for the next tab; covers the `saveChain` and `state.noteVersion` updates that the boot prompt's "用数据库版本" branch eventually relies on.
- `/openwiki/workflows/import-export-md.md` — the `upgradeLegacyMarkdown` / `mdToNoteHTMLSafe` chain is the same parser used by `loadMDFile`; documented in detail there.
- `/openwiki/architecture/editor-island.md` — how the React island mounts inside `#pmHost` and what `__alongsidePM.setEditorHTML` / `settle()` do once the script has loaded.
