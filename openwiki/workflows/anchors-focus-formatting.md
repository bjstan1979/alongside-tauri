---
type: workflow
title: Anchors, Focus Mode, and the Formatting Toolbar
description: How the BlockNote/ProseMirror editor island decorates the document for focus mode (focusPlugin + focus-dim class), v3 position-level anchor badges (anchorPlugin + anchor-badge widgets with posAtCoords and NEAR=3 toggle), the proposal-time edit guard (editGuardPlugin via __alongsideEditGuard), the topbar formatting toolbar (pmToggleMark / pmToggleBulletList / pmApplyHeading), the slash menu adapter (buildSlashMenuItems + getAlongsideSlashMenuItems), and the table-bottom Tab-to-add-row binding.
tags: [editor, blocknote, prosemirror, decoration, anchors, focus-mode, formatting-toolbar, alongsidepm, edit-guard, trailing-paragraph, slash-menu, table-keymap, contract-v3]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
sources:
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-20ee389e00599480074c5db4
    resource: repo://docs/repair-acceptance-current.md
  - id: openwiki-source-7cb52088178fd8f8a0cd0be7
    resource: repo://docs/upgrade-policy.md
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
---

# Anchors, Focus Mode, and the Formatting Toolbar

Three editor-side decorations plus one transactional guard sit in the same seam between the host page (`alongside-notes.html`) and the React editor island (`src/bn/island.jsx`): the **focus mode dimming** of non-cursor blocks, the **v3 position-level anchor system** that marks up to two document positions with badges so the model can reference them as "锚点1" / "锚点2", and the **proposal-time edit guard** that drops PM transactions touching blocks outside the AI's `edit_workspace` allow-list. They share the same ProseMirror (PM) decoration surface because React rerenders inside `BlockNoteView` wipe any className the host tries to paint by hand, so the only stable render surface is the PM view. Three additional features hang off the same `__alongsidePM` contract surface: the **formatting toolbar** in the topbar (`pmToggleMark`, `pmToggleBulletList`, `pmApplyHeading`, `pmFlashByQuote`), the **slash menu adapter** that merges default BN items with the custom `diagram` / `mindmap` items (`buildSlashMenuItems` / `getSlashMenuItems`), and the **table-bottom `Tab → add row` binding** that BN's free tier doesn't ship. The host-side complement to all of this is `pmFocusTrailing()`, which appends and focuses a trailing paragraph when the document ends on a non-paragraph block, so the formatting toolbar keeps working at document end.

## The PM decoration seam they share

Focus mode, the proposal edit guard, and anchors are all implemented as ProseMirror plugins that own `Decoration.node` / `Decoration.widget` / `filterTransaction` outputs. The plugins are constructed once at module scope in `src/bn/island.jsx` and registered on the tiptap editor in the `EditorIsland` mount effect, after the BN view becomes reachable (`src/bn/island.jsx` lines 1416-1477).

- **Focus mode** lives in `focusPlugin` (key `alongsideFocus`). Its state is `{on, curId}`; `curId` is the BN block id at the cursor. Its `decorations(state)` walks the document `forEach(group => group.forEach(bc => …))` looking for `blockContainer` nodes whose `attrs.id` differs from `curId`, and returns a `Decoration.node(pos, pos + bc.nodeSize, {class: "focus-dim"})` for each (`src/bn/island.jsx` lines 63-99). Every non-cursor top-level block — including the title heading — gets the dim class. The `curId` is read once per `refresh` via `editor.getTextCursorPosition().block.id`.
- **Edit guard** lives in `editGuardPlugin` (key `alongsideEditGuard`). Its state is `{active, allowedIds}`; the host flips `active` and `allowedIds` through the `window.__alongsideEditGuard` handle (lines 118-159, 835-851). It implements `filterTransaction(tr, state)` to silently reject any transaction that changes the document and touches a block id outside `allowedIds`, except for transactions carrying `"alongside-remote"` meta (full-document replaces from the host) or transactions whose affected-block set is empty (selection-only updates).
- **Anchors (v3, position-level)** live in `anchorPlugin` (key `alongsideAnchors`). Its state is `{a, b}` where each entry is either `null` or `{id, pos}` — the BN block id paired with the absolute PM position of the click (`src/bn/island.jsx` lines 161-224). The plugin's `state.apply` runs `tr.mapping.map(pos)` on every document-changing transaction and re-resolves the owning `blockContainer` via `blockIdAtPos`; an anchor whose host block is deleted drops to `null`. The `decorations(state)` walks the document and for each anchored block emits a `Decoration.widget(an.pos, () => span, {side: 10})` that places a `<span class="anchor-badge" contenteditable="false" data-anchor-which="a|b">锚点1|锚点2</span>` exactly at the click coordinate, not at the block tail. This is the v3 fix for the "锚点漂移" report that the v2 (block-id-only) anchor kept drifting to the block end (`docs/upgrade-policy.md` lines 69-77).

All three plugins expose a small refresh function (`refreshFocusDecorations` lines 102-111, `refreshAnchorBadges` lines 237-245, the `__alongsideEditGuard` setter dispatch at lines 837-848) that compares the desired state to `pluginKey.getState(view.state)` and dispatches a transaction with `setMeta(pluginKey, …).setMeta("addToHistory", false)`. Because the meta alone is the change, no document history entry is created when the cursor moves, an anchor toggles, or the guard flips.

The CSS for focus and anchor decorations is injected once on mount: `injectFocusStyle()` appends a `<style>` text node containing `.focus-dim{opacity:.35;transition:opacity .2s}` (`src/bn/island.jsx` lines 419-425) and guards re-injection behind a `focusStyleInjected` flag. The badge selectors `.anchor-badge` live in `alongside-notes.html` lines 597-607, alongside the print-hide rule at line 1039 (`#orb, .bubble, #selBtn, #backlinks, .topbar, .fmt-bar, .resize-h, .anchor-badge, #pmHost .art-copy{ display: none !important; }`).

```mermaid
flowchart LR
    subgraph Host["alongside-notes.html (native JS)"]
      FocusBtn["focusBtn click handler"]
      Toolbar["fmtBar button click"]
      CtrlClick["document mousedown + click inside #pmHost"]
      Snapshot["workspaceSnapshotText / buildSystemPrompt"]
      ImgTool["insert_image tool runner"]
      Guard["setEditGuard proposal lifecycle"]
      Slash["Slash menu filter query"]
    end
    subgraph Island["src/bn/island.jsx (React island)"]
      FocusPlugin["focusPlugin alongsideFocus"]
      GuardPlugin["editGuardPlugin alongsideEditGuard"]
      AnchorPlugin["anchorPlugin alongsideAnchors"]
      Refresh["refreshFocusDecorations / refreshAnchorBadges"]
      Trailing["pmFocusTrailing / pmMoveCursorToEnd"]
      SlashAdapter["buildSlashMenuItems / getAlongsideSlashMenuItems"]
      TabBinding["Tab addRowAfter on table bottom-right"]
      Api["window.__alongsidePM contract surface"]
    end
    subgraph Doc["PM document via tiptap EditorView"]
      Decos["DecorationSet: focus-dim + anchor-badge widgets"]
    end
    FocusBtn --> Api
    Toolbar --> Api
    CtrlClick --> AnchorPlugin
    Snapshot --> Api
    ImgTool --> Api
    Guard --> GuardPlugin
    Slash --> SlashAdapter
    Api --> Refresh
    Refresh --> Doc
    AnchorPlugin --> Doc
    FocusPlugin --> Doc
    GuardPlugin -. filterTransaction .-> Doc
    Trailing --> Doc
    SlashAdapter --> Doc
    TabBinding --> Doc
    Doc -. selectionchange .-> Refresh
```

## Focus mode: turn off the noise, leave the cursor block bright

Focus mode is **purely a PM-decoration feature** — no model API, no command surface beyond a single `pmSetFocus(view, on)` toggle. The host binding is the topbar eye button (`#focusBtn`, markup at `alongside-notes.html` line 1097), registered at lines 4998-5004. Click toggles `focusOn`, persists to `localStorage["alongside.focus"]`, calls `__alongsidePM.pmSetFocus(window.pmView, focusOn)`, and toasts the change. The same persistence path runs through `applyFocusPref()` at lines 4355-4361 when the page boots.

Inside the island:

1. `pmSetFocus(view, on)` sets `ctx.focusOn` and — only when no cursor exists — calls `editor.focus()` so it never steals an already-set cursor from the user or the tests (`src/bn/island.jsx` lines 587-597). It then dispatches `refreshFocusDecorations`.
2. `refreshFocusDecorations()` reads the cursor block id via `editor.getTextCursorPosition().block.id`, dedupes against the last plugin state, and dispatches `tr.setMeta(focusKey, {on, curId}).setMeta("addToHistory", false)` (`src/bn/island.jsx` lines 102-111).
3. `bindFocusEvents()` is registered once and listens for `selectionchange` (anywhere) and `click` inside `ctx.host` (debounced 30 ms via `setTimeout(refreshFocusDecorations, 30)`) so the dim always tracks the user's cursor even when text input fires no PM transaction (`src/bn/island.jsx` lines 407-416). The editor's own `onSelectionChange(refreshFocusDecorations)` is also wired inside the editor island's mount effect so selection-driven focus refresh survives React renders (`src/bn/island.jsx` line 1457).
4. The `EditorIsland`'s `onChange` callback also calls `refreshFocusDecorations` (debounced 30 ms) if `ctx.focusOn` is set, so dim follows block splits/merges without waiting for a selection event (`src/bn/island.jsx` lines 1497-1499).

The known failure mode documented in `docs/repair-acceptance-current.md` (entry "专注模式与美化空回复修复 2026-09-19", lines 46-50) was that the settings panel root called `stopPropagation` on every click and the focus toggle relied on document-level delegation, so the click was swallowed. The fix moved the binding off the panel and onto `#focusBtn` directly, making both the topbar button and any panel entry work — and the entry also confirms that "光标外块与标题均降透明" (both cursor-out blocks and the title heading are dimmed), which matches the current `Decoration.node` implementation. A comment at `alongside-notes.html` line 4997 (`/* 专注模式唯一入口：顶栏按钮 */`) records that the duplicate panel entry was removed.

Operational invariants worth remembering:

- **Decorative only.** `focus-dim` sets `opacity`. It never affects selection, copy/paste, or schema. The print stylesheet hides `.anchor-badge` but keeps `.focus-dim` usable (`.focus-dim` is not in the print-hide list at `alongside-notes.html` line 1039).
- **No undo entry.** `setMeta("addToHistory", false)` keeps cursor moves out of the undo stack.
- **CSS is global, but scoped by class.** `.focus-dim` is appended by `injectFocusStyle()` only once per page load (`focusStyleInjected` flag at lines 420-425) — keeping it minimal avoids a build-time dependency.

## Anchors: two position-level slots, Ctrl+click toggles, badges drawn as widgets

The anchor model is two persistent slots, `ctx.anchors.a` and `ctx.anchors.b`, each a `{id, pos}` record (or `null`). The id is the BN block id of the clicked block, and `pos` is the absolute PM document position at the click coordinate resolved via `view.posAtCoords({left: top})`. Slot set/clear is **not** a command-style setter on `__alongsidePM` — it lives in the island's capture-phase `mousedown` + `click` handler (`bindAnchorEvents` at `src/bn/island.jsx` lines 273-404). The only reads exposed externally are `pmGetAnchors()` (returns just the BN block ids, the v2 contract shape kept for backward compatibility), `pmGetAnchorsDetail()` (the new v3 read that returns `{id, text}` with a 24-char excerpt at the anchor position), and `pmCalcImageAnchor(anchorPos, paraText)` (resolves `insert_image`'s target).

### Click → state transitions

`bindAnchorEvents` is registered once (`bindAnchorEvents.done` flag). It tracks Ctrl/Meta via document-level `keydown` / `keyup` listeners in capture phase, plus a `keydown` `mousedown`/`click` listener pair on `document` that filters to events landing inside `ctx.host`. Two functions manage the badge lookup: `badgeFromEvent(e)` first tries `e.target.closest(".anchor-badge")`, then falls back to `document.elementFromPoint(e.clientX, e.clientY).closest(".anchor-badge")` so the cancel still works when Firefox routes the `mousedown` target through user-select (`src/bn/island.jsx` lines 286-294).

**`mousedown` handler (lines 295-325).** Records `ctx.ctrlAtDown = !!(e.ctrlKey || e.metaKey)`. If the target is a badge:

1. Re-syncs `ctx.anchors.a/b` from the live plugin state (because edits may have remapped positions since the badge was rendered).
2. Reads `which = badge.getAttribute("data-anchor-which")` and calls `setAnchors(which === "a" ? null : ctx.anchors.a, which === "b" ? null : ctx.anchors.b)` — i.e. clears only the slot the badge belongs to. A plain click (no Ctrl) also cancels; a click anywhere on the badge is the universal cancel entry.
3. Sets `ctx.badgeCancelGuard = { t: Date.now() }` and calls `e.preventDefault(); e.stopPropagation()`. The guard causes the same gesture's trailing `click` (lines 326-336) to be swallowed, so the cancel cannot accidentally re-set the anchor on the trailing click.

For non-badge `mousedown` the handler clears the guard and, when Ctrl/Meta is down, calls `e.preventDefault()` to suppress native selection change — Linux Firefox Ctrl+click selects a word, and the BN formatting toolbar that pops up over the selection would otherwise eat the cancel click.

**`click` handler (lines 326-403).** Triggered when `ctx.ctrlDown || ctx.ctrlAtDown || e.ctrlKey || e.metaKey` is true. If the trailing-click guard is set, it is cleared and the click is swallowed. Otherwise:

1. **Click on an existing `.anchor-badge`** → same per-slot cancel as in `mousedown`.
2. **Click anywhere else in the host with Ctrl down** → reads the block id from `e.target.closest("[data-id]")` first (BN block DOM nodes carry `data-id` natively; this is the most reliable resolver, immune to `posAtCoords` failure on custom blocks / tables / viewport edges), with `view.posAtCoords({left: e.clientX, top: e.clientY})` as the precise click position (`src/bn/island.jsx` lines 354-380). If `posAtCoords` returns nothing, fall back to `view.state.selection.from`, and if even that is empty, walk the doc for the block start as the last-resort position. The block id resolver falls back to `editor.getTextCursorPosition().block.id`. Position-resolution collapses to `{id: bid, pos}` (`src/bn/island.jsx` line 381).
3. The toggle semantics (`src/bn/island.jsx` lines 387-394) are position-level, not block-level:

   ```text
   NEAR = 3
   hitAt(an) = an && an.id === bid && |pos - an.pos| <= NEAR

   if hitAt(a)        a = null
   else if hitAt(b)   b = null
   else if !a         a = {id: bid, pos}
   else if !b         b = {id: bid, pos}
   else               b = {id: bid, pos}   // both set: replace b
   ```

The `NEAR = 3` tolerance (≈3 character positions) is what fixes the "锚点跳来去" report: in a table the whole row is one BN block id, and a v2 exact-id toggle cancelled the previous anchor whenever the user clicked any cell in the same row. With position-level matching, clicking a different cell has a different `pos` and creates a new anchor instead. The position is determined by `posAtCoords` and survives subsequent edits because `anchorPlugin.state.apply` runs `tr.mapping.map(pos)` on every document-changing transaction (`src/bn/island.jsx` lines 184-197).

4. After every change, `ensureAnchorBadges()` walks `editor.document`, drops any anchor whose block id is no longer in the document (so `applyWorkspaceOps` deletes / `replaceBlocks` re-anchors are reflected immediately), then calls `refreshAnchorBadges()` to redraw the decoration. The host is notified through `anchorsChanged()` which, when the host has registered a `ctx.callbacks.onAnchorsChanged`, fires `onAnchorsChanged(__alongsidePM.pmGetAnchors())` (`src/bn/island.jsx` lines 246-271).

The fix recorded in `docs/repair-acceptance-current.md` lines 89-94 ("锚点误取消 2026-09-20") was the older v2 problem: a click landing anywhere in the same paragraph as an anchor cancelled it, because the old `anchorInteract` plugin compared block ids only. v3 changed the resolver to be position-level so same-paragraph other positions no longer wipe the anchor.

```mermaid
stateDiagram-v2
    [*] --> empty
    state "both slots null" as empty
    state "a set, b null" as slotA
    state "a null, b set" as slotB
    state "both slots set" as bothSet

    empty --> slotA: click (no match) then fill a
    slotA --> slotA: click (no match) then overwrite a with new pos
    slotA --> empty: hitAt(a) then clear a
    slotA --> bothSet: click (no match) then fill b
    slotB --> slotB: click (no match) then overwrite b
    slotB --> empty: hitAt(b) then clear b
    slotB --> bothSet: click (no match) then fill a
    bothSet --> bothSet: click (no match) then replace b
    bothSet --> slotA: hitAt(b) then clear b
    bothSet --> slotB: hitAt(a) then clear a

    note right of bothSet
      hitAt(an) requires an and an.id equals bid
      and abs(pos minus an.pos) is at most NEAR (3 chars)
      Anchors also dropped when their block id
      leaves editor.document after applyWorkspaceOps
    end note
```

### Badge rendering

`anchorPlugin.decorations` (lines 199-223) walks the doc the same way `focusPlugin` does and for each slot whose `blockIdAtPos(doc, an.pos)` resolves to the stored `an.id`, emits a `Decoration.widget(pos, () => span, {side: 10})` at the stored `pos` (not at `pos + bc.nodeSize - 2` like the v2 innerEnd variant). The widget produces `<span class="anchor-badge" contenteditable="false" data-anchor-which="a|b">锚点N</span>`. The widget renders into the document view, not into React state, so `BlockNoteView`'s rerenders cannot wipe it. The host's CSS in `alongside-notes.html` lines 597-607 (`.anchor-badge { display:inline-block; … border-radius:999px; … animation: popIn .18s … }`) is the only styling surface for the badge; the print-hide rule at `alongside-notes.html` line 1039 makes the badge disappear in print.

### Reading anchors from outside

Three read APIs hang off `__alongsidePM`:

- **`pmGetAnchors()`** (`src/bn/island.jsx` line 609) returns `{a: ctx.anchors.a && ctx.anchors.a.id, b: ctx.anchors.b && ctx.anchors.b.id}` — a plain `{a, b}` of BN block ids. This is the v2 shape, preserved so existing host snapshots and the `[block … anchor1]` / `[block … anchor2]` markers continue to work unchanged.
- **`pmGetAnchorsDetail()`** (lines 611-628, new in v3) returns `{a: {id, text} | null, b: … | null}`. The `text` is `doc.textBetween(an.pos, Math.min(an.pos + 24, doc.content.size), "\n", " ").trim()`, capped at 24 characters. The system prompt renders this as `锚点1: <id>「<text>」` so the agent knows which phrase the user is pointing at (`alongside-notes.html` lines 3965-3970). Older (v2) bundles return `undefined`; the host guards with `PM.pmGetAnchorsDetail ? ... : null`.
- **`pmCalcImageAnchor(anchorPos, paraText)`** (lines 630-645) is the `insert_image` resolver:

  1. If `anchorPos` is `1` or `2` and the matching slot's `id` is still in `editor.document`, return `{ok: true, blockId: id}`.
  2. Else if `paraText` is non-empty, slice it to 24 chars and pick the first block whose plain text `includes(frag)`; return `{ok: true, blockId}`.
  3. Otherwise return `{ok: false}`.

The host calls these in three places:

- **`workspaceSnapshotText()`** at `alongside-notes.html` lines 3933, 3943-3945 reads `pmGetAnchors()` and tags matching blocks with `anchor1` / `anchor2` inside the `[block id="…" index="…" anchor1 anchor2]…[/block]` fences. The companion contract page calls this out at `/openwiki/concepts/contracts.md` lines 92-95.
- **`buildSystemPrompt()`** at `alongside-notes.html` lines 3965-3970 reads both `pmGetAnchors()` (fallback) and `pmGetAnchorsDetail()` (preferred) and renders the anchor lines as `锚点1: <id>「<text>」` when the detail form is available.
- **`insert_image` tool runner** at `alongside-notes.html` lines 3885-3914 maps `"锚点1" | "锚点 1"` → `1`, `"锚点2" | "锚点 2"` → `2`, anything else → `null`, then calls `pmCalcImageAnchor(anchorPos, args.anchor_text.slice(0, 24))`. The runner then calls `__alongsideBN.getBlock(calc.blockId)` and `__alongsideBN.insertBlocks([{type: "image", props: {url, caption}}], ref, "after")` — the image lands immediately after the resolved anchor block. If the anchor block was deleted between the snapshot and the runner call, the runner returns the error `"锚点块已被删除"` (line 3905); `applyWorkspaceOps` similarly calls `ensureAnchorBadges()` after each batch (success line 777, rollback line 781) so deleted targets clear.

### Why anchors stayed strictly inside the island

The 2026-09 v1→v2 cleanup (see `/openwiki/concepts/contracts.md` lines 92-99 and `/openwiki/operations/upgrade-policy.md` lines 60-67) explicitly deleted the v1 command-style members `pmSetAnchor` and `pmClearAnchors` and the `__alongsidePM.anchorKey` reference. Setting anchors is now exclusively the Ctrl+click handler inside `bindAnchorEvents`, while reading is exclusively `pmGetAnchors` / `pmGetAnchorsDetail` / `pmCalcImageAnchor`. Doing set and render in the same code path means the truth (`ctx.anchors.a/b`) and the badge render (`anchorPlugin.decorations`) share the same read of the click coordinates — the v2 race where a dispatch-based setter could disagree with `editor.getTextCursorPosition().block` is gone.

## The proposal-time edit guard

`editGuardPlugin` (key `alongsideEditGuard`, `src/bn/island.jsx` lines 118-159) is the third PM plugin in the same decoration register. It does not draw anything; instead its `filterTransaction(tr, state)` decides whether the transaction is allowed to commit to the editor document. The host flips it on/off through the `window.__alongsideEditGuard` handle, which is two `Object.defineProperty` getters/setters that translate host assignments to PM meta transactions (`src/bn/island.jsx` lines 835-851):

- Setting `__alongsideEditGuard.active = true` dispatches a transaction whose meta carries `{active: true, allowedIds: window.__alongsideEditGuard.__ids || null}` with `setMeta("addToHistory", false)` so the guard flip never enters the undo stack.
- `__alongsideEditGuard.allowedIds` is a backing field (`__ids`); the setter only dispatches a meta transaction if the plugin is already active, so toggling `allowedIds` while the guard is off is a no-op.

The filter (lines 129-159) returns `true` (allow) when:

1. The guard is not active, or `allowedIds` is null (the guard has been turned off but the meta has not flushed yet).
2. The transaction does not change the document (`!tr.docChanged`).
3. The transaction carries `"alongside-remote"` meta — full-document replaces from the host go through, because they are programmatic writes not user typing.
4. No `blockContainer` ids appear in the transaction's affected set (e.g. a pure selection-metadata transaction).
5. At least one affected id is in `allowedIds`.

Otherwise the transaction is dropped at the PM layer. The plugin walks the doc to collect every top-level `blockContainer` (and nested `blockContainer` children) with their absolute positions, then maps each PM step's range against that index to derive the affected id set (lines 136-156). The host wraps the high-level API in `enforceProposalGuard(tr)` (`alongside-notes.html` lines 2200-2218), a final-line sweep that re-asserts the guard after every successful `edit_workspace` round: any non-allowed block whose text drifted from its pre-proposal snapshot is rewritten to the original `content` array.

The operational reason this lives in PM rather than in `applyWorkspaceOps`: during a pending proposal the user is *typing* into the live editor, not asking the host to dispatch a transaction on their behalf. The host's `applyWorkspaceOps` cannot intercept a keystroke, but `filterTransaction` runs on every PM transaction including keystrokes, so the user is blocked from editing outside the affected set before the transaction even touches the document. The host wires the guard from `alongside-notes.html` lines 2222-2236 (`setEditGuard(p)`): the allowed set is `diffBlocks(beforeSig, agentSig)["改"] ∪ ["增"]` — the blocks the agent actually changed or added, *not* the full agent-signature set (which would lock out unrelated edits to untouched blocks). The setter order matters: `allowedIds` is assigned before `active`, because the `active` setter dispatches `setMeta(editGuardKey, { active: true, allowedIds })` using the just-written value.

## Trailing-paragraph focus: `pmFocusTrailing` and `pmMoveCursorToEnd`

Two host-facing helpers handle the "where does the cursor go at document end" problem that the formatting toolbar creates. They are the doc-end complement to `pmSetFocus` and live on the same `__alongsidePM` surface (`src/bn/island.jsx` lines 599-606, 648-661):

- **`pmMoveCursorToEnd()`** (lines 599-606) is the simplest: it reads `editor.document[editor.document.length - 1]`, calls `editor.setTextCursorPosition(last, "end")`, and `editor.focus()`s. Used by `toolNewNote` so the cursor lands on the new empty document.
- **`pmFocusTrailing()`** (lines 648-661) handles the case where the last block is **not** a paragraph. If the last block is already an empty paragraph, the cursor jumps to its start; otherwise a fresh `{ type: "paragraph" }` is appended with `editor.insertBlocks`, and the cursor lands at the start of the new block. This replaces the old `trailingParaPlugin` plugin behavior that was retired with the rest of the v1 PM editor — the host now gets the same UX through a function call. The inline comment at line 647 explicitly tags it as "旧 trailingParaPlugin + 点击空白的等价".

The reason this matters for the formatting toolbar: `pmToggleMark` and `pmApplyHeading` operate on the cursor's block. When the document ends on a non-paragraph block (a checklist, a heading, an image, a table), the toolbar's mark toggles would attach the mark to that block's inline content rather than creating a new paragraph. `pmFocusTrailing()` is the canonical "user wants to type more" entry point: it guarantees the cursor is on a real paragraph before any toolbar or mark command runs.

## Formatting toolbar: the topbar is pure routing

The topbar toolbar (`#fmtBar` in `alongside-notes.html` lines 1057-1078) is a set of `<button data-cmd="…">` elements inside `.fmt-bar`, hand-rolled in markup rather than derived from schema. The buttons split into two groups:

- **Heading dropdown** (`#hDrop` → `#hMenu`, buttons with `data-h`): `h, h2, h3, h4, ""` (paragraph) at lines 1061-1065. Clicking dispatches `applyHeading(b.dataset.h)` (lines 5058-5062) which calls `__alongsidePM.pmApplyHeading(window.pmView, cls)` and on non-error runs `saveAll(); updateWatch();`.
- **Inline mark buttons** with `data-cmd="bold" | "italic" | "underline" | "highlight" | "hl-green" | "hl-blue" | "hl-pink" | "insertUnorderedList" | "insertOrderedList"` at lines 1068-1077.

Routing happens in `execFmt(cmd)` at `alongside-notes.html` lines 5049-5056:

```text
execFmt(cmd):
  cmd == "insertUnorderedList" → pmToggleBulletList(...) → saveAll
  cmd == "insertOrderedList"   → showToast("有序列表请直接用 1. 开头书写")
  cmd.startsWith("hl-")        → pmToggleMark(view, "highlight", cmd.slice(3)) → saveAll
  default                      → pmToggleMark(view, cmd) → if(err) showToast(err); else saveAll()
```

`pmToggleMark` is the only real worker (`src/bn/island.jsx` lines 792-798): `mark ∈ {bold, italic, underline, strike, code}` maps to `editor.toggleStyles({bold:true} | …)`; `mark === "highlight"` calls `editor.toggleStyles({backgroundColor: param || "yellow"})`; anything else returns the string `"不支持的格式: " + mark` and the host toasts it. `pmToggleBulletList()` (line 799) calls `editor.toggleBulletList()`; `pmApplyHeading(view, cls)` (lines 800-807) switches the cursor block between `paragraph` and `heading` with the matching `level` prop, returning `"不支持的标题级别: " + cls` if the cls is not in `{h1…h6}`. The `insertOrderedList` toast hint is at `alongside-notes.html` line 5051 and the rationale is the same as the markdown auto-list for "1." prefixes documented at `/openwiki/workflows/import-export-md.md`.

`pmFlashByQuote(view, q)` is the citation locate-and-flash helper exposed alongside the toolbar surface (`src/bn/island.jsx` lines 810-827). It walks `editor.document`, finds the first block whose plain text `includes(q)`, sets the cursor to its end, scrolls it into view (`scrollIntoView({behavior:"smooth", block:"center"})`), and flashes a yellow background (`rgba(255,213,79,.45)`) for ~900 ms via a setTimeout. The host calls it from `findParaByQuote` (`alongside-notes.html` line 1828) when the bubble inserts a citation marker — the format toolbar is *not* the only consumer, but it shares the same `__alongsidePM` namespace and the same selection-aware surface.

Two host-side details matter:

- **`mousedown` preventDefault on every toolbar button** — lines 5064, 5070, 5115. The block-level markup buttons (`#hDropBtn`, `#hMenu button`, every `#fmtBar button`) call `e.preventDefault()` on `mousedown` so the toolbar click does **not** transfer DOM focus away from the editor and trash the selection. Without this, clicking any toolbar button collapses the user's selection to a cursor and the subsequent mark toggle is a no-op on empty selection.
- **Button active state** is recomputed on `selectionchange` and after every toolbar click: `updateFmtBtnState()` at lines 5126-5142 walks `#fmtBar button`s, and for `cmd ∈ {bold, italic, underline, highlight}` (mapped to PM mark names `bold, italic, underline, backgroundColor`) calls `pmView.state.doc.nodesBetween(from, to, node => { if(node.marks.some(m => m.type.name === markName)) active = true })` and toggles `.active` on the button. Empty selection clears `.active`. The function is a no-op when `window.pmView` is missing or the view has no focus — `selectionchange` may fire before the editor bundle finishes loading, and the guard keeps the toolbar silent in that window.

The toolbar sits inside the topbar; the eye/focus button is its sibling (`#focusBtn` at line 1097). Both topbar entry points coexist with any settings panel toggle, but `docs/repair-acceptance-current.md` lines 46-50 records that the panel-root `stopPropagation` made the duplicate panel entry silently inert — it has since been removed and only the topbar entry remains, per `alongside-notes.html` line 4997's comment (`/* 专注模式唯一入口：顶栏按钮（设置面板里的开关已移除——同一功能不重复放两处） */`).

## Slash menu: defaults merged with alongside's advanced blocks

The slash menu is wired through `SuggestionMenuController` in the `EditorIsland` (`src/bn/island.jsx` lines 1505-1508, with `triggerCharacter: "/"` and `getItems: async query => buildSlashMenuItems(editor, query)`). The adapter sits in `buildSlashMenuItems` (lines 1083-1095):

```text
buildSlashMenuItems(editor, query):
  defaults = getDefaultReactSlashMenuItems(editor)
  custom   = getAlongsideSlashMenuItems(editor).filter(it => !defaults.some(d => d.title === it.title))
  all      = defaults ++ custom
  if query empty: return all
  return all.filter(it =>
    it.title.toLowerCase().includes(q) ||
    (it.aliases || []).some(a => a.toLowerCase().includes(q)) ||
    (it.subtext || "").toLowerCase().includes(q))
```

`getAlongsideSlashMenuItems(editor)` (in `src/bn/advanced-blocks.js` lines 427-462) returns the two custom items — `Diagram 图表` and `Mindmap 思维导图` — alongside the BN defaults. The `title` dedup avoids the case where BN ships its own "Heading" or similar item with the same title. Each custom item carries `aliases` (e.g. `diagram / mermaid / flowchart / tubiao / liucheng` for the chart item, `mindmap / daotu / tree / outline` for the mindmap item) so the filter matches Chinese pinyin and English search terms interchangeably. The `onItemClick` callbacks use `insertOrUpdateBlockForSlashMenu(editor, {type, props, content})` with starter content (`graph TD\n  A[起点] --> B(处理) …` for diagram, an indented outline for mindmap) so a freshly inserted block has visible content rather than an empty body.

The merged list is also exposed on `__alongsideBN.getSlashMenuItems(editor, query)` (`src/bn/island.jsx` line 920) for protocol-layer consumers; the protocol layer takes a `query` so external tools can pre-filter the same way the UI does. `BlockNoteView` is configured with `slashMenu:false` in the editor island (`src/bn/island.jsx` line 1496), meaning the host's `SuggestionMenuController` is the only path — there is no BN-built slash menu to deduplicate against.

## Table-bottom `Tab → add row` binding

BlockNote's free tier does not bind `Tab` to "add row after the last row when the cursor is in the last cell" (the keyboard shortcut lives in the upstream `structureKeymap` extension that ships with the paid tier). The editor island patches it directly on `editor._tiptapEditor.view.dom` inside the mount effect (`src/bn/island.jsx` lines 1418-1456):

```text
keydown on view.dom, capture phase:
  if key !== "Tab" or shiftKey: return
  walk $from.depth ancestors:
    on first hit of type "table" or "tableRow":
      find nearest "table" ancestor and nearest "tableRow" ancestor
      tableDepth, rowDepth = …, …
      rowIndex = $from.index(tableDepth)
      cellIndex = $from.index(rowDepth)
      if rowIndex === table.childCount - 1 and cellIndex === row.childCount - 1:
        addRowAfter(state, view.dispatch)
        ev.preventDefault()
      break
```

`addRowAfter` is imported from `prosemirror-tables` (line 59) — the same package the BN core depends on, so the schema is guaranteed compatible. The handler only acts on the **last cell of the last row** of a table, which matches the standard spreadsheet UX; other Tab presses are left alone so BN's default cell-to-cell navigation still works. There is no opt-in flag: every table in every note gets the binding the moment the editor mounts.

## Where each piece wires together

```mermaid
sequenceDiagram
    participant User as User
    participant Topbar as Topbar (#focusBtn / #fmtBar)
    participant Host as alongside-notes.html
    participant API as __alongsidePM (island)
    participant PM as PM (BlockNote/tiptap)
    participant Snap as workspaceSnapshotText / buildSystemPrompt

    U->>Topbar: click focusBtn
    Topbar->>API: pmSetFocus(view, on)
    API->>PM: dispatch tr.setMeta(focusKey, {on, curId})
    PM-->>API: decorations for non-cursor blocks
    Note over PM: injectFocusStyle has appended .focus-dim once

    U->>Topbar: Ctrl+click in #pmHost
    Topbar->>API: bindAnchorEvents mousedown + click
    API->>API: toggle ctx.anchors.a/b (NEAR=3 position match)
    API->>PM: dispatch tr.setMeta(anchorPluginKey, {a,b})
    PM-->>API: anchor-badge widgets render at stored pos
    API-->>Snap: pmGetAnchors() (next snapshot)
    Snap-->>U: snapshot fences tagged anchor1/anchor2

    Note over Host,PM: During an active proposal
    Host->>API: __alongsideEditGuard.allowedIds = Set; active = true
    API->>PM: dispatch tr.setMeta(editGuardKey, {active, allowedIds})
    U->>PM: keystroke outside allowedIds
    PM-->>U: filterTransaction rejects transaction

    U->>Topbar: click fmt button
    Topbar->>API: pmToggleMark / pmToggleBulletList / pmApplyHeading
    API->>PM: editor.toggleStyles / updateBlock
    PM-->>Host: onTransaction to saveAll
    Host->>Topbar: updateFmtBtnState via selectionchange

    U->>PM: type "/" at start of line
    PM->>API: SuggestionMenuController.getItems(query)
    API-->>PM: defaults + diagram + mindmap, filtered
    U->>PM: click item
    PM->>API: insertOrUpdateBlockForSlashMenu
```

The same `__alongsidePM.pmGetAnchors()` read that the focus & anchor buttons feed during interactions is the read `workspaceSnapshotText()` uses to mark `[block … anchor1 anchor2]` in every system prompt (`alongside-notes.html` lines 3933, 3943-3945, 3965-3970). And `pmCalcImageAnchor` is the only anchor-aware function the model can call from `insert_image` — the **cursor-click anchor** is a UI mechanism with one programmatic resolver (`pmCalcImageAnchor`), one v3 detail read (`pmGetAnchorsDetail`), and one v2-compatible id-only read (`pmGetAnchors`) consumed by both the snapshot builder and `ensureAnchorBadges`'s internal cleanup after batch edits.

## Failure modes and invariants worth remembering

- **Decorative plugins are not undoable.** `refreshFocusDecorations`, `refreshAnchorBadges`, and the `__alongsideEditGuard.active` setter all pass `setMeta("addToHistory", false)`, so cursor moves, anchor toggles, and guard toggles never grow the undo stack (`src/bn/island.jsx` lines 110, 244, 838-848).
- **Badges self-heal after deletion.** `ensureAnchorBadges` runs after every state change of `ctx.anchors` (lines 251-271) and after every `applyWorkspaceOps` call (line 777 / rollback line 781). A block deleted by another tool or path disappears from `editor.document`; the next ensure check nulls its anchor slot and redraws.
- **`pmSetFocus` does not steal focus.** When `on` is true but `editor.getTextCursorPosition().block.id` is already truthy, the API skips `editor.focus()` (lines 590-594). This was the issue behind the `2026-09-19` audit entry about the topbar hidden synth-click being eaten by the panel.
- **Toolbar `mousedown` preventDefault is load-bearing.** Dropping it makes `updateFmtBtnState` see an empty selection and never turn on the bold/italic button even when the user's text is actually bold (`alongside-notes.html` lines 5064, 5070, 5115).
- **Anchor click resolution prefers DOM over `posAtCoords`.** `bindAnchorEvents.click` reads `e.target.closest("[data-id]")` first (BN's native block id attribute), then falls back to `blockIdAtPos(posAtCoords(...))`, then to the cursor block id. This stack keeps the click handler robust against custom blocks (diagram / mindmap), table cells (where `posAtCoords` can land on the cell wrapper rather than the row), and viewport-edge clicks where `posAtCoords` returns `null` (`src/bn/island.jsx` lines 354-381).
- **Anchor toggle is position-based with NEAR=3 tolerance.** Same id + `|Δpos| ≤ 3` clears that slot; otherwise fill empty slot (a first, b second) or replace b when both are set. The same-paragraph but different-cell case is now a "new position, same id" that fills the empty slot rather than cancelling the old one — the v2 "锚点跳来跳去" report (`src/bn/island.jsx` lines 387-394; `docs/repair-acceptance-current.md` lines 89-94).
- **`pmCalcImageAnchor` caps text fragments at 24 chars.** The text-fragment fallback slices `paraText` to 24 characters (`src/bn/island.jsx` line 637) so a long quote cannot accidentally match a later block. Only the first block whose plain text `includes(frag)` wins; there is no fuzzy match.
- **`pmGetAnchors` returns block ids; `pmGetAnchorsDetail` returns `{id, text}`.** The v2 contract shape is preserved so legacy snapshots still work, while the v3 detail read is what the system prompt quotes back to the agent (`src/bn/island.jsx` lines 609-628). Host guards with `PM.pmGetAnchorsDetail ? … : null` for older bundles.
- **The edit guard is a filter, not an editor.** `editGuardPlugin.filterTransaction` does not modify the transaction — it only allows or rejects it. The host's `enforceProposalGuard(tr)` high-level API sweep (`alongside-notes.html` lines 2200-2218) catches anything that slipped past, so the guard is defense-in-depth, not the sole gate.
- **`pmFlashByQuote` flashes for ~900 ms.** The yellow background is applied with a 900 ms `setTimeout` removal (`src/bn/island.jsx` lines 821-822); repeated flashes chain timeouts but do not stack backgrounds because the cleanup clears `dom.style.background = ""`. Calling it on an empty `q` simply returns `false`.
- **`pmFocusTrailing` always focuses.** The function ends with `editor.focus()` (`src/bn/island.jsx` line 658), so a non-empty document that the host marked dirty with the keyboard can be reactivated by calling this helper from any context.
- **Badge cancel runs on `mousedown`, not `click`.** Firefox stops dispatching `click` on `contenteditable:false` widget elements once the document is dirty (lines 280-285, in-source comment). The `badgeCancelGuard` swallows the trailing `click` of the same gesture to prevent "cancel then immediately re-set" races (`src/bn/island.jsx` lines 295-336).
- **Contract version is 3.** `api.contractVersion = 3` (`src/bn/island.jsx` line 854). The v3 step added `pmGetAnchorsDetail` and upgraded anchor semantics from `{blockId}` to `{id, pos}` so badges stop drifting to block ends; `pmGetAnchors` keeps the v2 shape for snapshot backward compatibility. `api.supports(name)` (line 855) is the capability probe — the host uses it where guards are too coarse.

## Cross-references

- The contract surface (`__alongsidePM.pmGetAnchors`, `pmGetAnchorsDetail`, `pmCalcImageAnchor`, `pmSetFocus`, `pmMoveCursorToEnd`, `pmFocusTrailing`, `pmToggleMark`, `pmApplyHeading`, `pmToggleBulletList`, `pmFlashByQuote`) and their v1→v2 deletions / v2→v3 additions: `/openwiki/concepts/contracts.md` lines 73-120; the canonical member table at `/openwiki/operations/upgrade-policy.md` lines 40-77.
- How the React island mounts the tiptap editor and registers these plugins (`focusPlugin` / `anchorPlugin` / `editGuardPlugin`): `/openwiki/architecture/editor-island.md` lines 52-78 ("Mounted ProseMirror plugins: focus mode, anchors, and the proposal edit-guard").
- How `pmCalcImageAnchor` fits into `insert_image`'s tool runner and how anchor1/anchor2 mark blocks inside the `[block …]` snapshot fences: `/openwiki/workflows/ai-tool-roundtrip.md` (the snapshot-preamble section); `alongside-notes.html` lines 3873-3914, 3927-3955.
- The slash-menu adapter and custom `diagram` / `mindmap` items: `/openwiki/architecture/editor-island.md` lines 96, 112 (`getAlongsideSlashMenuItems` and `buildSlashMenuItems`); `/openwiki/architecture/editor-island.md` lines 102-110 (custom block specs).
- Audit-fix history that changed the live semantics: `docs/repair-acceptance-current.md` lines 46-50 (focus mode click swallow + beautify fix), lines 89-94 (anchor cancellation + checklist edit + workspace consistency), `alongside-notes.html` line 5051 (`insertOrderedList` toast hint).
