---
type: "Reference"
title: "Security Model"
openwiki_generated: true
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-ea70eb6c045047448e446296
    resource: repo://.gitignore
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-89e6dcf846b9858ddc1c2621
    resource: repo://docs/code-audit-current.md
  - id: openwiki-source-d60a7d7013dfda2ca53618c6
    resource: repo://docs/regression-audit-fixes.js
  - id: openwiki-source-6cd3e5d30b45e69bc96285e5
    resource: repo://src/bn/md-import.js
  - id: openwiki-source-50c2bfd3468918f5fb2a3873
    resource: repo://test/md-import.test.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---


# Security Model

This page catalogs the defenses the system enforces on its most sensitive surfaces: who can authenticate, what they can read, what crosses the network, and what can be made to run in the browser. The original audit (`docs/code-audit-current.md` items P0-1, P0-2, P1-7) flagged two directly exploitable chains and a persistent XSS; the fixes are encoded in `alongside-bridge.js` (bridge token, static-file whitelist, CORS allowlist, owner reserved name, per-user column) and `src/bn/md-import.js` (Markdown import XSS hardening). The audit fix labels are kept near each defense so future runs can re-verify the originating finding.

## Threat surface

The service runs on the user's machine (`alongside-bridge.js` lines 21-22): `HOST` defaults to `0.0.0.0` and `PORT` to `8787`, with `ALONGSIDE_HOST=127.0.0.1` available to restrict to loopback. On any LAN-reachable bind the following are exposed:

1. The bridge token (32 hex chars), the SQLite database, and per-user Markdown memory files on disk.
2. Every other user's notes, chat history, and run logs if the bridge stores more than one tenant.
3. The browser session of anyone who opens `http://<host>:8787/` — and through it, the ability to load arbitrary HTML, run arbitrary JavaScript, and exfiltrate the token to a third-party Origin.

The defenses below address each in turn.

## Bridge token and timing-safe comparison

The bridge token is the only credential that authorizes `/api/*` traffic. Two properties matter:

- **Generation and storage** (`alongside-bridge.js` lines 41-50). On boot, `loadOrCreateToken()` reads `ALONGSIDE_TOKEN` from the environment if set, otherwise reads `.alongside-token` next to the script; if that file is missing it generates `crypto.randomBytes(16).toString('hex')` and writes it with `{ mode: 0o600 }` (then `chmodSync` to belt-and-braces the permission). Both `.alongside-token` and the `memory*.md` files are listed in `.gitignore` (`.gitignore` lines 26-30) so they cannot be checked in by accident; an earlier revision that did check in `memory-alice.md` was scrubbed from the index in the audit acceptance (`docs/repair-acceptance-current.md` line 11).
- **Constant-time comparison** (`alongside-bridge.js` lines 52-56). `tokenEqual(a, b)` wraps both sides in `Buffer.from(String(a || ""))`, requires equal lengths, then calls `crypto.timingSafeEqual`. Plain `===` comparison leaks byte-by-byte match progress; the audit caught this exact defect under P0 item 1 ("CORS 对任意 HTTP(S) Origin 原样回显"; `docs/code-audit-current.md` lines 13-19) and the implementation now matches the documentation (`docs/code-audit-current.md` "性能与工程优化" item 6).
- **Header or query transport** (`alongside-bridge.js` lines 57-63). `authUser()` reads `X-Alongside-Token` first, then `?token=` (for `sendBeacon` and other no-header callers). The query-string form is a deliberate fallback, not a preference, and the same `tokenEqual` check applies to both paths.

```mermaid
flowchart TD
    Req["HTTP request"] --> Hdr{"Has X-Alongside-Token?"}
    Hdr -- "yes" --> BufA["Buffer.from(header)"]
    Hdr -- "no" --> Qry{"Has ?token= ?"}
    Qry -- "yes" --> BufA
    Qry -- "no" --> Reject["401 unauthorized"]
    BufA --> Ts["crypto.timingSafeEqual"]
    TokBuf["Buffer.from(BRIDGE_TOKEN)"] --> Ts
    Ts -- "match" --> Owner["resolve user = 'owner'"]
    Ts -- "mismatch" --> Row["SELECT name FROM users WHERE token = ?"]
    Row -- "name lowercased != owner" --> User["resolve user = name"]
    Row -- "name = owner or no row" --> Reject
```

_Caption: token verification flow — equal-length Buffer wrap + timingSafeEqual, then table lookup with owner reserved-name guard._

## `owner` is a reserved user name

`authUser()` and the `POST /api/users` route both refuse to ever authenticate a non-owner row whose name lowercases to `"owner"`. Two enforcement points exist for defense in depth (`alongside-bridge.js` lines 61-62, 547):

- **Creation** (`/api/users`, line 547). A request body `{name:"owner"}` returns `400 {"error":"owner 是系统保留用户名"}`. The audit-correct test "owner 保留名被拒绝" hits this exact response code (`docs/regression-audit-fixes.js` line 60).
- **Authentication** (line 62). If a legacy database still contains a row named `owner` from an earlier bridge version that did allow this, the row is silently refused — the function returns `null` and the request gets a clean `401`. The literal string `"owner"` is never stored in the `users` table; only the primary token from `.alongside-token` or `ALONGSIDE_TOKEN` ever resolves to it.

The combination closes the audit's P0 item 2 (`docs/code-audit-current.md` lines 21-27): previously a secondary user named `owner` was created, then `authUser()` returned `"owner"` and `USER === "owner"` granted it full administrator access. Now both the privilege boundary and the identity layer reject the name.

## Per-user isolation across every table

Every table that holds user data carries a `user` column and every read/write filters by it. The columns are added by a guarded migration that backfills all pre-existing rows to `"owner"` (`alongside-bridge.js` lines 152-166, 178-183):

- `notes.user` — default `'owner'`, paired with `idx_notes_user_title` (`user, title, updated_at DESC`) and `idx_notes_user_session` (`user, session, id`) (lines 167-183).
- `messages.user` — default `'owner'`, with `idx_messages_user_session` (`user, session, id`) (lines 161-163, 179).
- `events.user` — default `'owner'`, with `idx_events_user_id` (`user, id DESC`) (lines 163, 180). The audit caught this table sharing rows across users as P1 item 8 (`docs/code-audit-current.md` lines 71-78); the migration is the closing fix.

Two consequences matter:

   - Every `/api/*` query in `alongside-bridge.js` either binds `USER` directly (e.g. `WHERE user=?` on `notes` lines 459-460, 492-497, 504-505, 507, 511, 533-537) or receives `USER` as the explicit context field (the dispatch comment at lines 343-348 documents the prior module-scope closure bug that this design replaced). `deleteNote(USER, …)` (lines 219-227) is a module-scope function that takes `USER` as its first argument for the same reason.
   - State keys are user-scoped: `cur_session_<USER>` and `cur_note_uid_<USER>` (lines 420, 436-438). Legacy single-tenant `current_session` was migrated into `cur_session_owner` (lines 184-185) so multi-tenant restarts do not leak the owner's session id to a secondary user's `/api/session` response.

```mermaid
erDiagram
    users ||--o{ notes : "owns"
    users ||--o{ messages : "owns"
    users ||--o{ events : "owns"
    notes ||--o{ messages : "session"
    notes {
      TEXT user
      TEXT note_uid "immutable identity"
    }
    messages {
      TEXT user
    }
    events {
      TEXT user
    }
```

_Caption: every persisted row is bound to a tenant; queries always carry `WHERE user = ?`._

## CORS allowlist via `ALONGSIDE_ALLOWED_ORIGINS`

The bridge echoes `Access-Control-Allow-Origin` only for origins it can prove (same-origin) or has been told to trust (explicit allowlist). The check runs before the auth step so the worst case is `403`, never an origin reflection with credentials attached (`alongside-bridge.js` lines 641-666):

- **No Origin header** → no CORS headers emitted; auth still runs. The same applies to legacy or extension callers that do not set Origin.
- **Same-origin** (`origin === "http://" + req.headers.host`, line 648) → echo the origin and the standard allow set (`Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, X-Alongside-Token`, `Vary: Origin`, lines 650-655).
- **In allowlist** (`EXTRA_ORIGINS.has(origin)` from `ALONGSIDE_ALLOWED_ORIGINS`, lines 641-642) → same headers.
- **Any other origin on `/api/*`** → `403 {"error":"origin not allowed"}` (line 663); `OPTIONS` preflight on a denied origin returns `403` (line 657).

The allowlist is loaded exactly once at boot from a comma-split string and never re-read per request, so it cannot be polluted by a request header. The audit-correct tests "任意 Origin 不再获得 CORS" and "跨源 API 被拒绝" verify both halves (`docs/regression-audit-fixes.js` lines 56-58).

## Strict static-file whitelist (DB / memory / token stay off HTTP)

Static files are intentionally token-free so `<img src="/images/…">` and the build output can load without coordinating headers. The safety net is that only a fixed set of paths can reach `fs.statSync`/`fs.readFileSync` at all; anything else is a clean `404` (`alongside-bridge.js` lines 672-690):

```js
const publicFiles = new Map([
  ["/", "alongside-notes.html"],
  ["/alongside-notes.html", "alongside-notes.html"],
  ["/alongside-pm.js", "alongside-pm.js"],
  ["/alongside-md.js", "alongside-md.js"],
  ["/alongside-pm.css", "alongside-pm.css"],
  ["/vendor/mermaid.min.js", "vendor/mermaid.min.js"],
]);
let file = publicFiles.get(pathname);
if(!file && /^\/images\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pathname)) file = pathname.slice(1);
if(!file && /^\/bn-assets\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pathname)) file = pathname.slice(1);
if(!file){ res.writeHead(404, {"Cache-Control":"no-store"}); return res.end("not found"); }
```

The whitelist has these properties:

- `/`, `alongside-notes.html`, `alongside-pm.js`, `alongside-md.js`, `alongside-pm.css`, `vendor/mermaid.min.js` are the only first-class entries.
- `/images/<name>` accepts a tight character class (leading alnum, then alnum/`._-`; no `/`, no leading `.`) so `../` traversal and hidden files are rejected. The `images/` directory is gitignored (`.gitignore` line 9) because it holds arbitrary uploaded content.
- `/bn-assets/<name>` follows the same regex for BlockNote build-time fonts whose names are content hashes.
- `pathname` is `decodeURIComponent`'d (line 675); invalid encoding throws `HttpError(400)` (line 676).

The P0-1 closing tests confirm the boundary holds: `GET /.alongside-token` and `GET /alongside.db` return `404` (`docs/regression-audit-fixes.js` lines 54-55). The same logic keeps `memory.md` and `memory-<uid>.md` off HTTP — both filenames are gitignored and there is no static path that can resolve them. `serveStatic()` (lines 312-341) further stamps every response with `X-Content-Type-Options: nosniff` and a weak `ETag` so the browser cannot MIME-sniff and cannot accidentally cache a stale build.

## XSS defenses in the Markdown import path

The Markdown import path (`src/bn/md-import.js`) is the only place where attacker-controlled strings (model output, restored user files, imported attachments) become HTML. Four defenses run together to keep that path from running arbitrary JavaScript:

### `escT` escapes every interpolation

`escT(s)` is the single source of HTML escaping (`src/bn/md-import.js` lines 11-13). It maps `& < > " '` to their entity forms and is the only function that produces raw HTML in this module; every other emission goes through it. The component label is escaped explicitly so a model-generated `[!ALONGSIDE]` header cannot smuggle in `<img onerror=…>` (line 47: `escT(L.replace("> [!ALONGSIDE]", "").trim()) || "组件"`). The single test "[!ALONGSIDE] 组件 label 全转义（导入注入防护）" pins the property (`test/md-import.test.js` lines 73-77).

### `inlineMD` runs only over escaped text

`inlineMD(s)` first runs `escT`, then applies a fixed set of regexes for code spans, bold, italic, highlights, and links (`src/bn/md-import.js` lines 21-33). Because every pattern operates on the escaped string, no inline HTML can ever reach the output: a payload like `<script>alert(1)</script>` becomes `&lt;script&gt;alert(1)&lt;/script&gt;` before any markup is added (the test "inlineMD 不放行裸 HTML" enforces this, `test/md-import.test.js` lines 12-16).

### Link and image protocol whitelist

Two regexes in `inlineMD` and the image-line branch of `mdToNoteHTML` enforce a tight allowlist on `src`/`src`-set targets:
<!-- openwiki: broken internal link [https?://…|mailto:…|/...] file "https?://…|mailto:…|/..." does not exist. Fix the href or restore the target, then delete this comment. -->
- Links (`src/bn/md-import.js` line 30): `[text](https?://…|mailto:…|/...)` produces an `<a>`; any other scheme falls through to the second regex which renders the link as plain text in parentheses (line 31). `javascript:alert(1)` therefore becomes `点我（javascript:alert(1)）` rather than a clickable link (test "inlineMD 链接协议白名单：javascript: 降级为纯文字", `test/md-import.test.js` lines 22-28).
- Images (`src/bn/md-import.js` lines 67-74 and 241-244): the allowed set is `https?://`, `/...` (site-relative), or `data:image/(png|jpe?g|gif|webp);base64,…`. Anything else — including `javascript:` — is rendered as a placeholder box that says "图片源不可信，未加载" (test "图片源协议白名单：白名单内渲染、javascript: 降级占位", `test/md-import.test.js` lines 82-87).

### Structured table rebuild from data, not HTML

The audit found that legacy `content_html` rows stored table cell `outerHTML` and rendered it directly into `innerHTML`, which let old database rows replay event handlers (`docs/code-audit-current.md` P1 item 7, lines 63-69). The Markdown path's table compartment now treats tables as data, not HTML:

- Each Markdown row is parsed into a `string[]` of cell text — `parseRow` (`src/bn/md-import.js` lines 135-138) splits on `|`, escapes `\|`, strips leading/trailing `|`, and trims.
- Cells are then emitted by joining `escT(c)` (lines 140-146) into `<th>`/`<td>` tags. There is no path by which attacker HTML inside a cell can become executable.
- Empty table headers get auto-names `列1`, `列2`, … (line 139), empty data rows are preserved (the audit-regression acceptance line 89-90 explains this protects the user's `N×M` placeholder use-case), and an entirely header-only table gets a placeholder `—` row (line 148).
- Separators are filtered to "the second line and only if it actually contains `-`/`:`" (line 133), so an all-empty row that happens to look like a separator does not split the table.

The same pattern is mirrored on the AI Block Protocol projection (`src/bn/ai-protocol.js`): a `table` block is `{rows: string[][]}`, and `protoBlockToBN` rebuilds `tableContent` → `tableRow` → `tableCell` from those rows rather than from any HTML string (`/openwiki/architecture/editor-island.md` lines 68-70). So even if a malicious note reached the editor via the protocol layer, table cells cannot carry event attributes.

```mermaid
flowchart LR
    Md["Markdown 文本"] --> Esc["escT 全文转义"]
    Esc --> Inline["inlineMD 行内规则"]
    Inline --> LinkCheck{"链接/图片协议"}
    LinkCheck -- "白名单内" --> Keep["生成 a 或 img"]
    LinkCheck -- "javascript: 等" --> Drop["降级为占位框或纯文字"]
    Keep --> TableParse["表格: parseRow → string[][]"]
    Drop --> TableParse
    TableParse --> Rebuild["逐格 escT 重建 th/td"]
    Rebuild --> HTML["受控 HTML 输出"]
```

_Caption: Markdown import path — escape, regex over escaped text, protocol allowlist, structured table rebuild; no `innerHTML` interpolation of attacker HTML._

## Runtime data is never served over HTTP

The whitelist above is the boundary, and several other runtime artifacts sit firmly behind it:

- `alongside.db` and the `-shm`/`-wal` sidecars are gitignored (`.gitignore` lines 10-14) and not in the static whitelist. The bridge owns all reads/writes via `node:sqlite`'s `DatabaseSync` (`alongside-bridge.js` lines 19, 68).
- `memory.md` (owner) and `memory-<uid>.md` (secondary users) live behind `memoryPathFor(USER)` (`alongside-bridge.js` lines 25-26) and are only reachable via the token-gated `GET/POST /api/memory` routes (lines 353-378). Writes go through an atomic `tmp` + `renameSync` + `chmodSync(0600)` pattern (lines 372-375), with a 256 KB body cap (line 365) and optimistic `expected_content` CAS (lines 369-371) that returns `409 {"error":"memory changed","content":…}` on conflict.
- `.alongside-token` is only read by `loadOrCreateToken()` at boot (lines 42-50) and never served. The audit fix replaced a previous implementation where `GET /.alongside-token` returned `200` with the token body (`docs/code-audit-current.md` lines 13-19); the regression assertion is the first check in `docs/regression-audit-fixes.js` line 54.

## Configuration knobs

| Knob | Source | Effect |
|---|---|---|
| `ALONGSIDE_TOKEN` | env | Overrides `.alongside-token`; same timing-safe comparison applies (`alongside-bridge.js` lines 42-50) |
| `ALONGSIDE_HOST` | env | Defaults to `0.0.0.0`; use `127.0.0.1` for loopback-only (`alongside-bridge.js` line 22) |
| `ALONGSIDE_ALLOWED_ORIGINS` | env | Comma-separated extra CORS origins (`alongside-bridge.js` lines 641-642) |
| `PORT` | CLI argv `[2]` | Listen port (`alongside-bridge.js` line 21) |

## Defense summary

The four boundaries below are the audit-correctness contract:

1. **Authentication**: constant-time token comparison (`tokenEqual`); the literal name `owner` is reserved at both creation and lookup so no non-owner row can ever authenticate as the administrator.
2. **Tenant isolation**: `notes`, `messages`, `events` all carry `user`, all queries filter by it, and per-user `state` keys keep session and `note_uid` pointers scoped.
3. **Transport**: CORS echoes only same-origin or `ALONGSIDE_ALLOWED_ORIGINS` matches; static files are limited to a fixed path map plus two regex-gated directories; `alongside.db`, `memory*.md`, and `.alongside-token` are never reachable over HTTP.
4. **Content**: Markdown strings are escaped by `escT` before any rule runs; inline HTML is structurally impossible; links and images pass a protocol allowlist; tables are rebuilt from `string[][]` rather than rendered from attacker HTML.

## Focused tests

- `test/md-import.test.js` is the unit-level gate for the Markdown import path. Relevant cases: `escT 转义全部危险字符`, `inlineMD 不放行裸 HTML`, `inlineMD 链接协议白名单：javascript: 降级为纯文字`, `[!ALONGSIDE] 组件 label 全转义（导入注入防护）`, `图片源协议白名单：白名单内渲染、javascript: 降级占位`, `表格：转义竖线、空表头自动命名、行间空行不拆散` (`test/md-import.test.js` lines 8-50, 73-87).
- `docs/regression-audit-fixes.js` is the audit-correctness integration suite. Relevant cases: `敏感令牌不再作为静态文件暴露`, `数据库不再作为静态文件暴露`, `任意 Origin 不再获得 CORS`, `跨源 API 被拒绝`, `owner 保留名被拒绝`, `日志按用户隔离且负 limit 不绕过`, `重启迁移不会跨租户删除同名笔记` (`docs/regression-audit-fixes.js` lines 54-73).
- `npm test` chains `npm run build`, the base regression (`docs/regression-2026-09.js`), the audit-fix regression (`docs/regression-audit-fixes.js`), and the ops-coverage regression (`docs/regression-ops-coverage.js`), plus `npm audit --json` and `node --check alongside-bridge.js`; all must pass (`docs/repair-acceptance-current.md` lines 17-30, 124).

## Cross-references

- Bridge token, static whitelist, CORS allowlist, owner reserved name, per-user column, and `state` key partitioning: `/openwiki/architecture/local-bridge.md`.
- Markdown import escape, link/image protocol whitelist, and structured table rebuild: `/openwiki/concepts/markdown-roundtrip.md`.
- `note_uid` immutability, optimistic `expected_version` CAS, and multi-user data migration: `/openwiki/concepts/persistence.md`.
- Original audit findings: `docs/code-audit-current.md` P0 items 1-2, P1 items 7-8, P2 item 11.
- Audit closure and acceptance results: `docs/repair-acceptance-current.md` lines 5-11, 26-30.
- Editor island contract and the AI Block Protocol projection (table rebuild for `update_block`): `/openwiki/architecture/editor-island.md` lines 68-80.
