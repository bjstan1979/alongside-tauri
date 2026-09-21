---
type: architecture
title: Local Bridge — SQLite Persistence, Memory, Image & Search
description: How the Node.js alongside-bridge.js serves the static note UI over a strict whitelist, persists notes/messages/events in SQLite with per-user isolation, gates /api/* behind an owner-token or user-token auth model with CORS allowlist, and delegates image generation to mmx and web search/extract to AnySearch.
tags: [bridge, node, sqlite, persistence, multi-user, auth, cors, image-generation, web-search, memory, whitelist]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Local Bridge: SQLite Persistence, Memory, Image & Search

`alongside-bridge.js` is the Node.js HTTP service that runs alongside the in-browser note UI. It is the only piece of the system that performs persistent I/O on the host machine: SQLite writes for notes, conversation messages, and run logs; file I/O for cross-session memory and dropped images; and two outbound CLI calls (`mmx` for image generation, `python3 anysearch_cli.py` for web search and page extraction). The page UI in `alongside-notes.html` talks to this bridge exclusively over `/api/*` and uses the static-file endpoints for the HTML/CSS/JS bundle and rendered images (`alongside-bridge.js` lines 1-10, 642-697).

The bridge listens on `PORT` (default `8787`, `alongside-bridge.js` line 21) at `HOST` (default `0.0.0.0`, `alongside-bridge.js` line 22; `ALONGSIDE_HOST=127.0.0.1` to restrict to loopback — `docs/repair-acceptance-current.md` line 5). On boot it auto-creates `alongside.db` if missing, prints the auth token to the terminal, and writes `.alongside-token` next to the script with mode `0600` (`alongside-bridge.js` lines 42-50, 699-704).

## Responsibilities and entrypoints

| Entry | Path / line | Purpose |
|---|---|---|
| Static UI | `/`, `/alongside-notes.html`, `/alongside-pm.js`, `/alongside-md.js`, `/alongside-pm.css`, `/vendor/mermaid.min.js` | Whitelisted files served by `serveStatic()` (`alongside-bridge.js` lines 312-341, 677-690) |
| Image directory | `/images/...` | Auth-free reads so `<img>` tags can render; names are validated by a regex whitelist (line 686) |
| Hashed BN assets | `/bn-assets/...` | Same pattern as `/images` for build-time fonts; line 688 |
| API surface | `/api/*` (routes below) | Every request must carry the auth token; CORS + origin check applied before dispatch (`alongside-bridge.js` lines 647-666) |

The HTTP entrypoint is a single `http.createServer` callback (`alongside-bridge.js` lines 643-697). Its flow is:

1. Parse URL and compute `corsAllowed = !origin || sameOrigin || EXTRA_ORIGINS.has(origin)` (lines 644-649). `EXTRA_ORIGINS` is loaded from `ALONGSIDE_ALLOWED_ORIGINS` (line 641).
2. Echo CORS headers only when an origin is present **and** allowed (lines 650-655); short-circuit preflight `OPTIONS` with `204` or `403` (lines 656-659).
3. For `/api/*` paths, refuse disallowed origins with `403` and require a valid token via `authUser()`; respond `401` on miss (lines 661-666).
4. Match against `ROUTES`; if matched, hand off `{ req, res, u, USER }` to the handler (lines 668-670).
5. On no API match, fall through to the static whitelist; any `GET/HEAD` path outside the whitelist returns `404`, and any non-`GET/HEAD` returns `405` (lines 672-690).
6. The wrapper `try/catch` at lines 691-696 maps `HttpError.status`, `SyntaxError` → `400`, and everything else → `500`, returning JSON.

Routes are registered declaratively through `route(method, pathname, handler)` (`alongside-bridge.js` lines 349-350). Handlers uniformly receive `USER` (the authenticated user id) as a context field rather than reading a closure variable — a deliberate change documented in the file's "教训" comment (lines 343-348), which calls out an earlier module-scope `deleteNote` that referenced a request-callback `let USER` and broke in strict mode.

## Data model and persistence

The database lives in `node:sqlite` (synchronous driver, `alongside-bridge.js` line 19) with `PRAGMA journal_mode=WAL` and `PRAGMA busy_timeout=3000` so external tools (e.g. `sqlite3` CLI) can read while the bridge writes (lines 69-70). Five tables exist after boot:

```mermaid
erDiagram
    users ||--o{ notes : "owns"
    users ||--o{ messages : "owns"
    users ||--o{ events : "owns"
    notes ||--o{ messages : "session"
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
    users {
        TEXT token
        TEXT name
        TEXT created_at
    }
    state {
        TEXT key
        TEXT value
    }
```

Schema and column commentary (lines 71-113):

- `messages` carries every chat turn plus tool-call sidecars (`turn_id`, `request_id`, `tool_call_id`, `tool_name`, `tool_calls_json`, `status`); legacy databases are upgraded in place with `ALTER TABLE … ADD COLUMN` guarded by a `duplicate column` error check (lines 114-124).
- `events` is the run log; user-level `idx_events_user_id` (`user, id DESC`) keeps per-user reads O(log n) (lines 87-94, 180).
- `state` is a small key/value table; the bridge stores per-user `cur_session_<USER>` and `cur_note_uid_<USER>` so multi-user deployments do not share "current session" pointers (lines 420, 436-438, and the migration at lines 184-185 that carries legacy `current_session` into `cur_session_owner`).
- `notes` has the immutable identity column `note_uid` (`n-YYYYMMDD-HHMMSS-<8 hex>` produced by `noteUid()` at lines 28-35); a `BEFORE UPDATE OF note_uid` trigger aborts any attempt to rewrite it (lines 173-176). Legacy notes with null/empty `note_uid` are backfilled on boot — duplicates get unique values, no rows are deleted (lines 125-143).
- `users` holds secondary user records; the primary "owner" user is not stored here — its token lives in `.alongside-token` / `ALONGSIDE_TOKEN`.

Final indexes after migration (lines 167-183):

- `idx_notes_uid` (UNIQUE on `note_uid`) — single-tenant guard since UIDs are globally unique by construction.
- `idx_notes_user_title` (`user, title, updated_at DESC`) and `idx_notes_user_session` (`user, session, id`) — multi-tenant listing paths.
- `idx_messages_user_session` and `idx_events_user_id` — multi-tenant read paths.
- `idx_messages_turn` (`session, turn_id, id`) — turn-grouped message retrieval.
- The single-tenant `idx_notes_session` and `idx_messages_session` are explicitly dropped (lines 181-183) because a per-user composite index subsumes them.

The `noteUid()` format is enforced both client-side and server-side by the regex `/^n-\d{8}-\d{6}-[a-f0-9]{8}$/` (`alongside-bridge.js` lines 418, 454); attempts to save with a malformed UID return `400`.

## Multi-user isolation

There are two identity tiers:

- **Owner**: The token comes from `ALONGSIDE_TOKEN` if set, otherwise from `.alongside-token` (auto-created on first boot with `crypto.randomBytes(16).toString('hex')` and written with `mode:0o600`, `alongside-bridge.js` lines 42-50). The owner user id is the literal string `"owner"` and never appears in the `users` table.
- **Secondary users**: Created via `POST /api/users` (owner-only); each gets a random 16-byte hex token stored in `users(token, name, created_at)`.

`authUser(req, u)` (`alongside-bridge.js` lines 57-63) reads `X-Alongside-Token` (or `?token=` for `sendBeacon`-style callers) and returns either `"owner"` (when the bytes match the owner token via `crypto.timingSafeEqual`) or the row's `name` from `users`. Two safety nets are baked in:

1. **Timing-safe comparison** (`tokenEqual`, lines 52-56) — both sides are wrapped in equal-length Buffers and compared via `timingSafeEqual` to avoid timing leaks.
2. **`owner` reserved name** — any token whose `users.name` lowercases to `"owner"` is refused, because historical versions of the bridge allowed creating such a row and would have inherited the primary token's privileges (comment at lines 61-62; also rejected on creation at line 547).

Every `/api/*` query that reads or writes per-user data filters by `WHERE user=?` with `USER` from the auth step. `notes`, `messages`, and `events` all carry the `user` column (added by the multi-user migration at lines 152-166). `users`-table operations themselves are owner-only (`POST /api/users` and `GET /api/users` return `403` for non-owner, lines 542-558).

## Authentication and CORS model

**Token transport** (`alongside-bridge.js` lines 57-63):

- Header: `X-Alongside-Token: <hex>`.
- Query string: `?token=<hex>` (for `sendBeacon` and `<img>`-style callers that cannot set headers; the `?token=` form is intentionally allowed only as an alternative, not a preference).

**CORS** (`alongside-bridge.js` lines 641-659):

- No `Origin` header → request is treated as same-origin, no CORS headers are emitted, but the auth check still runs.
- `Origin` matches the request's `Host` (same-origin) → headers emitted.
- `Origin` is in `EXTRA_ORIGINS` (loaded from comma-separated `ALONGSIDE_ALLOWED_ORIGINS`) → headers emitted.
- Any other `Origin` on `/api/*` → `403 {"error":"origin not allowed"}`. `OPTIONS` preflight on a disallowed origin is rejected at line 657.

The headers echoed on allowed cross-origin calls are `Access-Control-Allow-Origin: <origin>`, `Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, X-Alongside-Token`, and `Vary: Origin` (lines 651-654). The `*` wildcard is deliberately not used because the bridge reads credentials (the token) on the request.

**Static-file policy** (lines 672-690): the static path is intentionally token-free so that `<img src="/images/foo.png">` and the build output can load without coordinating headers. The safety net is the strict path whitelist — anything outside it returns `404 not found` and never reaches the filesystem. `serveStatic()` (lines 312-341) further adds `Cache-Control: no-cache` + weak `ETag` so the browser always revalidates; `If-None-Match` hits return `304` without a body.

## Route catalogue

The full route table, all declared in `alongside-bridge.js` between lines 349 and 638:

| Method | Path | Lines | Auth | Purpose |
|---|---|---|---|---|
| `GET` | `/api/memory` | 353-361 | token | Read per-user memory file (`memory.md` or `memory-<uid>.md`); missing file returns `{content:""}` |
| `POST` | `/api/memory` | 362-378 | token | Write per-user memory; 256 KB cap (line 365); optimistic `expected_content` CAS returns `409` with the current content on conflict (lines 369-371); atomic tmp+rename with `mode:0o600` (lines 372-375) |
| `POST` | `/api/messages` | 381-393 | token | Insert a chat message; `user`, `session`, `role`, `quote`, `text`, JSON-stringified `meta` plus the standard tool-turn columns |
| `GET` | `/api/messages` | 394-414 | token | Read messages; `limit` (default 100, cap 1000), optional `session=`, optional `turns=` (0..50, returns only the last N distinct turn ids) |
| `POST` | `/api/session` | 416-434 | token | Start a new session (`action:"new"`, generates `s-<ts>-<hex>` and `cur_session_<USER>`) or set a known session+note (`action:"set"`) |
| `GET` | `/api/session` | 435-439 | token | Read current session id and `note_uid` for the caller |
| `POST` | `/api/notes` | 442-483 | token | Save or update a note; identity is `note_uid` (preferred) or `id` (legacy); `expected_version` is required for updates and uses compare-and-set on `version` (lines 467-473) |
| `GET` | `/api/notes` | 484-500 | token | List notes for the caller, with optional `q=` LIKE search across `title` and `content_md` |
| `POST` | `/api/notes/get` | 501-517 | token | Fetch a single note by `note_uid` / `id` / `session` / `title`; ambiguous multi-row matches return `409` with a `candidates` array so callers can retry with `note_uid` |
| `DELETE` | `/api/notes` | 518-521 | token | Delete a note by `note_uid` or `id`; runs the shared `deleteNote()` helper at lines 219-227 |
| `POST` | `/api/notes/delete` | 523-526 | token | Legacy alias for the DELETE route (test scripts and `sendBeacon` callers) |
| `POST` | `/api/notes/search` | 527-539 | token | Cross-collection search: returns up to 20 note hits and 20 message hits, both scoped to the caller |
| `POST` | `/api/users` | 542-554 | owner-only | Create or look up a secondary user; case-insensitive match returns the existing token (`existed: true`); `owner` is reserved |
| `GET` | `/api/users` | 555-558 | owner-only | List secondary users (does not include `owner` itself) |
| `POST` | `/api/logs` | 561-572 | token | Bulk insert run-log events in a single `BEGIN…COMMIT` transaction; max 500 entries per call, fields truncated to `level:10 / tag:60 / detail:2000` |
| `GET` | `/api/logs` | 573-577 | token | Read last N log rows for the caller (default 200, cap 1000) |
| `DELETE` | `/api/logs` | 578-582 | token | Wipe the caller's own logs |
| `POST` | `/api/search` | 585-596 | token | Delegate to `webSearch` (AnySearch); `query` required, `max_results` clamped 1..10 |
| `POST` | `/api/extract` | 599-610 | token | Delegate to `webExtract` (AnySearch); URL must be `http`/`https`, no embedded credentials |
| `POST` | `/api/image` | 613-624 | token | Generate an image via `mmx image generate`, return as `data:image/png;base64,…` |
| `POST` | `/api/upload_image` | 627-638 | token | Persist a `data:image/(png|jpe?g|gif|webp);base64,…` payload under `images/` and return the public `/images/<filename>` URL |

A handful of routes (`/api/search`, `/api/extract`, `/api/image`, `/api/upload_image`) deliberately omit `USER` from their handler signature because they only proxy to a CLI subprocess and do not need it; they still require a valid token because of the dispatcher-level check at lines 661-666.

## Cross-session memory: `memory.md` and `memory-{user}.md`

Memory lives as plain Markdown files in the bridge directory:

- `memory.md` is the owner file (`MEMORY_PATH`, `alongside-bridge.js` line 25).
- `memory-<uid>.md` is the per-secondary-user file; `memoryPathFor(uid)` (`alongside-bridge.js` line 26) maps `"owner"` to `MEMORY_PATH` and any other uid to `path.join(ROOT, "memory-" + uid + ".md")`.

Writes go through `POST /api/memory` (lines 362-378) and follow a strict atomic pattern: write to `<path>.tmp-<pid>-<ts>` with `mode:0o600`, then `renameSync` to the final path, then `chmodSync` to `0600`. Optimistic concurrency uses an `expected_content` field: if the request body's expected string does not match the on-disk content, the API returns `409 {"error":"memory changed", "content":<current>}` so the model can retry with the actual content (lines 369-371). Read size is capped at 256 KB on the byte count (line 365).

`memory.md` and `memory-*.md` are both gitignored (`.gitignore` lines 26-27). The audit caught `memory-alice.md` having been committed in an earlier revision; the historical fix is described in `docs/code-audit-current.md` lines 118-119 and `docs/repair-acceptance-current.md` line 11 ("已跟踪的 memory-alice.md 从 Git 索引移除但保留本地文件").

## Image generation (mmx)

`generateImage(prompt)` (`alongside-bridge.js` lines 264-279) shells out to the local `mmx` CLI:

- Command: `mmx image generate --prompt <prompt> --out <tmpfile.png> --quiet --non-interactive --timeout 240`
- Tmp path: `os.tmpdir()/alongside-img-<ts>-<rand>.png`
- Timeouts: subprocess `timeout: 250000` ms, `maxBuffer: 10 MB`
- On error, the tmp file is `unlink`ed and the error (with the first 300 chars of stderr) is rethrown.
- On success, the PNG is read into memory and returned as `data:image/png;base64,…`. The tmp file is removed afterwards. The base64 string is what `POST /api/image` ships to the client (lines 613-624).

`POST /api/upload_image` is the companion route for AI-generated images: it accepts a `data:` URL from the client, validates the regex `^data:image/(png|jpe?g|gif|webp);base64,(.+)$` (`alongside-bridge.js` lines 284-289), and writes the buffer to `images/img-<ts>-<rand>.<ext>` under `mode` left at default (the directory is created with `mkdir {recursive:true}`). It returns `/images/<filename>` so the editor can `<img src=…>` it. This route exists so the client does not have to keep multi-megabyte base64 strings in `localStorage` — the audit records the rationale as `P1-3: 避免 dataUrl 撑爆 localStorage` (lines 281-298; cf. `docs/code-audit-current.md` P0 item 1 which originally caught that dataUrls were part of the attack surface).

## AnySearch delegation

AnySearch is invoked via `python3` and the script at `~/.agents/skills/anysearch/scripts/anysearch_cli.py` (`alongside-bridge.js` line 241). Two wrappers exist:

- `webSearch(query, maxResults)` (lines 252-254) — `python3 anysearch_cli.py search "<query>" --max_results <N>`. The query is truncated to 300 chars (line 253); `max_results` is clamped at the API layer to 1..10 by `clampLimit(max_results, 5, 10)` at the call site (line 589).
- `webExtract(url)` (lines 255-262) — `python3 anysearch_cli.py extract --url <url>`. The URL is parsed by `new URL(...)`; only `http:` and `https:` are accepted, and embedded credentials (`parsed.username || parsed.password`) cause the promise to reject with `"网址不能包含登录凭据"`. The subprocess gets a longer 90 s timeout and 8 MB buffer because page bodies are larger (line 261).

Both run via `execFile` with `cwd: path.dirname(ANYSEARCH)` so the script finds its sibling files (line 245). Errors are resolved with `err.message + (stderr ? " " + stderr.slice(0,300) : "")` (line 247) so the client gets a real reason rather than a generic 500. The `POST /api/search` and `POST /api/extract` routes (lines 585-610) wrap these and log first-50-chars on success and first-150-chars on failure.

## Public-files whitelist

Static-file serving is the single most security-sensitive surface in the bridge. The whitelist lives inline in the dispatcher (`alongside-bridge.js` lines 677-690) and is the only path by which a request can read from disk without an auth header:

```js
const publicFiles = new Map([
  ["/", "alongside-notes.html"],
  ["/alongside-notes.html", "alongside-notes.html"],
  ["/alongside-pm.js", "alongside-pm.js"],
  ["/alongside-md.js", "alongside-md.js"],
  ["/alongside-pm.css", "alongside-pm.css"],
  ["/vendor/mermaid.min.js", "vendor/mermaid.min.js"],   // local-first: mermaid 11.17.2 vendored, offline-capable
]);
let file = publicFiles.get(pathname);
if(!file && /^\/images\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pathname)) file = pathname.slice(1);
if(!file && /^\/bn-assets\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pathname)) file = pathname.slice(1);
```

Properties of the whitelist:

- `alongside-notes.html`, `alongside-pm.js`, `alongside-md.js`, `alongside-pm.css`, `vendor/mermaid.min.js` are the only first-class entries; anything else returns `404`.
- `/images/<name>` accepts hashed/structured names matching a tight character class — leading alnum, then alnum/`._-`, no path separators, no dot-prefix (so `../` traversal and hidden files are rejected). The directory `images/` is gitignored (`.gitignore` line 9) because it can hold arbitrary user-dropped images that were uploaded through `/api/upload_image`.
- `/bn-assets/<name>` follows the same regex and exists for BlockNote build-time fonts with hashed names (line 688).
- `serveStatic()` (lines 312-341) uses `path.join(ROOT, file)` and never lets user input feed `fs.statSync`/`fs.readFileSync` raw — the regex enforces it. `pathname` is `decodeURIComponent`-d first (line 675); an invalid encoding throws `HttpError(400)` via the catch on line 676.

The audit notes this whitelist as the closing of P0 item 1 ("未认证用户可下载令牌、数据库、长期记忆及 `.git` 文件") in `docs/code-audit-current.md` lines 13-19, and the corresponding acceptance entry in `docs/repair-acceptance-current.md` lines 5 ("桥接安全：静态文件白名单").

## Important invariants, failure modes, and boundaries

- **Immutability of `note_uid`**: a `BEFORE UPDATE OF note_uid ON notes` trigger aborts any attempt to rewrite it (lines 173-176). The save route enforces a regex (`/^n-\d{8}-\d{6}-[a-f0-9]{8}$/`, lines 418, 454) so a malformed UID never enters the table.
- **Optimistic concurrency on notes**: `POST /api/notes` requires `expected_version` for any update; mismatched versions respond with the current row's `version` so the caller can retry (lines 450-473). The legacy `id`-based path is still accepted for old clients but loses to `note_uid` when both are present (lines 458-462).
- **Optimistic concurrency on memory**: `POST /api/memory` uses an `expected_content` compare-and-set (lines 369-371).
- **Atomic memory write**: tmp-file + `renameSync` + `chmodSync` (lines 372-375); a crash mid-write leaves the previous file intact.
- **Body size limit**: `readBody()` defaults to 8 MB (line 191); over-limit requests are rejected with `HttpError(413)` and the connection destroyed, so the client gets a clean 413 rather than a half-response (`docs/code-audit-current.md` P2 item 10).
- **Memory size limit**: 256 KB on `POST /api/memory` (line 365).
- **Log batch cap**: `POST /api/logs` accepts at most 500 entries per call (line 564); each is truncated to `level:10 / tag:60 / detail:2000` and wrapped in a single `BEGIN…COMMIT` (lines 565-570).
- **Owner token never appears in the `users` table**: the literal name `"owner"` is reserved on creation (line 547) and any historical secondary user whose row `lower(name)="owner"` is silently refused at auth time (line 62).
- **Timing-safe owner comparison**: `tokenEqual()` (lines 52-56) wraps both sides in `Buffer` and uses `crypto.timingSafeEqual`, so token comparison does not leak length or byte content via timing.
- **CORS never echoes arbitrary origins**: only same-origin, or origins in `EXTRA_ORIGINS`, are echoed in `Access-Control-Allow-Origin` (lines 647-655). The audit's P0 item 1 fix is encoded here.
- **No path traversal in `/images`/`/bn-assets`**: the regex disallows `..`, leading dots, and `/`; only a flat filename is passed to `serveStatic()`.
- **Static-file cache hygiene**: `Cache-Control: no-cache` + weak `ETag` from size+mtime; `If-None-Match` → `304` with no body; text assets under 8 MB are also kept gzip-compressed in memory keyed by `(mtimeMs, size)` (lines 312-335).
- **Module-scope closure trap**: the comment at lines 343-348 documents that `deleteNote()` is now module-scope but takes `USER` as an explicit argument because an earlier version closed over a request-callback `let USER` and crashed under strict mode — both `DELETE /api/notes` and `POST /api/notes/delete` pass `USER` through (`alongside-bridge.js` lines 519, 524).
- **`search_notes` cross-collection `LIKE`**: notes and messages are searched with `LIKE '%q%'` and the result set is capped at 20 hits each (`alongside-bridge.js` lines 532-538). The audit flags this as a candidate for FTS5 once data volume grows (`docs/code-audit-current.md` "性能与工程优化" item 2).

## Configuration and operations

| Knob | Source | Default | Effect |
|---|---|---|---|
| `PORT` | CLI argv `[2]` | `8787` | Listen port (`alongside-bridge.js` line 21) |
| `HOST` / `ALONGSIDE_HOST` | env | `0.0.0.0` | Bind host. Use `127.0.0.1` for loopback-only (`alongside-bridge.js` line 22) |
| `ALONGSIDE_TOKEN` | env | unset → auto-generate | Overrides `.alongside-token` (`alongside-bridge.js` lines 42-50) |
| `ALONGSIDE_ALLOWED_ORIGINS` | env | empty | Comma-separated extra CORS origins (`alongside-bridge.js` lines 641-642) |
| `.alongside-token` | file | auto-created 0600 | First-boot token store (`alongside-bridge.js` lines 42-50, 699-704) |
| `alongside.db*` | file | `__dirname/alongside.db` (WAL) | Notes, messages, events; gitignored (`.gitignore` lines 10-14) |
| `memory.md` | file | absent until first write | Owner's cross-session memory; gitignored |
| `memory-<uid>.md` | file | absent until first write | Secondary-user memory; gitignored (`.gitignore` lines 26-27) |
| `images/` | dir | absent until first upload | Persisted uploaded/generated images; gitignored (`.gitignore` line 9) |

Boot logging (`alongside-bridge.js` lines 699-704) prints the URL, the database path, and the access token — first-run users copy the token into the page UI; subsequent runs read it from `.alongside-token`.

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

- `docs/regression-audit-fixes.js` is the comprehensive security/isolation/CAS regression suite. It uses a temp dir, random port, fresh database, and real Firefox, and explicitly covers sensitive files, CORS, owner escalation, log isolation, multi-user restart migration, UID/CAS, same-session/same-title coexistence, save-parameter isolation, post-load/new context sync, component round-trips, XSS, highlighting, history, the save queue, SSE, CSS, and `file://` mode (`docs/repair-acceptance-current.md` line 31).
- `docs/regression-2026-09.js` is the base isolation regression (17/17 in the original pass; cf. `docs/repair-acceptance-current.md` lines 26, 44).
- `docs/_tb.js` is the shared harness: token injection, real-model config loading, and boot helpers used by the bughunt/audit scripts (`README.md` line 146).
- `npm test` runs the full chain — build + unit tests + base regression + audit-fix regression + ops-coverage regression — and is the documented upgrade gate (`package.json` lines 7-15; `docs/upgrade-policy.md`).
- `node --check alongside-bridge.js` and `git diff --check` are part of the documented acceptance (`docs/repair-acceptance-current.md` lines 19-22, 29).

## Cross-references

- Editor surface and the `__alongsidePM`/`__alongsideBN` contract: `/openwiki/architecture/editor-island.md`.
- Static-file CORS/owner-token hardening: `docs/code-audit-current.md` P0 items 1-2 and `docs/repair-acceptance-current.md` lines 5-11.
- Multi-user data migration and user table creation: `alongside-bridge.js` lines 152-186.
- Memory gitignore history and the `memory-alice.md` cleanup: `docs/code-audit-current.md` P2 item 11 and `docs/repair-acceptance-current.md` line 11.
- AnySearch script and CLI dependencies: `~/.agents/skills/anysearch/scripts/anysearch_cli.py` (path is hard-coded at `alongside-bridge.js` line 241).
- mmx CLI integration: invoked as `mmx image generate …` (`alongside-bridge.js` lines 265-279).
- Local model provider configuration that pairs with this bridge: `README.md` "配置模型" and `alongside.cfg` referenced by `docs/repair-acceptance-current.md` line 49.
