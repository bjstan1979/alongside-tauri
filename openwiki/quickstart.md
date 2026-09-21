---
type: navigation
title: Quickstart — Repo Map & How to Read This Wiki
description: A five-minute orientation for coding agents — what kind of system Alongside is, where to start reading source, which wiki page answers which question, and which run/test commands actually exercise the system.
tags: [quickstart, navigation, repo-map, reading-order, overview, mermaid-diagram]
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
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Quickstart: Repo Map & How to Read This Wiki

Alongside is a **single-user note-taking app with a companion AI**. It is small, intentionally so — one HTML file (~3,981 lines), one Node file (~704 lines), one React island (`src/bn/island.jsx` ~58 KB plus two siblings), one Markdown parser (`src/bn/md-import.js`), and a test surface that totals 187 automated checks (`README.md` lines 21, 153; `package.json` line 12). The product is delivered as a static HTML page that talks to a local Node bridge over HTTP; both pieces run on the user's own machine.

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
    Host["alongside-notes.html<br/>native JS host shell<br/>bubble, chat, pause-watch,<br/>10 tool handlers, localStorage"]
    Island["#pmHost React island<br/>alongside-pm.js (esbuild IIFE)<br/>BlockNote 0.54.2 + tiptap v3 + PM<br/>window.__alongsidePM v2<br/>window.__alongsideBN"]
    Importer["alongside-md.js (esbuild IIFE)<br/>sync classic script<br/>window.mdToNoteHTMLSafe"]
    Host -- "createPMEditor" --> Island
    Host -- "<script src=md.js>" --> Importer
  end
  subgraph Node["Node process"]
    direction TB
    Bridge["alongside-bridge.js<br/>node:http + node:sqlite<br/>SQLite WAL<br/>mmx + anysearch subprocess"]
    DB[("alongside.db<br/>notes/messages/events<br/>users/state")]
    Mem[("memory.md<br/>memory-{user}.md<br/>images/<br/>.alongside-token (0o600)")]
    Bridge --- DB
    Bridge --- Mem
  end
  subgraph External["External (model provider)"]
    Model["OpenAI-compatible<br/>chat/completions<br/>(URL+key in localStorage)"]
  end
  User --> Host
  Host -- "POST /api/*<br/>X-Alongside-Token" --> Bridge
  Host -- "POST chat/completions<br/>(HTTPS, no token)" --> Model
  Model -- "tool_calls stream" --> Host
  Bridge -- "execFile mmx / anysearch_cli.py" --> Node
  Island -- "docToMarkdown / applyWorkspaceOps" --> Host
```

Caption: two processes (browser + Node), three runtime domains (native-JS host, React editor island, Node bridge), three cross-domain contracts (`__alongsidePM`/`__alongsideBN` in-browser, `/api/*` over HTTP, OpenAI-compatible chat/completions directly from the browser).

## Where each thing lives

The repository is laid out so that a single grep finds the relevant source. The build artifacts (`alongside-pm.js`, `alongside-pm.css`, `alongside-md.js`) live at the repo root and are generated; do not edit them by hand (`README.md` line 117).

| Area | Files | Why it matters |
|---|---|---|
| Host shell | `alongside-notes.html` | One file: top bar, settings, bubble (`阿伴`), chat, pause-watch, ten tool handlers, localStorage. The only file the user normally opens. |
| React island | `src/entry-pm.js`, `src/bn/island.jsx`, `src/bn/advanced-blocks.js`, `src/bn/ai-protocol.js`, `src/bn/ui-overrides.css`, `src/bn/empty.css` | The editor. BlockNote 0.54.2 on tiptap v3/ProseMirror. Exports `window.__alongsidePM` (v2) and `window.__alongsideBN`. |
| Markdown parser | `src/entry-md.js`, `src/bn/md-import.js` | Single source for `mdToNoteHTMLSafe` (file loader), `inlineMD`, `escT`, `artWrap`. Bundled twice — once sync (so legacy archives upgrade before the editor mounts), once into the editor island. |
| Bridge | `alongside-bridge.js` | Static host, `/api/*`, SQLite WAL, mmx + anysearch subprocess wrappers, token bootstrap. No framework. |
| Tests | `test/*.test.js`, `docs/_tb.js`, `docs/regression-2026-09.js`, `docs/regression-audit-fixes.js`, `docs/regression-ops-coverage.js`, `docs/audit-full-verify.js`, `docs/e2e/*` | Layered surface: pure unit tests, full regression, audit fixes, ops coverage, full audit, e2e with mock or real model. |
| Documentation | `docs/design-decisions.md`, `docs/code-audit-current.md`, `docs/code-review-2026-09.md`, `docs/repair-acceptance-current.md`, `docs/upgrade-policy.md`, `docs/block_design.md`, `docs/workspace-edit-architecture.md`, `docs/context-integrity.md` | Decisions, audit trail, the contract-version upgrade policy, and the AI Block Protocol design. |
| Vendor | `vendor/mermaid.min.js` (11.17.2) | Mermaid, vendored so diagram blocks render offline. |
| Build output | `alongside-pm.js`, `alongside-pm.css`, `alongside-md.js`, `bn-assets/*` | Generated by `npm run build`. Never hand-edit. |

## Question → page routing

The wiki has 27 pages grouped into six folders. The table below maps the kind of question you would ask to the single page that answers it. Read the **architecture** and **runtime-domains** pages first — every other page assumes their vocabulary.

| If you want to know… | Open this page |
|---|---|
| What's the system? What are the three components? | `architecture/overview.md` |
| What runs where? What crosses which boundary? | `architecture/runtime-domains.md` |
| How does the editor mount, and what is the `__alongsidePM` v2 contract? | `architecture/editor-island.md` |
| What does the Node bridge do? Persistence, image gen, search, memory, auth, CORS? | `architecture/local-bridge.md` |
| What are the three public contracts? Member lists, version rules? | `concepts/contracts.md` |
| What is the AI Block Protocol? How does BN ↔ protocol projection work? Why is the engine frozen? | `concepts/ai-block-protocol.md` |
| How is a note identified across edits/sessions/tabs? `note_uid`, version CAS, `docEpoch`, local envelope? | `concepts/identity-and-snapshot.md` |
| Where does every byte of state live? SQLite, memory files, localStorage, `images/`? | `concepts/persistence.md` |
| What does the model see? Persona + OPS, snapshot preamble, eleven-entry `TOOL_REGISTRY`? | `concepts/system-prompt-and-tools.md` |
| How does Markdown import/export round-trip? Vocabulary, normalization, legacy art DOM migration? | `concepts/markdown-roundtrip.md` |
| How do I build? `npm run build`, ports, tokens, pre-commit hook? | `operations/build-and-run.md` |
| What's the security model? Token, CORS, static whitelist, XSS, tenant isolation? | `operations/security-model.md` |
| Why are dependencies pinned exactly? Upgrade gate? Contract-version policy? | `operations/upgrade-policy.md` |
| What does the test suite cover? `npm test` chain? Real-model scripts? | `testing/test-suite.md` |
| What's in the historical audit/code-review/bug-hunt archive? | `testing/historical-audit-context.md` |
| What external integrations exist? OpenAI-compatible chat, mmx, AnySearch? | `integrations/external-tools.md` |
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

1. **Browser, in-process: `window.__alongsidePM` (v2) + `window.__alongsideBN`.** The host page calls into the React island after the async `<script>` for `alongside-pm.js` lands. `__alongsidePM` is the lifecycle / formatting / anchor / batch `edit_workspace` surface; `__alongsideBN` is the AI Block Protocol tool surface (`get_blocks`, `insert_block`, `update_block`, `delete_block`, `move_block`, `transform_block`, `batch`). The host probes capabilities with `__alongsidePM.supports(name)` (`alongside-notes.html` lines 3847-3852). Add/remove/semantics change must bump `api.contractVersion = 2` (`src/bn/island.jsx` lines 548-550). Full member list: `docs/upgrade-policy.md` lines 40-58.

2. **Browser → Node: `/api/*` over HTTP.** Every API call carries `X-Alongside-Token` (or `?token=` for `sendBeacon`/`XHR` unload saves). The token is checked with `crypto.timingSafeEqual` (`alongside-bridge.js` lines 52-56); CORS allowlist gates origins (`alongside-bridge.js` lines 641-666). Routes are registered declaratively through `route(method, pathname, handler)` (`alongside-bridge.js` lines 343-350); handlers receive `ctx = { req, res, u, USER }`. The static-file whitelist (`alongside-bridge.js` lines 677-690) is the only path that reads disk without an auth header.

3. **Browser → External: OpenAI-compatible `chat/completions` directly.** The URL, key, and model are in `localStorage["alongside.cfg"]` (`alongside-notes.html` line 2911). The host's `apiFetch` (`alongside-notes.html` lines 2275-2294) treats paths starting with `/` as bridge calls (attaches `X-Alongside-Token`); all other paths are passed through verbatim and must **not** carry the token header — any custom header triggers a CORS preflight the model provider would reject (`alongside-notes.html` line 2286).

## Reading-order for a new agent

If you have ~20 minutes, read in this order:

1. `README.md` lines 1-161 — what the product is, its current state, and the architecture diagram.
2. `architecture/overview.md` — three components, contracts, build pipeline.
3. `architecture/runtime-domains.md` — what runs in each domain, security boundaries.
4. `concepts/contracts.md` — the public contracts and their version rules.
5. `concepts/identity-and-snapshot.md` — `note_uid`, version CAS, `docEpoch`, local envelope.
6. `architecture/editor-island.md` — how the React island mounts and what the v2 contract exposes.
7. `architecture/local-bridge.md` — what the Node bridge does.
8. `concepts/system-prompt-and-tools.md` — what the model sees and what tools it has.
9. `workflows/ai-tool-roundtrip.md` — one round of model tool execution, end to end.
10. `operations/security-model.md` and `operations/upgrade-policy.md` — the controls that govern any safe change.

If you have ~5 minutes, read the **System in one diagram** section above, then jump directly to the page that matches your question in the **Question → page routing** table.

## How to actually exercise the system

The product is small enough to drive end to end. These are the commands that produce observable behavior — the rest is reading.

| Goal | Command | What you get |
|---|---|---|
| Local run | `npm start` (or `node alongside-bridge.js`) | Bridge on `0.0.0.0:8787` by default; auto-generates `.alongside-token` (`alongside-bridge.js` lines 42-50). Open `http://localhost:8787/alongside-notes.html`. |
| Loopback only | `ALONGSIDE_HOST=127.0.0.1 npm start` | Restricts to `127.0.0.1`. |
| Custom port | `npm start -- 9001` | `PORT` is `parseInt(process.argv[2])` (`alongside-bridge.js` line 21). |
| Stable token (CI) | `ALONGSIDE_TOKEN=… npm start` | Wins over `.alongside-token`. |
| Multi-origin CORS | `ALONGSIDE_ALLOWED_ORIGINS=https://app.example.com npm start` | Comma-separated extra origins (`alongside-bridge.js` line 641). |
| Build | `npm run build` | Emits `alongside-pm.js`, `alongside-pm.css`, `alongside-md.js`, `bn-assets/*`. Both bundles are IIFE; `package.json` lines 9-10. |
| Full test gate | `npm test` | `build` → 68 unit (`test:unit`) → 22-step regression (`regression-2026-09.js`) → 59 audit fixes (`test:audit`) → 38 ops coverage (`test:ops`). 187 checks total (`README.md` line 21). |
| Unit only | `npm run test:unit` | Pure-function layer; no Playwright, no bridge, no model. |
| Audit-fix only | `npm run test:audit` | Security/isolation/CAS regression; isolated bridge. |
| Ops only | `npm run test:ops` | `edit_workspace` 11-op × structured content × self-healing × chain coverage. |
| Pre-commit hook | `git config core.hooksPath scripts/githooks` | Runs build + unit tests in <5 s (`README.md` line 157). |
| Real-model scenario | `ALONGSIDE_API_BASE=… ALONGSIDE_API_KEY=… ALONGSIDE_MODEL=… node docs/bughunt-ai-5.js` | Real OpenAI-compatible provider; reads env vars or `~/.config/alongside/test.env` (`README.md` line 163). |

If a regression is failing, `README.md` lines 165-170 spell out the stability conventions: never use `networkidle` (page has streaming, autosave, unload save), clean up `beforeunload` listeners before refresh tests, and close browser/bridge/mock-model in `finally` blocks.

## Invariants that govern any safe change

Five invariants are enforced in source and tested in regressions. They are the reason some seemingly-local edits are unsafe; if your change touches any of them, re-read the relevant page and re-run the matching `npm test` chain.

1. **`__alongsidePM` is the v2 host↔island seam.** Any add/remove/semantics change must bump `api.contractVersion = 2` in `src/bn/island.jsx` line 549 and update the member list in `docs/upgrade-policy.md` lines 40-58. The host probes with `supports(name)` (`alongside-notes.html` lines 3847-3852) and degrades gracefully when methods are missing.

2. **`note_uid` is immutable.** A SQLite `BEFORE UPDATE OF note_uid` trigger aborts any rewrite (`alongside-bridge.js` lines 173-176). Title and session are never part of identity (`alongside-bridge.js` lines 458-462). Two notes with the same title coexist; the save route's lookup is by `note_uid` first, `id` second, title/session never.

3. **Save is compare-and-set on `version`.** Updates require `WHERE version = ?` and return `409 { error: "note changed", version }` on mismatch (`alongside-bridge.js` lines 442-483). The host serialises its own saves through a single Promise chain so the 5-second debounce never races itself (`alongside-notes.html` lines 1114-1116, 3669-3673). A late save response must not mutate local identity (`alongside-notes.html` lines 3646-3653).

4. **Workspace changes are atomic via snapshot + full-document rollback.** `applyWorkspaceOps` (`src/bn/island.jsx` lines 385-502) snapshots the BN document before the first op, runs every op, and on any failure calls `editor.replaceBlocks(editor.document, snapshot)`. The error message embeds the first twelve block ids and their leading text so the model can self-heal in the same turn.

5. **`docEpoch` invalidates stale block ids in old tool results.** Every `setEditorHTML` (`src/bn/island.jsx` lines 257-264) bumps the host's `state.docEpoch` (`alongside-notes.html` line 1156). `fetchHistory` rewrites stale-epoch tool results so the model can never act on a previous document's id list (`docs/identity-and-snapshot.md` lines 80-99; `workflows/ai-tool-roundtrip.md`).

Other controls worth knowing: dependencies are pinned exactly (no `^`/`~`, `package.json` lines 19-36); the bridge token comparison is constant-time (`crypto.timingSafeEqual`); `owner` is a reserved user name and cannot be created via `POST /api/users`; static-file serving is a strict whitelist (`alongside-bridge.js` lines 677-690); every per-user query carries `WHERE user=?`; Markdown import escapes untrusted HTML and rebuilds tables structurally (`src/bn/md-import.js` lines 11-275); legacy `.art` DOM is migrated to standard BN blocks on import (`src/bn/island.jsx` lines 967-1024). The full audit trail — what was found, what was fixed, and which fixes are wired into regressions — is in `testing/historical-audit-context.md`.
