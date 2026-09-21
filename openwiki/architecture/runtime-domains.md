---
type: architecture
title: Runtime Domains & Process Boundaries
description: How Alongside's two OS processes (browser host + Node bridge) split into three runtime domains (native-JS shell, BlockNote React island bundled into alongside-pm.js, and alongside-bridge.js), what runs in each, the contracts between them, and the security boundaries (X-Alongside-Token, CORS allowlist, static-file whitelist).
tags: [architecture, runtime, processes, browser, node, bridge, security, cors, whitelist, token, contracts, mermaid-diagram]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-1dec045ca41b823f8f61b099
    resource: repo://alongside-pm.js
  - id: openwiki-source-505a5857ba2c0bdaba57f0c5
    resource: repo://src/entry-pm.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Runtime Domains & Process Boundaries

Alongside ships as **one user-facing product** that is internally two OS processes, three runtime domains, and three cross-domain contracts. The boundary is the HTTP request from the browser to the local bridge — that is the only seam where the bridge file system, the SQLite database, the mmx image CLI, and the AnySearch subprocess become reachable. Everything else is in-process collaboration via JavaScript globals and DOM mounting.

This page explains **what runs where**, **who can talk to whom**, and **what each boundary protects**, with citations back to the seed files.

## The two processes, three domains

```
┌────────────────── Browser process (single tab) ──────────────────┐
│                                                                  │
│   DOMAIN 1: Native-JS host shell  (alongside-notes.html, ~3981L) │
│   ├─ top bar, settings panel, bubble (阿伴), chat scrollback    │
│   ├─ pause-watch + companion engine + assistant │
│   ├─ 10 model tool handlers (edit_workspace, set_title,          │
│   │   insert_image, save_note, new_note, search_notes,           │
│   │   load_note, web_search, web_extract, update_memory)          │
│   ├─ apiFetch wrapper → /api/* + external model calls            │
│   ├─ localStorage (alongside.cfg / .session / .note / …)          │
│   ├─ <script src="./alongside-md.js">  (synchronous)             │
│   │   └── mdToNoteHTMLSafe / escT / artWrap / inlineMD /          │
│   │       mdToNoteHTML  (window globals, src/entry-md.js:4-6)   │
│   └─ <script src="./alongside-pm.js" defer/async>  (head append) │
│                                                                  │
│   ───────── #pmHost (DOMAIN 2: React island) ──────────────────── │
│   │  src/entry-pm.js → src/bn/island.jsx → alongside-pm.js       │
│   │  BlockNote 0.x on tiptap v3 / ProseMirror                   │
│   │  window.__alongsidePM  (v2, contractVersion=2)  lifecycle,   │
│   │    title, formatting, anchors, batch edit_workspace          │
│   │  window.__alongsideBN   AI Block Protocol tools              │
│   │    (get_blocks / insert_block / update_block / delete_block / │
│   │     move_block / transform_block / batch)                    │
│   ──────────────────────────────────────────────────────────────  │
│                                                                  │
└──────────────────┬───────────────────────────────────────────────┘
                   │ HTTP /api/*  with X-Alongside-Token
                   │   (+ same-origin / EXTRA_ORIGINS CORS)
                   │ + GET  (whitelisted static files)
                   ▼
┌──────────── Node process (alongside-bridge.js, ~704L) ────────────┐
│                                                                  │
│   DOMAIN 3: Local bridge                                          │
│   ├─ http.createServer                                           │
│   │   ├─ CORS gate  (sameOrigin + ALONGSIDE_ALLOWED_ORIGINS)     │
│   │   ├─ authUser() gate  (X-Alongside-Token or ?token=)         │
│   │   ├─ route(method, pathname, handler)  (declarative registry) │
│   │   └─ publicFiles map + /images/* + /bn-assets/* (whitelist)  │
│   ├─ node:sqlite  alongside.db (WAL, journal_mode=WAL,           │
│   │   busy_timeout=3000)                                         │
│   │   tables: notes / messages / users / events / state           │
│   ├─ Files:                                                      │
│   │   .alongside-token (mode 0o600, auto-generated)               │
│   │   memory.md / memory-<uid>.md  (cross-session memory)         │
│   │   images/<name>   (uploads + generated PNGs)                  │
│   ├─ External CLIs (execFile):                                   │
│   │   mmx image generate …            → POST /api/image           │
│   │   python3 anysearch_cli.py …      → /api/search, /api/extract│
│   └─ SQLite migrations (note_uid immutability trigger,           │
│      multi-user user column, indexes, UID backfill)               │
│                                                                  │
└──────────────────────────────────────────────────────────────────┘
```

The hand-rendered ASCII above mirrors the Mermaid version below.

## What runs in each domain

### Domain 1 — Native-JS host shell (`alongside-notes.html`)

`alongside-notes.html` is the user-facing entry. It is a single static HTML file that the bridge serves at `/` and `/alongside-notes.html` (`alongside-bridge.js` lines 678-679). Everything outside the editor lives here:

- **Top bar, settings modal, companion bubble, chat scrollback, pause-watch engine, model tool handlers** — all native DOM/CSS, no React (`alongside-notes.html` lines 2266-2294; the architecture-overview page documents this split, `openwiki/architecture/overview.md` lines 19-27).
- **`apiFetch(path, opts)`** is the single wrapper that bridges and external model calls go through (`alongside-notes.html` lines 2275-2294). Paths beginning with `/` are resolved against `BRIDGE_URL = location.protocol + "//" + location.host` and get `X-Alongside-Token` attached; other paths are passed through verbatim (e.g. for the OpenAI-compatible `chat/completions` endpoint).
- **`bridgeToken()` + `tokenQuery()`** keep the token in `localStorage["alongside_bridge_token"]` so the user pastes it once (`alongside-notes.html` lines 2296-2298, 2299-2325).
- **`saveAll()`** posts to `/api/notes` synchronously via `XMLHttpRequest` or `sendBeacon` on unload (`alongside-notes.html` lines 1120-1148) — the latter is why `?token=` is allowed alongside the header (`alongside-bridge.js` lines 57-63).
- **`localStorage`** holds the per-user envelope (`CURRENT_NOTE_KEY = "alongside.current_note.v2"` for schema-2 HTML+UID+session+version, plus legacy `alongside.note`, `alongside.session`, `alongside.cfg`, etc. — `alongside-notes.html` lines 1047-1072, 1215-1217).
- **Editor mount** happens by appending a `<script src="./alongside-pm.js">` to `document.head` and calling `window.__alongsidePM.createPMEditor(pmHost, editorSeed, {onTransaction, onReplaced})` in the `onload` (`alongside-notes.html` lines 3839-3896).
- **Markdown importer** is loaded synchronously as a classic `<script src="./alongside-md.js">` so the legacy archive upgrade path (`mdToNoteHTMLSafe`) is available before the editor island mounts (`alongside-notes.html` line 16; `src/entry-md.js` lines 1-6 re-exports `escT, artWrap, inlineMD, mdToNoteHTML, mdToNoteHTMLSafe` onto `window`).

The host has **no Node access** and **no direct database access** — every persistence write is an HTTP round-trip to the bridge.

### Domain 2 — Editor island (`alongside-pm.js` produced from `src/entry-pm.js`)

The editor is a React island bundled by esbuild into a single IIFE:

- **Build pipeline:** `src/entry-pm.js → esbuild --format=iife --bundle → alongside-pm.js`, with `--asset-names=bn-assets/[name]-[hash]` so BlockNote's font files end up under `bn-assets/` (`src/entry-pm.js` lines 1-3; the `package.json` build scripts are documented in `openwiki/architecture/overview.md` lines 151-160).
- **Runtime:** lives inside the `<div id="pmHost">` element that the host appends to `.page` (`alongside-notes.html` lines 3840-3842). React exists only inside this element — `alongside-notes.html` never imports React.
- **Stack:** BlockNote 0.54.2 on tiptap v3 / ProseMirror (`package.json` lines 20-25; `openwiki/architecture/editor-island.md` lines 1-13).
- **Two surfaces on `window`:**
  - `window.__alongsidePM` (v2, `contractVersion = 2`) — the lifecycle / formatting / anchors / batch `edit_workspace` surface. Full member list at `openwiki/architecture/editor-island.md` lines 33-48 and `alongside-pm.js` (the IIFE assigns `window.__alongsidePM = Eu; Eu.contractVersion=2; Eu.supports=…`).
  - `window.__alongsideBN` — the AI Block Protocol surface (`get_blocks`, `insert_block`, `update_block`, `delete_block`, `move_block`, `transform_block`, `batch`).
- **Capability probing:** the host calls `window.__alongsidePM.supports(name)` and degrades gracefully if a method is missing (`alongside-notes.html` lines 3847-3852).

The island **never imports Node** and never calls the bridge directly — every persistence is performed by the host around it.

### Domain 3 — Local bridge (`alongside-bridge.js`)

A single ~704-line Node file with no framework. Responsibilities:

- **Static host** with strict whitelist (`alongside-bridge.js` lines 312-341 `serveStatic`, lines 677-690 whitelist).
- **HTTP API** through `route(method, pathname, handler)` registry (`alongside-bridge.js` lines 343-350); every handler receives `ctx = { req, res, u, USER }`.
- **SQLite persistence** with `node:sqlite` (sync driver, WAL mode, `alongside-bridge.js` lines 11-19, 67-186).
- **Memory files** (`memory.md`, `memory-<uid>.md`) with atomic write + `0o600` permission (`alongside-bridge.js` lines 25-26, 362-378).
- **External CLIs** via `execFile`:
  - `mmx image generate --prompt … --out … --quiet --non-interactive --timeout 240` for `POST /api/image` (`alongside-bridge.js` lines 265-279).
  - `python3 ~/.agents/skills/anysearch/scripts/anysearch_cli.py` for `POST /api/search` and `POST /api/extract` (`alongside-bridge.js` lines 241-262).
- **Token bootstrap:** `loadOrCreateToken()` reads `ALONGSIDE_TOKEN` env var, otherwise generates a 16-byte hex token and writes `.alongside-token` with `mode:0o600` (`alongside-bridge.js` lines 42-50).

## What crosses which boundary

There are exactly three cross-boundary contracts; everything else is in-process collaboration.

### Contract A — `window.__alongsidePM` + `window.__alongsideBN` (browser, in-process)

Lives entirely in the browser tab. The host invokes these methods after the editor island finishes loading; the island writes back through `onTransaction(tr, state)` and `onReplaced(html)` callbacks supplied at mount (`alongside-notes.html` lines 3861-3876).

Members and behavior are documented in `openwiki/architecture/editor-island.md` lines 33-48 and codified in the production source `src/bn/island.jsx`. The single-version invariant: any add/remove/semantics change must bump `Eu.contractVersion = 2` (the current value) and update `docs/upgrade-policy.md`.

### Contract B — `/api/*` over HTTP (browser → Node bridge)

Every API call carries the token:

```js
// alongside-notes.html lines 2275-2294
function apiFetch(path, { method = "GET", body, headers = {}, timeoutMs = 15000, signal } = {}){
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

The comment at `alongside-notes.html` line 2286 is explicit: external model calls **must not** get `X-Alongside-Token` because the custom header would trigger a CORS preflight that the model provider would reject.

`saveAll()` is the exception that uses `?token=` instead of the header, because `sendBeacon` and unload-time `XHR` cannot reliably set request headers (`alongside-notes.html` lines 1135-1145; `alongside-bridge.js` lines 57-63 explicitly support `?token=` for this reason).

### Contract C — Static-file whitelist (browser → Node bridge, GET/HEAD only)

The whitelist is the **only** path that reads from disk without an auth header, because `<img src="/images/foo.png">` and font preload cannot carry one. The whitelist compensates by being strict.

```js
// alongside-bridge.js lines 677-690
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

- Five first-class entries: `alongside-notes.html`, `alongside-pm.js`, `alongside-md.js`, `alongside-pm.css`, `vendor/mermaid.min.js`.
- `/images/<name>` accepts hashed / structured names matching `/^\/images\/[A-Za-z0-9][A-Za-z0-9._-]*$/`. The directory holds uploaded and AI-generated images dropped via `POST /api/upload_image` and `POST /api/image` (the latter converts the tmp PNG into a `data:image/png;base64,…` response, so the disk path is only the upload directory).
- `/bn-assets/<name>` follows the same regex; populated by esbuild's `--asset-names=bn-assets/[name]-[hash]` for BlockNote's bundled fonts (a sample listing in this repo: `bn-assets/inter-v12-latin-100-5TM4DKYR.woff`, etc.).
- `serveStatic()` (`alongside-bridge.js` lines 312-341) attaches `Cache-Control: no-cache` + a weak `ETag` from size+mtime; text assets under 8 MB also keep a gzip copy keyed by `(mtimeMs, size)` for re-use.

`alongside.db`, `memory*.md`, `.alongside-token`, the entire `src/` tree, and `.git/` are all **unreachable over HTTP** — anything not in the whitelist or its regex returns `404 not found` (`alongside-bridge.js` line 689).

### Contract D — Model provider (browser → external HTTPS)

OpenAI-compatible `chat/completions` is invoked directly from the browser using URL/api-key/model stored in `localStorage["alongside.cfg"]` (`alongside-notes.html` lines 2911-2934 — `apiFetch` is reused but without the `X-Alongside-Token` header because the path is a full URL). The bridge never proxies model calls; it only stores the resulting messages through `POST /api/messages` (`alongside-bridge.js` lines 381-393).

The rationale (from the architecture-overview page, `openwiki/architecture/overview.md` lines 27-30) is that the model's `edit_workspace` and friends operate on the editor island via `window.__alongsideBN`/`__alongsidePM` (in-browser), so any proxy through the bridge would just add latency.

## Security boundaries

There are three boundaries that protect the bridge from the browser, layered because each closes a different class of attack.

### Boundary 1 — Token (`X-Alongside-Token`)

The owner token is generated once and lives in `.alongside-token` with mode `0o600` (`alongside-bridge.js` lines 42-50). Secondary users get a 16-byte hex token stored in the `users` table (`alongside-bridge.js` lines 542-554, owner-only creation).

`tokenEqual(a, b)` (`alongside-bridge.js` lines 52-56) wraps both sides in equal-length `Buffer`s and uses `crypto.timingSafeEqual` so the comparison does not leak length or byte content via timing.

`authUser(req, u)` (`alongside-bridge.js` lines 57-63) returns either `"owner"` (literal string) when the bytes match, or the row's `name` from `users` — and silently refuses any token whose `users.name` lowercases to `"owner"` to prevent a historical edge case from inheriting owner privileges. The dispatcher checks `authUser` for every `/api/*` path; a miss returns `401 {"error":"unauthorized：缺少或错误的访问令牌"}` (`alongside-bridge.js` lines 661-666).

The token can travel as either a header (`X-Alongside-Token`) or a query string (`?token=`). The query-string form exists **only** for `sendBeacon` and unload-time `XHR` callers; the host code uses the header everywhere else (`alongside-notes.html` lines 2285-2286, 1135-1145).

### Boundary 2 — CORS allowlist

`alongside-bridge.js` lines 641-666 implement three rules:

1. **No `Origin` header** → treat as same-origin; no CORS headers emitted, but the auth check still runs.
2. **`Origin` matches the request's `Host`** → emit `Access-Control-Allow-Origin: <origin>` plus `Allow-Methods`, `Allow-Headers`, and `Vary: Origin`.
3. **`Origin` is in `EXTRA_ORIGINS`** (loaded from comma-separated `ALONGSIDE_ALLOWED_ORIGINS`) → same as above.

Anything else on `/api/*` is refused with `403 {"error":"origin not allowed"}` without an auth check, and the `OPTIONS` preflight is short-circuited at line 656-659.

The bridge **never** echoes `*` because it reads credentials (the token) on the request (`alongside-bridge.js` lines 651-654; the comment at line 651 makes this explicit). The "same origin" check uses the literal string concatenation `origin === "http://" + req.headers.host` (line 648) rather than re-parsing URLs.

### Boundary 3 — Static-file whitelist

Already described under [Contract C](#contract-c--static-file-whitelist-browser--node-bridge-gethead-only) above. The key invariants:

- Path traversal in `/images/*` or `/bn-assets/*` is rejected by the regex (`alongside-bridge.js` lines 686, 688) — no `..`, no leading dots, no path separators.
- `decodeURIComponent` failure throws `HttpError(400)` (`alongside-bridge.js` lines 675-676).
- `serveStatic()` uses `path.join(ROOT, file)` after the whitelist has reduced the input to a known filename — user input never feeds `fs.statSync`/`fs.readFileSync` raw.

The audit records this as the closing of P0 item 1 ("未认证用户可下载令牌、数据库、长期记忆及 `.git` 文件") — see `openwiki/architecture/local-bridge.md` lines 207-232.

### Defense-in-depth — `localStorage` and config isolation

The host's `localStorage` keys are scoped to the origin; cross-origin access is blocked by the browser. The token, model URL/key, session, and envelope never leave the browser; the bridge only sees the token header and the request bodies (`alongside-notes.html` lines 1047-1072, 1215-1217). Multi-user isolation in the database comes from the `user` column added by the migration at `alongside-bridge.js` lines 152-166, with `WHERE user=?` filtering on every per-user route.

## What does NOT cross which boundary

Several things look like they should cross the process boundary but do not:

- **The ProseMirror document lives only in the browser.** It is serialized to HTML/Markdown for storage (`__alongsidePM.docToHTML`, `__alongsidePM.docToMarkdown`), shipped to the bridge as `content_html` / `content_md`, and rebuilt on next load via `__alongsidePM.setEditorHTML`. The bridge never parses or modifies the HTML — it treats it as opaque text.
- **The model never talks to the bridge directly.** It uses `chat/completions` over HTTPS from the browser. The host turns tool calls into either `window.__alongsideBN`/`__alongsidePM` calls (in-browser) or `apiFetch("/api/…")` (bridge) calls. The bridge only sees the messages that result, via `POST /api/messages`.
- **The editor island never imports Node.** `alongside-pm.js` is a browser IIFE built by esbuild; it has no `require`, `fs`, or `node:sqlite` references. `node_modules/` is used only at build time.
- **`mmx` and `anysearch_cli.py` are local subprocesses.** The bridge `execFile`s them (`alongside-bridge.js` lines 244-249, 270-277). The browser never invokes them.

## Lifecycle and ordering

The mount order is fixed and matters — see `openwiki/architecture/editor-island.md` lines 16-28 for the editor side, and `alongside-notes.html` lines 3839-3896 for the host:

1. **Bootstrap** — the browser loads `alongside-notes.html` from the bridge at `/alongside-notes.html`.
2. **Synchronous `alongside-md.js`** — classic `<script src="./alongside-md.js">` at `alongside-notes.html` line 16. This makes `mdToNoteHTMLSafe`, `escT`, `artWrap`, `inlineMD`, and `mdToNoteHTML` available before any other code runs — necessary for legacy archive upgrades during `restoreHistory` (`alongside-notes.html` lines 1034-1053). `src/entry-md.js` lines 1-6 imports from `./bn/md-import.js` and assigns the symbols to `window`.
3. **Native host wiring** — top bar, bubble, settings, chat scrollback, pause-watch, tool handlers (`alongside-notes.html` lines 3830-3838).
4. **Asynchronous `alongside-pm.js`** — the host appends `<script src="./alongside-pm.js">` to `document.head` and waits for `onload`; then it probes `__alongsidePM.contractVersion` (a missing or older version emits a console warning rather than a hard failure, `alongside-notes.html` lines 3847-3852), and finally calls `createPMEditor(pmHost, editorSeed, {onTransaction, onReplaced})` (`alongside-notes.html` lines 3854-3876).
5. **`restoreHistory()`** — replays the last `turns=20` distinct turn ids via `GET /api/messages?limit=500&turns=20&session=…` (`alongside-notes.html` lines 3899-3919).
6. **Steady state** — every editor transaction fires `onTransaction` → host calls `saveAll()` → `POST /api/notes` with `X-Alongside-Token`. `saveAll()` uses `sendBeacon` or sync `XHR` with `?token=` on `beforeunload` (`alongside-notes.html` lines 1120-1148).

The bridge lifecycle is simpler: it boots, runs migrations, listens on `HOST:PORT`. It has no background work — every persistence write is driven by an `/api/*` call.

## Failure modes and operational notes

- **`file://` direct open** (`alongside-notes.html` line 1014) skips the bridge entirely; `fetch file://` fails. The `flushLogs` path detects this and only writes to `console` — `localStorage` fallback is used if `apiFetch("/api/logs")` rejects (`alongside-notes.html` lines 1012-1028). This is the "纯静态" mode documented in `README.md` lines 44-47.
- **Token modal** — if the bridge returns `401`, `apiFetch` calls `showTokenModal()` (`alongside-notes.html` lines 2288-2291, 2299-2325), which prompts for the token printed at startup (`alongside-bridge.js` line 702). The token is saved to `localStorage["alongside_bridge_token"]`.
- **`aborted` requests** — `AbortController` + signal forwarding on `apiFetch` (`alongside-notes.html` lines 2277-2282). External model calls set a 180 s response-header timeout (`alongside-notes.html` line 2917); bridge calls default to 15 s (line 2275), except for `mmx` image generation which uses 260 s because the backend `mmx` itself has a 250 s timeout (`alongside-notes.html` line 2331).
- **BlockNote CSS swap** — `package.json` line 9's `--alias:@blocknote/react/style.css=./src/bn/empty.css` is the one non-trivial build trick: it keeps BlockNote's React components available while letting the host shell control the visual surface (`openwiki/architecture/overview.md` lines 151-160). The CSS still ships as `alongside-pm.css` and is whitelisted at `alongside-bridge.js` line 682.
- **Vendor asset** — `vendor/mermaid.min.js` is **not** produced by the build; the bridge exposes it under `/vendor/mermaid.min.js` so the page can render `diagram` blocks offline. `vendor/README.md` lines 1-7 documents the local-first principle (mermaid 11.17.2) and the upgrade procedure.

## Component diagram

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: a semicolon inside a label breaks rendering; rephrase the label. -->
```text
flowchart TB
    subgraph Browser["Browser process"]
        subgraph HostShell["Domain 1: Native-JS host shell (alongside-notes.html)"]
            UI["Top bar / settings / bubble / chat<br/>pause-watch + companion engine<br/>10 model tool handlers"]
            Fetch["apiFetch<br/>(token + AbortController + timeout)"]
            Cfg["localStorage<br/>alongside.cfg / .session / .note / envelope"]
            MDMounter["&lt;script src=./alongside-md.js&gt;<br/>synchronous, src/entry-md.js:4-6"]
        end
        subgraph Island["Domain 2: Editor island (alongside-pm.js)"]
            Entry["src/entry-pm.js → esbuild IIFE"]
            BN["BlockNote 0.x on tiptap v3 / PM<br/>alongsideSchema (16 types)"]
            APIPM["window.__alongsidePM (v2)<br/>contractVersion=2"]
            APIBN["window.__alongsideBN<br/>get_blocks / insert_block / ... / batch"]
        end
    end

    subgraph Bridge["Node process: Domain 3 (alongside-bridge.js)"]
        HTTPSrv["http.createServer<br/>CORS + authUser + route() registry"]
        Static["serveStatic<br/>publicFiles map + /images/* + /bn-assets/*"]
        DB["node:sqlite alongside.db (WAL)<br/>notes / messages / users / events / state"]
        Mem["memory.md / memory-&lt;uid&gt;.md<br/>(atomic write 0o600)"]
        Img["images/"]
        TokFile[".alongside-token (0o600)"]
        CLI["execFile mmx, python3 anysearch_cli.py"]
    end

    subgraph External["External"]
        Model["OpenAI-compatible<br/>chat/completions"]
    end

    HostShell -->|"calls (in-process)"| APIPM
    HostShell -->|"calls (in-process)"| APIBN
    APIPM -->|"via document.head&lt;script&gt; + __alongsidePM.createPMEditor"| Island
    Island -->|"onTransaction / onReplaced callbacks"| HostShell
    HostShell -->|"GET static + X-Alongside-Token"| Static
    HostShell -->|"apiFetch /api/*"| HTTPSrv
    Fetch -->|"apiFetch &lt;full URL&gt; (no token)"| Model
    HTTPSrv --> DB
    HTTPSrv --> Mem
    HTTPSrv --> Img
    HTTPSrv --> TokFile
    HTTPSrv --> CLI
    Static -.->|"only whitelisted paths"| HostShell
    MDMounter -.->|"window globals only"| HostShell
```

The diagram captures the **in-process contracts** (host ↔ island via `window.__alongsidePM` / `__alongsideBN`; `alongside-md.js` synchronous globals) and the **cross-process contracts** (host → bridge via `apiFetch`/static whitelist; host → model via direct HTTPS). The editor island never touches the bridge, and the bridge never touches the model.

## Cross-references

- System overview and component topology: `/openwiki/architecture/overview.md`.
- Editor contract surface and the AI Block Protocol: `/openwiki/architecture/editor-island.md`.
- Bridge route catalogue, SQLite schema, multi-user isolation: `/openwiki/architecture/local-bridge.md`.
- How the build pipeline keeps the bundles separate and loads them in the right order: `/openwiki/architecture/overview.md` lines 151-160.
- `vendor/README.md` lines 1-7 — local-first rationale for `vendor/mermaid.min.js`.
