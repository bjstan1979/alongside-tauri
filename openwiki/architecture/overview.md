---
type: architecture
title: System Overview & Component Topology
description: Top-down picture of Alongside — a browser note app split into a native-JS host shell, a BlockNote/React editor island, and a Node bridge that persists notes/messages, hosts mmx image generation, and proxies AnySearch — and the contracts that connect them.
tags: [architecture, overview, blocknote, react-island, node-bridge, contracts, security, build, components, mermaid-diagram]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-79e728721640c53343b83c51
    resource: repo://src/bn/ai-protocol.js
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
  - id: openwiki-source-6d3d6f9f4d4eb505dfed5992
    resource: repo://src/entry-md.js
  - id: openwiki-source-505a5857ba2c0bdaba57f0c5
    resource: repo://src/entry-pm.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# System Overview

Alongside ships as **one user-facing product** that is internally three components in two processes. The browser loads a single `alongside-notes.html` shell that bootstraps a BlockNote editor island (`alongside-pm.js`) and then talks to a local Node bridge (`alongside-bridge.js`) over HTTP for persistence, image generation, web search, and cross-session memory (`README.md` lines 52-65, `alongside-notes.html` lines 16-17, `alongside-bridge.js` lines 1-10). Two build entry points (`src/entry-pm.js` and `src/entry-md.js`) compile the editor and the Markdown importer into IIFE bundles that the page can `<script>`-load (`package.json` lines 7-14, `src/entry-pm.js` lines 1-3, `src/entry-md.js` lines 1-6).

The whole app is deliberately small: one HTML shell (~3,981 lines, all the chat/bubble/companion logic), one React island for the editor (`src/bn/island.jsx` plus `src/bn/advanced-blocks.js` and `src/bn/ai-protocol.js`), and one Node file (`alongside-bridge.js`) that is both the static host and the API. There is no build step for the host shell and no server framework — `node:http` plus `node:sqlite` and two `execFile` calls to local CLIs (`alongside-bridge.js` lines 11-19, 241-279).

## The three components

### Browser host shell (`alongside-notes.html`)

The native-JS host owns everything outside the editor: top bar, settings panel, companion bubble (`阿伴`), chat scrollback, pause-watch engine, model tool wiring (`edit_workspace`, `set_title`, `insert_image`, `save_note`, `new_note`, `search_notes`, `load_note`, `web_search`, `web_extract`, `update_memory`), the `apiFetch` wrapper, and the `BRIDGE_URL` derivation from `location.protocol + "//" + location.host` (`alongside-notes.html` lines 2266-2294, 2295-2325). It does not depend on React; React lives only inside `#pmHost` (`alongside-notes.html` lines 3836-3896, `README.md` lines 9-13). The bubble UI, settings modal, and chat scrollback are all hand-rolled DOM/CSS.

The host's contract with the rest of the system has three seams:

1. **Editor contract** — `window.__alongsidePM` (v2, declared in `src/bn/island.jsx` lines 548-550) plus the optional `window.__alongsideBN` protocol surface (`src/bn/island.jsx` lines 560-762). The host reads `__alongsidePM.contractVersion` and degrades gracefully if methods are missing (`alongside-notes.html` lines 3848-3852).
2. **Bridge contract** — HTTP `POST/GET/DELETE` against `BRIDGE_URL + "/api/..."`, authenticated via `X-Alongside-Token` (or `?token=` for `sendBeacon`-style callers) and protected by a CORS allowlist (`alongside-notes.html` lines 2275-2294, `alongside-bridge.js` lines 57-63, 641-666).
3. **Model provider contract** — the host calls OpenAI-compatible `chat/completions` directly from the browser using a config stored in `localStorage` (`alongside-notes.html` line 2911). The bridge never proxies model calls; it only stores messages (`alongside-bridge.js` lines 381-414).

### Editor island (`alongside-pm.js`, sources in `src/bn/`)

The editor is a React island mounted into `<div id="pmHost">` that the host appends to `.page` after its own DOM is wired (`alongside-notes.html` lines 3839-3896). It uses BlockNote 0.54.2 on tiptap v3 / ProseMirror (`package.json` lines 20-25), extends BlockNote with `alongsideSchema` (16 block types: `diagram` and `mindmap` plus the 14 defaults, `src/bn/advanced-blocks.js` lines 293-297), and serves two windows: `window.__alongsidePM` (mount/lifecycle, title, formatting, anchors, batch `edit_workspace`, doc-to-Markdown) and `window.__alongsideBN` (AI Block Protocol tools: `get_blocks`, `insert_block`, `update_block`, `delete_block`, `move_block`, `transform_block`, `batch`). The frozen `AIProtocolEngine` reachable through `createAIProtocolEngine` is intentionally not wired into the editor — its tree/graph block shapes never matched the Mermaid-text `diagram` storage in the live document (`src/bn/ai-protocol.js` lines 1117-1122, `docs/design-decisions.md` §11).

The island ships two CSS resources: `alongside-pm.css` (the BlockNote build output, with a swappable `empty.css` for the Mantine stylesheet so we don't ship BlockNote's default chrome — see `package.json` line 9) and the editor's JS, bundled via `src/entry-pm.js` → `esbuild --format=iife --bundle` (`src/entry-pm.js` lines 1-3, `package.json` line 9). The CSS swap is the one non-trivial build trick — it keeps BlockNote's React components available while letting the host shell control the visual surface.

### Node bridge (`alongside-bridge.js`)

The bridge is a single file (~704 lines) that runs Node ≥ 22.5's built-in `node:sqlite` (`alongside-bridge.js` lines 11-19, `package.json` line 17). It serves a strict static whitelist (`alongside-notes.html`, `alongside-pm.js`, `alongside-md.js`, `alongside-pm.css`, `vendor/mermaid.min.js`, plus `/images/<name>` and `/bn-assets/<name>` by regex — `alongside-bridge.js` lines 677-690), exposes the `/api/*` surface (memory, messages, session, notes, users, logs, search, extract, image, upload_image — `alongside-bridge.js` lines 349-638), and shells out to two local CLIs: `mmx image generate` for image generation and `python3 ~/.agents/skills/anysearch/scripts/anysearch_cli.py` for `search` / `extract` (`alongside-bridge.js` lines 241-279).

The bridge owns four stateful resources on disk: `alongside.db` (SQLite, WAL mode — `alongside-bridge.js` lines 68-70), `memory.md` (owner) and `memory-<user>.md` (per secondary user — `alongside-bridge.js` lines 25-26), `images/` (uploaded/generated images, served via the whitelist regex at `alongside-bridge.js` line 686), and `.alongside-token` (auto-generated 16-byte hex token, written `0600` on first boot — `alongside-bridge.js` lines 42-50, 699-704). Database `alongside.db*` and `memory*.md` are gitignored (`.gitignore` lines 10-14, 26-27).

## Two-process topology

```
┌─────────────────────────── Browser process (single tab) ───────────────────────────┐
│                                                                                    │
│   alongside-notes.html  ─────────────────┐                                         │
│   • top bar / settings / bubble / chat   │  <script src="./alongside-md.js">       │
│   • pause-watch + companion engine       │  (sync — editors must be ready          │
│   • 10 tool handlers + apiFetch          │   before the editor island mounts)      │
│   • localStorage (config / envelope)     │                                         │
│                                           ▼                                         │
│                                mdToNoteHTMLSafe (window globals)                    │
│                                                                                    │
│   ─────────── #pmHost (React island, loaded async as <script src=…pm.js>) ────────  │
│   │  src/bn/island.jsx → useCreateBlockNote(alongsideSchema)                       │
│   │  src/bn/advanced-blocks.js → diagram, mindmap + Slash menu                      │
│   │  src/bn/ai-protocol.js → bnBlockToProto / protoBlockToBN / batch                │
│   │  focusPlugin (PM decoration) + anchorPlugin (PM decoration)                     │
│   │  window.__alongsidePM (v2) ←── host calls                                       │
│   │  window.__alongsideBN     ←── host's tool layer calls                            │
│   ────────────────────────────────────────────────────────────────────────────       │
│                                                                                    │
└────────────────────────────────────┬───────────────────────────────────────────────┘
                                     │ HTTP /api/*  (X-Alongside-Token, CORS checked)
                                     │ + GET /alongside-notes.html, /alongside-pm.js,
                                     │ /alongside-md.js, /alongside-pm.css, /images/*,
                                     │ /vendor/mermaid.min.js, /bn-assets/*
                                     ▼
┌────────────────────────── Node bridge process (alongside-bridge.js) ───────────────┐
│                                                                                    │
│   http.createServer                                                                │
│     ├─ /api/memory (GET/POST)        ←─ memory.md / memory-<user>.md (atomic)       │
│     ├─ /api/messages (POST/GET)      ←─ SQLite messages                            │
│     ├─ /api/session (POST/GET)       ←─ SQLite state.cur_session_<user>            │
│     ├─ /api/notes (POST/GET/DELETE)  ←─ SQLite notes (note_uid immutable)          │
│     ├─ /api/notes/get, /search, /delete (POST aliases)                         │
│     ├─ /api/users (POST/GET, owner-only) ←─ SQLite users                        │
│     ├─ /api/logs (POST/GET/DELETE)   ←─ SQLite events (run log)                   │
│     ├─ /api/search   → execFile(python3 anysearch_cli.py search)                  │
│     ├─ /api/extract  → execFile(python3 anysearch_cli.py extract)                 │
│     ├─ /api/image    → execFile(mmx image generate) → data:image/png;base64        │
│     └─ /api/upload_image → write images/img-<ts>-<rand>.<ext>                      │
│                                                                                    │
│   On disk:                                                                          │
│     alongside.db          (SQLite WAL, notes + messages + events + users + state)  │
│     memory.md / memory-<user>.md  (cross-session memory, atomic write 0o600)       │
│     images/               (uploaded / generated images)                            │
│     .alongside-token      (owner token, 0o600)                                     │
└────────────────────────────────────────────────────────────────────────────────────┘
```

The diagram is hand-rendered above (the Mermaid version below is the canonical form for the OpenWiki renderer).

## Contracts between components

Three contracts cross the seams above. They are the only ways the three pieces collaborate.

### Editor contract: `window.__alongsidePM` (v2) + `window.__alongsideBN`

`__alongsidePM` is the lifecycle/formatting surface: `createPMEditor(host, seed, {onTransaction, onReplaced})` synchronously returns a `shell` (`src/bn/island.jsx` lines 243-254); `setEditorHTML(html)` hard-remounts and bumps `ctx.remountCounter` (`src/bn/island.jsx` lines 257-264); `settle()` awaits the seed/replace (`src/bn/island.jsx` lines 265-267); `docToMarkdown()`, `docToHTML()`, `getTitleText()`, `setTitleText()`, `pmToggleMark()`, `pmToggleBulletList()`, `pmApplyHeading()`, `pmFlashByQuote()`, `pmCurrentParaText()` (`src/bn/island.jsx` lines 268-374); `pmGetAnchors()` and `pmCalcImageAnchor()` for anchor-aware tooling (`src/bn/island.jsx` lines 180-212, 343-358); and `applyWorkspaceOps(view, ops)` for the 11-op `edit_workspace` with full-document snapshot rollback on failure (`src/bn/island.jsx` lines 385-502). The contract's full member list is canonicalized in `docs/upgrade-policy.md` lines 40-58, with the rule that any add/remove/semantics change must bump `api.contractVersion = 2` (`src/bn/island.jsx` lines 548-550).

`__alongsideBN` is the AI Block Protocol surface: `get_blocks`, `insert_block`, `update_block`, `delete_block`, `move_block`, `transform_block`, `batch` (`src/bn/island.jsx` lines 560-762). `batch` is the only "transactional" entry — it pre-flights every op, runs them through the per-op methods, and on any failure restores from the pre-batch snapshot via `editor.replaceBlocks(editor.document, snapshot)` (`src/bn/island.jsx` lines 717-761).

The host probes capabilities with `__alongsidePM.supports(name)` and degrades gracefully if a method is missing (`alongside-notes.html` lines 3847-3852; `docs/upgrade-policy.md` lines 36-37).

### Bridge contract: `/api/*` over HTTP

All routes are declared through `route(method, pathname, handler)` with handlers receiving `ctx = { req, res, u, USER }` (`alongside-bridge.js` lines 343-350). The "USER" parameter is the result of `authUser()` and is the only owner/secondary identity gate — every per-user query filters by `WHERE user=?` with the USER from auth (`alongside-bridge.js` lines 57-63, 400-413). The route catalogue and their access control live at `alongside-bridge.js` lines 349-638. The static whitelist is the only path by which a request can read from disk without an auth header; anything outside it returns `404` (`alongside-bridge.js` lines 672-690).

The token model has two tiers: **owner** is the literal string `"owner"`, identified by matching the bytes in `.alongside-token` (or `ALONGSIDE_TOKEN`) via `crypto.timingSafeEqual` (`alongside-bridge.js` lines 42-56, 59-62); **secondary users** are rows in `users(token, name, created_at)` created through `POST /api/users` (owner-only, lines 542-554). The name `owner` is reserved at creation time and silently refused at auth time, so a secondary user can never inherit the primary's privileges (lines 61-62, 547).

### Model provider contract

The host calls OpenAI-compatible `chat/completions` directly from the browser using the URL/api-key/model stored in `localStorage` (`alongside-notes.html` line 2911). The bridge never proxies model calls — it only stores the resulting messages in `messages` (`alongside-bridge.js` lines 381-393). This split is intentional: the model's `edit_workspace` and friends operate on the editor island via `window.__alongsideBN`/`window.__alongsidePM` (in-browser), so any proxy through the bridge would just add latency. The bridge only sees the messages that flow through `POST /api/messages`.

## Data flow on a typical turn

```mermaid
sequenceDiagram
    participant User
    participant Host as alongside-notes.html
    participant Island as #pmHost (React island)
    participant API as OpenAI provider
    participant Bridge as alongside-bridge.js
    participant DB as alongside.db
    participant CLI as mmx / anysearch

    User->>Host: 选词/停顿/手动发送
    Host->>Host: 组装上下文（含 __alongsidePM.docToMarkdown()）
    Host->>API: chat/completions (流式)
    API-->>Host: delta chunks
    API->>Host: assistant(tool_calls) [edit_workspace, search_notes, ...]
    Host->>Island: __alongsideBN.batch / __alongsidePM.applyWorkspaceOps
    Island-->>Host: ok 或嵌入 block id 的错误
    Host->>API: tool(result)
    API-->>Host: assistant(final)
    alt 工具要图片 / 搜索 / 网页正文
        Host->>Bridge: POST /api/image 或 /api/search 或 /api/extract
        Bridge->>CLI: execFile mmx 或 python3 anysearch_cli.py
        CLI-->>Bridge: stdout / dataUrl
        Bridge-->>Host: JSON
    end
    Host->>Bridge: POST /api/messages (写入对话历史)
    Bridge->>DB: INSERT INTO messages
    Host->>Island: onTransaction 触发 saveAll → POST /api/notes
    Bridge->>DB: UPDATE notes (note_uid + version CAS)
```

This is the single loop that drives the whole app. The host owns the orchestration; the island owns the document; the bridge owns persistence and external CLIs; the API owns the model.

## Build pipeline and bundle ordering

`package.json` defines two build targets that are kept as separate IIFE bundles so the page can load them in any order they need (`package.json` lines 7-14):

- `npm run build:pm` (`src/entry-pm.js` → `alongside-pm.js`) is the React island: BlockNote + `alongsideSchema` + `__alongsidePM`/`__alongsideBN` + focus/anchor plugins. It is **async**-loaded by the host after the host's DOM is wired, because it depends on `BlockNoteView` and the BN CSS bundle being attached (`alongside-notes.html` lines 3844-3896).
- `npm run build:md` (`src/entry-md.js` → `alongside-md.js`) is the Markdown importer. The page needs `mdToNoteHTMLSafe` during startup to upgrade old localStorage archives before the editor island mounts, so this one is loaded **synchronously** via a classic `<script src="./alongside-md.js">` (`alongside-notes.html` line 16, `src/entry-md.js` lines 1-6). The entry imports from `src/bn/md-import.js` (the same source module the editor uses for `mdToBlocks`) and assigns the symbols to `window` so both consumers can read them — there is no duplicate implementation (`src/entry-md.js` lines 4-6).

The `build:pm` command uses `--asset-names=bn-assets/[name]-[hash]` so BlockNote's font files end up under `bn-assets/` with hashed names — these are exposed via the bridge's whitelist regex `/^\/bn-assets\/[A-Za-z0-9][A-Za-z0-9._-]*$/` (`package.json` line 9, `alongside-bridge.js` line 688). The `--alias:@blocknote/react/style.css=./src/bn/empty.css` swap removes BlockNote's default chrome so the host shell controls the visual surface (`package.json` line 9). Vendored `vendor/mermaid.min.js` (mermaid 11.17.2) is not produced by the build — the bridge exposes it under `/vendor/mermaid.min.js` so the page can render `diagram` blocks offline (`alongside-bridge.js` lines 14, 683).

The `npm test` chain (`build` → `node --test test/*.test.js` → `node docs/regression-2026-09.js` → `npm run test:audit` → `npm run test:ops`, `package.json` line 12) is the documented upgrade gate — 187 tests as of the latest audit pass (`README.md` lines 21, 153).

## State and lifecycle

### Bridge lifecycle

On boot the bridge creates `alongside.db` if missing, runs the migration block that adds `user` to `notes/messages/events` and the `note_uid` immutability trigger (`alongside-bridge.js` lines 67-186), loads-or-creates the token (lines 42-50), and starts `http.createServer` listening on `HOST:PORT` (lines 699-704). It does not run any background work — every persistence write is driven by an `/api/*` call from the page.

### Host lifecycle

On boot the host:

1. Loads its own config and envelope from `localStorage` (the `alongside.cfg`, `alongside.session`, `alongside.note`, etc. keys — schema 2 carries HTML+UID+session+version together, `README.md` lines 11-12).
2. Loads `alongside-md.js` synchronously so `mdToNoteHTMLSafe` is available for any legacy archive upgrade (`alongside-notes.html` line 16).
3. Wires the top bar, bubble, settings, chat scrollback, and pause-watch in native JS (`alongside-notes.html` lines 3830-3838).
4. Appends a `<script src="./alongside-pm.js">` to `document.head`; on its `onload` the host calls `window.__alongsidePM.createPMEditor(pmHost, editorSeed, {onTransaction, onReplaced})` (`alongside-notes.html` lines 3840-3896).
5. Calls `restoreHistory()` to replay the last 20 turns from `GET /api/messages?limit=500&turns=20&session=…` (`alongside-notes.html` lines 3899-3919).

Every editor transaction fires `onTransaction(tr, state)`; the host increments `state.workspaceRevision`, calls `__alongsidePM.ensurePMBlockIds(window.pmView)`, and if the transaction was not a tool-batch write, arms the pause-watch timer and calls `saveAll()` (`alongside-notes.html` lines 3861-3874). Save itself is a single-flight queue with `XHR`/`sendBeacon` fallback for unload (`alongside-notes.html` lines 1136-1161).

### Island lifecycle

The island's lifecycle is a generational remount keyed by `ctx.remountCounter` (bumped on every `setEditorHTML`); the host must `await __alongsidePM.settle()` after every replace before reading the document (`src/bn/island.jsx` lines 32-37, 257-267). Undo is gated to the current document — `editor.undo` is wrapped so that crossing a `setEditorHTML` boundary throws the operation away, and `undoBaseline` is recorded on every settle (`src/bn/island.jsx` lines 1137-1144). Anchors are no longer a command — they live as PM decorations inside the island and are toggled via Ctrl+click (`src/bn/island.jsx` lines 113-156, 180-212).

## Extension points

| Knob | Where | Effect |
|---|---|---|
| New editor method | `src/bn/island.jsx` `api` object (~line 548) + `docs/upgrade-policy.md` member list | Add to the `__alongsidePM` surface; must bump `contractVersion` |
| New block type | `src/bn/advanced-blocks.js` schema (~line 293) + `validate16BlockTypes` (~line 346) | Define a `createReactBlockSpec`; update both the schema and the validator; extend Slash menu if user-discoverable (`getAlongsideSlashMenuItems`, lines 305-340) |
| New AI Block Protocol tool | `src/bn/island.jsx` `__alongsideBN` (~line 560) | Mirror in `src/bn/ai-protocol.js` if the tool needs new projection logic; `batch` pre-flight must include the new op |
| New bridge route | `alongside-bridge.js` via `route(method, pathname, handler)` (line 349) | Handler receives `{ req, res, u, USER }`; for per-user data, filter by `USER`; `POST /api/users` and `GET /api/users` are owner-only and provide the only identity-creation surface |
| New static asset | `alongside-bridge.js` `publicFiles` map (lines 677-690) | Direct entries; `/images/<name>` and `/bn-assets/<name>` are regex-accepted with a strict character class |
| New external CLI | `alongside-bridge.js` near `webSearch`/`generateImage` (lines 241-279) | Use `execFile`; resolve with `err.message + (stderr ? " " + stderr.slice(0,300) : "")`; clamp inputs at the route layer |
| Markdown protocol vocabulary | `src/bn/md-import.js` + `src/bn/island.jsx` `normalizeToolMarkdown` / `extractCustomBlocks` (~lines 782-896) | Shared with `alongside-md.js`; do not fork the implementation (`src/entry-md.js` lines 4-6) |

## Configuration and operations

| Knob | Source | Default | Effect |
|---|---|---|---|
| `PORT` (CLI argv) | `process.argv[2]` | `8787` (`alongside-bridge.js` line 21) | Bridge listen port |
| `HOST` / `ALONGSIDE_HOST` | env | `0.0.0.0` (`alongside-bridge.js` line 22) | Bind host; `127.0.0.1` for loopback-only |
| `ALONGSIDE_TOKEN` | env | auto-create (lines 42-50) | Overrides `.alongside-token` |
| `ALONGSIDE_ALLOWED_ORIGINS` | env | empty (line 641) | Comma-separated extra CORS origins |
| `.alongside-token` | file | auto-created `0600` (lines 42-50, 699-704) | First-boot token store |
| `alongside.db` (WAL) | file | `__dirname/alongside.db` (line 24) | Notes/messages/events/users/state; gitignored |
| `memory.md` / `memory-<uid>.md` | file | absent until first write (lines 25-26) | Per-user cross-session memory; gitignored |
| `images/` | dir | absent until first upload (line 27) | Persisted uploaded/generated images; gitignored |
| Model URL/key/model | `localStorage` alongside.cfg | unset | Bridge remains useful without a model; editor and local features stay available (`README.md` lines 70-76) |

Boot logging prints the URL, the database path, and the access token (lines 700-703); first-run users paste the token into the page UI (`alongside-notes.html` lines 2299-2325); subsequent runs read it from `localStorage`. The page only attaches `X-Alongside-Token` to bridge paths — external model calls intentionally omit the header so they don't trigger CORS preflight (`alongside-notes.html` lines 2285-2286).

## Failure modes and invariants worth knowing

- **Strict static whitelist**: only `alongside-notes.html`, `alongside-pm.js`, `alongside-md.js`, `alongside-pm.css`, `vendor/mermaid.min.js` are first-class; `/images/<name>` and `/bn-assets/<name>` are accepted via regex; everything else returns `404` (`alongside-bridge.js` lines 677-690). `alongside.db`, `memory*.md`, `.alongside-token`, and the entire `src/` tree are unreachable over HTTP — the whitelist is the security boundary.
- **`note_uid` is immutable**: a `BEFORE UPDATE OF note_uid` trigger aborts any attempt to rewrite it; the save route enforces the regex `/^n-\d{8}-\d{6}-[a-f0-9]{8}$/` so a malformed UID never enters (`alongside-bridge.js` lines 173-176, 418, 454).
- **Note save uses version CAS**: `POST /api/notes` requires `expected_version` for any update; mismatched versions respond with the current row's `version` so the caller can retry (`alongside-bridge.js` lines 450-473).
- **Memory write is atomic**: tmp-file + `chmodSync(0o600)` + `renameSync` (`alongside-bridge.js` lines 372-375); a crash mid-write leaves the previous file intact.
- **Owner token is timing-safe**: `tokenEqual` wraps both sides in equal-length Buffers and uses `crypto.timingSafeEqual` (`alongside-bridge.js` lines 52-56).
- **Owner identity is reserved**: a secondary user named `owner` is refused at creation and silently refused at auth time (`alongside-bridge.js` lines 61-62, 547).
- **CORS never echoes arbitrary origins**: only same-origin, or origins in `EXTRA_ORIGINS`, get `Access-Control-Allow-Origin` echoed; `/api/*` from a disallowed origin returns `403` without an auth check (`alongside-bridge.js` lines 641-666).
- **`edit_workspace` is atomic per call**: any failure inside the 11 ops triggers `editor.replaceBlocks(editor.document, deepClone(snapshot))` and returns an error that embeds the first 12 block ids/text (`src/bn/island.jsx` lines 488-500).
- **Settle is mandatory after replace**: any code path that calls `setEditorHTML` and then reads the document must `await __alongsidePM.settle()` first (`alongside-notes.html` lines 1158-1161, `src/bn/island.jsx` line 267).
- **Undo is gated to the current document**: crossing a `setEditorHTML` boundary throws the undo away because `undoBaseline` is bumped on every settle (`src/bn/island.jsx` lines 1137-1144).
- **AI Block Protocol refuses type demotion on `update_block`** for `file/video/audio/toggleListItem`, because the projection layer has no constructor branch for those types and would silently drop the content (`src/bn/island.jsx` lines 648-652).
- **The `AIProtocolEngine` transaction module is FROZEN**: reachable through `__alongsideBN.createAIProtocolEngine` but not wired into the live editor; the freeze marker is at `src/bn/ai-protocol.js` lines 1117-1122, with the rationale in `docs/design-decisions.md` §11. The safety-net test file `test/ai-protocol.test.js` must stay green while the engine is offline.

## Component topology

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart TD
    subgraph Browser["Browser process"]
        Host["alongside-notes.html<br/>host shell (native JS)<br/>top bar, bubble, chat, tools<br/>apiFetch wrapper, pause-watch"]
        Island["alongside-pm.js<br/>React island inside #pmHost<br/>BlockNote 0.54.2 on tiptap v3 / PM<br/>alongsideSchema (16 block types)<br/>focusPlugin + anchorPlugin"]
        MD["alongside-md.js<br/>sync classic script<br/>mdToNoteHTMLSafe for legacy upgrade"]
        IslandContract["window.__alongsidePM (v2)<br/>+ window.__alongsideBN"]
        HostCfg["localStorage<br/>alongside.cfg, .session, .note, .bubblePos, ...<br/>model URL / key / model"]
    end

    subgraph Bridge["Node bridge process (Node 22.5+)"]
        HTTP["http.createServer<br/>CORS + token gate<br/>route() declarative registry"]
        DB["alongside.db (SQLite WAL)<br/>notes, messages, events<br/>users, state"]
        Mem["memory.md / memory-<user>.md<br/>(atomic write 0o600)"]
        Img["images/ (uploaded images)"]
        Tok[".alongside-token (0o600)"]
        CLI["mmx image generate<br/>python3 anysearch_cli.py"]
    end

    Host -->|"HTTP /api/*<br/>X-Alongside-Token"| HTTP
    Host -.->|"XHR / sendBeacon<br/>sync unload save"| HTTP
    Host -->|"calls __alongsidePM / __alongsideBN"| IslandContract
    IslandContract -->|"implemented by"| Island
    MD -->|"window globals<br/>mdToNoteHTMLSafe"| Host
    HTTP --> DB
    HTTP --> Mem
    HTTP --> Img
    HTTP --> CLI
    HTTP --> Tok

    ExternalAPI["OpenAI-compatible<br/>chat/completions"] -.->|"HTTPS from browser"| Host

    classDef browser fill:#f0fdfa,stroke:#99f6e4,color:#134e4a;
    classDef bridge fill:#fbf6ea,stroke:#dcc49b,color:#7a6a58;
    classDef ext fill:#f5f5f4,stroke:#a8a29e,color:#57534e;
    class Host,Island,MD,IslandContract,HostCfg browser;
    class HTTP,DB,Mem,Img,Tok,CLI bridge;
    class ExternalAPI ext;
```

The diagram above shows the two processes and the three contracts between them. The host never imports React; the island never imports Node; the bridge never imports the model. The only piece that crosses the process boundary is HTTP.

## Focused tests

`npm test` runs build → unit → base regression → audit-fix regression → ops-coverage regression (`package.json` line 12). The wiki references the components' dedicated pages for the test catalogue:

- Editor unit tests (`test/advanced-blocks.test.js`, `test/ai-protocol-projection.test.js`, `test/md-import.test.js`, `test/ai-protocol.test.js`) cover the island's block schema, projection layer, Markdown importer, and the frozen engine — see `/openwiki/architecture/editor-island.md` for details.
- Bridge regressions (`docs/regression-2026-09.js`, `docs/regression-audit-fixes.js`, `docs/regression-ops-coverage.js`) cover the multi-user isolation, CORS, save CAS, `/images`/`/bn-assets` whitelist, and `edit_workspace` op coverage — see `/openwiki/architecture/local-bridge.md` for details.
- Real-model scripts (`docs/bughunt-ai-5.js`, `docs/audit-*.js`) read configuration from `~/.config/alongside/test.env` or `ALONGSIDE_API_*` env vars (`README.md` lines 158-163).
- A Playwright-driven `agent-browser` smoke is the final acceptance layer (`README.md` line 171).

The pre-commit hook (`git config core.hooksPath scripts/githooks`, `README.md` line 157) runs `build` + unit tests in under 5 s; the full chain is reserved for CI.

## Cross-references

- Editor surface and `__alongsidePM`/`__alongsideBN` member list: `/openwiki/architecture/editor-island.md`.
- Bridge route catalogue, SQLite schema, multi-user isolation, image/search delegation: `/openwiki/architecture/local-bridge.md`.
- Process boundaries, static whitelist, and what runs where: `/openwiki/architecture/runtime-domains.md`.
- Contracts (`__alongsidePM`, `__alongsideBN`, `TOOL_REGISTRY`): `/openwiki/concepts/contracts.md`.
- Build steps, ports, tokens, env vars, pre-commit hook: `/openwiki/operations/build-and-run.md`.
