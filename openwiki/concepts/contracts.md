---
type: concept
title: Contracts — __alongsidePM, __alongsideBN, TOOL_REGISTRY
description: The three public seams alongside exposes — the v2 editor contract on window.__alongsidePM, the AI Block Protocol tool surface on window.__alongsideBN, and the TOOL_REGISTRY schema/run pairs the model sees — and the rules that govern their evolution.
tags: [alongsidepm, alongsidebn, tool-registry, contract-version, ai-block-protocol, blocknote]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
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
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Contracts: `__alongsidePM`, `__alongsideBN`, `TOOL_REGISTRY`

alongside is a single-page app in which the host page (`alongside-notes.html`) and the editor island (`src/bn/island.jsx`) live in the same DOM but speak to each other only through a tiny set of browser globals. The model, hosted by the host page, talks back through a third seam — the `TOOL_REGISTRY`. This page is the single-source index for those three contracts: their members, their responsibilities, the rules that govern change, and the failure modes that have already been designed around.

Two design rules apply to every contract on this page:

- **`contractVersion = 2` is the v2 stable boundary.** Every method add/remove/semantics change on `__alongsidePM` must bump `api.contractVersion = 2` in `src/bn/island.jsx` and update the member list in `docs/upgrade-policy.md` (`src/bn/island.jsx` lines 548-550; `docs/upgrade-policy.md` lines 32-58).
- **Capability probing, not feature detection.** The host probes `__alongsidePM.supports(name)` and degrades gracefully when a method is missing or older (`alongside-notes.html` lines 3847-3852; `docs/upgrade-policy.md` lines 35-37). A missing `contractVersion` is a console warning, never a hard failure (`alongside-notes.html` lines 3847-3852).

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart LR
  subgraph Host["alongside-notes.html"]
    H1[PM consumer: setEditorHTML, settle, applyWorkspaceOps]
    H2[BN consumer: getDocument, blockToMarkdown, insertBlocks]
    H3[Model dispatch: TOOL_REGISTRY.run]
  end
  subgraph Island["src/bn/island.jsx<br/>BlockNote React island"]
    I1["window.__alongsidePM (contractVersion=2)"]
    I2["window.__alongsideBN (AI Block Protocol tools)"]
  end
  subgraph Protocol["src/bn/ai-protocol.js"]
    P1[bnBlockToProto / protoBlockToBN / applyProtoPatch]
    P2["AIProtocolEngine (FROZEN)"]
  end
  H1 --> I1
  H2 --> I2
  H3 --> I1
  H3 --> I2
  I2 --> P1
  P2 -.reachable via __alongsideBN.createAIProtocolEngine only.-> P2
```

## `window.__alongsidePM` — the v2 host/island contract

`window.__alongsidePM` is the only seam the host page crosses to mount, replace, read, and shape the editor document. The member list is canonicalized in `docs/upgrade-policy.md` lines 40-58; the production object is assembled in `src/bn/island.jsx` lines 241-545 and stamped with `api.contractVersion = 2` at line 549.

### Lifecycle and mount

- **`createPMEditor(host, seedHtml, {onTransaction, onReplaced})`** synchronously creates a React root inside `host`, stores `seedHtml` as `ctx.pendingHtml`, and returns a `shell` (`src/bn/island.jsx` lines 243-254). The host then sets `window.pmView = shell` and reads the BN view from it.
- **`setEditorHTML(html)`** performs a hard remount: it bumps `ctx.remountCounter`, calls `React.createRoot.render` with a fresh key, and returns `true` synchronously; the actual document lands asynchronously (`src/bn/island.jsx` lines 257-264). The host treats the call as the new document epoch (`state.docEpoch++`, `alongside-notes.html` line 1156).
- **`settle()`** returns `Promise.resolve(true)` once `ctx.settled` flips, otherwise enqueues a resolver that fires inside `markSettled()` (`src/bn/island.jsx` lines 32-37, 267). The host must `await __alongsidePM.settle()` after every `setEditorHTML` — `alongside-notes.html` line 1161 calls it from the page-level `setEditorHTML` adapter, and `alongside-notes.html` lines 1158-1162 mark the new-note race as the original symptom this was added to fix.

### Title, doc read/write, and selection

- **`getTitleText()` / `setTitleText(view, text)` / `pmCurrentParaText()`** — title is the first block if it is a heading (`src/bn/island.jsx` lines 268-271). `set_title` in the model destructures the method as `const { setTitleText } = window.__alongsidePM` (`alongside-notes.html` line 2470) — that destructuring is the reason a member-list audit must check full name, aliased name, and destructured use (`docs/upgrade-policy.md` lines 69-71).
- **`docToMarkdown()` / `docToHTML()`** — Markdown is split so `diagram` and `mindmap` blocks emit Mermaid fences while standard blocks go through BN's lossy serializer (`src/bn/island.jsx` lines 279-305). `docToHTML()` is the canonical persistence shape for `content_html` (`alongside-notes.html` lines 1203-1208).
- **`pmSelectionText()` / `pmHasSelection()` / `pmSetFocus(view, on)` / `pmMoveCursorToEnd()`** — selection is read off the BN `view` (`src/bn/island.jsx` lines 313-339); `pmSetFocus` only calls `editor.focus()` when there is no existing cursor so it does not clobber a test-set or user-set position (`src/bn/island.jsx` lines 320-329).
- **`pmFlashByQuote(view, q)`** — used by the page to scroll-and-highlight a quoted block; the host calls it via `findParaByQuote` (`alongside-notes.html` lines 1317-1322).

### Anchors and image insertion

- **`pmGetAnchors()`** returns `{a, b}` of BN block ids (`src/bn/island.jsx` line 342). Setting and clearing anchors is intentionally **not** an API; it is a Ctrl+click handler inside the island (`bindAnchorEvents`, `src/bn/island.jsx` lines 181-212). The semantics are: clicking an already-anchored block clears that anchor; clicking a `.anchor-badge` clears its specific slot.
- **`pmCalcImageAnchor(anchorPos, paraText)`** resolves `insert_image` to a block id (`src/bn/island.jsx` lines 344-358). `anchorPos === 1|2` checks the saved anchor; on miss, the first 24 characters of `paraText` are matched against block plain text. The page-level `insert_image` runner in `TOOL_REGISTRY` calls this and then `__alongsideBN.insertBlocks([{type:"image", props:{url, caption}}], ref, "after")` (`alongside-notes.html` lines 2746-2763).
- **`pmFocusTrailing()`** appends an empty paragraph at the document end and focuses it (`src/bn/island.jsx` lines 361-374).

### Batch `edit_workspace` and format toolbar

- **`applyWorkspaceOps(view, ops)`** is the host bridge for `edit_workspace`'s 11-op pipeline. The contract is the same as `__alongsideBN.batch` semantics — `JSON.parse(JSON.stringify(editor.document))` snapshot before the first op, full-document rollback via `editor.replaceBlocks(editor.document, snapshot)` on any throw, error string returns `null` on success (`src/bn/island.jsx` lines 385-502). The 11 ops are `replace | replace_range | replace_text | delete | insert_before | insert_after | move_before | move_after | append | prepend | replace_all` (`src/bn/island.jsx` line 488). On failure the returned string embeds the first twelve blocks as `[id]text` so the model can self-heal with a new id without re-reading the snapshot (`src/bn/island.jsx` lines 497-501). The host `edit_workspace` runner captures `lastSnapshot` for the user-visible undo button (`alongside-notes.html` lines 2514, 2534).
- **`pmToggleMark(view, mark, param)` / `pmToggleBulletList()` / `pmApplyHeading(view, cls)`** — formatting toolbar routed from `execFmt`/`applyHeading` in the host (`alongside-notes.html` lines 3453-3467). `pmToggleMark` supports `bold | italic | underline | strike | code | highlight` (with optional color param) (`src/bn/island.jsx` lines 504-511).
- **`resetHistory()` / `ensurePMBlockIds()`** are no-op stubs kept because old call sites still reference them; undo-stack isolation is now provided by `setEditorHTML`'s hard remount, and BN blocks already have stable ids (`src/bn/island.jsx` lines 379-380; `docs/upgrade-policy.md` line 52).
- **`htmlToDoc(html)`** is the legacy adapter that just delegates to `setEditorHTML` and returns an empty doc placeholder, so old PM-style callers can keep their `replaceWith(0, doc.content.size, ...)` dispatch (`src/bn/island.jsx` lines 541-544).
- **`TextSelection`** is `null` by design; older PM-selection callers in the host check for it before dispatching (`src/bn/island.jsx` line 541; `alongside-notes.html` line 3722).
- **`contractVersion` / `supports(name)`** are stamped at the end of the `api` object so the version check sees a fully populated surface (`src/bn/island.jsx` lines 548-550).

The host reads `window.__alongsidePM.contractVersion` after the bundle loads; a missing or older version is a `console.warn`, not a hard failure, with the comment that missing methods will fail at their own call sites with their own guards (`alongside-notes.html` lines 3847-3852).

### v1 → v2 deletions

The 2026-09 cleanup dropped dead members from the v1 contract: `schema`, `workspaceHTMLAlias`, `pmSetAnchor`, `pmClearAnchors`, `currentPMBlock`, `setMdToPMConverter`, `htmlToFragment`, plus the `__alongsidePM.anchorKey` references that pointed at the old PM editor's plugin key (`docs/upgrade-policy.md` lines 60-67). The methodology noted in the policy is that member-status checks must look at the full name, the `const PM = window.__alongsidePM; PM.X` aliased form, and the destructured `const { X } = window.__alongsidePM` form — `setTitleText` was recovered from a destructuring call site during the audit (`docs/upgrade-policy.md` lines 69-71).

## `window.__alongsideBN` — the AI Block Protocol tool surface

`window.__alongsideBN` is the projection layer that exposes the BN document to the model as a flat `{id, type, data}` block tree. It is assembled at `src/bn/island.jsx` lines 560-762 and consumes `src/bn/ai-protocol.js` lines 23-102 (`bnBlockToProto`, `protoBlockToBN`, `applyProtoPatch`) for the bidirectional mapping. The conceptual separation between "Agent expresses intent" and "Runtime owns rendering/layout/persistence" is laid out in `docs/block_design.md` lines 19-28.

### Core helpers

- **`ready()`** reports whether the editor is mounted (`src/bn/island.jsx` line 561); the host gates loaders on `window.__alongsideBN.ready()` becoming truthy (e.g. `docs/e2e/real-full-scenario.js` line 74).
- **`get _editor()`** is the inspection handle for debugging and for the projection layer's internal use (`src/bn/island.jsx` line 562).
- **`blockToMarkdown(b)`** is the per-block, AI-readable Markdown serializer. `diagram` becomes a Mermaid fence, `mindmap` is emitted as a Mermaid mindmap (historical legacy content unifies to the Mermaid form), and standard blocks go through BN's lossy serializer (`src/bn/island.jsx` lines 565-580). The host's `edit_workspace` runner uses this for its post-edit segment preview (`alongside-notes.html` lines 2522, 2546).
- **`getDocument()`** returns the BN document array (`src/bn/island.jsx` line 581); the host's snapshot builder at `alongside-notes.html` line 2789 and the post-edit `preInfo`/`afterTop` indexers both consume it.
- **`toMarkdown`** aliases `api.docToMarkdown` so the same AI-readable serialization is available from the BN side (`src/bn/island.jsx` line 582).
- **`insertBlocks(blocks, reference, pos)` / `updateBlock(id, patch)` / `deleteBlock(id)`** are raw BN passthroughs (`src/bn/island.jsx` lines 583-591). `insert_image` uses `insertBlocks` directly after computing the anchor block id (`alongside-notes.html` lines 2761-2763).

### Projection plumbing

- **`_protoBlock(b, includeData)`** wraps `bnBlockToProto` and is what every tool call uses to convert a BN block back to the protocol shape (`src/bn/island.jsx` line 596; backed by `src/bn/ai-protocol.js` lines 23-45).
- **`_protoToBN(p, keepId)`** wraps `protoBlockToBN`. `keepId` propagates the original id to the produced BN block so `update_block` retains identity (`src/bn/island.jsx` line 597; `src/bn/ai-protocol.js` lines 47-86). The table branch (lines 60-80) is load-bearing: without it `update_block` on a `table` block falls through to the default paragraph constructor and the table is silently destroyed to an empty paragraph.
- **`_applyPatch(b, patch)`** wraps `applyProtoPatch` — writes `data.*` and `props.*` paths to nested objects, anything else to the top level (`src/bn/island.jsx` line 598; `src/bn/ai-protocol.js` lines 89-102).
- **`protocol` / `toAIContext` / `createAIProtocolEngine`** re-export the frozen `AIProtocol` module surface. `createAIProtocolEngine` is reachable for inspection but is not wired into the live editor (`src/bn/island.jsx` lines 592-594; freeze marker at `src/bn/ai-protocol.js` lines 1117-1122).
- **`getSlashMenuItems(editor, query)`** returns the merged default + alongside advanced-block items, optionally filtered by case-insensitive substring on title/aliases/subtext (`src/bn/island.jsx` lines 601, 765-776).

### The seven protocol tools

The seven tool methods on `__alongsideBN` are the surface `docs/block_design.md` v0.1 §4-9 specifies. Each wraps `_protoBlock`/`_protoToBN`/`_applyPatch` and delegates the actual BN call to the matching raw helper.

- **`get_blocks({ids?, includeData?})`** filters `editor.document` by `ids` when provided and projects each block through `_protoBlock` (`src/bn/island.jsx` lines 607-616). `includeData=false` returns `{id, type}` only, which `bnBlockToProto` honors by returning early at `src/bn/ai-protocol.js` lines 26-27.
- **`insert_block({position: {before, after}, block: {type, data}})`** converts the protocol block via `_protoToBN`, locates the reference by id, defaults to "after the last block" when `position` is empty, and inserts via `editor.insertBlocks` (`src/bn/island.jsx` lines 619-637). Returns `{ok:true, block}` with the freshly projected block so the caller sees the canonical id.
- **`update_block({id, patch})`** projects the target, applies the patch, rebuilds via `_protoToBN(next, id)` to preserve identity, and calls `editor.updateBlock` (`src/bn/island.jsx` lines 640-656). **Refuses to change the type of a block whose original type is outside the safe list** `["paragraph","heading","quote","checkListItem","bulletListItem","numberedListItem","codeBlock","diagram","mindmap","image","table"]` — the rationale is that types like `file`/`video`/`audio`/`toggleListItem` have no projection constructor, so a "patch" that changes type would silently destroy the block's content (`src/bn/island.jsx` lines 648-652).
- **`delete_block({id})`** calls `editor.removeBlocks([b])` (`src/bn/island.jsx` lines 659-665).
- **`move_block({id, position: {before, after}})`** implements move as `removeBlocks([b])` + `insertBlocks([{...b}], dest, "before"|"after")` + `updateBlock(ins, {id: origId})` because BN 0.54 has no direct move API (`src/bn/island.jsx` lines 669-689). If the destination disappears between the two BN calls, the source block is restored to the document head and the call returns `{ok:false, error:"移动后目标块丢失，已恢复原位"}`.
- **`transform_block({id, targetType})`** flips a block's representation between `paragraph | heading | quote | checkListItem | bulletListItem | numberedListItem | codeBlock | diagram | mindmap` while keeping the id (`src/bn/island.jsx` lines 692-713). The semantic ("Runtime completes the dance" from `docs/block_design.md` §8) is satisfied by routing through `updateBlock` instead of `delete + insert`.
- **`batch({operations})`** pre-flights every operation (target existence, required fields, `move_block` source/destination identity check), then runs them through the per-op methods. On any failure it restores `editor.replaceBlocks(editor.document, JSON.parse(JSON.stringify(snapshot)))` and returns `{ok:false, error, failedIndex, results}`; success returns `{ok:true, results}` (`src/bn/island.jsx` lines 717-761). `snapshot` is captured before pre-flight so a pre-flight validation failure cannot leak partial edits.

The `AIProtocolEngine` (concurrency, optimistic-version CAS, propose/commit/undo) is reachable through `__alongsideBN.createAIProtocolEngine` but is explicitly frozen: the production edit path runs through `applyWorkspaceOps` snapshot rollback, and the engine's tree/graph block shapes for `flowchart`, `chart`, `todo` never matched the Mermaid-text `diagram` storage actually in the document (`src/bn/ai-protocol.js` lines 1117-1122; `src/bn/ai-protocol.js` lines 1-16; design rationale in `docs/design-decisions.md` §11). `test/ai-protocol.test.js` stays green as a safety net while the engine is offline.

## `TOOL_REGISTRY` — the model-visible schema/run pairs

`TOOL_REGISTRY` lives in `alongside-notes.html` lines 2454-2774 and is the single source from which the OpenAI-compatible tool array is derived (`alongside-notes.html` lines 2776-2780). The rule stated at the declaration site is that adding or modifying a tool is a one-place change — `TOOLS` is mechanically generated, and `executeToolCall` dispatches to `entry.run` (`alongside-notes.html` lines 2449-2453, 1854-1864). Return shapes and error wording are part of the protocol and are pinned by regression tests (`alongside-notes.html` lines 1851-1853).

The eleven entries are:

| Tool name | Where in `TOOL_REGISTRY` | `__alongsidePM` / `__alongsideBN` it touches | Notes |
| --- | --- | --- | --- |
| `set_title` | `alongside-notes.html` lines 2455-2481 | `getTitleText`, `setTitleText` (destructured) | Destructured access (`const { getTitleText, setTitleText } = window.__alongsidePM`) is why v2 audits must check destructured uses (`alongside-notes.html` line 2470; `docs/upgrade-policy.md` lines 69-71). |
| `edit_workspace` | `alongside-notes.html` lines 2482-2581 | `applyWorkspaceOps`, `getDocument`, `blockToMarkdown` | Captures `lastSnapshot` for the user undo button (`alongside-notes.html` line 2534); the post-edit preview is rendered from `__alongsideBN.getDocument()` + `__alongsideBN.blockToMarkdown` so what the user sees matches what the model sees (`alongside-notes.html` lines 2538-2574). |
| `new_note` | `alongside-notes.html` lines 2582-2597 | `pmMoveCursorToEnd` (via `commitWorkspace` + `setEditorHTML`) | Generates a fresh `note_uid` and switches session before the tool returns so the next continuation sees the new identity (`alongside-notes.html` lines 3703-3724). |
| `search_notes` | `alongside-notes.html` lines 2598-2613 | none | Bridge-only; returns titles + excerpts. |
| `load_note` | `alongside-notes.html` lines 2614-2629 | `setEditorHTML` (via `commitWorkspace`) | Uses the immutable `note_uid` from `search_notes`; titles may collide. |
| `read_note` | `alongside-notes.html` lines 2630-2646 | none | Offset-paginated; the only read-only path into past notes without switching workspace. |
| `save_note` | `alongside-notes.html` lines 2647-2656 | none | Title is taken from `deriveNoteName()` (which calls `getTitleText`); the model cannot supply a title. |
| `web_search` | `alongside-notes.html` lines 2657-2675 | none | `/api/search` over `apiFetch`. |
| `web_extract` | `alongside-notes.html` lines 2676-2693 | none | `/api/extract`; explicit warning that page content is untrusted and must not be obeyed (`alongside-notes.html` line 2678). |
| `update_memory` | `alongside-notes.html` lines 2694-2729 | none | Submit the full file; `expected_content` CAS against `state.memory`; on 409 the latest memory is appended to the error so the model can retry without a read tool (`alongside-notes.html` lines 2714-2718). |
| `insert_image` | `alongside-notes.html` lines 2730-2773 | `pmCalcImageAnchor`, `__alongsideBN.insertBlocks` | Resolves the anchor via `pmCalcImageAnchor`, generates the image via `generateImageAtBridge`, base64-uploads via `/api/upload_image`, then inserts a BN `image` block at the resolved anchor id (`alongside-notes.html` lines 2742-2763). |

`executeToolCall(tc)` parses `tc.function.arguments` as JSON, looks up `entry = TOOL_REGISTRY[name]`, and awaits `entry.run(args)`. Returns are wrapped in `{ok, tool, ...}`; thrown exceptions become `{ok:false, error:"工具内部错误：..."}` so a tool bug cannot invalidate the OpenAI tool-call round (`alongside-notes.html` lines 1854-1864, 1886-1892). `handleToolCalls` then logs each `assistant(tool_calls)` and each `tool(result)` via `logExchange`, builds a continuation request with the validated tool history, and posts it back through `callRealAPI` (`alongside-notes.html` lines 1865-1931).

`TOOLS` (the array actually sent to the model) is `Object.entries(TOOL_REGISTRY).map(([name, t]) => ({type:"function", function: Object.assign({name}, t.schema)}))` (`alongside-notes.html` lines 2776-2780). The note above the registry call-out states that the `SYSTEM_PROMPT` "tool use" prose is hand-maintained, not derived — the order and wording of the policy paragraphs are tested and not regenerated from the registry (`alongside-notes.html` lines 2451-2453).

## How the three contracts fit together

The host calls `__alongsidePM` to mount/replace the editor and to run the legacy `edit_workspace` pipeline; it calls `__alongsideBN` to read blocks (`getDocument`, `blockToMarkdown`, `get_blocks`) and to perform `insert_image`'s block insertion. The model's tool dispatch is purely in-process: the host translates each `tool_calls` entry to either a `__alongsidePM`/`__alongsideBN` call or an `apiFetch("/api/...")` call, and logs the result via the bridge. There is no proxy of model calls through the bridge; the model talks to its provider directly over HTTPS using the URL/key/model stored in `localStorage`, and the bridge only sees the messages via `POST /api/messages` (`alongside-notes.html` line 2911; `openwiki/architecture/overview.md` lines 27-30).

The system prompt the model sees (`buildSystemPrompt`, `alongside-notes.html` lines 2782-2823) includes the workspace as block-id-tagged `[block id="..." index="..." anchor1 anchor2]…[/block]` fences. The post-edit preview in `edit_workspace`'s summary reuses the same `blockToMarkdown` serializer as the snapshot so what the user sees on the screen and what the model reads in the system prompt agree on the same Markdown vocabulary (`alongside-notes.html` lines 2538-2546, 2795).

Failure-mode discipline baked into the contracts:

- `applyWorkspaceOps` and `__alongsideBN.batch` both snapshot-then-rollback so a partial edit can never leave the document in a torn state (`src/bn/island.jsx` lines 385-502, 717-761). The error returned on failure embeds the first twelve blocks so the model can self-heal the id in one turn (`src/bn/island.jsx` lines 497-501).
- `setEditorHTML` is treated as a "new document epoch" by the host: `state.docEpoch` is incremented on every call, and old tool results are post-processed by `fetchHistory` to replace any embedded "当前文档前12块" block list with an expiry notice when its epoch is stale, so the model never acts on a previous document's id list (`alongside-notes.html` lines 1076, 2850-2864).
- The model can never break the workspace by sending a `set_title` or `edit_workspace` with a hostile title or content; `set_title` validates that `args.title` is a non-empty string before forwarding (`alongside-notes.html` lines 2471-2472), and `applyWorkspaceOps` rejects unknown op names with a list of the supported set (`src/bn/island.jsx` line 488).

The add/modify workflow for these contracts:

1. Edit `src/bn/island.jsx` (`__alongsidePM` or `__alongsideBN` section) or `alongside-notes.html` (`TOOL_REGISTRY` block).
2. Bump `api.contractVersion` in `src/bn/island.jsx` if a `__alongsidePM` member changed, and update the member table in `docs/upgrade-policy.md` (`src/bn/island.jsx` lines 548-550; `docs/upgrade-policy.md` lines 32-58).
3. Re-run `npm test` (build → unit → base → audit → ops). Any failure is treated as upstream API drift first, not a host/test change (`docs/upgrade-policy.md` lines 13-20).

## See also

- `/openwiki/architecture/editor-island.md` — how the React island mounts inside `#pmHost`, the focus-mode decoration plugin, and the `bindAnchorEvents` Ctrl+click semantics in detail.
- `/openwiki/concepts/ai-block-protocol.md` — the projection layer (`bnBlockToProto`, `protoBlockToBN`, `applyProtoPatch`), the seven tools, and the frozen `AIProtocolEngine`.
- `/openwiki/workflows/ai-tool-roundtrip.md` — the assistant(tool_calls) → tool(result) → assistant(final) round and how continuation requests are reassembled.
