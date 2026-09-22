---
type: navigation
title: Quickstart — Repo Map & How to Read This Wiki
description: A five-minute orientation for coding agents — what kind of system Alongside is, where to start reading source, which wiki page answers which question, and which run/test commands actually exercise the system.
tags: [quickstart, navigation, repo-map, reading-order, overview, mermaid-diagram]
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-1fd26a428007e120f6a1d154
    resource: repo://alongside-core.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-7cb52088178fd8f8a0cd0be7
    resource: repo://docs/upgrade-policy.md
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# Quickstart: Repo Map & How to Read This Wiki

Alongside is a **single-user note-taking app with a companion AI**. It is small, intentionally so — one HTML file (~5,800 lines), one Node bridge (~1,020 lines), one shared persistence contract (~77 lines, loaded by both sides), one React island (`src/bn/island.jsx` ~63 KB plus two siblings), one Markdown parser (`src/bn/md-import.js`), and a test surface that totals **385 automated checks** (`README.md` line 33; `package.json` line 12). The product is delivered as a static HTML page that talks to a local Node bridge over HTTP; both pieces run on the user's own machine.

This page is the entry point. It tells a coding agent:

1. What kind of system this is, and the **three components in two processes** that make it up.
2. Which wiki page to open for which kind of question.
3. How the source tree is organised, so a one-line `grep` answers "where does this live?".
4. Which `npm` script actually exercises which behavior.
5. The few hard invariants that govern any safe change.

## The system in one diagram

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart LR
  User["User (browser tab)"]
  subgraph Browser["Browser process"]
    direction TB
    Host["alongside-notes.html<br/>native JS host shell<br/>bubble, chat, pause-watch,<br/>14 tool handlers, localStorage"]
    Core["alongside-core.js (sync script)<br/>shared persistence contract<br/>window.AlongsideCore.document<br/>DocumentCodec.encode/equal"]
    Island["React editor island<br/>alongside-pm.js (esbuild IIFE)<br/>BlockNote 0.54.2 plus tiptap v3<br/>window.__alongsidePM v3<br/>window.__alongsideBN"]
    Importer["alongside-md.js (esbuild IIFE)<br/>sync classic script<br/>window.mdToNoteHTMLSafe"]
    Host -- "createPMEditor" --> Island
    Host -- "script tag md.js" --> Importer
    Host -- "script tag core.js" --> Core
  end
  subgraph Node["Node process"]
    direction TB
    Bridge["alongside-bridge.js<br/>node:http plus node:sqlite<br/>SQLite WAL<br/>mmx plus anysearch subprocess<br/>optional alongside-antigravity.js"]
    DB[("alongside.db<br/>notes/messages/events<br/>users/note_revisions<br/>note_agreements/memories")]
    Mem[(".alongside-token (0o600)<br/>.alongside-antigravity.json<br/>images/ directory")]
    Bridge --- DB
    Bridge --- Mem
  end
  subgraph External["External (model provider)"]
    Model["OpenAI-compatible<br/>chat completions<br/>URL plus key in localStorage<br/>or Google Antigravity via OAuth"]
  end
  User --> Host
  Host -- "POST /api/*<br/>X-Alongside-Token header" --> Bridge
  Host -- "POST chat/completions<br/>HTTPS, no bridge token" --> Model
  Model -- "tool_calls stream" --> Host
  Bridge -- "execFile mmx or anysearch_cli" --> Node
  Island -- "docToMarkdown and applyWorkspaceOps" --> Host
```

Caption: two processes (browser + Node), four runtime domains (native-JS host, React editor island, shared persistence contract, Node bridge), three cross-domain contracts (`__alongsidePM` v3 plus `__alongsideBN` in-browser, `/api/*` over HTTP, OpenAI-compatible `chat/completions` directly from the browser).

## Where each thing lives

The repository is laid out so that a single grep finds the relevant source. The build artifacts (`alongside-pm.js`, `alongside-pm.css`, `alongside-md.js`) live at the repo root and are generated; do not edit them by hand. `alongside-core.js` is a *plain copy* of `src/bn/core/alongside-core.js` (UMD; both browser `<script>` and Node `require()` load the same source — it is the persistence contract shared across the two processes, see `alongside-core.js` lines 1-6 and the `<script src="./alongside-core.js">` at `alongside-notes.html` line 20).

| Area | Files | Why it matters |
|---|---|---|
| Host shell | `alongside-notes.html` | One file: top bar, settings, bubble (`阿伴`), chat, pause-watch, 14 tool handlers (`TOOL_REGISTRY` at `alongside-notes.html` lines 3555-4028), localStorage. The only file the user normally opens. |
| Shared persistence contract | `alongside-core.js` | UMD module exporting `document()` validation, `encode()`, `equal()`; loaded by both browser (line 20) and bridge (`require('./alongside-core.js')` at `alongside-bridge.js` line 12). Schemas `alongside-blocknote` documents persisted via `DocumentCodec.encode(content_json)` in `POST /api/notes`. |
| React island | `src/entry-pm.js`, `src/bn/island.jsx`, `src/bn/advanced-blocks.js`, `src/bn/ai-protocol.js`, `src/bn/ui-overrides.css`, `src/bn/empty.css` | The editor. BlockNote 0.54.2 on tiptap v3 / ProseMirror. Exports `window.__alongsidePM` (contract v3) and `window.__alongsideBN` (AI Block Protocol). |
| Markdown parser | `src/entry-md.js`, `src/bn/md-import.js` | Single source for `mdToNoteHTMLSafe` (file loader), `inlineMD`, `escT`, `artWrap`. Bundled twice — once sync (so legacy archives upgrade before the editor mounts), once into the editor island. |
| Bridge | `alongside-bridge.js` | Static host, `/api/*`, SQLite WAL, mmx + anysearch subprocess wrappers, token bootstrap. No framework. |
| Optional provider adapter | `alongside-antigravity.js` | Google OAuth + Gemini proxy; exposes `/api/antigravity/{status,login,complete,logout,models,chat/completions}` (`alongside-bridge.js` lines 430-466). Enable by setting `c.provider='antigravity'` in `alongside.cfg`. |
| Tests | `test/*.test.js`, `docs/_tb.js`, `docs/regression-2026-09.js`, `docs/regression-audit-fixes.js`, `docs/regression-ops-coverage.js`, `docs/regression-tool-continuation.js`, `docs/regression-companion.js`, `docs/regression-chat-controls.js`, `docs/regression-reply-actions.js`, `docs/regression-companion-modes.js`, `docs/regression-history-api.js`, `docs/regression-history-ui.js`, `docs/regression-diagrams.js`, `docs/regression-data-integrity.js`, `docs/regression-persistence.js` | Layered surface: pure unit tests, full regression, audit fixes, ops coverage, tool context, companion, chat controls, reply actions, companion modes, history API/UI, diagrams, data integrity, persistence. |
| Documentation | `docs/design-decisions.md`, `docs/code-audit-current.md`, `docs/code-review-2026-09.md`, `docs/repair-acceptance-current.md`, `docs/upgrade-policy.md`, `docs/block_design.md`, `docs/workspace-edit-architecture.md`, `docs/context-integrity.md`, `docs/structured-persistence.md`, `docs/diagram-theme.md`, `docs/companion-modes.md`, `docs/history-browser.md`, `docs/product-direction.md`, `docs/note-lifecycle-design.md` | Decisions, audit trail, the contract-version upgrade policy, and the AI Block Protocol design. |
| Vendor | `vendor/mermaid.min.js` (11.17.2) | Mermaid, vendored so diagram blocks render offline. |
| Build output | `alongside-pm.js`, `alongside-pm.css`, `alongside-md.js`, `bn-assets/*` | Generated by `npm run build`. Never hand-edit. |

## Question → page routing

The wiki has **28 pages** grouped into six folders plus this navigation entry. The table below maps the kind of question you would ask to the single page that answers it. Read the **architecture** and **runtime-domains** pages first — every other page assumes their vocabulary.

| If you want to know… | Open this page |
|---|---|
| What's the system? What are the three components? | `architecture/overview.md` |
| What runs where? What crosses which boundary? | `architecture/runtime-domains.md` |
| How does the editor mount, and what is the `__alongsidePM` v3 contract? | `architecture/editor-island.md` |
| What does the Node bridge do? Persistence, image gen, search, memory, auth, CORS? | `architecture/local-bridge.md` |
| What are the three public contracts? Member lists, version rules? | `concepts/contracts.md` |
| What is the AI Block Protocol? How does BN ↔ protocol projection work? Why is the engine frozen? | `concepts/ai-block-protocol.md` |
| How is a note identified across edits/sessions/tabs? `note_uid`, version CAS, `docEpoch`, local envelope? | `concepts/identity-and-snapshot.md` |
| Where does every byte of state live? SQLite, memory files, localStorage, `images/`? | `concepts/persistence.md` |
| What does the model see? Persona + OPS, snapshot preamble, fourteen-entry `TOOL_REGISTRY`? | `concepts/system-prompt-and-tools.md` |
| How does Markdown import/export round-trip? Vocabulary, normalization, legacy art DOM migration? | `concepts/markdown-roundtrip.md` |
| How do I build? `npm run build`, ports, tokens, pre-commit hook? | `operations/build-and-run.md` |
| What's the security model? Token, CORS, static whitelist, XSS, tenant isolation? | `operations/security-model.md` |
| Why are dependencies pinned exactly? Upgrade gate? Contract-version policy? | `operations/upgrade-policy.md` |
| What does the test suite cover? `npm test` chain? Real-model scripts? | `testing/test-suite.md` |
| What's in the historical audit/code-review/bug-hunt archive? | `testing/historical-audit-context.md` |
| What external integrations exist? OpenAI-compatible chat, mmx, AnySearch, Google Antigravity? | `integrations/external-tools.md` |
| What's vendored vs CDN? Mermaid, Phosphor, Noto Serif SC, Inter webfonts? | `integrations/static-assets.md` |
| Boot sequence: `loadNote` → `restoreWorkspaceForSession` → conflict prompt? | `workflows/startup-and-restore.md` |
| One round of model tool execution: prompt → tool_calls → apply → result → continuation? | `workflows/ai-tool-roundtrip.md` |
| How does save work? Debounce, single-flight chain, version CAS, conflict surfacing? | `workflows/save-and-cas.md` |
| Markdown import/export + self-contained HTML export + PNG export? | `workflows/import-export-md.md` |
| How are anchors and focus mode implemented? PM decorations? | `workflows/anchors-focus-formatting.md` |
| How does image generation work? anchor → mmx → save → insert? | `workflows/image-generation.md` |
| Streaming chat, `<think>` stripping, idle timeout, cancellation? | `workflows/streaming-and-think.md` |
| Pause detection, proactive comments, quiet mode? | `workflows/pause-and-proactive-comments.md` |
| How does memory work? `memory.md`, `memory-{user}.md`, optimistic CAS, persona? | `workflows/memory-and-persona.md` |
| `[[wikilinks]]` and the backlinks panel? | `workflows/wikilinks-and-backlinks.md` |

## The three contracts in 30 seconds

Every collaboration across the seams in the diagram above is one of three contracts. They are the only way the components talk.

1. **Browser, in-process: `window.__alongsidePM` (v3) + `window.__alongsideBN`.** The host page calls into the React island after the async `<script>` for `alongside-pm.js` lands. `__alongsidePM` is the lifecycle / formatting / anchor / batch `edit_workspace` surface; `__alongsideBN` is the AI Block Protocol tool surface (`get_blocks`, `insert_block`, `update_block`, `delete_block`, `move_block`, `transform_block`, `batch`). v3 (2026-09-22) added `pmGetAnchorsDetail()` returning `{id, text}` for each anchor and upgraded anchor semantics from "block id" to `{blockId, exact text position}` (`src/bn/island.jsx` lines 666-685, 920). Add/remove/semantics change must bump `api.contractVersion = 3` (`src/bn/island.jsx` line 920). The capability probe `__alongsidePM.supports(name)` (`src/bn/island.jsx` line 921) is exposed but not currently called by the host; the host instead uses optional-chaining (`window.__alongsidePM?.docToMarkdown?.()`). Full member list: `docs/upgrade-policy.md` lines 32-77.

2. **Browser → Node: `/api/*` over HTTP.** Every API call carries `X-Alongside-Token` (or `?token=` for `sendBeacon`/`XHR` unload saves). The token is checked with `crypto.timingSafeEqual` (`alongside-bridge.js` lines 60-64); CORS allowlist gates origins (`alongside-bridge.js` lines 962-975). Routes are registered declaratively through `route(method, pathname, handler)` (`alongside-bridge.js` lines 421-428, 484-715); handlers receive `ctx = { req, res, u, USER }`. The static-file whitelist (`alongside-bridge.js` lines 987-1005) is the only path that reads disk without an auth header. The optional `alongside-antigravity.js` adds a parallel `/api/antigravity/*` route family for Google OAuth + Gemini (`alongside-bridge.js` lines 430-466).

3. **Browser → External: OpenAI-compatible `chat/completions` directly.** The URL, key, and model are in `localStorage["alongside.cfg"]` (`alongside-notes.html` lines 3355, 4520). The host's `apiFetch` (`alongside-notes.html` lines 3244-3269) treats paths starting with `/` as bridge calls (attaches `X-Alongside-Token`); all other paths are passed through verbatim and must **not** carry the token header — any custom header triggers a CORS preflight the model provider would reject.

## Reading-order for a new agent

If you have ~20 minutes, read in this order:

1. `README.md` lines 1-194 — what the product is, its current state, and the architecture diagram.
2. `architecture/overview.md` — three components, contracts, build pipeline.
3. `architecture/runtime-domains.md` — what runs in each domain, security boundaries.
4. `concepts/contracts.md` — the public contracts and their version rules.
5. `concepts/identity-and-snapshot.md` — `note_uid`, version CAS, `docEpoch`, local envelope.
6. `architecture/editor-island.md` — how the React island mounts and what the v3 contract exposes.
7. `architecture/local-bridge.md` — what the Node bridge does.
8. `concepts/system-prompt-and-tools.md` — what the model sees and what tools it has.
9. `workflows/ai-tool-roundtrip.md` — one round of model tool execution, end to end.
10. `operations/security-model.md` and `operations/upgrade-policy.md` — the controls that govern any safe change.

If you have ~5 minutes, read the **System in one diagram** section above, then jump directly to the page that matches your question in the **Question → page routing** table.

## How to actually exercise the system

The product is small enough to drive end to end. These are the commands that produce observable behavior — the rest is reading.

| Goal | Command | What you get |
|---|---|---|
| Local run | `npm start` (or `node alongside-bridge.js`) | Bridge on `0.0.0.0:8787` by default; auto-generates `.alongside-token` (`alongside-bridge.js` lines 38-58). Open `http://localhost:8787/alongside-notes.html`. |
| Loopback only | `ALONGSIDE_HOST=127.0.0.1 npm start` | Restricts to `127.0.0.1`. |
| Custom port | `npm start -- 9001` | `PORT` is `parseInt(process.argv[2])` (`alongside-bridge.js` line 23). |
| Stable token (CI) | `ALONGSIDE_TOKEN=… npm start` | Wins over `.alongside-token`. |
| Multi-origin CORS | `ALONGSIDE_ALLOWED_ORIGINS=https://app.example.com npm start` | Comma-separated extra origins (`alongside-bridge.js` line 954). |
| Build | `npm run build` | Emits `alongside-pm.js`, `alongside-pm.css`, `alongside-md.js`, `bn-assets/*`. Both bundles are IIFE; `package.json` lines 8-10. |
| Full test gate | `npm test` | `build` → 85 unit (`test:unit`) → 25-step base regression → 64 audit fixes → 62 ops coverage → 9 tool context → 28 companion + title sync → 20 chat controls → 34 reply actions → 42 companion modes → 16 history API → history UI + diagrams + integrity + persistence. **385 checks total** (`README.md` line 33). |
| Unit only | `npm run test:unit` | Pure-function layer; no Playwright, no bridge, no model. |
| Audit-fix only | `npm run test:audit` | Security/isolation/CAS regression; isolated bridge. |
| Ops only | `npm run test:ops` | `edit_workspace` 11-op × structured content × self-healing × chain coverage. |
| Pre-commit hook | `git config core.hooksPath scripts/githooks` | Runs build + unit tests in <5 s (`README.md` line 180). |
| Real-model scenario | `ALONGSIDE_API_BASE=… ALONGSIDE_API_KEY=… ALONGSIDE_MODEL=… node docs/bughunt-ai-5.js` | Real OpenAI-compatible provider; reads env vars or `~/.config/alongside/test.env` (`README.md` line 186). |
| Google provider | Choose `provider: antigravity` in `alongside.cfg` | Bridge mediates OAuth via `/api/antigravity/login` then `/api/antigravity/chat/completions` (`alongside-bridge.js` lines 430-466). |

If a regression is failing, `README.md` lines 188-193 spell out the stability conventions: never use `networkidle` (page has streaming, autosave, unload save), clean up `beforeunload` listeners before refresh tests, and close browser/bridge/mock-model in `finally` blocks.

## Invariants that govern any safe change

Five invariants are enforced in source and tested in regressions. They are the reason some seemingly-local edits are unsafe; if your change touches any of them, re-read the relevant page and re-run the matching `npm test` chain.

1. **`__alongsidePM` is the v3 host↔island seam.** Any add/remove/semantics change must bump `api.contractVersion = 3` in `src/bn/island.jsx` line 920 and update the member list in `docs/upgrade-policy.md` lines 32-77. The host uses optional-chaining on every method call (`alongside-notes.html` lines 1710-1728) and degrades gracefully when methods are missing.

2. **`note_uid` is immutable.** A SQLite `BEFORE UPDATE OF note_uid` trigger aborts any rewrite (`alongside-bridge.js` lines 226-229). Title and session are never part of identity — `POST /api/notes` lookups go by `note_uid` first, then `id`; title/session never participate in identity (`alongside-bridge.js` lines 567-577). Two notes with the same title coexist.

3. **Save is compare-and-set on `version`.** Updates require `WHERE id = ? AND user = ? AND version = ?` and return `409 { error: "note changed", version }` on mismatch (`alongside-bridge.js` lines 582-588). The host serialises its own saves through a single `saveChain` Promise (`alongside-notes.html` lines 1622, 5498-5499) so the 5-second debounce never races itself. A late save response must not mutate local identity.

4. **Workspace changes are atomic via snapshot + full-document rollback.** `applyWorkspaceOps` (`src/bn/island.jsx` lines 729-855) snapshots the BN document before the first op, runs every op, and on any failure calls `editor.replaceBlocks(editor.document, snapshot)`. The error message embeds the first twelve block ids and their leading text so the model can self-heal in the same turn.

5. **`docEpoch` invalidates stale block ids in old tool results.** `state.docEpoch` is incremented on every `setEditorHTML` full-document replace (`alongside-notes.html` line 1692). Every tool message stored in history carries `meta.epoch`. `fetchHistory` (`alongside-notes.html` lines 4121-4180) rewrites old-epoch tool results whose body contains "当前文档前12块" to mark the embedded block ids as expired (`alongside-notes.html` lines 4150-4159) so the model can never act on a previous document's id list.

Other controls worth knowing: dependencies are pinned exactly (no `^`/`~`, `package.json` lines 29-46); the bridge token comparison is constant-time (`crypto.timingSafeEqual`, `alongside-bridge.js` line 63); `owner` is a reserved user name and cannot be created via `POST /api/users` (`alongside-bridge.js` lines 855-867); static-file serving is a strict whitelist (`alongside-bridge.js` lines 992-1005); every per-user query carries `WHERE user = ?`; Markdown import escapes untrusted HTML and rebuilds tables structurally (`src/bn/md-import.js` lines 11-275); legacy `.art` DOM is migrated to standard BN blocks on import; `alongside-core.js` validates the persisted document schema (`alongside-core.js` lines 10-70) and `POST /api/notes` rejects any save whose `content_json` does not pass `DocumentCodec.encode`. The full audit trail — what was found, what was fixed, and which fixes are wired into regressions — is in `testing/historical-audit-context.md`.
