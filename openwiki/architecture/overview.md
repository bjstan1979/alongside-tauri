---
type: architecture
title: System Overview & Component Topology
description: Top-down picture of Alongside — a browser note app split into a native-JS host shell, a BlockNote/React editor island, and a Node bridge that persists notes/messages/note-revisions/agreements, hosts mmx image generation, and proxies AnySearch — and the three contracts that connect them.
tags: [architecture, overview, blocknote, react-island, node-bridge, contracts, security, build, components, mermaid-diagram, revision-ledger, microstate, doc-epoch]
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
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# System Overview

Alongside ships as **one user-facing product** that is internally three components in two processes. The browser loads a single `alongside-notes.html` shell that bootstraps a BlockNote editor island (`alongside-pm.js`) and then talks to a local Node bridge (`alongside-bridge.js`) over HTTP for persistence, image generation, web search, cross-session memory, per-note revision ledger, and the per-note writing-agreement store (`README.md` lines 52-65, `alongside-notes.html` lines 16-17, `alongside-bridge.js` lines 1-19). Two build entry points (`src/entry-pm.js` and `src/entry-md.js`) compile the editor and the Markdown importer into IIFE bundles that the page can `<script>`-load (`package.json` lines 7-14, `src/entry-pm.js` lines 1-3, `src/entry-md.js` lines 1-6).

The whole app is deliberately small: one HTML shell (~5,594 lines — top bar, settings, companion bubble `阿伴`, chat scrollback, pause-watch engine, eleven-tool wiring, `apiFetch` wrapper, revision browser dialog), one React island for the editor (`src/bn/island.jsx` plus `src/bn/advanced-blocks.js`, `src/bn/ai-protocol.js`, `src/bn/md-import.js`, `src/bn/revision-diff.js`), and one Node file (`alongside-bridge.js`, ~959 lines) that is both the static host and the API. There is no build step for the host shell and no server framework — `node:http` plus `node:sqlite` and two `execFile` calls to local CLIs (`alongside-bridge.js` lines 14-19, 263-348).

## The three components

### Browser host shell (`alongside-notes.html`)

The native-JS host owns everything outside the editor: top bar, settings panel, companion bubble `阿伴`, chat scrollback, pause-watch engine, the eleven-tool wiring (`edit_workspace`, `set_title`, `insert_image`, `save_note`, `new_note`, `search_notes`, `load_note`, `web_search`, `web_extract`, `update_memory`, plus the pull-side `read_workspace` / `note_history`), the `apiFetch` wrapper, the `BRIDGE_URL` derived from `location.protocol + "//" + location.host`, and the revision-browser dialog (`alongside-notes.html` lines 2675-2703, 2865-3311, 3075-3181, 4672-4730). It does not depend on React; React lives only inside `#pmHost` (`alongside-notes.html` lines 4543-5563, `README.md` lines 9-13). The bubble UI, settings modal, chat scrollback, and the revision-ledger history panel are all hand-rolled DOM/CSS.

The host's contract with the rest of the system has three seams:

1. **Editor contract** — `window.__alongsidePM` (v3, declared in `src/bn/island.jsx` lines 432-832 and 854) plus `window.__alongsideBN` (`src/bn/island.jsx` lines 865-1081). The host reads `__alongsidePM.contractVersion` and degrades gracefully — a missing or below-threshold version only logs a console warning, never hard-fails (`alongside-notes.html` lines 5504-5509).
2. **Bridge contract** — HTTP `POST/GET/DELETE` against `BRIDGE_URL + "/api/..."`, authenticated via `X-Alongside-Token` (or `?token=` for `sendBeacon`-style callers) and protected by a CORS allowlist (`alongside-notes.html` lines 3150-3169, `alongside-bridge.js` lines 56-68, 896-921).
3. **Model provider contract** — the host calls OpenAI-compatible `chat/completions` directly from the browser using a config stored in `localStorage`. The bridge never proxies model calls; it only stores messages and the `note_revisions` ledger rows (`alongside-bridge.js` lines 423-475, 619-659). The model's `edit_workspace` and friends operate on the editor island via `window.__alongsideBN` / `window.__alongsidePM` (in-browser), so any proxy through the bridge would just add latency.

### Editor island (`alongside-pm.js`, sources in `src/bn/`)

The editor is a React island mounted into `<div id="pmHost">` that the host appends to `.page` after its own DOM is wired (`alongside-notes.html` lines 5500-5563). It uses BlockNote 0.54.2 on tiptap v3 / ProseMirror, with React 19.3.0 (`package.json` lines 27-33), extends BlockNote with `alongsideSchema` (16 block types: `diagram`, `mindmap`, plus the 14 BN defaults — `paragraph`, `heading`, `bulletListItem`, `numberedListItem`, `checkListItem`, `codeBlock`, `quote`, `image`, `table`, `toggleListItem`, `audio`, `video`, `file`, `divider`, `src/bn/advanced-blocks.js` lines 415-419 / 468-496), and serves two windows: `window.__alongsidePM` (mount/lifecycle, title, formatting, positional anchors, batch `edit_workspace`, doc-to-Markdown / doc-to-HTML, focus / trailing, slash menu, snapshot helpers, `applyWorkspaceOps`) and `window.__alongsideBN` (AI Block Protocol tools: `get_blocks`, `insert_block`, `update_block`, `delete_block`, `move_block`, `transform_block`, `batch`, `blockToMarkdown`, `getSlashMenuItems`, projection helpers, and `createAIProtocolEngine` for the frozen engine). The frozen `AIProtocolEngine` reachable through `createAIProtocolEngine` is intentionally not wired into the editor — its tree/graph block shapes never matched the Mermaid-text `diagram` storage in the live document (`src/bn/ai-protocol.js` lines 1122-1127, `docs/design-decisions.md` §11).

The island ships two CSS resources: `alongside-pm.css` (the BlockNote build output, with a swappable `empty.css` for the BlockNote/react stylesheet so we don't ship the default chrome — see `package.json` line 9) and the editor's JS, bundled via `src/entry-pm.js` → `esbuild --format=iife --bundle --minify` (`src/entry-pm.js` lines 1-3, `package.json` line 9). The CSS swap is the one non-trivial build trick — it keeps BlockNote's React components available while letting the host shell control the visual surface.

### Node bridge (`alongside-bridge.js`)

The bridge is a single file (~959 lines) that runs Node ≥ 22.5's built-in `node:sqlite` (`alongside-bridge.js` lines 19, 73-250, `package.json` lines 24-26). It serves a strict static whitelist (`alongside-notes.html`, `alongside-pm.js`, `alongside-md.js`, `alongside-pm.css`, `vendor/mermaid.min.js`, plus `/images/<name>` and `/bn-assets/<name>` by regex — `alongside-bridge.js` lines 932-943), exposes the `/api/*` surface (memory, messages, session, notes, notes/get, notes/delete, notes/search, **note-revisions, note-revisions/get, note-revisions/restore, note-revisions/conversation, note-agreement, note-agreements**, users, logs, search, extract, image, upload_image — `alongside-bridge.js` lines 372-893), and shells out to two local CLIs: `mmx image generate` for image generation and `python3 ~/.agents/skills/anysearch/scripts/anysearch_cli.py` for `search` / `extract` (`alongside-bridge.js` lines 263-348).

The bridge owns seven persistent tables on disk in `alongside.db` (SQLite, WAL mode, `busy_timeout=3000`): `notes`, `messages`, `events`, `users`, `state`, `note_revisions` (with `blocks_json` for block-level binding, `source_message_id` and `restored_from` for round-trip context, `session` for chat-context joins), `memories` (per-user cross-session memory), and `note_agreements` (per-note writing agreement — `audience`, `intent`, `preserve`, `next_step` with its own `version` CAS) (`alongside-bridge.js` lines 73-152). The bridge also owns the `images/` directory (uploaded/generated images, served via the whitelist regex), and `.alongside-token` (auto-generated 16-byte hex token, written `0600` on first boot — `alongside-bridge.js` lines 39-54, 954-958). Database `alongside.db*` is gitignored; legacy `memory*.md` files are read on first boot only to migrate their contents into the `memories` table, after which they are renamed to `*.migrated` and never written again (`alongside-bridge.js` lines 232-250).

## Two-process topology

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart TD
    subgraph Browser["Browser process (single tab)"]
        Host["alongside-notes.html<br/>native-JS host shell<br/>top bar, bubble, chat, tools<br/>apiFetch wrapper, pause-watch<br/>microstate plus revision-ledger wiring"]
        Island["alongside-pm.js<br/>React island inside #pmHost<br/>BlockNote 0.54.2 on tiptap v3<br/>alongsideSchema 16 block types<br/>focusPlugin plus anchorPlugin plus editGuardPlugin"]
        MD["alongside-md.js<br/>sync classic script<br/>mdToNoteHTMLSafe for legacy upgrade"]
        Contracts["window.__alongsidePM v3 contractVersion 3<br/>plus window.__alongsideBN"]
        HostCfg["localStorage<br/>alongside.cfg, .session, .note, .bubblePos<br/>model URL, key, model, bridge token"]
    end

    subgraph Bridge["Node bridge process (Node 22.5 plus)"]
        HTTP["http.createServer<br/>CORS plus token gate<br/>route() declarative registry"]
        DB["alongside.db SQLite WAL<br/>notes plus messages plus events plus users plus state<br/>note_revisions plus blocks_json<br/>memories plus note_agreements"]
        Token[".alongside-token 0o600"]
        Img["images/ uploaded and generated"]
        LegacyMem["legacy memory.md and memory-user.md<br/>migrated into memories on first boot"]
        CLI["mmx image generate<br/>python3 anysearch_cli.py"]
    end

    Host -->|"HTTP /api/*<br/>X-Alongside-Token"| HTTP
    Host -.->|"XHR / sendBeacon<br/>sync unload save"| HTTP
    Host -->|"calls __alongsidePM and __alongsideBN"| Contracts
    Contracts -->|"implemented by"| Island
    MD -->|"window globals<br/>mdToNoteHTMLSafe"| Host
    HTTP --> DB
    HTTP --> Img
    HTTP --> CLI
    HTTP --> Token
    LegacyMem -.->|"one-shot migration only"| DB

    ExternalAPI["OpenAI-compatible<br/>chat or completions"] -.->|"HTTPS from browser"| Host

    classDef browserCls fill:#f0fdfa,stroke:#99f6e4,color:#134e4a;
    classDef bridgeCls fill:#fbf6ea,stroke:#dcc49b,color:#7a6a58;
    classDef extCls fill:#f5f5f4,stroke:#a8a29e,color:#57534e;
    class Host,Island,MD,Contracts,HostCfg browserCls;
    class HTTP,DB,Token,Img,LegacyMem,CLI bridgeCls;
    class ExternalAPI extCls;
```

The diagram above shows the two processes and the three contracts between them. The host never imports React; the island never imports Node; the bridge never imports the model. The only piece that crosses the process boundary is HTTP. The revision ledger (`note_revisions` + `blocks_json`) lives inside the bridge box but is read and written through both processes — the bridge owns storage, the host owns the `revisionSeq` / `agentReadSeq` / `unreadBlockEvents` microstate that drive the pull-side `read_workspace` and `note_history` tools. The legacy `memory*.md` files are dashed because they only feed the bridge during first-boot migration.

## Contracts between components

Three contracts cross the seams above. They are the only ways the three pieces collaborate.

### Editor contract: `window.__alongsidePM` (v3) + `window.__alongsideBN`

`__alongsidePM` is the lifecycle/formatting surface: `createPMEditor(host, seedHtml, {onTransaction, onReplaced})` synchronously stores the seed, calls `createRoot(host)`, and returns a `shell` that stands in for the old ProseMirror view as `window.pmView` (`src/bn/island.jsx` lines 432-446, 1269-1281); `setEditorHTML(html)` hard-remounts and bumps `ctx.remountCounter` for a fresh undo stack (`src/bn/island.jsx` lines 449-456); `settle()` awaits the seed/replace (`src/bn/island.jsx` line 459); title and read APIs (`getTitleText`, `setTitleText`, `pmCurrentParaText`, `docToMarkdown`, `docToHTML` — the last two split custom `diagram` / `mindmap` blocks out as `mermaid` fences / `<pre class="alongside-mermaid">` so their source survives round-trips, lines 460-579); selection / focus / trailing (`pmSelectionText`, `pmHasSelection`, `pmSetFocus`, `pmMoveCursorToEnd`, `pmFocusTrailing`, lines 580-661); `pmGetAnchors` and `pmGetAnchorsDetail` for anchor-aware tooling — the v3 detail variant returns `{id, text}` where text is the first 24 characters at the anchor position so the system prompt can quote what the user is pointing at (`src/bn/island.jsx` lines 609-628); `pmCalcImageAnchor` (`src/bn/island.jsx` lines 630-645); and `applyWorkspaceOps(view, ops)` for the eleven-op `edit_workspace` (replace / replace_range / replace_text / delete / insert_before / insert_after / move_before / move_after / prepend / append / replace_all) with full-document snapshot rollback on any failure (`src/bn/island.jsx` lines 672-789). The contract's full member list is canonicalized in `docs/upgrade-policy.md`, with the rule that any add/remove/semantics change must bump `api.contractVersion` (`src/bn/island.jsx` line 854: currently `= 3`, because v3 added `pmGetAnchorsDetail` and upgraded anchor semantics to position-level — badge lands at click position, not block end).

`__alongsideBN` is the AI Block Protocol surface: `get_blocks`, `insert_block`, `update_block`, `delete_block`, `move_block`, `transform_block`, `batch` (`src/bn/island.jsx` lines 926-1080). `batch` is the only "transactional" entry — it pre-flights every op, runs them through the per-op methods, and on any failure restores from the pre-batch snapshot via `editor.replaceBlocks(editor.document, restored)` (`src/bn/island.jsx` lines 1036-1080). The contract also exposes the projection helpers (`_protoBlock`, `_protoToBN`, `_applyPatch`), `protocol`, `toAIContext`, `createAIProtocolEngine`, `prepareNoteAppend` (for the host's "add this reply to note" path), and the slash-menu adapter `getSlashMenuItems(editor, query)` (`src/bn/island.jsx` lines 870-920, 1084-1095).

The host probes capabilities with `__alongsidePM.supports(name)` and degrades gracefully if a method is missing (`src/bn/island.jsx` line 855; `alongside-notes.html` lines 5504-5509).

### Bridge contract: `/api/*` over HTTP

All routes are declared through `route(method, pathname, handler)` with handlers receiving `ctx = { req, res, u, USER }` (`alongside-bridge.js` lines 372-420, 923-925). The `USER` parameter is the result of `authUser()` and is the only owner/secondary identity gate — every per-user query filters by `WHERE user=?` with the USER from auth (`alongside-bridge.js` lines 56-68, 197-211, 423-475). The route catalogue and their access control live at `alongside-bridge.js` lines 372-893. The static whitelist is the only path by which a request can read from disk without an auth header; anything outside it returns `404` (`alongside-bridge.js` lines 927-944).

The token model has two tiers: **owner** is the literal string `"owner"`, identified by matching the bytes in `.alongside-token` (or `ALONGSIDE_TOKEN`) via `crypto.timingSafeEqual` over equal-length Buffers (`alongside-bridge.js` lines 39-67); **secondary users** are rows in `users(token, name, created_at)` created through `POST /api/users` (owner-only, lines 797-813). The name `owner` is reserved at creation time (`alongside-bridge.js` line 802) and silently refused at auth time (line 67), so a secondary user can never inherit the primary's privileges.

In addition to the per-row CRUD, the bridge also owns the per-note **revision ledger** and **per-note writing agreement**:

- `POST /api/note-revisions` appends a snapshot row to `note_revisions`, atomically allocates `seq = last.seq + 1`, dedupes against the latest `content_md`, persists a block-level `blocks_json` blob (trimmed to 12KB; otherwise null), and prunes every note's ledger back to the last 500 entries (`alongside-bridge.js` lines 619-659).
- `GET /api/note-revisions` lists revisions for one note with `note_uid` + cursor (`before_seq` / `since_seq`) and optional `block_id` prefix filter (lines 661-675).
- `GET /api/note-revisions/get` returns one revision plus the previous snapshot and the chat context (full `turn_id` group + `before` / `after` neighbours from `messages`) (lines 677-707).
- `GET /api/note-revisions/conversation` is the dedicated history-browser endpoint: it pages the full conversation linked to a revision via `source_message_id` (preferred) or `turn_id` fallback, with `direction=turn|before|after` and a `cursor` (lines 708-748).
- `POST /api/note-revisions/restore` writes a new user revision that reverts the note to a target snapshot, in one `BEGIN IMMEDIATE` transaction with its own `expected_version` CAS against the live note (lines 750-772).
- `GET /api/note-agreement` / `POST /api/note-agreement` store per-note writing commitments (`audience`, `intent`, `preserve`, `next_step`) with an independent `version` CAS so different windows cannot silently overwrite each other (lines 581-616). The host's `note_history` tool consumes the revision-ledger surface directly (`alongside-notes.html` lines 3664-3761).

### Model provider contract

The host calls OpenAI-compatible `chat/completions` directly from the browser using the URL / api-key / model stored in `localStorage`. The bridge never proxies model calls — it only stores the resulting messages in `messages` and the request-id-linked revisions in `note_revisions` (`alongside-bridge.js` lines 423-475, 619-659). This split is intentional: the model's `edit_workspace` and friends operate on the editor island via `window.__alongsideBN` / `window.__alongsidePM` (in-browser), so any proxy through the bridge would just add latency. The proactive observation engine in the host also calls `chat/completions` directly for its read-only observation pass (`alongside-notes.html` lines 1522-1551).

## Data flow on a typical turn

```mermaid
sequenceDiagram
    participant User
    participant Host as alongside-notes.html
    participant Island as #pmHost React island
    participant API as OpenAI provider
    participant Bridge as alongside-bridge.js
    participant DB as alongside.db

    User->>Host: select words, pause, or manual send
    Host->>Host: build system prompt plus microstate N and M
    Host->>API: chat or completions (streamed)
    API-->>Host: delta chunks
    API->>Host: assistant(tool_calls) edit_workspace, read_workspace, note_history
    Host->>Island: __alongsideBN.batch and __alongsidePM.applyWorkspaceOps
    Island-->>Host: ok or error embedded with block ids
    Host->>API: tool(result)
    API-->>Host: assistant(final)
    alt tool needs image, search, or page extract
        Host->>Bridge: POST /api/image or /api/search or /api/extract
        Bridge-->>Host: JSON dataUrl or raw
    end
    Host->>Bridge: POST /api/messages (writes chat history)
    Bridge->>DB: INSERT INTO messages
    Host->>Bridge: POST /api/note-revisions (revision ledger)
    Bridge->>DB: INSERT INTO note_revisions seq plus blocks_json
    Host->>Island: onTransaction fires saveAll to POST /api/notes
    Bridge->>DB: UPDATE notes note_uid plus version CAS
```

This is the single loop that drives the whole app. The host owns the orchestration (system prompt, microstate, request-id binding, proposal-mode gating); the island owns the document (block identity, edit-guard, anchors); the bridge owns persistence, the revision ledger, and external CLIs; the API owns the model.

## Build pipeline and bundle ordering

`package.json` defines two build targets that are kept as separate IIFE bundles so the page can load them in any order they need (`package.json` lines 7-14):

- `npm run build:pm` (`src/entry-pm.js` → `alongside-pm.js`) is the React island: BlockNote + `alongsideSchema` + `__alongsidePM` / `__alongsideBN` + focus / anchor / edit-guard plugins + projection. It is **async**-loaded by the host (which appends a `<script src="./alongside-pm.js">` to `document.head` and waits for `onload`) because it depends on `BlockNoteView` and the BN CSS bundle being attached (`alongside-notes.html` lines 5500-5563).
- `npm run build:md` (`src/entry-md.js` → `alongside-md.js`) is the Markdown importer. The page needs `mdToNoteHTMLSafe` (and friends — `escT`, `artWrap`, `inlineMD`, `mdToNoteHTML`, plus `diffRevisionText` for the history browser) during startup to upgrade old localStorage archives before the editor island mounts, so this one is loaded **synchronously** via a classic `<script src="./alongside-md.js">` at `alongside-notes.html` line 18. The entry imports from `src/bn/md-import.js` and `src/bn/revision-diff.js` and assigns the symbols to `window` so both consumers can read them — there is no duplicate implementation (`src/entry-md.js` lines 1-6).

The `build:pm` command uses `--asset-names=bn-assets/[name]-[hash]` so BlockNote's font files end up under `bn-assets/` with hashed names — these are exposed via the bridge's whitelist regex `/^\/bn-assets\/[A-Za-z0-9][A-Za-z0-9._-]*$/` (`package.json` line 9, `alongside-bridge.js` line 943). The `--alias:@blocknote/react/style.css=./src/bn/empty.css` swap removes BlockNote's default chrome so the host shell controls the visual surface (`package.json` line 9). Vendored `vendor/mermaid.min.js` (mermaid 11.17.2) is not produced by the build — the bridge exposes it under `/vendor/mermaid.min.js` so the page can render `diagram` blocks offline (`alongside-bridge.js` line 938, `vendor/README.md`).

The `npm test` chain (`package.json` line 12) is the documented upgrade gate — 385 tests as of the latest acceptance pass (85 unit + 25 base regression + 64 audit-fix regression + 62 ops-coverage regression + 9 tool-context + 28 companion + 20 chat-controls + 34 reply-actions + 42 modes + 16 history-API, plus the history-UI and diagram-UI suites, plus optional real-model companion acceptance — `README.md` lines 33 and 171). The full chain in order is:

```
npm run build
  → npm run test:unit (node --test test/*.test.js)
  → node docs/regression-2026-09.js
  → npm run test:audit (docs/regression-audit-fixes.js)
  → npm run test:ops (docs/regression-ops-coverage.js)
  → npm run test:toolctx (docs/regression-tool-continuation.js)
  → npm run test:companion (docs/regression-companion.js)
  → npm run test:controls (docs/regression-chat-controls.js)
  → npm run test:replies (docs/regression-reply-actions.js)
  → npm run test:modes (docs/regression-companion-modes.js)
  → npm run test:history-api (docs/regression-history-api.js)
  → npm run test:history-ui (docs/regression-history-ui.js)
  → npm run test:diagrams (docs/regression-diagrams.js)
```

## State and lifecycle

### Bridge lifecycle

On boot the bridge creates `alongside.db` if missing, creates all seven tables (`messages`, `events`, `state`, `notes`, `note_revisions`, `memories`, `note_agreements`), runs the migration block that adds `turn_id` / `request_id` / `tool_call_id` / `tool_name` / `tool_calls_json` / `status` to `messages`, `version` to `notes`, `note_uid` to `notes` (plus the `note_uid` backfill for legacy rows, the duplicate-UID renumbering pass, and the `notes_note_uid_immutable` trigger), adds `user` columns to `notes` / `messages` / `events` and backfills legacy rows to `owner`, migrates any `memory*.md` files into the `memories` table (renaming the originals to `*.migrated`), and creates the `cur_session_<user>` / `cur_note_uid_<user>` state keys (`alongside-bridge.js` lines 73-250). It loads-or-creates the token (lines 39-54), then starts `http.createServer` listening on `HOST:PORT` (lines 954-958). It does not run any background work — every persistence write is driven by an `/api/*` call from the page.

### Host lifecycle

On boot the host:

1. Loads its own config and envelope from `localStorage` (the `alongside.cfg`, `alongside.session`, `alongside.note`, `alongside_bridge_token`, etc. keys — schema 2 carries HTML + UID + session + version together).
2. Loads `alongside-md.js` synchronously so `mdToNoteHTMLSafe` is available for any legacy archive upgrade (`alongside-notes.html` line 18).
3. Wires the top bar, bubble, settings, chat scrollback, pause-watch, and revision browser in native JS.
4. Appends a `<script src="./alongside-pm.js">` to `document.head`; on its `onload` the host reads `window.__alongsidePM.contractVersion` (logs only, never a hard failure), then calls `window.__alongsidePM.createPMEditor(pmHost, editorSeed, {onTransaction, onReplaced})` (`alongside-notes.html` lines 5500-5563).
5. Calls `restoreHistory()` to replay the last 8 turns from `GET /api/messages?limit=500&turns=8&session=…` (`alongside-notes.html` lines 4013-4072, 5564-5586).
6. After the editor settles it pulls the current revision seq (`refreshRevisionSeq`, see microstate below) and refreshes microstate N / M so the first system prompt knows what to tell the model.

Every editor transaction fires `onTransaction(tr, state)`; the host increments `state.workspaceRevision` and `state.docEpoch`, calls `__alongsidePM.ensurePMBlockIds(window.pmView)`, and if the transaction was not a tool-batch write, arms the pause-watch timer, calls `saveAll()`, and (for non-remote non-tool transactions) writes a `user` revision via `onPossibleUserEdit()` (`alongside-notes.html` lines 5521-5541). Save itself is a single-flight queue with `XHR` / `sendBeacon` fallback for unload (`alongside-notes.html` lines 1219-1224).

### Island lifecycle

The island's lifecycle is a generational remount keyed by `ctx.remountCounter` (bumped on every `setEditorHTML`); the host must `await __alongsidePM.settle()` after every replace before reading the document (`src/bn/island.jsx` lines 16-29, 449-459). Undo is gated to the current document — `editor.undo` is wrapped so that crossing a `setEditorHTML` boundary throws the operation away, and `undoBaseline` is recorded on every settle (`src/bn/island.jsx` lines 32-51, 1458-1466). Anchors are no longer a command — they live as PM decorations inside the island, are toggled via Ctrl+click, and re-clicking an anchored position clears that anchor (v3 semantics: the anchor is positional, not block-level, so clicking near a previously-anchored position clears it even inside the same block) (`src/bn/island.jsx` lines 161-271, 387-394).

The proposal-mode **edit-guard** (`alongsideEditGuard` plugin, `src/bn/island.jsx` lines 118-159, 835-851) is a third PM plugin the host can arm via `window.__alongsideEditGuard.active = true` plus an `allowedIds` set; PM `filterTransaction` then silently drops any document-changing transaction that touches blocks outside `allowedIds`. This is what makes "user can still edit during a pending AI proposal, but typing outside the affected blocks is rejected" possible.

### Microstate, revision ledger, docEpoch, and pull-side tools

The v3 system uses a **pull** model instead of pushing the full document into every system prompt (`docs/note-lifecycle-design.md` §3.2, `alongside-notes.html` lines 3957-4010). The host tracks these scalars in `state` (`alongside-notes.html` lines 1389-1394):

- `state.docEpoch` — increments on every `setEditorHTML`; carried in every persisted `messages.meta` so that tool results from older epochs (where block ids no longer match the live document) can be neutralized at context-build time, replacing any embedded block-index listing with an explicit "stale — block ids no longer valid" marker (`alongside-notes.html` lines 4042-4050).
- `state.revisionSeq` (N) — the current `note_revisions.seq` for the loaded note; refreshed after the editor settles.
- `state.agentReadSeq` (M) — the `seq` the model was at the last time it called `read_workspace`; persisted to `localStorage` per (noteUid, session).
- `state.unreadBlockEvents` — a small list of `{seq, id, type, act, origin}` items pushed when a revision is committed and the host decides they are still unread.

When `N > M` the system prompt says "self-read since last read", and the model's standing rule (line 3411) is *always call `read_workspace` before touching or quoting the document*. Two read-only AI tools surface the bridge's revision ledger:

- `read_workspace` (`alongside-notes.html` lines 3653-3663) returns the full `workspaceSnapshotText()` — every block annotated with `[block id=… index=…]` and optional `anchor1` / `anchor2` marks (`alongside-notes.html` lines 3926-3956); it also stamps `state.agentReadSeq` to N.
- `note_history` (`alongside-notes.html` lines 3664-3761) consumes `/api/note-revisions` directly. It supports three actions: `list` (capped + block-summary), `detail` (single revision + prev version + chat turn + neighbours via `/api/note-revisions/get`), and `block` (every revision a given block-id prefix appeared in, with `改 / 增 / 删` slices).

This pull model is what makes "stale id from a previous turn" impossible: the schema-2 envelope carries the authoritative `noteUid`, the system prompt always names the current `docEpoch` and `revision_seq`, and any `edit_workspace` block id must have come from a recent `read_workspace` snapshot. Old-epoch tool results have their embedded block indexes replaced with an explicit stale marker before they reach the model.

## Extension points

| Knob | Where | Effect |
|---|---|---|
| New editor method | `src/bn/island.jsx` `api` object (lines 432-832) + `docs/upgrade-policy.md` member list | Add to the `__alongsidePM` surface; must bump `contractVersion` (`src/bn/island.jsx` line 854) |
| New block type | `src/bn/advanced-blocks.js` schema (lines 415-419) + `validate16BlockTypes` (lines 468-496) | Define a `createReactBlockSpec`; update both the schema and the validator; extend Slash menu if user-discoverable (`getAlongsideSlashMenuItems`) |
| New AI Block Protocol tool | `src/bn/island.jsx` `__alongsideBN` (lines 865-1081) | Mirror in `src/bn/ai-protocol.js` if the tool needs new projection logic; `batch` pre-flight must include the new op |
| New bridge route | `alongside-bridge.js` via `route(method, pathname, handler)` (lines 372-420) | Handler receives `{ req, res, u, USER }`; for per-user data, filter by `USER`; `POST /api/users` and `GET /api/users` are owner-only and provide the only identity-creation surface |
| New revision-ledger consumer | `alongside-bridge.js` near `/api/note-revisions` handlers (lines 619-772) | Append to the `note_revisions` table via the atomic-seq path; respect the `note_uid` regex `^n-\d{8}-\d{6}-[a-f0-9]{8}$` (line 480) so the `notes_note_uid_immutable` trigger stays consistent |
| New static asset | `alongside-bridge.js` `publicFiles` map (lines 932-943) | Direct entries; `/images/<name>` and `/bn-assets/<name>` are regex-accepted with a strict character class |
| New external CLI | `alongside-bridge.js` near `webSearch` / `generateImage` (lines 263-348) | Use `execFile`; resolve with `err.message + (stderr ? " " + stderr.slice(0,300) : "")`; clamp inputs at the route layer |
| Markdown protocol vocabulary | `src/bn/md-import.js` + `src/bn/island.jsx` `normalizeToolMarkdown` / `extractCustomBlocks` / `mindmapLinesToMermaid` (lines 1101-1215) | Shared with `alongside-md.js`; do not fork the implementation (`src/entry-md.js` lines 1-6) |

## Configuration and operations

| Knob | Source | Default | Effect |
|---|---|---|---|
| `PORT` (CLI argv) | `process.argv[2]` | `8787` (`alongside-bridge.js` line 21) | Bridge listen port |
| `HOST` / `ALONGSIDE_HOST` | env | `0.0.0.0` (`alongside-bridge.js` line 22) | Bind host; `127.0.0.1` for loopback-only |
| `ALONGSIDE_TOKEN` | env | auto-create (lines 39-54) | Overrides `.alongside-token` |
| `ALONGSIDE_ALLOWED_ORIGINS` | env | empty (lines 896-897) | Comma-separated extra CORS origins |
| `.alongside-token` | file | auto-created `0600` (lines 39-54, 954-958) | First-boot token store |
| `alongside.db` (WAL) | file | `__dirname/alongside.db` (line 24) | All seven tables + `busy_timeout=3000`; gitignored |
| `memory.md` / `memory-<uid>.md` | file | absent (legacy only) | First-boot migration source; renamed `*.migrated` after import; gitignored |
| `images/` | dir | absent until first upload (line 25) | Persisted uploaded / generated images; gitignored |
| Model URL / key / model | `localStorage` alongside.cfg | unset | Bridge remains useful without a model; editor and local features stay available |

Boot logging prints the URL, the database path, and the access token (`alongside-bridge.js` lines 954-958); first-run users paste the token into the page UI; subsequent runs read it from `localStorage`. The page only attaches `X-Alongside-Token` to bridge paths — external model calls intentionally omit the header so they don't trigger CORS preflight (`alongside-notes.html` lines 3161-3162).

## Failure modes and invariants worth knowing

- **Strict static whitelist** (`alongside-bridge.js` lines 927-944): only `alongside-notes.html`, `alongside-pm.js`, `alongside-md.js`, `alongside-pm.css`, `vendor/mermaid.min.js` are first-class; `/images/<name>` and `/bn-assets/<name>` are accepted via regex with the strict class `[A-Za-z0-9][A-Za-z0-9._-]*`. Everything else returns `404`. `alongside.db`, `memory*.md`, `.alongside-token`, and the entire `src/` tree are unreachable over HTTP — the whitelist is the security boundary.
- **`note_uid` is immutable** (`alongside-bridge.js` lines 218-222): a `BEFORE UPDATE OF note_uid` trigger aborts any attempt to rewrite it. The save route enforces the regex `/^n-\d{8}-\d{6}-[a-f0-9]{8}$/` so a malformed UID never enters (lines 480, 516-517).
- **Note save uses version CAS** (`alongside-bridge.js` lines 526-535): `POST /api/notes` requires `expected_version` for any update; mismatched versions respond with the current row's `version` so the caller can retry.
- **Memory writes are atomic via SQLite** (`alongside-bridge.js` lines 427-440): `INSERT … ON CONFLICT(user) DO UPDATE` against the `memories` table; an `expected_content` field returns `409` with the current content on mismatch. Reads and writes are both capped at 256 KB.
- **Note-agreement save uses independent version CAS** (`alongside-bridge.js` lines 594-615): `POST /api/note-agreement` requires `expected_version` and rejects with the live row on mismatch; each accepted change increments the agreement's own `version`. Field lengths are capped at 600 characters.
- **Owner token is timing-safe** (`alongside-bridge.js` lines 56-67): `tokenEqual` wraps both sides in equal-length Buffers and uses `crypto.timingSafeEqual`.
- **Owner identity is reserved** (`alongside-bridge.js` lines 67, 802): a secondary user named `owner` is refused at creation and silently refused at auth time.
- **CORS never echoes arbitrary origins** (`alongside-bridge.js` lines 902-918): only same-origin, or origins in `EXTRA_ORIGINS`, get `Access-Control-Allow-Origin` echoed; `/api/*` from a disallowed origin returns `403` without an auth check.
- **`edit_workspace` is atomic per call** (`src/bn/island.jsx` lines 672-789): any failure inside the eleven ops triggers `editor.replaceBlocks(editor.document, deepClone(snapshot))` and returns an error that embeds the first 12 block ids / opening text so the model can retry within the same turn.
- **`__alongsideBN.batch` is atomic** (`src/bn/island.jsx` lines 1036-1080): pre-flight validates every op, and any single failure triggers `editor.replaceBlocks(editor.document, snapshot)` to roll back the document.
- **Settle is mandatory after replace** (`alongside-notes.html` line 5514-5518; `src/bn/island.jsx` line 459): any code path that calls `setEditorHTML` and then reads the document must `await __alongsidePM.settle()` first.
- **Undo is gated to the current document** (`src/bn/island.jsx` lines 32-51, 1458-1466): crossing a `setEditorHTML` boundary throws the undo away because `undoBaseline` is bumped on every settle.
- **AI Block Protocol refuses type demotion on `update_block`** (`src/bn/island.jsx` lines 969-971): if the patch would change `b.type` AND the original type is not in the `patchable` allowlist (`paragraph`, `heading`, `quote`, `checkListItem`, `bulletListItem`, `numberedListItem`, `codeBlock`, `diagram`, `mindmap`, `image`, `table`), the change is rejected — the projection has no constructor branch for `file` / `video` / `audio` / `divider` / `toggleListItem` and would silently drop their content.
- **The `AIProtocolEngine` transaction module is FROZEN** (`src/bn/ai-protocol.js` lines 1122-1127): reachable through `__alongsideBN.createAIProtocolEngine` but not wired into the live editor. The freeze marker carries the rationale in `docs/design-decisions.md` §11; the safety-net test file `test/ai-protocol.test.js` must stay green while the engine is offline.
- **Revision-ledger writes dedupe and prune** (`alongside-bridge.js` lines 627-656): `POST /api/note-revisions` skips a row if its `content_md` equals the latest row's (so system replaces and idle writes never spam the log), and every note's ledger is pruned to the last 500 entries on each insert. Cascade delete (`DELETE /api/notes`) removes the ledger and the agreement with the note (`alongside-bridge.js` lines 292-295).
- **Stale block ids from old sessions are inert**: `state.docEpoch` increments on every `setEditorHTML`; tool results from a prior epoch get their embedded block indexes replaced with an explicit "stale" marker at context-build time, and the system prompt declares "any id outside `read_workspace` is void" (`alongside-notes.html` lines 4042-4050, 3986-3990).

## Focused tests

`npm test` runs `build` → `node --test test/*.test.js` (`test:unit`) → `node docs/regression-2026-09.js` → `npm run test:audit` → `npm run test:ops` → `npm run test:toolctx` → `npm run test:companion` → `npm run test:controls` → `npm run test:replies` → `npm run test:modes` → `npm run test:history-api` → `npm run test:history-ui` → `npm run test:diagrams` (`package.json` line 12). The wiki references the components' dedicated pages for the test catalogue:

- Editor unit tests (`test/advanced-blocks.test.js`, `test/ai-protocol-projection.test.js`, `test/md-import.test.js`, `test/ai-protocol.test.js`) cover the island's block schema, projection layer, Markdown importer, and the frozen engine — see `/openwiki/architecture/editor-island.md` for details.
- Bridge regressions (`docs/regression-2026-09.js`, `docs/regression-audit-fixes.js`, `docs/regression-ops-coverage.js`, `docs/regression-history-api.js`, `docs/regression-history-ui.js`, `docs/regression-tool-continuation.js`) cover multi-user isolation, CORS, save CAS, the `notes_note_uid_immutable` trigger, `/images` / `/bn-assets` whitelist, the full `edit_workspace` op coverage, the revision-ledger dedupe-and-prune, the conversation/history-browser paged endpoint, and the per-note agreement CAS — see `/openwiki/architecture/local-bridge.md` for details.
- Companion / chat-control / reply-action / mode regressions (`docs/regression-companion.js`, `docs/regression-chat-controls.js`, `docs/regression-reply-actions.js`, `docs/regression-companion-modes.js`) cover the host-only logic (system-prompt assembly, microstate freshness, stop/proactive/observation, undo, persona, block-id staleness) — see `/openwiki/architecture/editor-island.md` and `/openwiki/workflows/ai-tool-roundtrip.md` for details.
- Diagram regressions (`docs/regression-diagrams.js`) cover the Mermaid + mindmap presentation layer (theme switching, layout, source view, export, mobile).
- Real-model scripts (`docs/bughunt-ai-5.js`, `docs/audit-*.js`, `npm run test:companion` with `ALONGSIDE_REAL_COMPANION=1`) read configuration from `~/.config/alongside/test.env` or `ALONGSIDE_API_*` env vars (`README.md` lines 180-184).
- A Playwright-driven `agent-browser` smoke is the final acceptance layer (`README.md` line 184).

The pre-commit hook (`git config core.hooksPath scripts/githooks`) runs `build` + unit tests in well under 5 seconds; the full chain is reserved for CI (`README.md` line 178).

## Cross-references

- Editor surface and `__alongsidePM` / `__alongsideBN` member list: `/openwiki/architecture/editor-island.md`.
- Bridge route catalogue, SQLite schema (incl. `note_revisions`, `memories`, `note_agreements`), multi-user isolation, image / search delegation: `/openwiki/architecture/local-bridge.md`.
- Process boundaries, static whitelist, and what runs where: `/openwiki/architecture/runtime-domains.md`.
- Contracts (`__alongsidePM`, `__alongsideBN`, `TOOL_REGISTRY`): `/openwiki/concepts/contracts.md`.
- Build steps, ports, tokens, env vars, pre-commit hook: `/openwiki/operations/build-and-run.md`.
- Per-note revision ledger design (`note_revisions`, `blocks_json`, microstate, pull-side tools, docEpoch): `/openwiki/workflows/ai-tool-roundtrip.md` and `docs/note-lifecycle-design.md`.
