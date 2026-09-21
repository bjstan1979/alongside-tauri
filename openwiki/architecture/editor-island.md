---
type: architecture
title: Editor Island — BlockNote React island and the __alongsidePM contract
description: How the React editor mounts inside #pmHost, what the window.__alongsidePM v2 contract exposes, and how the AI Block Protocol layer projects BN blocks through window.__alongsideBN.
tags: [editor, blocknote, tiptap, prosemirror, react-island, contract, ai-block-protocol, anchors, focus-mode]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-e3e55ef2e47ca3fb3eb99e5a
    resource: repo://docs/design-decisions.md
  - id: openwiki-source-7cb52088178fd8f8a0cd0be7
    resource: repo://docs/upgrade-policy.md
  - id: openwiki-source-7aee02b7475ea6b58960f19a
    resource: repo://docs/workspace-edit-architecture.md
  - id: openwiki-source-c8deeb32b5568eb7345831e5
    resource: repo://src/bn/advanced-blocks.js
  - id: openwiki-source-79e728721640c53343b83c51
    resource: repo://src/bn/ai-protocol.js
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
  - id: openwiki-source-8d6c87698a61bc1c5752731a
    resource: repo://test/advanced-blocks.test.js
  - id: openwiki-source-bdd2a5a096fbf34376a81148
    resource: repo://test/ai-protocol-projection.test.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Editor Island: BlockNote React island and the `__alongsidePM` contract

The editor is a React island (`src/bn/island.jsx`) built on **BlockNote 0.x** which itself sits on **tiptap v3 / ProseMirror** (`docs/upgrade-policy.md` lines 5-11). React only lives inside the `#pmHost` element; the bubble, bridge, history layer, and chat UI all stay in native DOM/JS (`src/bn/island.jsx` line 2). The island keeps the page's old `window.__alongsidePM` API working verbatim and additionally exposes `window.__alongsideBN`, the AI Block Protocol surface that the host page's tool layer (e.g. `edit_workspace`, `set_title`, `insert_image`) calls (`alongside-notes.html` lines 2470, 2522-2532, 2761-2763, 2786-2787). The home page boots the island by inserting a `<script src="./alongside-pm.js">` and immediately calling `window.__alongsidePM.createPMEditor(pmHost, editorSeed, {onTransaction, onReplaced})` (`alongside-notes.html` lines 3841-3882).

## How the island mounts and tears down

The island's lifecycle is built around the asymmetry that the page can ask for a "replace" at any moment (load a different note, undo an AI edit, paste HTML) and that React must reconcile that without leaking an editor into the next document. Two pieces of state drive the lifecycle: `ctx.remountCounter` (a generational counter incremented by every full replace) and `ctx.settled` (true once the seed/replace actually lands in the editor document). The mount sequence is:

1. `createPMEditor(host, seedHtml, {onTransaction, onReplaced})` synchronously calls `createRoot(host)` and renders `<EditorIsland shell>` (`src/bn/island.jsx` lines 243-254).
2. `EditorIsland` constructs a BlockNote editor with `alongsideSchema`, a `TrailingNodeExtension` (reproduces the old "trailing empty paragraph" behavior), and empty placeholders so the empty-paragraph hint text never shows (`src/bn/island.jsx` lines 1081-1087).
3. The mount effect captures the current `remountCounter` as `gen`, then polls for `editor._tiptapEditor.view` and registers two ProseMirror plugins — `focusPlugin` and `anchorPlugin` — through the tiptap wrapper's `registerPlugin` (PM's `view.registerPlugin` does not exist in tiptap) (`src/bn/island.jsx` lines 1146-1154).
4. If `ctx.pendingHtml` is set (it is for both initial seed and every `setEditorHTML` replace), the effect calls `htmlToBlocks(editor, seed)` and then `editor.replaceBlocks(editor.document, blocks)`, clears the pending seed, marks the editor settled, and fires `onReplaced(seed)` (`src/bn/island.jsx` lines 1156-1166).
5. If a new `setEditorHTML` arrived during seeding, `ctx.remountCounter !== gen` and this mount silently exits — the newer mount owns the document (`src/bn/island.jsx` line 1155).

`setEditorHTML` is the only supported path for full replacement. It bumps `ctx.remountCounter`, clears `ctx.settled`, stores the new HTML in `ctx.pendingHtml`, and forces a fresh React render with `key: "bn-" + ctx.remountCounter` (`src/bn/island.jsx` lines 257-264). This is the bridge's replacement for the old ProseMirror `resetHistory` — a new editor instance has a new undo stack, so undo cannot cross document boundaries.

`settle()` returns `Promise.resolve(true)` once `ctx.settled` flips, otherwise enqueues a resolver that fires inside `markSettled()` (`src/bn/island.jsx` lines 32-37, 267). The page calls `await __alongsidePM.settle()` after every `setEditorHTML` (save, switch note, undo) before reading the document — without it, callers can race the in-flight remount and read the previous note's content.

## `window.__alongsidePM` v2 contract

The v2 contract is the single seam between the host page (`alongside-notes.html`) and the editor island (`src/bn/island.jsx`). Its member list is canonicalized in `docs/upgrade-policy.md` lines 40-58. The rule is that any add/remove/semantics change must bump `api.contractVersion = 2` and update the policy file (`src/bn/island.jsx` lines 548-550). The host probes capabilities with `__alongsidePM.supports(name)` and degrades gracefully if a method is missing (`docs/upgrade-policy.md` lines 36-37; `alongside-notes.html` lines 3847-3852).

The members the island exposes are:

- **Mounting & lifecycle**: `createPMEditor(host, seedHtml, {onTransaction, onReplaced})` synchronously returns a `shell` (`src/bn/island.jsx` lines 243-254) — the shell stands in for the old ProseMirror view (`window.pmView`); `setEditorHTML(html)` hard-remounts and returns `true` (landing is async) (`src/bn/island.jsx` lines 257-264); `settle()` awaits the seed/replace (lines 265-267).
- **Title and read API**: `getTitleText`, `setTitleText(view, text)` (used by `set_title`, decoded from destructured `const { setTitleText } = __alongsidePM`) (`src/bn/island.jsx` lines 268-278; `alongside-notes.html` line 2470), `pmCurrentParaText()`, `docToMarkdown()` (custom blocks like `diagram`/`mindmap` are emitted as AI-readable mermaid fences) and `docToHTML()` (lines 279-312).
- **Selection and focus**: `pmSelectionText`, `pmHasSelection`, `pmSetFocus(view, on)` (focuses the editor only when there is no existing cursor, so user/test cursors are not stolen) (`src/bn/island.jsx` lines 320-330), `pmMoveCursorToEnd()`, `pmFocusTrailing()` (appends a fresh trailing paragraph if the last block is not empty) (lines 332-374).
- **Anchors**: `pmGetAnchors()` reads anchors as BN block ids (`{a, b}`); anchor set/clear is no longer a command — it lives inside the island via Ctrl+click (see "Anchors" below) (`src/bn/island.jsx` lines 180-212, 342).
- **Image-anchor resolution** (used by `insert_image`): `pmCalcImageAnchor(anchorPos, paraText)` resolves an anchor id (1 or 2) to a BN block id, falling back to a 24-char text fragment match (`src/bn/island.jsx` lines 343-358).
- **No-ops kept for legacy call sites**: `resetHistory()` is now empty (the hard-remount already isolates the undo stack) and `ensurePMBlockIds()` returns `false` (BN assigns stable ids natively) (lines 379-380).
- **Batch workspace edits** (`edit_workspace`): `applyWorkspaceOps(view, ops)` implements 11 atomic operations (`replace`, `replace_range`, `replace_text`, `delete`, `insert_before`, `insert_after`, `move_before`, `move_after`, `prepend`, `append`, `replace_all`) over BN native ids with full-document snapshot rollback on any failure, plus a self-healing error message that embeds the first 12 block ids and their leading text so the model can retry within the same turn (`src/bn/island.jsx` lines 385-502).
- **Formatting toolbar**: `pmToggleMark`, `pmToggleBulletList`, `pmApplyHeading` (lines 505-520).
- **Citation locate-and-flash**: `pmFlashByQuote(view, q)` scrolls the first matching block into view and flashes a yellow background (`src/bn/island.jsx` lines 522-540).
- **Legacy shims**: `TextSelection: null` (the host's selection paths guard for null) and `htmlToDoc(html)` which routes through `setEditorHTML` and returns a stub doc so subsequent `replaceWith(0, 0, [])` is a no-op (lines 541-544).

The page-facing `pmView` shell surfaces `state`, `dom`, `focus()`, `hasFocus()`, `dispatch()`, `posAtDOM()`, `coordsAtPos()`. It is built by `makeShell()` (`src/bn/island.jsx` lines 950-962) and proxies through `viewOf(editor) = editor._tiptapEditor.view` (line 941) — BlockNote's PM `EditorView` lives at this path because tiptap wraps PM rather than subclassing it.

The `docs/upgrade-policy.md` member list (lines 40-58) is also the diff-target when the contract evolves; the v1→v2 deletion note (lines 60-67) explains that command-style `pmSetAnchor`/`pmClearAnchors` and the `__alongsidePM.anchorKey` references disappeared with `src/pm/editor.js`, because anchor set/clear is now exclusively inside the island.

## Mounted ProseMirror plugins: focus mode and anchors

Two decorations live directly in PM so React rerenders cannot wipe them out (`src/bn/island.jsx` lines 54-58).

**Focus mode** (`focusPlugin`, key `alongsideFocus`). State holds `{on, curId}`; `curId` is the BN block id at the cursor. Decorations return a `Decoration.node` for every top-level `blockContainer` whose id differs from `curId`, applying the class `focus-dim` (lines 60-97). `refreshFocusDecorations()` reads the cursor via `editor.getTextCursorPosition().block.id` and dispatches a transaction with `setMeta(focusKey, …).setMeta("addToHistory", false)` so the cursor move never enters the undo stack (lines 100-109). Events that trigger refresh: any `selectionchange` while `focusOn` is true, and a click inside the host (with a 30 ms `setTimeout` to wait for PM to settle the new selection) (lines 215-224). The CSS class itself is injected once by `injectFocusStyle()` — `.focus-dim{opacity:.35;transition:opacity .2s}` (lines 226-233).

**Anchors** (`anchorPlugin`, key `alongsideAnchors`). State holds `{a, b}` as BN block ids; decorations return a `Decoration.widget` at `innerEnd = pos + bc.nodeSize - 2` of each anchored block, rendering a `span.anchor-badge[data-anchor-which]` with text "锚点1" or "锚点2" (lines 113-156). The class and DOM hooks are stable because PM renders decorations as part of the document view, not React state.

The host has no command-style anchor API. `bindAnchorEvents()` is registered once (lines 181-212): it tracks Ctrl/Meta globally, and on capture-phase click inside `#pmHost`:

- A click on an existing `.anchor-badge` clears that anchor (`which = "a"` or `"b"`).
- A click anywhere else in the host resolves to `editor.getTextCursorPosition().block.id` and applies a toggle: if the same id is both anchors, both clear; if it equals `a` or `b`, only that one clears; otherwise the first unset slot is filled.
- After every change, `ensureAnchorBadges()` removes any anchor whose block was deleted by another path, then re-renders the decoration and calls `onAnchorsChanged({a, b})` so the host's snapshot stays consistent (lines 166-179).

A second gate lives on the undo button: `editor.undo` is wrapped so that the depth must exceed `undoBaseline` (set in `markSettled`) — undo cannot walk back across a `setEditorHTML` boundary (lines 1137-1144). The table-bottom `Tab → add row` behavior is added directly on `editor._tiptapEditor.view.dom` because BN's free tier does not bind it (lines 1097-1134).

## AI Block Protocol projection

`src/bn/ai-protocol.js` defines two halves: the **projection layer** (in production) and the **transaction engine** (frozen, see `docs/design-decisions.md` §11). The island consumes only the projection layer; the engine is reachable through `window.__alongsideBN.createAIProtocolEngine` but is not wired into the editor.

**Projection layer** (`src/bn/ai-protocol.js` lines 23-102). `bnBlockToProto(block, includeData)` flattens a BN block to `{id, type, data?}` with the following data shapes per type: `heading → {text, level}`; `checkListItem → {text, checked}` (boolean-coerced); `diagram → {engine, source}`; `mindmap → {text}`; `image → {url, caption}`; `codeBlock → {text, language}`; `table → {rows: string[][]}`; everything else collapses to `{text}`. Nested `children` are recursed. `protoBlockToBN(p, keepId)` is the inverse, with `table` rebuilt as `tableContent` → `tableRow` → `tableCell` so an `update_block` on a table round-trips without losing data (a previous bug collapsed tables to empty paragraphs). `applyProtoPatch(protoBlock, patch)` writes `data.<k>` and `props.<k>` keys deep; anything else is written at the top level.

**`window.__alongsideBN` tool surface** (`src/bn/island.jsx` lines 560-762). The methods that back the host's tools are:

- `get_blocks({ids, includeData})` — read; `ids` defaults to all (lines 607-616).
- `insert_block({position: {before|after}, block})` — uses `_protoToBN` then `editor.insertBlocks` (lines 619-637).
- `update_block({id, patch})` — applies the patch to the projected block, refuses type changes on `file/video/audio/toggleListItem` (would silently destroy content), then `editor.updateBlock` (lines 640-656).
- `delete_block({id})` → `editor.removeBlocks([b])` (lines 659-665).
- `move_block({id, position})` — implemented as `removeBlocks` + `insertBlocks` + `updateBlock({id})` because BN 0.54 has no direct move API; on race loss the block is restored to the document head and the call returns `{ok:false, error:"移动后目标块丢失，已恢复原位"}` (lines 669-689).
- `transform_block({id, targetType})` — switches between paragraph ↔ mindmap ↔ diagram ↔ heading ↔ quote ↔ checklist ↔ list ↔ codeBlock (lines 692-713).
- `batch({operations})` — pre-flights every op (target existence, required fields), executes through the per-op methods, and on any failure restores from the pre-batch snapshot via `editor.replaceBlocks(editor.document, snapshot)` (lines 717-761).

The internal aliases (`_protoBlock`, `_protoToBN`, `_applyPatch`) and `protocol`/`toAIContext`/`createAIProtocolEngine` are also exposed for debugging and external consumers (`src/bn/island.jsx` lines 592-598).

**Transaction engine** (frozen, `src/bn/ai-protocol.js` lines 1117-1535). `AIProtocolEngine` maintains an in-memory block list, `stagedTransactions`, `transactionHistory`, `undoStack`, and `redoStack`; `proposeTransaction({actor, operations, description})` dry-runs on a deep clone and returns a `preview` with `added/updated/deleted` plus an `isLargeEdit` flag (`added + updated + deleted >= 3 || deleted >= 2 || any transform_block`) (lines 1337-1406). `commitTransaction` writes `snapshotBefore/snapshotAfter` and pushes onto the undo stack (lines 1408-1445). `executeTransaction` is the immediate-mode entry point (lines 1460-1468). `undoTransaction` and `undoLastAI` restore from `snapshotBefore`; `canUndoAI` returns true if any reversible `actor==='ai'` record exists (lines 1474-1526). Mindmap and flowchart semantic operations (`mindmap_add_node`, `flowchart_add_edge`, …) live in this section and respect a `layoutOverrides` invariant: only the targeted node's subtree mutates, sibling/other nodes' layout overrides are preserved untouched (lines 246-487, 493-769). The registry (`registerBlock`, `getAIBlockTypes`, `resetRegistry`) seeds eleven core types at module load (lines 1082-1115).

The freeze is deliberate: production edit flow goes through `island.jsx`'s `applyWorkspaceOps` snapshot-rollback path, while the engine's block shapes (`flowchart`, `chart`, `todo` as tree/graph models) never matched the actual Mermaid-text `diagram` storage in the editor. Keeping both meant "looking-tested, actually unproven" code would silently drift. The projection layer is what `__alongsideBN` consumes today; the engine is left in place with an explicit `⚠️ FROZEN (2026-09 决策)` marker (lines 1117-1122) and the safety-net test file `test/ai-protocol.test.js` (`docs/design-decisions.md` §11 lines 85-91).

## Markdown import, custom blocks, and the edit pipeline

The host feeds the island two flavors of input — model-supplied Markdown (via `edit_workspace`) and legacy HTML (via `setEditorHTML`) — and each has its own normalizer that funnels into BN's HTML import. The two never share a copy.

`mdToBlocks(editor, md)` (`src/bn/island.jsx` lines 906-937) first runs `normalizeToolMarkdown` (lines 831-896). It rewrites `> [!ALONGSIDE] 导图` quote-prefixed calls into a `mermaid` fence by extracting indented bullets (`  ` per level) and feeding them through `mindmapLinesToMermaid` (lines 810-825) which escapes `()[]{}` to full-width because those are node-shape markers in mermaid mindmap syntax. The legacy `【思维导图（缩进即层级）】` header and tables that arrive without a separator row are repaired at the same point. The result is segmented by `extractCustomBlocks` (lines 782-807) — fences become `{type:"diagram", props:{engine:"mermaid"}, content}` blocks, and the remaining raw lines are flushed through `editor.tryParseHTMLToBlocks(withHighlightHTML(raw))`. `withHighlightHTML` (lines 900-905) replaces `==x==` and `==x=={color}` spans with `<span style="background-color: …">` because BN 0.54 only honors `style` for the backgroundColor mark.

`htmlToBlocks(editor, html)` (lines 1026-1067) handles the older transport syntax. `normalizeLegacyHTML` (lines 967-1024) maps `p.note-title / p.h / p.h2 / p.h3 / p.h4` to standard `<h1>`…`<h4>` (otherwise `##/###/####` markdown headings imported as HTML get eaten by BN as paragraphs), unrolls `.art.tbl/.mm/.story/.todo/.img/.callout` blocks into standard `<table>/<ul>/<blockquote>` and rewrites `<input type="checkbox">` checklists into BN-compatible `<li>` checkboxes. `<pre class="alongside-mermaid">` and `alongside-mindmap` are extracted as raw text and converted directly to `diagram`/`mindmap` blocks; everything else flows through `tryParseHTMLToBlocks`.

The block-level custom renderers live in `src/bn/advanced-blocks.js`. `diagram` (lines 59-207) is a `createReactBlockSpec` with a `propSchema {engine:["mermaid","plantuml","graphviz"], caption, previewMode:["preview","source","split"]}` and `content: "plain"`. It renders a header with engine label and three mode buttons; on content change it debounces 300 ms and calls `renderMermaidSVGAsync` (lines 46-57), which polls `window.mermaid.render` for up to 8 s before throwing — the failure path renders a synchronous placeholder via `renderMermaidSVG` (lines 31-42) so the block is never blank. `mindmap` (lines 222-281) is a plain-text indented outline whose blocks render as a `<pre>` block with a header hint. `alongsideSchema` (lines 293-297) is the standard schema plus `diagram`/`mindmap`; `validate16BlockTypes` (lines 346-374) asserts exactly these block types are present (audio, bulletListItem, checkListItem, codeBlock, diagram, divider, file, heading, image, mindmap, numberedListItem, paragraph, quote, table, toggleListItem, video).

`getAlongsideSlashMenuItems(editor)` (lines 305-340) extends the default slash menu with the two custom blocks. They are wired through `SuggestionMenuController` in `EditorIsland` (lines 1182-1185) — the host passes `slashMenu:false` to BlockNoteView and supplies its own `getItems` that defaults to all items and filters by title/alias/subtext on a query.

## Failure modes and invariants worth knowing

- **Settle is mandatory after replace**. Any code path that calls `setEditorHTML` and then reads the document must `await __alongsidePM.settle()` first (`alongside-notes.html` lines 1158-1161); the new note race was the original symptom this was added to fix (`src/bn/island.jsx` line 267).
- **Undo is gated to the current document**. `editor.undo` is wrapped so that crossing a `setEditorHTML` boundary throws the operation away; the same wrapper records `undoBaseline` on each settle (lines 1137-1144).
- **`applyWorkspaceOps` is atomic per call**. A failure inside any of the 11 ops triggers `editor.replaceBlocks(editor.document, deepClone(snapshot))` and returns the error with the first 12 block ids/text prepended so the model can retry without a fresh snapshot (lines 488-500).
- **Anchor id stability**. `pmGetAnchors` always returns BN block ids; `ensureAnchorBadges` clears any anchor whose id no longer exists in `editor.document`, so a deleted anchor target silently disappears from the badge and from the host's view (lines 169-179).
- **Type-safe `update_block`**. The protocol refuses to demote `file/video/audio/toggleListItem` to another type via `update_block`, because the projection layer has no constructor branch for those types and would silently drop the content (lines 648-652).
- **Table round-trip**. `protoBlockToBN` rebuilds `tableContent/tableRow/tableCell` from `data.rows` (a `string[][]`); without this, `update_block` on a table collapsed to an empty paragraph (`src/bn/ai-protocol.js` lines 60-80).
- **Frozen engine is not on the critical path**. Anyone tempted to wire `AIProtocolEngine` into the live editor must first resolve the snapshot-vs-CAS duplication per `docs/design-decisions.md` §11, not skip past the freeze marker (`src/bn/ai-protocol.js` lines 1117-1122).

## Focused tests

`test/advanced-blocks.test.js` validates `alongsideSchema` for the 16 block types and inserts every custom block through a real `BlockNoteEditor.create({schema: alongsideSchema})` (lines 13-50). `test/ai-protocol-projection.test.js` exercises `bnBlockToProto`/`protoBlockToBN`/`applyProtoPatch` on heading, checkListItem, diagram, table (string[][]), nested children, and the round-trip — the same projections `__alongsideBN` consumes. `test/ai-protocol.test.js` covers the frozen engine and must stay green as a safety net while it is offline (`docs/design-decisions.md` §11 line 91; `src/bn/ai-protocol.js` lines 15-16).

## Architecture diagram

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart LR
    subgraph Host["alongside-notes.html (native JS)"]
        PMCall["window.__alongsidePM.createPMEditor<br/>setEditorHTML / settle / applyWorkspaceOps"]
        BNCall["window.__alongsideBN.getDocument<br/>blockToMarkdown / insertBlocks"]
    end
    subgraph Island["src/bn/island.jsx (React island)"]
        Editor["EditorIsland<br/>useCreateBlockNote(alongsideSchema)"]
        Focus["focusPlugin<br/>alongsideFocus"]
        Anchor["anchorPlugin<br/>alongsideAnchors"]
        Pipe["api.__alongsidePM / api.__alongsideBN"]
    end
    subgraph Schema["src/bn/advanced-blocks.js"]
        Blocks["alongsideSchema (16 types)<br/>diagram, mindmap, +defaults"]
        Menu["getAlongsideSlashMenuItems"]
    end
    subgraph Proto["src/bn/ai-protocol.js"]
        Projection["bnBlockToProto<br/>protoBlockToBN<br/>applyProtoPatch"]
        Engine["AIProtocolEngine (FROZEN)<br/>propose / commit / undo"]
    end
    subgraph PM["BlockNote 0.x + tiptap v3 / ProseMirror"]
        Doc["editor.document"]
        Undo["undo stack (per remount)"]
    end
    PMCall --> Editor
    Editor --> Blocks
    Editor --> Menu
    Editor --> Focus
    Editor --> Anchor
    Editor --> Pipe
    Pipe --> Doc
    Pipe --> Undo
    BNCall --> Projection
    Projection --> Doc
    Engine -. frozen, not wired .-> Doc
```

The diagram above shows the production path: the host page only talks to `__alongsidePM` and `__alongsideBN`, which the island implements on top of the BlockNote editor and its projection layer. The frozen engine is reachable for inspection but does not touch the live document.

## Cross-references

- Contract version, member list, and migration rules: `docs/upgrade-policy.md` (lines 32-71).
- Why `edit_workspace` switched from Markdown-find to block-id coordinates: `docs/workspace-edit-architecture.md`.
- Why the protocol engine was frozen (parallel-transaction risk): `docs/design-decisions.md` §11.
- Host-side tool wiring for `edit_workspace` and the snapshot system prompt: `alongside-notes.html` lines 2510-2576, 2783-2822.
