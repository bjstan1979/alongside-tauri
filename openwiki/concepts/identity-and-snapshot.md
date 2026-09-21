---
type: concept
title: Note Identity, docEpoch & Workspace Snapshot
description: How a note earns a stable, immutable note_uid, how the host-side envelope persists HTML+UID+session+version between reloads, how docEpoch invalidates stale block IDs in old tool results, and how the server enforces compare-and-set on version.
tags: [note-uid, doc-epoch, workspace-snapshot, version-cas, local-envelope, identity]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Note Identity, docEpoch & Workspace Snapshot

This page describes how a note is identified across edits, sessions, tabs, and the bridge; how the host persists "which note is on screen"; and how stale tool results from previous documents are kept out of the model's context.

Three coordinated mechanisms carry that identity:

- **`note_uid`** — an immutable string of the form `n-YYYYMMDD-HHMMSS-<8 hex>` produced by `noteUid()` / `createNoteUid()` and enforced as immutable by a SQLite trigger. Title and session are *never* part of identity.
- **`version` + `expected_version` CAS** — every update bumps `version` by 1 in a `WHERE version = ?` clause; the server returns `409 note changed` and the caller retries.
- **`docEpoch`** — a host-only counter that increments on every full-document replacement; old tool results in the message log carry the epoch they were captured in, and the context assembler post-processes any stale list of "the first twelve blocks" so the model never acts on a previous document's id list.

A companion **local envelope** (schema `2`) keeps `noteUid + id + session + version + html + updatedAt` together in `localStorage` so a refresh restores the same note on the same session without ever touching the bridge.

## `note_uid` — the immutable per-note identity

`note_uid` is a single 21-byte string that uniquely names a note. It is generated both sides:

- Server: `noteUid(dateValue)` in `alongside-bridge.js` lines 28-35 pads `YYYYMMDD-HHMMSS` and appends `crypto.randomBytes(4).toString("hex")`.
- Host: `createNoteUid()` in `alongside-notes.html` lines 1054-1061 produces the same shape using `crypto.getRandomValues` (with a `Math.random` fallback for non-secure contexts).

The format is enforced by regex `/^n-\d{8}-\d{6}-[a-f0-9]{8}$/` in every code path that accepts a UID:

- `POST /api/session` rejects malformed UIDs (`alongside-bridge.js` line 418).
- `POST /api/notes` rejects malformed UIDs (`alongside-bridge.js` line 454).
- The schema-2 envelope reader silently drops anything that isn't `schema === 2 && typeof html === "string"` (`alongside-notes.html` lines 1048-1053).

The database makes the UID immutable with a `BEFORE UPDATE OF note_uid` trigger that raises `ABORT` whenever a save tries to rewrite an existing row's UID (`alongside-bridge.js` lines 173-176). Legacy notes that pre-date the column are backfilled on boot — one UID per row, never deduped by title, never deleted (`alongside-bridge.js` lines 125-143). If an early experimental database ever produced duplicate UIDs, the second-and-later rows get fresh UIDs while the first keeps the original identity (`alongside-bridge.js` lines 134-143).

Title is intentionally **not** part of identity. The save route's lookup is "first by `note_uid` (preferred), then by `id` (legacy), never by title or session" (`alongside-bridge.js` lines 458-462). Two notes with the same title coexist, and `POST /api/notes/get` returns `409` with a `candidates` array when title or session matches more than one row (`alongside-bridge.js` lines 506-513).

## `version` + `expected_version` — the compare-and-set save protocol

Each row carries a monotonically-increasing `version INTEGER NOT NULL DEFAULT 1`. Updates never blindly overwrite — they require the caller to send the `version` they last saw, and the bridge enforces equality with `WHERE version = ?`:

```text
client sends               body { note_uid, expected_version, session, title, content_md, content_html }
bridge lookup              SELECT id, note_uid, version FROM notes WHERE note_uid=? AND user=?
envelope CAS               UPDATE notes SET ... version=version+1, updated_at=... WHERE id=? AND user=? AND version=?
```

Source: `alongside-bridge.js` lines 442-483.

Failure paths all surface the current row's `version` so the caller can retry without a separate read:

- **No `note_uid`/`id`** → `400 { error: "title and content_md required" }` (line 444).
- **`note_uid` present, no row matches** → fall through to insert with `INSERT ... VALUES (..., 1)` (lines 475-482); if the UID already exists in another user's row, the response is `409 { error: "note_uid already exists" }` (lines 475-476).
- **`note_uid` matches, no `expected_version`** → `409 { error: "expected_version required for existing note", version: existing.version }` (lines 465-466).
- **`expected_version` mismatches** → `409 { error: "note changed", version: existing.version }` (lines 467-468).
- **CAS row update affects zero rows** (race between the read and the update) → `409 { error: "note changed" }` (line 472).

On success the bridge returns `{ ok: true, id, note_uid, version: existing.version + 1, updated: true }` for updates and `version: 1` for first-time inserts (lines 473, 482). The host's `performSaveNote` consumes that payload, updates `state.noteVersion` only when the response belongs to the current note, and explicitly does **not** mutate local identity if a late response carries a stale UID (`alongside-notes.html` lines 3646-3653):

```js
if(state.noteUid === snapshot.noteUid){
  state.noteId = data.id;
  state.noteVersion = data.version;
  persistCurrentWorkspace();
}
```

The save queue is serialized through a single Promise chain (`saveChain`) so concurrent debounced saves never race for `expected_version` (`alongside-notes.html` lines 1115-1116, 3671-3673). `savePending` is incremented at enqueue and decremented in `finally`; `flushBeforeUnload` skips the beacon when a save is in flight (`alongside-notes.html` lines 1119-1147).

## The schema-2 envelope — the host's snapshot of "what's on screen"

`localStorage["alongside.current_note.v2"]` is the authoritative source of which note a tab is showing. It is written by `persistCurrentWorkspace(html)` (`alongside-notes.html` lines 1209-1219):

```js
const envelope = {
  schema: 2,
  noteUid: state.noteUid,
  id: state.noteId,
  session: state.session,
  version: state.noteVersion,
  html,
  updatedAt: new Date().toISOString(),
};
localStorage.setItem(CURRENT_NOTE_KEY, JSON.stringify(envelope));
localStorage.setItem("alongside.note", html);             // legacy-compat mirror
localStorage.setItem("alongside.session", state.session); // legacy-compat mirror
```

The legacy keys (`alongside.note`, `alongside.session`) are still written so old tabs can downgrade gracefully, but the envelope is the authoritative source. `readCurrentNoteEnvelope()` enforces the schema-2 contract and drops anything that does not match (`alongside-notes.html` lines 1048-1053). The envelope also drives boot-time restoration:

- If an envelope exists, `state.noteUid / noteId / noteVersion / session` are restored from it (`alongside-notes.html` lines 1252-1258).
- If only legacy HTML exists with no envelope, the host assigns a *fresh* UID to it — the legacy HTML cannot prove any database identity, and binding it to another note's UID would silently merge drafts (`alongside-notes.html` lines 1259-1262).
- The envelope is the first thing `boot()` touches after loading bubble position; the bridge is only consulted to (a) record the current `session/note_uid` for the user, (b) verify the local HTML matches the database row, and (c) handle conflicts by asking the user (`alongside-notes.html` lines 3823-3936).

`beforeunload` always calls `persistCurrentWorkspace` *before* any beacon, so even if the beacon races a 5-second debounced save, the local snapshot is up to date and the next tab will recover the visible state (`alongside-notes.html` lines 1119-1149).

## `docEpoch` — invalidating stale tool results

Block IDs are regenerated by BlockNote on every full-document remount. A `[block id="…"]…[/block]` fence that was captured in a tool result on epoch `N` may point at a block that no longer exists on epoch `N+1` (or may exist with completely different content). The host needs a way to know "this tool result describes a different document than the one I'm running."

`state.docEpoch` is the host's answer. It is a monotonically increasing integer starting at 0, and every path that fully replaces the document bumps it (`alongside-notes.html` line 1156):

```js
async function setEditorHTML(html){
  state.docEpoch = (state.docEpoch || 0) + 1;
  // … PM hard-replace …
}
```

The paths that call `setEditorHTML` (and therefore trigger a new epoch) are:

- `commitWorkspace` for `load_note` and `new_note` (`alongside-notes.html` lines 1186-1199).
- `undoWorkspaceChange` for the user-visible undo button (`alongside-notes.html` line 2345).
- `loadMDFile` for Markdown import (`alongside-notes.html` line 3092).
- `#cfgReset` restoring the seed sample (`alongside-notes.html` line 3194).
- Boot-time restoration and conflict resolution against the database (`alongside-notes.html` lines 3807, 3818, 3929).

`state.workspaceRevision` is a separate, finer-grained counter that increments on **every** PM transaction, including ordinary typing (`alongside-notes.html` lines 3863-3864). It guards against a different race: a request started under one workspace being answered after the user has edited it. `callRealAPI` snapshots `{ noteUid, revision, session }` before issuing the HTTP call and throws if any of them changed (`alongside-notes.html` lines 2889-2894). `workspace_revision` is also surfaced to the model in the system prompt so it can correlate tool results with the document they came from (`alongside-notes.html` line 2820).

`docEpoch` is used differently: it travels with each `tool` message in the database as `meta.epoch`. `logExchange` always stamps the current epoch onto the meta JSON:

```js
meta: payload.meta
  ? { ...payload.meta, epoch: state.docEpoch || 0 }
  : { epoch: state.docEpoch || 0 },
```

(`alongside-notes.html` lines 1581-1599.)

When `fetchHistory` reassembles the message stream for a model request, it inspects each `tool` message's `meta.epoch`. If the message is older than the current document, any "first twelve blocks" list it carries is replaced by an expiry notice:

```js
if((toolMeta?.epoch ?? 0) < (state.docEpoch || 0) && /当前文档前12块/.test(content)){
  const notice = "。（该结果来自文档被整体重建之前，其中块 id 已全部失效并省略；当前块索引只以本轮系统提示快照为准）";
  // rewrite obj.error / obj.summary or the raw content
}
```

(`alongside-notes.html` lines 2848-2864.)

Same-epoch messages are passed through unchanged so a model's retry within the same epoch can still self-heal on block IDs it previously saw. The system prompt additionally declares "历史中的块 id 一律作废" — the snapshot in this turn's prompt is authoritative (`alongside-notes.html` line 2822). Together the two rules prevent the failure mode where a model copies stale block IDs from its own older tool messages into a fresh `edit_workspace` call.

## How the four mechanisms interact

```mermaid
sequenceDiagram
  participant U as User
  participant H as Host (alongside-notes.html)
  participant B as Bridge (alongside-bridge.js)
  participant DB as SQLite
  participant M as Model

  Note over H: boot
  H->>H: readCurrentNoteEnvelope() restores noteUid, session, version, html
  H->>B: GET /api/session {note_uid, session}
  H->>B: POST /api/notes/get {note_uid}
  alt envelope html != db html
    H->>U: ask "用本地还是用数据库？"
  else match
    H->>H: setEditorHTML(dbHtml)  // state.docEpoch++
  end
  Note over H: edit (every PM transaction)
  H->>H: state.workspaceRevision++
  H->>B: POST /api/notes {note_uid, expected_version, content_md, content_html}
  B->>DB: SELECT id, note_uid, version FROM notes WHERE note_uid=? AND user=?
  B->>DB: UPDATE notes SET ..., version=version+1 WHERE id=? AND version=?
  alt CAS success
    DB-->>B: 1 row changed
    B-->>H: 200 {version: existing.version + 1}
    H->>H: state.noteVersion = data.version
    H->>H: persistCurrentWorkspace() writes envelope v2
  else CAS miss
    DB-->>B: 0 rows changed
    B-->>H: 409 {error:"note changed", version}
    H->>U: "另一窗口已更新，请刷新处理"
  end
  Note over H: model call
  H->>H: snapshot {noteUid, revision, session}
  H->>B: GET /api/messages?session=…&turns=N
  B-->>H: messages[].meta.epoch stamped at write time
  H->>H: fetchHistory() rewrites stale-epoch tool results
  H->>M: POST /chat/completions { system + history + user }
  M-->>H: tool_calls
  H->>H: executeToolCall → __alongsidePM/BN or /api/*
  H->>B: POST /api/messages {role:"tool", meta:{epoch: state.docEpoch}}
```

## Invariants and failure modes

- **UID never rewrites** — SQLite trigger (`alongside-bridge.js` lines 173-176) and the save route's lookup-by-UID-first ordering (`alongside-bridge.js` lines 458-462).
- **Version never rewrites** — every successful save increments; CAS aborts on mismatch. The host only updates `state.noteVersion` when `state.noteUid === snapshot.noteUid` (`alongside-notes.html` lines 3646-3653).
- **docEpoch never decreases** — `setEditorHTML` is the only incrementer (`alongside-notes.html` line 1156). A late response from a stale UID never decrements it.
- **Envelope is the boot authority** — legacy keys (`alongside.note`, `alongside.session`) are mirrors only; a tab without an envelope cannot prove identity and gets a fresh UID (`alongside-notes.html` lines 1259-1262).
- **Save queue is single-flight** — `saveChain` serializes `performSaveNote`; concurrent debounced saves reuse the latest `expected_version` (`alongside-notes.html` lines 1115-1116, 3633, 3671-3673).
- **Cross-document `edit_workspace` is invalidated** — same-epoch retries keep the inline block list, but post-rebuild epochs replace it with an expiry notice (`alongside-notes.html` lines 2848-2864). The system prompt also states the rule explicitly (`alongside-notes.html` line 2822).
- **Save-before-switch** — `toolLoadNote` and `toolNewNote` first call `toolSaveNote(null, true)` and refuse to switch workspace if the save reports `保存冲突` or `保存失败` (`alongside-notes.html` lines 3614-3618, 3690-3691).
- **Restore is non-destructive on conflict** — `restoreWorkspaceForSession` keeps the local HTML on the screen when it diverges from the database row and surfaces a "保留本地草稿 / 用数据库版本" choice to the user (`alongside-notes.html` lines 3793-3817).

## See also

- `/openwiki/concepts/contracts.md` — the `__alongsidePM` `setEditorHTML` / `settle` pair that backstops the host's `setEditorHTML` adapter; the "new document epoch" paragraph at lines 149-150 documents the same idea.
- `/openwiki/concepts/persistence.md` — companion page (when present) for the broader storage shape.
- `/openwiki/workflows/save-and-cas.md` — end-to-end save/CAS workflow including the `saveChain` queue.
- `/openwiki/workflows/startup-and-restore.md` — envelope-first boot and conflict-resolution path.
- `/openwiki/workflows/ai-tool-roundtrip.md` — how `assistant(tool_calls) → tool(result)` rounds are reassembled across `docEpoch` boundaries.
