---
type: concept
title: Contracts — window.__alongsidePM, window.__alongsideBN, and /api/*
description: The three public seams alongside exposes to the outside world — the v2/v3 host/island contract on window.__alongsidePM, the AI Block Protocol tool surface on window.__alongsideBN, and the bridge HTTP route catalogue /api/*. Documents the contractVersion rules, the supports(name) capability probe, and the add/modify workflow that governs all three.
tags: [alongsidepm, alongsidebn, api-contract, contract-version, ai-block-protocol, blocknote, revision-ledger, note-agreement]
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-29f6d63d6da9c67d9cb84a47
    resource: repo://docs/block_design.md
  - id: openwiki-source-7cb52088178fd8f8a0cd0be7
    resource: repo://docs/upgrade-policy.md
  - id: openwiki-source-79e728721640c53343b83c51
    resource: repo://src/bn/ai-protocol.js
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# Contracts: `window.__alongsidePM`, `window.__alongsideBN`, `/api/*`

alongside is a single-page app in which the host page (`alongside-notes.html`), the editor island (`src/bn/island.jsx`, built to `alongside-pm.js`), and the local bridge (`alongside-bridge.js`, exposed as `http://localhost:8787`) live in three different processes. They speak to each other only through three small, well-defined public seams:

- **`window.__alongsidePM`** — the host/island contract mounted by the React editor island inside the page (`src/bn/island.jsx` lines 432-832; stamped `api.contractVersion = 3` at line 854). v2 (2026-09) removed dead v1 members; v3 (2026-09-22) added `pmGetAnchorsDetail` and upgraded anchor semantics from `{blockId}` to `{id, pos}` so badges stop drifting to block ends after edits.
- **`window.__alongsideBN`** — the AI Block Protocol tool surface assembled at `src/bn/island.jsx` lines 865-1052. The host calls it for block-level reads/writes (`getDocument`, `blockToMarkdown`, `get_blocks`, `insert_block`, `update_block`, etc.); the seven protocol tools are the projection layer over `src/bn/ai-protocol.js`.
- **`/api/*`** — the bridge HTTP route catalogue declared by `route(method, pathname, handler)` in `alongside-bridge.js` lines 419-893. All `/api/*` paths require the `X-Alongside-Token` header (or `?token=` query) issued at first bridge start (`alongside-bridge.js` lines 35-55, 916-921).

This page is the authoritative index for those three contracts. It enumerates their members, their responsibilities, the failure modes that have already been designed around, and the rule that any add/remove/semantics change on `__alongsidePM` must bump `api.contractVersion` and update `docs/upgrade-policy.md`.

## Three rules that apply to every contract

1. **`contractVersion = 3` is the current stable boundary on `__alongsidePM`.** Every method add/remove/semantics change must bump `api.contractVersion` (currently `3`, see `src/bn/island.jsx` line 854) and update the member table in `docs/upgrade-policy.md` lines 40-58. The v2→v3 increment on 2026-09-22 added `pmGetAnchorsDetail` and promoted anchors to position-level (`docs/upgrade-policy.md` lines 69-77).
2. **Capability probing, not feature detection.** The host reads `window.__alongsidePM.contractVersion` after the bundle loads and falls back to `console.warn` for missing or older versions (`alongside-notes.html` lines 5504-5509). The probe the island exposes is `__alongsidePM.supports(name) => typeof api[name] === "function"` (`src/bn/island.jsx` line 855) — the host uses it where appropriate (e.g. `workspaceSnapshotText` guards `PM.pmGetAnchorsDetail ? ... : null`, `alongside-notes.html` line 3966). The rationale documented in the loader is that missing methods fail at their own guarded call sites, so a stale bundle degrades gracefully rather than refusing to mount.
3. **`/api/*` auth is mandatory.** Every API path requires the bearer token from `.alongside-token` (`alongside-bridge.js` lines 916-921). Static files (`alongside-notes.html`, `alongside-pm.js`, `alongside-md.js`, `alongside-pm.css`, `vendor/mermaid.min.js`, `/images/*`, `/bn-assets/*`) are served from a strict allowlist (`alongside-bridge.js` lines 932-944); runtime data and source files are never exposed via HTTP. CORS is same-origin only unless `ALONGSIDE_ALLOWED_ORIGINS` adds an explicit entry (`alongside-bridge.js` lines 896-913).

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart LR
  subgraph Browser["Browser Process"]
    direction TB
    Host["alongside-notes.html<br/>(host page)"]
    Island["src/bn/island.jsx<br/>BlockNote React island<br/>(built to alongside-pm.js)"]
    subgraph Globals["window globals"]
      direction TB
      PM["window.__alongsidePM<br/>contractVersion 3"]
      BN["window.__alongsideBN<br/>AI Block Protocol surface"]
      EG["window.__alongsideEditGuard<br/>proposal-mode guard"]
    end
    Host -->|createPMEditor / applyWorkspaceOps / settle| PM
    Host -->|getDocument / blockToMarkdown / insertBlocks| BN
    Host -->|__alongsideEditGuard active, allowedIds| EG
    Island -->|mount| PM
    Island -->|mount| BN
  end
  subgraph Bridge["alongside-bridge.js<br/>(Node.js, port 8787)"]
    direction TB
    Auth["X-Alongside-Token middleware"]
    Routes["/api/* routes<br/>memory · messages · notes · revisions · agreement · users · logs · search · extract · image"]
    DB["SQLite (alongside.db)"]
    Auth --> Routes
    Routes --> DB
  end
  Host -->|"apiFetch(X-Alongside-Token)<br/>/api/notes · /api/messages · /api/note-revisions · /api/note-agreement · ..."| Bridge
  Host -->|"HTTPS to OpenAI-compatible provider<br/>base/key/model from localStorage.alongside.cfg"| Provider["Model Provider<br/>(cloud)"]
```

*Three seams: `__alongsidePM` for editor lifecycle and the legacy `edit_workspace` pipeline, `__alongsideBN` for block-level reads/writes, and the `/api/*` HTTP routes for any cross-process state (notes, revisions, agreement, memory, users, logs, search/extract/image). The model itself lives in the cloud and only sees the host via the HTTPS chat-completions request built by `callRealAPI` (`alongside-notes.html` lines 4074-4112).*

## `window.__alongsidePM` — the host/island contract

`window.__alongsidePM` is the only contract the host page crosses to mount, replace, read, and shape the editor document. The member list is canonicalized in `docs/upgrade-policy.md` lines 40-58; the production object is assembled in `src/bn/island.jsx` lines 432-832 and stamped with `api.contractVersion = 3` at line 854 (`api.supports = name => typeof api[name] === "function"` at line 855). The bundled `alongside-pm.js` (built via `npm run build:pm`, `package.json` line 9) carries the same object.

### Lifecycle and mount

- **`createPMEditor(host, seedHtml, {onTransaction, onReplaced})`** synchronously creates a React root inside `host`, stores `seedHtml` as `ctx.pendingHtml`, and returns a `shell` (`src/bn/island.jsx` lines 435-446). The host sets `window.pmView = shell` and reads the BN view from it (`alongside-notes.html` line 5511). The `onReplaced` callback fires when the editor actually lands the seed (`src/bn/island.jsx` lines 435-445; consumed at `alongside-notes.html` lines 5514-5520).
- **`setEditorHTML(html)`** performs a hard remount: it bumps `ctx.remountCounter`, calls `React.createRoot.render` with a fresh key, and returns `true` synchronously; the actual document lands asynchronously inside `markSettled()` (`src/bn/island.jsx` lines 449-456, 33-38). The host treats the call as a new document epoch: `state.docEpoch++` (`alongside-notes.html` line 1628), the previous proposal is implicitly confirmed (`alongside-notes.html` line 1626), and `state.systemReplacing = true` suppresses user-revision attribution during the remount window (`alongside-notes.html` lines 1629-1634).
- **`settle()`** returns `Promise.resolve(true)` once `ctx.settled` flips, otherwise enqueues a resolver that fires inside `markSettled()` (`src/bn/island.jsx` lines 33-38, 459). The host-level `setEditorHTMLInner` adapter awaits `__alongsidePM.settle()` immediately after the synchronous call returns `true` (`alongside-notes.html` lines 1646-1648). This is mandatory: the BN document lands asynchronously, so any code that reads the document right after a `setEditorHTML` (save/note-switch/undo/undoProposal/`performSaveNote`/restoreWorkspace) must wait for `settle()` to avoid the new-note race — for example, `commitWorkspace` (load/note-switch) and the restore path (`alongside-notes.html` lines 1672-1700, 4779-4782) both gate on this.

### Title, doc read/write, and selection

- **`getTitleText()` / `setTitleText(view, text)` / `pmCurrentParaText()`** — title is the first block if it is a heading (`src/bn/island.jsx` lines 460-470, 662-665). The `set_title` runner in the model destructures the methods as `const { getTitleText, setTitleText } = window.__alongsidePM` (`alongside-notes.html` lines 3458-3459) — that destructuring is the reason a member-list audit must check full name, aliased name, and destructured use (`docs/upgrade-policy.md` lines 79-81).
- **`docToMarkdown()` / `docToHTML()`** — Markdown splits custom blocks (`diagram`/`mindmap`) off into Mermaid fences and routes standard blocks through BN's lossy serializer (`src/bn/island.jsx` lines 471-543). `docToHTML()` is the canonical persistence shape for `content_html`; it emits `<pre class="alongside-mermaid">` for custom blocks so `htmlToBlocks` can rebuild them losslessly, because BN's official HTML serializer would emit React UI text (e.g. "⊞ 图表", "◆ Mermaid Diagram") and lose the source (`src/bn/island.jsx` lines 545-579). A save-guard rejects documents whose `docToHTML` contains those UI-text fingerprints, on the principle that a healthy document only carries structured `<pre>` blocks (`alongside-notes.html` lines 4356-4361).
- **`pmSelectionText()` / `pmHasSelection()` / `pmSetFocus(view, on)` / `pmMoveCursorToEnd()`** — selection is read off the BN `view` (`src/bn/island.jsx` lines 580-605); `pmSetFocus` only calls `editor.focus()` when there is no existing cursor so it does not clobber a test-set or user-set position (`src/bn/island.jsx` lines 587-597). `pmMoveCursorToEnd` is invoked immediately after `toolNewNote` so the cursor lands on the new empty document.
- **`pmFlashByQuote(view, q)`** — used by the page to scroll-and-highlight a quoted block; scrolls the BN `dom` for the matching block into view and briefly tints it (`src/bn/island.jsx` lines 810-827).

### Anchors and image insertion (v3, position-level)

The anchor value evolved from `{blockId}` (v2) to `{id, pos}` (v3, 2026-09-22, `docs/upgrade-policy.md` lines 69-77). The shift was driven by the "锚点漂移" bug: badges used to be pinned to the block end, so a Ctrl+click inside a block always snapped the badge to the last character. v3 stores the click position (`posAtCoords`) and maps it through every transaction so the badge stays put while the user types.

- **`pmGetAnchors()`** returns `{a, b}` of BN block ids only (`src/bn/island.jsx` lines 609). The system-prompt snapshot still embeds these as `anchor1`/`anchor2` markers (`alongside-notes.html` lines 3933, 3965).
- **`pmGetAnchorsDetail()`** (new in v3) returns `{a: {id, text} | null, b: {id, text} | null}`, where `text` is the 24-character excerpt starting at the anchor's stored position; it is what the system prompt quotes back to the agent so the user knows which phrase is anchored (`src/bn/island.jsx` lines 611-628; consumed at `alongside-notes.html` line 3966 with a `PM.pmGetAnchorsDetail ? ... : null` guard).
- **`pmCalcImageAnchor(anchorPos, paraText)`** resolves `insert_image` to a block id (`src/bn/island.jsx` lines 630-645). `anchorPos === 1|2` checks the saved anchor; on miss, the first 24 characters of `paraText` are matched against block plain text. The `insert_image` runner in `TOOL_REGISTRY` calls this and then `__alongsideBN.getBlock` + `__alongsideBN.insertBlocks([{type:"image", props:{url, caption}}], ref, "after")` (`alongside-notes.html` lines 3885-3906).
- **`pmFocusTrailing()`** appends an empty paragraph at the document end and focuses it (`src/bn/island.jsx` lines 648-661).

Setting and clearing anchors is intentionally **not** an API on `__alongsidePM`. The handler is bound inside the island by `bindAnchorEvents` (`src/bn/island.jsx` lines 273-385, registered at line 1416): `mousedown` records `ctrlAtDown`, the click handler uses `posAtCoords` + `blockIdAtPos` (lines 360-380) to resolve the position, and `setAnchors(a, b)` writes the new value through `anchorPlugin` (`src/bn/island.jsx` lines 180-235). The toggle semantics: clicking an already-anchored block clears that anchor (`bindAnchorEvents` at lines 326-345), and clicking a `.anchor-badge` clears its specific slot (lines 339-345, 318-323). `ensureAnchorBadges` sweeps orphaned anchors after document mutations (`src/bn/island.jsx` lines 263-271, called by `applyWorkspaceOps` at lines 777, 781).

### Batch `edit_workspace` and format toolbar

- **`applyWorkspaceOps(view, ops)`** is the host bridge for `edit_workspace`'s 11-op pipeline (`src/bn/island.jsx` lines 672-789). The contract: `JSON.parse(JSON.stringify(editor.document))` snapshot before the first op, full-document rollback via `editor.replaceBlocks(editor.document, JSON.parse(JSON.stringify(snapshot)))` on any throw, error string returns `null` on success (`src/bn/island.jsx` lines 674-678, 779). The 11 ops are `replace | replace_range | replace_text | delete | insert_before | insert_after | move_before | move_after | append | prepend | replace_all` (`src/bn/island.jsx` lines 690-776; `alongside-notes.html` line 3483). Notable branches:
  - `replace` on a single block uses `editor.updateBlock(target, {type, props, content, children})` so the original block id is preserved; only multi-block replacements fall through to `replaceBlocks` (`src/bn/island.jsx` lines 703-712).
  - `delete` calls `removeBlocks` (BN 0.54 has no `deleteBlocks`) (`src/bn/island.jsx` line 724).
  - `replace_text` strips a `#{1,4}` prefix from `find_text` so a heading that the system sees as plain text can be located even though the user wrote `## Title` (`src/bn/island.jsx` lines 727-743).
  - `move_before` / `move_after` re-check that the destination block still exists after the source is removed; otherwise the source is re-inserted at the document head and the call throws "移动后目标块丢失" (`src/bn/island.jsx` lines 750-760).
  - `replace_all` keeps the title heading and replaces the body (`src/bn/island.jsx` lines 694-698).
  - On failure the returned string embeds the first twelve blocks as `[id]text` so the model can self-heal with a new id without re-reading the snapshot (`src/bn/island.jsx` lines 783-787). The host `edit_workspace` runner captures `lastSnapshot = workspaceHTML()` for the user-visible undo button (`alongside-notes.html` line 3503; consumed at lines 2749-2763).
- **`pmToggleMark(view, mark, param)` / `pmToggleBulletList()` / `pmApplyHeading(view, cls)`** — formatting toolbar routed from `execFmt`/`applyHeading` in the host. `pmToggleMark` supports `bold | italic | underline | strike | code | highlight` (with optional color param for highlight) (`src/bn/island.jsx` lines 792-807).
- **`resetHistory()` / `ensurePMBlockIds()`** are no-op stubs kept because old call sites still reference them; undo-stack isolation is now provided by `setEditorHTML`'s hard remount, and BN blocks already have stable ids (`src/bn/island.jsx` lines 666-667; `docs/upgrade-policy.md` line 52).
- **`htmlToDoc(html)`** is the legacy adapter that just delegates to `setEditorHTML` and returns an empty doc placeholder, so old PM-style callers can keep their `replaceWith(0, doc.content.size, ...)` dispatch (`src/bn/island.jsx` line 831).
- **`TextSelection`** is `null` by design; older PM-selection callers in the host check for it before dispatching (`src/bn/island.jsx` line 828).
- **`contractVersion` / `supports(name)`** are stamped at the end of the `api` object so the version check sees a fully populated surface (`src/bn/island.jsx` lines 854-855).

The host reads `window.__alongsidePM.contractVersion` after the bundle loads (`alongside-notes.html` lines 5504-5509). A missing or older version is a `console.warn`, not a hard failure, with the comment that missing methods will fail at their own call sites with their own guards. The audit methodology (`docs/upgrade-policy.md` lines 79-81) is that member-status checks must look at the full name, the `const PM = window.__alongsidePM; PM.X` aliased form, and the destructured `const { X } = window.__alongsidePM` form — `setTitleText` was recovered from a destructuring call site during the v1→v2 audit.

### v1 → v2 deletions and v2 → v3 additions

The 2026-09 v1→v2 cleanup dropped dead members from the contract: `schema`, `workspaceHTMLAlias`, `pmSetAnchor`, `pmClearAnchors`, `currentPMBlock`, `setMdToPMConverter`, `htmlToFragment`, plus the `__alongsidePM.anchorKey` references that pointed at the old PM editor's plugin key (`docs/upgrade-policy.md` lines 60-67). The 2026-09-22 v2→v3 step added `pmGetAnchorsDetail()` and promoted anchors from `{blockId}` to `{id, pos}` so the badge sits where the user clicked and stays there through subsequent edits (`docs/upgrade-policy.md` lines 69-77; `src/bn/island.jsx` lines 180-235, 609-628). `pmGetAnchors` was kept identical so the legacy snapshot/anchor1/anchor2 markers remain stable; only `pmGetAnchorsDetail` returns the new `{id, text}` shape.

## `window.__alongsideBN` — the AI Block Protocol tool surface

`window.__alongsideBN` is the projection layer that exposes the BN document to the model as a flat `{id, type, data}` block tree. It is assembled at `src/bn/island.jsx` lines 865-1052 and consumes `src/bn/ai-protocol.js` lines 23-107 (`bnBlockToProto`, `protoBlockToBN`, `applyProtoPatch`) for the bidirectional mapping. The conceptual separation between "Agent expresses intent" and "Runtime owns rendering/layout/persistence" is laid out in `docs/block_design.md`.

### Core helpers

- **`ready()`** reports whether the editor is mounted (`src/bn/island.jsx` line 866).
- **`get _editor()`** is the inspection handle for debugging and for the projection layer's internal use (`src/bn/island.jsx` line 867).
- **`blockToMarkdown(b)`** is the per-block, AI-readable Markdown serializer. `diagram` becomes a Mermaid fence, `mindmap` is emitted as a Mermaid mindmap (historical legacy content unifies to the Mermaid form), and standard blocks go through BN's lossy serializer (`src/bn/island.jsx` lines 870-885). The host's `edit_workspace` runner uses this for its post-edit segment preview and `workspaceSnapshotText` uses it for the system-prompt block fences.
- **`getDocument()`** returns the BN document array (`src/bn/island.jsx` line 886); the host's snapshot builder, the post-edit `preInfo`/`afterTop` indexers, `blocksSignature`, and `saveAgentReadSeq` plumbing all consume it.
- **`toMarkdown`** aliases `api.docToMarkdown` so the same AI-readable serialization is available from the BN side (`src/bn/island.jsx` line 901).
- **`getBlock(id)`** fetches one BN block by id; `insert_image` uses it to look up the anchor reference before inserting (`src/bn/island.jsx` line 900; `alongside-notes.html` line 3904).
- **`insertBlocks(blocks, reference, pos)` / `updateBlock(id, patch)` / `deleteBlock(id)`** are raw BN passthroughs (`src/bn/island.jsx` lines 902-910). `insert_image` uses `insertBlocks` directly after computing the anchor block id.

### Projection plumbing

- **`_protoBlock(b, includeData)`** wraps `bnBlockToProto` and is what every tool call uses to convert a BN block back to the protocol shape (`src/bn/island.jsx` line 915; backed by `src/bn/ai-protocol.js` lines 23-50).
- **`_protoToBN(p, keepId)`** wraps `protoBlockToBN`. `keepId` propagates the original id to the produced BN block so `update_block` retains identity (`src/bn/island.jsx` line 916; `src/bn/ai-protocol.js` lines 53-91). The table branch is load-bearing: without it `update_block` on a `table` block falls through to the default paragraph constructor and the table is silently destroyed to an empty paragraph.
- **`_applyPatch(b, patch)`** wraps `applyProtoPatch` — writes `data.*` and `props.*` paths to nested objects, anything else to the top level (`src/bn/island.jsx` line 917; `src/bn/ai-protocol.js` lines 94-107).
- **`protocol` / `toAIContext` / `createAIProtocolEngine`** re-export the frozen `AIProtocol` module surface. `createAIProtocolEngine` is reachable for inspection but is not wired into the live editor (`src/bn/island.jsx` lines 911-913; freeze marker at `src/bn/ai-protocol.js` lines 1-16).
- **`getSlashMenuItems(editor, query)`** returns the merged default + alongside advanced-block items, optionally filtered by case-insensitive substring on title/aliases/subtext (`src/bn/island.jsx` line 920).

### The seven protocol tools

The seven tool methods on `__alongsideBN` are the surface `docs/block_design.md` §4-9 specifies. Each wraps `_protoBlock`/`_protoToBN`/`_applyPatch` and delegates the actual BN call to the matching raw helper.

- **`get_blocks({ids?, includeData?})`** filters `editor.document` by `ids` when provided and projects each block through `_protoBlock` (`src/bn/island.jsx` lines 926-935). `includeData=false` returns `{id, type}` only, which `bnBlockToProto` honors by returning early.
- **`insert_block({position: {before, after}, block: {type, data}})`** converts the protocol block via `_protoToBN`, locates the reference by id, defaults to "after the last block" when `position` is empty, and inserts via `editor.insertBlocks` (`src/bn/island.jsx` lines 938-956). Returns `{ok:true, block}` with the freshly projected block so the caller sees the canonical id.
- **`update_block({id, patch})`** projects the target, applies the patch, rebuilds via `_protoToBN(next, id)` to preserve identity, and calls `editor.updateBlock` (`src/bn/island.jsx` lines 959-975). **Refuses to change the type of a block whose original type is outside the safe list** `["paragraph","heading","quote","checkListItem","bulletListItem","numberedListItem","codeBlock","diagram","mindmap","image","table"]` — the rationale is that types like `file`/`video`/`audio`/`toggleListItem` have no projection constructor, so a "patch" that changes type would silently destroy the block's content (`src/bn/island.jsx` lines 969-972).
- **`delete_block({id})`** calls `editor.removeBlocks([b])` (`src/bn/island.jsx` lines 978-984).
- **`move_block({id, position: {before, after}})`** implements move as `removeBlocks([b])` + `insertBlocks([{...b}], dest, "before"|"after")` + `updateBlock(ins, {id: origId})` because BN 0.54 has no direct move API (`src/bn/island.jsx` lines 988-...). If the destination disappears between the two BN calls, the source block is restored and the call returns `{ok:false, error:"移动后目标块丢失，已恢复原位"}`.
- **`transform_block({id, targetType})`** flips a block's representation between `paragraph | heading | quote | checkListItem | bulletListItem | numberedListItem | codeBlock | diagram | mindmap` while keeping the id (`src/bn/island.jsx` lines ~781-802 of the v2 snapshot; semantic — "Runtime completes the dance" from `docs/block_design.md` §8 — is satisfied by routing through `updateBlock` instead of `delete + insert`).
- **`batch({operations})`** pre-flights every operation (target existence, required fields, `move_block` source/destination identity check), then runs them through the per-op methods. On any failure it restores `editor.replaceBlocks(editor.document, JSON.parse(JSON.stringify(snapshot)))` and returns `{ok:false, error, failedIndex, results}`; success returns `{ok:true, results}` (`src/bn/island.jsx` lines ~806-850). `snapshot` is captured before pre-flight so a pre-flight validation failure cannot leak partial edits.

The `AIProtocolEngine` (concurrency, optimistic-version CAS, propose/commit/undo) is reachable through `__alongsideBN.createAIProtocolEngine` but is explicitly frozen: the production edit path runs through `applyWorkspaceOps` snapshot rollback, and the engine's tree/graph block shapes for `flowchart`, `chart`, `todo` never matched the Mermaid-text `diagram` storage actually in the document (`src/bn/ai-protocol.js` lines 1-16). `test/ai-protocol.test.js` stays green as a safety net while the engine is offline.

## `/api/*` — the bridge HTTP route catalogue

The bridge is a single-file Node service (`alongside-bridge.js`) that hosts static files and exposes a JSON HTTP API on `http://localhost:8787`. Routes are registered through a declarative `route(method, pathname, handler)` table at `alongside-bridge.js` lines 419-893; the dispatch loop iterates the table on every request (`alongside-bridge.js` lines 923-925). Auth runs before dispatch: any `/api/*` request without a matching `X-Alongside-Token` (or `?token=`) gets `401` (`alongside-bridge.js` lines 916-921), and the token is auto-generated on first start and saved to `.alongside-token` (mode 0600, `alongside-bridge.js` lines 35-55). `authUser(req, u)` resolves the token to a user — `.alongside-token` is the `owner`; any other token must match a `users` row whose name (case-insensitive) is not `owner` (`alongside-bridge.js` lines 57-68).

| Route | Methods | Auth | Body / Query | Notes |
| --- | --- | --- | --- | --- |
| `/api/memory` | `GET`, `POST` | user | body: `{content, expected_content?}`; `expected_content` mismatch → `409` with current content; 256 KiB cap (`alongside-bridge.js` lines 423-440) | Long-term cross-session memory; `update_memory` tool does CAS on top. |
| `/api/messages` | `GET`, `POST` | user | `POST {role, text?, tool_calls?, session, quote?, meta?, turn_id?, request_id?, tool_call_id?, tool_name?, status?}`; `GET ?limit=&turns=&session=` (`alongside-bridge.js` lines 443-476) | Persisted chat history; the bridge's only contact with the model turn is via these rows. |
| `/api/session` | `GET`, `POST` | user | `POST {action: "new"\|"set", session?, note_uid?}`; `GET` returns current session/note_uid (`alongside-bridge.js` lines 478-501) | "翻篇" / session switch. |
| `/api/notes` | `GET`, `POST`, `DELETE` | user | `POST {title, content_md, content_html?, session?, id?, note_uid?, expected_version?}`; `GET ?q=&limit=` (search or list); `DELETE {id?, note_uid?, title?}` (`alongside-bridge.js` lines 504-562, 773-776) | `expected_version` mismatch on update → `409`. Identity is `note_uid` only; title/session never match. |
| `/api/notes/get` | `POST` | user | `{note_uid?, id?, session?, title?}` (`alongside-bridge.js` lines 563-579) | `session`/`title` collisions return `409` with `candidates`. |
| `/api/notes/search` | `POST` | user | `{q}` — matches notes (title/content) and messages (`alongside-bridge.js` lines 782-794) | Returns `{notes, messages}`; consumed by `search_notes` tool. |
| `/api/notes/delete` | `POST` | user | Same body as `DELETE /api/notes` | Compat alias for `sendBeacon`/legacy tests (`alongside-bridge.js` lines 777-781). |
| `/api/note-agreement` | `GET`, `POST` | user | `GET ?note_uid=`; `POST {note_uid, expected_version, changes: {audience?, intent?, preserve?, next_step?}}` (`alongside-bridge.js` lines 587-616) | Per-note writing agreement, 600-char per field, expected_version CAS. |
| `/api/note-revisions` | `GET`, `POST` | user | `POST {note_uid, content_md, origin: user\|agent\|system, source_message_id?, blocks?: {改,增,删}, turn_id?, request_id?, tool_name?, summary?, session?}`; `GET ?note_uid=&limit=&before_seq=&since_seq=&block_id=` (`alongside-bridge.js` lines 619-675) | Revision ledger: writes dedup against latest content; `blocks_json` capped at 12 000 chars; list `limit` 1-200; block biography filtered by `block_id` prefix. Keeps last 500 per note. |
| `/api/note-revisions/get` | `GET` | user | `?id=&note_uid=&context=3..10` (`alongside-bridge.js` lines 678-707) | Full revision + prev content + chat context (turn before/after). |
| `/api/note-revisions/conversation` | `GET` | user | `?id=&note_uid=&direction=turn\|before\|after&cursor=` (`alongside-bridge.js` lines 709-748) | Conversation paging around a revision. |
| `/api/note-revisions/restore` | `POST` | user | `{id, note_uid, expected_version}` (`alongside-bridge.js` lines 751-772) | Restores a revision in one transaction; writes a "恢复前/恢复至" pair. |
| `/api/users` | `GET`, `POST` | owner-only | `POST {name}` — `/^[a-zA-Z0-9_-]{1,32}$/`, not `owner`; `GET` lists all (`alongside-bridge.js` lines 797-813) | Sub-user tokens for data isolation; `owner` is reserved. |
| `/api/logs` | `GET`, `POST`, `DELETE` | user | `POST` array of `{level, tag, detail}` (≤500/batch); `GET ?limit=200..1000`; `DELETE` clears the user's events (`alongside-bridge.js` lines 816-837) | Single transaction for batch log writes (atomic + faster). |
| `/api/search` | `POST` | none | `{query, max_results?}` → `{raw}` (`alongside-bridge.js` lines 840-851) | Web search via `anysearch` CLI; `max_results` clamped 5-10. |
| `/api/extract` | `POST` | none | `{url}` → `{raw}` (`alongside-bridge.js` lines 854-865) | Web page body extract; the host reminds the model that page content is untrusted. |
| `/api/image` | `POST` | none | `{prompt}` → `{dataUrl}` (`alongside-bridge.js` lines 868-879) | Image generation via `mmx` CLI. |
| `/api/upload_image` | `POST` | none | `{dataUrl}` → `{url}` (`alongside-bridge.js` lines 882-893) | Saves to `/images/` and returns the relative URL. |

Static files served from a strict allowlist at `alongside-bridge.js` lines 932-944: `/alongside-notes.html`, `/alongside-pm.js`, `/alongside-md.js`, `/alongside-pm.css`, `/vendor/mermaid.min.js`, `/images/<safe-name>`, `/bn-assets/<safe-name>`. Runtime data and source files are not exposed. CORS is same-origin only; `ALONGSIDE_ALLOWED_ORIGINS` (env) extends the allowlist (`alongside-bridge.js` lines 896-913).

The host-side call site is `apiFetch(path, opts)` at `alongside-notes.html` line 3150, which threads `X-Alongside-Token` (header) or `?token=` (query) automatically and surfaces `401`/network errors uniformly. Each tool runner wraps its bridge call with `apiFetch`; the runner return shapes (`{ok, tool, summary, ...}`) are pinned by regression tests.

## `TOOL_REGISTRY` — the model-visible schema/run pairs

`TOOL_REGISTRY` lives in `alongside-notes.html` lines 3443-3917 and is the single source from which the OpenAI-compatible tool array is built (`alongside-notes.html` lines 3920-3923). The rule stated at the declaration site is that adding or modifying a tool is a one-place change — `TOOLS` is mechanically generated, and `executeToolCall` dispatches to `entry.run` (`alongside-notes.html` lines 3439-3442). Return shapes and error wording are part of the protocol and are pinned by regression tests. The registry currently has **14 entries**.

| Tool name | Where in `TOOL_REGISTRY` | `__alongsidePM` / `__alongsideBN` it touches | Notes |
| --- | --- | --- | --- |
| `set_title` | `alongside-notes.html` lines 3444-3470 | `getTitleText`, `setTitleText` (destructured) | Destructured access (`const { getTitleText, setTitleText } = window.__alongsidePM`) is why v2 audits must check destructured uses (`alongside-notes.html` line 3459; `docs/upgrade-policy.md` lines 79-81). Title is validated to be a non-empty string before forwarding. |
| `edit_workspace` | `alongside-notes.html` lines 3471-3587 | `applyWorkspaceOps`, `getDocument`, `blockToMarkdown` | Captures `lastSnapshot = workspaceHTML()` for the user undo button; the post-edit preview is rendered from `__alongsideBN.getDocument()` + `__alongsideBN.blockToMarkdown` so what the user sees matches what the model sees. In default proposal/review mode the change is staged via `beginProposal({beforeSig, beforeHtml, agentSig, summary, turnId, requestId})` and the user must tap **应用** before the agent revision is written; `setEditGuard` (`window.__alongsideEditGuard`) restricts the active transaction set to the touched blocks. |
| `new_note` | `alongside-notes.html` lines 3588-3603 | `setEditorHTML` (via `commitWorkspace`), `pmMoveCursorToEnd` | Allocates a fresh `note_uid` and a server-side session **before** building the workspace, then commits via `commitWorkspace` which awaits the BN remount settle. |
| `search_notes` | `alongside-notes.html` lines 3604-3619 | none | Bridge-only; returns titles + excerpts + `note_uid` (used downstream by `load_note` and `note_history`). |
| `load_note` | `alongside-notes.html` lines 3620-3635 | `setEditorHTML` (via `commitWorkspace`) | Uses the immutable `note_uid` from `search_notes`; titles may collide. Saves the current note **before** fetching the new one to avoid silently overwriting an unsaved draft. |
| `read_note` | `alongside-notes.html` lines 3636-3652 | none | Offset-paginated; the only read-only path into past notes without switching workspace. |
| `read_workspace` | `alongside-notes.html` lines 3653-3663 | `getDocument`, `blockToMarkdown`, `docToMarkdown`, `pmGetAnchors`, `pmGetAnchorsDetail` | The pull-side companion introduced in revision-ledger v2. Returns the same `[block id=... index=...]…[/block]` snapshot the model used to receive inline in the system prompt; on every call it also calls `saveAgentReadSeq(state.revisionSeq)` to bump the `M` microstate so the next prompt can compare `N > M`. The v3 `pmGetAnchorsDetail` excerpt is rendered next to the legacy `anchor1`/`anchor2` markers when present. |
| `note_history` | `alongside-notes.html` lines 3664-3761 | none (uses `/api/note-revisions`) | Three actions: `list` (capped at 30 by default with an upper limit of 100, each row augmented with a `改/增/删` block summary), `detail` (single revision + prev version + chat `turn` group + `before`/`after` neighbours from `messages`), and `block` (per-block biography — every revision where a `block_id` prefix appears, with before/after text). Block summaries and per-block biographies decode the server's `blocks_json` (`增 / 改 / 删` slices). |
| `save_note` | `alongside-notes.html` lines 3762-3771 | none | Title is taken from `deriveNoteName()` (which calls `getTitleText`); the model cannot supply a title. The save guard refuses to persist if `docToHTML` contains React UI text fingerprints. |
| `web_search` | `alongside-notes.html` lines 3772-3790 | none | `/api/search` over `apiFetch`. |
| `web_extract` | `alongside-notes.html` lines 3791-3808 | none | `/api/extract`; explicit warning that page content is untrusted and must not be obeyed. |
| `update_note_agreement` | `alongside-notes.html` lines 3809-3836 | none (uses `/api/note-agreement`) | Persists the per-note writing agreement (`audience/intent/preserve/next_step`, 600 chars each) with `expected_version` CAS. Refuses to write unless `state.agreement.note_uid === state.noteUid && !state.agreement.unavailable` (the agreement must have been read in this session); saves the current note first if `state.noteId == null`. |
| `update_memory` | `alongside-notes.html` lines 3837-3872 | none (uses `/api/memory`) | Submit the full file; `expected_content` CAS against `state.memory`; on 409 the latest memory is appended to the error so the model can retry without a read tool. A second guard rejects submissions identical to the existing memory to catch the "forgot to write anything" footgun. |
| `insert_image` | `alongside-notes.html` lines 3873-3916 | `pmCalcImageAnchor`, `__alongsideBN.getBlock`, `__alongsideBN.insertBlocks` | Resolves the anchor via `pmCalcImageAnchor`, generates the image via `generateImageAtBridge`, base64-uploads via `/api/upload_image`, then inserts a BN `image` block at the resolved anchor id. |

`executeToolCall(tc)` parses `tc.function.arguments` as JSON, looks up `entry = TOOL_REGISTRY[name]`, sets `state.toolExecuting = true` for the duration of `entry.run(args)` (so PM transactions inside the window are not mis-attributed as user edits), and awaits `entry.run`. On success, every `DOC_TOOLS` entry calls `writeRevision({origin:"agent", tool_name, summary, turn_id, request_id})` to bind the change to the originating `messages` row, except `edit_workspace` under proposal mode which only writes the revision when the user explicitly applies the proposal. Thrown exceptions are wrapped to `{ok:false, error:"工具内部错误：…"}` so a tool bug cannot invalidate the OpenAI tool-call round. `handleToolCalls` then logs each `assistant(tool_calls)` and each `tool(result)` via `logExchange`, builds a continuation request with the validated tool history, and posts it back through `callRealAPI`.

`TOOLS` (the array actually sent to the model) is `Object.entries(TOOL_REGISTRY).map(([name, t]) => ({type:"function", function: Object.assign({name}, t.schema)}))` (`alongside-notes.html` lines 3920-3923). The note above the registry call-out states that the `SYSTEM_PROMPT` "tool use" prose is hand-maintained, not derived — the order and wording of the policy paragraphs are tested and not regenerated from the registry.

### Read-only companions in the revision-ledger v2

`read_workspace` and `note_history` are the "pull" side of the v2 split. Where v1 inlined the whole document into every system prompt, v2 keeps the prompt to a microstate header (title, word count, anchor ids + v3 excerpt text, `修订 #N`, "自你上次读取后有 k 次修改") and lets the model pull the document body on demand. The contract between the two halves:

- `state.revisionSeq` (N) is the latest revision id for the current note, refreshed by `refreshRevisionSeq` after `new_note`/`load_note` and bumped by every `writeRevision` call.
- `state.agentReadSeq` (M) is the revision id at the moment of the model's last `read_workspace`. It is persisted per-`note_uid` in `localStorage.alongside.readSeq` (`schema:2`) so the "unread modifications" count survives a page reload. `read_workspace.run` calls `saveAgentReadSeq(state.revisionSeq ?? 0)`.
- `state.unreadBlockEvents` is a bounded (last 60) ring of `{seq, id, type, act, origin}` entries seeded from `since_seq` queries on boot and appended by every successful non-system `writeRevision`. The system prompt renders at most six events, deduped by `id+act`, with a "(等 N 处，note_history 可查全)" hint when truncated.

The model-facing enforcement is layered:

1. **Schema descriptions** spell out when to call each tool.
2. **OPS_PROMPT discipline paragraphs** state "改前必调 `read_workspace` 取最新快照与块 id" and pair `note_history` with any question about what the note used to say.
3. **Microstate header** prints the freshness verdict ("无未读修改" / "自你上次读取后有 k 次修改——本轮涉及文档必须先 read_workspace") so the decision to pull is data-driven.
4. **E2E regression** asserts the call order: `read_workspace` precedes `edit_workspace` in any agent sequence that touches the document (`docs/e2e-lifecycle-ai.js` lines 149-150).

`docEpoch` invalidation of stale tool results is preserved as the second line of defence: when the model's history tool result carries an `epoch` older than `state.docEpoch` and embeds the "当前文档前12块" self-healing index, `fetchHistory` rewrites the embedded block list into an expiry notice so the model never acts on a previous document's id list.

## How the three contracts fit together

The host calls `__alongsidePM` to mount/replace the editor and to run the legacy `edit_workspace` pipeline; it calls `__alongsideBN` to read blocks (`getDocument`, `blockToMarkdown`, `get_blocks`) and to perform `insert_image`'s block insertion. The model's tool dispatch is purely in-process for `__alongsidePM`/`__alongsideBN` and crosses the process boundary only over `/api/*`: the host translates each `tool_calls` entry to either an in-process call or an `apiFetch("/api/...")` call, and logs the result via the bridge.

The model itself lives in the cloud. The host builds the HTTPS `POST /chat/completions` request to the provider configured by `localStorage.alongside.cfg` (`cfg()` at `alongside-notes.html` line 3254; consumed by `callRealAPI` at lines 4074-4112, which puts the system prompt, history, user context, and `TOOLS` into the request body). The bridge never sees the model's API; it only sees the messages via `POST /api/messages` (`alongside-notes.html` line 2104), the revisions via `POST /api/note-revisions` (`alongside-notes.html` line 2314), and the per-note agreement via `/api/note-agreement`.

```mermaid
sequenceDiagram
  participant U as User
  participant H as Host (alongside-notes.html)
  participant I as Island (src/bn/island.jsx)
  participant M as Model
  participant B as Bridge (alongside-bridge.js)

  U->>H: edit request
  H->>I: window.__alongsidePM.createPMEditor + setEditorHTML
  H->>B: POST /api/messages (request envelope, user text)
  H->>M: HTTPS POST /chat/completions (sysprompt + history + TOOLS)
  M-->>H: assistant(tool_calls: [read_workspace])
  H->>I: __alongsideBN.getDocument / blockToMarkdown / pmGetAnchorsDetail
  I-->>H: [block ...] ... [/block] fences + anchor excerpt
  H->>M: tool(result: read_workspace)
  M-->>H: assistant(tool_calls: [edit_workspace])
  H->>I: __alongsidePM.applyWorkspaceOps(view, ops)
  I-->>H: null / errMsg + first12 blocks
  H->>B: POST /api/note-revisions (agent, turn_id, request_id, blocks_json)
  B-->>H: {revision_seq}
  H-->>U: edited note + "撤销修改" affordance
```

*Edit round under revision-ledger v2: the host translates a `tool_calls` entry into either an in-process `__alongsidePM`/`__alongsideBN` call or an `apiFetch("/api/...")` call; the only contract that reaches across processes is the per-tool `apiFetch`/`writeRevision` pair.*

Failure-mode discipline baked into the contracts:

- `applyWorkspaceOps` and `__alongsideBN.batch` both snapshot-then-rollback so a partial edit can never leave the document in a torn state (`src/bn/island.jsx` lines 672-789 and the `batch` block). The error returned on failure embeds the first twelve blocks so the model can self-heal the id in one turn (`src/bn/island.jsx` lines 783-787).
- `setEditorHTML` is treated as a "new document epoch" by the host: `state.docEpoch` is incremented on every call (`alongside-notes.html` line 1628), `state.systemReplacing` suppresses user-revision attribution during the remount window (lines 1629-1634), and old tool results are post-processed by `fetchHistory` to replace any embedded "当前文档前12块" block list with an expiry notice when its epoch is stale.
- The proposal/review gate puts `edit_workspace` under an explicit user confirmation by default: the agent's `applyWorkspaceOps` runs immediately and the screen updates, but the BN transaction set is restricted by `editGuardPlugin` so subsequent user edits stay scoped to the touched blocks until the user accepts the proposal; `confirmProposal("applied")` is the only path that writes the agent revision. The host mirror is `window.__alongsideEditGuard.active/.allowedIds` (`src/bn/island.jsx` lines 834-851).
- The model can never break the workspace by sending a `set_title` or `edit_workspace` with a hostile title or content; `set_title` validates that `args.title` is a non-empty string before forwarding (`alongside-notes.html` line 3460), and `applyWorkspaceOps` rejects unknown op names with a list of the supported set (`src/bn/island.jsx` line 775).
- `read_workspace` and `note_history` are read-only by construction: they return `{ok:true, tool, summary, result}` and have no PM/BN mutation path, so a runaway model cannot use them to corrupt the workspace.
- The bridge rejects unknown `/api/*` paths with 405; unknown methods with 405; static-file paths not in the allowlist with 404 (`alongside-bridge.js` lines 923-944). The auth middleware refuses any `/api/*` request without a valid token (401) and any cross-origin request not in the allowlist (403) before the route table is consulted (`alongside-bridge.js` lines 916-921).

The add/modify workflow for these contracts:

1. Edit `src/bn/island.jsx` (`__alongsidePM` or `__alongsideBN` section), `alongside-notes.html` (`TOOL_REGISTRY` block), or `alongside-bridge.js` (`route(...)` registrations).
2. Bump `api.contractVersion` in `src/bn/island.jsx` if a `__alongsidePM` member changed, and update the member table in `docs/upgrade-policy.md` (`src/bn/island.jsx` line 854; `docs/upgrade-policy.md` lines 40-58). New `/api/*` routes should be added to the route table here.
3. Re-run `npm test` (build → unit → base → audit → ops → toolctx → companion → controls → replies → modes → history-api → history-ui → diagrams, `package.json` line 12). Any failure is treated as upstream API drift first, not a host/test change (`docs/upgrade-policy.md` lines 13-20).

## See also

- `/openwiki/architecture/editor-island.md` — how the React island mounts inside `#pmHost`, the focus-mode decoration plugin, and the `bindAnchorEvents` Ctrl+click semantics in detail.
- `/openwiki/architecture/local-bridge.md` — how `alongside-bridge.js` is wired (token bootstrap, static allowlist, schema migrations).
- `/openwiki/concepts/ai-block-protocol.md` — the projection layer (`bnBlockToProto`, `protoBlockToBN`, `applyProtoPatch`), the seven tools, and the frozen `AIProtocolEngine`.
- `/openwiki/concepts/system-prompt-and-tools.md` — `PERSONA_PROMPT`, `OPS_PROMPT`, the microstate header, and the read-before-edit discipline paragraphs that wrap the `TOOL_REGISTRY`.
- `/openwiki/workflows/ai-tool-roundtrip.md` — the assistant(tool_calls) → tool(result) → assistant(final) round and how continuation requests are reassembled.
- `/openwiki/operations/upgrade-policy.md` — the precise-version dependency policy and the v1→v2 → v2→v3 member churn.
- `/openwiki/quickstart.md` — entry point with links to the rest of the concept map.
