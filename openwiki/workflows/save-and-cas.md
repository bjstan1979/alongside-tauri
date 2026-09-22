---
type: "Reference"
title: "Save: debounce, Single-flight Chain, Version CAS, Conflict Surfacing"
description: "End-to-end save pipeline: 5-second saveAll debounce, toolSaveNote's snapshot-at-enqueue plus saveChain single-flight queue, performSaveNote's POST /api/notes with note_uid + expected_version CAS, the bridge's WAL-mode compare-and-set on the notes table, the 409 → 保存冲突 path that aborts workspace switches and surfaces through three channels, beforeunload beacon-skip while savePending > 0, and the parallel POST /api/note-revisions piggyback writes that record user / agent / system revisions onto the new note_revisions ledger."
tags: [save, debounce, save-chain, single-flight, snapshot-at-enqueue, version-cas, expected-version, conflict-surfacing, savepending, beacon, beforeunload, note-revisions, revision-ledger, save-status, workspace-scope]
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-1fd26a428007e120f6a1d154
    resource: repo://alongside-core.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-d60a7d7013dfda2ca53618c6
    resource: repo://docs/regression-audit-fixes.js
  - id: openwiki-source-a9911d548e607986eb7584fe
    resource: repo://docs/regression-persistence.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# Save: debounce, Single-flight Chain, Version CAS, Conflict Surfacing

The save path is the single place where the in-browser document becomes durable, and it has to defend against three different concurrency hazards at once: rapid typing, concurrent debounced timers, and concurrent edits in another tab. This page traces that pipeline end-to-end and documents the eight host-side callers plus three bridge routes (`POST /api/notes`, `POST /api/note-revisions`, `GET /api/note-revisions`) that together enforce the invariant **"two writers on the same note never overwrite each other silently"**.

The pipeline is, in order:

```text
PM transaction (onTransaction, docChanged)
   → saveAll()                          // localStorage envelope + 5s debounce reset
   → setTimeout(..., 5000)              // dbSaveTimer
   → toolSaveNote(null, true)           // chart-guard + snapshot capture + enqueue
   → saveChain.then(run, run)           // single-flight Promise chain
   → performSaveNote(snapshot, silent)  // POST /api/notes with expected_version
   → bridge: SELECT … version; UPDATE … WHERE id=? AND user=? AND version=?
       └─ 200 { version: existing.version + 1 }  → state.noteVersion += 1
       └─ 409 { error: "note changed", version } → "保存冲突：…请先刷新并选择要保留的版本"
```

Two separate piggyback writes ride on this same lifecycle into the `note_revisions` ledger (`POST /api/note-revisions`): a per-keystroke user merger settles after 800 ms idle, every successful agent-tool call writes a revision on tool-batch completion, and every full document replacement (`setEditorHTML` settle, `commitWorkspace` after identity lands, `toolNewNote` after create + save) writes a system revision. These coexist with — and never through — the version-CAS path.

`toolLoadNote` and `toolNewNote` are the two callers that *preemptively* save before swapping the workspace; if that save returns a conflict or failure they refuse to switch and leave the screen untouched.

## Why every link in the chain exists

| Layer | Without it | Source |
|---|---|---|
| 5-second debounce in `saveAll` | Every keystroke produces an HTTP POST and an HTML re-serialisation | `repo://alongside-notes.html#L1772-L1791` |
| `saveChain` Promise queue | Two saves fire concurrently; both pass the same stale `expected_version` and the second always 409s against the first's bump | `repo://alongside-notes.html#L1589-L1591`, `#L5366-L5369` |
| Snapshot capture at enqueue | A slow save runs after a workspace switch; reading the live editor at that moment writes the *new* note's content into the *old* note's row | `repo://alongside-notes.html#L5359-L5364` |
| `workspaceScope`-based late-response filter | A late `200 OK` for an old UID rewrites `state.noteVersion` / `state.noteId` and the bridge's current-pointer row for the wrong note | `repo://alongside-core.js#L52-L67`, `repo://alongside-notes.html#L5314-L5315`, `#L5328-L5334` |
| Chart-block guard in `toolSaveNote` | A degraded or wrongly-serialised chart marker (`⊞ 图表 (` / `◆ Mermaid Diagram`) overwrites a good remote version with a bad local one | `repo://alongside-notes.html#L5348-L5357` |
| `note_uid + expected_version` CAS | Two tabs editing the same note race; last commit silently overwrites the first | `repo://alongside-bridge.js#L510-L556` |
| `state.activeAbort.abort("workspace switched")` | A model call started on note A continues streaming while the workspace is showing note B; its `edit_workspace` tool calls land in note B | `repo://alongside-notes.html#L5272`, `#L5411` |
| `flushBeforeUnload` skipping the beacon while `savePending > 0` | A 5-second debounced save and a `beforeunload` beacon both POST the same version; the beacon's stale version 409s against the just-finished save | `repo://alongside-notes.html#L1615-L1648` |
| `saveStatus` phase machine | A failed save looks identical to a successful one in the UI; the user cannot tell whether to retry | `repo://alongside-notes.html#L1589-L1603`, `#L5306-L5340` |
| `state.restoringRevision` early-out in `toolSaveNote` | A history-browser restore flushes a stale `toolSaveNote` and overwrites the freshly-restored document with the older live content | `repo://alongside-notes.html#L5345` |

The single-flight rule is the most load-bearing of these. `repo://alongside-notes.html#L1589-L1592` declares:

```js
let dbSaveTimer = null;
let saveChain = Promise.resolve();
let savePending = 0;
let saveStatus = {local:false, phase:'local', error:''};
```

and the comment at lines 1613-1614 makes the intent explicit:

> 关闭/刷新前总是先同步保存本地身份信封。若已有 CAS 保存排队/在途，则不再发一个同 version 的 beacon 与它竞速；最新可见稿由本地信封在下次启动时安全恢复。

## Entry points — every place a save can start

Eight callers trigger the pipeline; their `silent` flag and timer behaviour differ:

| Caller | Path | Timer? | `silent` | Notes |
|---|---|---|---|---|
| PM transaction (`onTransaction`, `docChanged`) | `repo://alongside-notes.html#L5628-L5649` | schedules `dbSaveTimer` + arms `userEditTimer` | n/a | `saveAll()` → debounce; `onPossibleUserEdit()` → 800 ms user-revision merge |
| `saveAll()` itself | `repo://alongside-notes.html#L1772-L1791` | 5 s `setTimeout` | n/a | Persists `localStorage` envelope + mode + resets debounce; shows conflict toast on 409 |
| `applyProposal()` (agent edit applied) | `repo://alongside-notes.html#L2297-L2303` | calls `saveAll()` then bypasses — `await toolSaveNote(null, true)` | `silent=true` | The applied branch deliberately does *not* wait 5 s, otherwise the rolled-back draft is overwritten by an in-flight debounced save. The `agent` revision itself is written by `confirmProposal("applied")` at `L2314-L2316` |
| `undoProposal()` (agent edit withdrawn) | `repo://alongside-notes.html#L2327-L2338` | calls `saveAll()` then bypasses — `await toolSaveNote(null, true)` | `silent=true` | Companion to `applyProposal`; the proposal already wrote an `edit_workspace` agent revision at apply-time, this rolls the document back and persists |
| `undoWorkspaceChange()` | `repo://alongside-notes.html#L3276-L3288` | calls `saveAll()` then bypasses — `await toolSaveNote(null, true)` | `silent=true` | Same immediate-flush reason as the proposal paths; pre-empts the 5 s window because the user explicitly rolled back |
| `save_note` model tool | `repo://alongside-notes.html#L3821-L3829` | bypass — calls `toolSaveNote(null)` (no silent flag) | `silent` omitted → toast on success | Result string is the model's success/failure channel; deliberately does *not* write a revision |
| `toolLoadNote(noteUid)` | `repo://alongside-notes.html#L5264-L5304` | bypass — calls `toolSaveNote(null, true)` after clearing `dbSaveTimer` | `silent=true` | Save must succeed before the screen swaps; conflict aborts the load |
| `toolNewNote(title)` | `repo://alongside-notes.html#L5408-L5458` | bypass — calls `toolSaveNote(null, true)` twice (pre-save + post-create) | `silent=true` | Same refusal-on-failure semantics as load |

The PM transaction path is the only one that goes through the 5-second debounce; everything else is an immediate, in-order enqueue on `saveChain`.

`toolSaveNote` has one early-return outside this matrix — `repo://alongside-notes.html#L5345`:

```js
if(state.restoringRevision) return Promise.resolve("保存暂停：正在恢复历史版本。");
```

The history browser sets `state.restoringRevision = true` while it replaces the workspace with an older snapshot (`#L4836`). Allowing the queued `toolSaveNote` to run during that window would overwrite the restored document with whatever the editor happens to be showing mid-swap, so the call is short-circuited with a friendly summary string. The same flag is checked by `flushBeforeUnload` (`#L1622`), `toolLoadNote` (`#L5265`), and `toolNewNote` (`#L5410`).

## Stage 1 — `saveAll()` and the 5-second debounce

`saveAll()` (`repo://alongside-notes.html#L1772-L1791`) does four things on every call:

1. Calls `persistCurrentWorkspace()` to write the schema-3 envelope (`{schema:3, noteUid, id, session, version, html, md, document, updatedAt}`) into `localStorage.alongside.current_note.v2` plus the legacy mirrors (`alongside.note`, `alongside.session`). This step is synchronous, free of network, and is what keeps the next tab safe even if the bridge is unreachable.
2. Persists the companion mode (`alongside.mode`).
3. Promotes `saveStatus.phase` to `'local'` (unless it is already `'conflict'` — a 409 must stay visible until the user resolves it).
4. Resets `dbSaveTimer` and schedules a single `toolSaveNote(null, true)` five seconds later, *capturing a `workspaceScope` snapshot first* so a switched workspace by the time the timer fires means the save is skipped entirely.

The `clearTimeout(dbSaveTimer)` at line 1780 means the timer is *coalescing*: rapid typing within a 5-second window produces exactly one eventual `toolSaveNote` call. The PM transaction handler at lines 5628-5649 (`onTransaction`) calls `saveAll()` after every `tr.docChanged`, so the debounce window is real and the bridge is hit at most once per five seconds of continuous typing.

The comment at lines 1778-1779 names the design intent: "数据库自动保存（防抖 5 秒）：笔记与当前会话的对话一一对应，保证 AI 随时能搜到用户写过的任何内容".

`showToast` is the conflict-surface channel — when the wrapped `toolSaveNote` returns a string starting with `保存冲突`, lines 1785-1788 show the conflict toast and log the error:

```js
toolSaveNote(null, true).then(result => {
  if(/^保存冲突/.test(result)){
    showToast("自动保存冲突：另一窗口已更新，请刷新处理");
    dlogErr("autosave", result);
  }
});
```

`saveAll` also kicks the user-revision merger: line 5642 calls `onPossibleUserEdit()` which arms `userEditTimer` (`repo://alongside-notes.html#L2444-L2460`); that fires `flushPendingUserRevision()` after 800 ms idle and writes a `user` revision into the same lifecycle. The two timers are independent — the 5 s save is the bridge write, the 800 ms user-edit merge is the ledger write.

## Stage 2 — `toolSaveNote()` snapshot capture, chart guard, and single-flight enqueue

`toolSaveNote(_ignoredTitle, silent)` (`repo://alongside-notes.html#L5344-L5371`) is the single funnel that converts *any* save intent into a queued CAS request. Five behaviours matter:

```js
function toolSaveNote(_ignoredTitle, silent){
  if(state.restoringRevision) return Promise.resolve("保存暂停：正在恢复历史版本。");
  if(state.persistenceBlocked) return Promise.resolve('保存失败：' + state.persistenceBlocked);
  if(state.workspaceConflict) return Promise.resolve('保存冲突：请先在对话中选择保留本地草稿或使用数据库版本。');
  if(!state.noteUid) state.noteUid = createNoteUid();
  const saveHtml = workspaceHTML();
  /* 图表块损坏拦截："⊞ 图表 (" 与 "◆ Mermaid Diagram" 是 React 部件的界面文案，
     健康文档的 docToHTML 只含结构化 pre，绝不含这些串；它们出现在文档文本里
     意味着自定义块已被退化序列化/意外破坏（实测事故 2026-09-22 00:12）。
     拦下保存，等用户撤销/恢复，避免坏版本覆盖库中好版本。 */
  if(/⊞ 图表 \(|◆ Mermaid Diagram/.test(saveHtml)){
    const msg = "保存失败：检测到图表块已被破坏成界面文字，已拦截本次保存；请 Ctrl+Z 撤销或重新加载笔记恢复。";
    showToast(msg);
    dlogErr("save_guard", msg + " html开头=" + saveHtml.slice(0, 200));
    setSavePhase('error', msg);
    return Promise.resolve(msg);
  }
  const snapshot = {
    noteUid:state.noteUid, id:state.noteId, version:state.noteVersion, session:state.session,
    title:deriveNoteName().replace(/ · 草稿$/, ""), md:noteToMarkdown(), html:saveHtml,
    document:workspaceDocument(), scope:workspaceScope.capture({document:false})
  };
  persistCurrentWorkspace(snapshot.html, snapshot.md, snapshot.document);
  setSavePhase('syncing');
  const run = () => performSaveNote(snapshot, silent);
  savePending++;
  const next = saveChain.then(run, run).finally(() => { savePending = Math.max(0, savePending - 1); });
  saveChain = next.catch(() => {});
  return next;
}
```

1. **Restoring-revision short-circuit (L5345)**. If the history browser is mid-replace, the save is intercepted with an early return so the queued CAS cannot overwrite the freshly-restored document.
2. **Persistence-blocked short-circuit (L5346)**. If `restoreWorkspaceForSession` could not parse the stored `content_json` it sets `state.persistenceBlocked` to a human-readable reason (`#L5526`); every subsequent `toolSaveNote` short-circuits with that reason until the user reloads. `flushBeforeUnload` mirrors the gate (`#L1621`) so the beacon cannot smuggle a malformed document into the database.
3. **Workspace-conflict short-circuit (L5347)**. If the boot/restore comparison detected a database-vs-local divergence the user has not yet resolved, `state.workspaceConflict` is true (`#L5550`); every `toolSaveNote` is intercepted so the divergent local draft cannot silently win the CAS race before the user chooses.
4. **Chart-block guard (L5349-L5357)**. If the freshly serialised HTML contains the React-component chrome `⊞ 图表 (` or `◆ Mermaid Diagram`, the save is intercepted with an early return — the user sees the `检测到图表块已被破坏成界面文字` toast, the error is logged via `dlogErr("save_guard", …)`, `saveStatus` flips to `'error'`, and the chain is *never* enqueued. The invariant is "never let a degraded local snapshot overwrite a good remote one". When the guard trips, `savePending` is not incremented, so `flushBeforeUnload` will still see `0` if no other saves are pending.
3. **Snapshot at enqueue, not at run (L5359-L5364)**. The full `{noteUid, id, version, session, title, md, html, document, scope}` is captured at the moment the caller calls `toolSaveNote`. The `scope` field is a frozen `workspaceScope` handle whose `current()` check later detects that the workspace has moved on (`AlongsideCore.createWorkspaceScope` at `repo://alongside-core.js#L52-L67`). The `deriveNoteName().replace(/ · 草稿$/, "")` keeps a `· 草稿` suffix from leaking into the persisted title.
4. **Synchronous envelope write (L5364)**. `persistCurrentWorkspace(snapshot.html, snapshot.md, snapshot.document)` always runs before the chain callback, so the local envelope is up to date the instant the call returns, even before the CAS attempt. The status flips to `'syncing'` immediately so the indicator reflects the in-flight state.
5. **Single-flight serialisation (L5366-L5369)**. `saveChain.then(run, run).finally(...)` chains the next `performSaveNote` behind *every* prior call (both resolution and rejection paths), increments `savePending` before queuing, and decrements it in `finally`. The `saveChain = next.catch(() => {})` rebinding swallows any rejection so a single failure cannot poison subsequent saves; `savePending` is what `flushBeforeUnload` reads to know whether a save is in flight.

The `.then(run, run)` shape — passing `run` for both fulfilment and rejection handlers — is what enforces "next save runs even if the previous one errored", i.e. the chain is not aborted by a transient failure.

## Stage 3 — `performSaveNote()` and the CAS request

`performSaveNote(snapshot, silent)` (`repo://alongside-notes.html#L5306-L5342`) is the actual HTTP layer. It opens with the `saveStatus` state machine (lines 5307-5311):

```js
if(snapshot.scope.current()) setSavePhase('syncing');
const fail = (message, phase = 'error') => {
  if(snapshot.scope.current()) setSavePhase(phase, message);
  return message;
};
```

The `scope.current()` gate is everywhere: every UI status update is suppressed once the workspace has moved on, so a late response can neither flip `saveStatus` to `'syncing'` nor write the error message. The interesting CAS logic is the version-recovery step (lines 5313-5315):

```js
const expectedVersion = snapshot.scope.current() ? state.noteVersion : snapshot.version;
const id = snapshot.scope.current() ? state.noteId : snapshot.id;
```

This is the *late-response safety*. If a queued save is finally running, but the user has since switched to a different note, the caller's snapshot still carries the *old* `noteUid` and the captured `scope.current()` is `false`. We want the bridge to receive the version the snapshot was taken against, not the current `state.noteVersion` (which now belongs to a different note). So we re-read from `state` only when the scope is still current, and otherwise use the snapshot's frozen values.

The `scope`-based identity guard on the response side (lines 5328-5335) closes the symmetric race:

```js
if(snapshot.scope.current()){
  apiFetch("/api/session", { method:"POST", ... }).catch(() => {});
  state.noteId = data.id;
  state.noteVersion = data.version;
  persistCurrentWorkspace();
  setSavePhase(AlongsideCore.equal(workspaceDocument(), snapshot.document) ? 'synced' : 'local');
}
```

A late `200 OK` response for an old UID must **never** overwrite the current workspace's identity, the bridge's current-pointer row, or the sync status. If the snapshot's scope is still current, it's safe to update and the phase is set to `'synced'` only when the live document still matches what was sent (so a `NEWER LOCAL DRAFT` typed during the round-trip leaves the indicator at `'local'`, not `'synced'`). When `scope.current()` is `false`, the response is discarded and the local state stays intact.

Conflict handling (line 5324) translates the bridge's `409` into the host's `保存冲突` prefix and the `'conflict'` phase:

```text
HTTP 409 → "保存冲突：note_uid=… 已在另一个窗口更新，请先刷新并选择要保留的版本。"  →  setSavePhase('conflict')
HTTP !200 → "保存失败：HTTP {status}"                                              →  setSavePhase('error')
catch (e) → "保存失败：{message}\n（桥接服务可能没在运行）"                          →  setSavePhase('error')
```

The `silent` flag controls whether a toast appears on success (line 5336). When `silent=true` (debounced auto-save, undo, load, new), no success toast; only a conflict triggers the autosave conflict toast in `saveAll`. When `silent` is omitted (the `save_note` model tool at lines 3821-3829), success does toast and the tool's `ok` is computed from the same `/^保存(?:失败|冲突)/.test(summary)` regex.

The `dlogRes("save_note", …)` log line at 5337 records both the save mode ("新建" vs "更新") and the UID plus title, so a save trace is recoverable from the bridge `events` table.

## Stage 4 — the bridge's `POST /api/notes` CAS contract

The bridge route at `repo://alongside-bridge.js#L510-L556` is the actual compare-and-set. Identity lookup is strict:

```js
let existing = requestedUid
  ? db.prepare("SELECT id, note_uid, version, content_json FROM notes WHERE note_uid=? AND user=?").get(requestedUid, USER)
  : (b.id ? db.prepare("SELECT id, note_uid, version, content_json FROM notes WHERE id=? AND user=?").get(Number(b.id), USER) : null);
```

`note_uid` is preferred; `id` is the legacy fallback. Title and session are never part of identity. The lookup rejects an `id`/`note_uid` mismatch (line 533), 404s a lookup by `id` that returns nothing (line 534), and 409s the four failure modes that follow.

The actual CAS update is at lines 542-545:

```js
const r = db.prepare(`UPDATE notes SET session=?, title=?, content_md=?, content_html=?, content_json=?, words=?,
  version=version+1, updated_at=datetime('now','localtime') WHERE id=? AND user=? AND version=?`)
  .run(session, title, contentMd, contentHtml, contentJson, words, existing.id, USER, existing.version);
if(!r.changes) return json(res, 409, { error:"note changed", id:existing.id, note_uid:existing.note_uid });
```

The `version=version+1` increment and the `WHERE version=?` clause are atomic in SQLite's WAL mode — there is no read-modify-write window where a concurrent writer can sneak between the `SELECT` and the `UPDATE`. If the `UPDATE` affects zero rows (because another tab bumped `version` in between), the response is `409 { error:"note changed" }` without a fresh `version` field (line 545); the host is expected to fall back to the version from the read phase or to re-read.

The 409 branches each return enough context that the caller can retry without a separate read:

| Branch | Status | Body |
|---|---|---|
| `note_uid` matches, `expected_version` missing | `409` | `{ error: "expected_version required for existing note", id, note_uid, version }` |
| `note_uid` matches, `expected_version` mismatched | `409` | `{ error: "note changed", id, note_uid, version }` |
| `note_uid` matches, CAS `UPDATE` affected zero rows | `409` | `{ error: "note changed", id, note_uid }` (no `version`) |
| `note_uid` not present in DB but exists in another user's row | `409` | `{ error: "note_uid already exists" }` |
| First-time insert with no `note_uid` | `200` | `{ ok:true, id, note_uid: <fresh>, version: 1, updated:false }` |
| Successful CAS update | `200` | `{ ok:true, id, note_uid, version: existing.version + 1, updated:true }` |

The title-rejection at line 513 caps `title` to 300 characters; the UID regex `/^n-\d{8}-\d{6}-[a-f0-9]{8}$/` (line 525) and the `expected_version` integer check (lines 522-523) reject malformed payloads with `400` before any SQL runs.

The structured-document check at lines 536-537 enforces the schema upgrade: once a note has `content_json` stored, any subsequent save that fails to provide `content_json` is rejected with `409 { error: "structured document required; refresh the editor before saving" }`. This is what stops an old client from downgrading a structured note to plain Markdown.

The first-time insert path (lines 548-555) refuses to overwrite: if the requested UID already exists in *any* user's row, the bridge returns `409 { error:"note_uid already exists" }` rather than silently colliding. Fresh UIDs are generated by `noteUid()` (`repo://alongside-bridge.js#L27-L34`) and the loop `while(db.prepare("SELECT 1 FROM notes WHERE note_uid=?").get(uid)) uid = noteUid();` (line 551) regenerates on collision.

## Stage 5 — conflict surfacing

Three layers surface conflicts to the user and to the model:

1. **Auto-save toast** in `saveAll` (`repo://alongside-notes.html#L1784-L1789`). When the debounced `toolSaveNote` returns `保存冲突…`, the user sees `自动保存冲突：另一窗口已更新，请刷新处理` plus a `dlogErr("autosave", …)` line. The status indicator in `#autosave` stays at `'conflict'` until the user takes action (the `saveAll` line 1776 explicitly does not demote `'conflict'`). No further debounced retries are scheduled — the timer is reset only when the user types again.
2. **Result-string prefix** returned to callers. `toolLoadNote` (`#L5288`) and `toolNewNote` (`#L5420`) refuse to proceed when the prefix matches `/^(保存失败|保存冲突)/`. The load returns `"…\n当前笔记仍保留在工作区，未切换。"`; the new returns `"…\n当前草稿没有被覆盖；请处理保存问题后重试新建。"` The conflict path is therefore a hard gate — the screen and the workspace identity are preserved.
3. **Tool-level `ok:false`**. The `save_note` tool entry (`#L3821-L3829`) sets `ok:!/^保存(?:失败|冲突)/.test(summary)`. A model that calls `save_note` and gets `保存冲突…` will see `ok=false` in the tool output, and the round continues with that error as the only signal — there is no silent overwrite and no retry loop.

The model cannot rewrite the title from a `save_note` argument — `toolSaveNote`'s first parameter is `_ignoredTitle`, and `deriveNoteName().replace(/ · 草稿$/, "")` always reads from the live editor's title block (`#L5361`). `docs/regression-audit-fixes.js:283-289` asserts this directly: it calls `toolSaveNote("模型伪造标题", true)` and checks that the persisted title matches the visible title.

## Stage 6 — `toolLoadNote` and `toolNewNote` abort the active stream before swapping

Switching to a different note or creating a fresh one is destructive: the new identity replaces the old in `state.noteUid / noteId / noteVersion / session`, and any in-flight model call that started under the old identity will keep streaming tool results that target the *old* note's block IDs. Both paths therefore do three things in the same order:

1. **Refuse if a switch is already in flight.** Both `toolLoadNote` (`#L5265`) and `toolNewNote` (`#L5409`) return an error string immediately if `state.switchingWorkspace` or `state.restoringRevision` is true — otherwise an overlapping load/new could overwrite each other's scope capture.
2. **Capture a `workspaceScope` handle** (`#L5266`, `#L5410`). Every subsequent `await` re-checks `scope.current()` before mutating identity, so a faster concurrent caller does not leave a half-applied switch.
3. **Abort the active model request:**
   - `toolLoadNote`: `repo://alongside-notes.html#L5272` — `state.activeAbort.abort("workspace switched")`
   - `toolNewNote`: `repo://alongside-notes.html#L5411` — same call, same reason
4. **Clear any pending debounce:** `clearTimeout(dbSaveTimer)` (`#L5284`, `#L5417`)
5. **Persist the current note immediately via `toolSaveNote(null, true)`:**
   - `toolLoadNote` at `#L5286` — only after the `POST /api/notes/get` lookup has succeeded, so the target note is already known
   - `toolNewNote` at `#L5418` — pre-create, so the in-progress draft is durable before the new identity is allocated

The `state.activeAbort` AbortController is set by `callRealAPI` at `#L4139` and cleared in `releaseRequest` (`#L4142`). The PM transaction handler also aborts on edit (`#L5633-L5636`), so the abort signal is shared between "user typed" and "user switched".

If the pre-save returns `保存冲突` or `保存失败`, the switch is refused *before* any identity mutation:

```js
// toolLoadNote: lines 5287-5288
const saveResult = await toolSaveNote(null, true);
if(!scope.current() || !draft.current()) return '加载已取消：保存期间工作区发生变化，请重试。';
if(/^(保存失败|保存冲突)/.test(saveResult)) return saveResult + "\n当前笔记仍保留在工作区，未切换。";

// toolNewNote: lines 5419-5420
const saveResult = await toolSaveNote(null, true);
if(!scope.current()) return '新建已取消：保存期间工作区已变化，请重试。';
if(/^(保存失败|保存冲突)/.test(saveResult)) return saveResult + "\n当前草稿没有被覆盖；请处理保存问题后重试新建。";
```

`toolLoadNote` has an additional no-op short-circuit (`#L5270-L5271`): if the caller already has the target UID on screen, the swap is skipped entirely so a model-side "reload the current note" never discards an unsaved draft just to fetch the same row back.

`toolNewNote` has a second save after the new workspace is committed — `toolSaveNote(null, true)` at `#L5442` — so the fresh UID hits the database with `version: 1` before the function returns. That way the next continuation turn can see the new note's UID in `state` *and* in the database. The same `/^保存失败|保存冲突/` check guards this initial save (line 5443-5444), but the local envelope is still durable (`persistCurrentWorkspace` runs synchronously in `toolSaveNote`).

If `commitWorkspace` itself fails — i.e. the editor cannot render the new HTML — `toolNewNote` rolls back the bridge session pointer to the previous identity (`#L5435`), preserving the "destructive navigation is gated by both save and render" invariant.

## Stage 7 — `flushBeforeUnload` and the beacon / sync-XHR fallback

`flushBeforeUnload()` (`repo://alongside-notes.html#L1615-L1648`) is bound to `window.addEventListener("beforeunload", flushBeforeUnload)` at line 1649. Its job is to make sure the latest visible HTML lands in `localStorage` *and*, when possible, in the database before the tab closes:

```js
function flushBeforeUnload(){
  try{
    if(!window.pmView || state.systemReplacing || state.switchingWorkspace) return false;
    clearTimeout(dbSaveTimer);
    const html = workspaceHTML();
    persistCurrentWorkspace(html);
    if(saveStatus.phase === 'conflict') return false;
    if(state.restoringRevision) return false;
    if(savePending > 0) return false;
    if(!state.noteUid) state.noteUid = createNoteUid();
    const payload = JSON.stringify({ ... });
    if(navigator.sendBeacon){
      navigator.sendBeacon(BRIDGE_URL + "/api/notes" + tokenQuery(),
        new Blob([payload], { type: "application/json" }));
    } else {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", BRIDGE_URL + "/api/notes", false);   // 同步
      ...
      xhr.send(payload);
    }
    return true;
  }catch(e){ return false; }
}
```

Five gates must all be open for the beacon to fire:

1. **Editor is alive** (`!window.pmView`) — there is no workspace to flush.
2. **Not mid-replace or mid-switch** (`!state.systemReplacing && !state.switchingWorkspace`) — these are windows where the editor's HTML and the in-memory state are guaranteed to be temporarily inconsistent; firing a beacon then would snapshot a transient.
3. **`persistCurrentWorkspace(html)` always runs first.** Even if every later gate is closed, the schema-3 envelope is fresh; the next tab's `restoreWorkspaceForSession` will see the same content as this tab.
4. **Status phase is not `'conflict'`** — a 409 already on screen means the user's previous attempt lost; firing a beacon with the same `expected_version` would just bounce another 409. Skipping the network preserves the visible conflict and lets the local envelope drive the next boot.
5. **`state.restoringRevision` is false** — history restoration is asynchronous and the current editor content is mid-swap; firing a beacon would snapshot the wrong frame.
6. **`savePending === 0`** — a CAS save is already enqueued behind `state.noteVersion` on the chain and will land *first*; the beacon's payload would carry the same `expected_version` and therefore 409 against the just-finished save's bump. Returning `false` early avoids the race.

If all gates pass, `sendBeacon` (preferred) or a synchronous `XMLHttpRequest` is used. `sendBeacon` cannot set `X-Alongside-Token`, so the token falls back to the `?token=` query parameter via `tokenQuery()` (`#L2298`); the XHR branch sets the header directly.

The comment at lines 1613-1614 is the rule: *"关闭/刷新前总是先同步保存本地身份信封。若已有 CAS 保存排队/在途，则不再发一个同 version 的 beacon 与它竞速；最新可见稿由本地信封在下次启动时安全恢复。"* — the local envelope is the recovery path, so a missed beacon is recoverable; a racing beacon is not.

The `'conflict'` gate is what `docs/regression-persistence.js:106-110` exercises: it pins `saveStatus.phase` to `'conflict'` with a 409 stub, calls `flushBeforeUnload()`, and asserts the beacon is not sent (`{sent: false}`). Without that gate, the beacon would silently overwrite the database with a draft the user has already been told is stale.

## Stage 8 — Revision-ledger piggyback writes

The CAS save protects *the row*. A second write pipeline records *who changed what* into the `note_revisions` ledger (`POST /api/note-revisions`). The two pipelines never share a chain (`saveChain` vs `revisionChain` at `repo://alongside-notes.html#L2341`), never share a serialisation rule (`content_html` snapshot vs `content_md` + `content_json` + `blocks_json` snapshot), and never share a transport field, but they consume the same lifecycle events. Three piggyback sites write a revision per save intent; two more are system-driven:

| Site | Trigger | Origin | Frozen-at | Source |
|---|---|---|---|---|
| User keystroke settle | `onPossibleUserEdit()` debounced by `userEditTimer` (800 ms idle); `flushPendingUserRevision` flushes immediately on switch | `user` | at enqueue (`userEditCtx` carries `note_uid` + `content_md` + `document` so a fast workspace switch cannot bleed B's content into A's ledger) | `repo://alongside-notes.html#L2444-L2460` |
| Agent tool batch | `executeToolCall` returns `result.ok !== false` for tools in `DOC_TOOLS` (`edit_workspace`/`set_title`/`insert_image`); review-mode `edit_workspace` is excluded — the proposal apply path writes the revision at apply-time instead | `agent` (turn_id + request_id + tool_name bound) | at enqueue (md + sig frozen by `writeRevision`'s own capture) | `repo://alongside-notes.html#L2797`, `#L2808-L2829` |
| Full document replacement | `setEditorHTMLInner`'s `doRev` closure fires when `ok && state.booted && !state.switchingWorkspace` after the BN replacement settles | `system` | at replacement time (summary holds the `reason`: "加载笔记"/"新建"/"撤销"/"恢复到修订#N"/"冲突切换") | `repo://alongside-notes.html#L1669-L1703` |
| Workspace commit system rev | `commitWorkspace` after identity lands, **only when `state.noteId != null`** (brand-new notes fall through to `toolNewNote`'s revision); `note.skipRevision` is honoured to suppress the write when the loader is replaying a restore | `system` | at commit time (summary = `note.reason \|\| "切换笔记"`) | `repo://alongside-notes.html#L1705-L1739`, specifically `#L1728-L1733` |
| Brand-new note system rev | `toolNewNote` after the post-create `toolSaveNote` returns ok — the row only exists from this point, so any earlier write would be rejected by the bridge's anti-orphan check | `system` | at create time (summary = "新建笔记《title》") | `repo://alongside-notes.html#L5447` |
| Proposal-apply agent rev | `confirmProposal("applied")` writes the agent revision bound to the proposal's turn/request — the actual `edit_workspace` tool call did **not** write a revision because `proposalModeOn()` excluded it from `executeToolCall`'s post-write hook | `agent` | at apply time (summary = first line of the proposal, ≤110 chars) | `repo://alongside-notes.html#L2304-L2321`, specifically `#L2313-L2316` |

The bridge's `POST /api/note-revisions` (`repo://alongside-bridge.js#L630-L673`) enforces three guarantees that a host-side bug could not:

- **Anti-orphan check (L637-L638)**. The `note_uid` must already exist in `notes` for the current user; otherwise the write is rejected with `404 { error: "笔记不存在，修订不入账（防孤儿账目）" }`. This is why `toolNewNote` writes its `system` revision only after `toolSaveNote` has succeeded (line 5447 must follow line 5442), and why `commitWorkspace` skips its system rev for a brand-new note (the row was created by `toolNewNote`'s post-save, not yet at the time `commitWorkspace` ran).
- **Content dedup (L642-L644)**. If the incoming `content_md` is byte-identical to the latest revision for the same note (and the decoded `content_json` matches via `DocumentCodec.equal`), the write is short-circuited: `200 { ok:true, skipped:true, seq: last.seq, revision_seq: last.seq }`. This protects the ledger from no-op chains ("same content twice") that would otherwise consume the seq budget.
- **Cap trim (L668-L670)**. Each note keeps at most 500 revisions; rows beyond the cap are deleted by `seq` range.

The host-side `writeRevision` (`repo://alongside-notes.html#L2343-L2387`) is structured to mirror the CAS save: a `workspaceScope` capture at enqueue freezes `noteUid`, `session`, and the workspace identity; the markdown snapshot is taken synchronously inside the function before any `await`; and stale-UID responses are detected (`if(scope.current() && state.noteUid === uid)`) so a delayed response from another note can never pollute the current note's microstate (`revisionSeq`, `lastBlocks`, `unreadBlockEvents`). The same shape — single-flight `revisionChain`, snapshot-at-enqueue, late-response filter via `workspaceScope` — applies.

Two intentional non-writes:

- The auto-save `dbSaveTimer` (`saveAll` line 1782) does **not** trigger a revision. The 5-second CAS path is about durability of the row; ledger writes happen at the more meaningful "user paused" 800 ms cadence.
- The `save_note` model tool (line 3826) does **not** trigger a revision either — it is a confirmation, not a content-changing event. Tool writes that do belong in the ledger are caught earlier by `executeToolCall`'s `DOC_TOOLS` set, which writes the revision immediately after the tool returns ok; the `save_note` itself is silent on the ledger side.

## End-to-end sequence

```mermaid
sequenceDiagram
  participant U as User
  participant PM as Editor (PM / BlockNote)
  participant H as Host (alongside-notes.html)
  participant Q as saveChain<br/>(Promise queue)
  participant R as revisionChain<br/>(Promise queue)
  participant B as Bridge
  participant DB as SQLite

  Note over U,PM: typing
  PM->>H: onTransaction(docChanged=true)
  H->>H: saveAll()
  H->>H: persistCurrentWorkspace() // localStorage envelope
  H->>H: clearTimeout(dbSaveTimer)
  H-->>H: setTimeout(toolSaveNote, 5000)
  H->>H: arm userEditTimer(800ms)

  Note over H: 800 ms idle
  H->>R: userEditTimer -> writeRevision({origin:"user", noteUid, contentMd})
  R->>B: POST /api/note-revisions {note_uid, origin:"user", content_md, blocks}
  B->>DB: INSERT note_revisions (..., seq=lastSeq+1)

  Note over H: 5 s later (or sooner for undo / save_note / new / load)
  H->>H: toolSaveNote(null, silent)
  alt restoringRevision flag set
    H-->>H: return "保存暂停：正在恢复历史版本。"
  else chart markers in HTML
    H-->>U: showToast("检测到图表块已被破坏成界面文字…")
    H->>H: setSavePhase('error', msg)
    H-->>H: return msg // early-out, no chain enqueue
  else
    H->>H: snapshot = {noteUid, id, version, session, title, md, html, document, scope}
    H->>H: persistCurrentWorkspace(snapshot.html, snapshot.md, snapshot.document)
    H->>H: setSavePhase('syncing')
    H->>Q: saveChain.then(run, run).finally(savePending--)
    Note over Q: queue serialized; one save at a time
    Q->>H: performSaveNote(snapshot, silent)
    H->>H: expectedVersion = snapshot.scope.current() ? state.noteVersion : snapshot.version
    H->>B: POST /api/notes {note_uid, expected_version, content_md, content_html, content_json, ...}
    B->>DB: SELECT id, note_uid, version, content_json FROM notes WHERE note_uid=? AND user=?
    B->>DB: UPDATE notes SET ..., version=version+1 WHERE id=? AND user=? AND version=?
    alt rows changed = 1
      DB-->>B: 1 row
      B-->>H: 200 {version: existing.version + 1, updated:true}
      alt snapshot.scope.current()
        H->>H: state.noteVersion = data.version; persistCurrentWorkspace()
        H->>H: setSavePhase(AlongsideCore.equal(doc, snapshot.document) ? 'synced' : 'local')
      else scope already stale
        H-->>H: discard response; state untouched
      end
    else rows changed = 0
      DB-->>B: 0 rows
      B-->>H: 409 {error:"note changed", version}
      H-->>H: result = "保存冲突：note_uid=… 已在另一个窗口更新，请先刷新并选择要保留的版本。"
      alt snapshot.scope.current()
        H->>H: setSavePhase('conflict', result)
      end
      alt caller was saveAll
        H->>U: showToast("自动保存冲突：另一窗口已更新，请刷新处理")
      else caller was toolLoadNote / toolNewNote
        H-->>H: return saveResult — switch refused, screen preserved
      else caller was save_note model tool
        H-->>U: tool summary begins with 保存冲突 — model sees ok:false
      end
    end
  end

  Note over U,H: workspace switch
  U->>H: toolLoadNote(uid) / toolNewNote(title)
  alt noteUid === state.noteUid (toolLoadNote)
    H-->>H: return "已加载到当前可见工作区"
  else
    H->>H: state.activeAbort.abort("workspace switched")
    H->>H: clearTimeout(dbSaveTimer)
    H->>H: flushPendingUserRevision() // freeze last user-edit tail before the swap
    H->>H: await toolSaveNote(null, true)
    alt save conflict, failure, or scope stale
      H-->>U: refusal string; identity unchanged; screen unchanged
    else save OK
      H->>H: commitWorkspace(...)
      alt state.noteId != null and !note.skipRevision
        H->>R: writeRevision({origin:"system", summary:"切换笔记"})
      end
      R->>B: POST /api/note-revisions {origin:"system"}
      B->>DB: INSERT note_revisions (origin=system, ...)
      H->>H: persistCurrentWorkspace()
    end
  end

  Note over H: brand-new note (toolNewNote path only)
  H->>H: toolSaveNote(null, true)   // post-create, version=1
  H->>H: refreshRevisionSeq()        // sync microstate N
  H->>R: writeRevision({origin:"system", summary:"新建笔记…"})
  R->>B: POST /api/note-revisions
  H-->>U: new note UID persisted + ledger has its first row

  Note over H: applyProposal / undoProposal / undoWorkspaceChange
  H->>H: saveAll() // reset 5s debounce, refresh envelope
  H->>H: await toolSaveNote(null, true) // immediate flush
  alt applyProposal && reason==="applied"
    H->>R: writeRevision({origin:"agent", tool_name:"edit_workspace", turn_id, request_id})
  end

  Note over U,H: tab close
  U->>H: beforeunload
  H->>H: !pmView || systemReplacing || switchingWorkspace → return false
  H->>H: persistCurrentWorkspace(html) // always
  H->>H: saveStatus.phase === 'conflict' → return false
  H->>H: state.restoringRevision → return false
  H->>H: savePending > 0 → return false
  H->>B: sendBeacon / sync XHR POST /api/notes
```

## Invariants and failure modes

- **Single-flight `saveChain`** — `saveChain.then(run, run).finally(...)` (`repo://alongside-notes.html#L5366-L5369`) means at most one `performSaveNote` is on the wire per tab. Concurrent `toolSaveNote` calls would race against `expected_version` and produce spurious 409s.
- **`expected_version` monotonicity** — every successful save returns `existing.version + 1`; the bridge's `UPDATE … WHERE id=? AND user=? AND version=?` (`repo://alongside-bridge.js#L542-L544`) bumps only when the version still matches. Stale-scope responses cannot rewrite `state.noteVersion` or the bridge's current-pointer row (`#L5328-L5335`).
- **Snapshot is taken at call time** — `toolSaveNote` captures `{noteUid, id, version, session, title, md, html, document, scope}` synchronously (`#L5359-L5364`). A slow save that finally runs after a workspace switch will still write the *old* note's content into the *old* note's row, and its response will be filtered by `snapshot.scope.current()`.
- **`workspaceScope` late-response filter** — `AlongsideCore.createWorkspaceScope` (`repo://alongside-core.js#L52-L67`) freezes `noteUid + session + docEpoch + workspaceGeneration` at capture; `current()` re-reads state on every call and returns `false` the moment any of those drift. This catches both a UID mismatch (workspace switched) and a within-UID edit (user kept typing), without the simpler `state.noteUid === snapshot.noteUid` check leaking a same-UID but stale-docEpoch response.
- **Chart-block guard never enqueues** — the regex on `⊞ 图表 (` / `◆ Mermaid Diagram` at `L5352` returns a `Promise.resolve(msg)` *before* `saveChain.then` is touched, flips `saveStatus` to `'error'`, so a degraded local snapshot cannot poison the ledger either; `savePending` stays at zero so `flushBeforeUnload` will not skip a genuinely-pending save that follows.
- **Restoring-revision gate** — `toolSaveNote` early-returns when `state.restoringRevision` is true (`#L5345`), and `flushBeforeUnload` skips the beacon (`#L1622`). The history browser owns the workspace during its replace, and any save intent inside that window would race the swap.
- **Active stream is aborted on switch** — `toolLoadNote` and `toolNewNote` call `state.activeAbort.abort("workspace switched")` (`#L5272`, `#L5411`) before mutating identity, so a model call started on note A cannot land `edit_workspace` results in note B.
- **Scope-gated save-before-switch** — both paths check `scope.current()` after the pre-save (`#L5287`, `#L5419`) **and** the `/^(保存失败|保存冲突)/` prefix (`#L5288`, `#L5420`). The screen, identity, and bridge session pointer all stay on the original note.
- **No-op load early-return** — `toolLoadNote` returns immediately when `noteUid === state.noteUid` (`#L5270-L5271`), so a model that "re-loads" the current note cannot discard its unsaved draft just to fetch the same row back.
- **User-edit tail is flushed before swap** — `commitWorkspace` (line 1711) calls `flushPendingUserRevision()` before flipping `state.switchingWorkspace`, so an 800 ms-ticking `userEditTimer` cannot bleed its frozen body into the new note's ledger.
- **Conflict toast is a terminal signal** — the debounced `saveAll` path does not retry after a 409 (`#L1784-L1789`); the timer is only reset on the next user-driven `saveAll`. A model `save_note` tool also does not retry; the conflict is returned as `ok:false` for the round. The `'conflict'` phase persists in `saveStatus` until `saveAll` sees the user type again (line 1776).
- **`flushBeforeUnload` skips the beacon on five gates** — `!window.pmView`, `systemReplacing`, `switchingWorkspace`, `saveStatus.phase === 'conflict'`, `state.restoringRevision`, `savePending > 0`. The local envelope is updated unconditionally; the network attempt is suppressed so it cannot 409 against the queued save.
- **First-time insert is not a CAS** — when no matching row exists, the bridge inserts with `version: 1` (`#L552-L555`) regardless of any `expected_version` sent. The route only requires `expected_version` for *updates* (`#L538-L541`).
- **Structured-document regression guard** — once a note has `content_json` stored, a follow-up save without `content_json` is rejected with `409 { error: "structured document required" }` (`#L536-L537`). An old client cannot downgrade a structured note to plain Markdown.
- **Title is from the screen, not the model** — `toolSaveNote`'s `_ignoredTitle` parameter and `deriveNoteName()` (`#L5361`) guarantee the persisted title matches the live editor's title block. Asserted by `docs/regression-audit-fixes.js:283-289`.
- **`saveStatus` reflects live state** — phases `local → syncing → synced/error/conflict` drive the `#autosave` indicator (lines 1593-1601). `syncing` is set on enqueue, `synced` only when the live document still matches what was sent (`AlongsideCore.equal(workspaceDocument(), snapshot.document)` at line 5334), `error`/`conflict` on failure paths, `local` when a newer draft arrived during the round-trip.
- **Auto-save never blocks the bridge indefinitely** — every `toolSaveNote` enqueue is bounded by the chain; `persistCurrentWorkspace` is synchronous so the local envelope is durable even when the bridge is down. `performSaveNote`'s `catch` returns `"保存失败：…\n（桥接服务可能没在运行）"` and flips `saveStatus` to `'error'` (`#L5339-L5340`).
- **`docEpoch` is unrelated to `version`** — `version` is the database row's CAS counter; `docEpoch` is the host's per-full-replace counter used to invalidate stale block IDs and to disqualify same-UID late responses (`#L1660`). The save pipeline does not write `docEpoch`; it lives only in `state` and in `messages.meta`.
- **Revision-ledger piggyback never bleeds across notes** — every `writeRevision` site captures a `workspaceScope` handle and re-checks `scope.current() && state.noteUid === uid` on the response (`#L2372`). A fast workspace switch therefore deposits each revision into the note that was active at the moment of the change, not the note on screen when the network round-trip finishes.
- **Revision dedup is enforced server-side** — the bridge's "same `content_md` + equal `content_json` as previous revision" short-circuit (`repo://alongside-bridge.js#L642-L644`) prevents the ledger from growing on no-op chains. The host enforces the same idea at the user-edit tier (`onPossibleUserEdit` arms a fresh 800 ms timer only when the editor state has moved).
- **New-note system revision waits for the row** — `toolNewNote` writes its `system` revision only after `toolSaveNote` returned ok (`#L5447`), since the bridge's anti-orphan check (`#L637-L638`) would otherwise reject the write. `commitWorkspace`'s own system rev (`#L1730`) is also skipped when the note is brand-new (`state.noteId == null`) for the same reason.

## Tests that pin the contract

The save/CAS contract is asserted by `docs/regression-audit-fixes.js` and `docs/regression-persistence.js`:

| Behaviour | Lines | What it proves |
|---|---|---|
| Bridge CAS rejects stale or absent `expected_version` | `docs/regression-audit-fixes.js:77-86` | First save returns `version: 1`; second returns `version: 2`; stale-`expected_version` returns `409`; blind `note_uid` update also returns `409` |
| Title change is a rename, not a copy | `docs/regression-audit-fixes.js:83-85` | Looking up the old title after the rename returns `404` |
| Same title + same content still produces distinct UIDs | `docs/regression-audit-fixes.js:88-93` | Two inserts both succeed; title lookup returns `409` with a `candidates` array rather than silently picking one |
| Save queue serialises same-tab saves and the latest version reaches DB | `docs/regression-audit-fixes.js:227-243` | Two `toolSaveNote` calls in flight; `Promise.all` of both returns no conflict; `GET /api/notes/get` returns the second snapshot |
| `save_note` CAS conflict is a tool failure, not a silent success | `docs/regression-audit-fixes.js:291-299` | Forcing `state.noteVersion = 1` then calling `executeToolCall("save_note")` returns `ok:false` and a summary starting with `保存冲突` |
| Chart-block guard intercepts before enqueue | `docs/regression-audit-fixes.js:301-310` | A document with `◆ Mermaid Diagram` text is rejected with a `保存失败` summary and the database is not touched |
| In-flight save does not label a newer draft as synced | `docs/regression-persistence.js:79-89` | With the API delayed mid-POST, a newer `updateBlock` edit leaves `#autosave` at `'local'` (not `'synced'`) when the late response arrives |
| Failed save keeps the local draft and surfaces a retry button | `docs/regression-persistence.js:90-98` | A `503` stubbed response leaves the local envelope intact, `#saveRetry` becomes visible, and clicking it writes the latest draft and clears the error status |
| Local `QuotaExceededError` is honest and does not prevent DB sync | `docs/regression-persistence.js:99-105` | Stubbing `localStorage.setItem` to throw still returns `已更新…` and the indicator reads `本地未保存 · 数据库已同步` |
| `beforeunload` skips the beacon during conflict | `docs/regression-persistence.js:106-110` | With `saveStatus.phase` pinned to `'conflict'` by a 409 stub, `flushBeforeUnload()` returns `false` and the stubbed `sendBeacon` was never invoked |
| `save_note` cannot rewrite the title from the model argument | `docs/regression-audit-fixes.js:283-289` | Calling `toolSaveNote("模型伪造标题", true)` persists the visible title |
| Out-of-order navigation cannot replace the latest selected note | `docs/regression-persistence.js:118-127` | Two `toolLoadNote` calls overlap; the slower first call's pre-save conflict aborts its switch and the second call wins |
| Delayed second `refreshRevisionSeq` cannot leak events into a new workspace | `docs/regression-persistence.js:128-144` | A `since_seq` response for note A arriving after `commitWorkspace` to note B is filtered by `workspaceScope` and does not pollute note B's microstate |

Earlier audit history (`docs/code-audit-current.md` P2.1) named the original risk that prompted this design: *"并发保存静默覆盖：alongside-bridge.js:342-358 无版本/CAS；两个标签页均返回 200，最后写入者覆盖前者。复用 memory API 的 `expected_content` 思路或引入 version"* — the current `expected_version` CAS plus single-flight chain is the fix.

## See also

- `/openwiki/concepts/identity-and-snapshot.md` — the `note_uid` and `expected_version` definitions, the schema-3 envelope, the `state.docEpoch` counter that *complements* the version CAS without being part of it; also the `state.revisionSeq` / `state.agentReadSeq` microstate the piggyback ledger writes update.
- `/openwiki/concepts/persistence.md` — the `notes` and `note_revisions` table schemas, the WAL-mode `busy_timeout`, the immutable-UID trigger, the per-user `user=?` scoping that both save routes inherit.
- `/openwiki/workflows/ai-tool-roundtrip.md` — how the `save_note` tool's `ok`/`summary` is consumed by the continuation round; the `meta.epoch` stamping that runs alongside the save; `executeToolCall`'s `DOC_TOOLS` agent-revision write.
- `/openwiki/workflows/import-export-md.md` — how `mdToNoteHTMLSafe` and the bridge's `content_md`↔`content_html` round-trip interact with the chart-block guard in `toolSaveNote`.
- `/openwiki/workflows/startup-and-restore.md` — how the local envelope written in Stage 7 becomes the boot authority for the next tab, including the user-driven "保留本地草稿 / 用数据库版本" prompt.
