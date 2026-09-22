---
type: "Reference"
title: "Security Model"
description: "Defenses on every sensitive surface: timing-safe owner-token compare, reserved 'owner' name refused at creation AND at auth time (defense in depth), strict static-file whitelist with /images and /bn-assets regex, CORS allowlist with explicit preflight 403, owner-only user management, XSS / HTML escaping in the Markdown import path, and per-user row-level isolation via WHERE user=? in every query."
tags: [security, bridge, token, timing-safe, cors, whitelist, owner, isolation, xss, markdown, multi-user, md-import, regression]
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
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---


# Security Model

This page catalogs the defenses the system enforces on its most sensitive surfaces: who can authenticate, what they can read, what crosses the network, and what can be made to run in the browser. The original audit (`docs/code-audit-current.md` items P0-1, P0-2, P1-7, P1-8) flagged two directly exploitable chains, a persistent XSS, and a cross-tenant event log; the fixes are encoded in `alongside-bridge.js` (bridge token, static-file whitelist, CORS allowlist, owner reserved name, per-user column) and `src/bn/md-import.js` (Markdown import XSS hardening). The audit fix labels are kept near each defense so future runs can re-verify the originating finding.

## Threat surface

The service runs on the user's machine (`alongside-bridge.js` lines 21-22): `HOST` defaults to `0.0.0.0` and `PORT` to `8787`, with `ALONGSIDE_HOST=127.0.0.1` available to restrict to loopback. On any LAN-reachable bind the following are exposed:

1. The bridge token (32 hex chars), the SQLite database, and per-user long-term memory on disk.
2. Every other user's notes, chat history, run logs, and revision ledger if the bridge stores more than one tenant.
3. The browser session of anyone who opens `http://<host>:8787/` — and through it, the ability to load arbitrary HTML, run arbitrary JavaScript, and exfiltrate the token to a third-party Origin.

The defenses below address each in turn.

## Bridge token and timing-safe comparison

The bridge token is the only credential that authorizes `/api/*` traffic. Three properties matter:

- **Generation and storage** (`alongside-bridge.js` lines 40-54). On boot, `loadOrCreateToken()` reads `ALONGSIDE_TOKEN` from the environment if set, otherwise reads `.alongside-token` next to the script; if that file is missing it generates `crypto.randomBytes(16).toString('hex')` and writes it with `{ mode: 0o600 }` (then `chmodSync` to belt-and-braces the permission). `.alongside-token` and the legacy `memory*.md` files are listed in `.gitignore` (`.gitignore` lines 26-31) so they cannot be checked in by accident; an earlier revision that did check in `memory-alice.md` was scrubbed from the index in the audit acceptance (`docs/repair-acceptance-current.md` line 11; see `docs/code-audit-current.md` P2 item 11).
- **Constant-time comparison** (`alongside-bridge.js` lines 57-61). `tokenEqual(a, b)` wraps both sides in `Buffer.from(String(a || ""))`, requires equal lengths, then calls `crypto.timingSafeEqual`. Plain `===` comparison leaks byte-by-byte match progress; the audit caught this exact defect under "性能与工程优化" item 6 (`docs/code-audit-current.md` line 127) and the implementation now matches the documentation (`README.md` line 58: "计时安全比较").
- **Header or query transport** (`alongside-bridge.js` lines 62-68). `authUser()` reads `X-Alongside-Token` first, then `?token=` (for `sendBeacon` and other no-header callers). The query-string form is a deliberate fallback, not a preference, and the same `tokenEqual` check applies to both paths. The same function refuses to resolve a `users` row whose `name` lowercases to `"owner"` — that refused row returns `null`, and the caller maps `null` to `401`. The in-source comment on line 66 spells out the intent: "历史版本曾允许创建名为 owner 的子用户；此类令牌一律吊销，避免继承主用户权限与数据。"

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

_Caption: token verification flow — equal-length Buffer wrap + timingSafeEqual, then table lookup with owner reserved-name guard at both creation and auth time._

## `owner` is a reserved user name — refused at creation and at auth time

The literal string `"owner"` may never be the `name` of a row in the `users` table, and may never be returned from `authUser()` for a secondary token. Two enforcement points exist for defense in depth:

- **Before-creation refuse** (`/api/users` POST, `alongside-bridge.js` line 802). A request body `{name:"owner"}` returns `400 {"error":"owner 是系统保留用户名"}`. The audit-correct test `owner 保留名被拒绝` hits this exact response code (`docs/regression-audit-fixes.js` lines 61-62).
- **Auth-time refuse** (`authUser`, `alongside-bridge.js` lines 65-67). If a legacy database still contains a row whose `name` lowercases to `"owner"` from an earlier bridge version that did allow this, the row is silently refused: the function returns `null` and the request gets a clean `401`. The in-source comment on line 66 spells out the intent.

The two layers close the audit's P0 item 2 (`docs/code-audit-current.md` lines 21-27): previously a secondary user named `owner` was created, then `authUser()` returned `"owner"` and `USER === "owner"` granted it full administrator access. Now both the privilege boundary (creation) and the identity layer (auth lookup) reject the name, so even a row left over from an upgrade cannot authenticate as the owner. The literal string `"owner"` is never stored in the `users` table; only the primary token from `.alongside-token` or `ALONGSIDE_TOKEN` ever resolves to it.

The same `audit.User`-vs-`owner` check guards `/api/users` GET listing and POST create — both routes open with `if(USER !== "owner") return json(res, 403, { error: "只有主令牌（owner）可以创建用户" })` (lines 798 and 811). Even a successfully-authenticated secondary user cannot enumerate tokens or create peers.

## Per-user isolation across every table

Every table that holds user data carries a `user` column and every read/write filters by it. The columns are added by a guarded migration that backfills all pre-existing rows to `"owner"` (`alongside-bridge.js` lines 196-228):

- `notes.user` — added with `ALTER TABLE … ADD COLUMN user TEXT` (line 203), then `UPDATE notes SET user='owner' WHERE user IS NULL` (line 206). Paired with `idx_notes_uid` (UNIQUE on `note_uid`, line 215), `idx_notes_user_title` (`user, title, updated_at DESC`, line 216), and `idx_notes_user_session` (`user, session, id`, line 217).
- `messages.user` — added and backfilled the same way (lines 203, 207), with `idx_messages_user_session` (`user, session, id`, line 224).
- `events.user` — added and backfilled the same way (lines 203, 208), with `idx_events_user_id` (`user, id DESC`, line 225). The audit caught this table sharing rows across users as P1 item 8 (`docs/code-audit-current.md` lines 70-76); the migration is the closing fix.
- `note_revisions.user` — the table itself declares `user TEXT NOT NULL` (line 120) plus `idx_rev_note` (`user, note_uid, seq`, line 134) and `idx_rev_turn` (`user, turn_id`, line 135). The cascade in `deleteNote()` (line 293) only deletes rows where `user = ?`, so a hard-delete in tenant A leaves tenant B's revision ledger intact.
- `note_agreements.user` — `PRIMARY KEY(user, note_uid)` (line 150) makes cross-tenant lookup structurally impossible; every read/write binds both fields.

Two consequences matter:

- Every `/api/*` query in `alongside-bridge.js` either binds `USER` directly (e.g. `WHERE user=?` on the memory routes at lines 424, 431 and 437, the session route at lines 498-499, the notes/routes at lines 482, 521-522, 541-542, 554-555, 566-569, 573, 590, 604, 623, 628, 656, 671-672, 683-684, 710, 713, 753-754, 788-789, 791-792, 812, 820, 830, 834) or receives `USER` as the explicit context field (the dispatch comment at lines 413-418 documents the prior module-scope closure bug that this design replaced). `deleteNote(USER, …)` is a module-scope function that takes `USER` as its first argument for the same reason (lines 283-297; the body wraps `db.prepare("DELETE FROM notes WHERE note_uid=? AND user=?")` at line 289 and the matching `note_revisions` cascade at line 293 and `note_agreements` cascade at line 294).
- State keys are user-scoped: `cur_session_<USER>` and `cur_note_uid_<USER>` (the `putState` closure at line 482 and the GET-state read at lines 498-499). Legacy single-tenant `current_session` was migrated into `cur_session_owner` (lines 229-230) so multi-tenant restarts do not leak the owner's session id to a secondary user's `/api/session` response.

```mermaid
erDiagram
    users ||--o{ notes : "owns"
    users ||--o{ messages : "owns"
    users ||--o{ events : "owns"
    users ||--o{ note_revisions : "owns"
    users ||--o{ note_agreements : "owns"
    users ||--o{ memories : "owns"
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
    note_revisions {
      TEXT user
      TEXT note_uid
      INTEGER seq
    }
    note_agreements {
      TEXT user
      TEXT note_uid
    }
    memories {
      TEXT user "PRIMARY KEY"
    }
```

_Caption: every persisted row is bound to a tenant; queries always carry `WHERE user = ?` and primary keys carry `user` as the leading column._

## CORS allowlist via `ALONGSIDE_ALLOWED_ORIGINS`

The bridge echoes `Access-Control-Allow-Origin` only for origins it can prove (same-origin) or has been told to trust (explicit allowlist). The check runs before the auth step so the worst case is `403`, never an origin reflection with credentials attached (`alongside-bridge.js` lines 896-918):

- **No Origin header** → no CORS headers emitted; auth still runs. The same applies to legacy or extension callers that do not set Origin.
- **Same-origin** (`origin === "http://" + req.headers.host`, line 903) → echo the origin and the standard allow set (`Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, X-Alongside-Token`, `Vary: Origin`, lines 906-909).
- **In allowlist** (`EXTRA_ORIGINS.has(origin)` from `ALONGSIDE_ALLOWED_ORIGINS`, lines 896-897) → same headers.
- **Any other origin on `/api/*`** → `403 {"error":"origin not allowed"}` (line 918); `OPTIONS` preflight on a denied origin returns `403` (line 912).

The allowlist is loaded exactly once at boot from a comma-split string and never re-read per request, so it cannot be polluted by a request header. The audit-correct tests `任意 Origin 不再获得 CORS` and `跨源 API 被拒绝` verify both halves (`docs/regression-audit-fixes.js` lines 58-60). Note also that no header is ever `Access-Control-Allow-Origin: *` — the bridge reads credentials (the token) on every API call, so wildcard reflection would have been a header-misuse vulnerability regardless of the allowlist logic.

## Strict static-file whitelist (DB / memory / token stay off HTTP)

Static files are intentionally token-free so `<img src="/images/…">` and the build output can load without coordinating headers. The safety net is that only a fixed set of paths can reach `fs.statSync`/`fs.readFileSync` at all; anything else is a clean `404` (`alongside-bridge.js` lines 932-945):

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
- `/bn-assets/<name>` follows the same regex for BlockNote build-time fonts whose names are content hashes. The in-source comment on line 942 records the rationale: "BN 构建产物的哈希名字体：文件名即白名单（哈希名不可预测，禁止路径分隔与点前缀）".
- `pathname` is `decodeURIComponent`'d (line 930); invalid encoding throws `HttpError(400)` (line 931).

The P0-1 closing tests confirm the boundary holds: `GET /.alongside-token` and `GET /alongside.db` return `404` (`docs/regression-audit-fixes.js` lines 56-57). The same logic keeps the legacy `memory*.md` files off HTTP — both filenames are gitignored (`.gitignore` lines 26-28) and there is no static path that can resolve them. `serveStatic()` (lines 382-411) further stamps every response with `X-Content-Type-Options: nosniff` and a weak `ETag` so the browser cannot MIME-sniff and cannot accidentally cache a stale build; binary assets skip the gzip step entirely and only the in-memory text cache (≤8 MB) is gzipped, so a corrupted `images/<x>` upload cannot reach a `Content-Encoding: gzip` path either.

## XSS defenses in the Markdown import path

The Markdown import path (`src/bn/md-import.js`) is the only place where attacker-controlled strings (model output, restored user files, imported attachments) become HTML. Four defenses run together to keep that path from running arbitrary JavaScript:

### `escT` escapes every interpolation

`escT(s)` is the single source of HTML escaping (`src/bn/md-import.js` lines 11-13). It maps `& < > " '` to their entity forms and is the only function that produces raw HTML in this module; every other emission goes through it. The component label is escaped explicitly so a model-generated `[!ALONGSIDE]` header cannot smuggle in `<img onerror=…>` (line 65: `escT(L.replace("> [!ALONGSIDE]", "").trim()) || "组件"`). The single test `[!ALONGSIDE] 组件 label 全转义（导入注入防护）` pins the property (`test/md-import.test.js` lines 77-81).

### `inlineMD` runs only over escaped text

`inlineMD(s)` first runs `escT`, then applies a fixed set of regexes for code spans, bold, italic, highlights, and links (`src/bn/md-import.js` lines 21-36). Because every pattern operates on the escaped string, no inline HTML can ever reach the output: a payload like `<script>alert(1)</script>` becomes `&lt;script&gt;alert(1)&lt;/script&gt;` before any markup is added (the test `inlineMD 不放行裸 HTML` enforces this, `test/md-import.test.js` lines 12-16).

### Link and image protocol whitelist

Two regexes in `inlineMD` and the image-line branch of `mdToNoteHTML` enforce a tight allowlist on `src`/`href` targets:

<!-- openwiki: broken internal link [https?://…|mailto:…|/...] file "https?://…|mailto:…|/..." does not exist. Fix the href or restore the target, then delete this comment. -->
- Links (`src/bn/md-import.js` lines 33-34): `[text](https?://…|mailto:…|/...)` produces an `<a>`; any other scheme falls through to the second regex which renders the link as plain text in parentheses. `javascript:alert(1)` therefore becomes `点我（javascript:alert(1)）` rather than a clickable link (test `inlineMD 链接协议白名单：javascript: 降级为纯文字`, `test/md-import.test.js` lines 23-29).
- Images — two paths both apply the same allowlist:
  - `[!ALONGSIDE]` art-block image (`src/bn/md-import.js` lines 79-91): the allowed set is `https?://`, `/...` (site-relative), or `data:image/(png|jpe?g|gif|webp);base64,…`. Anything else — including `javascript:` — is rendered as a placeholder box that says "图片源不可信，未加载".
  - Standalone image line (`src/bn/md-import.js` lines 258-261): same regex; non-matching payloads produce no `<img>` at all.
  - The placeholder test is `图片源协议白名单：白名单内渲染、javascript: 降级占位`, `test/md-import.test.js` lines 86-91.

### Structured table rebuild from data, not HTML

The audit found that legacy `content_html` rows stored table cell `outerHTML` and rendered it directly into `innerHTML`, which let old database rows replay event handlers (`docs/code-audit-current.md` P1 item 7, lines 62-68). The Markdown path's table compartment now treats tables as data, not HTML:

- Each Markdown row is parsed into a `string[]` of cell text — the `parseRow` arrow in `src/bn/md-import.js` lines 153-156 splits on `|`, escapes `\|`, strips leading/trailing `|`, and trims.
- Cells are then emitted by joining `escT(c)` into `<th>`/`<td>` tags. In the `[!ALONGSIDE]` art-block branch (lines 99-113) and the bare-table branch (lines 141-167), every cell value is escaped via `escT` and joined with `<th>...</th>`/`<td>...</td>`. There is no path by which attacker HTML inside a cell can become executable.
- Empty table headers get auto-names `列1`, `列2`, … (art block line 103, bare table line 157), empty data rows are preserved (the audit-regression acceptance lines 89-90 explain this protects the user's `N×M` placeholder use-case), and an entirely header-only table gets a placeholder `—` row (art block line 111, bare table line 166).
- Separators are filtered to "the second line and only if it actually contains `-`/`:`" (art block line 100, bare table line 151), so an all-empty row that happens to look like a separator does not split the table.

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

- `alongside.db` and the `-shm`/`-wal` sidecars are gitignored (`.gitignore` lines 9-14) and not in the static whitelist. The bridge owns all reads/writes via `node:sqlite`'s `DatabaseSync` (`alongside-bridge.js` line 19, lines 74-75 for `PRAGMA journal_mode = WAL; busy_timeout = 3000`).
- Per-user long-term memory now lives in the `memories` SQLite table (`alongside-bridge.js` lines 136-140: `user TEXT PRIMARY KEY, content, updated_at`), reachable only via the token-gated `GET/POST /api/memory` routes (lines 423-440). Writes carry a 256 KB body cap (line 430) and an optimistic `expected_content` CAS (lines 433-435) that returns `409 {"error":"memory changed","content":…}` on conflict; the upsert is `INSERT … ON CONFLICT(user) DO UPDATE` so the database row is the single source of truth. Legacy file-form memory (`memory.md` for owner, `memory-<uid>.md` for secondary users) is read at boot only and then renamed to `*.migrated` so the on-disk file becomes a one-shot backup (lines 236-250); the migration seeds `owner` explicitly from `memory.md` and skips any `memory-owner.md` (a legacy "secondary user named owner" file) per the auth-time refuse rule on line 240 (`if(m && m[1].toLowerCase() !== "owner") out.push(...)`).
- `.alongside-token` is only read by `loadOrCreateToken()` at boot (lines 40-54) and never served. The audit fix replaced a previous implementation where `GET /.alongside-token` returned `200` with the token body (`docs/code-audit-current.md` lines 13-19); the regression assertion is `敏感令牌不再作为静态文件暴露` in `docs/regression-audit-fixes.js` line 56.
- The legacy `memory*.md` and `*.migrated` filenames have no entry in the static whitelist (lines 932-945) and are not in `publicFiles`, so even a freshly migrated user cannot exfiltrate their own backup via `/memory-owner.md.migrated`.

## Configuration knobs

| Knob | Source | Effect |
|---|---|---|
| `ALONGSIDE_TOKEN` | env | Overrides `.alongside-token`; same timing-safe comparison applies (`alongside-bridge.js` lines 40-54) |
| `ALONGSIDE_HOST` | env | Defaults to `0.0.0.0`; use `127.0.0.1` for loopback-only (`alongside-bridge.js` line 22) |
| `ALONGSIDE_ALLOWED_ORIGINS` | env | Comma-separated extra CORS origins (`alongside-bridge.js` lines 896-897) |
| `PORT` | CLI argv `[2]` | Listen port (`alongside-bridge.js` line 21) |

## Defense summary

The four boundaries below are the audit-correctness contract:

1. **Authentication**: constant-time token comparison (`tokenEqual`); the literal name `owner` is reserved at both creation (`/api/users` POST returns `400` at line 802) and at auth-time lookup (`authUser` returns `null` for any legacy row whose name lowercases to `owner`, line 67), so no non-owner row can ever authenticate as the administrator.
2. **Tenant isolation**: `notes`, `messages`, `events`, `note_revisions`, `note_agreements`, and `memories` all carry `user`, all queries filter by it, and per-user `state` keys keep session and `note_uid` pointers scoped.
3. **Transport**: CORS echoes only same-origin or `ALONGSIDE_ALLOWED_ORIGINS` matches; static files are limited to a fixed path map plus two regex-gated directories; `alongside.db`, legacy `memory*.md`, and `.alongside-token` are never reachable over HTTP.
4. **Content**: Markdown strings are escaped by `escT` before any rule runs; inline HTML is structurally impossible; links and images pass a protocol allowlist; tables are rebuilt from `string[][]` rather than rendered from attacker HTML.

## Focused tests

- `test/md-import.test.js` is the unit-level gate for the Markdown import path. Relevant cases: `escT 转义全部危险字符` (lines 9-11), `inlineMD 不放行裸 HTML` (lines 12-16), `inlineMD 链接协议白名单：javascript: 降级为纯文字` (lines 23-29), `[!ALONGSIDE] 组件 label 全转义（导入注入防护）` (lines 77-81), `图片源协议白名单：白名单内渲染、javascript: 降级占位` (lines 86-91), `表格：转义竖线、空表头自动命名、行间空行不拆散` (lines 43-48), `表格：全空表头起名列1/列2，无数据行补占位` (lines 49-53).
- `docs/regression-audit-fixes.js` is the audit-correctness integration suite. Relevant cases: `启动会收紧已有令牌文件权限` (line 55), `敏感令牌不再作为静态文件暴露` (line 56), `数据库不再作为静态文件暴露` (line 57), `任意 Origin 不再获得 CORS` (line 59), `跨源 API 被拒绝` (line 60), `owner 保留名被拒绝` (line 62), `日志按用户隔离且负 limit 不绕过` (line 67), `重启迁移不会跨租户删除同名笔记` (line 75). These eight checks cover the lines marked P0-1, P0-2, P1-8 and P2-2 in `docs/code-audit-current.md`.
- `npm test` (`package.json` line 12) chains `npm run build` (the esbuild bundler), `node --test test/*.test.js` (the unit gate including `md-import.test.js`), then the eight regression scripts in order: `docs/regression-2026-09.js` (base), `docs/regression-audit-fixes.js` (audit fixes), `docs/regression-ops-coverage.js` (operational coverage), `docs/regression-tool-continuation.js`, `docs/regression-companion.js`, `docs/regression-chat-controls.js`, `docs/regression-reply-actions.js`, `docs/regression-companion-modes.js`, `docs/regression-history-api.js`, `docs/regression-history-ui.js`, and `docs/regression-diagrams.js`. The acceptance baseline of 17 base + 34 audit-fix cases is recorded in `docs/repair-acceptance-current.md` lines 26-27 (and the surrounding `npm test` orchestration at lines 17-29); any change that affects a security boundary should re-verify all three suites in isolation rather than letting the umbrella pass mask a regression.

## Cross-references

- Bridge token, static whitelist, CORS allowlist, owner reserved name, per-user column, and `state` key partitioning: `/openwiki/architecture/local-bridge.md`.
- Markdown import escape, link/image protocol whitelist, and structured table rebuild: `/openwiki/concepts/markdown-roundtrip.md`.
- `note_uid` immutability, optimistic `expected_version` CAS, multi-user data migration, and the `memories` table replacing legacy file-form memory: `/openwiki/concepts/persistence.md`.
- Original audit findings: `docs/code-audit-current.md` P0 items 1-2, P1 items 7-8, P2 item 11.
- Audit closure and acceptance results: `docs/repair-acceptance-current.md` lines 5-11, 26-29.
- Editor island contract and the AI Block Protocol projection (table rebuild for `update_block`): `/openwiki/architecture/editor-island.md` lines 68-80.
- Two-runtime process split and the HTTP seam that all of the above policies close: `/openwiki/architecture/runtime-domains.md`.
