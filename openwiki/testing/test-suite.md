---
type: "Reference"
title: "Test Suite"
description: "Documents the layered test surface of alongside: pure-Node unit tests, Playwright regression scripts, the audit-fix isolation run, and the real-model E2E package, plus how they are wired into the npm test gate."
tags: [testing, npm-test, regression, unit-test, e2e, playwright, audit, gate]
openwiki_generated: true
sources:
  - id: openwiki-source-c108af1bce6fc929e9a5369e
    resource: repo://docs/_tb.js
  - id: openwiki-source-cbb6b9cd8e2ad5ecaaea0cde
    resource: repo://docs/audit-full-verify.js
  - id: openwiki-source-e5cb4653bcc9b79ef4108443
    resource: repo://docs/bughunt-ai-1.js
  - id: openwiki-source-162c1481716eba9978dc4a1e
    resource: repo://docs/bughunt-ai-2.js
  - id: openwiki-source-588ceea7bcc09496168a26b7
    resource: repo://docs/bughunt-ai-5.js
  - id: openwiki-source-f4d464b50621132ac5248b09
    resource: repo://docs/bughunt-ai-7.js
  - id: openwiki-source-e4684edc76cd518dcf58e54d
    resource: repo://docs/bughunt-restore.js
  - id: openwiki-source-1df07debe79f9b1e1131ddd2
    resource: repo://docs/bughunt-title.js
  - id: openwiki-source-87cffa825c536919c1cb498e
    resource: repo://docs/bughunt-undo.js
  - id: openwiki-source-b184135a2abc443502acb4ae
    resource: repo://docs/bughunt-xss-perf.js
  - id: openwiki-source-4295a5a6e2c74b933f3507be
    resource: repo://docs/bughunt2-ai-1.js
  - id: openwiki-source-f37a6adafbe2253ff13b917a
    resource: repo://docs/bughunt2-ai-2.js
  - id: openwiki-source-36b75d7d1d91dae7982dbeea
    resource: repo://docs/bughunt2-ai-3.js
  - id: openwiki-source-6e11640e6dc95191a7db76b9
    resource: repo://docs/bughunt2-anchor-race.js
  - id: openwiki-source-94a61559a7b32d7eaf48ba90
    resource: repo://docs/bughunt2-cleanup.js
  - id: openwiki-source-a64f6a80ac950b2ea3f930d4
    resource: repo://docs/bughunt2-undo-deep.js
  - id: openwiki-source-8daf2ec4d55fa5ad06c229bc
    resource: repo://docs/bughunt2-xss-perf.js
  - id: openwiki-source-3353abd2c976bb1fe1e6728a
    resource: repo://docs/bughunt2-xss2.js
  - id: openwiki-source-bc57b39d1833d84c0168d4b3
    resource: repo://docs/bughunt5-clean.js
  - id: openwiki-source-46fb876c76890d5b73f38386
    resource: repo://docs/bughunt5-final.js
  - id: openwiki-source-b83493b16ba3871cce792750
    resource: repo://docs/bughunt5-wiki.js
  - id: openwiki-source-633ccfede38d1808d888b0c9
    resource: repo://docs/e2e-lifecycle-ai.js
  - id: openwiki-source-2e61b40e01846347749694ee
    resource: repo://docs/e2e/env.sh
  - id: openwiki-source-63bf5641693bbb10790a720f
    resource: repo://docs/e2e/mock-model.js
  - id: openwiki-source-fe349dbfce23e25b9aafa6f6
    resource: repo://docs/e2e/real-full-scenario.js
  - id: openwiki-source-d1d9e032188e132ac9ee5623
    resource: repo://docs/e2e/real-markdown-coverage.js
  - id: openwiki-source-8beb7cd6778576cd166c5ca2
    resource: repo://docs/regression-2026-09.js
  - id: openwiki-source-d60a7d7013dfda2ca53618c6
    resource: repo://docs/regression-audit-fixes.js
  - id: openwiki-source-d6ebdedb6ec5512d02e8bc36
    resource: repo://docs/regression-chat-controls.js
  - id: openwiki-source-71dc30a27a1683c4e8c048bf
    resource: repo://docs/regression-companion-modes.js
  - id: openwiki-source-3e89d3b5651939b5141f85f9
    resource: repo://docs/regression-companion.js
  - id: openwiki-source-609b43d665971e2482a5e6dc
    resource: repo://docs/regression-diagrams.js
  - id: openwiki-source-75ecb350b03f03569f06653f
    resource: repo://docs/regression-history-api.js
  - id: openwiki-source-6375a625b76b05247d1ff250
    resource: repo://docs/regression-history-ui.js
  - id: openwiki-source-f15a421f70f93c82d1686480
    resource: repo://docs/regression-ops-coverage.js
  - id: openwiki-source-388943edfa90a9fbfbf704cd
    resource: repo://docs/regression-reply-actions.js
  - id: openwiki-source-9e1aff4a03a749dbf9025278
    resource: repo://docs/regression-tool-continuation.js
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-8d6c87698a61bc1c5752731a
    resource: repo://test/advanced-blocks.test.js
  - id: openwiki-source-bdd2a5a096fbf34376a81148
    resource: repo://test/ai-protocol-projection.test.js
  - id: openwiki-source-9f6b0b937d5b6844478e3642
    resource: repo://test/ai-protocol.test.js
  - id: openwiki-source-dc8cdca2aa60787c4785b49d
    resource: repo://test/diagram-theme.test.js
  - id: openwiki-source-50c2bfd3468918f5fb2a3873
    resource: repo://test/md-import.test.js
  - id: openwiki-source-d328f3befc1c6b32fec8d178
    resource: repo://test/revision-diff.test.js
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
---


# Test Suite

The repository runs its product code against a layered test surface: pure-unit
Node tests, real-browser Playwright regressions against isolated bridges, a
programmable-fake-SSE audit isolation run, dedicated UI suites for history and
diagrams, a small real-model e2e package, and a family of one-off `bughunt`
scripts. Together they are the safety net referenced by `npm test`
(`package.json:12`).

This page is an evidence index into that surface. Each entry below points to
the seed file, names the entrypoint(s), and records the configuration knobs
the runner must set. It does not re-inventory the production modules under
test; those live in `src/bn/` and are documented under
`/openwiki/concepts/ai-block-protocol.md` and
`/openwiki/concepts/markdown-roundtrip.md`.

```mermaid
sequenceDiagram
    autonumber
    participant CI as CI / developer
    participant N as npm test
    participant U as test:unit (node --test)
    participant R as docs/regression-*.js
    participant B as isolated bridge (mkdtemp + random port)
    participant M as mock or real model

    CI->>N: build && test:unit && 9 regression-*.js && 2 dedicated UI suites
    N->>U: 6 test/*.test.js files (85 assertions, no bridge)
    loop each regression-*.js in the chain
        N->>R: node docs/regression-<name>.js
        R->>B: spawn(bridge, port) in temp dir
        B-->>R: HTTP /alongside-notes.html ready
        R->>R: read .alongside-token
        alt script needs model
            R->>M: in-process fake SSE OR real API
        end
        R->>R: assertions → pass/fail counter
        R->>B: child.kill() + rm -rf tmp in finally
    end
    N-->>CI: process.exit(fail ? 1 : 0)
```

Each layer runs in its own fresh temp directory on a random port — the
`finally`-guarded teardown guarantees no port or database ever bleeds into the
next script's world.

## npm scripts (`package.json:6-23`)

`package.json` defines the gate (`package.json:12`) plus the per-layer
splits:

```
"test:unit":             "node --test test/*.test.js"
"test:audit":            "node docs/regression-audit-fixes.js"
"test:ops":              "node docs/regression-ops-coverage.js"
"test:toolctx":          "node docs/regression-tool-continuation.js"
"test:companion":        "node docs/regression-companion.js"
"test:controls":         "node docs/regression-chat-controls.js"
"test:replies":          "node docs/regression-reply-actions.js"
"test:modes":            "node docs/regression-companion-modes.js"
"test:history-api":      "node docs/regression-history-api.js"
"test:history-ui":       "node docs/regression-history-ui.js"
"test:diagrams":         "node docs/regression-diagrams.js"
"test":                  "npm run build && npm run test:unit && node docs/regression-2026-09.js && npm run test:audit && npm run test:ops && npm run test:toolctx && npm run test:companion && npm run test:controls && npm run test:replies && npm run test:modes && npm run test:history-api && npm run test:history-ui && npm run test:diagrams"
```

The chain runs `build` (esbuild of `alongside-pm.js` and `alongside-md.js`)
first, then `test:unit`, then `node docs/regression-2026-09.js` (the only
regression that is *not* routed through an npm alias), then the eleven named
regression suites (`README.md:33`).

The `README.md:33` self-report of the chain counts 85 unit assertions
(incl. 11 text-diff + 5 diagram-theme), 25 basic regression, 64 audit-fix,
62 ops, 9 toolctx, 28 companion+title sync, 20 menu+send/stop, 34
reply-collection+quote, 42 participation-mode+background, 16 history-api —
**385 in total**, plus the dedicated `history-ui` and `diagrams` UI suites
that gate on `assert.equal` calls rather than the `check()` counter. The
`test:audit`, `test:ops`, `test:toolctx` and `test:companion` aliases each
run a strict subset of what the chain runs (the README notes 59/38/9/28 for
standalone use); the chain overrides that subset via direct invocation.

Real-model scenarios (`docs/bughunt-*.js`, `docs/bughunt2-*.js`,
`docs/bughunt5-*.js`, `docs/bughunt-restore.js`, `docs/bughunt-title.js`,
`docs/bughunt-undo.js`, `docs/bughunt-xss-perf.js`, `docs/bughunt2-anchor-race.js`,
`docs/bughunt2-cleanup.js`, `docs/bughunt2-undo-deep.js`,
`docs/bughunt2-xss-perf.js`, `docs/bughunt2-xss2.js`,
`docs/e2e-lifecycle-ai.js`, `docs/e2e/real-full-scenario.js`,
`docs/e2e/real-markdown-coverage.js`, `docs/pm-ops-test.js`,
`docs/audit-full-verify.js`) are *not* part of `npm test`; they require a
live provider or a running `npm start` and are run manually.

## Unit tests (`test/*.test.js`)

All six files run with `node --test` and have no Playwright, no bridge, and
no model dependency. Together they contribute the ~85 unit assertions in the
chain total (`README.md:33`).

```mermaid
flowchart LR
    A[advanced-blocks] --> U[test:unit 85 项]
    B[ai-protocol] --> U
    C[ai-protocol-projection] --> U
    D[diagram-theme] --> U
    E[md-import] --> U
    F[revision-diff] --> U
    U --> G[npm test chain]
```

### `test/advanced-blocks.test.js`

Six tests on the extended BlockNote schema exported by
`src/bn/advanced-blocks.js`:

1. **Schema validation** — `validate16BlockTypes(alongsideSchema)` must
   return `valid:true`, `total:16`, `missing:[]`, with the type list equal
   to `ALL_16_BLOCK_TYPES` (`test/advanced-blocks.test.js:14-20`).
2. **Block creation and manipulation** — instantiate
   `BlockNoteEditor.create({ schema: alongsideSchema })` and insert the
   nine representative shapes (paragraph, heading, quote, checkListItem,
   toggleListItem, codeBlock, divider, diagram, mindmap); assert each is
   present, the diagram preserves `graph LR`, the mindmap keeps the title
   prop (`test/advanced-blocks.test.js:22-59`).
3. **Mermaid SVG renderer** — `renderMermaidSVG('flowchart TD\nStart -->
   Stop', 'test-diagram-1')` must return a string containing `<svg` and
   "Mermaid Diagram" (`test/advanced-blocks.test.js:61-67`).
4. **Slash menu extended items** — `getAlongsideSlashMenuItems(editor)`
   must return ≥ 25 items including "Diagram 图表" and "Mindmap 思维导图"
   (`test/advanced-blocks.test.js:69-79`).
5. **Rich inline styles** — a paragraph with three inline items (bold,
   coloured background, link) must survive the editor round-trip with
   `styles.bold`, `styles.textColor='blue'`, and `type='link'`
   (`test/advanced-blocks.test.js:81-99`).
6. **`mindmapOutlineToFlowchartLR` shape-syntax stripping** — added
   2026-09-22 in response to a user-feedback report; the converter must
   strip `root((…))` and bare `((…))` prefixes so the centre text never
   carries the leading `root` token or the wrapping parentheses, must
   preserve ordinary indented lines (`root[方角]` / `hex{六角}` /
   `圆(圆角)` each contribute their inner text), and must keep a
   `parent --> child` edge (`test/advanced-blocks.test.js:101-120`).

### `test/ai-protocol.test.js`

The largest unit file. It exercises the protocol engine exported by
`src/bn/ai-protocol.js`. The header enumerates seven sections
(`test/ai-protocol.test.js:1-10`):

| Section | Coverage | Line |
|---|---|---|
| 1 | Mindmap semantic ops (`mindmap_add_node`, `mindmap_update_node`, `mindmap_delete_node`, `mindmap_move_node`) + layout-invariant that AI edits never destroy human `layoutOverrides` | `test/ai-protocol.test.js:65-266` |
| 2 | Flowchart semantic ops, Mermaid/DOT converters, `flowchartToLayout` preserving manual `layoutOverrides`, ECharts converter | `test/ai-protocol.test.js:268-411` |
| 3 | Built-in block registry plus runtime `registerBlock`/`unregisterBlock` + AI capability filtering (`creatable`/`editable`) | `test/ai-protocol.test.js:413-455` |
| 4 | `toAIContext` prunes `runtimeState`, `layoutOverrides`, `viewport`, `style`, `canvasRef`; `documentToAIContext` mixes paragraph/heading/todo/flowchart cleanly | `test/ai-protocol.test.js:457-542` |
| 5 | `checkAndIncrementVersion` + `VersionConflictError`; `AIProtocolEngine.executeTransaction` rejects stale `expectedVersion` without corrupting the live doc | `test/ai-protocol.test.js:544-614` |
| 6 | `proposeTransaction` stages large edits and produces a diff preview (live doc untouched), `commit` records the transaction log, `undoLastAI` rolls back block + version atomically | `test/ai-protocol.test.js:616-719` |
| 7 | Deep hierarchy cycle prevention (4 levels), proposed dry-run failure leaves staging empty and live doc intact | `test/ai-protocol.test.js:721-783` |

A footer (`test/ai-protocol.test.js:785-804`) adds two checks for the
cyclic-graph regression: `flowchartToLayout` on a graph with `a→b→a` must
terminate with `c` correctly placed at layer 2, and a pure 2-node cycle must
terminate without looping forever.

### `test/ai-protocol-projection.test.js`

Pure-function projection layer used by the island's protocol tool face
(`get_blocks`/`insert_block`/`update_block`/`transform_block`)
(`test/ai-protocol-projection.test.js:1-12`). Thirteen cases cover:

- `bnBlockToProto` for heading, checkListItem (boolean coerce), diagram
  (engine+source), table (string 2-D array), nested children recursion,
  `includeData=false` (`test/ai-protocol-projection.test.js:13-56`).
- `protoBlockToBN` for keepId identity preservation, unknown-type downgrade
  to paragraph, divider (`test/ai-protocol-projection.test.js:58-70`,
  `113-115`).
- `applyProtoPatch` deep-path syntax (`"data.text"`, `"data.level"`,
  `"props.extra"`, top-level) (`test/ai-protocol-projection.test.js:72-84`).
- Round-trips: a `diagram` block survives BN→proto→BN content-equivalent
  (`test/ai-protocol-projection.test.js:86-92`); a `table` round-trip
  restores `tableContent`/`tableRow`/`tableCell` with all rows
  (the regression for `update_block` data loss — `test/ai-protocol-projection.test.js:94-111`).
- Table fault tolerance for non-array `rows`
  (`test/ai-protocol-projection.test.js:117-121`).

### `test/diagram-theme.test.js` (new in 2026-09)

Five tests on the unified diagram theme palette + mindmap tree projection
exported by `src/bn/diagram-theme.js` and `src/bn/advanced-blocks.js`:

1. **Explicit choice before system preference** — `diagramTone('paper',
   true)` returns `'light'`; `diagramTone(undefined, true)` returns
   `'dark'`; `diagramTone('auto', false)` returns `'light'`
   (`test/diagram-theme.test.js:6-11`).
2. **High-contrast palette at every depth, branch and theme** — sweeps 2
   tones × 14 branches × 8 depths and asserts WCAG-style contrast ratio
   `(luminance_a + 0.05) / (luminance_z + 0.05) >= 4.5`; also verifies
   adjacent depths get distinct fills (`test/diagram-theme.test.js:13-24`).
3. **Strict renderer config** — `mermaidThemeConfig('dark', true)` returns
   `securityLevel: 'strict'`, theme `base`, `darkMode: true`, font family
   that includes `Microsoft YaHei`; `mermaidThemeConfig('dark', false)`
   returns theme `neutral` (`test/diagram-theme.test.js:26-33`).
4. **Tree projection preserves labels, hierarchy, comments and source** —
   strips `%% comment` lines, escapes HTML specials, assigns branch
   lineage `am-depth-N,am-branch-M`, keeps the raw source verbatim
   (`test/diagram-theme.test.js:35-46`).
5. **Unsupported tree syntax falls back** — four malformed sources
   (custom `:::class`, `::icon(...)`, backtick-bold, multi-root) all
   return `null` instead of silently corrupting labels
   (`test/diagram-theme.test.js:48-51`).

### `test/md-import.test.js`

Markdown import parser (`src/bn/md-import.js`). The file header records the
motivation: the module previously relied entirely on E2E black-box checks
and once shipped a P1 table-eats-body defect
(`test/md-import.test.js:1-3`). Seventeen cases cover:

- **Escapes** — `escT` covers all five dangerous chars; `inlineMD` does not
  emit raw `<script>`; `==重点=={blue}` produces `mark.hl-blue`
  (`test/md-import.test.js:9-29`).
- **Heading hierarchy** — `#`/`###`/`#####` map to `p.h`/`p.h2`/`p.h4`;
  bare `#` lines do not leak as paragraph text
  (`test/md-import.test.js:32-42`).
- **Table tolerance** — escaped `\|` in header, blank-line-between-rows is
  not torn apart, empty header auto-names `列1/列2` with placeholder data
  cells (`test/md-import.test.js:43-48`), lone `|` line preserved as a
  paragraph (`test/md-import.test.js:54-57`), full-empty-header with
  placeholder rows (`test/md-import.test.js:49-53`).
- **Checklist** — `- [ ]` and `- [x]` produce `todo-row` and `todo-row done`
  (`test/md-import.test.js:58-63`).
- **Blockquote** — multi-paragraph merging does not swallow trailing
  paragraph (`test/md-import.test.js:64-69`).
- **Callout** — `[!tip]`/`[!warn]`/`[!note]` mark is stripped, lazy
  continuation lines kept (`test/md-import.test.js:70-76`).
- **Component injection guard** — `[!ALONGSIDE]` label escapes attacker HTML
  (`<img src=x onerror=alert(1)>` → `&lt;img`) and trailing paragraphs are
  not eaten (the historical P1 — `test/md-import.test.js:77-85`).
- **Image source whitelist** — `/images/img-1.png` is rendered; `javascript:`
  scheme yields no `<img` tag (`test/md-import.test.js:86-91`).
- **Mermaid / mindmap sentinels** — ` ```mermaid ` fence becomes a
  `<pre class="alongside-mermaid">` with `>` escaped; the
  `【思维导图（缩进即层级）】` sentinel becomes a `<pre class="alongside-mindmap">`
  (`test/md-import.test.js:92-101`).
- **Version comment** — the `<!-- alongside-notes v1 -->` header is
  dropped and not leaked as body text (`test/md-import.test.js:102-106`).
- **Safe vs plain** — `mdToNoteHTMLSafe("字面量\\n不换行")` keeps the
  literal `\n`; the plain version swallows it
  (`test/md-import.test.js:109-113`).
- **`artWrap`** — emits `class="art todo"` with an `art-del` button and
  closes the wrapping `<div>` (`test/md-import.test.js:116-121`).

### `test/revision-diff.test.js` (new in 2026-09)

Eleven tests on `src/revision-diff.js` — the block-level Chinese-aware diff
that powers the revision-history browser's "inline diff" view:

1. Pinpoints Chinese single-character replacements with equal-context
   preservation (`test/revision-diff.test.js:10-14`).
2. Insertion, deletion, empty-snapshot handling
   (`test/revision-diff.test.js:15-19`).
3. Groups rewritten phrases instead of scattering short common fragments
   (`test/revision-diff.test.js:20-23`).
4. Identical content produces no `del`/`ins` markers
   (`test/revision-diff.test.js:24-26`).
5. Handles separate edits and repeated passages
   (`test/revision-diff.test.js:27-30`).
6. Never splits emoji families (👨‍👩‍👧 → 👩‍👩‍👦) or combining accents
   (`test/revision-diff.test.js:31-36`).
7. Preserves Markdown, literal HTML, whitespace, final newlines
   (`test/revision-diff.test.js:37-39`).
8. Retains edits past the historical 400-character block limit
   (`test/revision-diff.test.js:40-44`).
9. Bounds large rewrites without losing content — `coarse:true`, exactly two
   parts (`test/revision-diff.test.js:45-48`).
10. Falls back when alignment budget is exhausted
    (`test/revision-diff.test.js:49-52`).
11. Retains exact snapshots across deterministic mixed edits — 100
    randomised edit pairs produced from a fixed PRNG seed
    (`test/revision-diff.test.js:53-60`).

## Regression scripts in `npm test`

All eleven Playwright scripts share the same isolation pattern. The audit
script (`docs/regression-audit-fixes.js:11-21`) additionally pairs the
isolated bridge with an in-process fake SSE server, and the four dedicated
UI suites (`test:controls`, `test:replies`, `test:modes`, `test:companion`)
pair the bridge with an in-process HTTP `mock-model` that scripts its
replies. The shared isolation contract:

```mermaid
sequenceDiagram
    participant S as regression-*.js
    participant Tmp as tmpdir (mkdtempSync)
    participant B as bridge process
    participant P as Playwright page

    S->>Tmp: mkdtempSync + copy bridge, html, build, css, vendor/, bn-assets/
    S->>B: spawn(node, [bridge, randomPort])
    B-->>S: ready (HTTP 200 on /alongside-notes.html)
    S->>Tmp: read .alongside-token
    S->>P: newContext().newPage()
    S->>P: __tb(page, TOKEN) before goto
    S->>P: page.goto(BASE) + waitForFunction(pmView)
    P->>S: assertions via window.__alongsideBN / evaluate
    S->>B: child.kill() in finally
    S->>Tmp: fs.rmSync(tmp, {recursive, force})
```

Concretely (`docs/regression-2026-09.js:36-50`,
`docs/regression-ops-coverage.js:34-42`,
`docs/regression-audit-fixes.js:11-21`):

1. `fs.mkdtempSync(path.join(os.tmpdir(), "alongside-…-"))` creates a fresh
   directory and copies the bridge, the HTML shell, the PM build, the MD
   build, the CSS, the `vendor/` directory, and the `bn-assets/`
   directory (BlockNote hashed font/asset files emitted by esbuild) into
   it. `regression-ops-coverage.js` additionally seeds legacy
   `memory.md` / `memory-<name>.md` files into the temp dir so that the
   G-group migration checks can fire on first bridge startup
   (`docs/regression-ops-coverage.js:40-42`).
2. `spawn(process.execPath, [..., String(randomPort)])` starts the bridge
   on a port in a band. The script polls `http://localhost:<port>/alongside-notes.html`
   with `fetch` and probes the bridge API with the freshly-read token; if
   the probe returns 401 or fails, the script kills the child and retries
   on a different random port up to three times (defends against zombie
   bridges from earlier interrupted runs leaving the pool full —
   `docs/regression-2026-09.js:45-73`,
   `docs/regression-ops-coverage.js:43-80`).
3. The script reads the freshly auto-generated `.alongside-token` from the
   temp dir and hands it to `__tb(page, TOKEN)` so the page boots without
   the login modal. `regression-audit-fixes.js` instead pins the token to
   a fixed value (`AUDIT_FIX_TOKEN`) before the bridge starts so the fake
   SSE server can use the same token shape on every run
   (`docs/regression-audit-fixes.js:32, 50-58`).
4. After all assertions, `child.kill('SIGTERM')` and
   `fs.rmSync(tmp, {recursive:true,force:true})` destroy the world in
   `finally`; real port 8787 and the real `alongside.db` are never
   touched.

### `docs/regression-2026-09.js`

25 assertions in the chain (T8/T9 self-skip without a real model). Grouped
(`docs/regression-2026-09.js:6-15`):

| Group | Line | Assertion (selected) |
|---|---|---|
| T1a | `docs/regression-2026-09.js:84` | Unauthenticated `fetch('/api/session')` → 401 |
| T1b | `docs/regression-2026-09.js:97` | Token-injected editor boots with no login modal |
| T1c | `docs/regression-2026-09.js:99` | `apiFetch('/api/session')` returns 200 |
| T1d-0..6 | `docs/regression-2026-09.js:109-122` | Note delete chain (`DELETE /api/notes`, 404 on missing, compat route `POST /api/notes/delete`, cross-user block) |
| T1e | `docs/regression-2026-09.js:132` | Local `vendor/mermaid.js` is reachable (no CDN dependency) |
| T2a/T2b | `docs/regression-2026-09.js:141-142` | `esc` and `escT` quote-escape correctness |
| T3a-e | `docs/regression-2026-09.js:166-170` | Table round-trip with `\|`, no-tail-`|`, lone-`|`, docToMarkdown escape, full re-import |
| T4 | `docs/regression-2026-09.js:185` | `<blockquote>` with two paragraphs survives both HTML and Markdown export |
| T5 | `docs/regression-2026-09.js:202` | `fetchHistory` drops an orphan `tool_calls` assistant message and reorders a "user-interrupt" message correctly |
| T6 | `docs/regression-2026-09.js:216` | A legacy archive without the v2 envelope is not silently swapped for the SEED note |
| T7 | `docs/regression-2026-09.js:228` | Body text ending in `HH:MM` is not truncated when the time chip is stripped |
| T8/T9 | `docs/regression-2026-09.js:243-265` | (only when real model config is present) streaming `<think>` strip + `new_note` UID coherence between screen / system prompt / DB |

T8/T9 self-skip with a warning when `__tb.modelCfg()` returns null
(`docs/regression-2026-09.js:91`).

### `docs/regression-audit-fixes.js`

The audit-fix isolation regression. Pairs the isolated bridge with an
in-process fake SSE server whose URL suffix routes response shape:
`/hang` returns hanging chunks, `/len` returns `<think>推理到一半` and
`finish=length`, otherwise returns `尾包` (eof)
(`docs/regression-audit-fixes.js:34-48`). The fake SSE URL is wired into
`localStorage.alongside.cfg` before each script run; the page's `useRealAPI()`
then talks to it instead of any external service.

The script is the largest in the chain (`docs/regression-audit-fixes.js:786`
lines). README line 175 reports 59 assertions for the standalone
`test:audit` alias; the chain reports 64 (`README.md:33`). Subject areas
include:

- Static-file + CORS hardening (token file mode 0600, no token/db as
  static files, no wildcard ACAO, cross-origin API rejected) +
  restart-migration cross-tenant isolation + illegal-JSON 400 +
  cross-user log isolation + negative `limit` does not bypass
  (`docs/regression-audit-fixes.js:55-67`).
- Note CAS rejection of stale/absent `expected_version`; title rename vs
  copy; same-title same-content gets distinct `note_uid`s; title-lookup
  409 rather than silently picking one; legacy local "今天" archive does
  not bind to server `alongside需求`
  (`docs/regression-audit-fixes.js:75-112`).
- PM CSS load; legacy-art → BN round-trip preserves body after the
  component; multi-component (todo/mindmap/story/image) round-trip;
  inline-bold title round-trip; `prepend` keeps the original title
  without duplicating; `replace_text` empty-string delete; coloured
  highlight non-throw; XSS sanitisation of legacy table HTML attributes
  via `tryParseHTMLToBlocks`; cross-document undo isolation via
  `setEditorHTML` hard-remount; tool operations produce no
  `BlockNoteError` (`docs/regression-audit-fixes.js:212-226`).
- Save queue serialises same-tab saves and the latest version reaches DB
  (`docs/regression-audit-fixes.js:243`).
- `new_note` continuation rebuilds system prompt with the visible UID/title
  (`docs/regression-audit-fixes.js:256`).
- `load_note` switches UID exactly and refreshes continuation, atomic on
  parse failure (`docs/regression-audit-fixes.js:267-278`).
- `save_note` cannot rewrite the visible title from model arguments
  (`docs/regression-audit-fixes.js:286`).
- SaveNote CAS conflict becomes a tool failure rather than a silent
  success; corrupt-diagram save becomes a tool failure
  (`docs/regression-audit-fixes.js:296-308`).
- In-flight save does not send a stale beacon on `beforeunload`
  (`docs/regression-audit-fixes.js:322`); late backlink query cannot
  overwrite a switched note (`docs/regression-audit-fixes.js:347`).
- Focus-mode toggle dims non-cursor blocks via PM decoration
  (`docs/regression-audit-fixes.js:370`).
- Anchor Ctrl+click toggle semantics + `pmCalcImageAnchor` paths (set
  anchor a/b, toggle-off by re-clicking, toggle back on, image-anchor
  calculation, nested-block anchor attribution)
  (`docs/regression-audit-fixes.js:427-448`).
- Native checkListItem behaviour: native todo is editable without overlay;
  checkbox click toggles done state; tool exceptions surface as failures
  rather than throwing; long read-only tools do not eat user-edit
  attribution; after-tool note contains exactly one copy of the todo;
  v2 system prompt has no full document snapshot and `read_workspace`
  appears exactly once; tool echo contains the new block with the
  uniqueness declaration; Enter splits a checkListItem; Backspace at the
  head promotes the item to a paragraph; agent `replace` preserves the
  block identity and done state (`docs/regression-audit-fixes.js:469-636`).
- Mindmap Tab/Shift+Tab nesting (Tab indents a sibling into the previous
  branch, Shift+Tab lifts back to the root without leaving an empty
  shell) (`docs/regression-audit-fixes.js:659-668`).
- Trailing-paragraph focus when the last block is a list/image — clicking
  below the trailing item creates a new paragraph rather than a clone
  of the item (`docs/regression-audit-fixes.js:685`).
- Table tolerance: blank-separator empty / with-data / wrapped /
  header-only are all accepted; empty header auto-names `列1/列2`; empty
  data rows are kept as placeholders (`docs/regression-audit-fixes.js:706-709`).
- SSE eof / `finish=length` / half-open stream idle timeout, default
  `max_tokens >= 8000` (`docs/regression-audit-fixes.js:721-724`).
- `file://` mode still launches the PM editor
  (`docs/regression-audit-fixes.js:729`).
- Single-title HTML export with inline-bold preservation and empty-title
  fallback (`docs/regression-audit-fixes.js:745-748`).
- Legacy-schema UID migration that renumbers duplicate/missing UID rows
  but never deletes any row (`docs/regression-audit-fixes.js:775`).

A `browserRef` is captured before `firefox.launch` so the `.finally()`
block can still close the browser on a FATAL path
(`docs/regression-audit-fixes.js:32, 708-714`) — the comment notes that a
stranded firefox child would otherwise keep the Node event loop alive and
turn a failing run into an infinite hang.

### `docs/regression-ops-coverage.js`

Targets the AI's per-block tool surface plus the revision ledger, proposal
review flow, and long-term memory persistence that the agent relies on. The
script's stated goal (`docs/regression-ops-coverage.js:1-12`) is "every note
operation a user could ask an agent for must actually succeed". 62 checks
organised A–G (verified by counting `check(` calls):

- **A — 14 atomic ops / titles** (A1–A14) — `insert_after`, `insert_before`,
  `prepend`, `append`, `replace`, `replace_range`, `replace_text` (three
  variants including `##` prefix tolerance and empty-string delete),
  `delete`, `move_after`, `move_before`, `replace_all`, `set_title`.
  Every assertion reads the BN document back through `getDocument()`
  (`docs/regression-ops-coverage.js:117-186`).
- **B — structured content** (B1–B11 plus B6b, 12 cases) — standard
  table, missing-separator table auto-fill, blank-line-between-rows
  tolerance, checkListItem with done state, two mindmap vocabularies
  (`【缩进即层级】` and `[!ALONGSIDE]`) auto-translated to mermaid, the
  native mermaid `mindmap` fence (B6b), native `graph TD` mermaid fence
  pass-through, `[!tip]` callout, ordered/unordered/nested lists, image
  markdown → `image` block, inline format triple
  (`docs/regression-ops-coverage.js:187-249`).
- **C — error recovery** (C1–C8) — bad `target_id` error message includes
  the current 12-block index; retrying with the embedded id succeeds;
  ambiguous `replace_text` reports the hit count; retrying with
  disambiguating context succeeds; a batch with a failing second op
  rolls back atomically; empty markdown is rejected; unknown op names
  list supported ones; neighbour ids survive a multi-block chain
  (`docs/regression-ops-coverage.js:250-304`).
- **D — chained real scenarios** (D1–D6) — convert a paragraph to a
  table, append a checklist, change the title, `replace_all` for a
  section restructure, verify `docToMarkdown` round-trip, exercise the
  `undoWorkspaceChange()` rollback that the agent relies on, and
  confirm that a mermaid block survives `docToHTML` → `setEditorHTML`
  with the source `<pre class="alongside-mermaid">` intact (BN official
  export otherwise strips custom blocks to UI text and the diagram is
  lost on reload — `docs/regression-ops-coverage.js:306-350`).
- **E — revision ledger (一期)** (E1–E10 plus E8b, 11 cases) — agent
  revision binds to the originating `turn_id` and the request text is
  recoverable via `note_history`; user typing merges into a single
  `user` revision after 800 ms idle; the v2 micro-state in the system
  prompt no longer embeds the full document (the v1 prompt-snapshot
  leak) but lists the revision number and surfaces block-level unread
  deltas; `read_workspace` updates the per-note `agentReadSeq`; note
  switching during an in-flight save does not cross-pollute either the
  old note's saved body or the new note's revision number; each note
  keeps its own read-seq; cross-note stale revision `id` returns 404;
  agent edits record block-level 改/增/删 diffs with before/after text;
  `note_history action=block` returns the full block biography
  (增 → 删) (`docs/regression-ops-coverage.js:353-498`).
- **F — proposal review flow (审阅流)** (F1–F5) — when
  `alongside.review` is on, an `edit_workspace` call shows the proposal
  bar, stages the changes in the live workspace, refuses to write the
  agent revision to the ledger, and activates an edit guard that allows
  writes only to blocks the agent actually touched (single-block edits
  succeed; mixed transactions touching both allowed and disallowed
  blocks must be rejected as a whole rather than partially accepted);
  applying the proposal commits the agent revision (including any user
  edits made during preview) and releases the guard; reverting the
  proposal is a single atomic rollback that wipes both the agent edit
  and the user's preview edits; turning the review toggle off makes
  subsequent edits take effect immediately with no bar
  (`docs/regression-ops-coverage.js:499-607`).
- **G — long-term memory persistence** (G1–G6) — startup migrates
  legacy `memory.md` / `memory-<name>.md` files into the SQLite-backed
  memory API and renames the originals to `*.migrated`; per-user
  isolation holds (alice's file does not leak to owner and vice
  versa); `expected_content` mismatch returns 409 with the latest body
  (optimistic lock for the agent's retry loop); correct `expected_content`
  writes succeed; bodies over 256 KB are rejected with 413 and the prior
  content is preserved; a bridge restart does not re-import
  (`.migrated` suffix means the file is no longer recognised as legacy
  and the SQLite row is the single source of truth)
  (`docs/regression-ops-coverage.js:610-649`).

The script installs a `window.__ops` helper that wraps
`executeToolCall` (the same path the model uses), seeds the BN document
via `setEditorHTML`, and projects it through
`window.__alongsideBN.getDocument()` for assertion
(`docs/regression-ops-coverage.js:94-115`). Because G group requires the
legacy memory files, the script seeds them into the temp directory
before spawning the bridge (`docs/regression-ops-coverage.js:40-42`), and
the bridge port is retried up to three times if a stale process answers
with a foreign token (`docs/regression-ops-coverage.js:66-80`).

### `docs/regression-tool-continuation.js`

Targets the "工具续轮对话基座" regression — the bug where `handleToolCalls`
continuation's `historyOverride` only contained the current turn's request,
causing `callRealAPI` to replace `fetchHistory` entirely so the model
saw no prior context (not even its own previous tool-call proposals)
(`docs/regression-tool-continuation.js:1-9`). The script pairs the
isolated bridge with a scripted mock OpenAI-compatible SSE server
(`docs/regression-tool-continuation.js:40-90`); every `/chat/completions`
request body is recorded into a `calls` array and the script then
asserts on the messages ordering and tool-call / tool-result pairing.

Nine chain assertions (`README.md:33`) cover:

- Each turn's continuation request carries the prior turn's user text and
  assistant reply (round 2 turn 1 carries round 1 user text + assistant
  reply); tool rounds sit adjacent to the originating request; older
  rounds still appear after multiple tool turns
  (`docs/regression-tool-continuation.js:125-150`).
- Tool-call / tool-result pairing is intact across depth: every `tool`
  message's `tool_call_id` matches an earlier `assistant.tool_calls` entry
  (`docs/regression-tool-continuation.js:150`).
- The final reply contains both expected snippets (the round-2 greeting and
  the round-3 closure) and the mock received exactly the scripted number
  of calls — no unexpected retries (`docs/regression-tool-continuation.js:155-157`).

### `docs/regression-companion.js`

Targets the "这篇的约定" (note agreement) + companion-title sync surfaces
and (optionally, via `ALONGSIDE_REAL_COMPANION=1`) the real-model
companion acceptance run. 28 chain assertions (`README.md:33`):

- **Startup restore + title sync** — `state.noteUid` is recovered from the
  v2 envelope localStorage key, the workspace title, the top-bar `#noteName`,
  and the bubble `#bWatch` header all agree on the recovered title
  (`docs/regression-companion.js:44`).
- **Agreement CRUD** — agreement endpoint requires auth; a fresh note has
  `version:0`; saving agreement does not touch the document body;
  agreement is stored separately from `memory`; concurrent writer via
  direct API call lands first; opening the dialog and saving the unsaved
  form fields preserves both the remote value and the user's local input
  (CAS does not silently overwrite); "重新读取" reloads the form from the
  remote (`docs/regression-companion.js:52-74`).
- **Mobile viewport + reload** — the agreement dialog fits inside a 390 px
  viewport; reloading the page keeps top-bar / workspace / bubble title in
  sync and the agreement preview re-renders with the persisted body
  (`docs/regression-companion.js:76-82`).
- **Input validation + tenant isolation** — oversize text is rejected
  with 400; unknown field names rejected; a sub-user cannot read or
  write the owner's agreement (`docs/regression-companion.js:84-89`).
- **Note switching + race** — switching to a different note updates the
  displayed title; agreement scope is per-note; a late agreement fetch
  for note A cannot poison the prompt of note B
  (`docs/regression-companion.js:91-105`).
- **`readNoteAgreement` re-load** — `toolLoadNote` updates the title to
  match the loaded note (`docs/regression-companion.js:107`).
- **划选「说不清这里」read-only discussion** — the model receives the
  actual selected quotation; the continuation only exposes read-only
  tools (`read_workspace` / `note_history` / `read_note` / `search_notes`);
  the execution layer refuses a hallucinated write tool call and the
  workspace HTML is byte-identical to before the click; the system
  prompt carries the current agreement and reader-style guidance
  (`docs/regression-companion.js:117-132`).
- **Optional real-model companion (env-gated)** — when
  `ALONGSIDE_REAL_COMPANION=1` is set and `modelCfg()` resolves, the
  script sends a series of real-model probes (reader reply without
  document mutation, agreement write that only touches the agreement
  not the body, reload-resume, listening reply without mutation). The
  chain excludes them (`docs/regression-companion.js:135-152`).
- **Field-level clear** — clearing `next_step` preserves `intent`
  (`docs/regression-companion.js:154`).
- **Deleted note** — agreement endpoint returns 404 once the note is
  deleted (`docs/regression-companion.js:156`).
- **Manual + tool title sync** — typing into the BN title block updates
  the top-bar and bubble; `set_title` tool call updates the top-bar and
  bubble; replacing the document with an untitled document leaves the
  bubble showing "未命名笔记" rather than a demo title; a full
  `setEditorHTML` replace (with title) re-syncs the top-bar and bubble
  without a save (`docs/regression-companion.js:158-164`).
- **No browser errors** — `pageerror` listener collects zero entries
  (`docs/regression-companion.js:166`).

The script uses an in-process deterministic `companion-model` mock
(replacing the SSE bridge for these tests); the real-model path is
opt-in via env var (`docs/regression-companion.js:110-117`).

### `docs/regression-chat-controls.js`

Targets the chat-bubble controls (menu close, send/stop, cancel-then-recover)
in the chain as `test:controls` with 20 assertions
(`docs/regression-chat-controls.js`, `README.md:33`).

The script boots a deterministic streaming mock model
(`docs/regression-chat-controls.js:31-46`) whose `mode` is toggled by
per-test routes (`headers`, `continuation`, `tools`, `error`, `stream`).
The mock is configured to return both fixture tool calls and a single
assistant content delta so that the page exercises both the tool-call
fast-path and the streamed-reply fast-path. Assertions then cover:

- Empty state: bubble ready, send button toggles between paper-plane
  (idle) and stop (generating) glyph; stop click cancels the in-flight
  SSE, preserves any already-streamed text, and keeps the draft in the
  input box.
- Header menu collapse: clicking outside the `...` menu, touching outside
  it on a touch device, and pressing `Esc` all close the menu.
- Stream interruption: stopping mid-stream produces a "已停止" badge and
  the assistant bubble keeps its partial text; resuming with a fresh
  prompt starts a new turn and does not retry the cancelled one.
- Tool-call arrival: when the streamed response carries `tool_calls`, the
  page pauses for the tool result before letting the user send again;
  on tool failure the page surfaces the failure rather than silently
  claiming success.

### `docs/regression-reply-actions.js`

Targets the floating chat's reply-collection + quote-jump behaviour in the
chain as `test:replies` with 34 assertions (`README.md:33`).
`docs/regression-reply-actions.js:1-7` notes the script uses an isolated
bridge + real Chrome + a deterministic fixtures model so the assertions
are stable across runs.

- **Dock controls removed** — the legacy dock button and forced-columns
  margin are gone; the bubble's header drag handle still moves the
  bubble across the page (`docs/regression-reply-actions.js:24-31`).
- **Floating position survives reload** — collapsing the bubble hides
  only the body (the `#orb` remains), reopening via Enter restores the
  full floating chat, the floating position and width persist across
  reload, and mobile viewport (390 px) keeps the bubble inside the
  visible width (`docs/regression-reply-actions.js:33-43`).
- **Quote (划选即谈) behaviour** — selecting text shows the full quote
  in the bubble header; sending the message keeps the quote visible;
  clicking the quote jumps back to the *exact* paragraph the user
  selected (not the first or any matching text); the jump scrolls
  without editing the document; the page keeps the response panel
  focused (`docs/regression-reply-actions.js:50-74`).
- **Reply collection** — hovering over an AI reply exposes a
  no-placeholder collection icon; clicking the icon appends the reply
  to the current note as user-authored Markdown; the icon swaps to a
  check mark and the audit ledger records the append as `user` with a
  `source_message_id` linking back to the original assistant message;
  collecting while a turn is generating or while a proposal is pending
  is a no-op (`docs/regression-reply-actions.js`).
- **Layout on long notes** — when the bubble is positioned over a 20+-
  paragraph note, clicking a quote scrolls the matched paragraph into
  the visible viewport without scroll-locking the document
  (`docs/regression-reply-actions.js`).

### `docs/regression-companion-modes.js`

Targets the three participation modes (quiet / companion / active) and the
"background observation" feature in the chain as `test:modes` with 42
assertions (`README.md:33`, `docs/regression-companion-modes.js:1-7`).

The script drives a deterministic `modes-model` mock whose responses are
controlled fixtures (`docs/regression-companion-modes.js:21-29`). It
seeds a known document with a single heading and body paragraph, then
exercises:

- **Quiet mode** — never proactively requests regardless of edit size
  or pause duration (`docs/regression-companion-modes.js:48`).
- **Companion mode + small edits** — short edits do not trigger a
  proactive request (`docs/regression-companion-modes.js:50`).
- **Companion mode + substantial writing** — schedules an observation
  via `proactive.timer`; the idle deadline is enforced (no request
  fires before the deadline); when the deadline arrives, exactly one
  observation request is sent and the bubble renders the
  `data-proactive-key` reply; the request is tool-free and
  read-only and the system prompt declares the background-only contract;
  the persona (e.g. "耐心的文学编辑") is preserved alongside the mode
  rules; observation does not edit the note nor steal focus from the
  editor; the observation reply has no body text and only a no-text
  collection icon (`docs/regression-companion-modes.js:52-61`).
- **Suppression after unanswered observation** — another request does
  not fire until the previous observation is acknowledged
  (`docs/regression-companion-modes.js:62`).
- **Reload persistence** — pending observation persists across reload
  and is still collectable (`docs/regression-companion-modes.js:63-67`).
- **Active mode** — invites a perspective with an optional small
  question rather than a compulsory ask; preserves the user's chat
  scroll position (`docs/regression-companion-modes.js:70-78`).
- **Mobile + persona override + custom persona** — the bubble behaves
  the same on a 390 px viewport; a persona overridden via the
  settings panel is sent verbatim in the system prompt
  (`docs/regression-companion-modes.js`).

### `docs/regression-history-api.js`

Pure-HTTP regression for the revision ledger endpoints (does not drive a
browser). Runs against an isolated bridge + SQLite temp dir with a
fixed `history-api-fixture` token and the bridge bound to
`127.0.0.1` only (`docs/regression-history-api.js:5-14`). 16 chain
assertions (`README.md:33`):

- Foreign messages from another tenant cannot be cited as the
  `source_message_id` of a collected revision
  (`docs/regression-history-api.js:24`).
- A 1300-byte-per-message × 37-message turn paginates with no lost or
  duplicate message and the per-message text is not truncated
  (`docs/regression-history-api.js:32-33`).
- Conversation endpoint enforces tenant and note scope (404 for cross-
  tenant or cross-note request) (`docs/regression-history-api.js:34`).
- Collected revisions remain user-owned and derive the original session
  and `turn_id` (`docs/regression-history-api.js:37`).
- Manual edits label temporal context as `nearby` rather than `causal`;
  legacy manual edits without a captured session label as `none`
  (`docs/regression-history-api.js:41-42`).
- Restore refuses missing `expected_version` (409) and mismatched note
  UID (404) (`docs/regression-history-api.js:44`).
- A failing note write rolls back the entire revision transaction
  (the original ledger is unchanged) (`docs/regression-history-api.js:49-50`).
- Concurrent restore: only one commit succeeds (200), the other gets
  409 (`docs/regression-history-api.js:53`).
- Restore appends a user revision pointing at the original version
  (`docs/regression-history-api.js:56`); old ledger entries are
  preserved and the pre-restore content is captured as a backup
  (`docs/regression-history-api.js:57-59`); restoring the identical
  current content is a no-op (`docs/regression-history-api.js:60`).

### `docs/regression-history-ui.js`

Drives the "来路" (history browser) UI through real Chrome against an
isolated bridge on `127.0.0.1` with `waitUntil: "commit"` (per the
browser-stability conventions). 45 `assert.equal`/`assert.ok` calls
(`docs/regression-history-ui.js`). Each top-bar feature is exercised:

- Clicking "来路" opens the revision dialog; selecting a row loads
  the formatted read-only preview of that revision (no `[contenteditable]`
  elements, no inline-diff `del`/`ins` markup by default); clicking
  "展开完整消息" expands the linked assistant message in full;
  clicking "查看前后讨论" fetches and renders the surrounding
  conversation with no duplicate messages; the read-only preview
  shows the title in `<h1>`, the diff summary, the surrounding
  conversation, and the exact source `content_md` text
  (`docs/regression-history-ui.js:52-66`).
- Toggling "修改对比" renders the inline Chinese diff using
  `renderRevisionDiff`: deleted spans have `text-decoration: line-through`,
  inserted spans are underlined, the unchanged text is foldable
  via `<details>`, and the preview is XSS-safe (`<img onerror>` is
  stripped) (`docs/regression-history-ui.js:67-89`).
- `renderRevisionDiff` edge cases: a `null` before-snapshot gets
  a "首个留存版本" placeholder; identical content gets a
  "文字相同" placeholder; a 30000-character rewrite collapses to
  coarse-grained `del`/`ins` without losing content
  (`docs/regression-history-ui.js:90-98`).
- Older revisions paginate via "查看更早的修改"
  (`docs/regression-history-ui.js:99-101`).
- Escape restores focus to `#historyBtn` and closes the dialog
  (`docs/regression-history-ui.js:102-103`).
- Stale detail responses cannot overwrite a newer selection (the
  script intercepts the first detail request and holds it; the
  user selects a different row; only the newer selection renders)
  (`docs/regression-history-ui.js:105-123`).
- Mobile viewport (390 × 844) keeps the dialog inside the visible
  width; a "当时对话" / "修改对比" tab pair works on mobile
  (`docs/regression-history-ui.js:127-135`).
- Night theme renders the diff with the night-mode palette
  (deletion colour `rgb(243, 164, 155)`, insertion colour
  `rgb(133, 217, 177)`) (`docs/regression-history-ui.js:137-140`).
- Restore is explicit: cancelling does nothing; restore-with-stale-
  `expected_version` returns 409 and the document is unchanged;
  cross-tenant restore returns 404; restore-then-confirm with a
  mocked 409 surfaces a "保存冲突" toast; the actual restore is a no-op
  if the current content equals the target; a successful restore
  preserves the original content as a backup revision and appends a
  new user revision with `restored_from` pointing at the source
  (`docs/regression-history-ui.js:141-172`).
- Reply collection still records as a user revision with the exact
  `source_message_id` linked back to the assistant message, and the
  revision dialog highlights that source message with `is-source`
  (`docs/regression-history-ui.js:173-189`).
- Mobile workspace + night theme + zero `pageerror` events
  (`docs/regression-history-ui.js:191-202`).

### `docs/regression-diagrams.js`

Drives the unified diagram theme through real Chrome against an isolated
bridge with `127.0.0.1`-only binding and `page.route` blocking all
non-localhost external traffic so the test is fully offline
(`docs/regression-diagrams.js:38`). 30 `assert.equal`/`assert.ok` calls
(`docs/regression-diagrams.js`).

A 10-node mindmap sample (`docs/regression-diagrams.js:8-18`) is
inserted and the script then exercises:

- **Radial layout in light theme** — 10 nodes render with the
  dark-green centre (`rgb(52, 75, 67)`), branch lineage `data-map-branch`
  differs across sibling branches but stays the same within a branch,
  depth is encoded in `data-map-depth` (`docs/regression-diagrams.js:55-64`).
- **Tree layout** — 10 nodes, no arrowheads (`marker-end` count 0),
  the source is unchanged, long Chinese labels wrap before layout
  (`docs/regression-diagrams.js:66-74`).
- **Night theme + lightbox** — switching `document.body.dataset.theme`
  to `night` re-renders the tree in dark mode; clicking the SVG
  opens a lightbox with the dark-mode SVG (background
  `rgb(37, 35, 30)`) (`docs/regression-diagrams.js:76-81`).
- **Standalone HTML export preserves theme** — exporting via
  `buildPrettyExportHTML()` produces a self-contained page whose
  embedded SVG carries the dark theme and the centre node's
  `rgb(59, 81, 71)` fill (`docs/regression-diagrams.js:83-87`).
- **Radial layout in dark theme** — switching back to radial under
  night theme and screenshotting (`docs/regression-diagrams.js:89-94`).
- **Theme override vs OS preference** — `colorScheme: dark` plus
  explicit `theme: paper` keeps the light theme and the radial
  layout's node positions are byte-identical to the pre-switch
  snapshot (no relayout on theme change) (`docs/regression-diagrams.js:96-104`).
- **Split / source mode** — `分栏` shows the source panel and the
  preview side by side; mobile viewport (390 × 844) stacks them
  in column flex direction and keeps the page horizontal width
  inside the viewport; `源码` switches to the source editor, real
  keyboard Enter appends a new node without flattening indentation,
  `预览` switches back, and a save+reload cycle preserves the
  additional source lines (`docs/regression-diagrams.js:106-133`).
- **Concurrent normal diagram + mindmap** — a normal `flowchart`
  keeps arrowheads; a malformed `mindmap` (no root) surfaces an
  alert and renders no SVG; fixing the source re-renders; breaking
  the source again re-surfaces the alert and clears any stale SVG
  (no stale successful SVG for a broken source); an unsupported
  tree class (`child:::custom`) renders a "放射预览" status, not an
  arrow layout (`docs/regression-diagrams.js:135-160`).
- **No browser errors** — zero `pageerror` events
  (`docs/regression-diagrams.js:159`).

## Real-model and audit scripts (not in `npm test`)

### `docs/_tb.js`

The shared bridge base for every Playwright script
(`docs/_tb.js:1-7`):

- **Token injection** — `__tb(page, token)` reads from
  `process.env.ALONGSIDE_TOKEN` if set, otherwise from the repo-root
  `.alongside-token` (the file the bridge writes on first launch),
  otherwise throws. It `addInitScript`s both
  `localStorage.alongside_bridge_token` and a `window.fetch` patch
  that adds `X-Alongside-Token` to *same-origin* requests only
  (`docs/_tb.js:11-29`). The comment notes the asymmetry: external
  model calls need their own headers (e.g. `Authorization`), and
  patching those would trigger CORS preflight and be rejected.
- **Real-model config** — `modelCfg()` first looks for
  `ALONGSIDE_TEST_MODEL` (a JSON string `{"base","key","model"}`),
  then falls back to `ALONGSIDE_API_BASE` + `ALONGSIDE_API_KEY` +
  `ALONGSIDE_MODEL`, then reads `~/.config/alongside/test.env` (a
  0600 file of `export …=…` lines). The persisted form is documented
  alongside (`docs/_tb.js:30-51`).
- **`applyCfg`** — writes the resolved cfg to
  `localStorage.alongside.cfg` so the page's `useRealAPI()` returns true
  (`docs/_tb.js:53-58`).
- **`waitSettled`** — waits for `window.pmView` and the absence of the
  token modal, then samples `workspaceHTML()` three times to confirm
  the boot restore / conflict resolution flow has finished
  (`docs/_tb.js:61-71`). The header of this function explains why it
  exists: older scripts that hit the page immediately after `goto`
  race against `restoreHistory`.

### `docs/e2e/mock-model.js`

A 60-line programmable SSE model. It listens on a configurable port,
reads `body.messages`, finds the most recent user message, and matches
against a `PAYLOADS` dictionary keyed on user text
(`清单`/`表格`/`导图`/`提示块`/`故事`/`图片`)
(`docs/e2e/mock-model.js:1-17`). On a hit it extracts the active block
id from the system prompt (`[block id="…"]`) and emits a `tool_calls`
SSE chunk pointing at `edit_workspace` with the matching markdown
payload (`docs/e2e/mock-model.js:38-49`). On a miss it streams plain
text reply characters one-by-one (`docs/e2e/mock-model.js:50-55`). The
header notes this is "aligned with the real agent: read the block id
from the system prompt snapshot, locate insertion with `insert_after`".

### `docs/e2e/env.sh`

Single-purpose Bash orchestrator: copies the bridge assets into a temp
dir, writes a fresh token, launches both `alongside-bridge.js` and
`mock-model.js` on random ports, polls for readiness, and prints a
single `OK URL=… MODEL_PORT=… TOKEN=… TMP=… BRIDGE_PID=… MODEL_PID=…`
line (`docs/e2e/env.sh:1-17`). Downstream `agent-browser` steps read
this line to wire up. CORS headers are permissive
(`Access-Control-Allow-Origin` echoes the request `Origin`) because the
mock is intentionally a free cross-origin target.

### `docs/e2e/real-full-scenario.js`

End-to-end script that drives *real* provider turns via the bubble
input box. Pre-flights: `modelCfg()` must be present
(`docs/e2e/real-full-scenario.js:33-35`), the env vars are trimmed
in-place to defend against CRLF corruption of keys
(`docs/e2e/real-full-scenario.js:21-23`), a temp dir is created with the
bridge + assets + `vendor/` + `bn-assets/`, the bridge runs on a
random port 9100-9499, and a pre-seeded note titled "旅行清单" is posted
via `/api/notes` for the later S8/S9 lookups
(`docs/e2e/real-full-scenario.js:36-78`).

The "handshake" driver `askAndWait(text)` is the protocol-level
contract for a real round (`docs/e2e/real-full-scenario.js:93-112`):
wait for `generating===false` (because `send()` swallows messages
while a turn is in flight), fill the input, press Enter, and confirm
`bInput.value === ""` as the "send consumed the message" signal. If
the box does not clear in 10s the turn is re-attempted. Then wait for
`generating===true`, `generating===false`, and two consecutive stable
samples of `docToMarkdown()` plus `.b-msg.ai` count.

Nine scenarios S1-S9 exercise one user-facing operation each
(`docs/e2e/real-full-scenario.js:116-172`), then M1/M2 layer mode and
proactive-comment behaviour on top
(`docs/e2e/real-full-scenario.js:186-248`). The proactive-comment path
relies on `page.keyboard.type` with a 30 ms delay so `onTransaction`'s
`armPauseTimer` actually fires
(`docs/e2e/real-full-scenario.js:202-209`).

### `docs/e2e/real-markdown-coverage.js`

Companion to the scenario script: rather than exercising N user
prompts, it asks the real model to overwrite the note body verbatim
with `FULL_MD` (`docs/e2e/real-markdown-coverage.js:27-67, 122-124`),
then flattens `window.__alongsideBN.getDocument()` recursively
(`docs/e2e/real-markdown-coverage.js:127-145`) and asserts each format
F01-F22:

| # | Assertion | Line |
|---|---|---|
| F01 | Title matches | `docs/e2e/real-markdown-coverage.js:162` |
| F02/F03 | `##`/`###` → heading level 2/3 | `docs/e2e/real-markdown-coverage.js:163-166` |
| F04-F08 | bold/italic/strike/inline code/link render with their styles | `docs/e2e/real-markdown-coverage.js:167-176` |
| F09/F10 | `==x==` → yellow highlight, `==x=={green}` → green highlight | `docs/e2e/real-markdown-coverage.js:177-180` |
| F11/F12 | Unordered list, nested | `docs/e2e/real-markdown-coverage.js:181-184` |
| F13 | Numbered list | `docs/e2e/real-markdown-coverage.js:185-186` |
| F14/F15 | `- [ ]` / `- [x]` → checkListItem unchecked/checked | `docs/e2e/real-markdown-coverage.js:187-190` |
| F16 | `>` → quote | `docs/e2e/real-markdown-coverage.js:191-192` |
| F17/F17b | `> [!tip]` → callout; `[!tip]` marker does not leak | `docs/e2e/real-markdown-coverage.js:193-195` |
| F18 | `\| … \| … \|` table → table block | `docs/e2e/real-markdown-coverage.js:196-197` |
| F19 | ` ```mermaid ` fence → diagram block | `docs/e2e/real-markdown-coverage.js:198-199` |
| F20 | `【思维导图】` sentinel → mindmap block | `docs/e2e/real-markdown-coverage.js:200-201` |
| F22 | `---` → divider | `docs/e2e/real-markdown-coverage.js:202-203` |
| F21 | Protocol markers (`==`, `- [ ]`, `---`) not leaked into body text | `docs/e2e/real-markdown-coverage.js:204` |

The block-level `getDocument()` is treated as the source of truth
(the comment at the top of `docs/e2e/real-markdown-coverage.js:6`).
The flat dump is written to `/tmp/mdcov-doc.json` for offline
inspection (`docs/e2e/real-markdown-coverage.js:156-157`).

### `docs/e2e-lifecycle-ai.js`

Real-model E2E for the lifecycle phase-1 closed loop. Runs against an
isolated bridge (`fs.mkdtempSync`, random port 2090-2179, pinned
`e2e-life` token, `vendor/` copied —
`docs/e2e-lifecycle-ai.js:35-44`). Configuration is read from
`~/.config/alongside/test.env` (`ALONGSIDE_API_BASE`/`KEY`/`MODEL`)
or environment overrides (`docs/e2e-lifecycle-ai.js:11-26`). The
script instruments both `executeToolCall` (recording the model
tool-call sequence in `window.__lastTools`) and `fetch` for
`/api/note-revisions` (so it can verify what actually landed in the
ledger after the user accepts the proposal —
`docs/e2e-lifecycle-ai.js:49-104`).

The "handshake" `ask()` helper (`docs/e2e-lifecycle-ai.js:109-132`)
borrows the lesson from `docs/e2e/real-full-scenario.js`: while
`state.generating===true`, Enter is silently swallowed by `send()`, so
the helper waits for the bubble to become empty after pressing Enter
and resends if not. A successful round ends with two consecutive
identical `docToMarkdown()` and `.b-msg.ai` samples.

Three live rounds plus a ledger audit exercise the closed loop:

1. The user asks for an in-note edit
   (`docs/e2e-lifecycle-ai.js:142-158`); the script asserts the
   document changed *and* that `read_workspace` appeared in the tool
   sequence *before* `edit_workspace` (the v2 discipline). Setting
   `INLINE_SNAPSHOT=1` reverts the prompt to the v1 inline-snapshot
   form so the test can reproduce the regression the discipline
   prevents.
2. The user types a manual line (`docs/e2e-lifecycle-ai.js:164-167`)
   which the idle-merge logic should fold into a single `user`
   revision.
3. The user asks "what just happened in this note?" and the script
   asserts the model called `note_history` and its reply is grounded
   in the actual ledger rows (`docs/e2e-lifecycle-ai.js:170-179`).

The ledger audit (`docs/e2e-lifecycle-ai.js:181-214`) then proves the
agent revision is present, the user revision is present, the agent
revision's `turn_id` resolves to the original user request, the
`content_md` snapshot captures the post-edit body, and the v2
micro-state in the system prompt has all three properties: no full
document, a `修订 #N` marker, and an unread/freshness flag.

### `docs/audit-full-verify.js`

A real Firefox product audit (`docs/audit-full-verify.js`). It targets
`http://localhost:8787/alongside-notes.html` directly and assumes the
dev is already running `npm start` — the script does *not* spawn an
isolated bridge (`docs/audit-full-verify.js:1-10, 22-37`). Each item
records pass / fail + detail, and bugs collected with
`{现象, 复现步骤, 疑似根因}` (`docs/audit-full-verify.js:15-19`):

| # | Item | Line |
|---|---|---|
| 1 | Startup + seed: `pmView` present, doc first child is `title`, title matches seed, `pmHost` mounted, no `#editor` legacy element | `docs/audit-full-verify.js:39-62` |
| 2 | Edit persistence: dispatch writes via `saveAll` and survives reload | `docs/audit-full-verify.js:64-85` |
| 3 | `setEditorHTML` full replace: doc updated, `alongside-remote` meta does not trigger a pause comment | `docs/audit-full-verify.js:87-110` |
| 4 | Pause comment really fires: switch to `companion`, dispatch a >12-char paragraph containing "但是", expect a new `.b-msg` | `docs/audit-full-verify.js:112-141` |
| 5 | Nine-tool matrix: `set_title`, all 11 `edit_workspace` ops, `insert_image` positioning (anchor / text / tail), `search_notes` / `load_note` smoke | `docs/audit-full-verify.js:143-224` |
| 6 | User-visible interactions: Ctrl+click anchor on paragraph and title, toolbar bold button | `docs/audit-full-verify.js:226-295` |
| 7 | Undo link: `undoWorkspaceChange()` with `lastSnapshot=null` toasts "没有可撤销的修改" rather than throwing | `docs/audit-full-verify.js:297-312` |
| 8 | Delete entire document (including title) without `target is null` errors | `docs/audit-full-verify.js:314-341` |
| 9 | Zero `pageerror` events for the entire run | `docs/audit-full-verify.js:343-351` |

The exit semantics: `process.exitCode = 2` if any `bugs[]` entries were
recorded (`docs/audit-full-verify.js:357`); otherwise zero. Run with
`node docs/audit-full-verify.js` — useful before declaring a BN
upgrade safe.

### `docs/bughunt-*.js` and `docs/bughunt2-*.js` real-model audits

A family of one-off Playwright + real-model investigations run after
the bughunt waves of 2026-09. None of them is wired into `npm test` —
each one requires `ALONGSIDE_API_BASE`/`KEY`/`MODEL` (or a
`~/.config/alongside/test.env` file) and a running `npm start`. They
are organised by wave:

- **Wave 1 (`docs/bughunt-undo.js`, `docs/bughunt-title.js`,
  `docs/bughunt-restore.js`, `docs/bughunt-xss-perf.js`)** — undo/redo
  + AI-write race + `lastSnapshot` dead-button
  (`docs/bughunt-undo.js:1`); title boundaries (delete-to-empty /
  Enter / multi-line paste / extreme delete / merge into title —
  `docs/bughunt-title.js:1`); database recovery path + remote-meta
  undo conflict + programmatic write attribution
  (`docs/bughunt-restore.js:1`); XSS defence + special content +
  long-document performance + localStorage quota + dual-tab
  consistency (`docs/bughunt-xss-perf.js:1`).
- **Wave AI (`docs/bughunt-ai-1.js`, `docs/bughunt-ai-2.js`,
  `docs/bughunt-ai-5.js`, `docs/bughunt-ai-7.js`)** — static protocol
  audit + orphan `tool_calls` detection against the live DB
  (`docs/bughunt-ai-1.js:1`); `applyWorkspaceOps` fault tolerance +
  `docToMarkdown`/`mdToNoteHTML` round-trip in a stub DOM
  (`docs/bughunt-ai-2.js:1`); multi-tool chain (`new_note` +
  `set_title` + `edit_workspace` in one turn) + mid-flight tool
  failure recovery + memory 409 recovery + four-turn 200 verification
  (`docs/bughunt-ai-5.js:1`); `set_title` numeric-argument edge case
  + memory 409 recovery (`docs/bughunt-ai-7.js:1`).
- **Wave 2 (`docs/bughunt2-ai-1.js`, `docs/bughunt2-ai-2.js`,
  `docs/bughunt2-ai-3.js`, `docs/bughunt2-anchor-race.js`,
  `docs/bughunt2-cleanup.js`, `docs/bughunt2-undo-deep.js`,
  `docs/bughunt2-xss-perf.js`, `docs/bughunt2-xss2.js`)** — added
  coverage for directions 1/3/5/6/7 + regression retests
  (`docs/bughunt2-ai-1.js:1`); fake `[/block]`/`[block id=…]`
  injection in the snapshot + `insert_image` full chain + 409 retest
  (`docs/bughunt2-ai-2.js:1`); clean reproduction of T8b 409 + test
  data cleanup (`docs/bughunt2-ai-3.js:1`); anchor vs AI-delete race
  + anchor out-of-bounds tolerance + `toolNewNote` editor-seed /
  `NOTE_NAME` consistency (`docs/bughunt2-anchor-race.js:1`); delete
  notes created by the bughunt2 wave (`docs/bughunt2-cleanup.js:1`);
  undo timeline + `setEditorHTML` vs PM history + seed + debounce
  consistency + empty-markdown tolerance (`docs/bughunt2-undo-deep.js:1`);
  `escapeHTML` quote escaping audit + `docToHTML` attribute escape
  audit + render-layer neutralisation + 300-paragraph performance
  (`docs/bughunt2-xss-perf.js:1`); `inlineToHTML` quote-escape detail
  + `insert_image` no-mmx error path (`docs/bughunt2-xss2.js:1`).
- **Wave 5 (`docs/bughunt5-clean.js`, `docs/bughunt5-final.js`,
  `docs/bughunt5-wiki.js`)** — wiki / 双链 acceptance:
  wikilink rendering + backlink panel + backlink click navigation
  (`docs/bughunt5-clean.js:1, docs/bughunt5-final.js:1,
  docs/bughunt5-wiki.js:1`).

### `docs/pm-ops-test.js`

PM editor `edit_workspace` 11-op transaction mapping regression with
real Firefox (`docs/pm-ops-test.js:1-2`). Boots `npm start` (or a
running bridge on port 8787) and runs `applyWorkspaceOps` against an
in-memory editor on each of the 11 ops; the script predates the
isolated-bridge pattern and is retained for backward compatibility.

## Which scripts need a real provider

| Need real provider | Self-skip on missing config | Need Playwright + bridge |
|---|---|---|
| `docs/audit-full-verify.js` (relies on `localhost:8787` being up — manual `npm start`) | No (errors if bridge missing) | Yes (against running bridge) |
| `docs/e2e/real-full-scenario.js` | Yes (exits 2 if `modelCfg()` is null) | Yes |
| `docs/e2e/real-markdown-coverage.js` | Yes (exits 2 if `modelCfg()` is null) | Yes |
| `docs/e2e-lifecycle-ai.js` | Yes (throws if model config is missing) | Yes |
| `docs/bughunt-ai-*.js`, `docs/bughunt2-ai-*.js` | Yes (exit 1 if `modelCfg()` is null) | Yes (against `localhost:8787`) |
| `docs/bughunt-undo.js`, `docs/bughunt-title.js`, `docs/bughunt-restore.js`, `docs/bughunt-xss-perf.js`, `docs/bughunt2-anchor-race.js`, `docs/bughunt2-undo-deep.js`, `docs/bughunt2-xss-perf.js`, `docs/bughunt2-xss2.js`, `docs/bughunt5-*.js`, `docs/pm-ops-test.js` | Yes (require `npm start` running on 8787) | Yes (against `localhost:8787`) |
| T8/T9 inside `docs/regression-2026-09.js` | Yes (warns and skips) | Yes (isolated) |
| Everything else in `npm test` | n/a | Unit: no; regressions: yes (isolated) |

## Configuration summary

| Variable / file | Effect | Reference |
|---|---|---|
| `ALONGSIDE_TOKEN` | Override for the bridge auth token used by `_tb` | `docs/_tb.js:12-17` |
| `.alongside-token` (repo root) | Default token file (auto-written by bridge on first launch) | `docs/_tb.js:13-14` |
| `ALONGSIDE_TEST_MODEL` | JSON `{base,key,model}`; preferred over split vars | `docs/_tb.js:46-50` |
| `ALONGSIDE_API_BASE` / `ALONGSIDE_API_KEY` / `ALONGSIDE_MODEL` | Split form for real-model config | `docs/_tb.js:49-50` |
| `~/.config/alongside/test.env` | Persisted 0600 file with `export …=…` lines | `docs/_tb.js:35-43` |
| `ALONGSIDE_ALLOWED_ORIGINS` | Bridge CORS whitelist for page↔bridge split-origin | `README.md:74` |
| `ALONGSIDE_HOST` | Bridge bind address (e.g. `127.0.0.1`) | `README.md:69` |
| `ALONGSIDE_REAL_COMPANION=1` | Opt-in real-model companion run inside `test:companion` | `docs/regression-companion.js:135` |
| `INLINE_SNAPSHOT=1` | Revert the system prompt to v1 inline-snapshot form (for repro) | `docs/e2e-lifecycle-ai.js:142-158` |
| `PW_TEST_SCREENSHOT_NO_FONTS_READY=1` | Set by the dedicated UI suites so screenshot waits do not time out on remote-font cold start | `docs/regression-companion.js:12`, `docs/regression-chat-controls.js:11`, `docs/regression-reply-actions.js:7`, `docs/regression-companion-modes.js:7`, `docs/regression-history-ui.js:10`, `docs/regression-diagrams.js:7` |

## Browser-stability conventions (`README.md:186-191`)

These patterns recur across `docs/regression-*.js`, `docs/audit-full-verify.js`,
`docs/e2e/real-*.js` and the dedicated UI suites. They are the operational
contract; any deviation must reproduce the bug it caused and add a
comment in the file.

1. **Never use `networkidle` as a readiness signal** — the page holds
   long-lived SSE streams (real model + mock), auto-save beacons, and
   `beforeunload` flushes, so "network is idle" never settles. All
   recent scripts use `waitUntil: "commit"` for navigation
   (`docs/regression-companion.js:41`,
   `docs/regression-chat-controls.js:60`, `docs/regression-history-ui.js:33`,
   `docs/regression-diagrams.js:43`, etc.) followed by an explicit
   `waitForFunction(() => window.pmView)` and (where the script talks
   to the bridge directly) a `waitForFunction(() => !document.getElementById("tokModal"))`.
2. **Skip stale `beforeunload` listeners before mutating legacy
   `localStorage`** — the page installs a `beforeunload` save
   (`flushBeforeUnload`) that would overwrite a freshly injected
   legacy archive with the current state. Test setup that wants to
   simulate "a previous-version user with no v2 envelope" calls
   `window.removeEventListener("beforeunload", flushBeforeUnload)`
   *before* writing `alongside.note`/`alongside.current_note.v2`,
   e.g. `docs/regression-2026-09.js:208-210`.
3. **Tear down in `finally`** — every isolated-bridge script captures
   `child` + `browser` outside the `try`, then runs
   `await browser.close(); child.kill();` (or `child.kill('SIGTERM')`)
   in `finally`. Without this, a FATAL assertion leaves a firefox child
   holding the Node event loop open and the chain hangs for the full
   30-second outer-timeout (`docs/regression-audit-fixes.js:32, 708-714`).
4. **For reload-style tests, reuse the same page rather than
   `browser.newContext()`** — the reload preserves the same browser
   process and avoids re-arming the `beforeunload` listener that a
   fresh context would re-install.
6. **Edit-readiness gate** — scripts that touch BN must wait for
   `window.__alongsideBN && window.__alongsideBN.ready()` (BlockNote
   mounts in a React effect, so `pmView` is synchronous but document
   state is async — `docs/regression-2026-09.js:214`,
   `docs/regression-audit-fixes.js:107, 121`,
   `docs/e2e/real-full-scenario.js:73-74`,
   `docs/regression-tool-continuation.js`).
7. **Counts as gate** — the npm policy treats the full chain as the
   sole upgrade gate. With the unit suite (~85 checks), the basic
   regression (`regression-2026-09.js`, 25; T8/T9 self-skip without a
   real model), `regression-audit-fixes.js` (64 in chain / 59
   standalone), the seven-group `regression-ops-coverage.js` (62 in
   chain / 38 standalone), `regression-tool-continuation.js` (9),
   `regression-companion.js` (28), `regression-chat-controls.js` (20),
   `regression-reply-actions.js` (34), `regression-companion-modes.js`
   (42), `regression-history-api.js` (16) plus the dedicated UI
   suites `regression-history-ui.js` and `regression-diagrams.js`, the
   default gate totals **~385 assertions** (`README.md:33`) and grows
   when scripts opt into the optional real-model paths. Each script
   exits non-zero on any failed assertion, which is what makes the
   chain a release gate.
