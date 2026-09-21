---
type: "Reference"
title: "Save: debounce, Single-flight Chain, Version CAS, Conflict Surfacing"
openwiki_generated: true
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-d60a7d7013dfda2ca53618c6
    resource: repo://docs/regression-audit-fixes.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---


# Save: debounce, Single-flight Chain, Version CAS, Conflict Surfacing

The save path is the single place where the in-browser document becomes durable, and it has to defend against three different concurrency hazards at once: rapid typing, concurrent debounced timers, and concurrent edits in another tab. This page traces that pipeline end-to-end and documents the five host-side functions plus one bridge route that together enforce the invariant **"two writers on the same note never overwrite each other silently"**.

The pipeline is, in order:

```text
PM transaction (docChanged)
   → saveAll()                          // localStorage envelope + 5s debounce reset
   → setTimeout(..., 5000)              // dbSaveTimer
   → toolSaveNote(null, true)           // snapshot capture + enqueue
   → saveChain.then(run, run)           // single-flight Promise chain
   → performSaveNote(snapshot, silent) // POST /api/notes with expected_version
   → bridge: SELECT … version; UPDATE … WHERE id=? AND user=? AND version=?
       └─ 200 { version: existing.version + 1 }  → state.noteVersion += 1
       └─ 409 { error: "note changed", version } → "保存冲突：…请先刷新并选择要保留的版本"
```

`toolLoadNote` and `toolNewNote` are the two callers that *preemptively* save before swapping the workspace; if that save returns a conflict or failure they refuse to switch and leave the screen untouched.

## Why every link in the chain exists

| Layer | Without it | Source |
|---|---|---|
| 5-second debounce in `saveAll` | Every keystroke produces an HTTP POST and an HTML re-serialisation | `repo://alongside-notes.html#L1229-L1237` |
| `saveChain` Promise queue | Two saves fire concurrently; both pass the same stale `expected_version` and the second always 409s against the first's bump | `repo://alongside-notes.html#L1115-L1116`, `#L3669-L3673` |
| Snapshot capture at enqueue | A slow save runs after a workspace switch; reading the live editor at that moment writes the *new* note's content into the *old* note's row | `repo://alongside-notes.html#L3661-L3674` |
| `note_uid + expected_version` CAS | Two tabs editing the same note race; last commit silently overwrites the first | `repo://alongside-bridge.js#L458-L473` |
| `state.activeAbort.abort("workspace switched")` | A model call started on note A continues streaming while the workspace is showing note B; its `edit_workspace` tool calls land in note B | `repo://alongside-notes.html#L3602`, `#L3683` |
| `flushBeforeUnload` skipping the beacon while `savePending > 0` | A 5-second debounced save and a `beforeunload` beacon both POST the same version; the beacon's stale version 409s against the just-finished save | `repo://alongside-notes.html#L1119-L1148` |

The single-flight rule is the most load-bearing of these. `repo://alongside-notes.html#L1114-L1116` declares:

```js
let dbSaveTimer = null;
let saveChain = Promise.resolve();
let savePending = 0;
```

and the comment at line 1117-1118 makes the intent explicit:

> 关闭/刷新前总是先同步保存本地身份信封。若已有 CAS 保存排队/在途，则不再发一个同 version 的 beacon 与它竞速；最新可见稿由本地信封在下次启动时安全恢复。

## Entry points — every place a save can start

Six callers trigger the pipeline; their `silent` flag and timer behaviour differ:

| Caller | Path | Timer? | `silent` | Notes |
|---|---|---|---|---|
| PM transaction (`onTransaction`, `docChanged`) | `repo://alongside-notes.html#L3871` | schedules `dbSaveTimer` | n/a | `saveAll()` → debounce |
| `saveAll()` itself | `repo://alongside-notes.html#L1220-L1238` | 5 s `setTimeout` | n/a | Persists `localStorage` envelope + mode + resets debounce |
| `undoWorkspaceChange()` | `repo://alongside-notes.html#L2352` | bypass — calls `toolSaveNote(null, true)` directly | `silent=true` | The undo branch deliberately does *not* wait 5 s, otherwise the rolled-back draft is overwritten by an in-flight debounced save |
| `save_note` model tool | `repo://alongside-notes.html#L2647-L2656` | bypass — calls `toolSaveNote(null)` (no silent flag) | `silent` omitted → toast on success | Result string is the model's success/failure channel |
| `toolLoadNote(noteUid)` | `repo://alongside-notes.html#L3601-L3628` | bypass — calls `toolSaveNote(null, true)` after clearing `dbSaveTimer` | `silent=true` | Save must succeed before the screen swaps; conflict aborts the load |
| `toolNewNote(title)` | `repo://alongside-notes.html#L3682-L3725` | bypass — calls `toolSaveNote(null, true)` twice (pre-save + post-create) | `silent=true` | Same refusal-on-failure semantics as load |

The PM transaction path is the only one that goes through the 5-second debounce; everything else is an immediate, in-order enqueue on `saveChain`.

## Stage 1 — `saveAll()` and the 5-second debounce

`saveAll()` (`repo://alongside-notes.html#L1220-L1238`) does three things on every call:

1. Calls `persistCurrentWorkspace()` to write the schema-2 envelope (`{schema:2, noteUid, id, session, version, html, updatedAt}`) into `localStorage.alongside.current_note.v2` plus the legacy mirrors (`alongside.note`, `alongside.session`). This step is synchronous, free of network, and is what keeps the next tab safe even if the bridge is unreachable.
2. Persists the companion mode (`alongside.mode`).
3. Resets `dbSaveTimer` and schedules a single `toolSaveNote(null, true)` five seconds later.

The `clearTimeout(dbSaveTimer)` at line 1229 means the timer is *coalescing*: rapid typing within a 5-second window produces exactly one eventual `toolSaveNote` call. The PM transaction handler at line 3871 calls `saveAll()` after every `tr.docChanged`, so the debounce window is real and the bridge is hit at most once per five seconds of continuous typing.

The comment at line 1227-1228 names the design intent: "数据库自动保存（防抖 5 秒）：笔记与当前会话的对话一一对应，保证 AI 随时能搜到用户写过的任何内容".

`showToast` is the conflict-surface channel — when the wrapped `toolSaveNote` returns a string starting with `保存冲突`, line 1232-1235 shows the conflict toast and logs the error:

```js
toolSaveNote(null, true).then(result => {
  if(/^保存冲突/.test(result)){
    showToast("自动保存冲突：另一窗口已更新，请刷新处理");
    dlogErr("autosave", result);
  }
});
```

## Stage 2 — `toolSaveNote()` snapshot capture and single-flight enqueue

`toolSaveNote(_ignoredTitle, silent)` (`repo://alongside-notes.html#L3661-L3674`) is the single funnel that converts *any* save intent into a queued CAS request. Three behaviours matter:

```js
function toolSaveNote(_ignoredTitle, silent){
  if(!state.noteUid) state.noteUid = createNoteUid();
  const snapshot = {
    noteUid:state.noteUid, id:state.noteId, version:state.noteVersion, session:state.session,
    title:deriveNoteName().replace(/ · 草稿$/, ""), md:noteToMarkdown(), html:workspaceHTML()
  };
  persistCurrentWorkspace(snapshot.html);
  const run = () => performSaveNote(snapshot, silent);
  savePending++;
  const next = saveChain.then(run, run).finally(() => { savePending = Math.max(0, savePending - 1); });
  saveChain = next.catch(() => {});
  return next;
}
```

1. **Snapshot at enqueue, not at run.** The full `{noteUid, id, version, session, title, md, html}` is captured at the moment the caller calls `toolSaveNote`. This is the guarantee that a slow save cannot read the live editor after a workspace switch and accidentally write the new note's body into the old note's UID. The `deriveNoteName().replace(/ · 草稿$/, "")` keeps a `· 草稿` suffix from leaking into the persisted title.
2. **Synchronous envelope write.** `persistCurrentWorkspace(snapshot.html)` always runs before the chain callback, so the local envelope is up to date the instant the call returns, even before the CAS attempt.
3. **Single-flight serialisation.** `saveChain.then(run, run).finally(...)` chains the next `performSaveNote` behind *every* prior call (both resolution and rejection paths), increments `savePending` before queuing, and decrements it in `finally`. The `saveChain = next.catch(() => {})` rebinding swallows any rejection so a single failure cannot poison subsequent saves; `savePending` is what `flushBeforeUnload` reads to know whether a save is in flight.

The `.then(run, run)` shape — passing `run` for both fulfilment and rejection handlers — is what enforces "next save runs even if the previous one errored", i.e. the chain is not aborted by a transient failure.

## Stage 3 — `performSaveNote()` and the CAS request

`performSaveNote(snapshot, silent)` (`repo://alongside-notes.html#L3630-L3660`) is the actual HTTP layer. The interesting logic is in the version-recovery step (line 3632-3634):

```js
const expectedVersion = state.noteUid === snapshot.noteUid ? state.noteVersion : snapshot.version;
const id = state.noteUid === snapshot.noteUid ? state.noteId : snapshot.id;
```

This is the *late-response safety*. If a queued save is finally running, but the user has since switched to a different note, the caller's snapshot still carries the *old* `noteUid`. We want the bridge to receive the version the snapshot was taken against, not the current `state.noteVersion` (which now belongs to a different note). So we re-read from `state` only when the snapshot's UID still matches the active workspace, and otherwise use the snapshot's frozen values.

The `note_uid`-identity guard on the response side (line 3646-3653) closes the symmetric race:

```js
if(state.noteUid === snapshot.noteUid){
  apiFetch("/api/session", { method:"POST", ... }).catch(() => {});
  state.noteId = data.id;
  state.noteVersion = data.version;
  persistCurrentWorkspace();
}
```

A late `200 OK` response for an old UID must **never** overwrite the current workspace's identity or the bridge's current-pointer row. If the snapshot's UID still matches `state.noteUid`, it's safe to update; otherwise we discard the response and keep the local state intact.

Conflict handling (line 3643) translates the bridge's `409` into the host's `保存冲突` prefix:

```text
HTTP 409 → "保存冲突：note_uid=… 已在另一个窗口更新，请先刷新并选择要保留的版本。"
HTTP !200 → "保存失败：HTTP {status}"
catch (e) → "保存失败：{message}\n（桥接服务可能没在运行）"
```

The `silent` flag controls whether a toast appears on success (line 3654). When `silent=true` (debounced auto-save, undo, load, new), no success toast; only a conflict triggers the autosave conflict toast in `saveAll`. When `silent` is omitted (the `save_note` model tool at line 2647-2656), success does toast and the tool's `ok` is computed from the same `/^保存(?:失败|冲突)/.test(summary)` regex.

The `dlogRes("save_note", …)` log line at 3655 records both the save mode ("新建" vs "更新") and the UID plus title, so a save trace is recoverable from the bridge `events` table.

## Stage 4 — the bridge's `POST /api/notes` CAS contract

The bridge route at `repo://alongside-bridge.js#L442-L483` is the actual compare-and-set. Identity lookup is strict:

```js
let existing = requestedUid
  ? db.prepare("SELECT id, note_uid, version FROM notes WHERE note_uid=? AND user=?").get(requestedUid, USER)
  : (b.id ? db.prepare("SELECT id, note_uid, version FROM notes WHERE id=? AND user=?").get(Number(b.id), USER) : null);
```

`note_uid` is preferred; `id` is the legacy fallback. Title and session are never part of identity (line 456-457 comment). The lookup rejects an `id`/`note_uid` mismatch (line 461-462), 404s a lookup by `id` that returns nothing (line 463), and 409s the four failure modes that follow.

The actual CAS update is at lines 469-472:

```js
const r = db.prepare(`UPDATE notes SET session=?, title=?, content_md=?, content_html=?, words=?,
  version=version+1, updated_at=datetime('now','localtime') WHERE id=? AND user=? AND version=?`)
  .run(session, title, contentMd, contentHtml, words, existing.id, USER, existing.version);
if(!r.changes) return json(res, 409, { error:"note changed", id:existing.id, note_uid:existing.note_uid });
```

The `version=version+1` increment and the `WHERE version=?` clause are atomic in SQLite's WAL mode — there is no read-modify-write window where a concurrent writer can sneak between the `SELECT` and the `UPDATE`. If the `UPDATE` affects zero rows (because another tab bumped `version` in between), the response is `409 { error:"note changed" }` without a fresh `version` field (line 472); the host is expected to fall back to the version from the read phase or to re-read.

Every 409 in the update path returns the row's current `version` so the caller can retry without a separate read (`#L465-L468`):

| Branch | Status | Body |
|---|---|---|
| `note_uid` matches, no `expected_version` sent | `409` | `{ error: "expected_version required for existing note", id, note_uid, version }` |
| `note_uid` matches, `expected_version` mismatched | `409` | `{ error: "note changed", id, note_uid, version }` |
| `note_uid` matches, CAS `UPDATE` affected zero rows | `409` | `{ error: "note changed", id, note_uid }` (no `version`) |
| `note_uid` not present in DB, but exists in another user's row | `409` | `{ error: "note_uid already exists" }` |
| First-time insert with no `note_uid` | `200` | `{ ok:true, id, note_uid: <fresh>, version: 1, updated:false }` |
| Successful CAS update | `200` | `{ ok:true, id, note_uid, version: existing.version + 1, updated:true }` |

The title-rejection at line 445 caps `title` to 300 characters; the UID regex `/^n-\d{8}-\d{6}-[a-f0-9]{8}$/` (line 454) and the `expected_version` integer check (line 451-452) reject malformed payloads with `400` before any SQL runs.

The first-time insert path (lines 475-482) refuses to overwrite: if the requested UID already exists in *any* user's row, the bridge returns `409 { error:"note_uid already exists" }` rather than silently colliding. Fresh UIDs are generated by `noteUid()` (`repo://alongside-bridge.js#L28-L35`) and the loop `while(db.prepare("SELECT 1 FROM notes WHERE note_uid=?").get(uid)) uid = noteUid();` (line 478) regenerates on collision.

## Stage 5 — conflict surfacing

Three layers surface conflicts to the user and to the model:

1. **Auto-save toast** in `saveAll` (`repo://alongside-notes.html#L1231-L1236`). When the debounced `toolSaveNote` returns `保存冲突…`, the user sees `自动保存冲突：另一窗口已更新，请刷新处理` plus a `dlogErr("autosave", …)` line. No further debounced retries are scheduled — the timer is reset only when the user types again.
2. **Result-string prefix** returned to callers. `toolLoadNote` (`#L3614-L3615`) and `toolNewNote` (`#L3690-L3691`) refuse to proceed when the prefix matches `/^(保存失败|保存冲突)/`. The load returns `"…\n当前笔记仍保留在工作区，未切换。"`; the new returns `"…\n当前草稿没有被覆盖；请处理保存问题后重试新建。"` The conflict path is therefore a hard gate — the screen and the workspace identity are preserved.
3. **Tool-level `ok:false`**. The `save_note` tool entry (`#L2647-L2656`) sets `ok:!/^保存(?:失败|冲突)/.test(summary)`. A model that calls `save_note` and gets `保存冲突…` will see `ok=false` in the tool output, and the round continues with that error as the only signal — there is no silent overwrite and no retry loop.

The model cannot rewrite the title from a `save_note` argument — `toolSaveNote`'s first parameter is `_ignoredTitle`, and `deriveNoteName().replace(/ · 草稿$/, "")` always reads from the live editor's title block (`#L3665`). `docs/regression-audit-fixes.js:278-284` asserts this directly: it calls `toolSaveNote("模型伪造标题", true)` and checks that the persisted title matches the visible title.

## Stage 6 — `toolLoadNote` and `toolNewNote` abort the active stream before swapping

Switching to a different note or creating a fresh one is destructive: the new identity replaces the old in `state.noteUid / noteId / noteVersion / session`, and any in-flight model call that started under the old identity will keep streaming tool results that target the *old* note's block IDs. Both paths therefore do three things in the same order:

1. Abort the active model request:
   - `toolLoadNote`: `repo://alongside-notes.html#L3602` — `state.activeAbort.abort("workspace switched")`
   - `toolNewNote`: `repo://alongside-notes.html#L3683` — same call, same reason
2. Clear any pending debounce: `clearTimeout(dbSaveTimer)` (`#L3613`, `#L3689`)
3. Persist the current note immediately via `toolSaveNote(null, true)`:
   - `toolLoadNote` at `#L3614` — only after the `POST /api/notes/get` lookup has succeeded, so the target note is already known
   - `toolNewNote` at `#L3690` — pre-create, so the in-progress draft is durable before the new identity is allocated

The `state.activeAbort` AbortController is set by `callRealAPI` at `#L2904-L2905` and cleared in `releaseRequest` (`#L2907-L2910`). The PM transaction handler also aborts on edit (`#L3865-L3868`), so the abort signal is shared between "user typed" and "user switched".

If the pre-save returns `保存冲突` or `保存失败`, the switch is refused *before* any identity mutation:

```js
// toolLoadNote: line 3614-3615
const saveResult = await toolSaveNote(null, true);
if(/^(保存失败|保存冲突)/.test(saveResult)) return saveResult + "\n当前笔记仍保留在工作区，未切换。";

// toolNewNote: line 3690-3691
const saveResult = await toolSaveNote(null, true);
if(/^(保存失败|保存冲突)/.test(saveResult)) return saveResult + "\n当前草稿没有被覆盖；请处理保存问题后重试新建。";
```

`toolNewNote` has a second save after the new workspace is committed — `toolSaveNote(null, true)` at `#L3712` — so the fresh UID hits the database with `version: 1` before the function returns. That way the next continuation turn can see the new note's UID in `state` *and* in the database. The same `/^保存失败|保存冲突/` check guards this initial save, but the local envelope is still durable (`persistCurrentWorkspace` runs synchronously in `toolSaveNote`).

If `commitWorkspace` itself fails — i.e. the editor cannot render the new HTML — `toolNewNote` rolls back the bridge session pointer to the previous identity (`#L3705`), preserving the "destructive navigation is gated by both save and render" invariant.

## Stage 7 — `flushBeforeUnload` and the beacon / sync-XHR fallback

`flushBeforeUnload()` (`repo://alongside-notes.html#L1119-L1148`) is bound to `window.addEventListener("beforeunload", flushBeforeUnload)` at line 1149. Its job is to make sure the latest visible HTML lands in `localStorage` *and*, when possible, in the database before the tab closes:

```js
function flushBeforeUnload(){
  try{
    clearTimeout(dbSaveTimer);
    const html = workspaceHTML();
    persistCurrentWorkspace(html);
    if(savePending > 0) return false;            // (1) a save is already running
    if(!state.noteUid) state.noteUid = createNoteUid();
    const payload = JSON.stringify({ ... });
    if(navigator.sendBeacon){
      navigator.sendBeacon(BRIDGE_URL + "/api/notes" + tokenQuery(),
        new Blob([payload], { type: "application/json" }));
    } else {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", BRIDGE_URL + "/api/notes", false);   // (2) 同步
      ...
      xhr.send(payload);
    }
    return true;
  }catch(e){ return false; }
}
```

Three behaviours:

1. **Always** call `persistCurrentWorkspace(html)` first. Even if everything else fails, the schema-2 envelope is fresh; the next tab's `restoreWorkspaceForSession` will see the same content as this tab.
2. **Skip the network** when `savePending > 0`. The pending save is already enqueued behind `state.noteVersion` on the chain and will land *first*; the beacon's payload would carry the same `expected_version` and therefore 409 against the just-finished save's bump. Returning `false` early avoids the race.
3. **Use `sendBeacon` when available**, otherwise a synchronous `XMLHttpRequest`. `sendBeacon` cannot set `X-Alongside-Token`, so the token falls back to the `?token=` query parameter via `tokenQuery()` (`#L2298`); the XHR branch sets the header directly.

The comment at lines 1117-1118 is the rule: *"若已有 CAS 保存排队/在途，则不再发一个同 version 的 beacon 与它竞速；最新可见稿由本地信封在下次启动时安全恢复。"* — the local envelope is the recovery path, so a missed beacon is recoverable; a racing beacon is not.

## End-to-end sequence

```mermaid
sequenceDiagram
  participant U as User
  participant PM as Editor (PM / BlockNote)
  participant H as Host (alongside-notes.html)
  participant Q as saveChain<br/>(Promise queue)
  participant B as Bridge
  participant DB as SQLite

  Note over U,PM: typing
  PM->>H: onTransaction(docChanged=true)
  H->>H: saveAll()
  H->>H: persistCurrentWorkspace() // localStorage envelope
  H->>H: clearTimeout(dbSaveTimer)
  H-->>H: setTimeout(toolSaveNote, 5000)

  Note over H: 5 s later (or sooner for undo / save_note / new / load)
  H->>H: toolSaveNote(null, silent)
  H->>H: snapshot = {noteUid, id, version, session, title, md, html}
  H->>H: persistCurrentWorkspace(snapshot.html)
  H->>Q: saveChain.then(run, run).finally(savePending--)
  Note over Q: queue serialized; one save at a time
  Q->>H: performSaveNote(snapshot, silent)
  H->>B: POST /api/notes {note_uid, expected_version, ...}
  B->>DB: SELECT id, note_uid, version FROM notes WHERE note_uid=? AND user=?
  B->>DB: UPDATE notes SET ..., version=version+1 WHERE id=? AND user=? AND version=?
  alt rows changed = 1
    DB-->>B: 1 row
    B-->>H: 200 {version: existing.version + 1, updated:true}
    H->>H: state.noteVersion = data.version (only if state.noteUid === snapshot.noteUid)
    H->>H: persistCurrentWorkspace()
  else rows changed = 0
    DB-->>B: 0 rows
    B-->>H: 409 {error:"note changed", version}
    H-->>H: result = "保存冲突：note_uid=… 已在另一个窗口更新，请先刷新并选择要保留的版本。"
    alt caller was saveAll
      H->>U: showToast("自动保存冲突：另一窗口已更新，请刷新处理")
    else caller was toolLoadNote / toolNewNote
      H-->>H: return saveResult — switch refused, screen preserved
    else caller was save_note model tool
      H-->>U: tool summary begins with 保存冲突 — model sees ok:false
    end
  end

  Note over U,H: workspace switch
  U->>H: toolLoadNote(uid) / toolNewNote(title)
  H->>H: state.activeAbort.abort("workspace switched")
  H->>H: clearTimeout(dbSaveTimer)
  H->>H: await toolSaveNote(null, true)
  alt save conflict or failure
    H-->>U: refusal string; identity unchanged; screen unchanged
  else save OK
    H->>H: commitWorkspace(...)
    H->>H: persistCurrentWorkspace()
  end

  Note over U,H: tab close
  U->>H: beforeunload
  H->>H: persistCurrentWorkspace(html) // always
  alt savePending > 0
    H-->>H: skip beacon — let queued save finish
  else savePending == 0
    H->>B: sendBeacon / sync XHR POST /api/notes
  end
```

## Invariants and failure modes

- **Single-flight `saveChain`** — `saveChain.then(run, run).finally(...)` (`repo://alongside-notes.html#L3669-L3673`) means at most one `performSaveNote` is on the wire per tab. The page-level instructions explicitly forbid skipping the chain: concurrent `toolSaveNote` calls would race against `expected_version` and produce spurious 409s.
- **`expected_version` monotonicity** — every successful save returns `existing.version + 1`; the bridge's `UPDATE … WHERE id=? AND user=? AND version=?` (`repo://alongside-bridge.js#L469-L471`) bumps only when the version still matches. Stale-UID responses cannot rewrite `state.noteVersion` (`#L3646-L3653`).
- **Snapshot is taken at call time** — `toolSaveNote` captures `{noteUid, id, version, session, title, md, html}` synchronously (`#L3662-L3668`). A slow save that finally runs after a workspace switch will still write the *old* note's content into the *old* note's row.
- **Active stream is aborted on switch** — `toolLoadNote` and `toolNewNote` call `state.activeAbort.abort("workspace switched")` (`#L3602`, `#L3683`) before mutating identity, so a model call started on note A cannot land `edit_workspace` results in note B.
- **Save-before-switch is a hard gate** — both paths check `/^(保存失败|保存冲突)/.test(saveResult)` (`#L3615`, `#L3691`) before calling `commitWorkspace`. The screen, identity, and bridge session pointer all stay on the original note.
- **Conflict toast is a terminal signal** — the debounced `saveAll` path does not retry after a 409 (`#L1231-L1236`); the timer is only reset on the next user-driven `saveAll`. A model `save_note` tool also does not retry; the conflict is returned as `ok:false` for the round.
- **`flushBeforeUnload` skips the beacon when `savePending > 0`** — the local envelope is updated unconditionally; the network attempt is suppressed so it cannot 409 against the queued save (`#L1124`).
- **First-time insert is not a CAS** — when no matching row exists, the bridge inserts with `version: 1` (`#L479-L482`) regardless of any `expected_version` sent. The route only requires `expected_version` for *updates* (`#L465-L468`).
- **Title is from the screen, not the model** — `toolSaveNote`'s `_ignoredTitle` parameter and `deriveNoteName()` (`#L3665`) guarantee the persisted title matches the live editor's title block. Asserted by `docs/regression-audit-fixes.js:278-284`.
- **Auto-save never blocks the bridge indefinitely** — every `toolSaveNote` enqueue is bounded by the chain; `persistCurrentWorkspace` is synchronous so the local envelope is durable even when the bridge is down. `performSaveNote`'s `catch` returns `"保存失败：…\n（桥接服务可能没在运行）"` (`#L3657-L3658`).
- **`docEpoch` is unrelated to `version`** — `version` is the database row's CAS counter; `docEpoch` is the host's per-full-replace counter used to invalidate stale block IDs (`#L1156`). The save pipeline does not write `docEpoch`; it lives only in `state` and in `messages.meta`.

## Tests that pin the contract

The save/CAS contract is asserted by `docs/regression-audit-fixes.js`:

| Behaviour | Lines | What it proves |
|---|---|---|
| Bridge CAS rejects stale or absent `expected_version` | `docs/regression-audit-fixes.js:77-86` | First save returns `version: 1`; second returns `version: 2`; stale-`expected_version` returns `409`; blind `note_uid` update also returns `409` |
| Title change is a rename, not a copy | `docs/regression-audit-fixes.js:83-85` | Looking up the old title after the rename returns `404` |
| Same title + same content still produces distinct UIDs | `docs/regression-audit-fixes.js:88-93` | Two inserts both succeed; title lookup returns `409` with a `candidates` array rather than silently picking one |
| Save queue serialises same-tab saves and the latest version reaches DB | `docs/regression-audit-fixes.js:225-241` | Two `toolSaveNote` calls in flight; `Promise.all` of both returns no conflict; `GET /api/notes/get` returns the second snapshot |
| `save_note` CAS conflict is a tool failure, not a silent success | `docs/regression-audit-fixes.js:286-294` | Forcing `state.noteVersion = 1` then calling `executeToolCall("save_note")` returns `ok:false` and a summary starting with `保存冲突` |
| In-flight save does not send a stale beacon on `beforeunload` | `docs/regression-audit-fixes.js:296-308` | With `savePending = 1`, `flushBeforeUnload` returns `false` and the stubbed `sendBeacon` was never invoked; the local envelope still has the latest HTML |
| `save_note` cannot rewrite the title from the model argument | `docs/regression-audit-fixes.js:278-284` | Calling `toolSaveNote("模型伪造标题", true)` persists the visible title |

Earlier audit history (`docs/code-audit-current.md` P2.1) named the original risk that prompted this design: *"并发保存静默覆盖：alongside-bridge.js:342-358 无版本/CAS；两个标签页均返回 200，最后写入者覆盖前者。复用 memory API 的 `expected_content` 思路或引入 version"* — the current `expected_version` CAS plus single-flight chain is the fix.

## See also

- `/openwiki/concepts/identity-and-snapshot.md` — the `note_uid` and `expected_version` definitions, the schema-2 envelope, and the `state.docEpoch` counter that *complements* the version CAS without being part of it.
- `/openwiki/concepts/persistence.md` — the `notes` table schema, the WAL-mode `busy_timeout`, the immutable-UID trigger, and the per-user `user=?` scoping that the save route inherits.
- `/openwiki/workflows/ai-tool-roundtrip.md` — how the `save_note` tool's `ok`/`summary` is consumed by the continuation round; the `meta.epoch` stamping that runs alongside the save.
- `/openwiki/workflows/startup-and-restore.md` — how the local envelope written in Stage 7 becomes the boot authority for the next tab, including the user-driven "保留本地草稿 / 用数据库版本" prompt.
