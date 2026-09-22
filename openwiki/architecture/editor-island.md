---
type: architecture
title: Editor Island — #pmHost, window.__alongsidePM v3, window.__alongsideBN
description: How the BlockNote 0.54.2 / tiptap v3 React island mounts, the v3 host/island contract (createPMEditor / setEditorHTML / settle / docToMarkdown / applyWorkspaceOps / anchors / focus / slash menu), the AI Block Protocol tool surface (get_blocks / insert_block / update_block / delete_block / move_block / transform_block / batch), and PM decorations / edit-guard plugin used for focus, anchors and proposal-time guards.
tags: [editor, blocknote, tiptap, prosemirror, react-island, contract, ai-block-protocol, anchors, focus-mode, edit-guard]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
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
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
---

# Editor Island: BlockNote React island and the `__alongsidePM` contract

The editor is a React island (`src/bn/island.jsx`) built on **BlockNote 0.54.2**, which itself sits on **tiptap v3 / ProseMirror** (`docs/upgrade-policy.md` lines 5-11). React only lives inside the `#pmHost` element; the bubble, bridge, history layer, and chat UI all stay in native DOM/JS (`src/bn/island.jsx` line 2). The island keeps the page's old `window.__alongsidePM` API working verbatim and additionally exposes `window.__alongsideBN`, the AI Block Protocol surface that the host page's tool layer (e.g. `edit_workspace`, `set_title`, `insert_image`) calls. The home page boots the island by inserting a `<script src="./alongside-pm.js">` and immediately calling `window.__alongsidePM.createPMEditor(pmHost, editorSeed, {onTransaction, onReplaced})` (`alongside-notes.html` lines 5501-5525); it logs a warning if `window.__alongsidePM.contractVersion` is missing or below the expected version (`alongside-notes.html` lines 5504-5510).

## How the island mounts and tears down

The island's lifecycle is built around the asymmetry that the page can ask for a "replace" at any moment (load a different note, undo an AI edit, paste HTML) and that React must reconcile that without leaking an editor into the next document. Two pieces of state drive the lifecycle: `ctx.remountCounter` (a generational counter incremented by every full replace) and `ctx.settled` (true once the seed/replace actually lands in the editor document). The mount sequence is:

1. `createPMEditor(host, seedHtml, {onTransaction, onReplaced})` synchronously stores `seedHtml` in `ctx.pendingHtml`, calls `createRoot(host)`, builds a `shell` via `makeShell()`, and renders `<EditorIsland shell>` (`src/bn/island.jsx` lines 435-446).
2. `EditorIsland` constructs a BlockNote editor with `alongsideSchema`, a `TrailingNodeExtension` (reproduces the old "trailing empty paragraph" behavior), and empty placeholders so the empty-paragraph hint text never shows (`src/bn/island.jsx` lines 1402-1408).
3. The mount effect captures the current `remountCounter` as `gen`, registers undo gating (so undo cannot cross a `setEditorHTML` boundary — see "Mounted ProseMirror plugins" below), installs a Tab→add-row keymap on the table, attaches `onSelectionChange` for focus refresh, then polls for `editor._tiptapEditor.view` (up to ~2.5 s) and registers three ProseMirror plugins — `focusPlugin`, `editGuardPlugin`, and `anchorPlugin` — through tiptap's `registerPlugin` API (PM's `view.registerPlugin` does not exist in tiptap) (`src/bn/island.jsx` lines 1410-1490).
4. If `ctx.pendingHtml` is set (it is for both initial seed and every `setEditorHTML` replace), the effect calls `htmlToBlocks(editor, seed)` and then `editor.replaceBlocks(editor.document, blocks)`, clears the pending seed, marks the editor settled, and fires `onReplaced(seed)` (`src/bn/island.jsx` lines 1479-1487).
5. If a new `setEditorHTML` arrived during seeding, `ctx.remountCounter !== gen` and this mount silently exits — the newer mount owns the document (`src/bn/island.jsx` line 1478 / 1482).

`setEditorHTML` is the only supported path for full replacement. It stores the new HTML in `ctx.pendingHtml`, clears `ctx.settled`, bumps `ctx.remountCounter`, and forces a fresh React render with `key: "bn-" + ctx.remountCounter` (`src/bn/island.jsx` lines 449-456). This is the bridge's replacement for the old ProseMirror `resetHistory` — a new editor instance has a new undo stack, so undo cannot cross document boundaries.

`settle()` returns `Promise.resolve(true)` once `ctx.settled` flips, otherwise enqueues a resolver that fires inside `markSettled()` (`src/bn/island.jsx` lines 33-38, 459). The page calls `await __alongsidePM.settle()` after every `setEditorHTML` (save, switch note, undo) before reading the document — without it, callers can race the in-flight remount and read the previous note's content (`alongside-notes.html` lines 1644-1647).

## `window.__alongsidePM` v3 contract

The v3 contract is the single seam between the host page (`alongside-notes.html`) and the editor island (`src/bn/island.jsx`). Its member list is canonicalized in `docs/upgrade-policy.md` lines 40-58, and the rule is that any add/remove/semantics change must bump `api.contractVersion = 3` (currently set at `src/bn/island.jsx` line 854) and update the policy file. The host probes capabilities with `__alongsidePM.supports(name)` and degrades gracefully if a method is missing (`src/bn/island.jsx` line 855; `docs/upgrade-policy.md` lines 36-37).

The members the island exposes are:

- **Mounting & lifecycle**: `createPMEditor(host, seedHtml, {onTransaction, onReplaced})` synchronously returns a `shell` (`src/bn/island.jsx` lines 435-446) — the shell stands in for the old ProseMirror view (`window.pmView`); `setEditorHTML(html)` hard-remounts and returns `true` (landing is async) (`src/bn/island.jsx` lines 449-456); `settle()` awaits the seed/replace (line 459).
- **Title and read API**: `getTitleText`, `setTitleText(view, text)` (used by `set_title`, decoded from destructured `const { getTitleText, setTitleText } = __alongsidePM`) (`src/bn/island.jsx` lines 460-470; `alongside-notes.html` line 3459), `pmCurrentParaText()`, `docToMarkdown()` (custom blocks like `diagram`/`mindmap` are emitted as AI-readable mermaid fences, and inline `==高亮==`/`==高亮=={color}` spans are rewritten back into literal `==句子=={color}` text so round-tripping through `withHighlightHTML` recovers them) and `docToHTML()` (lines 471-579). Tables are serialized to a hand-built pipe table that preserves per-cell backgroundColor / bold / italic / code / pipe-escaping, because `blocksToMarkdownLossy` strips cell backgroundColor (`src/bn/island.jsx` lines 471-543).
- **Selection and focus**: `pmSelectionText`, `pmHasSelection`, `pmSetFocus(view, on)` (focuses the editor only when there is no existing cursor, so user/test cursors are not stolen) (`src/bn/island.jsx` lines 580-597), `pmMoveCursorToEnd()` (lines 599-606).
- **Anchors (v2 read API)**: `pmGetAnchors()` reads anchors as BN block ids (`{a, b}`); anchor set/clear is no longer a command — it lives inside the island via Ctrl+click (see "Anchors" below) (`src/bn/island.jsx` lines 609).
- **Anchors (v3 detail API)**: `pmGetAnchorsDetail()` returns `{a: {id, text} | null, b: ...}` where `text` is the up-to-24-char fragment at the anchor position, used by the system prompt to tell the agent which phrase the user is referring to (`src/bn/island.jsx` lines 611-628; `alongside-notes.html` lines 3965-3970).
- **Image-anchor resolution** (used by `insert_image`): `pmCalcImageAnchor(anchorPos, paraText)` resolves an anchor id (1 or 2) to a BN block id, falling back to a 24-char text fragment match (`src/bn/island.jsx` lines 630-645).
- **No-ops kept for legacy call sites**: `resetHistory()` is now empty (the hard-remount already isolates the undo stack) and `ensurePMBlockIds()` returns `false` (BN assigns stable ids natively) (lines 666-667).
- **Batch workspace edits** (`edit_workspace`): `applyWorkspaceOps(view, ops)` implements 11 atomic operations (`replace`, `replace_range`, `replace_text`, `delete`, `insert_before`, `insert_after`, `move_before`, `move_after`, `prepend`, `append`, `replace_all`) over BN native ids with full-document snapshot rollback on any failure, plus a self-healing error message that embeds the first 12 block ids and their leading text so the model can retry within the same turn (`src/bn/island.jsx` lines 672-789). The `replace` op preserves the original block id when the markdown parses to a single block (`updateBlock` in place), and falls back to `replaceBlocks` for multi-block replacements; `replace_range` slices `[a, b+1]` by id and replaces the whole span; `replace_text` auto-tries the `##` prefix-stripped variant if the raw `find_text` doesn't uniquely match, and on miss errors with a hint pointing the model at the heading-stripped form (`src/bn/island.jsx` lines 703-744).
- **Formatting toolbar**: `pmToggleMark`, `pmToggleBulletList`, `pmApplyHeading` (lines 792-807).
- **Citation locate-and-flash**: `pmFlashByQuote(view, q)` scrolls the first matching block into view and flashes a yellow background (`src/bn/island.jsx` lines 810-827).
- **Legacy shims**: `TextSelection: null` (the host's selection paths guard for null) and `htmlToDoc(html)` which routes through `setEditorHTML` and returns a stub doc so subsequent `replaceWith(0, 0, [])` is a no-op (lines 828-831).
- **Contract metadata**: `contractVersion` (= 3) and `supports(name)` capability probe (lines 854-855).

The page-facing `pmView` shell surfaces `state`, `dom`, `focus()`, `hasFocus()`, `dispatch()`, `posAtDOM()`, `coordsAtPos()`. It is built by `makeShell()` (`src/bn/island.jsx` lines 1269-1281) and proxies through `viewOf(editor) = editor._tiptapEditor.view` (line 1260) — BlockNote's PM `EditorView` lives at this path because tiptap wraps PM rather than subclassing it.

The `docs/upgrade-policy.md` member list (lines 40-58) is also the diff-target when the contract evolves. The v1→v2 deletion note (lines 60-67) explains that command-style `pmSetAnchor`/`pmClearAnchors` and the `__alongsidePM.anchorKey` references disappeared with `src/pm/editor.js`, because anchor set/clear is now exclusively inside the island. The v2→v3 note (lines 69-77) adds `pmGetAnchorsDetail()` and upgrades the anchor value from "block id" to `{block id, precise text position}` so badges stick to the clicked character (via `posAtCoords`) and survive block splits via transaction mapping; the same badge-clearing semantics on second click still apply but are now position-based rather than block-based.

## Mounted ProseMirror plugins: focus mode, anchors, and the proposal edit-guard

Three decorations / filters live directly in PM so React rerenders cannot wipe them out (`src/bn/island.jsx` lines 57-61). They are registered in the mount effect after the BN view is reachable (`src/bn/island.jsx` lines 1468-1477), keyed as `alongsideFocus` / `alongsideEditGuard` / `alongsideAnchors`.

**Focus mode** (`focusPlugin`, key `alongsideFocus`). State holds `{on, curId}`; `curId` is the BN block id at the cursor. Decorations return a `Decoration.node` for every top-level `blockContainer` whose id differs from `curId`, applying the class `focus-dim` (lines 63-99). `refreshFocusDecorations()` reads the cursor via `editor.getTextCursorPosition().block.id` and dispatches a transaction with `setMeta(focusKey, …).setMeta("addToHistory", false)` so the cursor move never enters the undo stack (lines 102-111). Events that trigger refresh: any `selectionchange` while `focusOn` is true, an `onSelectionChange` callback from the editor, and a click inside the host (with a 30 ms `setTimeout` to wait for PM to settle the new selection) (lines 410-415, 1457, 1499). The CSS class itself is injected once by `injectFocusStyle()` — `.focus-dim{opacity:.35;transition:opacity .2s}` (lines 419-425).

**Anchors (v3 position-level)** (`anchorPlugin`, key `alongsideAnchors`). State holds `{a, b}` as `{id, pos}` records; decorations return a `Decoration.widget` at the stored absolute `pos`, rendering a `span.anchor-badge[data-anchor-which]` with text "锚点1" or "锚点2" (`src/bn/island.jsx` lines 180-224). When a transaction changes the document, `state.apply` maps each anchor's `pos` through `tr.mapping` and re-resolves the owning `blockContainer` via `blockIdAtPos`; an anchor whose host block disappears is dropped to `null` (lines 184-197) — the previous v2 behavior of pinning the badge to the block tail (which made the badge drift to the block end regardless of where the user clicked) is what the user-reported "锚点漂移" was (`docs/upgrade-policy.md` lines 73-77). The badge DOM hooks are stable because PM renders decorations as part of the document view, not React state.

The host has no command-style anchor API. `bindAnchorEvents()` is registered once (lines 273-404); it tracks Ctrl/Meta globally, then on capture-phase `mousedown`/`click` inside `#pmHost`:

- A click on an existing `.anchor-badge` clears that anchor (`which = "a"` or `"b"`). The cancel runs on `mousedown` (not `click`) because Firefox stops dispatching `click` events on `contenteditable:false` widgets once the document is dirty (lines 280-325); a `badgeCancelGuard` flag swallows the trailing `click` of the same gesture to prevent a "cancel then immediately re-set" race (lines 320-336).
- For non-badge clicks, the cursor-resolved block id comes from `e.target.closest("[data-id]")` (preferred — BN blocks carry `data-id` natively), with `posAtCoords({left, top})` as the precise click position; `posAtCoords` failure falls back to current selection `from`, and finally to the block start. The position is reduced to a {id, pos} record (`src/bn/island.jsx` lines 354-381).
- Toggle semantics (v3 position-level): same id AND `Math.abs(pos - an.pos) <= 3` (the `NEAR` constant) clears that anchor; otherwise the first unset slot is filled, or if both are set the new position replaces `b`. This is why a table cell change (same block id but different column) now correctly sets a new anchor instead of canceling the previous one — the old block-level toggle was the source of "锚点跳来跳去" reports (`src/bn/island.jsx` lines 382-395; `docs/upgrade-policy.md` lines 75-77).
- After every change, `ensureAnchorBadges()` reads the live plugin state back into `ctx.anchors` (so cancel logic uses the most recent mapping), drops any anchor whose block is no longer in `editor.document`, then re-renders the decoration and calls `onAnchorsChanged({a, b})` so the host's snapshot stays consistent (`src/bn/island.jsx` lines 251-271).

`pmGetAnchorsDetail()` is the read-side counterpart: for each anchor it returns `{id, text}` where `text = doc.textBetween(an.pos, min(an.pos + 24, doc.content.size))` — the agent-facing fragment the system prompt renders as `anchor1: <id>「<text>」` (`src/bn/island.jsx` lines 611-628; `alongside-notes.html` lines 3967-3970).

**Proposal edit-guard** (`editGuardPlugin`, key `alongsideEditGuard`). This is the proposal-time guard used by the host's `activeProposal` lifecycle. The plugin state is `{active: false, allowedIds: null}`; the host populates it by setting `window.__alongsideEditGuard.active = true` and `window.__alongsideEditGuard.allowedIds = new Set([...])` — those two properties are wired via `Object.defineProperty` getters/setters that translate to `tr.setMeta(editGuardKey, …).setMeta("addToHistory", false)` on the live PM view (`src/bn/island.jsx` lines 835-851). When the guard is active, `filterTransaction(tr, state)`:

- Returns `true` immediately for transactions that do not change the document, or that carry the `"alongside-remote"` meta (i.e. full-document replaces and other programmatic writes from the host).
- Walks `doc > blockGroup > blockContainer` to collect every top-level block with its absolute position and `attrs.id`.
- For each PM step's mapping, computes the set of affected block ids; if none match a registered `blockContainer`, the transaction is allowed (e.g. pure selection metadata).
- Otherwise, the transaction is allowed only if every affected id is in `allowedIds`. Any transaction touching a block outside the allowed set is silently dropped at the PM layer (lines 129-159).

The host wires the guard from `alongside-notes.html` lines 2222-2236: `setEditGuard(p)` computes the allowed set as `diffBlocks(beforeSig, agentSig)["改"] ∪ ["增"]` — the blocks the agent actually changed or added, *not* the full agent-signature set, which would contain untouched blocks and would lock out unrelated edits. The setter order matters: `allowedIds` is assigned before `active`, because the `active` setter dispatches `setMeta(editGuardKey, { active:true, allowedIds })` using the just-written value (`src/bn/island.jsx` lines 836-840). A separate `enforceProposalGuard(tr)` runs as a high-level-API last-line defense at the page layer (`alongside-notes.html` lines 2200-2218): after any transaction during a pending proposal, it walks the document and rewrites any non-allowed block whose text drifted from its pre-proposal snapshot back to the original `content` array. Together the plugin and the host wrapper mean: during a pending AI proposal, the user can still edit the affected blocks normally, but typing outside them is silently rejected at the PM layer and re-asserted by the post-transaction sweep.

A second gate lives on the undo button: `editor.undo` is wrapped so that the depth must exceed `undoBaseline` (set in `markSettled`) — undo cannot walk back across a `setEditorHTML` boundary (lines 1459-1466). The table-bottom `Tab → add row` behavior is added directly on `editor._tiptapEditor.view.dom` because BN's free tier does not bind it (lines 1418-1456).

## AI Block Protocol projection

`src/bn/ai-protocol.js` defines two halves: the **projection layer** (in production) and the **transaction engine** (frozen, see `docs/design-decisions.md` §11). The island consumes only the projection layer; the engine is reachable through `window.__alongsideBN.createAIProtocolEngine` but is not wired into the editor.

**Projection layer** (`src/bn/ai-protocol.js` lines 23-107). `bnBlockToProto(block, includeData)` flattens a BN block to `{id, type, data?}` with the following data shapes per type: `heading → {text, level}`; `checkListItem → {text, checked}` (boolean-coerced); `diagram → {engine, source}` (source extracted from inline content, restoring hard-break nodes as `\n`); `mindmap → {text}`; `image → {url, caption}`; `codeBlock → {text, language}`; `table → {rows: string[][]}`; `quote / bulletListItem / numberedListItem` collapse to `{text}`; everything else collapses to `{text}`. Nested `children` are recursed. `protoBlockToBN(p, keepId)` is the inverse, with `table` rebuilt as `tableContent` → `tableRow` → `tableCell` so an `update_block` on a table round-trips without losing data (a previous bug collapsed tables to empty paragraphs, fixed at `src/bn/ai-protocol.js` lines 65-85); unknown types fall back to a paragraph so the rest of the patch is preserved. `applyProtoPatch(protoBlock, patch)` writes `data.<k>` and `props.<k>` keys deep; anything else is written at the top level.

**`window.__alongsideBN` tool surface** (`src/bn/island.jsx` lines 865-1081). The methods that back the host's tools are:

- `get_blocks({ids, includeData})` — read; `ids` defaults to all (lines 926-935).
- `insert_block({position: {before|after}, block})` — uses `_protoToBN` then `editor.insertBlocks` (lines 938-956).
- `update_block({id, patch})` — applies the patch to the projected block, then applies a `patchable`-set check: if the patch changes `b.type` AND the original type is not in `["paragraph","heading","quote","checkListItem","bulletListItem","numberedListItem","codeBlock","diagram","mindmap","image","table"]`, the change is rejected with `{ok:false, error:"块 … 不支持 update_block 修改，请保留或删除后重建"}` because the projection has no constructor branch for the unrepresented types (`file`, `video`, `audio`, `divider`, `toggleListItem`) and would silently drop their content. Otherwise `editor.updateBlock` is called (lines 959-975).
- `delete_block({id})` → `editor.removeBlocks([b])` (lines 978-984).
- `move_block({id, position})` — implemented as `removeBlocks` + `insertBlocks` + `updateBlock({id})` because BN 0.54 has no direct move API; on race loss (target block disappeared between remove and insert) the block is restored to the document head and the call returns `{ok:false, error:"移动后目标块丢失，已恢复原位"}` (lines 988-1008).
- `transform_block({id, targetType})` — switches between `paragraph` / `mindmap` / `diagram` / `heading` / `quote` / `checkListItem` / `bulletListItem` / `numberedListItem` / `codeBlock`; `diagram` carries `props.engine = "mermaid"` (lines 1011-1032).
- `batch({operations})` — pre-flights every op (target existence, required fields, no self-move) before executing. On any failure the entire batch is rolled back via `editor.replaceBlocks(editor.document, JSON.parse(JSON.stringify(snapshot)))`, and the call returns `{ok:false, error, failedIndex, results}` (lines 1036-1080).

The internal aliases (`_protoBlock`, `_protoToBN`, `_applyPatch`) and `protocol` / `toAIContext` / `createAIProtocolEngine` are also exposed for debugging and external consumers (`src/bn/island.jsx` lines 911-917). Legacy helpers `getDocument`, `getBlock`, `blockToMarkdown`, `insertBlocks`, `updateBlock`, `deleteBlock` are kept alongside the protocol names for code paths that pre-date the v0.1 protocol (`src/bn/island.jsx` lines 886-910). The `getSlashMenuItems(editor, query)` adapter exposes the island's slash menu to anything that asks for it (lines 920, 1083-1095). `prepareNoteAppend(markdown)` is a special tool for "include this AI reply in my note": it parses the markdown without touching the document and returns a thunk that the page calls only after explicit user confirmation; the thunk verifies the editor identity and `ctx.settled` haven't drifted before dispatching with `closeHistory` on both sides so the insertion is its own undo event (`src/bn/island.jsx` lines 888-899).

**Transaction engine** (frozen, `src/bn/ai-protocol.js` lines 1122-1634). `AIProtocolEngine` maintains an in-memory block list, `stagedTransactions`, `transactionHistory`, `undoStack`, and `redoStack`; `proposeTransaction({actor, operations, description})` dry-runs on a deep clone and returns a `preview` with `added/updated/deleted` plus an `isLargeEdit` flag (`added + updated + deleted >= 3 || deleted >= 2 || any transform_block`). `commitTransaction` writes `snapshotBefore/snapshotAfter` and pushes onto the undo stack. `undoTransaction` and `undoLastAI` restore from `snapshotBefore`; `canUndoAI` returns true if any reversible `actor==='ai'` record exists. Mindmap and flowchart semantic operations (`mindmap_add_node`, `flowchart_add_edge`, …) live in this section and respect a `layoutOverrides` invariant: only the targeted node's subtree mutates, sibling/other nodes' layout overrides are preserved untouched. The registry (`registerBlock`, `getAIBlockTypes`, `resetRegistry`) seeds the eleven core types at module load (`src/bn/ai-protocol.js` lines 1097-1116).

The freeze is deliberate: production edit flow goes through `island.jsx`'s `applyWorkspaceOps` snapshot-rollback path, while the engine's block shapes (`flowchart`, `chart`, `todo` as tree/graph models) never matched the actual Mermaid-text `diagram` storage in the editor. Keeping both meant "looking-tested, actually unproven" code would silently drift. The projection layer is what `__alongsideBN` consumes today; the engine is left in place with an explicit `⚠️ FROZEN (2026-09 决策)` marker at `src/bn/ai-protocol.js` lines 1125-1127, and the safety-net test file `test/ai-protocol.test.js` (`docs/design-decisions.md` §11 lines 85-91) must stay green while the engine is offline.

## Markdown import, custom blocks, and the edit pipeline

The host feeds the island two flavors of input — model-supplied Markdown (via `edit_workspace`) and legacy HTML (via `setEditorHTML`) — and each has its own normalizer that funnels into BN's HTML import. The two never share a copy.

`mdToBlocks(editor, md)` (`src/bn/island.jsx` lines 1225-1256) first runs `normalizeToolMarkdown` (lines 1150-1215). It rewrites `> [!ALONGSIDE]` quote-prefixed blocks into a `mermaid` fence by extracting indented bullets and feeding them through `mindmapLinesToMermaid` (lines 1129-1144) which escapes `()[]{}` to full-width because those are node-shape markers in mermaid mindmap syntax. The legacy `【思维导图（缩进即层级）】` header is now also rewritten to a mermaid fence at the same point (lines 1179-1185) so older snapshots still round-trip into a `diagram` block instead of leaving a dangling header in the body. GitHub-style alert blocks (`> [!tip|warn|note|info]` → bolded quote with Chinese tone label "提示 / 注意 / 说明") and tables that arrive without a separator row are repaired at the same point. The result is segmented by `extractCustomBlocks` (lines 1101-1126) — `mermaid` fences become `{type:"diagram", props:{engine:"mermaid"}, content}` blocks (the only custom block type the markdown path emits today), and the remaining raw lines are flushed through `editor.tryParseHTMLToBlocks(withHighlightHTML(raw))`. `withHighlightHTML` (lines 1219-1224) replaces `==x==` and `==x=={color}` spans with `<span style="background-color: …">` because BN 0.54 only honors `style` for the backgroundColor mark.

`htmlToBlocks(editor, html)` (lines 1345-1388) handles the older transport syntax. `normalizeLegacyHTML` (lines 1286-1343) maps `p.note-title / p.h / p.h2 / p.h3 / p.h4 / p.h5 / p.h6` to standard `<h1>`…`<h6>` (otherwise `##/###/####` markdown headings imported as HTML get eaten by BN as paragraphs), unrolls `.art.tbl/.mm/.story/.todo/.img/.callout` blocks into standard `<table>/<ul>/<blockquote>` (rewriting `<input type="checkbox">` checklists into BN-compatible `<li>` checkboxes, with `<hr>` orphan tags stripped to empty paragraphs) and keeps `<pre class="alongside-mermaid">` / `<pre class="alongside-mindmap">` markers intact. `htmlToBlocks` then splits the input at every `pre.alongside-mermaid` / `pre.alongside-mindmap` boundary, sends the surrounding fragment through `tryParseHTMLToBlocks`, and synthesizes a `diagram` block (with `props.layout = "tree"` if `data-layout="tree"` was set) or a `mindmap` block from each pre's text content (lines 1345-1388). When no custom pre is present the whole string goes straight through `tryParseHTMLToBlocks` and falls back to a text-paragraph block if BN rejects it.

The block-level custom renderers live in `src/bn/advanced-blocks.js`. `diagram` (lines 168-322) is a `createReactBlockSpec` with a `propSchema {engine:["mermaid","plantuml","graphviz"], caption, previewMode:["preview","source","split"], layout:["radial","tree"]}` and `content: "plain"`. It carries `meta: { code: true }` so PM preserves whitespace and indentation (essential for mermaid syntax); `toExternalHTML` exports structured `<pre class="alongside-mermaid">` so any BN serializer (clipboard, future callers) gets clean source rather than the React UI text. It renders a header with engine label, a "放射 / 树形" toggle that is only shown when the source begins with `mindmap` (the layout is meaningless for non-mindmap diagrams), and three mode buttons (preview / split / source); the tree mode additionally calls `mindmapOutlineToFlowchartLR` to convert the indented outline to a `flowchart LR` block-node tree **for rendering only** — the stored source is never modified, so flipping back to `radial` is lossless and the same source can be re-imported without drift. On content change the block debounces 300 ms and calls `renderMermaidSVGAsync` (lines 49-68), which polls `window.mermaid.render` for up to 8 s before throwing — the failure path renders a synchronous placeholder via `renderMermaidSVG` (lines 32-43) so the block is never blank. The `contentRef` is mounted in *all* modes (not only split) because `content: "plain"` blocks without a live contentRef would leak source text into the block wrapper and make deleting that leak text equivalent to deleting the block content (lines 287-299). A theme switch does not rerun the radial mindmap layout — native mermaid initial placement is non-deterministic, and re-running it would shuffle the user's mindmap (`src/bn/advanced-blocks.js` lines 214-217); the previously rendered SVG is restyled in place instead. `mindmap` (lines 337-403) is a plain-text indented outline (`propSchema {title, theme:["default","compact","tree"]}`, also `meta: { code: true }`) whose blocks render as a `<pre>` block with a header hint and the same `contentRef`-always-mounted discipline. Both `diagram` and `mindmap` mount `attachSourceEnterGuard` (lines 147-166) on the editor's PM view so that Enter inside the source-text block inserts a literal `\n` instead of splitting the block. `alongsideSchema` (lines 415-419) is the standard BN schema plus `diagram` / `mindmap`; `validate16BlockTypes` (lines 468-496) asserts exactly these 16 block types are present (audio, bulletListItem, checkListItem, codeBlock, diagram, divider, file, heading, image, mindmap, numberedListItem, paragraph, quote, table, toggleListItem, video).

`getAlongsideSlashMenuItems(editor)` (lines 427-462) extends the default slash menu with the two custom blocks. They are wired through `SuggestionMenuController` in `EditorIsland` (lines 1492-1508) — the host passes `slashMenu:false` to BlockNoteView and supplies its own `getItems` (`buildSlashMenuItems`, lines 1083-1095) that defaults to all items and filters by title/alias/subtext on a query.

## Failure modes and invariants worth knowing

- **Settle is mandatory after replace**. Any code path that calls `setEditorHTML` and then reads the document must `await __alongsidePM.settle()` first (`alongside-notes.html` lines 1644-1647); the new note race was the original symptom this was added to fix (`src/bn/island.jsx` line 459).
- **Undo is gated to the current document**. `editor.undo` is wrapped so that crossing a `setEditorHTML` boundary throws the operation away; the same wrapper records `undoBaseline` on each settle (lines 1459-1466, 33-38).
- **`applyWorkspaceOps` is atomic per call**. A failure inside any of the 11 ops triggers `editor.replaceBlocks(editor.document, deepClone(snapshot))` and returns the error with the first 12 block ids / text prepended so the model can retry without a fresh snapshot (lines 779-788).
- **Anchor id and position stability**. `pmGetAnchors` always returns BN block ids; `pmGetAnchorsDetail` additionally returns the 24-char text fragment at the stored `pos`. `ensureAnchorBadges` clears any anchor whose id no longer exists in `editor.document`, and `state.apply` also drops anchors whose host block was deleted by a single transaction — so a deleted anchor target silently disappears from the badge and from the host's view (lines 184-197, 251-271). Position-level toggle (NEAR=3 chars) means the badge does not appear to "jump" when the user clicks two cells in the same table row.
- **Type-safe `update_block`**. The protocol refuses to demote `file` / `video` / `audio` / `divider` / `toggleListItem` to another type via `update_block`, because the projection layer has no constructor branch for those types and would silently drop the content (`patchable` allowlist, lines 969-971).
- **Table round-trip**. `protoBlockToBN` rebuilds `tableContent/tableRow/tableCell` from `data.rows` (a `string[][]`); without this, `update_block` on a table collapsed to an empty paragraph (`src/bn/ai-protocol.js` lines 65-85).
- **Proposal edit-guard is opt-in and bypassable only via meta**. Tool writes should attach `setMeta("alongside-remote", true)` if they need to land during a pending proposal — without the meta, the plugin will drop the transaction if it touches blocks outside `allowedIds` (`src/bn/island.jsx` lines 132-133). The host side re-asserts block content via `enforceProposalGuard(tr)` after every transaction (`alongside-notes.html` lines 2200-2218). The `active`/`allowedIds` properties on `window.__alongsideEditGuard` are getter/setter proxies into the plugin state — assigning to them dispatches a transaction with `addToHistory:false`, so the host does not need to call `view.dispatch` directly (`src/bn/island.jsx` lines 836-851).
- **Frozen engine is not on the critical path**. Anyone tempted to wire `AIProtocolEngine` into the live editor must first resolve the snapshot-vs-CAS duplication per `docs/design-decisions.md` §11, not skip past the freeze marker (`src/bn/ai-protocol.js` lines 1125-1127).

## Focused tests

`test/advanced-blocks.test.js` validates `alongsideSchema` for the 16 block types and inserts every custom block through a real `BlockNoteEditor.create({schema: alongsideSchema})` (lines 14-59). It also exercises `mindmapOutlineToFlowchartLR` on the four shape syntaxes (`((root))`, `(root)`, `[root]`, `{root}`) — confirming the `root` prefix and surrounding brackets are stripped from the rendered label so a tree-mode mindmap does not display the literal word "root" inside the central node (lines 101-120). `test/ai-protocol-projection.test.js` exercises `bnBlockToProto` / `protoBlockToBN` / `applyProtoPatch` on heading, checkListItem, diagram, table (string[][]), nested children, the unknown-type fall-back to paragraph, divider preservation, illegal-rows tolerance, and the round-trip — the same projections `__alongsideBN` consumes (lines 13-121). `test/ai-protocol.test.js` covers the frozen engine and must stay green as a safety net while it is offline (`docs/design-decisions.md` §11 line 91; `src/bn/ai-protocol.js` lines 15-16).

## Architecture diagram

```mermaid
flowchart LR
    subgraph Host["alongside-notes.html native JS"]
        PMCall["window.__alongsidePM createPMEditor, setEditorHTML, settle, applyWorkspaceOps, pmGetAnchorsDetail"]
        BNCall["window.__alongsideBN get_blocks, insert_block, update_block, transform_block, batch"]
        Guard["window.__alongsideEditGuard allowedIds, active — getter/setter proxies into plugin state"]
    end
    subgraph Island["src/bn/island.jsx React island"]
        Editor["EditorIsland useCreateBlockNote alongsideSchema plus TrailingNodeExtension"]
        Focus["focusPlugin alongsideFocus — Decoration.node on focus-dim"]
        Anchor["anchorPlugin alongsideAnchors — Decoration.widget at stored pos, mapped via tr.mapping"]
        GuardPlugin["editGuardPlugin alongsideEditGuard — filterTransaction"]
        Pipe["api.__alongsidePM and api.__alongsideBN"]
    end
    subgraph Schema["src/bn/advanced-blocks.js"]
        Blocks["alongsideSchema 16 types diagram, mindmap plus defaults"]
        Menu["getAlongsideSlashMenuItems plus buildSlashMenuItems"]
        EnterGuard["attachSourceEnterGuard diagram and mindmap"]
    end
    subgraph Proto["src/bn/ai-protocol.js"]
        Projection["bnBlockToProto, protoBlockToBN, applyProtoPatch — table rebuild, divider preserve"]
        Engine["AIProtocolEngine FROZEN propose, commit, undo, mindmap_add_node, flowchart_add_edge"]
    end
    subgraph PM["BlockNote 0.54.2 plus tiptap v3 / ProseMirror"]
        Doc["editor.document blockGroup plus blockContainer tree"]
        Undo["undo stack per remount gated by undoBaseline"]
    end
    PMCall --> Editor
    Editor --> Blocks
    Editor --> Menu
    Editor --> EnterGuard
    Editor --> Focus
    Editor --> Anchor
    Editor --> GuardPlugin
    Editor --> Pipe
    Pipe --> Doc
    Pipe --> Undo
    GuardPlugin -. proposal guard .-> Doc
    Guard -. allowedIds .-> GuardPlugin
    BNCall --> Projection
    Projection --> Doc
    Engine -. frozen, not wired .-> Doc
```

The diagram shows the production path: the host page only talks to `__alongsidePM` and `__alongsideBN`, which the island implements on top of the BlockNote editor and its projection layer. The proposal edit-guard sits between the host's `__alongsideEditGuard` handle and the PM `filterTransaction` layer so user typing during an active AI proposal is restricted to the affected blocks. The frozen engine is reachable for inspection but does not touch the live document.

## Cross-references

- Contract version (v3), member list, and migration rules: `docs/upgrade-policy.md` (lines 32-77).
- Why `edit_workspace` switched from Markdown-find to block-id coordinates: `docs/workspace-edit-architecture.md`.
- Why the protocol engine was frozen (parallel-transaction risk): `docs/design-decisions.md` §11.
- Host-side tool wiring for `edit_workspace` and the snapshot system prompt: `alongside-notes.html` lines 3459-3521, 3927-3970.
- Proposal lifecycle (`setEditGuard` / `activeProposal`) and `enforceProposalGuard`: `alongside-notes.html` lines 2196-2236.
