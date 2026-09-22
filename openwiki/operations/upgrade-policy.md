---
type: operations
title: Dependency Lock & Upgrade Policy
description: Why every dependency is pinned to an exact version, the three-layer upstream risk alongside → BlockNote 0.x → tiptap v3, the 13-link npm test gate that is the only upgrade approval, the contractVersion=3 member list that defines the host↔island breaking-change contract, the proposal-time __alongsideEditGuard handle, and the __alongsideBN AI Block Protocol surface.
tags: [upgrade-policy, exact-pinning, blocknote, tiptap, prosemirror, npm-test, regression, contract-version, alongsidepm, alongsidebn, edit-guard, ai-block-protocol, breaking-change]
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-29f6d63d6da9c67d9cb84a47
    resource: repo://docs/block_design.md
  - id: openwiki-source-8beb7cd6778576cd166c5ca2
    resource: repo://docs/regression-2026-09.js
  - id: openwiki-source-d60a7d7013dfda2ca53618c6
    resource: repo://docs/regression-audit-fixes.js
  - id: openwiki-source-75ecb350b03f03569f06653f
    resource: repo://docs/regression-history-api.js
  - id: openwiki-source-f15a421f70f93c82d1686480
    resource: repo://docs/regression-ops-coverage.js
  - id: openwiki-source-9e1aff4a03a749dbf9025278
    resource: repo://docs/regression-tool-continuation.js
  - id: openwiki-source-7cb52088178fd8f8a0cd0be7
    resource: repo://docs/upgrade-policy.md
  - id: openwiki-source-5093b074f16e0b77479219b2
    resource: repo://package-lock.json
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# Dependency Lock & Upgrade Policy

The editor is the product. The editor sits on a chain of three independently
versioned upstream projects — BlockNote (still on a `0.x` line), tiptap v3
(which BlockNote itself declares with a caret range), and the underlying
ProseMirror packages. Each hop is on its own release cadence, and the only
place their drift becomes visible is in our own test suite. This page
records the four controls that keep that chain from silently breaking the
user's notes: exact version pinning, the lockfile as the single source of
reproducible installs, the 13-link `npm test` gate, and the
`contractVersion=3` member list that freezes the host↔island seam. It also
documents the two extras the island exposes next to `window.__alongsidePM`
— the `window.__alongsideEditGuard` proposal-time guard handle and the
`window.__alongsideBN` AI Block Protocol surface that maps onto
`block_design.md` §4–9.

## Why every dependency is pinned exactly

The `package.json` at the repository root pins every dependency — both runtime
and dev — to an exact version with no `^` or `~` ranges (`package.json`
lines 27-43). Three consequences follow:

- **Upgrades are explicit decisions.** A `package-lock.json` change is a PR;
  it cannot happen as background drift during `npm install`. The diff shows
  the new version number, the registry `integrity` hash, and the resolved
  tarball URL (`package-lock.json` lines 41-49 record the resolved tiptap
  range; `node_modules/@tiptap/core` resolves to 3.31.3).
- **`npm ci` reproduces the same tree in any environment.** `npm ci`
  installs exactly what `package-lock.json` declares; CI, the local
  regression harness, and a teammate's clone all build identical bundles.
- **BlockNote 0.x is not 1.0.** The editor's underlying BlockNote release
  is on a `0.x` line (`@blocknote/core` is pinned to `0.54.2`,
  `package.json` line 28), and BlockNote has not yet committed to a 1.0
  SemVer. A `0.x.y` bump — even a patch — can rename or remove an API, and
  the only way to discover that is to actually run the suite against the
  new version. (See `src/bn/island.jsx` line 724, where the
  `applyWorkspaceOps` `delete` op calls `editor.removeBlocks([target])` —
  the comment in-line notes that `deleteBlocks` does not exist in
  BN 0.54 and the older name would throw.)

The policy is symmetrical for `@blocknote/mantine` and `@blocknote/react`
(`package.json` lines 29-30), the two other BN packages the island
imports (`src/bn/island.jsx` lines 6-7), and for React 19.3.0 (`package.json`
lines 31-32), the esbuild toolchain 0.28.2 (`package.json` line 35), and
the Playwright 1.63.0 driver that the Playwright-tier regressions depend on
(`package.json` line 36). The ProseMirror packages listed under
`devDependencies` (`package.json` lines 37-43) are imported by the
island's own decoration plugins (`src/bn/island.jsx` lines 57-60, 119-159,
180-224) and would also break if their PM API drifted silently.

## The three-layer upstream risk

The editor kernel is a three-hop chain: **alongside → BlockNote (0.x) →
tiptap v3 / ProseMirror**. Any two adjacent hops can drift independently
of the third, and the only place the drift becomes visible is in our own
test suite.

```mermaid
flowchart LR
    subgraph US["alongside (this repo)"]
        PM["window.__alongsidePM v3 — src/bn/island.jsx"]
        BN["window.__alongsideBN — src/bn/island.jsx"]
        Guard["window.__alongsideEditGuard — proposal guard handle"]
        Tests["npm test gate — build + 12 regression tiers"]
    end
    subgraph BN_UP["BlockNote 0.x (MPL-2.0)"]
        BNCore["@blocknote/core 0.54.2, @blocknote/react 0.54.2, @blocknote/mantine 0.54.2"]
    end
    subgraph TT_UP["tiptap v3 / ProseMirror"]
        TTCore["@tiptap/core 3.31.3, @tiptap/extensions ^3.29.2, @tiptap/pm ^3.29.2"]
        PMCore["prosemirror-* (exact-pinned to 1.x)"]
    end
    PM --> BNCore
    BN --> BNCore
    Guard --> BNCore
    BNCore --> TTCore
    TTCore --> PMCore
    Tests -. verifies .- PM
    Tests -. verifies .- BN
    Tests -. verifies .- Guard
```

Caption: the editor's kernel is a three-hop chain. Each hop is maintained by
a separate team on its own release cadence; BlockNote declares its own tiptap
versions with caret ranges (`package-lock.json` lines 41-49), so a BN patch
release can pull a newer tiptap minor underneath us without our `package.json`
moving — the lockfile resolves `@tiptap/core` to 3.31.3 even though the
declared range is `^3.29.2`. The only safety net is the regression suite
actually running against the new tree. The `applyWorkspaceOps` delete op
already encodes one such finding in a code comment (`src/bn/island.jsx`
line 724).

BlockNote declares its tiptap peers with caret ranges, not exact pins. The
lockfile records the resolved versions (`package-lock.json` lines 41-49:
`@tiptap/core ^3.29.2`, `@tiptap/extensions ^3.29.2`, `@tiptap/pm ^3.29.2`),
so the risk surface is what tiptap itself does inside a `3.x` line between
releases — exactly the kind of "no breaking change declared, but the API
you called got renamed" event that only real testing catches.

## The `npm test` gate: the only upgrade approval

`package.json` defines `npm test` as the single shell command that runs the
full chain (`package.json` line 12):

```
npm run build && npm run test:unit && node docs/regression-2026-09.js && npm run test:audit && npm run test:ops && npm run test:toolctx && npm run test:companion && npm run test:controls && npm run test:replies && npm run test:modes && npm run test:history-api && npm run test:history-ui && npm run test:diagrams
```

The chain is now thirteen links deep — one `build` plus twelve regression
tiers — and is ordered so a fast fail short-circuits before a slow
Playwright link runs:

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart TD
    Start(["npm test"])
    Build["build:pm + build:md<br/>(esbuild bundles alongside-pm.js, alongside-md.js)"]
    Unit["test:unit<br/>node --test test/*.test.js<br/>schema, projection, md-import, theme, revision-diff"]
    Base["docs/regression-2026-09.js<br/>isolated bridge, random port<br/>token, XSS, MD round-trip, note deletion"]
    Audit["test:audit<br/>docs/regression-audit-fixes.js<br/>58 check — security, CAS, isolation"]
    Ops["test:ops<br/>docs/regression-ops-coverage.js<br/>38 check — edit_workspace 11 ops"]
    ToolCtx["test:toolctx<br/>docs/regression-tool-continuation.js<br/>tool-call history base"]
    Companion["test:companion<br/>docs/regression-companion.js<br/>companion flows, title sync"]
    Controls["test:controls<br/>docs/regression-chat-controls.js<br/>20 check — menu, send/stop"]
    Replies["test:replies<br/>docs/regression-reply-actions.js<br/>34 check — quote, free-floating bubble"]
    Modes["test:modes<br/>docs/regression-companion-modes.js<br/>42 check — participation, watch"]
    HistoryAPI["test:history-api<br/>docs/regression-history-api.js<br/>16 check — revision API CAS"]
    HistoryUI["test:history-ui<br/>docs/regression-history-ui.js<br/>browser — history browser + restore"]
    Diagrams["test:diagrams<br/>docs/regression-diagrams.js<br/>diagrams day/night/layout/export/mobile"]
    Done(["green build ⇒ upgrade approved"])

    Start --> Build --> Unit --> Base --> Audit --> Ops --> ToolCtx --> Companion --> Controls --> Replies --> Modes --> HistoryAPI --> HistoryUI --> Diagrams --> Done
```

Caption: the upgrade gate. Each link gates the next; a failure on `build`
or `test:unit` (<5 s in the pre-commit hook, see `scripts/githooks/pre-commit`
lines 1-15) short-circuits before any of the heavier Playwright tiers
(2-4 min each) runs. The green build is the only signal that an upstream
bump can ship.

1. **`npm run build`** — runs `build:pm` (esbuild bundle of `src/entry-pm.js`
   → `alongside-pm.js`, `alongside-pm.css`, hash-named `bn-assets/*`,
   `package.json` line 9) and `build:md` (esbuild bundle of `src/entry-md.js`
   → `alongside-md.js`, `package.json` line 10). A green build proves the
   source compiles against the current dep tree. Detailed in
   `/openwiki/operations/build-and-run.md`.
2. **`npm run test:unit`** — `node --test test/*.test.js` (`package.json`
   line 13). The unit tier covers the pure-function layer: the
   16-block schema (`test/advanced-blocks.test.js`), BN block construction
   under that schema and Mermaid SVG rendering, the AI Block Protocol
   projection layer (`test/ai-protocol-projection.test.js`), the frozen
   `AIProtocolEngine` (`test/ai-protocol.test.js`), the Markdown importer
   including XSS escaping and table repair (`test/md-import.test.js`), the
   diagram-theme toggle (`test/diagram-theme.test.js`), and the Chinese
   revision text-diff (`test/revision-diff.test.js`).
3. **`node docs/regression-2026-09.js`** — base regression against a fully
   isolated bridge instance: copies `alongside-bridge.js`,
   `alongside-notes.html`, `alongside-pm.js`, `alongside-md.js`,
   `alongside-pm.css`, `bn-assets/`, and `vendor/` into a temp directory,
   picks a random port, and spawns a fresh bridge with an auto-generated
   token (`docs/regression-2026-09.js` lines 36-50). It covers auth
   gating (T1), HTTP-level note deletion (T1d), vendored Mermaid readiness
   (T1e), XSS escaping (T2), table `|` repair (T3), blockquote round-trip
   (T4), the `fetchHistory` protocol refactor (T5), `loadNote` no longer
   silently switching the seed (T6), `HH:MM` time-strip truncation (T7),
   and the real-model `new_note` UID/title/store alignment (T8/T9) — see
   `docs/regression-2026-09.js` lines 1-15 for the full coverage map.
4. **`npm run test:audit`** — `node docs/regression-audit-fixes.js`
   (`package.json` line 11). Spawns an isolated bridge and a fake SSE
   model service, then exercises the security/CAS/isolation fixes
   end-to-end (`docs/regression-audit-fixes.js` lines 1-26).
5. **`npm run test:ops`** — `node docs/regression-ops-coverage.js`
   (`package.json` line 15). Drives the production `executeToolCall`
   pipeline on every `edit_workspace` op, on every structured content
   shape (tables with broken separators, lists, two mindmap vocabularies,
   mermaid, callouts, images, inline formatting), on the failure-recovery
   paths (bad id → embedded index → retry; ambiguous `replace_text` →
   extra context → retry), and on chained multi-turn edit scenarios
   (`docs/regression-ops-coverage.js` lines 1-12).
6. **`npm run test:toolctx`** — `node docs/regression-tool-continuation.js`
   (`package.json` line 22). Asserts that multi-turn tool-call rounds keep
   the full conversation base (older user/assistant turns) in the
   `historyOverride` so the model never loses context between tool
   responses (`docs/regression-tool-continuation.js` lines 1-9).
7. **`npm run test:companion`** — `node docs/regression-companion.js`
   (`package.json` line 18). Spawns an isolated Chrome against a
   disposable bridge and exercises the companion flows and title-sync
   paths (`docs/regression-companion.js` lines 1-11).
8. **`npm run test:controls`** — `node docs/regression-chat-controls.js`
   (`package.json` line 19). Verifies chat-input controls (menu open /
   close, send vs. stop icon swap, cancel restores the input) against a
   fixture stream (`docs/regression-chat-controls.js` lines 1-12).
9. **`npm run test:replies`** — `node docs/regression-reply-actions.js`
   (`package.json` line 20). Covers reply rendering, quote
   back-navigation, free-floating bubble layout, the "include in note"
   action, and reply attribution (`docs/regression-reply-actions.js`
   lines 1-9).
10. **`npm run test:modes`** — `node docs/regression-companion-modes.js`
    (`package.json` line 21). Drives the three participation modes
    (quiet / companion / active) against a fixture model, plus the
    background watch path that runs after the user stops writing
    (`docs/regression-companion-modes.js` lines 1-12).
11. **`npm run test:history-api`** — `node docs/regression-history-api.js`
    (`package.json` line 17). Hits the bridge HTTP revision API directly
    (no browser) to verify CAS, foreign-source rejection, and the
    list/detail/block-biography queries (`docs/regression-history-api.js`
    lines 1-13).
12. **`npm run test:history-ui`** — `node docs/regression-history-ui.js`
    (`package.json` line 16). Isolated Chrome over the history browser
    panel: version pinning, inline row-level diff, "associated request"
    drill-down, and the restore flow (`docs/regression-history-ui.js`
    lines 1-13).
13. **`npm run test:diagrams`** — `node docs/regression-diagrams.js`
    (`package.json` line 14). Isolated Chrome + the vendored mermaid
    renderer, covering day/night tone, layout choices, source editing,
    HTML export with embedded colors, and the mobile viewport
    (`docs/regression-diagrams.js` lines 1-19).

The local `scripts/githooks/pre-commit` runs only the first two links as a
fast tier (under 5 s budget, documented in the file header); the full
chain is reserved for CI or manual `npm test`. The pre-commit order
matches `npm test`'s order so a stale `alongside-pm.js` cannot mask a real
source error.

## The upgrade procedure (BlockNote as the worked example)

The procedural recipe for any BlockNote upgrade — and the default
template for any other pinned dep — is in `docs/upgrade-policy.md`
lines 13-20. Each step has a reason rooted in the upstream-risk story
above:

1. **`npm view @blocknote/core versions` and read the release notes.**
   For BN specifically, look for breaking-change callouts in the changelog;
   the 0.54 "deleteBlocks → removeBlocks" rename is the canonical example
   the procedure was written against.
2. **Edit `package.json` to the new exact version, then `npm install`.**
   The lockfile rewrites; the diff is the PR. No `^` or `~`.
3. **Run `npm test` end to end.** Treat any failure as upstream API drift
   first — adapt inside the compatibility layer in `src/bn/island.jsx`
   (`api` object, lines 432-832) rather than touching the host page or the
   test files. The compat layer exists exactly to absorb this drift.
4. **Smoke-test in a real browser.** Boot the bridge, open the page, and
   run the user-critical flows by hand: slash menu insertion, mermaid
   rendering, table editing, undo across a note switch. The Playwright
   tier is exhaustive but cannot fully simulate the React DevTools +
   pointer-event interaction a human sees.
5. **Record the before/after versions in the commit message.** This makes
   the upgrade auditable from `git log` alone, and tells the next person
   what to bisect against if a regression appears later.

## When to re-evaluate the stack

The same policy document fixes a threshold for "keep going" vs. "rewrite":
keep the BlockNote + tiptap stack unless one of three conditions is true
(`docs/upgrade-policy.md` lines 22-28):

- **BlockNote stops maintenance** or stops tracking tiptap v3 features we
  need.
- **The product needs an underlying capability BlockNote cannot provide** —
  for example real-time multi-device sync, which BN's free tier does not
  expose and which would require a CRDT layer underneath.
- **Two consecutive BN upgrades cost more adaptation work than a rewrite
  would.** The threshold is "twice in a row" to avoid being whipsawed by a
  single awkward release.

None of those conditions is met as of the current pinned line
(`@blocknote/core` 0.54.2, `package.json` line 28); the stack stays.

## `window.__alongsidePM` — the `contractVersion = 3` breaking-change contract

`window.__alongsidePM` is the only seam the host page (`alongside-notes.html`)
crosses to mount, replace, read, and shape the editor document. It is also
the only part of the editor that the host probes for capability, so its
shape is a contract in the API sense: additions are safe, removals are
breaking, and semantics changes require a version bump.

The two contract-version mechanics live together at the bottom of the
`api` object in `src/bn/island.jsx`:

- `api.contractVersion = 3` (`src/bn/island.jsx` line 854) stamps the
  current major version. The inline comment reads "v3：+pmGetAnchorsDetail；
  锚点语义升级为位置级（徽章落点击处、随编辑映射）", recording that v3 added
  the detail API and moved anchors from block-id to position level.
- `api.supports = name => typeof api[name] === "function"` (`src/bn/island.jsx`
  line 855) exposes the capability probe. The host boots with
  `const PMV = window.__alongsidePM && window.__alongsidePM.contractVersion`
  and warns to the console if the version is missing or older, but never
  hard-fails — missing methods still fail at their own call sites with
  their own guards (`alongside-notes.html` lines 5504-5509). The
  inline comment above the version stamp calls out the lockstep rule:
  "方法增删/语义变更须递增 contractVersion 并同步 docs/upgrade-policy.md"
  (`src/bn/island.jsx` line 853).

### The v3 member list

The table below is the canonical member list at `contractVersion = 3`.
Every member is implemented in `src/bn/island.jsx` (the `api` object
covers lines 432-832, with the version stamp at line 854). The page
also has a column for the host call site that depends on the method,
so a future auditor can see whether removing a member will break a
load-bearing path.

| Member | Semantics | Implementation | Notable host call site |
| --- | --- | --- | --- |
| `createPMEditor(host, seedHtml, {onTransaction, onReplaced})` | Synchronously mounts the React island inside `host` and returns a `shell` (the `pmView` placeholder). Settlement is async. | `src/bn/island.jsx` lines 435-446 | `alongside-notes.html` lines 5511-5525 |
| `setEditorHTML(html)` | Hard-remount (new editor instance, new undo stack). Returns `true` synchronously; the new document lands asynchronously. This is the bridge's replacement for the old `resetHistory` — a fresh editor has a fresh history. | `src/bn/island.jsx` lines 449-456 | host `setEditorHTML` adapter around `alongside-notes.html` lines 1646-1648 |
| `settle()` | Resolves `true` once the seed or replace has actually landed in the editor document. Save / switch-note / undo must `await` this before reading the doc. | `src/bn/island.jsx` lines 33-38, 459 | `alongside-notes.html` lines 1646-1648 |
| `getTitleText()` | Plain text of the first block if it is a heading, else `""`. | `src/bn/island.jsx` lines 460-463 | `deriveNoteName` (host save path) |
| `setTitleText(view, text)` | Replaces the first heading block's content (or inserts a level-1 heading before the first block). | `src/bn/island.jsx` lines 465-470 | `set_title` tool, destructured at `alongside-notes.html` line 3459 |
| `pmCurrentParaText()` | Plain text of the cursor's block. | `src/bn/island.jsx` lines 662-665 | host pause-watch context |
| `docToMarkdown()` | AI-readable Markdown export: standard blocks go through BN's lossy serializer; `diagram` and `mindmap` blocks emit Mermaid fences so the model reads source, not React chrome. Tables are serialized via a hand-built pipe serializer that preserves per-cell backgroundColor / bold / italic / code / pipe-escaping, because `blocksToMarkdownLossy` strips cell backgroundColor. Inline `==高亮==` spans are rewritten back into literal `==句子=={color}` text so round-tripping through `withHighlightHTML` recovers them. | `src/bn/island.jsx` lines 471-544 | host `SYSTEM_PROMPT` snapshot builder |
| `docToHTML()` | BN's lossy HTML export (or a `<p class="bn-…">` fallback if no exporter exists). Canonical persistence shape for `content_html`. Custom blocks emit structured `<pre class="alongside-mermaid">` so they round-trip back into diagram/mindmap blocks. | `src/bn/island.jsx` lines 545-579 | host save path (`alongside-notes.html` line 1317) |
| `pmSelectionText()` | Plain text of the current selection (joined with `\n`). | `src/bn/island.jsx` lines 580-585 | host "聊聊这句" entry point |
| `pmHasSelection()` | `true` if the selection is non-empty. | `src/bn/island.jsx` line 586 | host selection-aware UI |
| `pmSetFocus(view, on)` | Toggles `ctx.focusOn`. Calls `editor.focus()` only when no cursor exists, so a test-set or user-set cursor is not stolen. | `src/bn/island.jsx` lines 587-597 | host focus-mode button |
| `pmMoveCursorToEnd()` | Sets cursor at the end of the last block and focuses the editor. | `src/bn/island.jsx` lines 599-606 | `new_note` tool path |
| `pmGetAnchors()` | Returns `{a, b}` of BN block ids (or `null`). Read-only — set/clear is an island-internal Ctrl+click (`bindAnchorEvents`, `src/bn/island.jsx` lines 273-404). | `src/bn/island.jsx` line 609 | host `system_prompt` anchor fence |
| `pmGetAnchorsDetail()` | Returns `{a: {id, text} \| null, b: …}` — `text` is the up-to-24-character excerpt starting at the anchor position. Used by the system prompt to tell the agent which phrase the user is anchored to. Added in v3; absent bundles fail the call with a `typeof === "undefined"` check at the host call site. | `src/bn/island.jsx` lines 611-628 | `alongside-notes.html` lines 3966-3970 |
| `pmCalcImageAnchor(anchorPos, paraText)` | Resolves anchor id `1` or `2` to a BN block id, falling back to a 24-char text-fragment match against block plain text. | `src/bn/island.jsx` lines 630-645 | `insert_image` tool (`alongside-notes.html` lines 3885-3906) |
| `pmFocusTrailing()` | Appends a fresh empty paragraph at the document end and focuses it; if the last block is already an empty paragraph, focuses that instead. | `src/bn/island.jsx` lines 648-661 | host trailing-continuation path |
| `resetHistory()` | **No-op.** Undo-stack isolation is now provided by `setEditorHTML`'s hard remount. Kept only because legacy host call sites still reference it. | `src/bn/island.jsx` line 666 | legacy host paths |
| `ensurePMBlockIds()` | **No-op returning `false`.** BN blocks already carry stable ids; the old kernel needed a backfill pass. Kept for legacy call sites. | `src/bn/island.jsx` line 667 | host onTransaction callback |
| `applyWorkspaceOps(view, ops)` | The 11-op `edit_workspace` pipeline (`replace`, `replace_range`, `replace_text`, `delete`, `insert_before`, `insert_after`, `move_before`, `move_after`, `prepend`, `append`, `replace_all`). Snapshots the document before the first op, restores from `editor.replaceBlocks(editor.document, snapshot)` on any throw, embeds the first 12 block ids + leading text in the error so the model can self-heal in the same turn. | `src/bn/island.jsx` lines 672-789 | `edit_workspace` tool (`alongside-notes.html` line 2945) |
| `pmToggleMark(view, mark, param)` | Toggles `bold \| italic \| underline \| strike \| code \| highlight` (the last takes an optional BN palette color name). | `src/bn/island.jsx` lines 792-798 | host formatting toolbar |
| `pmToggleBulletList()` | Toggles bullet-list on the cursor block. | `src/bn/island.jsx` line 799 | host formatting toolbar |
| `pmApplyHeading(view, cls)` | Sets the cursor block to `paragraph` (`cls === "para"`) or `heading` with level 1–6 (`cls === "h1"` … `"h6"`). | `src/bn/island.jsx` lines 800-807 | host heading dropdown |
| `pmFlashByQuote(view, q)` | Locates the first block whose plain text contains `q`, scrolls it into view, and flashes a yellow background for ~0.9 s. | `src/bn/island.jsx` lines 810-827 | host `findParaByQuote` |
| `TextSelection` | **`null` by design.** Old PM-constructor reference; host selection paths guard for null before dispatching. | `src/bn/island.jsx` line 828 | host PM-style selection paths |
| `htmlToDoc(html)` | Legacy adapter: routes through `setEditorHTML` and returns an empty stub doc so a subsequent `replaceWith(0, 0, [])` becomes a no-op. | `src/bn/island.jsx` line 831 | legacy host dispatch |
| `contractVersion` | `3`. Read once on host boot; a missing or older value is a `console.warn`, never a hard failure. | `src/bn/island.jsx` line 854 | `alongside-notes.html` lines 5504-5509 |
| `supports(name)` | `true` iff `api[name]` is a function. The host's capability probe. | `src/bn/island.jsx` line 855 | `alongside-notes.html` lines 5504-5509 |

### Members removed in the v1 → v2 cleanup

The 2026-09 contract cleanup dropped the dead members listed below. The
removal set includes the old command-style anchor API (`pmSetAnchor`,
`pmClearAnchors`) because anchor set/clear moved inside the island as a
Ctrl+click handler — the badge itself is rendered as a ProseMirror
decoration widget (`anchorPlugin` at `src/bn/island.jsx` lines 180-224)
so React rerenders cannot wipe it. `__alongsidePM.anchorKey`, which
pointed at the old PM editor's plugin key, disappeared with the
`src/pm/editor.js` migration; historical scripts
(`docs/audit-full-verify.js`, `docs/bughunt2-anchor-race.js`) that
reference it are archive-only and never run against current code.

Removed members:

- `schema`
- `workspaceHTMLAlias`
- `pmSetAnchor`
- `pmClearAnchors`
- `currentPMBlock`
- `setMdToPMConverter`
- `htmlToFragment`

### Members changed in the v2 → v3 transition

The v2 → v3 bump (2026-09-22) was driven by the user-reported "锚点漂移"
bug: v2 stored anchors at the block level, so the badge widget was pinned
to the block tail even if the user clicked at the first character. v3
moved the anchor value from `{blockId}` to `{id, pos}` and pinned the
badge to the click coordinate instead:

- **Added `pmGetAnchorsDetail()`** — returns `{a: {id, text} | null, b: …}`,
  where `text` is the up-to-24-char excerpt at the anchor position
  (`src/bn/island.jsx` lines 611-628). The system prompt renders this as
  `anchor1: <id>「<text>」` so the agent knows which phrase the user is
  anchored to (`alongside-notes.html` lines 3966-3970). The legacy
  `pmGetAnchors()` block-id form is still returned so old host snapshots
  that only need the id keep working unchanged (`src/bn/island.jsx`
  line 609).
- **Anchor value semantics changed from `{blockId}` to `{id, pos}`.** The
  `anchorPlugin` state now stores `{a, b}` as `{id, pos}` records
  (`src/bn/island.jsx` lines 182-198). On every doc-changing transaction,
  each anchor's `pos` is mapped through `tr.mapping` and re-resolved to
  the owning `blockContainer`; an anchor whose host block disappears is
  dropped to `null`. The badge widget is rendered at the stored absolute
  position (`src/bn/island.jsx` lines 200-224), not at the block tail.
- **Toggle semantics changed from block-level to position-level.** A click
  within `NEAR = 3` absolute-pos of an existing anchor (same id AND
  `Math.abs(pos - an.pos) <= NEAR`) cancels it; otherwise the first empty
  slot is filled, or if both are set, the new position replaces `b`
  (`src/bn/island.jsx` lines 387-395). The previous block-level toggle
  was the source of "锚点跳来跳去" reports: a table cell change is the
  same block id but a different column, and the old logic incorrectly
  treated it as a cancel. Clicking a `.anchor-badge` still clears that
  specific slot — `mousedown`-time, not `click`-time, because Firefox
  stops dispatching `click` on `contenteditable:false` widgets once the
  document is dirty (`src/bn/island.jsx` lines 280-325).
- **`mousedown` also gains a `ctrlAtDown` snapshot.** The keyup race (a
  keyup arriving before the mouseup of a Ctrl+click gesture) used to
  drop `e.ctrlKey` to false at click time; the mousedown-time snapshot
  is the fallback used inside the click handler
  (`src/bn/island.jsx` lines 295-296, 327).

The audit methodology that decides each member's life-or-death status is
the same in both transitions and is recorded in the inline comment at the
bottom of `src/bn/island.jsx`:

> 判定成员生死须同时核对三种访问形态——全名 `__alongsidePM.X`、别名
> `const PM = window.__alongsidePM; PM.X`、解构 `const { X } = window.__alongsidePM`。
> 本轮 `setTitleText` 就是从解构点被找回的（set_title 工具在用）。

The audit found `setTitleText` still alive because the host's `set_title`
tool destructures it (`const { getTitleText, setTitleText } = window.__alongsidePM`
at `alongside-notes.html` line 3459); a name-only scan would have
falsely retired it.

## Sibling globals: `__alongsideEditGuard` and `__alongsideBN`

`window.__alongsidePM` is the only seam whose shape is versioned. The
island additionally exposes two adjacent globals that ship alongside it
and which the host reaches through its own narrow surfaces. Neither is
a contract surface in the `contractVersion` sense, but each is
documented here so an upgrader knows they exist before changing the
island.

### `window.__alongsideEditGuard` — the proposal-time edit-guard handle

While a model proposal is pending review, the host arms a guard so that
even high-level API edits in the user-facing layer cannot mutate blocks
outside the agent's claimed set. The handle is a tiny object the host
mutates directly:

- `window.__alongsideEditGuard.active` (boolean) — flipped to `true`
  inside `beginProposal` and back to `false` inside `confirmProposal` /
  `cancelProposal` / `undoProposal` (`alongside-notes.html` lines
  2222-2236, 2241, 2259, 2282).
- `window.__alongsideEditGuard.allowedIds` (Set of BN block ids) — the
  diff-set of "改" + "增" blocks computed from the proposal snapshot;
  the guard uses this as the allow-list. Setter order matters: `allowedIds`
  must be assigned before `active`, because the `active` setter
  dispatches `setMeta(editGuardKey, { active:true, allowedIds })` using
  the just-written value (`src/bn/island.jsx` lines 836-840).

The implementation lives in `editGuardPlugin` (`src/bn/island.jsx`
lines 119-159) and is registered as a ProseMirror `filterTransaction`
on the editor view during the mount effect. When armed, it
walks the transaction's step map against the live doc's
`blockContainer` ids and silently drops the transaction if any affected
block falls outside `allowedIds`. The two getters/setters on the
handle are defined as `Object.defineProperty` accessors so writes
dispatch a ProseMirror `setMeta` on the live view (`src/bn/island.jsx`
lines 835-851); remote / programmatic transactions tagged with the
`alongside-remote` meta are exempt (`src/bn/island.jsx` line 133). A
second-line host-side guard (`enforceProposalGuard`, `alongside-notes.html`
lines 2200-2218) restores content from the proposal snapshot if a high-level
API path slips past the filter. The edit-guard pair of `__alongsidePM`
methods (`applyWorkspaceOps` calls `ensureAnchorBadges` after each batch)
are not affected by the guard — the guard only intercepts user/PM
transactions, not tool calls.

The guard is part of the editor island's surface, not part of the v3
contract, because its existence and shape are tied to the proposal UI
flow rather than to the editor kernel. If the proposal flow is
rewritten, this handle can change shape without bumping
`contractVersion`. A removal of the handle itself, however, would break
the host's `setEditGuard` (`alongside-notes.html` lines 2222-2236) — any
future contributor retiring the proposal flow must delete those host
call sites in the same change.

### `window.__alongsideBN` — the AI Block Protocol tool surface

The island also publishes a second global, `window.__alongsideBN`, which
exposes the agent's high-level block protocol defined in
`docs/block_design.md` v0.1. Each method on this surface maps onto a
specific numbered section in the design doc, and the implementation is
stamped with the same §-anchor so an auditor can cross-check:

| Member | Maps to | Implementation |
| --- | --- | --- |
| `ready()` / `get _editor` / `getDocument()` / `getBlock()` / `blockToMarkdown()` / `toMarkdown` / `insertBlocks()` / `updateBlock()` / `deleteBlock()` / `prepareNoteAppend()` | Legacy helpers | `src/bn/island.jsx` lines 866-910 |
| `protocol` / `toAIContext` / `createAIProtocolEngine` | Frozen engine surface | `src/bn/island.jsx` lines 911-913 |
| `_protoBlock` / `_protoToBN` / `_applyPatch` | Internal projection (debug-visible) | `src/bn/island.jsx` lines 915-917 |
| `getSlashMenuItems(editor, query)` | Slash menu filter | `src/bn/island.jsx` lines 920, 1083-1095 |
| `get_blocks` | §4.1 | `src/bn/island.jsx` lines 926-935 |
| `insert_block` | §4.2 | `src/bn/island.jsx` lines 938-956 |
| `update_block` | §5 | `src/bn/island.jsx` lines 959-975 |
| `delete_block` | §6 | `src/bn/island.jsx` lines 978-984 |
| `move_block` | §7 | `src/bn/island.jsx` lines 988-1008 |
| `transform_block` | §8 | `src/bn/island.jsx` lines 1011-1032 |
| `batch` | §9 | `src/bn/island.jsx` lines 1036-1080 |

The §4–9 mapping is the design-doc contract: every method body opens with
a `/* §N … */` comment that names the design-doc section the method
implements, so a regression that drifts one of these signatures is caught
by reading the comments side-by-side with `docs/block_design.md`. The
host page consumes `__alongsideBN` for `edit_workspace` snapshots
(`alongside-notes.html` lines 1723, 1795, 2929, 2968), `insert_image`
anchoring (line 3300), and the proposal-guard diff fallback (line 2213).

`__alongsideBN` is not part of the v3 `contractVersion` because its
specification lives in `block_design.md`, not in `docs/upgrade-policy.md`.
Bumping `contractVersion` would also be the wrong mechanism: changes to
the protocol follow the design doc's revision history, and the §-anchor
comments are the cross-reference that lets a reader pick up the right
page when an upgrade touches one of these methods.

## Hard environment requirement: Node `>=22.5`

`package.json` declares `"engines": { "node": ">=22.5" }` (`package.json`
lines 24-26). The bridge imports `node:sqlite` as a built-in module
(`alongside-bridge.js`); older Node will throw
`ERR_MODULE_NOT_FOUND`. The engines field is metadata, not a gate —
older Node will load but the bridge will fail at first `require`.
`node --version` is the only way to confirm before the first
`npm start`. This requirement does not change across the BN/tiptap
upgrade path; it is an invariant of the bridge, not the editor.

## Focused tests

- **Exact-version invariant** — the lockfile is the only source for
  resolved versions; `npm ci` would fail loudly if `package.json` ever
  drifted to a caret range that the lockfile couldn't satisfy. The
  pre-commit hook is the local witness: a green hook proves that
  `npm run build` and `node --test test/*.test.js` both ran against
  the locked tree.
- **Upstream drift detection** — `npm test` itself is the gate. Any
  failure inside the unit tier (`test/*.test.js`) is treated as BN /
  tiptap API change first and adapted inside `src/bn/island.jsx`; any
  failure inside the Playwright tier (`docs/regression-*.js`) means
  the host or compat layer must change, not the test.
- **Contract probe** — `__alongsidePM.supports(name)` is used by the
  host at boot to log a warning if the bundle is older than the host
  expects (`alongside-notes.html` lines 5504-5509). A missing method
  is still a failure at the call site, never at boot.
- **Edit-guard coverage** — the proposal-guard round-trip (set guard,
  mutate inside, mutate outside → outside rejected, inside accepted,
  reset) is exercised by `docs/regression-audit-fixes.js`
  (`src/bn/island.jsx` lines 119-159, 835-851).
- **AI Block Protocol coverage** — `bnBlockToProto`, `protoBlockToBN`,
  and `applyProtoPatch` round-trip every patchable block type
  (`test/ai-protocol-projection.test.js`); the live
  `get_blocks` / `insert_block` / `update_block` / `delete_block` /
  `move_block` / `transform_block` / `batch` methods are exercised by
  the Playwright tier through `executeToolCall` (`docs/regression-ops-coverage.js`
  lines 1-12).

## Cross-references

- Editor island mount/lifecycle and the focus/anchor/edit-guard
  decoration plugins: `/openwiki/architecture/editor-island.md`.
- Three-contract summary (`__alongsidePM`, `__alongsideBN`,
  `TOOL_REGISTRY`) and the `contractVersion = 3` rule: `/openwiki/concepts/contracts.md`.
- Build pipeline, `npm` scripts, and the pre-commit fast tier: `/openwiki/operations/build-and-run.md`.
- Full test catalogue and the regression harness that runs against the
  isolated bridge: this page documents the gate; the test scripts
  themselves are the `docs/regression-*.js` files linked above plus
  `docs/regression-audit-fixes.js`.
- Where `deleteBlocks` would have been wrong (BN 0.54 uses `removeBlocks`):
  `src/bn/island.jsx` line 724.
- Protocol design behind `__alongsideBN` (sections 4 through 9 of
  block_design.md v0.1): `docs/block_design.md`.
