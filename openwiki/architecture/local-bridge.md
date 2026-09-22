---
type: architecture
title: Local Bridge — SQLite Persistence, Memory, Image & Search
description: How the Node.js alongside-bridge.js serves the static note UI over a strict whitelist, persists notes/messages/events/note_revisions/note_agreements/memories in SQLite with per-user isolation, exposes the note-lifecycle revision ledger through /api/note-revisions (with conversation pagination and restore), gates /api/* behind an owner-token or user-token auth model with CORS allowlist, stores cross-session memory in the memories table, and delegates image generation to mmx and web search/extract to AnySearch.
tags: [bridge, node, sqlite, persistence, multi-user, auth, cors, image-generation, web-search, memory, whitelist, revision-ledger, note-lifecycle, note-agreement, restore]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
---

# Local Bridge: SQLite Persistence, Memory, Image & Search

`alongside-bridge.js` is the Node.js HTTP service that runs alongside the in-browser note UI. It is the only piece of the system that performs persistent I/O on the host machine: SQLite writes for notes, conversation messages, run logs, **the per-note revision ledger**, the per-note writing agreement, and per-user cross-session memory; file I/O for dropped images; and two outbound CLI calls (`mmx` for image generation, `python3 anysearch_cli.py` for web search and page extraction). The page UI in `alongside-notes.html` talks to this bridge exclusively over `/api/*` and uses the static-file endpoints for the HTML/CSS/JS bundle and rendered images (`alongside-bridge.js` lines 1-10, 898-952).

The bridge listens on `PORT` (default `8787`, `alongside-bridge.js` line 21) at `HOST` (default `0.0.0.0`, line 22; `ALONGSIDE_HOST=127.0.0.1` to restrict to loopback). On boot it auto-creates `alongside.db` if missing, prints the auth token to the terminal, and writes `.alongside-token` next to the script with mode `0600` (lines 39-55, 954-959). Legacy file-form memories (`memory.md`, `memory-<uid>.md`) are migrated into the `memories` table on first boot, with the source files renamed `<name>.migrated` as a local-only backup (lines 232-250).

## Responsibilities and entrypoints

| Entry | Path / line | Purpose |
|---|---|---|
| Static UI | `/`, `/alongside-notes.html`, `/alongside-pm.js`, `/alongside-md.js`, `/alongside-pm.css`, `/vendor/mermaid.min.js` | Whitelisted files served by `serveStatic()` (lines 382-411, 932-939) |
| Image directory | `/images/...` | Auth-free reads so `<img>` tags can render; names are validated by a regex whitelist (line 941) |
| Hashed BN assets | `/bn-assets/...` | Same pattern as `/images` for build-time fonts; line 943 |
| API surface | `/api/*` (routes below) | Every request must carry the auth token; CORS + origin check applied before dispatch (lines 902-921) |

The HTTP entrypoint is a single `http.createServer` callback (`alongside-bridge.js` lines 898-952). Its flow is:

1. Parse URL and compute `corsAllowed = !origin || sameOrigin || EXTRA_ORIGINS.has(origin)` (lines 902-904). `EXTRA_ORIGINS` is loaded from `ALONGSIDE_ALLOWED_ORIGINS` (lines 896-897).
2. Echo CORS headers only when an origin is present **and** allowed (lines 905-910); short-circuit preflight `OPTIONS` with `204` or `403` (lines 911-914).
3. For `/api/*` paths, refuse disallowed origins with `403` and require a valid token via `authUser()`; respond `401` on miss (lines 917-921).
4. Match against `ROUTES`; if matched, hand off `{ req, res, u, USER }` to the handler (lines 924-925).
5. On no API match, fall through to the static whitelist; any `GET/HEAD` path outside the whitelist returns `404`, and any non-`GET/HEAD` returns `405` (lines 928-944).
6. The wrapper `try/catch` at lines 946-951 maps `err.status` (from `HttpError`), `SyntaxError` → `400`, and everything else → `500`, returning JSON.

Routes are registered declaratively through `route(method, pathname, handler)` (`alongside-bridge.js` lines 419-420). Handlers uniformly receive `USER` (the authenticated user id) as a context field rather than reading a closure variable — a deliberate change documented in the file's "教训" comment (lines 413-418), which calls out an earlier module-scope `deleteNote` that referenced a request-callback `let USER` and broke in strict mode. `deleteNote()` now takes `USER` as an explicit argument (lines 284-297).

## Data model and persistence

The database lives in `node:sqlite` (synchronous driver, `alongside-bridge.js` line 19) with `PRAGMA journal_mode=WAL` and `PRAGMA busy_timeout=3000` so external tools (e.g. `sqlite3` CLI) can read while the bridge writes (lines 74-75). Eight tables exist after boot:

```mermaid
erDiagram
    users ||--o{ notes : "owns"
    users ||--o{ messages : "owns"
    users ||--o{ events : "owns"
    users ||--o{ note_revisions : "owns"
    users ||--o{ memories : "owns"
    users ||--o{ note_agreements : "owns"
    notes ||--o{ messages : "session"
    notes ||--o{ note_revisions : "history"
    notes ||--o{ note_agreements : "writing contract"
    messages ||--o{ note_revisions : "turn_id"
    messages ||--o{ note_revisions : "source_message_id"
    note_revisions ||--o{ note_revisions : "restored_from"
    notes {
        INTEGER id
        TEXT note_uid "immutable identity stamp"
        TEXT user
        TEXT session
        TEXT title
        TEXT content_md
        TEXT content_html
        INTEGER words
        INTEGER version
        TEXT created_at
        TEXT updated_at
    }
    messages {
        INTEGER id
        TEXT user
        TEXT session
        TEXT role "user assistant tool or system_note"
        TEXT quote
        TEXT text
        TEXT meta
        TEXT turn_id
        TEXT request_id
        TEXT tool_call_id
        TEXT tool_name
        TEXT tool_calls_json
        TEXT status
        TEXT created_at
    }
    events {
        INTEGER id
        TEXT user
        TEXT level "REQ RES ERR or INFO"
        TEXT tag
        TEXT detail
        TEXT created_at
    }
    state {
        TEXT key
        TEXT value
    }
    note_revisions {
        INTEGER id
        TEXT user
        TEXT note_uid
        INTEGER seq "per-note monotonic"
        TEXT origin "user agent or system"
        TEXT actor "你 并肩 or 系统"
        TEXT turn_id "FK messages"
        TEXT request_id
        TEXT tool_name
        TEXT summary
        TEXT content_md "full snapshot"
        INTEGER content_len
        TEXT blocks_json "block-level diff shape"
        TEXT session
        INTEGER source_message_id "FK messages"
        INTEGER restored_from "FK note_revisions"
        TEXT created_at
    }
    memories {
        TEXT user
        TEXT content
        TEXT updated_at
    }
    note_agreements {
        TEXT user
        TEXT note_uid
        TEXT audience
        TEXT intent
        TEXT preserve
        TEXT next_step
        INTEGER version
        TEXT updated_at
    }
    users {
        TEXT token
        TEXT name
        TEXT created_at
    }
```

Schema and column commentary (lines 76-152, 154-167):

- `messages` carries every chat turn plus tool-call sidecars (`turn_id`, `request_id`, `tool_call_id`, `tool_name`, `tool_calls_json`, `status`); legacy databases are upgraded in place with `ALTER TABLE … ADD COLUMN` guarded by a `duplicate column` error check (lines 154-159).
- `events` is the run log; user-level `idx_events_user_id` (`user, id DESC`) keeps per-user reads O(log n) (lines 92-99, 224-225).
- `state` is a small key/value table; the bridge stores per-user `cur_session_<USER>` and `cur_note_uid_<USER>` so multi-user deployments do not share "current session" pointers (lines 482, 497-500, and the migration at lines 229-230 that carries legacy `current_session` into `cur_session_owner`).
- `notes` has the immutable identity column `note_uid` (`n-YYYYMMDD-HHMMSS-<8 hex>` produced by `noteUid()` at lines 26-33); a `BEFORE UPDATE OF note_uid` trigger aborts any attempt to rewrite it (lines 218-221). Legacy notes with null/empty `note_uid` are backfilled on boot — duplicates get unique values, no rows are deleted (lines 170-188).
- `users` holds secondary user records; the primary "owner" user is not stored here — its token lives in `.alongside-token` / `ALONGSIDE_TOKEN`.
- `note_revisions` is the per-note revision ledger (lines 118-133, with the `blocks_json` column added via `ALTER TABLE` at line 162 and `session`/`source_message_id`/`restored_from` added at lines 164-167). Each row stores a full `content_md` snapshot of a note at a moment in time, with attribution (`origin` ∈ {user, agent, system}, `actor` ∈ {你, 并肩, 系统}), optional `turn_id` / `request_id` / `tool_name` foreign keys to the `messages` table, a `session` copy + `source_message_id` FK so historical rows can re-anchor their conversation even if the source message is later rewritten, a `restored_from` FK pointing back at the revision row that was used as the recovery source, a human-readable `summary`, and a `blocks_json` blob carrying per-block change lists. `UNIQUE(user, note_uid, seq)` plus the atomic seq allocation on `POST /api/note-revisions` (line 645) makes each note's `seq` a monotonic, gap-free counter; the bridge dedupes against the latest row's `content_md` so system replaces and no-op writes are skipped (lines 628-630) and prunes every note's ledger back to the last 500 entries on each insert (lines 654-656). Hard-deleting a note (`DELETE /api/notes`) cascades the ledger with it (lines 292-294).
- `memories` is the per-user cross-session memory table (lines 136-140, primary key on `user`). It replaces the historical `memory.md` / `memory-<uid>.md` files; see [Cross-session memory](#cross-session-memory-memories-table) below.
- `note_agreements` is the per-note "writing contract" table (lines 141-151, primary key on `user, note_uid`). It carries four short Markdown fields (`audience`, `intent`, `preserve`, `next_step`, each capped at 600 chars at the API layer) plus its own optimistic-concurrency `version`, so the writing contract can be updated independently of the note body — see `/api/note-agreement` below.

Final indexes after migration (lines 164-228):

- `idx_notes_uid` (UNIQUE on `note_uid`) — single-tenant guard since UIDs are globally unique by construction.
- `idx_notes_user_title` (`user, title, updated_at DESC`) and `idx_notes_user_session` (`user, session, id`) — multi-tenant listing paths.
- `idx_messages_user_session` and `idx_events_user_id` — multi-tenant read paths.
- `idx_messages_turn` (`session, turn_id, id`) — turn-grouped message retrieval; also the join key that lets `GET /api/note-revisions/get` reconstruct the chat context for an `agent` revision (lines 190-191, 691-698).
- `idx_rev_note` (`user, note_uid, seq`) and `idx_rev_turn` (`user, turn_id`) — revision-ledger lookup paths (lines 134-135).
- `idx_users_name_nocase` (`users(name COLLATE NOCASE)`) — case-insensitive user lookup on `POST /api/users` (lines 209-210).
- The single-tenant `idx_notes_session`, `idx_messages_session`, `idx_notes_session_title`, and the unused `idx_events_id` are explicitly dropped (lines 194, 213-214, 226-227) because per-user composite indexes subsume them.
- The `notes_note_uid_immutable` trigger (lines 218-221) raises `ABORT` on any `UPDATE OF note_uid` so save routes can never silently rewrite identity.

The `noteUid()` format is enforced both client-side and server-side by the regex `/^n-\d{8}-\d{6}-[a-f0-9]{8}$/` (`alongside-bridge.js` lines 480, 516); attempts to save with a malformed UID return `400`.

## Multi-user isolation

There are two identity tiers:

- **Owner**: The token comes from `ALONGSIDE_TOKEN` if set, otherwise from `.alongside-token` (auto-created on first boot with `crypto.randomBytes(16).toString('hex')` and written with `mode:0o600`, `alongside-bridge.js` lines 39-54). The owner user id is the literal string `"owner"` and never appears in the `users` table.
- **Secondary users**: Created via `POST /api/users` (owner-only); each gets a random 16-byte hex token stored in `users(token, name, created_at)`.

`authUser(req, u)` (`alongside-bridge.js` lines 62-68) reads `X-Alongside-Token` (or `?token=` for `sendBeacon`-style callers) and returns either `"owner"` (when the bytes match the owner token via `crypto.timingSafeEqual`) or the row's `name` from `users`. Two safety nets are baked in:

1. **Timing-safe comparison** (`tokenEqual`, lines 57-61) — both sides are wrapped in equal-length Buffers and compared via `timingSafeEqual` to avoid timing leaks.
2. **`owner` reserved name** — any token whose `users.name` lowercases to `"owner"` is refused (line 67), because historical versions of the bridge allowed creating such a row and would have inherited the primary token's privileges. The literal name `"owner"` is also rejected on creation at line 802, and `POST /api/users` enforces a name pattern of `/^[a-zA-Z0-9_-]{1,32}$/`.

Every `/api/*` query that reads or writes per-user data filters by `WHERE user=?` with `USER` from the auth step. `notes`, `messages`, `events`, `note_revisions`, `memories`, and `note_agreements` all carry the `user` column (added by the multi-user migration at lines 202-204; `note_revisions` and `note_agreements` were created user-scoped from day one, and `memories` uses `user` as its primary key); the revision-ledger routes treat `note_uid` as a foreign key against `notes` and `404`-out writes whose parent note does not belong to the caller (line 624). `users`-table operations themselves are owner-only (`POST /api/users` and `GET /api/users` return `403` for non-owner, lines 798, 811).

## Authentication and CORS model

**Token transport** (`alongside-bridge.js` lines 62-68):

- Header: `X-Alongside-Token: <hex>`.
- Query string: `?token=<hex>` (for `sendBeacon` and `<img>`-style callers that cannot set headers; the `?token=` form is intentionally allowed only as an alternative, not a preference).

**CORS** (`alongside-bridge.js` lines 896-914):

- No `Origin` header → request is treated as same-origin, no CORS headers are emitted, but the auth check still runs.
- `Origin` matches the request's `Host` (same-origin) → headers emitted.
- `Origin` is in `EXTRA_ORIGINS` (loaded from comma-separated `ALONGSIDE_ALLOWED_ORIGINS`) → headers emitted.
- Any other `Origin` on `/api/*` → `403 {"error":"origin not allowed"}`. `OPTIONS` preflight on a disallowed origin is rejected at line 912.

The headers echoed on allowed cross-origin calls are `Access-Control-Allow-Origin: <origin>`, `Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, X-Alongside-Token`, and `Vary: Origin` (lines 906-909). The `*` wildcard is deliberately not used because the bridge reads credentials (the token) on the request.

**Static-file policy** (lines 928-944): the static path is intentionally token-free so that `<img src="/images/foo.png">` and the build output can load without coordinating headers. The safety net is the strict path whitelist — anything outside it returns `404 not found` and never reaches the filesystem. `serveStatic()` (lines 382-411) further adds `Cache-Control: no-cache` + weak `ETag` so the browser always revalidates; `If-None-Match` hits return `304` without a body.

## Route catalogue

The full route table, all declared in `alongside-bridge.js`:

| Method | Path | Lines | Auth | Purpose |
|---|---|---|---|---|
| `GET` | `/api/memory` | 423-426 | token | Read the caller's row from the `memories` table; missing row returns `{content:""}` |
| `POST` | `/api/memory` | 427-440 | token | Write the caller's memory; 256 KB UTF-8 byte cap (line 430); optimistic `expected_content` CAS returns `409` with the current content on conflict (lines 433-435); `INSERT … ON CONFLICT(user) DO UPDATE` upserts against the per-user primary key |
| `POST` | `/api/messages` | 443-455 | token | Insert a chat message; `user`, `session`, `role`, `quote`, `text`, JSON-stringified `meta` plus the standard tool-turn columns |
| `GET` | `/api/messages` | 456-476 | token | Read messages; `limit` (default 100, cap 1000), optional `session=`, optional `turns=` (0..50, returns only the last N distinct turn ids) |
| `POST` | `/api/session` | 478-496 | token | Start a new session (`action:"new"`, generates `s-<ts>-<hex>` and writes `cur_session_<USER>` / `cur_note_uid_<USER>`) or set a known session+note (`action:"set"`); `note_uid` is regex-validated |
| `GET` | `/api/session` | 497-501 | token | Read current session id and `note_uid` for the caller |
| `POST` | `/api/notes` | 504-545 | token | Save or update a note; identity is `note_uid` (preferred) or `id` (legacy); `expected_version` is required for updates and uses compare-and-set on `version` (lines 527-534); missing/blank `version` on an existing row also returns `409` |
| `GET` | `/api/notes` | 546-562 | token | List notes for the caller (default 50, cap 200), with optional `q=` LIKE search across `title` and `content_md` |
| `POST` | `/api/notes/get` | 563-579 | token | Fetch a single note by `note_uid` / `id` / `session` / `title`; ambiguous multi-row matches return `409` with a `candidates` array so callers can retry with `note_uid` |
| `GET` | `/api/note-agreement` | 587-593 | token | Read the per-note writing contract (audience/intent/preserve/next_step/version/updated_at); returns `404` if the note does not belong to the caller |
| `POST` | `/api/note-agreement` | 594-616 | token | CAS update of the writing contract; `expected_version` is required, field values are capped at 600 chars, no-op writes (all fields unchanged) return the existing row without bumping the version, otherwise `version = version+1` is enforced under a per-row INSERT…ON CONFLICT UPDATE |
| `POST` | `/api/note-revisions` | 619-659 | token | Append a row to `note_revisions`; requires `note_uid`, `content_md`, and `origin` ∈ {user, agent, system}; verifies the parent note belongs to the caller (line 623) or returns `404 笔记不存在，修订不入账（防孤儿账目）`; rejects `source_message_id` unless it points to the caller's own assistant message and `origin==='user'` (lines 625-626); atomically allocates `seq = last.seq + 1`, dedupes against the latest `content_md` (lines 628-630), persists `blocks_json` (trimmed to 20 entries per bucket and 400 chars per text fragment, dropped to `NULL` if it would still exceed 12 KB after trimming, lines 633-643), and prunes the note's ledger back to the latest 500 entries (lines 654-656) |
| `GET` | `/api/note-revisions` | 662-675 | token | List revisions for a note without `content_md` (payload control); `note_uid` required, `limit` 1..200 (default 200, raised to 500 for `block_id` substring search), optional `before_seq` / `since_seq` cursors, optional `block_id` substring filter (tool layer adds the exact `startsWith` check) |
| `GET` | `/api/note-revisions/get` | 678-707 | token | Return one revision row plus `prev_content_md` and a `context` block: when `turn_id` is set, the whole turn (`messages WHERE turn_id = ?`) and ≤`context` (clamp 3..10) `before` / `after` messages scoped to the same session; otherwise ≤`context` neighbours by `created_at` against the note's session |
| `GET` | `/api/note-revisions/conversation` | 709-748 | token | Long-conversation pagination for the history UI. Returns messages for a revision's anchor in one of three directions: `turn` (the anchor's own turn), `before`, or `after`. Uses `source_message_id` → `turn_id` → `created_at` to anchor the read, filters to readable rows (`role IN ('user','assistant') AND text!='' AND COALESCE(tool_calls_json,'')=''`), supports `cursor` paging with `more` / `next_cursor` / `before_cursor` / `after_cursor`, and labels the response `kind: "linked"` when the anchor is reachable, `kind: "nearby"` when it falls back to temporal proximity, `kind: "none"` when no conversation is associated |
| `POST` | `/api/note-revisions/restore` | 751-772 | token | Restore the note body to a chosen revision. Requires `id` (the target revision) and `expected_version` (the current note's version) and refuses on either miss with `404` / `409`; the restore is wrapped in `BEGIN IMMEDIATE` so the CAS, the backup-revision insert (current content under `restored_from = NULL`), and the restored-revision insert (target content under `restored_from = target.id`) all succeed or all roll back; a restore to identical content short-circuits with `unchanged:true` |
| `DELETE` | `/api/notes` | 773-776 | token | Delete a note by `note_uid` or `id`; runs the shared `deleteNote()` helper at lines 284-297, which cascades `note_revisions` and `note_agreements` |
| `POST` | `/api/notes/delete` | 778-781 | token | Legacy alias for the DELETE route (test scripts and `sendBeacon` callers) |
| `POST` | `/api/notes/search` | 782-794 | token | Cross-collection search: returns up to 20 note hits and 20 message hits, both scoped to the caller |
| `POST` | `/api/users` | 797-809 | owner-only | Create or look up a secondary user; case-insensitive match returns the existing token (`existed: true`); `owner` is reserved and the name pattern is `/^[a-zA-Z0-9_-]{1,32}$/` |
| `GET` | `/api/users` | 810-813 | owner-only | List secondary users (does not include `owner` itself) |
| `POST` | `/api/logs` | 816-827 | token | Bulk insert run-log events in a single `BEGIN…COMMIT` transaction; max 500 entries per call, fields truncated to `level:10 / tag:60 / detail:2000` |
| `GET` | `/api/logs` | 828-832 | token | Read last N log rows for the caller (default 200, cap 1000) |
| `DELETE` | `/api/logs` | 833-837 | token | Wipe the caller's own logs |
| `POST` | `/api/search` | 840-851 | token | Delegate to `webSearch` (AnySearch); `query` required, `max_results` clamped 1..10 |
| `POST` | `/api/extract` | 854-865 | token | Delegate to `webExtract` (AnySearch); URL must be `http`/`https`, no embedded credentials |
| `POST` | `/api/image` | 868-879 | token | Generate an image via `mmx image generate`, return as `data:image/png;base64,…` |
| `POST` | `/api/upload_image` | 882-893 | token | Persist a `data:image/(png|jpe?g|gif|webp);base64,…` payload under `images/` and return the public `/images/<filename>` URL |

A handful of routes (`/api/search`, `/api/extract`, `/api/image`, `/api/upload_image`) deliberately omit `USER` from their handler signature because they only proxy to a CLI subprocess and do not need it; they still require a valid token because of the dispatcher-level check at lines 917-921.

## Cross-session memory: `memories` table

Cross-session memory lives in the `memories` table (`alongside-bridge.js` lines 136-140), keyed by `user`:

```sql
CREATE TABLE memories (
  user TEXT PRIMARY KEY,
  content TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
```

Reads/writes go through `GET /api/memory` (lines 423-426) and `POST /api/memory` (lines 427-440). `GET` returns `{content: <row.content>}` or `{content:""}` when the caller has no row yet. `POST` accepts `{content, expected_content?}`:

- `content` must be a string and is capped at 256 KB UTF-8 bytes (line 430) — anything larger returns `413`.
- When `expected_content` is provided and does not match the on-disk string, the API returns `409 {"error":"memory changed", "content":<current>}` so the model can retry with the actual content (lines 433-435).
- The write is an `INSERT … ON CONFLICT(user) DO UPDATE` upsert (lines 436-437), so the table itself is the only source of truth and there is no in-process cache to invalidate.

### Boot-time migration of legacy file-form memory

Earlier versions of the bridge stored memory as plain Markdown files in the bridge directory — `memory.md` for the owner and `memory-<uid>.md` per secondary user — and lost them whenever the project directory was re-cloned. To make memory backup-bound to the SQLite database, the boot path (lines 232-250) now scans the bridge root for `memory-<name>.md` files (and the legacy `memory.md`), and for each one:

1. Reads the file content (`fs.readFileSync`); silently skips if the file is missing.
2. Skips any file whose `name` lowercases to `"owner"` (the row would shadow the system owner id and the rule pre-empts that case entirely — comment at line 240).
3. If the database already has a row for that user, leaves the database authoritative and continues.
4. Otherwise inserts the file content into `memories` (`INSERT OR REPLACE`) and **renames the file to `<original>.migrated`** as a local-only backup.

The `.migrated` backups remain in the bridge directory on disk but are gitignored (`.gitignore` lines 26-28) — the rule is `memory.md`, `memory-*.md`, and `*.migrated` so neither pre-migration files nor their backups can ever be committed by accident.

## Image generation (mmx)

`generateImage(prompt)` (`alongside-bridge.js` lines 335-349) shells out to the local `mmx` CLI:

- Command: `mmx image generate --prompt <prompt> --out <tmpfile.png> --quiet --non-interactive --timeout 240`
- Tmp path: `os.tmpdir()/alongside-img-<ts>-<rand>.png`
- Timeouts: subprocess `timeout: 250000` ms, `maxBuffer: 10 MB`
- On error, the tmp file is `unlink`ed and the error (with the first 300 chars of stderr) is rethrown.
- On success, the PNG is read into memory and returned as `data:image/png;base64,…`. The tmp file is removed afterwards. The base64 string is what `POST /api/image` ships to the client (lines 868-879).

`POST /api/upload_image` is the companion route for AI-generated images: it accepts a `data:` URL from the client, validates the regex `^data:image/(png|jpe?g|gif|webp);base64,(.+)$` (`alongside-bridge.js` lines 352-368), and writes the buffer to `images/img-<ts>-<rand>.<ext>` (the directory is created with `mkdir {recursive:true}`). It returns `/images/<filename>` so the editor can `<img src=…>` it. This route exists so the client does not have to keep multi-megabyte base64 strings in `localStorage` — the audit records the rationale as `P1-3: 避免 dataUrl 撑爆 localStorage` (lines 351-369).

## AnySearch delegation

AnySearch is invoked via `python3` and the script at `~/.agents/skills/anysearch/scripts/anysearch_cli.py` (`alongside-bridge.js` line 311). Two wrappers exist:

- `webSearch(query, maxResults)` (lines 322-324) — `python3 anysearch_cli.py search "<query>" --max_results <N>`. The query is truncated to 300 chars (line 323); `max_results` is clamped at the API layer to 1..10 by `clampLimit(max_results, 5, 10)` at the call site (line 844).
- `webExtract(url)` (lines 325-332) — `python3 anysearch_cli.py extract --url <url>`. The URL is parsed by `new URL(...)`; only `http:` and `https:` are accepted, and embedded credentials (`parsed.username || parsed.password`) cause the promise to reject with `"网址不能包含登录凭据"`. The subprocess gets a longer 90 s timeout and 8 MB buffer because page bodies are larger (line 331).

Both run via `execFile` with `cwd: path.dirname(ANYSEARCH)` so the script finds its sibling files (line 315). Errors are resolved with `err.message + (stderr ? " " + stderr.slice(0,300) : "")` (line 317) so the client gets a real reason rather than a generic 500. The `POST /api/search` and `POST /api/extract` routes (lines 840-865) wrap these and log first-50-chars on success and first-150-chars on failure.

## Public-files whitelist

Static-file serving is the single most security-sensitive surface in the bridge. The whitelist lives inline in the dispatcher (`alongside-bridge.js` lines 932-944) and is the only path by which a request can read from disk without an auth header:

```js
const publicFiles = new Map([
  ["/", "alongside-notes.html"],
  ["/alongside-notes.html", "alongside-notes.html"],
  ["/alongside-pm.js", "alongside-pm.js"],
  ["/alongside-md.js", "alongside-md.js"],
  ["/alongside-pm.css", "alongside-pm.css"],
  ["/vendor/mermaid.min.js", "vendor/mermaid.min.js"],   // 本地优先：mermaid 11.17.2 已 vendored，离线可用
]);
let file = publicFiles.get(pathname);
if(!file && /^\/images\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pathname)) file = pathname.slice(1);
// BN 构建产物的哈希名字体：文件名即白名单（哈希名不可预测，禁止路径分隔与点前缀）
if(!file && /^\/bn-assets\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pathname)) file = pathname.slice(1);
```

Properties of the whitelist:

- `alongside-notes.html`, `alongside-pm.js`, `alongside-md.js`, `alongside-pm.css`, `vendor/mermaid.min.js` are the only first-class entries; anything else returns `404`.
- `/images/<name>` accepts hashed/structured names matching a tight character class — leading alnum, then alnum/`._-`, no path separators, no dot-prefix (so `../` traversal and hidden files are rejected). The directory `images/` is gitignored (`.gitignore` line 9) because it can hold arbitrary user-dropped images that were uploaded through `/api/upload_image`.
- `/bn-assets/<name>` follows the same regex and exists for BlockNote build-time fonts with hashed names (line 943).
- `serveStatic()` (lines 382-411) uses `path.join(ROOT, file)` and never lets user input feed `fs.statSync`/`fs.readFileSync` raw — the regex enforces it. `pathname` is `decodeURIComponent`-d first (line 930); an invalid encoding throws `HttpError(400)` via the catch on line 931.

The audit notes this whitelist as the closing of P0 item 1 ("未认证用户可下载令牌、数据库、长期记忆及 `.git` 文件") in `docs/code-audit-current.md` lines 13-19, and the corresponding acceptance entry in `docs/repair-acceptance-current.md` lines 5 ("桥接安全：静态文件白名单").

## Important invariants, failure modes, and boundaries

- **Immutability of `note_uid`**: a `BEFORE UPDATE OF note_uid ON notes` trigger aborts any attempt to rewrite it (lines 218-221). The save route enforces a regex (`/^n-\d{8}-\d{6}-[a-f0-9]{8}$/`, lines 480, 516) so a malformed UID never enters the table.
- **Optimistic concurrency on notes**: `POST /api/notes` requires `expected_version` for any update; mismatched versions respond with the current row's `version` so the caller can retry (lines 527-534). The legacy `id`-based path is still accepted for old clients but loses to `note_uid` when both are present (lines 520-525).
- **Optimistic concurrency on memory**: `POST /api/memory` uses an `expected_content` compare-and-set against the row in the `memories` table (lines 433-435).
- **Optimistic concurrency on the writing contract**: `POST /api/note-agreement` requires `expected_version`; mismatched versions return `409` with the current agreement so the caller can re-read (lines 597-608); no-op writes short-circuit to `200` without bumping the version (line 610).
- **Atomic restore transaction**: `POST /api/note-revisions/restore` runs the `INSERT` of the backup row, the `INSERT` of the restored row, and the `UPDATE notes SET version=version+1 WHERE version=expected_version` inside `BEGIN IMMEDIATE`/`COMMIT` (lines 758-769); if the version CAS finds zero rows, the whole transaction rolls back so no revision rows leak.
- **Body size limit**: `readBody()` defaults to 8 MB (lines 257-274); over-limit requests are rejected with `HttpError(413)` and the connection destroyed, so the client gets a clean 413 rather than a half-response.
- **Memory size limit**: 256 KB on `POST /api/memory` (line 430).
- **Agreement field cap**: each of `audience` / `intent` / `preserve` / `next_step` is capped at 600 chars in the validator (line 602).
- **Log batch cap**: `POST /api/logs` accepts at most 500 entries per call (line 819); each is truncated to `level:10 / tag:60 / detail:2000` and wrapped in a single `BEGIN…COMMIT` (lines 821-825).
- **Owner token never appears in the `users` table**: the literal name `"owner"` is reserved on creation (line 802), and any historical secondary user whose row `lower(name)="owner"` is silently refused at auth time (line 67).
- **Timing-safe owner comparison**: `tokenEqual()` (lines 57-61) wraps both sides in `Buffer` and uses `crypto.timingSafeEqual`, so token comparison does not leak length or byte content via timing.
- **CORS never echoes arbitrary origins**: only same-origin, or origins in `EXTRA_ORIGINS`, are echoed in `Access-Control-Allow-Origin` (lines 896-910). The audit's P0 item 1 fix is encoded here.
- **No path traversal in `/images`/`/bn-assets`**: the regex disallows `..`, leading dots, and `/`; only a flat filename is passed to `serveStatic()`.
- **Static-file cache hygiene**: `Cache-Control: no-cache` + weak `ETag` from size+mtime; `If-None-Match` → `304` with no body; text assets under 8 MB are also kept gzip-compressed in memory keyed by `(mtimeMs, size)` (lines 382-411).
- **Module-scope closure trap**: the comment at lines 413-418 documents that `deleteNote()` is now module-scope but takes `USER` as an explicit argument because an earlier version closed over a request-callback `let USER` and crashed under strict mode — both `DELETE /api/notes` and `POST /api/notes/delete` pass `USER` through (lines 774, 779).
- **`search_notes` cross-collection `LIKE`**: notes and messages are searched with `LIKE '%q%'` and the result set is capped at 20 hits each (`alongside-bridge.js` lines 786-793). The audit flags this as a candidate for FTS5 once data volume grows.
- **Revision ledger integrity**: `note_revisions` writes require the parent `note_uid` to exist for the caller (`POST /api/note-revisions`, line 623), atomically allocate `seq = last.seq + 1` (line 645), dedupe against the latest `content_md` so no-op system replaces do not bloat the ledger (lines 628-630), and prune every note back to its last 500 entries on each insert (lines 654-656). Hard-deleting a note cascades the ledger with it (lines 292-294), so an orphan revision row is impossible to construct over the bridge. `source_message_id` is also gated to the caller's own assistant messages and to `origin="user"` revisions (lines 625-626).
- **`blocks_json` payload safety**: per-revision block-level diffs are trimmed to 20 entries per bucket (`改`/`增`/`删`) and 400 characters per text fragment; a payload that would still exceed 12 KB after trimming is dropped to `NULL` rather than truncating mid-shape (lines 633-643). System `replace_all` paths intentionally skip `blocks_json` because a full-document rebuild has no meaningful block-level diff.
- **Revision lookup indices**: list queries route through `idx_rev_note (user, note_uid, seq)` for the common per-note list path and `idx_rev_turn (user, turn_id)` for the cross-note agent-turn queries the host uses to refresh the "未读块变更" line in the system prompt (`alongside-bridge.js` lines 134-135).
- **Conversation read scope**: `/api/note-revisions/conversation` filters to `role IN ('user','assistant') AND text!='' AND COALESCE(tool_calls_json,'')=''` (line 722) so tool calls and empty placeholders never leak into the history UI; pagination is bounded by `limit=30` and `more`/cursor pairs (line 720).
- **Single bridge-token authority**: even though the multi-user route table allows several users, there is exactly one bridge token file (`.alongside-token`) and one env override (`ALONGSIDE_TOKEN`); all other identities live in `users` and lose their token if the row is removed.

## Configuration and operations

| Knob | Source | Default | Effect |
|---|---|---|---|
| `PORT` | CLI argv `[2]` | `8787` | Listen port (`alongside-bridge.js` line 21) |
| `HOST` / `ALONGSIDE_HOST` | env | `0.0.0.0` | Bind host. Use `127.0.0.1` for loopback-only (`alongside-bridge.js` line 22) |
| `ALONGSIDE_TOKEN` | env | unset → auto-generate | Overrides `.alongside-token` (`alongside-bridge.js` lines 39-54) |
| `ALONGSIDE_ALLOWED_ORIGINS` | env | empty | Comma-separated extra CORS origins (`alongside-bridge.js` lines 896-897) |
| `.alongside-token` | file | auto-created 0600 | First-boot token store (lines 39-54, 957) |
| `alongside.db*` | file | `__dirname/alongside.db` (WAL) | Notes, messages, events, users, state, note_revisions, note_agreements, memories; gitignored (`.gitignore` lines 10-14) |
| `memories` (table) | DB row | absent until first write | Per-user cross-session memory; lives in `alongside.db` so it ships with the database backup |
| `note_agreements` (table) | DB rows | absent until first write | Per-note writing contract; lives in `alongside.db` |
| `memory.md` / `memory-<uid>.md` | file | absent (legacy) | Read once on boot by the migration at lines 232-250; content copied into `memories` and the file renamed `<name>.migrated`; gitignored (`.gitignore` lines 26-27) |
| `*.migrated` | file | produced by migration | Local-only backup of a migrated memory file; gitignored (`.gitignore` line 28) |
| `images/` | dir | absent until first upload | Persisted uploaded/generated images; gitignored (`.gitignore` line 9) |

Boot logging (`alongside-bridge.js` lines 955-959) prints the URL, the database path, and the access token — first-run users copy the token into the page UI; subsequent runs read it from `.alongside-token`.

## Request lifecycle

```mermaid
sequenceDiagram
    participant Client as alongside-notes.html
    participant Server as Node HTTP server
    participant Auth as authUser helper
    participant Routes as ROUTES table
    participant DB as SQLite alongside.db
    participant CLI as mmx or anysearch CLI

    Client->>Server: HTTP request with URL, headers, body
    Server->>Server: parse URL and set X-Content-Type-Options
    Server->>Server: compute corsAllowed from origin and EXTRA_ORIGINS
    alt origin present and allowed
        Server-->>Client: 204 for OPTIONS or echoed CORS headers
    else origin present and denied
        Server-->>Client: 403 origin not allowed
    end
    alt pathname starts with /api/
        Server->>Auth: token via header or query string
        Auth-->>Server: owner or user_name or null
        alt null
            Server-->>Client: 401 unauthorized
        end
        Server->>Routes: find matching method and pathname
        alt matched
            Routes->>DB: SELECT or INSERT or UPDATE or DELETE scoped by user
            DB-->>Routes: rows
            Routes-->>Client: JSON response
        else not matched
            Server-->>Client: 404 or 405
        end
    else static path
        Server->>Server: whitelist lookup or regex match
        alt whitelisted
            Server->>Server: serveStatic with ETag and gzip
            Server-->>Client: 200 or 304
        else
            Server-->>Client: 404 not found
        end
    end

    note over Routes,CLI: search, extract, and image routes execFile to a child process and stream back its stdout
    Routes->>CLI: execFile python3 or mmx
    CLI-->>Routes: stdout or stderr or timeout
    Routes-->>Client: 200 with raw or dataUrl or 500 with error
```

## Focused tests

- `docs/regression-audit-fixes.js` is the comprehensive security/isolation/CAS regression suite. It uses a temp dir, random port, fresh database, and real Firefox, and explicitly covers sensitive files, CORS, owner escalation, log isolation, multi-user restart migration, UID/CAS, same-session/same-title coexistence, save-parameter isolation, post-load/new context sync, component round-trips, XSS, highlighting, history, the save queue, SSE, CSS, and `file://` mode.
- `docs/regression-2026-09.js` is the base isolation regression.
- `docs/regression-ops-coverage.js` covers the 11 atomic `edit_workspace` operations, structured-content round-trips, error recovery, chained real scenarios, and the **E** group (`E1`-`E10`) that exercises the revision ledger end-to-end: agent `turn_id` binding, user-edit merge, microstate, `note_history` list/detail, the agent-read-seq isolation across notes, and the block-level `blocks_json` story (`增`/`改`/`删` summary rows + the per-block biography query). The `E` group is the regression gate for the routes documented in this page.
- `docs/regression-history-api.js` is the dedicated gate for `/api/note-revisions/conversation` and `/api/note-revisions/restore`: it asserts tenant and note-scope isolation on the conversation endpoint, that the full-turn pagination matches an externally-collected sequence of message ids without loss or duplication, that manual edits label their temporal context as `nearby` (not causal), that a `fail_restore` BEFORE UPDATE trigger rolls back both inserted revisions, that two concurrent restore requests produce exactly one `200` and one `409`, that the restored-from pointer and the backup row preserve pre-restore content across restarts, and that identical-content restores short-circuit as `unchanged:true`.
- `docs/regression-companion.js` covers the writing contract end-to-end: authentication (`/api/note-agreement` without a token returns `401`), empty default (`version:0` for a fresh note), persistence without touching the document, separation from `/api/memory` (a saved agreement must not leak into personal memory), CAS collisions across windows (`expected_version` mismatch preserves the unsaved local input), reload resilience, oversized-input rejection (`>600` chars per field → `400`), unknown-field rejection, and per-note isolation (loading note B must not display note A's intent and vice versa, including under deliberately delayed reads).
- `docs/revisions-recent.js` is the smallest per-account spot-check tool for the ledger: prints the last revisions for a given `note_uid` (default = most-recently-updated note) or `--detail <id>` for a single row with the `prev_content_md` and conversation `context` block. It is the CLI companion to `GET /api/note-revisions` and exists because the first phase of the note-lifecycle work shipped without a UI; the long-form plan is in `docs/note-lifecycle-design.md`.
- `docs/_tb.js` is the shared harness: token injection, real-model config loading, and boot helpers used by the bughunt/audit scripts.
- `npm test` runs the full chain — build + unit tests + base regression + audit-fix regression + ops-coverage regression + tool-continuation regression + companion regression + chat-controls regression + reply-actions regression + companion-modes regression + history-api regression + history-ui regression + diagrams regression — and is the documented upgrade gate (`package.json` lines 7-23; `docs/upgrade-policy.md`).
- `node --check alongside-bridge.js` and `git diff --check` are part of the documented acceptance.

## Cross-references

- Editor surface and the `__alongsidePM`/`__alongsideBN` contract: `/openwiki/architecture/editor-island.md`.
- Static-file CORS/owner-token hardening: `docs/code-audit-current.md` P0 items 1-2 and `docs/repair-acceptance-current.md` lines 5-11.
- Multi-user data migration, the `note_revisions` schema, the `note_agreements` schema, and the `blocks_json` block-level column: `alongside-bridge.js` lines 76-228 (full schema + index set) and `docs/note-lifecycle-design.md` for the rationale (MediaWiki-style snapshot ledger, attribution, and turn-bound conversation context).
- Memory storage and the boot-time file → DB migration: `alongside-bridge.js` lines 136-140 (table), 232-250 (migration), 423-440 (routes); `.gitignore` lines 26-28.
- AnySearch script and CLI dependencies: `~/.agents/skills/anysearch/scripts/anysearch_cli.py` (path is hard-coded at `alongside-bridge.js` line 311).
- mmx CLI integration: invoked as `mmx image generate …` (`alongside-bridge.js` lines 335-348).
- Save chain and CAS, which run alongside the ledger writes: `/openwiki/workflows/save-and-cas.md`.
- Revision-ledger writes that piggyback on the note-lifecycle pipeline: `/openwiki/workflows/save-and-cas.md` and `/openwiki/concepts/identity-and-snapshot.md`.
- Writing contract (`note_agreements`) UI flow: `docs/note-lifecycle-design.md` §5.1 and the agreement dialog tests in `docs/regression-companion.js`.
- Local model provider configuration that pairs with this bridge: `README.md` "配置模型" and `alongside.cfg` referenced by `docs/repair-acceptance-current.md` line 49.
