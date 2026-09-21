---
type: workflow
title: Anchors, Focus Mode, and the Formatting Toolbar
description: How the alongside note editor decorates the ProseMirror document for focus mode and anchor badges, how Ctrl+click toggles the two anchor slots, and how the host's topbar formatting toolbar routes through __alongsidePM.
tags: [editor, blocknote, prosemirror, decoration, anchors, focus-mode, formatting-toolbar, alongsidepm]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-20ee389e00599480074c5db4
    resource: repo://docs/repair-acceptance-current.md
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Anchors, Focus Mode, and the Formatting Toolbar

Three editor-side features all sit in the same seam between the host page and the React editor island: the **focus mode dimming** of non-cursor blocks, the **anchor system** that marks up to two blocks so the model can reference them as "锚点1" / "锚点2", and the **formatting toolbar** in the topbar that issues bold / italic / highlight / heading / list commands. All three live in the React island (`src/bn/island.jsx`), are exposed through `window.__alongsidePM`, and are driven from `alongside-notes.html`. This page ties them together as one workflow because they share the same ProseMirror (PM) decoration surface and the same `__alongsidePM` contract surface.

## The PM decoration seam they share

Both focus mode and anchors are implemented as ProseMirror plugins that own `Decoration.node` / `Decoration.widget` outputs, because React rerenders inside `BlockNoteView` wipe any className the host tries to paint by hand. The plugins are constructed once at module scope in `src/bn/island.jsx` and registered on the tiptap editor during the island's mount effect (`src/bn/island.jsx` lines 60-156, 1146-1154).

- **Focus mode** lives in `focusPlugin` (key `alongsideFocus`). Its state is `{on, curId}`; `curId` is the BN block id at the cursor. Its `decorations(state)` walks the document `forEach(group => group.forEach(bc => …))` looking for `blockContainer` nodes whose `attrs.id` differs from `curId`, and returns a `Decoration.node(pos, pos + bc.nodeSize, {class: "focus-dim"})` for each (`src/bn/island.jsx` lines 60-97). Every non-cursor top-level block — including the title heading — gets the dim class.
- **Anchors** live in `anchorPlugin` (key `alongsideAnchors`). Its state is `{a, b}` (two BN block id slots). Its `decorations(state)` emits a `Decoration.widget(innerEnd, () => …, {side: 10})` at `innerEnd = pos + bc.nodeSize - 2` for each anchored block, rendering a `span.anchor-badge[data-anchor-which="a|b"]` with text "锚点1" or "锚点2" (`src/bn/island.jsx` lines 113-156).

Both plugins expose a small "refresh" function (`refreshFocusDecorations` lines 100-109, `refreshAnchorBadges` lines 158-165) that compares the desired state to `pluginKey.getState(view.state)` and dispatches a transaction with `setMeta(pluginKey, …).setMeta("addToHistory", false)`. Because the meta alone is the change, no document history entry is created when the cursor moves or an anchor toggles.

The CSS for both decorations is injected once on mount: `injectFocusStyle()` appends a `<style>` text node containing `.focus-dim{opacity:.35;transition:opacity .2s}` (`src/bn/island.jsx` lines 226-233). The badge selectors `.anchor-badge` are picked up from `alongside-pm.css` (printed as `.anchor-badge, #pmHost .art-copy` in the `@media print` block at `alongside-notes.html` line 770) and from `src/bn/island.jsx` itself.

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart LR
    subgraph Host["alongside-notes.html (native JS)"]
      FocusBtn["#focusBtn click handler"]
      Toolbar["#fmtBar button[data-cmd]"]
      CtrlClick["document click (Ctrl/Meta down) inside #pmHost"]
      Snapshot["buildSystemPrompt pmGetAnchors"]
      ImgTool["insert_image tool runner"]
    end
    subgraph Island["src/bn/island.jsx (React island)"]
      FocusPlugin["focusPlugin (alongsideFocus)"]
      AnchorPlugin["anchorPlugin (alongsideAnchors)"]
      Refresh["refreshFocusDecorations / refreshAnchorBadges"]
      Api["window.__alongsidePM<br/>pmSetFocus / pmGetAnchors / pmCalcImageAnchor<br/>pmToggleMark / pmToggleBulletList / pmApplyHeading"]
    end
    subgraph Doc["PM document via tiptap EditorView"]
      Decos["DecorationSet: focus-dim + anchor-badge widgets"]
    end
    FocusBtn --> Api
    Toolbar --> Api
    CtrlClick --> AnchorPlugin
    Snapshot --> Api
    ImgTool --> Api
    Api --> Refresh
    Refresh --> Doc
    AnchorPlugin --> Doc
    FocusPlugin --> Doc
    Doc -. selectionchange .-> Refresh
```

## Focus mode: turn off the noise, leave the cursor block bright

Focus mode is **purely a PM-decoration feature** — no model API, no command surface beyond a single `pmSetFocus(view, on)` toggle. The host binding is the topbar eye button (`#focusBtn`) at `alongside-notes.html` line 822, registered at lines 3402-3409. Click toggles `focusOn`, persists to `localStorage["alongside.focus"]`, calls `__alongsidePM.pmSetFocus(window.pmView, focusOn)`, and toasts the change.

Inside the island:

1. `pmSetFocus(view, on)` sets `ctx.focusOn` and — only when no cursor exists — calls `editor.focus()` so it never steals an already-set cursor from the user or the tests (`src/bn/island.jsx` lines 320-330). It then dispatches `refreshFocusDecorations`.
2. `refreshFocusDecorations()` reads the cursor block id via `editor.getTextCursorPosition().block.id`, dedupes against the last plugin state, and dispatches `tr.setMeta(focusKey, {on, curId}).setMeta("addToHistory", false)` (`src/bn/island.jsx` lines 100-109).
3. `bindFocusEvents()` is registered once and listens for `selectionchange` (anywhere) and `click` inside `ctx.host` (debounced 30 ms via `setTimeout(refreshFocusDecorations, 30)`) so the dim always tracks the user's cursor even when text input fires no PM transaction (`src/bn/island.jsx` lines 215-224). `editor.onSelectionChange(refreshFocusDecorations)` is also wired inside the editor island's mount effect so selection-driven focus refresh survives React renders (`src/bn/island.jsx` line 1135).
4. The EditorIsland's `onChange` callback also calls `refreshFocusDecorations` if `ctx.focusOn` is set, so dim follows block splits/merges without waiting for a selection event (`src/bn/island.jsx` line 1176).

The known failure mode documented in `docs/repair-acceptance-current.md` (entry "专注模式无效 2026-09-19", lines 46-50) was that the settings panel root called `stopPropagation` on every click and the focus toggle relied on document-level delegation, so the click was swallowed. The fix moved the binding off the panel and onto `#focusToggle` directly, making both the topbar button and any panel entry work — and the entry also confirms that "光标外块与标题均降透明" (both cursor-out blocks and the title heading are dimmed), which matches the current `Decoration.node` implementation.

Operational invariants worth remembering:

- **Decorative only.** `focus-dim` sets `opacity`. It never affects selection, copy/paste, or schema. Print stylesheet hides `.anchor-badge` but keeps focus-dim usable (`.focus-dim` is not in the print-hide list at `alongside-notes.html` line 770).
- **No undo entry.** `setMeta("addToHistory", false)` keeps cursor moves out of the undo stack.
- **CSS is global, but scoped by class.** `.focus-dim` is appended by `injectFocusStyle()` only once per page load (`focusStyleInjected` flag at lines 226-233) — keeping it minimal avoids a build-time dependency.

## Anchors: two slots, Ctrl+click toggles, badges drawn as widgets

The anchor model is two persistent BN block id slots, `ctx.anchors.a` and `ctx.anchors.b`. They are **not** command-style setters on `__alongsidePM` — set/clear lives in the island's capture-phase click handler (`bindAnchorEvents` at `src/bn/island.jsx` lines 181-212) and the only read methods exposed externally are `pmGetAnchors()` and `pmCalcImageAnchor(anchorPos, paraText)`.

### Click → state transitions

`bindAnchorEvents` is registered once (`bindAnchorEvents.done` flag). It tracks Ctrl/Meta via document-level `keydown` / `keyup` listeners in capture phase, and a capture-phase `click` listener on `document` that filters to `ctx.ctrlDown && ctx.host.contains(e.target)` (`src/bn/island.jsx` lines 184-211). When the filter passes:

1. **Click on an existing `.anchor-badge`** → clears that specific slot (uses `badge.getAttribute("data-anchor-which")` to pick `a` or `b`). Calls `e.preventDefault()` and `e.stopPropagation()`.
2. **Click anywhere else in the host with Ctrl down** → reads the cursor block via `editor.getTextCursorPosition().block.id` and applies the toggle (`src/bn/island.jsx` lines 198-210):
   - Both anchors equal the new id → both clear (`ctx.anchors = {a: null, b: null}`).
   - Only `a` equals the new id → `a` clears.
   - Only `b` equals the new id → `b` clears.
   - Otherwise, fill the first empty slot (`if(!ctx.anchors.a) a = id; else b = id`).
3. After every change, `ensureAnchorBadges()` walks the editor document, removes any anchor whose block id no longer exists (so deletes from `applyWorkspaceOps` are reflected immediately), then calls `refreshAnchorBadges()` to redraw the decoration. The host is then notified through `anchorsChanged()` which, when the host has registered a `ctx.callbacks.onAnchorsChanged`, fires `onAnchorsChanged(__alongsidePM.pmGetAnchors())` (lines 166-179, 208-209).

The key invariant — which the `2026-09-20` audit entry "锚点误取消" in `docs/repair-acceptance-current.md` lines 89-94 specifically fixed — is that **clearing requires an exact positional hit**. Earlier logic cancelled an anchor whenever a click landed anywhere in the same paragraph, so Ctrl+clicking a different position in an already-anchored paragraph wiped the anchor. The current code only cancels on an exact id match (lines 201-205), and same-paragraph other positions either fill the empty slot or reset anchor `a` as ordinary progression.

### Badge rendering

`anchorPlugin.decorations` walks the doc the same way `focusPlugin` does (top-level `blockGroup.forEach(bc => …)`) and for each `blockContainer` whose `attrs.id` matches `a` or `b`, it emits a `Decoration.widget(innerEnd, () => {…}, {side: 10})` that produces a `<span class="anchor-badge" contenteditable="false" data-anchor-which="a|b">锚点N</span>` (`src/bn/island.jsx` lines 113-156). The widget renders into the document view, not into React state, so `BlockNoteView`'s rerenders cannot wipe it. The host's existing CSS in `alongside-pm.css` and the print-hide rule at `alongside-notes.html` line 770 (`#pmHost .art-copy` plus `.anchor-badge`) are the only styling surface for the badge.

### Reading anchors from outside

`pmGetAnchors()` returns `{a: ctx.anchors.a, b: ctx.anchors.b}` — a plain `{a, b}` of BN block ids (`src/bn/island.jsx` line 342). The host calls it in two places:

- **`buildSystemPrompt()`** at `alongside-notes.html` lines 2791, 2801-2802 reads `anchors` and tags matching blocks in the snapshot with `anchor1` / `anchor2` inside the `[block id="…" index="…" anchor1 anchor2]…[/block]` fences. The companion contract page calls this out at `/openwiki/concepts/contracts.md` lines 60-63.
- **`insert_image` tool runner** at `alongside-notes.html` lines 2746-2763 maps `"锚点1" | "锚点 1"` → `1`, `"锚点2" | "锚点 2"` → `2`, anything else → `null`, then calls `pmCalcImageAnchor(anchorPos, args.anchor_text.slice(0, 24))`.

`pmCalcImageAnchor(anchorPos, paraText)` at `src/bn/island.jsx` lines 344-358 is the resolution path:

1. If `anchorPos` is `1` or `2` and the matching slot is set to an id still present in `editor.document`, return `{ok: true, blockId: id}`.
2. Else if `paraText` is non-empty, slice it to 24 chars and pick the first block whose plain text `includes(frag)`; return `{ok: true, blockId}`.
3. Otherwise return `{ok: false}`.

The runner then calls `__alongsideBN.insertBlocks([{type: "image", props: {url, caption}}], ref, "after")` — the image lands immediately after the resolved anchor block. If the anchor block was deleted between the snapshot and the runner call, the runner returns the error `"锚点块已被删除"` (`alongside-notes.html` line 2762); `applyWorkspaceOps` similarly calls `ensureAnchorBadges()` after each batch so deleted targets clear (`src/bn/island.jsx` line 490).

### Why anchors stayed strictly inside the island

The 2026-09 cleanup (see `/openwiki/concepts/contracts.md` lines 77-79) explicitly deleted the v1 command-style members `pmSetAnchor` and `pmClearAnchors` and the `__alongsidePM.anchorKey` reference. Setting anchors is now exclusively the Ctrl+click handler, while reading is exclusively `pmGetAnchors` / `pmCalcImageAnchor`. This removes a class of race the old API suffered: a dispatch-based setter could disagree with where `editor.getTextCursorPosition().block` actually was, so badges would render on the wrong block. Doing it inside `bindAnchorEvents` makes the truth and the render share the same read.

## Formatting toolbar: the topbar is pure routing

The topbar toolbar (`#fmtBar` in `alongside-notes.html` lines 786-807) is a set of `<button data-cmd="…">` elements. There is no toolbar built from a schema — every button is hand-rolled in markup. The buttons split into two groups:

- **Heading dropdown** (`#hDrop` → `#hMenu`, buttons with `data-h`): `h, h2, h3, h4, ""` (paragraph) at lines 788-796. Clicking dispatches `applyHeading(b.dataset.h)` (lines 3463-3467) which calls `__alongsidePM.pmApplyHeading(window.pmView, cls)` and on non-error runs `saveAll(); updateWatch();`.
- **Inline mark buttons** with `data-cmd="bold" | "italic" | "underline" | "highlight" | "hl-green" | "hl-blue" | "hl-pink" | "insertUnorderedList" | "insertOrderedList"` at lines 797-806.

Routing happens in `execFmt(cmd)` at `alongside-notes.html` lines 3453-3461:

```text
execFmt(cmd):
  cmd == "insertUnorderedList" → pmToggleBulletList(...) → saveAll
  cmd == "insertOrderedList"   → showToast("有序列表请直接用 1. 开头书写")
  cmd.startsWith("hl-")        → pmToggleMark(view, "highlight", cmd.slice(3)) → saveAll
  default                      → pmToggleMark(view, cmd) → if(err) showToast(err); else saveAll()
```

`pmToggleMark` is the only real worker: `mark ∈ {bold, italic, underline, strike, code}` maps to `editor.toggleStyles({bold:true} | …)`; `mark === "highlight"` calls `editor.toggleStyles({backgroundColor: param || "yellow"})`; anything else returns the string `"不支持的格式: " + mark` and the host toasts it (`src/bn/island.jsx` lines 504-511). `pmToggleBulletList()` and `pmApplyHeading(view, cls)` (lines 512-520) round out the toolbar surface: `pmApplyHeading` switches the cursor block between `paragraph` and `heading` with the matching `level` prop.

Two host-side details matter:

- **`mousedown` preventDefault on every toolbar button** — lines 3469, 3475, 3513. The block-level markup buttons (`#hDropBtn`, `#hMenu button`, every `#fmtBar button`) call `e.preventDefault()` on `mousedown` so the toolbar click does **not** transfer DOM focus away from the editor and trash the selection. Without this, clicking any toolbar button collapses the user's selection to a cursor and the subsequent mark toggle is a no-op on empty selection.
- **Button active state** is recomputed on `selectionchange` and after every toolbar click: `updateFmtBtnState()` at lines 3524-3540 walks `#fmtBar button`s, and for `cmd ∈ {bold, italic, underline, highlight}` (mapped to PM mark names `bold, italic, underline, backgroundColor`) calls `pmView.state.doc.nodesBetween(from, to, node => { if(node.marks.some(m => m.type.name === markName)) active = true })` and toggles `.active` on the button. Empty selection clears `.active`.

The toolbar sits inside the topbar; the eye/focus button is its sibling (`#focusBtn` at line 822). Both topbar entry points coexist with any settings panel toggle, but `docs/repair-acceptance-current.md` (lines 48-50) records that the panel-root `stopPropagation` made the duplicate panel entry silently inert — it has since been removed and only the topbar entry remains, per `alongside-notes.html` line 3402's comment (`/* 专注模式唯一入口：顶栏按钮 */`).

## Where each piece wires together

```mermaid
sequenceDiagram
    participant U as User
    participant Topbar as Topbar (#focusBtn / #fmtBar)
    participant Host as alongside-notes.html
    participant API as __alongsidePM (island)
    participant PM as PM (BlockNote/tiptap)
    participant Snap as buildSystemPrompt

    U->>Topbar: click focusBtn
    Topbar->>API: pmSetFocus(view, on)
    API->>PM: dispatch tr.setMeta(focusKey, {on, curId})
    PM-->>API: decorations for non-cursor blocks
    Note over PM: injectFocusStyle has appended .focus-dim once

    U->>Topbar: Ctrl+click in #pmHost
    Topbar->>API: bindAnchorEvents capture click
    API->>API: toggle ctx.anchors.a/b (by block id)
    API->>PM: dispatch tr.setMeta(anchorPluginKey, {a,b})
    PM-->>API: anchor-badge widgets render
    API-->>Snap: pmGetAnchors() (next snapshot)
    Snap-->>U: snapshot fences tagged anchor1/anchor2

    U->>Topbar: click fmt button
    Topbar->>API: pmToggleMark / pmToggleBulletList / pmApplyHeading
    API->>PM: editor.toggleStyles / updateBlock
    PM-->>Host: onTransaction → saveAll()
    Host->>Topbar: updateFmtBtnState via selectionchange
```

The same `__alongsidePM.pmGetAnchors()` read that the focus & anchor buttons feed during interactions is the read `buildSystemPrompt()` uses to mark `[block … anchor1 anchor2]` in every system prompt (`alongside-notes.html` lines 2791, 2801-2802). And `pmCalcImageAnchor` is the only anchor-aware function the model can call from `insert_image`, which means the **cursor-click anchor** is a UI mechanism with one read-only programmatic mirror (the `pmCalcImageAnchor` resolver) and one shared read (`pmGetAnchors`) consumed by both the snapshot builder and — internally by `ensureAnchorBadges` — the cleanup after batch edits.

## Failure modes and invariants worth remembering

- **Decorative plugins are not undoable.** `refreshFocusDecorations` and `refreshAnchorBadges` both pass `setMeta("addToHistory", false)`, so cursor moves and anchor toggles never grow the undo stack (`src/bn/island.jsx` lines 108, 164).
- **Badges self-heal after deletion.** `ensureAnchorBadges` runs after every state change of `ctx.anchors` and after every `applyWorkspaceOps` call (line 490). A block deleted by another tool or path disappears from `editor.document`; the next ensure check nulls its anchor slot and redraws.
- **`pmSetFocus` does not steal focus.** When `on` is true but `editor.getTextCursorPosition().block.id` is already truthy, the API skips `editor.focus()` (lines 320-329). This was the issue behind the `2026-09-19` audit entry about the topbar hidden synth-click being eaten by the panel.
- **Toolbar `mousedown` preventDefault is load-bearing.** Dropping it makes `updateFmtBtnState` see an empty selection and never turn on the bold/italic button even when the user's text is actually bold.
- **Anchor resolution caps at 24 chars.** `pmCalcImageAnchor`'s text-fragment fallback slices `paraText` to 24 characters (`src/bn/island.jsx` line 349) so a long quote cannot accidentally match a later block. Only the first block whose plain text `includes(frag)` wins; there is no fuzzy match.
- **`pmGetAnchors` is the only anchor read on the contract.** The host does not need (and never had in v2) a setter. The handler is inside the island because the truth and the badge render share the same `editor.getTextCursorPosition().block` read.

## Cross-references

- The contract surface (`__alongsidePM.pmGetAnchors`, `pmCalcImageAnchor`, `pmSetFocus`, `pmToggleMark`, `pmApplyHeading`, `pmToggleBulletList`) and their v1→v2 deletions: `/openwiki/concepts/contracts.md` lines 60-69, 77-79.
- How the React island mounts the tiptap editor and registers these plugins: `/openwiki/architecture/editor-island.md` lines 50-64 ("Mounted ProseMirror plugins: focus mode and anchors").
- How `pmCalcImageAnchor` fits into `insert_image`'s tool runner and how anchor1/anchor2 mark blocks inside the `[block …]` snapshot fences: `/openwiki/workflows/ai-tool-roundtrip.md` (the snapshot-preamble section), `alongside-notes.html` lines 2746-2763, 2791-2803.
- Audit-fix history that changed the live semantics (focus mode click swallow, exact-position anchor cancellation, ordered list routing): `docs/repair-acceptance-current.md` lines 46-50 (focus mode + beautify fix), lines 89-94 (anchor cancellation + checklist edit + workspace consistency), `alongside-notes.html` line 3456 (`insertOrderedList` toast hint).
