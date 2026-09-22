---
type: architecture
title: Runtime Domains & Process Boundaries
description: How Alongside's two OS processes (browser host + Node bridge) split into three runtime domains (native-JS shell, BlockNote React island bundled into alongside-pm.js, and alongside-bridge.js), what runs in each, the contracts between them, and the security boundaries (X-Alongside-Token, CORS allowlist, static-file whitelist).
tags: [architecture, runtime, processes, browser, node, bridge, security, cors, whitelist, token, contracts, mermaid-diagram]
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-1dec045ca41b823f8f61b099
    resource: repo://alongside-pm.js
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
  - id: openwiki-source-6d3d6f9f4d4eb505dfed5992
    resource: repo://src/entry-md.js
  - id: openwiki-source-505a5857ba2c0bdaba57f0c5
    resource: repo://src/entry-pm.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# Runtime Domains & Process Boundaries

Alongside ships as **one user-facing product** that is internally two OS processes, three runtime domains, and four cross-domain contracts. The boundary is the HTTP request from the browser to the local bridge — that is the only seam where the bridge file system, the SQLite database, the mmx image CLI, and the AnySearch subprocess become reachable. Everything else is in-process collaboration via JavaScript globals and DOM mounting.

This page explains **what runs where**, **who can talk to whom**, and **what each boundary protects**, with citations back to the seed files.

## The two processes, three domains

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart TB
    subgraph Browser["Browser process (single tab)"]
        subgraph HostShell["Domain 1 - Native-JS host shell (alongside-notes.html, ~5596L)"]
            UI["Top bar / settings / bubble / chat scrollback<br/>pause-watch + companion engine<br/>TOOL_REGISTRY tools incl. edit_workspace / set_title / insert_image"]
            Fetch["apiFetch<br/>token + AbortController + timeout"]
            Cfg["localStorage<br/>alongside.cfg / .session / .note / envelope"]
            MDMounter["script src ./alongside-md.js<br/>synchronous, src/entry-md.js 4-7"]
        end
        subgraph Island["Domain 2 - Editor island (alongside-pm.js)"]
            Entry["src/entry-pm.js - esbuild IIFE"]
            BN["BlockNote 0.54.2 on tiptap v3 / PM<br/>alongsideSchema 16 block types"]
            APIPM["window.__alongsidePM (v3)<br/>contractVersion equals 3"]
            APIBN["window.__alongsideBN<br/>get_blocks / insert_block / update_block / delete_block / move_block / transform_block / batch"]
        end
    end

    subgraph Bridge["Node process - Domain 3 (alongside-bridge.js, ~959L)"]
        HTTPSrv["http.createServer<br/>CORS plus authUser plus route() registry"]
        Static["serveStatic<br/>publicFiles map + /images/* + /bn-assets/*"]
        DB["node:sqlite alongside.db (WAL)<br/>notes / messages / users / events / state<br/>note_revisions / memories / note_agreements<br/>WHERE user equals caller on every per-user query"]
        Mem["memories table + legacy memory.md migration"]
        Img["images/ uploaded and generated"]
        TokFile[".alongside-token (0o600)"]
        CLI["execFile mmx, python3 anysearch_cli.py"]
    end

    subgraph External["External"]
        Model["OpenAI-compatible<br/>chat/completions"]
    end

    HostShell -- "calls in-process" --> APIPM
    HostShell -- "calls in-process" --> APIBN
    APIPM -- "document.head script plus createPMEditor" --> Island
    Island -- "onTransaction / onReplaced callbacks" --> HostShell
    HostShell -- "GET static plus X-Alongside-Token" --> Static
    HostShell -- "apiFetch /api/*" --> HTTPSrv
    Fetch -- "apiFetch full URL no token" --> Model
    HTTPSrv --> DB
    HTTPSrv --> Mem
    HTTPSrv --> Img
    HTTPSrv --> TokFile
    HTTPSrv --> CLI
    Static -. "only whitelisted paths" .-> HostShell
    MDMounter -. "window globals only" .-> HostShell
```

The diagram captures the **in-process contracts** (host ↔ island via `window.__alongsidePM` / `__alongsideBN`; `alongside-md.js` synchronous globals) and the **cross-process contracts** (host → bridge via `apiFetch` / static whitelist; host → model via direct HTTPS). The editor island never touches the bridge, and the bridge never touches the model.

## What runs in each domain

### Domain 1 — Native-JS host shell (`alongside-notes.html`)

`alongside-notes.html` is the user-facing entry. It is a single static HTML file that the bridge serves at `/` and `/alongside-notes.html` (`alongside-bridge.js` lines 932-934). Everything outside the editor lives here:

- **Top bar, settings modal, companion bubble, chat scrollback, pause-watch engine, tool handlers** — all native DOM/CSS, no React. The tool surface lives in `TOOL_REGISTRY` (`alongside-notes.html` lines 3443-3856) and is split into a doc-touching set `DOC_TOOLS = {edit_workspace, set_title, insert_image}` (`alongside-notes.html` line 2744) and a discussion-only set `DISCUSSION_TOOLS = {read_workspace, note_history, read_note, search_notes}` (line 2745). The active set today includes `edit_workspace`, `set_title`, `insert_image`, `save_note`, `new_note`, `search_notes`, `load_note`, `web_search`, `web_extract`, `update_memory`, `note_history`, `read_workspace`, `read_note`, and `update_note_agreement` (lines 3443-3856).
- **`apiFetch(path, opts)`** is the single wrapper that bridges and external model calls go through (`alongside-notes.html` lines 3150-3169). Paths beginning with `/` are resolved against `BRIDGE_URL = location.protocol + "//" + location.host` (line 3141) and get `X-Alongside-Token` attached; other paths are passed through verbatim (e.g. for the OpenAI-compatible `chat/completions` endpoint at line 4112).
- **`bridgeToken()` + `tokenQuery()`** keep the token in `localStorage["alongside_bridge_token"]` (line 3171) so the user pastes it once after the bridge prints it at startup (`alongside-bridge.js` lines 954-958).
- **Unload-time save** is implemented in `flushBeforeUnload` (`alongside-notes.html` lines 1587-1617), which posts to `/api/notes` via `navigator.sendBeacon` (token goes in the `?token=` query string, line 1605) or via synchronous `XMLHttpRequest` setting `X-Alongside-Token` (lines 1608-1613). The query-string form is why `?token=` is allowed alongside the header (`alongside-bridge.js` lines 62-67).
- **`localStorage`** holds the per-user envelope (`alongside.cfg` for the model URL/key/model at line 3254, `.session`, `.note`, etc.).
- **Editor mount** happens by appending a `<script src="./alongside-pm.js">` to `document.head` and calling `window.__alongsidePM.createPMEditor(pmHost, editorSeed, {onTransaction, onReplaced})` in the `onload` (`alongside-notes.html` lines 5493-5563).
- **Markdown importer** is loaded synchronously as a classic `<script src="./alongside-md.js">` at line 18 so the legacy archive upgrade path (`mdToNoteHTMLSafe`) is available before the editor island mounts. `src/entry-md.js` lines 4-7 import from `./bn/md-import.js` and assign the symbols to `window` so `escT`, `artWrap`, `inlineMD`, `mdToNoteHTML`, `mdToNoteHTMLSafe`, and `diffRevisionText` are callable globally.

The host has **no Node access** and **no direct database access** — every persistence write is an HTTP round-trip to the bridge.

### Domain 2 — Editor island (`alongside-pm.js` produced from `src/entry-pm.js`)

The editor is a React island bundled by esbuild into a single IIFE:

- **Build pipeline:** `src/entry-pm.js → esbuild --format=iife --bundle --minify → alongside-pm.js`, with `--asset-names=bn-assets/[name]-[hash]` so BlockNote's font files end up under `bn-assets/` (`src/entry-pm.js` line 3; `package.json` line 9). The CSS swap `--alias:@blocknote/react/style.css=./src/bn/empty.css` (`package.json` line 9) keeps BlockNote's React components available while letting the host shell control the visual surface.
- **Runtime:** lives inside the `<div id="pmHost">` element that the host appends to `.page` (`alongside-notes.html` lines 5493-5499). React exists only inside this element — `alongside-notes.html` never imports React.
- **Stack:** BlockNote 0.54.2 on tiptap v3 / ProseMirror with React 19.3.0 (`package.json` lines 27-33). The editor schema is `alongsideSchema` with 16 entries: `audio`, `bulletListItem`, `checkListItem`, `codeBlock`, `diagram`, `divider`, `file`, `heading`, `image`, `mindmap`, `numberedListItem`, `paragraph`, `quote`, `table`, `toggleListItem`, `video` (`src/bn/advanced-blocks.js` lines 415-419, 468-496).
- **Two surfaces on `window`:**
  - `window.__alongsidePM` (v3, `contractVersion = 3`) — the lifecycle / formatting / positional anchors / batch `edit_workspace` surface. The contract version is stamped at `src/bn/island.jsx` line 854 (`api.contractVersion = 3`) and the capability probe at line 855 (`api.supports = name => typeof api[name] === "function"`). The build artifact carries the same stamp at `alongside-pm.js`. Full member list at `openwiki/architecture/editor-island.md` lines 33-48.
  - `window.__alongsideBN` — the AI Block Protocol surface (`get_blocks`, `insert_block`, `update_block`, `delete_block`, `move_block`, `transform_block`, `batch`). The full member list and `patchable` allowlist live at `src/bn/island.jsx` lines 865-1095; `update_block` rejects demoting `file / video / audio / divider / toggleListItem` to another type because the projection layer has no constructor branch for those types (lines 967-971).
- **Capability probing:** the host reads `__alongsidePM.contractVersion` and degrades gracefully — a missing or below-threshold version only logs a console warning, never hard-fails (`alongside-notes.html` lines 5504-5509). The host additionally calls `__alongsidePM.supports(name)` per the contract.

The island **never imports Node** — `alongside-pm.js` is a browser IIFE produced by esbuild with no `require`, `fs`, or `node:sqlite` references. Every persistence is performed by the host around it.

### Domain 3 — Local bridge (`alongside-bridge.js`)

A single ~959-line Node file with no framework. Responsibilities:

- **Static host** with strict whitelist (`alongside-bridge.js` lines 927-944 `publicFiles` whitelist, `serveStatic` lines 382-411).
- **HTTP API** through `route(method, pathname, handler)` registry (`alongside-bridge.js` lines 419-420); every handler receives `ctx = { req, res, u, USER }` with `USER` resolved once at the request entry (`alongside-bridge.js` lines 916-925).
- **SQLite persistence** with `node:sqlite` (sync driver, WAL mode, `PRAGMA busy_timeout=3000`, `alongside-bridge.js` lines 19, 73-230).
- **Cross-session memory** now lives in the `memories` table (`alongside-bridge.js` lines 136-140, GET/POST at lines 423-440). The historical `memory.md` and `memory-<uid>.md` files are still honored — they are migrated into `memories` on first boot and renamed to `*.migrated` so they never get written to again (lines 232-250).
- **External CLIs** via `execFile`:
  - `mmx image generate --prompt … --out … --quiet --non-interactive --timeout 240` for `POST /api/image` (`alongside-bridge.js` lines 334-349, 250 s `mmx` timeout, 10 MB `maxBuffer`).
  - `python3 ~/.agents/skills/anysearch/scripts/anysearch_cli.py` for `POST /api/search` and `POST /api/extract` (`alongside-bridge.js` lines 311-332).
- **Token bootstrap:** `loadOrCreateToken()` reads `ALONGSIDE_TOKEN` env var, otherwise generates a 16-byte hex token and writes `.alongside-token` with `mode:0o600` (`alongside-bridge.js` lines 39-54). Existing tokens are re-chmodded to `0o600` on every read so historical wide-permission tokens get tightened at startup (lines 45-47).
- **Multi-user isolation contract:** every per-user query (notes, messages, events, note_revisions, memories, note_agreements) carries `WHERE user=?`, with `USER` resolved once at the request entry — either the literal string `"owner"` (token matches `.alongside-token`) or a row's `name` from the `users` table (`alongside-bridge.js` lines 62-68, 197-227). The multi-user migration at `alongside-bridge.js` lines 202-227 adds the `user` column to `notes`/`messages`/`events`, backfills any legacy rows with `user='owner'`, drops the single-tenant `idx_notes_session` / `idx_messages_session` / `idx_notes_session_title` indexes, and builds the user-aware indexes (`idx_notes_user_title`, `idx_notes_user_session`, `idx_messages_user_session`, `idx_events_user_id`, `idx_messages_turn`). The `notes_note_uid_immutable` trigger (lines 218-221) aborts any `UPDATE OF note_uid` so save routes can never silently rewrite identity.

## What crosses which boundary

There are exactly four cross-boundary contracts; everything else is in-process collaboration.

### Contract A — `window.__alongsidePM` + `window.__alongsideBN` (browser, in-process)

Lives entirely in the browser tab. The host invokes these methods after the editor island finishes loading; the island writes back through `onTransaction(tr, state)` and `onReplaced(html)` callbacks supplied at mount (`alongside-notes.html` lines 5511-5543). Members and behavior are documented in `openwiki/architecture/editor-island.md` lines 33-48 and codified in the production source `src/bn/island.jsx`. The single-version invariant: any add/remove/semantics change must bump `api.contractVersion = 3` (the current value at `src/bn/island.jsx` line 854) and update `docs/upgrade-policy.md`. A missing or older version only logs a warning (`alongside-notes.html` lines 5504-5509).

### Contract B — `/api/*` over HTTP (browser → Node bridge)

Every API call carries the token:

```js
// alongside-notes.html lines 3150-3169
function apiFetch(path, { method = "GET", body, headers = {}, timeoutMs = 15000, signal, quietAuth = false } = {}){
  const url = path.startsWith("/") ? BRIDGE_URL + path : path;
  const ctrl = new AbortController();
  if(signal){ /* forward abort */ }
  const timer = setTimeout(() => ctrl.abort(new Error("timeout")), Math.max(timeoutMs, 1000));
  const h = { ...headers };
  if(body !== undefined && !h["Content-Type"]) h["Content-Type"] = "application/json";
  const tok = bridgeToken();
  if(tok && path.startsWith("/")) h["X-Alongside-Token"] = tok;   // only bridge calls
  return fetch(url, { method, headers: h, body, signal: ctrl.signal })…
}
```

The comment at `alongside-notes.html` line 3161 is explicit: external model calls **must not** get `X-Alongside-Token` because the custom header would trigger a CORS preflight that the model provider would reject.

The unload-time `flushBeforeUnload` is the exception that uses `?token=` instead of the header, because `sendBeacon` and unload-time `XHR` cannot reliably set request headers (`alongside-notes.html` lines 1587-1617; `alongside-bridge.js` lines 62-67 explicitly support `?token=` for this reason).

### Contract C — Static-file whitelist (browser → Node bridge, GET/HEAD only)

The whitelist is the **only** path that reads from disk without an auth header, because `<img src="/images/foo.png">` and font preload cannot carry one. The whitelist compensates by being strict — anything outside it returns `404 not found`, so `alongside.db`, `memory*.md`, `.alongside-token`, the entire `src/` tree, and `.git/` are unreachable over HTTP.

```js
// alongside-bridge.js lines 932-944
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
return serveStatic(req, res, file);
```

Properties:

- Six first-class entries: `alongside-notes.html`, `alongside-pm.js`, `alongside-md.js`, `alongside-pm.css`, `vendor/mermaid.min.js`, plus the `/` redirect.
- `/images/<name>` accepts hashed / structured names matching `/^\/images\/[A-Za-z0-9][A-Za-z0-9._-]*$/`. The directory holds uploaded and AI-generated images dropped via `POST /api/upload_image` and `POST /api/image` (the latter returns a `data:image/png;base64,…` payload directly, so the disk path is only the upload directory).
- `/bn-assets/<name>` follows the same regex; populated by esbuild's `--asset-names=bn-assets/[name]-[hash]` for BlockNote's bundled fonts (a sample listing in this repo: `bn-assets/inter-v12-latin-100-5TM4DKYR.woff`, etc.).
- `serveStatic()` (`alongside-bridge.js` lines 382-411) attaches `Cache-Control: no-cache` + a weak `ETag` from size+mtime; text assets under 8 MB also keep a gzip copy keyed by `(mtimeMs, size)` for re-use.

### Contract D — Model provider (browser → external HTTPS)

OpenAI-compatible `chat/completions` is invoked directly from the browser using URL/api-key/model stored in `localStorage["alongside.cfg"]` (`alongside-notes.html` lines 3254-3255 — `apiFetch` is reused but without the `X-Alongside-Token` header because the path is a full URL). The primary call site is `callRealAPI` at `alongside-notes.html` line 4112, with a parallel proactive-observation call at line 1524. The bridge never proxies model calls; it only stores the resulting messages through `POST /api/messages` (`alongside-bridge.js` lines 443-455).

The rationale is that the model's `edit_workspace` and friends operate on the editor island via `window.__alongsideBN` / `__alongsidePM` (in-browser), so any proxy through the bridge would just add latency. The bridge still stores the model's replies so the next session can `restoreHistory` them (`alongside-bridge.js` lines 456-476, `alongside-notes.html` lines 5301-5320).

## Security boundaries

There are three boundaries that protect the bridge from the browser, layered because each closes a different class of attack.

### Boundary 1 — Token (`X-Alongside-Token`)

The owner token is generated once and lives in `.alongside-token` with mode `0o600` (`alongside-bridge.js` lines 39-54). Secondary users get a 16-byte hex token stored in the `users` table.

`tokenEqual(a, b)` (`alongside-bridge.js` lines 57-61) wraps both sides in equal-length `Buffer`s and uses `crypto.timingSafeEqual` so the comparison does not leak length or byte content via timing.

`authUser(req, u)` (`alongside-bridge.js` lines 62-68) returns either `"owner"` (literal string) when the bytes match, or the row's `name` from `users` — and silently refuses any token whose `users.name` lowercases to `"owner"` to prevent a historical edge case from inheriting owner privileges. The dispatcher checks `authUser` for every `/api/*` path; a miss returns `401 {"error":"unauthorized：缺少或错误的访问令牌"}` (`alongside-bridge.js` lines 916-920).

The token can travel as either a header (`X-Alongside-Token`) or a query string (`?token=`). The query-string form exists **only** for `sendBeacon` and unload-time `XHR` callers; the host code uses the header everywhere else (`alongside-notes.html` line 3161, lines 1604-1613).

### Boundary 2 — CORS allowlist

`alongside-bridge.js` lines 896-913 implement three rules:

1. **No `Origin` header** → treat as same-origin; no CORS headers emitted, but the auth check still runs.
2. **`Origin` matches the request's `Host`** → emit `Access-Control-Allow-Origin: <origin>` plus `Allow-Methods`, `Allow-Headers`, and `Vary: Origin`.
3. **`Origin` is in `EXTRA_ORIGINS`** (loaded from comma-separated `ALONGSIDE_ALLOWED_ORIGINS` at lines 896-897) → same as above.

Anything else on `/api/*` is refused with `403 {"error":"origin not allowed"}` without an auth check (line 918), and the `OPTIONS` preflight is short-circuited at line 912.

The bridge **never** echoes `*` because it reads credentials (the token) on the request. The "same origin" check uses the literal string concatenation `origin === "http://" + req.headers.host` (line 903) rather than re-parsing URLs.

### Boundary 3 — Static-file whitelist

Already described under [Contract C](#contract-c--static-file-whitelist-browser--node-bridge-gethead-only) above. The key invariants:

- Path traversal in `/images/*` or `/bn-assets/*` is rejected by the regex (`alongside-bridge.js` lines 941, 943) — no `..`, no leading dots, no path separators.
- `decodeURIComponent` failure throws `HttpError(400)` (`alongside-bridge.js` lines 929-931).
- `serveStatic()` uses `path.join(ROOT, file)` after the whitelist has reduced the input to a known filename — user input never feeds `fs.statSync`/`fs.readFileSync` raw.

This whitelist closes the P0 item 1 ("未认证用户可下载令牌、数据库、长期记忆及 `.git` 文件") documented in `openwiki/architecture/local-bridge.md` lines 207-232.

### Defense-in-depth — `localStorage` and config isolation

The host's `localStorage` keys are scoped to the origin; cross-origin access is blocked by the browser. The token, model URL/key, session, and envelope never leave the browser; the bridge only sees the token header and the request bodies (`alongside-notes.html` lines 3141-3173, 3254-3255). Multi-user isolation in the database comes from the `user` column added by the migration at `alongside-bridge.js` lines 202-227, with `WHERE user=?` filtering on every per-user route (see [Domain 3](#domain-3--local-bridge-alongside-bridgejs)).

## What does NOT cross which boundary

Several things look like they should cross the process boundary but do not:

- **The BlockNote document lives only in the browser.** It is serialized to HTML/Markdown for storage (`__alongsidePM.docToHTML`, `__alongsidePM.docToMarkdown`), shipped to the bridge as `content_html` / `content_md`, and rebuilt on next load via `__alongsidePM.setEditorHTML`. The bridge never parses or modifies the HTML — it treats it as opaque text.
- **The model never talks to the bridge directly.** It uses `chat/completions` over HTTPS from the browser. The host turns tool calls into either `window.__alongsideBN` / `__alongsidePM` calls (in-browser) or `apiFetch("/api/…")` (bridge) calls. The bridge only sees the messages that result, via `POST /api/messages`.
- **The editor island never imports Node.** `alongside-pm.js` is a browser IIFE built by esbuild; it has no `require`, `fs`, or `node:sqlite` references. `node_modules/` is used only at build time.
- **`mmx` and `anysearch_cli.py` are local subprocesses.** The bridge `execFile`s them (`alongside-bridge.js` lines 311-321 for `anysearch`, 334-349 for `mmx`). The browser never invokes them.

## Lifecycle and ordering

The mount order is fixed and matters — see `openwiki/architecture/editor-island.md` lines 16-28 for the editor side, and `alongside-notes.html` lines 5493-5563 for the host:

1. **Bootstrap** — the browser loads `alongside-notes.html` from the bridge at `/alongside-notes.html` (`alongside-bridge.js` lines 932-934).
2. **Synchronous `alongside-md.js`** — classic `<script src="./alongside-md.js">` at `alongside-notes.html` line 18. This makes `escT`, `artWrap`, `inlineMD`, `mdToNoteHTML`, `mdToNoteHTMLSafe`, and `diffRevisionText` available before any other code runs — necessary for legacy archive upgrades during `restoreHistory`. `src/entry-md.js` lines 4-7 imports from `./bn/md-import.js` and assigns the symbols to `window`.
3. **Native host wiring** — top bar, bubble, settings, chat scrollback, pause-watch, tool registry (`alongside-notes.html` lines 3443-3920).
4. **Asynchronous `alongside-pm.js`** — the host appends `<script src="./alongside-pm.js">` to `document.head` and waits for `onload`; then it probes `__alongsidePM.contractVersion` (a missing or older version emits a console warning rather than a hard failure, `alongside-notes.html` lines 5504-5509), and finally calls `createPMEditor(pmHost, editorSeed, {onTransaction, onReplaced})` (`alongside-notes.html` lines 5511-5543).
5. **`restoreHistory()`** — replays the last distinct turn ids (up to 20) for the current session via `GET /api/messages?limit=500&turns=20&session=…` (`alongside-notes.html` lines 5301-5320, called at line 5564).
6. **Steady state** — every editor transaction fires `onTransaction` → host calls `saveAll()` → `POST /api/notes` with `X-Alongside-Token`. On `beforeunload`, `flushBeforeUnload` (`alongside-notes.html` lines 1587-1617) uses `sendBeacon` or sync `XHR` with `?token=`.

The bridge lifecycle is simpler: it boots, runs migrations (including the multi-user data migration that backfills legacy rows with `user='owner'`, `alongside-bridge.js` lines 202-227, plus the legacy `memory*.md` migration at lines 232-250), listens on `HOST:PORT`. It has no background work — every persistence write is driven by an `/api/*` call.

## Failure modes and operational notes

- **`file://` direct open** (`alongside-notes.html` line 1328) skips the bridge entirely; `fetch file://` fails. The `flushLogs` path detects `!location.protocol.startsWith("http")` and only writes to `console` — `localStorage` fallback is used if `apiFetch("/api/logs")` rejects (`alongside-notes.html` lines 1326-1340). The revision ledger short-circuits on `file:` (`alongside-notes.html` lines 2295, 2339). This is the "纯静态" mode documented in `README.md`.
- **Token modal** — if the bridge returns `401`, `apiFetch` calls `showTokenModal()` (`alongside-notes.html` lines 3165, 3174-3200), which prompts for the token printed at startup (`alongside-bridge.js` lines 957-958). The token is saved to `localStorage["alongside_bridge_token"]` (line 3171).
- **`aborted` requests** — `AbortController` + signal forwarding on `apiFetch` (`alongside-notes.html` lines 3152-3157). External model calls set a 180 s response-header timeout (`alongside-notes.html` line 4118); proactive observation uses 45 s (line 1521); bridge calls default to 15 s (line 3150), except for `mmx` image generation which uses 260 s because the backend `mmx` itself has a 250 s timeout (line 3206).
- **BlockNote CSS swap** — `package.json` line 9's `--alias:@blocknote/react/style.css=./src/bn/empty.css` is the one non-trivial build trick: it keeps BlockNote's React components available while letting the host shell control the visual surface. The CSS still ships as `alongside-pm.css` and is whitelisted at `alongside-bridge.js` line 937.
- **Vendor asset** — `vendor/mermaid.min.js` is **not** produced by the build; the bridge exposes it under `/vendor/mermaid.min.js` so the page can render `diagram` blocks offline. The package uses mermaid 11.17.2 vendored locally per `alongside-bridge.js` line 938.

## Cross-references

- System overview and component topology: `/openwiki/architecture/overview.md`.
- Editor contract surface and the AI Block Protocol: `/openwiki/architecture/editor-island.md`.
- Bridge route catalogue, SQLite schema, multi-user isolation: `/openwiki/architecture/local-bridge.md`.
- Security model and audit history: `/openwiki/operations/security-model.md`.
- Contract versions and migration rules: `/openwiki/concepts/contracts.md` and `docs/upgrade-policy.md`.
- `vendor/README.md` lines 1-7 — local-first rationale for `vendor/mermaid.min.js`.
