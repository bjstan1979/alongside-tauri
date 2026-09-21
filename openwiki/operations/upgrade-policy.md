---
type: operations
title: Dependency Lock & Upgrade Policy
description: Why every dependency is pinned to an exact version, the two-layer upstream risk alongside → BlockNote 0.x → tiptap v3, the npm test gate that is the only upgrade approval, and the contractVersion=2 member list that defines the host↔island breaking-change contract.
tags: [upgrade-policy, exact-pinning, blocknote, tiptap, prosemirror, npm-test, regression, contract-version, alongsidepm, breaking-change]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-7cb52088178fd8f8a0cd0be7
    resource: repo://docs/upgrade-policy.md
  - id: openwiki-source-5093b074f16e0b77479219b2
    resource: repo://package-lock.json
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Dependency Lock & Upgrade Policy

The editor is the product. The editor sits on a chain of three independently
versioned upstream projects — BlockNote (still on a `0.x` line), tiptap v3
(which BlockNote itself declares with a caret range), and the underlying
ProseMirror packages. Each hop is on its own release cadence, and the only
place their drift becomes visible is in our own test suite. This page
records the four controls that keep that chain from silently breaking the
user's notes: exact version pinning, the lockfile as the single source of
reproducible installs, the full-chain `npm test` gate, and the
`contractVersion=2` member list that freezes the host↔island seam.

## Why every dependency is pinned exactly

The `package.json` at the repository root pins every dependency — both runtime
and dev — to an exact version with no `^` or `~` ranges (`package.json`
lines 19-36). Three consequences follow:

- **Upgrades are explicit decisions.** A `package-lock.json` change is a PR;
  it cannot happen as background drift during `npm install`. The diff shows
  the new version number, the registry `integrity` hash, and the resolved
  tarball URL (`package-lock.json` lines 6-30).
- **`npm ci` reproduces the same tree in any environment.** `npm ci`
  installs exactly what `package-lock.json` declares; CI, the local
  regression harness, and a teammate's clone all build identical bundles.
- **BlockNote 0.x is not 1.0.** The editor's underlying BlockNote release
  is on a `0.x` line (`@blocknote/core` is pinned to `0.54.2`,
  `package.json` line 20), and BlockNote has not yet committed to a 1.0
  SemVer. A `0.x.y` bump — even a patch — can rename or remove an API, and
  the only way to discover that is to actually run the suite against the
  new version. (See `src/bn/island.jsx` line 437, where the
  `applyWorkspaceOps` `delete` op calls `editor.removeBlocks([target])` —
  the comment in-line notes that `deleteBlocks` does not exist in
  BN 0.54 and the older name would throw.)

The policy is symmetrical for `@blocknote/mantine` and `@blocknote/react`
(`package.json` lines 21-22), the two other BN packages the island
imports (`src/bn/island.jsx` lines 5-6), and for React 19.3.0 (`package.json`
lines 23-24), the esbuild toolchain 0.28.2 (`package.json` line 27), and
the Playwright 1.63.0 driver that the Playwright-tier regressions depend on
(`package.json` line 28). The ProseMirror packages listed under
`devDependencies` (`package.json` lines 29-35) are imported by the
island's own decoration plugins (`src/bn/island.jsx` lines 56-58, 113,
1136-1137) and would also break if their PM API drifted silently.

## The two-layer upstream risk

The editor kernel is a three-hop chain: **alongside → BlockNote (0.x) →
tiptap v3 / ProseMirror**. Any two adjacent hops can drift independently
of the third, and the only place the drift becomes visible is in our own
test suite.

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart LR
    subgraph US["alongside (this repo)"]
        PM["window.__alongsidePM v2<br/>src/bn/island.jsx"]
        BN["window.__alongsideBN<br/>src/bn/island.jsx"]
        Tests["npm test gate<br/>build → unit → base → audit → ops"]
    end
    subgraph BN_UP["BlockNote 0.x (MPL-2.0)"]
        BNCore["@blocknote/core 0.54.2<br/>@blocknote/react 0.54.2<br/>@blocknote/mantine 0.54.2"]
    end
    subgraph TT_UP["tiptap v3 / ProseMirror"]
        TTCore["@tiptap/core ^3.29.2<br/>@tiptap/extensions ^3.29.2<br/>@tiptap/pm ^3.29.2"]
        PMCore["prosemirror-* ^1.x"]
    end
    PM --> BNCore
    BNCore --> TTCore
    TTCore --> PMCore
    Tests -. verifies .- PM
    Tests -. verifies .- BN
```

Caption: the editor's kernel is a three-hop chain. Each hop is maintained by
a separate team on its own release cadence; BlockNote declares its own tiptap
versions with caret ranges (`package-lock.json` lines 41-49), so a BN patch
release can pull a newer tiptap minor underneath us without our `package.json`
moving. The only safety net is the regression suite actually running against
the new tree.

BlockNote declares its tiptap peers with caret ranges, not exact pins. The
lockfile records the resolved versions (`package-lock.json` lines 41-49:
`@tiptap/core ^3.29.2`, `@tiptap/extensions ^3.29.2`, `@tiptap/pm ^3.29.2`),
so the risk surface is what tiptap itself does inside a `3.x` line between
releases — exactly the kind of "no breaking change declared, but the API
you called got renamed" event that only real testing catches. The `applyWorkspaceOps`
delete op already encodes one such finding in a code comment (`src/bn/island.jsx`
line 437).

## The `npm test` gate: the only upgrade approval

`package.json` defines `npm test` as the single shell command that runs the
full chain (`package.json` line 12):

```
npm run build && npm run test:unit && node docs/regression-2026-09.js && npm run test:audit && npm run test:ops
```

Each link targets a different layer, and the chain is ordered so a fast
fail short-circuits before a slow link runs:

1. **`npm run build`** — runs `build:pm` (esbuild bundle of `src/entry-pm.js`
   → `alongside-pm.js`, `alongside-pm.css`, hash-named `bn-assets/*`,
   `package.json` line 9) and `build:md` (esbuild bundle of `src/entry-md.js`
   → `alongside-md.js`, `package.json` line 10). A green build proves the
   source compiles against the current dep tree. Detailed in
   `/openwiki/operations/build-and-run.md`.
2. **`npm run test:unit`** — `node --test test/*.test.js` (`package.json`
   line 13). The unit tier covers the pure-function layer: the
   16-block schema (`test/advanced-blocks.test.js` lines 13-19), BN block
   construction under that schema (`test/advanced-blocks.test.js` lines
   21-58), Mermaid SVG rendering (`test/advanced-blocks.test.js` lines
   60-66), the AI Block Protocol projection layer
   (`test/ai-protocol-projection.test.js`), the frozen `AIProtocolEngine`
   (`test/ai-protocol.test.js`), and the Markdown importer including XSS
   escaping and table repair (`test/md-import.test.js`).
3. **`node docs/regression-2026-09.js`** — base regression against a fully
   isolated bridge instance: copies `alongside-bridge.js`,
   `alongside-notes.html`, `alongside-pm.js`, `alongside-md.js`,
   `alongside-pm.css`, `bn-assets/`, and `vendor/` into a temp directory,
   picks a random port, and spawns a fresh bridge with an auto-generated
   token (`docs/regression-2026-09.js` lines 37-50). It covers auth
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
   (`package.json` line 14). Drives the production `executeToolCall`
   pipeline on every `edit_workspace` op, on every structured content
   shape (tables with broken separators, lists, two mindmap vocabularies,
   mermaid, callouts, images, inline formatting), on the failure-recovery
   paths (bad id → embedded index → retry; ambiguous `replace_text` →
   extra context → retry), and on chained multi-turn edit scenarios
   (`docs/regression-ops-coverage.js` lines 1-12).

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
   (`api` object, lines 241-545) rather than touching the host page or the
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
(`@blocknote/core` 0.54.2, `package.json` line 20); the stack stays.

## `window.__alongsidePM` — the `contractVersion = 2` breaking-change contract

`window.__alongsidePM` is the only seam the host page (`alongside-notes.html`)
crosses to mount, replace, read, and shape the editor document. It is also
the only part of the editor that the host probes for capability, so its
shape is a contract in the API sense: additions are safe, removals are
breaking, and semantics changes require a version bump.

The two contract-version mechanics live together at the bottom of the
`api` object in `src/bn/island.jsx`:

- `api.contractVersion = 2` (`src/bn/island.jsx` line 549) stamps the
  current major version. Any `add / remove / semantics change` on the
  object above it must increment this number.
- `api.supports = name => typeof api[name] === "function"` (`src/bn/island.jsx`
  line 550) exposes the capability probe. The host boots with
  `const PMV = window.__alongsidePM && window.__alongsidePM.contractVersion`
  and warns to the console if the version is missing or older, but never
  hard-fails — missing methods still fail at their own call sites with
  their own guards (`alongside-notes.html` lines 3847-3852). The
  inline comment above the version stamp calls out the lockstep rule:
  "方法增删/语义变更须递增 contractVersion 并同步 docs/upgrade-policy.md".

### The v2 member list

The table below is the canonical member list at `contractVersion = 2`.
Every member is implemented in `src/bn/island.jsx` (the `api` object
covers lines 241-545, with the version stamp at line 549). The page
also has a column for the host call site that depends on the method,
so a future auditor can see whether removing a member will break a
load-bearing path.

| Member | Semantics | Implementation | Notable host call site |
| --- | --- | --- | --- |
| `createPMEditor(host, seedHtml, {onTransaction, onReplaced})` | Synchronously mounts the React island inside `host` and returns a `shell` (the `pmView` placeholder). Settlement is async. | `src/bn/island.jsx` lines 243-254 | `alongside-notes.html` lines 3854-3882 |
| `setEditorHTML(html)` | Hard-remount (new editor instance, new undo stack). Returns `true` synchronously; the new document lands asynchronously. This is the bridge's replacement for the old `resetHistory` — a fresh editor has a fresh history. | `src/bn/island.jsx` lines 257-264 | host `setEditorHTML` adapter around `alongside-notes.html` line 1156 |
| `settle()` | Resolves `true` once the seed or replace has actually landed in the editor document. Save / switch-note / undo must `await` this before reading the doc. | `src/bn/island.jsx` lines 32-37, 265-267 | `alongside-notes.html` lines 1158-1162 |
| `getTitleText()` | Plain text of the first block if it is a heading, else `""`. | `src/bn/island.jsx` lines 268-271 | `deriveNoteName` (host save path) |
| `setTitleText(view, text)` | Replaces the first heading block's content (or inserts a level-1 heading before the first block). | `src/bn/island.jsx` lines 273-278 | `set_title` tool, destructured at `alongside-notes.html` line 2470 |
| `pmCurrentParaText()` | Plain text of the cursor's block. | `src/bn/island.jsx` lines 375-378 | host pause-watch context |
| `docToMarkdown()` | AI-readable Markdown export: standard blocks go through BN's lossy serializer; `diagram` and `mindmap` blocks emit Mermaid fences so the model reads source, not React chrome. | `src/bn/island.jsx` lines 279-305 | host `SYSTEM_PROMPT` snapshot builder |
| `docToHTML()` | BN's lossy HTML export (or a `<p class="bn-…">` fallback if no exporter exists). Canonical persistence shape for `content_html`. | `src/bn/island.jsx` lines 306-312 | host save path |
| `pmSelectionText()` | Plain text of the current selection (joined with `\n`). | `src/bn/island.jsx` lines 313-318 | host "聊聊这句" entry point |
| `pmHasSelection()` | `true` if the selection is non-empty. | `src/bn/island.jsx` line 319 | host selection-aware UI |
| `pmSetFocus(view, on)` | Toggles `ctx.focusOn`. Calls `editor.focus()` only when no cursor exists, so a test-set or user-set cursor is not stolen. | `src/bn/island.jsx` lines 320-330 | host focus-mode button |
| `pmMoveCursorToEnd()` | Sets cursor at the end of the last block and focuses the editor. | `src/bn/island.jsx` lines 332-339 | `new_note` tool path |
| `pmGetAnchors()` | Returns `{a, b}` of BN block ids (or `null`). Read-only — set/clear is an island-internal Ctrl+click (`bindAnchorEvents`, `src/bn/island.jsx` lines 181-212). | `src/bn/island.jsx` line 342 | host `system_prompt` anchor fence |
| `pmCalcImageAnchor(anchorPos, paraText)` | Resolves anchor id `1` or `2` to a BN block id, falling back to a 24-char text-fragment match against block plain text. | `src/bn/island.jsx` lines 344-358 | `insert_image` tool (`alongside-notes.html` lines 2742-2763) |
| `pmFocusTrailing()` | Appends a fresh empty paragraph at the document end and focuses it; if the last block is already an empty paragraph, focuses that instead. | `src/bn/island.jsx` lines 361-374 | host trailing-continuation path |
| `resetHistory()` | **No-op.** Undo-stack isolation is now provided by `setEditorHTML`'s hard remount. Kept only because legacy host call sites still reference it. | `src/bn/island.jsx` line 379 | legacy host paths |
| `ensurePMBlockIds()` | **No-op returning `false`.** BN blocks already carry stable ids; the old kernel needed a backfill pass. Kept for legacy call sites. | `src/bn/island.jsx` line 380 | legacy host paths |
| `applyWorkspaceOps(view, ops)` | The 11-op `edit_workspace` pipeline (`replace`, `replace_range`, `replace_text`, `delete`, `insert_before`, `insert_after`, `move_before`, `move_after`, `prepend`, `append`, `replace_all`). Snapshots the document before the first op, restores from `editor.replaceBlocks(editor.document, snapshot)` on any throw, embeds the first 12 block ids + leading text in the error so the model can self-heal in the same turn. | `src/bn/island.jsx` lines 385-502 | `edit_workspace` tool (`alongside-notes.html` lines 2482-2581) |
| `pmToggleMark(view, mark, param)` | Toggles `bold | italic | underline | strike | code | highlight` (the last takes an optional BN palette color name). | `src/bn/island.jsx` lines 505-511 | host formatting toolbar |
| `pmToggleBulletList()` | Toggles bullet-list on the cursor block. | `src/bn/island.jsx` line 512 | host formatting toolbar |
| `pmApplyHeading(view, cls)` | Sets the cursor block to `paragraph` (`cls === "para"`) or `heading` with level 1–6 (`cls === "h1"` … `"h6"`). | `src/bn/island.jsx` lines 513-520 | host heading dropdown |
| `pmFlashByQuote(view, q)` | Locates the first block whose plain text contains `q`, scrolls it into view, and flashes a yellow background for ~0.9 s. | `src/bn/island.jsx` lines 523-540 | host `findParaByQuote` (`alongside-notes.html` lines 1317-1322) |
| `TextSelection` | **`null` by design.** Old PM-constructor reference; host selection paths guard for null before dispatching. | `src/bn/island.jsx` line 541 | host PM-style selection paths |
| `htmlToDoc(html)` | Legacy adapter: routes through `setEditorHTML` and returns an empty stub doc so a subsequent `replaceWith(0, 0, [])` becomes a no-op. | `src/bn/island.jsx` lines 541-544 | legacy host dispatch |
| `contractVersion` | `2`. Read once on host boot; a missing or older value is a `console.warn`, never a hard failure. | `src/bn/island.jsx` line 549 | `alongside-notes.html` lines 3848-3852 |
| `supports(name)` | `true` iff `api[name]` is a function. The host's capability probe. | `src/bn/island.jsx` line 550 | `alongside-notes.html` lines 3847-3852 |

### Members removed in the v1 → v2 cleanup

The 2026-09 contract cleanup dropped the dead members listed below. The
removal set includes the old command-style anchor API (`pmSetAnchor`,
`pmClearAnchors`) because anchor set/clear moved inside the island as a
Ctrl+click handler — the badge itself is rendered as a ProseMirror
decoration widget (`anchorPlugin` at `src/bn/island.jsx` lines 113-156)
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

The inline comment at the bottom of `src/bn/island.jsx` records the
methodology used to decide each member's life-or-death status:

> 判定成员生死须同时核对三种访问形态——全名 `__alongsidePM.X`、别名
> `const PM = window.__alongsidePM; PM.X`、解构 `const { X } = window.__alongsidePM`。
> 本轮 `setTitleText` 就是从解构点被找回的（set_title 工具在用）。

The audit found `setTitleText` still alive because the host's `set_title`
tool destructures it (`const { getTitleText, setTitleText } = window.__alongsidePM`
at `alongside-notes.html` line 2470); a name-only scan would have
falsely retired it.

## Hard environment requirement: Node `>=22.5`

`package.json` declares `"engines": { "node": ">=22.5" }` (`package.json`
lines 16-18). The bridge imports `node:sqlite` as a built-in module
(`alongside-bridge.js` line 19); older Node will throw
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
  failure inside the unit tier (`test/*.test.js`) is treated as a BN /
  tiptap API change first and adapted inside `src/bn/island.jsx`; any
  failure inside the Playwright tier (`docs/regression-*.js`) means
  the host or compat layer must change, not the test.
- **Contract probe** — `__alongsidePM.supports(name)` is used by the
  host at boot to log a warning if the bundle is older than the host
  expects (`alongside-notes.html` lines 3848-3852). A missing method
  is still a failure at the call site, never at boot.

## Cross-references

- Editor island mount/lifecycle and the focus/anchor decoration
  plugins: `/openwiki/architecture/editor-island.md`.
- Three-contract summary (`__alongsidePM`, `__alongsideBN`,
  `TOOL_REGISTRY`) and the `contractVersion = 2` rule: `/openwiki/concepts/contracts.md`.
- Build pipeline, `npm` scripts, and the pre-commit fast tier: `/openwiki/operations/build-and-run.md`.
- Full test catalogue and the regression harness that runs against the
  isolated bridge: this page documents the gate; the test scripts
  themselves are `docs/regression-2026-09.js`,
  `docs/regression-audit-fixes.js`, `docs/regression-ops-coverage.js`.
- Where `deleteBlocks` would have been wrong (BN 0.54 uses `removeBlocks`):
  `src/bn/island.jsx` line 437.
