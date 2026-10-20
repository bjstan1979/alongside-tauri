# Structured note persistence and async ownership

## Storage contract

`alongside-core.js` is shared by the bridge and browser. `notes.content_json` and
`note_revisions.content_json` contain a versioned document:

```json
{"format":"alongside-blocknote","schema":1,"blocks":["full BlockNote blocks"]}
```

The example's placeholder stands for real blocks with stable IDs, props, rich
inline content, table cells and nested children. JSON is authoritative on load,
refresh and revision restore. Markdown/HTML remain projections for search,
exports, model context and readable diffs, not intermediate storage codecs.
Revision deduplication compares both Markdown and JSON: alignment, cell widths
and other non-Markdown changes must still produce history.

SQLite migration only adds nullable columns; it does not rewrite old notes or
history. Missing JSON uses the existing Markdown-first import. The next normal
editor save upgrades that note. Old revisions remain readable/restorable and
are explicitly identified as Markdown snapshots. Restoring creates a new
revision and preserves the pre-restore JSON in the same CAS transaction.

Unknown schemas and malformed documents fail closed, not by silently reverting
to lossy HTML. A Markdown-only client cannot update an already structured note
(409, refresh required). New notes and unmigrated legacy notes still accept the
legacy API contract. Clients must send projections derived from the same JSON
snapshot; the bridge validates the document but does not run an editor renderer.

Browser envelopes use schema 3 in the existing `alongside.current_note.v2` key,
accept schema 2, and keep the old HTML cache as best-effort compatibility data.
The envelope carries note identity, CAS version, JSON, Markdown and HTML from
the same capture. A localStorage failure does not prevent a database save, and
is never represented as a successful local save.

## Async ownership

`createWorkspaceScope(() => state)` captures UID, session, workspace generation,
and document epoch. `.current()` must be checked after awaited work before UI
or workspace state is changed. A→B→A is a new visit, not the original request.

- Default scopes reject a document replacement; `revision:true` also rejects
  ordinary edits (model context preparation and destructive navigation).
- `document:false` is for save acknowledgements: a full replacement within the
  same note can still advance CAS version, but navigating away invalidates it.
- A named `lane` rejects older requests of the same kind. `.invalidate(lane)`
  invalidates explicitly, such as clearing chat while history is being fetched.
- Scopes cover saves, debounced saves, navigation, chat history, backlinks,
  revision hydration/history/restore, agreements, reply collection and proactive
  and explicit model context. UI dialog selection counters and AbortSignals
  remain additional guards; they are not substitutes for workspace ownership.
- Durable revision writes use their frozen note/content/session even after a
  switch. Only their UI acknowledgement is discarded when stale.

## Save feedback

The “笔记存档” button beside “新建笔记” immediately queues the current snapshot
for database save, using the same identity, CAS and serialized save pipeline.
It does not export a file, create a backup or hide/archive the note. The button
is disabled while its save is pending; success, failure and conflict are explicit.
Automatic local drafts and the five-second debounced database save remain enabled.

The top bar shows local durability independently of database state:
pending, syncing, synced, failed or conflict. Failed synchronization offers a
retry; an online event retries a failed current note. A successful response to
an older snapshot cannot mark a newer draft synced. CAS conflicts never trigger
blind retries. Startup conflicts require choosing a version before saving,
switching away or sending an unload beacon. Conflict actions are one-shot and
scoped to the workspace in which they were offered.

## Verification and rollout

`node scripts/run-tests.cjs browser/data:persistence` uses a disposable bridge/SQLite and real WSL Chrome;
`test/unit/persistence-core.test.js` covers all 16 block types and scope semantics.
The persistence suite is part of `npm test`. No production notes are test data.
All isolated bridge copies must include `alongside-core.js`.

Before activating a release with this additive migration, take a consistent
SQLite backup (not a raw copy of the database while WAL writes are active).
Restart the bridge and refresh browser tabs together. Rolling back to an old
client is not a supported editing path for structured notes; keep the backup
and use a matching code/database snapshot if a full rollback is required.
