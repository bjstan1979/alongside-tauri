---
type: concept
title: Note Identity, docEpoch, Schema-2 Envelope & Revision-Ledger Microstate
description: How a note earns a stable immutable note_uid, how the host persists which note is on screen via the schema-2 envelope (noteUid + id + session + version + html + md), how docEpoch invalidates stale block IDs in old tool results, and how the revision-ledger microstate (state.revisionSeq N / state.agentReadSeq M / state.unreadBlockEvents, alongside read_workspace and note_history) drives pull-based reads so the model never acts on a stale document or a block id from a previous epoch.
tags: [note-uid, doc-epoch, workspace-snapshot, version-cas, local-envelope, identity, revision-ledger, agent-read-seq, read-workspace, note-history]
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# Note Identity, docEpoch, Schema-2 Envelope & Revision-Ledger Microstate

This page describes how a note is identified across edits, sessions, tabs, and the bridge; how the host persists "which note is on screen"; how stale tool results from previous documents are kept out of the model's context; and how the revision-ledger microstate lets the model decide, on every turn, whether it needs to pull a fresh snapshot before acting.

Five coordinated mechanisms carry that identity and freshness:

- **`note_uid`** — an immutable string of the form `n-YYYYMMDD-HHMMSS-<8 hex>` produced by `noteUid()` / `createNoteUid()` and enforced as immutable by a SQLite trigger. Title and session are *never* part of identity.
- **`version` + `expected_version` CAS** — every update bumps `version` by 1 inside a `WHERE version = ?` clause; the server returns `409 note changed` and the caller retries with the latest version.
- **`docEpoch`** — a host-only counter that increments on every full-document replacement; old tool results in the message log carry the epoch they were captured in, and `fetchHistory` post-processes any stale "first twelve blocks" list so the model never acts on a previous document's id list.
- **Schema-2 envelope** — keeps `noteUid + id + session + version + html + md + updatedAt` together in `localStorage` so a refresh restores the same note on the same session without ever touching the bridge; the `md` snapshot is paired with `html` at write time so the boot conflict check can do a byte-equal Markdown comparison instead of a lossy HTML diff.
- **Revision-ledger microstate** — `state.revisionSeq` (the ledger's current `seq`, the freshness signal `N`) and `state.agentReadSeq` (the `seq` at the moment of the model's last `read_workspace`, the freshness signal `M`) plus the bounded ring `state.unreadBlockEvents` together drive a pull-based read model in which the system prompt only carries microstate and the model calls `read_workspace` (which bumps `M`) and `note_history` (which queries the ledger) on demand.

## `note_uid` — the immutable per-note identity

`note_uid` is a single 21-byte string that uniquely names a note. It is generated on both sides:

- Server: `noteUid(dateValue)` in `alongside-bridge.js` lines 26-33 pads `YYYYMMDD-HHMMSS` and appends `crypto.randomBytes(4).toString("hex")`.
- Host: `createNoteUid()` in `alongside-notes.html` lines 1367-1374 produces the same shape using `crypto.getRandomValues` (with a `Math.random` fallback for non-secure contexts).

The format is enforced by regex `/^n-\d{8}-\d{6}-[a-f0-9]{8}$/` on every code path that accepts a UID:

- `POST /api/session` rejects malformed UIDs (`alongside-bridge.js` lines 480-481).
- `POST /api/notes` rejects malformed UIDs (`alongside-bridge.js` lines 516-517).
- The schema-2 envelope reader silently drops anything that isn't `schema === 2 && typeof html === "string"` (`alongside-notes.html` lines 1361-1366).

The database makes the UID immutable with a `BEFORE UPDATE OF note_uid` trigger that raises `ABORT` whenever a save tries to rewrite an existing row's UID (`alongside-bridge.js` lines 218-221). Legacy notes that pre-date the column are backfilled on boot — one UID per row, never deduped by title, never deleted (`alongside-bridge.js` lines 172-178). If an early experimental database ever produced duplicate UIDs, the second-and-later rows get fresh UIDs while the first keeps the original identity (`alongside-bridge.js` lines 180-188).

Title is intentionally **not** part of identity. The save route's lookup is "first by `note_uid` (preferred), then by `id` (legacy), never by title or session" (`alongside-bridge.js` lines 518-525). Two notes with the same title coexist, and `POST /api/notes/get` returns `409` with a `candidates` array when title or session matches more than one row (`alongside-bridge.js` lines 568-575).

## `version` + `expected_version` — the compare-and-set save protocol

Each row carries a monotonically-increasing `version INTEGER NOT NULL DEFAULT 1`. Updates never blindly overwrite — they require the caller to send the `version` they last saw, and the bridge enforces equality with `WHERE version = ?`:

```text
client sends               body { note_uid, expected_version, session, title, content_md, content_html }
bridge lookup              SELECT id, note_uid, version FROM notes WHERE note_uid=? AND user=?
envelope CAS               UPDATE notes SET ... version=version+1, updated_at=... WHERE id=? AND user=? AND version=?
```

Source: `alongside-bridge.js` lines 504-544.

Failure paths all surface the current row's `version` so the caller can retry without a separate read:

- **No `title`/`content_md`** → `400 { error: "title and content_md required" }` (`alongside-bridge.js` line 506).
- **`note_uid` present, no row matches** → fall through to insert with `INSERT ... VALUES (..., 1)` (`alongside-bridge.js` lines 539-544); if the UID already exists in another user's row, the response is `409 { error: "note_uid already exists" }` (`alongside-bridge.js` line 537-538).
- **`note_uid` matches, no `expected_version`** → `409 { error: "expected_version required for existing note", version: existing.version }` (`alongside-bridge.js` lines 527-528).
- **`expected_version` mismatches** → `409 { error: "note changed", version: existing.version }` (`alongside-bridge.js` lines 529-530).
- **CAS row update affects zero rows** (race between the read and the update) → `409 { error: "note changed" }` (`alongside-bridge.js` line 534).
- **`note_uid` matches a different `id` in the body** → `409 { error: "note identity mismatch", id, note_uid }` (`alongside-bridge.js` line 524).

On success the bridge returns `{ ok: true, id, note_uid, version: existing.version + 1, updated: true }` for updates and `version: 1` for first-time inserts (`alongside-bridge.js` lines 535, 544). The host's `performSaveNote` consumes that payload, updates `state.noteId / state.noteVersion` and re-posts the current `(session, note_uid)` to `/api/session` **only when the response belongs to the current note** (`state.noteUid === snapshot.noteUid`), and explicitly does **not** mutate local identity if a late response carries a stale UID (`alongside-notes.html` lines 5235-5257):

```js
if(state.noteUid === snapshot.noteUid){
  apiFetch("/api/session", ...);
  state.noteId = data.id;
  state.noteVersion = data.version;
  persistCurrentWorkspace();
}
```

Concurrent debounced saves are serialized through a single `saveChain` Promise (`alongside-notes.html` lines 1583 and 5286-5289). The queue increments `savePending` at enqueue and decrements it in `finally`, swallowing rejections so one failed write cannot stall the next:

```js
const next = saveChain.then(run, run).finally(() => { savePending = Math.max(0, savePending - 1); });
saveChain = next.catch(() => {});
```

`flushBeforeUnload` always calls `persistCurrentWorkspace(html)` first and refuses to send a beacon when `state.restoringRevision` is true or `savePending > 0`, so the local envelope stays authoritative and the next tab recovers the latest visible state even if a debounced save is in flight (`alongside-notes.html` lines 1587-1617). Before any save is queued, `toolSaveNote` captures a fresh `saveHtml = workspaceHTML()` snapshot and refuses to persist if the document text contains the React UI-text fingerprints `"⊞ 图表 ("` or `"◆ Mermaid Diagram"` — strings that only appear in a document whose custom blocks have been degraded to interface text — emitting a toast and a `save_guard` error log so a corrupted document cannot overwrite a healthy one in the database (`alongside-notes.html` lines 5267-5289).

## The schema-2 envelope — the host's snapshot of "what's on screen"

`localStorage["alongside.current_note.v2"]` is the authoritative source of which note a tab is showing. It is written by `persistCurrentWorkspace(html, md)` (`alongside-notes.html` lines 1712-1727):

```js
let mdCur = md;
if(mdCur == null){ try{ mdCur = window.__alongsidePM?.docToMarkdown?.() ?? null; }catch(e){ mdCur = null; } }
const envelope = {
  schema: 2,
  noteUid: state.noteUid,
  id: state.noteId,
  session: state.session,
  version: state.noteVersion,
  html,
  md: mdCur,
  updatedAt: new Date().toISOString(),
};
localStorage.setItem(CURRENT_NOTE_KEY, JSON.stringify(envelope));
localStorage.setItem("alongside.note", html);             // legacy-compat mirror
localStorage.setItem("alongside.session", state.session); // legacy-compat mirror
```

The legacy keys (`alongside.note`, `alongside.session`) are still written so old tabs can downgrade gracefully, but the envelope is the authoritative source. `readCurrentNoteEnvelope()` enforces the schema-2 contract and drops anything that does not match (`alongside-notes.html` lines 1361-1366). The `md` field is captured in the same instant as `html` (both read from the editor at the moment of persistence) and is what `restoreWorkspaceForSession` later diffs against `notes.content_md` to detect local-vs-DB divergence without falling back to lossy HTML normalization (`alongside-notes.html` lines 5440-5447). The envelope also drives boot-time restoration:

- If an envelope exists, `state.noteUid / noteId / noteVersion / session` are restored from it via `loadNote()` (`alongside-notes.html` lines 1759-1784).
- If only legacy HTML exists with no envelope, the host assigns a *fresh* UID to it — the legacy HTML cannot prove any database identity, and binding it to another note's UID would silently merge drafts (`alongside-notes.html` lines 1767-1770).
- The envelope is the first thing `boot()` touches; the bridge is only consulted to (a) reconcile the current `(session, note_uid)` for the user, (b) verify the local HTML matches the database row, and (c) handle conflicts by asking the user (`alongside-notes.html` lines 5389-5474, 5564-5584).
- `restorePersistentSession` keeps legacy-HTML-only boots from binding to the bridge's stored session — when no envelope exists, both `session` and `note_uid` are minted locally so the visible draft cannot be linked to another note's conversation (`alongside-notes.html` lines 5395-5417).

`beforeunload` always calls `persistCurrentWorkspace` *before* any beacon, so even if the beacon races a 5-second debounced save, the local snapshot is up to date and the next tab will recover the visible state (`alongside-notes.html` lines 1587-1617, `window.addEventListener("beforeunload", flushBeforeUnload)` at line 1618). The per-UID `agentReadSeq` ring lives at a separate `localStorage` key (`alongside.readSeq` with `schema:2`); see the [revision-ledger microstate section](#revision-ledger-microstate--n-m-and-unread-block-events) for the persistence shape.

## `docEpoch` — invalidating stale tool results

Block IDs are regenerated by BlockNote on every full-document remount. A `[block id="…"]…[/block]` fence that was captured in a tool result on epoch `N` may point at a block that no longer exists on epoch `N+1` (or may exist with completely different content). The host needs a way to know "this tool result describes a different document than the one I'm running."

`state.docEpoch` is the host's answer. It is a monotonically increasing integer starting at 0, declared alongside the rest of the lifecycle state (`alongside-notes.html` line 1390), and every path that fully replaces the document bumps it (`alongside-notes.html` line 1628):

```js
async function setEditorHTML(html, reason){
  cancelProactive();
  /* 全量替换前若有未决提案：隐式确认转正（提案内容已在本工作区，此刻替换是有意为之） */
  if(activeProposal) confirmProposal("superseded");
  /* 全量替换 = 文档代际 +1：此后历史消息里的块 id / 内嵌索引都属于旧文档（撤销/重载/换笔记/replace_all 都走这里） */
  state.docEpoch = (state.docEpoch || 0) + 1;
  state.systemReplacing = true;   // 系统窗口：期间变更不记 user 修订
  try{ return await setEditorHTMLInner(html, reason); }
  finally{ state.systemReplacing = false; resetProactiveContext(); }
}
```

`setEditorHTML` is the only incrementer. The call sites that drive it are:

- `commitWorkspace` for `load_note` and `new_note` — wraps `setEditorHTML(html)` then swaps `state.noteUid / noteId / noteVersion / session`, reloads the agent-read-seq for the new note, refreshes the ledger seq, and writes a `system` revision (`alongside-notes.html` lines 1672-1702).
- `undoWorkspaceChange` (the user-visible "撤销修改" button after an `edit_workspace` proposal) (`alongside-notes.html` line 3220).
- `undoProposalBlocks` (the user-visible "撤销" inside a still-open proposal preview) (`alongside-notes.html` line 2169).
- `loadMDFile` for Markdown import (`alongside-notes.html` line 4307, summary "恢复旧版本").
- `#cfgReset` restoring the seed sample (`alongside-notes.html` line 4410, summary "恢复示例笔记").
- The boot-time restoration via `restoreWorkspaceForSession`, which calls `setEditorHTML` once on the resolved `dbHtml` (line 5470) and again when the user picks "用数据库版本" in a conflict prompt (lines 5459, 5577).
- The revision-detail dialog's "恢复旧版本" action, which calls `setEditorHTML` with the restored content after a successful CAS restore on the bridge (`alongside-notes.html` line 4307 — note `loadMDFile` and the restore dialog share this same call shape via `mdToNoteHTMLSafe`; the dialog path is in `commitWorkspace` at line 4782).

`state.workspaceRevision` is a separate, finer-grained counter that increments on **every** PM transaction, including ordinary typing (`alongside-notes.html` lines 1664 and 1668 inside `setEditorHTMLInner`, lines 5516 and 5525 inside the PM island mount). It guards against a different race: a request started under one workspace being answered after the user has edited it. `callRealAPI` snapshots `{ noteUid, revision, session }` before issuing the HTTP call and throws "workspace context changed before request; retry" if any of them differ at response time (`alongside-notes.html` lines 4088-4097). `workspace_revision` is also surfaced to the model in the system prompt so it can correlate tool results with the document that produced them (`alongside-notes.html` line 3984).

`docEpoch` is used differently: it travels with each `tool` message in the database as `meta.epoch`. `logExchange` always stamps the current epoch onto the meta JSON:

```js
meta: payload.meta
  ? { ...payload.meta, epoch: state.docEpoch || 0 }
  : { epoch: state.docEpoch || 0 },
```

(`alongside-notes.html` lines 2103-2121 — every call site such as `addAIMsg`, `addUserMsg`, the assistant `tool_calls` log at line 2793, and `handleToolCalls`' `tool_result` log at line 2810 flows through this same epoch-stamping body.)

When `fetchHistory` reassembles the message stream for a model request, it inspects each `tool` message's `meta.epoch`. If the message is older than the current document, any "当前文档前12块" list it carries is replaced by an expiry notice:

```js
if((toolMeta?.epoch ?? 0) < (state.docEpoch || 0) && /当前文档前12块/.test(content)){
  const notice = "。（该结果来自文档被整体重建之前，其中块 id 已全部失效并省略；当前块索引只以本轮系统提示快照为准）";
  // rewrite obj.error / obj.summary or the raw content
}
```

(`alongside-notes.html` lines 4040-4051.) The same-epoch path passes through unchanged so a model's retry within one epoch can still self-heal on block IDs it previously saw. The system prompt additionally declares "read_workspace 之外的任何历史 id 一律作废" — the snapshot in this turn's prompt is authoritative (`alongside-notes.html` line 3409). Together the two rules prevent the failure mode where a model copies stale block IDs from its own older tool messages into a fresh `edit_workspace` call.

## Revision-ledger microstate — N, M, and unread block events

The v2 architecture moved the document snapshot out of the system prompt and into a pair of pull-side tools (`read_workspace` and `note_history`). The decision of *whether* to pull is driven by a tiny piece of microstate carried in every system prompt: a freshness header built from `state.revisionSeq` (the current `seq` for the active note, "N") and `state.agentReadSeq` (the `seq` at the moment of the model's last `read_workspace`, "M"), plus a bounded ring of block-level change events that survived since `M`.

### State fields

All four fields live on the single `state` object, alongside `docEpoch`, `workspaceRevision`, and the lifecycle flags `toolExecuting`, `systemReplacing`, and `booted`:

```js
revisionSeq: null,        // 修订账本当前 seq（微状态新鲜度信号 N）
agentReadSeq: null,       // agent 上次 read_workspace 时的修订号（微状态 M）
lastBlocks: null,          // 上次入账时的块签名基线（写入修订时据此算块差异）
unreadBlockEvents: [],     // agent 未读的块级变更事件（{seq,id,type,act,origin}），微状态渲染用
toolExecuting: false,     // agent 工具执行窗口（用户输入熔断旗：窗口内变更不记 user 修订）
systemReplacing: false,   // setEditorHTML 全量替换窗口
booted: false,            // 启动播种期不写修订
```

(`alongside-notes.html` lines 1391-1398.)

- **`state.revisionSeq` (N)** is the ledger's most recent `seq` for the active note. It is bumped by every successful `writeRevision` (`alongside-notes.html` lines 2321-2322, gated by `state.noteUid === uid` so a late response from a stale UID never pollutes the current note's N), refreshed at boot by `refreshRevisionSeq` (`alongside-notes.html` lines 2338-2346, called from boot at 5568 and from `commitWorkspace` at 1693), refreshed again inside `commitWorkspace` after the new note is committed, reset to `0` for a fresh note before the ledger row exists (`alongside-notes.html` line 1696), and pulled forward one final time at the end of `toolNewNote` via `refreshRevisionSeq` (`alongside-notes.html` line 5355).
- **`state.agentReadSeq` (M)** is the ledger `seq` at the moment the model last called `read_workspace`. It starts `null` ("never read"), is set by `saveAgentReadSeq(state.revisionSeq ?? 0)` inside the `read_workspace` runner (`alongside-notes.html` lines 2382-2389), and is persisted per-`note_uid` in `localStorage.alongside.readSeq` (`schema: 2`) so the freshness signal survives a page reload — `loadAgentReadSeq` looks it up by `state.noteUid` (`alongside-notes.html` lines 2369-2381) and `commitWorkspace` calls it after the note swap so the per-note memory is correct from the first prompt of the new note (`alongside-notes.html` line 1691). The store accepts both the v2 `{ schema: 2, notes: { [uid]: seq } }` shape and a legacy single-note `{ note_uid, seq }` shape for forward compatibility (`alongside-notes.html` lines 2370-2376).
- **`state.lastBlocks`** is the block signature captured at the moment of the last `writeRevision` so the next non-system `writeRevision` can compute a `diffBlocks(lastBlocks, currentSignature)` and only the actually-changed blocks become `blocks_json` (`alongside-notes.html` lines 2310-2311, 2323, 2366). The signature itself is built by `blocksSignature()` which walks the live BN document, returning `{ id, type, text }` triples (with row/cell text joined for tables and source text for diagrams/mindmaps) — see `alongside-notes.html` lines 2133-2150.
- **`state.unreadBlockEvents`** is a bounded ring (last 60 entries) of `{seq, id, type, act, origin}` entries. It is appended to by every successful non-system `writeRevision` whose server response was not `skipped` (`alongside-notes.html` lines 2324-2328, trimmed at 60), cleared and re-hydrated at boot by `refreshRevisionSeq` (`alongside-notes.html` lines 2349-2366) which replays revisions with `since_seq = state.agentReadSeq` from the bridge and reconstructs the entries from each row's `blocks_json` `改/增/删` slices. The system-prompt renderer shows at most six entries, deduped by `id+act`, with a "(等 N 处，note_history 可查全)" hint when truncated (`alongside-notes.html` lines 3993-4010).

### The revision ledger itself

The microstate above is a client-side mirror of the `note_revisions` table on the bridge:

```sql
CREATE TABLE note_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  note_uid TEXT NOT NULL,
  seq INTEGER NOT NULL,              -- 每篇笔记内自增（写入时原子分配）
  origin TEXT NOT NULL,              -- user | agent | system（归因铁律：未分类不入账）
  actor TEXT NOT NULL,               -- 你 | 并肩 | 系统
  turn_id TEXT,                      -- agent 修订绑定的回合（messages 外键，对话关联）
  request_id TEXT,
  tool_name TEXT,
  summary TEXT,                      -- 人读摘要：操作描述 / 系统原因
  content_md TEXT NOT NULL,          -- 全量快照（MediaWiki 范式，diff 现算）
  content_len INTEGER,
  blocks_json TEXT,                  -- 块级绑定（一期半）：{改:[{id,type,before,after}],增:[…],删:[…]}
  created_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(user, note_uid, seq)
);
```

The table also carries `session`, `source_message_id`, and `restored_from` columns (added by an incremental migration at `alongside-bridge.js` lines 164-167) so the ledger can be filtered by conversation, joined back to the message that originated a user revision, and flagged when a row is created by the revision-restore dialog rather than a live edit. The bridge exposes three endpoints:

- `POST /api/note-revisions` (`alongside-bridge.js` lines 619-659) — write; requires `note_uid + content_md + origin`; refuses with `404 "笔记不存在，修订不入账（防孤儿账目）"` if no matching note row exists; dedupes against the last revision's `content_md` and returns `{ ok:true, skipped:true, seq }` when identical; accepts `blocks` as `{改/增/删:[{id,type,before?,after?}]}` (or `changed/added/removed`) and writes the trimmed JSON to `blocks_json`, falling back to `null` if the payload exceeds 12 000 characters; accepts `source_message_id` only with `origin: "user"` (and the message must exist as a non-empty assistant turn in the same user scope); accepts `turn_id`/`request_id`/`tool_name`/`summary`/`session` for trace metadata; atomically allocates `seq = (last?.seq ?? 0) + 1`; trims rows beyond 500 per note.
- `GET /api/note-revisions?note_uid=…[&limit=1..200][&before_seq=][&since_seq=][&block_id=]` (`alongside-bridge.js` lines 662-675) — list; the optional `block_id` performs a coarse substring match (`blocks_json.includes(blockId)`) for prefix lookups and the tool layer then does the exact `startsWith` against each side of the diff.
- `GET /api/note-revisions/get?id=…[&note_uid=][&context=3..10]` (`alongside-bridge.js` lines 678-707) — single revision plus the previous `content_md` (for client-side diff), and a chat-turn group joined by `turn_id` when present, plus `before`/`after` neighbour messages from the same session.

### Writes — `writeRevision`, `revisionChain`, and the three origins

All ledger writes go through `writeRevision`, which freezes the snapshot and the block signature at call time, derives a `diffBlocks` against `state.lastBlocks`, then enqueues onto a single `revisionChain` Promise (`alongside-notes.html` lines 2294-2336). The signature is captured from the live PM document immediately, not later when the network turn comes around — this is the racetight that prevents a note switch from leaking one note's content into another note's ledger row (`alongside-notes.html` lines 2300-2307).

Three callers feed the ledger, matching the three `origin` values:

- **`origin: "agent"`** is written by the `executeToolCall` dispatcher for every `DOC_TOOLS` entry on success (called at `alongside-notes.html` line 2265 inside `confirmProposal("applied")` for explicitly-applied `edit_workspace` proposals; the actual `writeRevision` call passes `tool_name: "edit_workspace"`, `turn_id: p.turnId`, `request_id: p.requestId`).
- **`origin: "user"`** is written by `flushPendingUserRevision` after 800 ms of idle PM activity (`alongside-notes.html` lines 2392-2396) and inline by `offerReplyAppend` after the user adds an assistant reply to the document (`alongside-notes.html` lines 2467-2475, summary "收录并肩回复", with `source_message_id` for cross-message join). The `onPossibleUserEdit` trigger early-returns during `state.toolExecuting`, `state.systemReplacing`, an open `activeProposal`, and before `state.booted`, so agent-execution window changes, full-document replacement changes, proposal-stage edits, and the startup seed never pollute the user ledger (`alongside-notes.html` lines 2398-2406).
- **`origin: "system"`** is written from `setEditorHTMLInner` on every successful replacement (`alongside-notes.html` line 1641 via `doRev`), from `commitWorkspace` after a note swap when `note.skipRevision !== true` (`alongside-notes.html` line 1694), and from `toolNewNote` after the new note row exists (`alongside-notes.html` line 5357). System writes pass `blocks: null` because a full replacement invalidates block ids and there is no meaningful block-level diff to record (`alongside-notes.html` line 2311).

A late response from a stale `noteUid` never bumps the current note's `N`: `writeRevision` checks `state.noteUid === uid` before assigning `d.revision_seq` to `state.revisionSeq` and before pushing into `unreadBlockEvents` (`alongside-notes.html` lines 2321-2329). The chain rejects on error but swallows the rejection so one failed write cannot stall the next (`alongside-notes.html` lines 2333-2334).

### Microstate rendering in the system prompt

The pull-side prompt header (`buildSystemPrompt`, `alongside-notes.html` lines 3961-3991) carries the constant identity, title, anchor ids, word count, and a freshness line built from N and M:

```text
【工作区微状态（正文全文不在本提示里，需要时调用 read_workspace）】
修订 #N；freshness
未读块变更：表格 8f3a24b1(改·并肩) · 图片 b7c2…(删·你)（等 N 处，note_history 可查全）
锚点1: … 锚点2: …
正文约 N 字；修改历史可用 note_history 查询。
```

The freshness verdict is computed at `alongside-notes.html` lines 3975-3979 from `state.revisionSeq` and `state.agentReadSeq`:

- `N == null` → "账本未知（桥接不可达时正文以 read_workspace 实读为准）"
- `M == null` → "本会话尚未读取过，动文档前必须先 read_workspace"
- `N > M` → "自你上次读取后有 (N − M) 次修改——本轮涉及文档必须先 read_workspace"
- otherwise → "无未读修改"

The "未读块变更" line is rendered by `unreadBlocksLine` from the filtered `state.unreadBlockEvents` ring; it returns nothing when `M == null` (since the list could be enormous on first read) and at most six entries when `M` is set (`alongside-notes.html` lines 3993-4010). Each entry shows a localized block type (table → "表格", image → "图片", heading → "标题", diagram → "图表", mindmap → "导图", etc., per `BLOCK_TYPE_LABEL` at lines 2131-2132), the 8-character block-id prefix, the action (`改/增/删`), and the actor (`并肩` for `agent` origin, `你` for `user` origin).

The discipline paragraphs (`OPS_PROMPT`, `alongside-notes.html` lines 3390-3429) reinforce the pull-side contract in prose. The relevant tool-usage rules are at lines 3409-3414: "本轮要修改、整理、引用笔记具体内容前，先调用 read_workspace 取当前快照与块 id（系统提示只带微状态，不带全文）；微状态显示'自你上次读取后有修改'时尤其必须。read_workspace 之外的任何历史 id 一律作废。" and "回答涉及笔记内容或其历史（写了什么/改成什么样/之前是什么/谁改的/什么时候改的）时，必须先 read_workspace 或 note_history 取事实再回答；手里没有事实就不作答、不猜测."

## Pull-side read tools — `read_workspace` and `note_history`

Two tools in `TOOL_REGISTRY` are the model's only window onto document body and revision history:

- **`read_workspace`** returns the same `[block id="…" index="…" anchor1 anchor2]…[/block]` snapshot that v1 used to inline, but only when the model asks. It calls `workspaceSnapshotText()` (`alongside-notes.html` lines 3321-3350), which enumerates the BN document, attaches block ids and anchor markers, strips any user-injected `[block …]` fences to defeat prompt injection, and truncates the oldest blocks (anchors and recent content stay) when the document exceeds `SNAPSHOT_LIMIT = 24000` characters. The runner side-effects `state.agentReadSeq` so the next prompt can compare N and M again (`alongside-notes.html` lines 3075-3085).
- **`note_history`** exposes the ledger through three actions (`alongside-notes.html` lines 3086-3183):
  - `action: "list"` (default `limit=30`, capped at 100) — recent revisions with per-row block-level summaries like `改表格(8f3a24b1)、增图片(b7c2…)`, decoded from `blocks_json` (the `BLOCK_TYPE_LABEL` map at `alongside-notes.html` line 2131 is reused for type names).
  - `action: "detail"` with `id` — the full revision row plus `prev_content_md` (for client-side diff), the chat `turn` group joined by `turn_id`, and `before`/`after` neighbour messages.
  - `action: "block"` with `block_id` — every revision where a block-id prefix appears, with the `改/增/删` slice extracted and the per-block `before`/`after` text rendered. The bridge does a coarse `blocks_json.includes(blockId)` substring filter (`alongside-bridge.js` line 673); the tool then runs an exact `startsWith` on each side of the diff.

Both tools are read-only, do not bump `state.docEpoch`, and their results are exempt from `docEpoch`-based rewriting because the model never embeds an inline block list in them — the 12-block self-healing list only appears inside `edit_workspace` failure strings, which `fetchHistory` continues to rewrite for the older-epoch case (`alongside-notes.html` lines 4040-4051).

## How the mechanisms interact

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
sequenceDiagram
  participant U as User
  participant H as Host (alongside-notes.html)
  participant I as Island (alongside-pm.js)
  participant B as Bridge (alongside-bridge.js)
  participant M as Model

  Note over H: boot
  H->>H: loadNote() reads envelope (noteUid + id + session + version + html + md) → state + editorSeed
  H->>H: restorePersistentSession() reconciles bridge (session, note_uid)
  H->>B: POST /api/notes/get {note_uid}
  H->>H: restoreWorkspaceForSession() compares envelope.md vs notes.content_md
  alt envelope.md != notes.content_md
    H->>H: state._conflictPending = {noteTitle, updatedAt, dbHtml}
    H->>H: schedule 1500ms fallback timer to surface the prompt
    Note over H: if boot takes too long, the fallback fires during restoreHistory
  else match
    H->>H: setEditorHTML(dbHtml)  // state.docEpoch++
  end
  H->>B: GET /api/messages?session=…&turns=N  // restoreHistory replays last 20 turns
  H->>B: GET /api/note-revisions?note_uid=…&limit=1  // N
  H->>B: GET /api/note-revisions?note_uid=…&since_seq=M&limit=30  // 水合 unreadBlockEvents
  H->>H: loadAgentReadSeq() → M
  alt state._conflictPending still set
    H->>U: ask "保留本地草稿 / 用数据库版本" via two click buttons
    opt user picks 用数据库版本
      H->>H: setEditorHTML(c.dbHtml)  // state.docEpoch++ again
    end
  end
  Note over H: edit (every PM transaction)
  H->>H: state.workspaceRevision++
  alt user idle 800ms
    H->>B: POST /api/note-revisions {origin:"user", content_md, blocks}  // revisionChain
    B-->>H: {revision_seq: N+1}
    H->>H: state.revisionSeq = N+1; push unreadBlockEvents
  end
  alt debounced 5s save
    H->>H: toolSaveNote captures snapshot, refuses if "⊞ 图表 (" / "◆ Mermaid Diagram" present
    H->>H: persistCurrentWorkspace(snapshot.html, snapshot.md) writes schema-2 envelope + mirrors
    H->>B: POST /api/notes {note_uid, expected_version, content_md, content_html}  // saveChain
    B->>B: UPDATE notes SET version=version+1 WHERE id=? AND version=?
    alt CAS success
      B-->>H: 200 {version: existing.version + 1}
      H->>H: state.noteVersion = data.version (only when state.noteUid === snapshot.noteUid); persistCurrentWorkspace()
    else CAS miss
      B-->>H: 409 {error:"note changed", version}
      H->>U: "保存冲突：另一窗口已更新，请刷新处理"
    end
  end
  Note over H: model call
  H->>H: snapshot {noteUid, revision, session}
  H->>H: buildSystemPrompt() → 头部含 N/M/freshness/未读块变更
  H->>B: GET /api/messages?session=…&turns=N
  B-->>H: messages[].meta.epoch stamped at write time
  H->>H: fetchHistory() rewrites stale-epoch tool results
  H->>M: POST /chat/completions { system + history + user }
  alt model chose to pull
    M-->>H: tool_calls: [read_workspace]
    H->>I: __alongsideBN.getDocument + blockToMarkdown
    I-->>H: [block id=… index=…]…[/block]
    H->>H: saveAgentReadSeq(state.revisionSeq)  // M := N
    H->>M: tool(result: read_workspace)
  end
  M-->>H: tool_calls: [edit_workspace]
  H->>I: __alongsidePM.applyWorkspaceOps(view, ops)
  H->>B: POST /api/note-revisions {origin:"agent", tool_name, turn_id, request_id, blocks}  // revisionChain
  B-->>H: {revision_seq: N+1}
  H->>H: state.revisionSeq = N+1; push unreadBlockEvents
  H->>B: POST /api/messages {role:"tool", meta:{epoch: state.docEpoch}}
```

## Invariants and failure modes

- **UID never rewrites** — SQLite trigger (`alongside-bridge.js` lines 218-221) and the save route's lookup-by-UID-first ordering (`alongside-bridge.js` lines 518-525).
- **Version never rewrites** — every successful save increments; CAS aborts on mismatch. The host only updates `state.noteId / state.noteVersion` and re-posts the bridge session when `state.noteUid === snapshot.noteUid` (`alongside-notes.html` lines 5238-5258).
- **docEpoch never decreases** — `setEditorHTML` is the only incrementer (`alongside-notes.html` line 1628). A late response from a stale UID never decrements it.
- **Envelope is the boot authority** — legacy keys (`alongside.note`, `alongside.session`) are mirrors only; a tab without an envelope cannot prove identity and gets a fresh UID and a freshly-minted `session` so the visible draft cannot be linked to another note's conversation (`alongside-notes.html` lines 1767-1770, 5395-5417).
- **Save queue is single-flight** — `saveChain` serializes `performSaveNote`; concurrent debounced saves reuse the latest `expected_version`. `flushBeforeUnload` refuses its beacon when `state.restoringRevision` or `savePending > 0` so the local envelope stays authoritative (`alongside-notes.html` lines 1583-1617, 5286-5289).
- **Save-before-switch** — `toolLoadNote` calls `toolSaveNote(null, true)` first and refuses to switch the workspace if the save reports `保存冲突` or `保存失败`; `toolNewNote` does the same and refuses to commit the new identity on save failure, preventing a half-committed identity drift between local envelope, server state, and the visible editor (`alongside-notes.html` lines 5351-5354).
- **Restore is non-destructive on conflict** — `restoreWorkspaceForSession` keeps the local HTML on the screen when it diverges from the database row and surfaces a "保留本地草稿 / 用数据库版本" choice to the user via two click buttons in the conversation stream (`alongside-notes.html` lines 5448-5468, 5572-5584). The conflict prompt can be deferred if `restoreHistory` has not yet finished: when a conflict is detected, `restoreWorkspaceForSession` stashes `{ noteTitle, updatedAt, dbHtml }` on `state._conflictPending` and arms a 1500 ms fallback timer that surfaces the prompt in the conversation stream. `boot` re-checks `state._conflictPending` after `await restoreHistory()` returns, so if the history replay finishes within 1500 ms the prompt is shown after the recovered messages and is not buried by them; if the replay takes longer, the fallback timer fires first and the boot re-check bails because `_conflictPending` has already been cleared (`alongside-notes.html` lines 5448-5468, 5564-5584). Comparison prefers byte-equal `envelope.md` vs `notes.content_md` (both produced by `docToMarkdown` at save time) and falls back to whitespace- and `data-block-id`-normalized HTML only when the envelope has no `md` field (legacy tab upgrading on first hard reload, `alongside-notes.html` lines 5440-5447).
- **Cross-document `edit_workspace` is invalidated** — same-epoch retries keep the inline block list, but post-rebuild epochs replace it with an expiry notice (`alongside-notes.html` lines 4040-4051). The system prompt also states the rule explicitly (`alongside-notes.html` line 3409).
- **Ledger write is racetight** — `writeRevision` freezes `content_md` and the block signature at call time, not at network turn, so a note switch inside the 800 ms user-edit merge window cannot leak the new note's body into the old note's ledger row (`alongside-notes.html` lines 2299-2307, 2402-2406).
- **Origin defaults to user** — the user-merge trigger early-returns during `state.toolExecuting`, `state.systemReplacing`, an open `activeProposal`, and before `state.booted`, so agent-window edits, full-document replacements, proposal-stage edits, and the startup seed are correctly attributed and never double-booked (`alongside-notes.html` lines 2398-2406).
- **Pull-side freshness is data-driven** — the system prompt's "自你上次读取后有 k 次修改" verdict is computed from `N > M` (`alongside-notes.html` lines 3975-3979); `M` is per-`note_uid` in `localStorage.alongside.readSeq` so the count survives a reload (`alongside-notes.html` lines 2369-2389, 1691).
- **Late response cannot pollute microstate** — `writeRevision` and `performSaveNote` both gate `state.noteUid === uid` before mutating `state.revisionSeq` / `state.noteVersion` / `state.noteId` (`alongside-notes.html` lines 2321-2329, 5252-5258).
- **Save guard refuses corrupted documents** — the React UI-text fingerprints `"⊞ 图表 ("` and `"◆ Mermaid Diagram"` indicate a degraded custom block and are never present in a healthy `docToHTML`; when detected, `toolSaveNote` emits a toast and a `save_guard` error log instead of queueing the save (`alongside-notes.html` lines 5271-5280).

## See also

- `/openwiki/concepts/contracts.md` — the `__alongsidePM` `setEditorHTML` / `settle` pair that backstops the host's `setEditorHTML` adapter; the "Read-only companions in the revision-ledger v2" section enumerates `read_workspace` and `note_history` from the contract side.
- `/openwiki/concepts/persistence.md` — companion page for the broader storage shape, including the `alongside.readSeq` schema-2 envelope under "Browser `localStorage` keys".
- `/openwiki/workflows/save-and-cas.md` — end-to-end save/CAS workflow including the `saveChain` queue and `flushBeforeUnload`.
- `/openwiki/workflows/startup-and-restore.md` — envelope-first boot and conflict-resolution path.
- `/openwiki/workflows/ai-tool-roundtrip.md` — how `assistant(tool_calls) → tool(result)` rounds are reassembled across `docEpoch` boundaries and how the pull-side freshness verdict (`N > M`) drives `read_workspace` before `edit_workspace`.
