---
type: "Reference"
title: "Test Suite"
openwiki_generated: true
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-c108af1bce6fc929e9a5369e
    resource: repo://docs/_tb.js
  - id: openwiki-source-cbb6b9cd8e2ad5ecaaea0cde
    resource: repo://docs/audit-full-verify.js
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
  - id: openwiki-source-f15a421f70f93c82d1686480
    resource: repo://docs/regression-ops-coverage.js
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
  - id: openwiki-source-50c2bfd3468918f5fb2a3873
    resource: repo://test/md-import.test.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---


# Test Suite

The repository runs its product code against a layered test surface: pure-unit
Node tests, real-browser Playwright regressions against an isolated bridge, a
full nine-step product audit, and a small e2e package that drives either a
programmable mock model or a real provider. Together they are the safety net
referenced by `npm test` (see `package.json:12`).

This page is an evidence index into that surface. Each entry below points to
the seed file, names the entrypoint(s), and records the configuration knobs
the runner must set. It does not re-inventory the production modules under
test; those live in `src/bn/` and are documented under
`/openwiki/concepts/ai-block-protocol.md` and
`/openwiki/concepts/markdown-roundtrip.md`.

## npm scripts

`package.json` defines the four scripts that gate changes
(`package.json:11-14`):

```
"test:unit":  "node --test test/*.test.js"
"test:audit": "node docs/regression-audit-fixes.js"
"test:ops":   "node docs/regression-ops-coverage.js"
"test":       "npm run build && npm run test:unit && node docs/regression-2026-09.js && npm run test:audit && npm run test:ops"
```

`npm test` therefore runs the full chain (build → 68 unit assertions →
22-step `regression-2026-09.js` → 59 audit-fix assertions → 38 ops-coverage
assertions, totalling ~187 checks). Real-model scenarios are *not* part of
`npm test`; they are manual because they require a live provider.

## Unit tests (`test/*.test.js`)

All four files run with `node --test` and have no Playwright, no bridge, and
no model dependency.

### `test/advanced-blocks.test.js`

Five tests on the extended BlockNote schema exported by
`src/bn/advanced-blocks.js`:

1. **Schema validation** — `validate16BlockTypes(alongsideSchema)` must
   return `valid:true`, `total:16`, `missing:[]`, with the type list equal
   to `ALL_16_BLOCK_TYPES` (`test/advanced-blocks.test.js:13-19`).
2. **Block creation and manipulation** — instantiate
   `BlockNoteEditor.create({ schema: alongsideSchema })` and insert the
   nine representative shapes (paragraph, heading, quote, checkListItem,
   toggleListItem, codeBlock, divider, diagram, mindmap); assert each is
   present, the diagram preserves `graph LR`, the mindmap keeps the title
   prop (`test/advanced-blocks.test.js:21-58`).
3. **Mermaid SVG renderer** — `renderMermaidSVG('flowchart TD\nStart -->
   Stop', 'test-diagram-1')` must return a string containing `<svg` and
   "Mermaid Diagram" (`test/advanced-blocks.test.js:60-66`).
4. **Slash menu extended items** — `getAlongsideSlashMenuItems(editor)`
   must return ≥ 25 items including "Diagram 图表" and "Mindmap 思维导图"
   (`test/advanced-blocks.test.js:68-78`).
5. **Rich inline styles** — a paragraph with three inline items (bold,
   coloured background, link) must survive the editor round-trip with
   `styles.bold`, `styles.textColor='blue'`, and `type='link'`
   (`test/advanced-blocks.test.js:80-98`).

### `test/ai-protocol.test.js`

The largest unit file (811 lines). It exercises the protocol engine exported
by `src/bn/ai-protocol.js`. The headings in the file name the seven
sections (`test/ai-protocol.test.js:1-10`):

| Section | Coverage | Line |
|---|---|---|
| 1 | Mindmap semantic ops (`mindmap_add_node`, `mindmap_update_node`, `mindmap_delete_node`, `mindmap_move_node`) + layout-invariant that AI edits never destroy human `layoutOverrides` | `test/ai-protocol.test.js:65-263` |
| 2 | Flowchart semantic ops, Mermaid/DOT converters, `flowchartToLayout` preserving manual `layoutOverrides`, ECharts converter | `test/ai-protocol.test.js:268-408` |
| 3 | Built-in block registry plus runtime `registerBlock`/`unregisterBlock` + AI capability filtering (`creatable`/`editable`) | `test/ai-protocol.test.js:413-452` |
| 4 | `toAIContext` prunes `runtimeState`, `layoutOverrides`, `viewport`, `style`, `canvasRef`; `documentToAIContext` mixes paragraph/heading/todo/flowchart cleanly | `test/ai-protocol.test.js:457-539` |
| 5 | `checkAndIncrementVersion` + `VersionConflictError`; `AIProtocolEngine.executeTransaction` rejects stale `expectedVersion` without corrupting the live doc | `test/ai-protocol.test.js:544-611` |
| 6 | `proposeTransaction` stages large edits and produces a diff preview (live doc untouched), `commit` records the transaction log, `undoLastAI` rolls back block + version atomically | `test/ai-protocol.test.js:616-716` |
| 7 | Deep hierarchy cycle prevention (4 levels), proposed dry-run failure leaves staging empty and live doc intact | `test/ai-protocol.test.js:721-781` |

A 2026-09 audit-fix footer (`test/ai-protocol.test.js:783-811`) adds two
checks for the cyclic-graph regression: `flowchartToLayout` on a graph with
`a→b→a` must terminate with `c` correctly placed at layer 2, and a pure
2-node cycle must terminate without looping forever.

### `test/ai-protocol-projection.test.js`

Pure-function projection layer used by the island's protocol tool face
(`get_blocks`/`insert_block`/`update_block`/`transform_block`)
(`test/ai-protocol-projection.test.js:1-12`). Eleven cases cover:

- `bnBlockToProto` for heading, checkListItem (boolean coerce), diagram
  (engine+source), table (string 2-D array), nested children recursion,
  `includeData=false` (`test/ai-protocol-projection.test.js:13-56`).
- `protoBlockToBN` for keepId identity preservation, unknown-type downgrade
  to paragraph, divider (`test/ai-protocol-projection.test.js:58-70`, `test
  /ai-protocol-projection.test.js:113-115`).
- `applyProtoPatch` deep-path syntax (`"data.text"`, `"data.level"`,
  `"props.extra"`, top-level) (`test/ai-protocol-projection.test.js:72-84`).
- Round-trips: a `diagram` block survives BN→proto→BN content-equivalent
  (`test/ai-protocol-projection.test.js:86-92`); a `table` round-trip
  restores `tableContent`/`tableRow`/`tableCell` with all rows
  (the regression for `update_block` data loss — `test/ai-protocol-projection.test.js:94-111`).
- Table fault tolerance for non-array `rows` (`test/ai-protocol-projection.test.js:117-121`).

### `test/md-import.test.js`

Markdown import parser (`src/bn/md-import.js`). The file header records the
motivation: the module previously relied entirely on E2E black-box checks
and once shipped a P1 table-eats-body defect
(`test/md-import.test.js:1-3`). Eighteen cases cover:

- **Escapes** — `escT` covers all five dangerous chars; `inlineMD` does not
  emit raw `<script>`; `==重点=={blue}` produces `mark.hl-blue`
  (`test/md-import.test.js:9-21`).
- **Link protocol whitelist** — `https://example.com` is rendered as an
  anchor; `javascript:alert(1)` is downgraded to literal text "点我
  （javascript:…"  (`test/md-import.test.js:23-28`).
- **Heading hierarchy** — `#`/`###`/`#####` map to `p.h`/`p.h2`/`p.h4`;
  bare `#` lines do not leak as paragraph text
  (`test/md-import.test.js:31-38`).
- **Table tolerance** — escaped `\|` in header, blank-line-between-rows is
  not torn apart, empty header auto-names `列1/列2` with placeholder data
  cells, lone `|` line preserved as a paragraph
  (`test/md-import.test.js:40-53`).
- **Checklist** — `- [ ]` and `- [x]` produce `todo-row` and `todo-row done`
  (`test/md-import.test.js:55-59`).
- **Blockquote** — multi-paragraph merging does not swallow trailing
  paragraph (`test/md-import.test.js:61-65`).
- **Callout** — `[!tip]`/`[!warn]`/`[!note]` mark is stripped, lazy
  continuation lines kept (`test/md-import.test.js:67-72`).
- **Component injection guard** — `[!ALONGSIDE]` label escapes attacker HTML
  (`<img src=x onerror=alert(1)>` → `&lt;img`) and trailing paragraphs are
  not eaten (the historical P1 — `test/md-import.test.js:74-81`).
- **Image source whitelist** — `/images/img-1.png` is rendered; `javascript:`
  scheme yields no `<img` tag (`test/md-import.test.js:83-87`).
- **Mermaid / mindmap sentinels** — `\`\`\`mermaid` fence becomes a
  `<pre class="alongside-mermaid">` with `>` escaped; the
  `【思维导图（缩进即层级）】` sentinel becomes a `<pre class="alongside-mindmap">`
  (`test/md-import.test.js:89-97`).
- **Version comment** — the `<!-- alongside-notes v1 -->` header is
  dropped and not leaked as body text (`test/md-import.test.js:99-102`).
- **Safe vs plain** — `mdToNoteHTMLSafe("字面量\\n不换行")` keeps the
  literal `\n`; the plain version swallows it
  (`test/md-import.test.js:106-109`).
- **`artWrap`** — emits `class="art todo"` with an `art-del` button and
  closes the wrapping `<div>` (`test/md-import.test.js:112-117`).

## Regression scripts (`docs/regression-*.js`)

All three Playwright scripts share the same isolation pattern
(documented in their own headers):

1. `fs.mkdtempSync(path.join(os.tmpdir(), "alongside-…-"))` creates a fresh
   directory and copies the bridge, the HTML shell, the PM build, the MD
   build, the CSS, and the `vendor/` directory into it.
2. `spawn(process.execPath, [..., String(randomPort)])` starts the bridge
   on a port in a band (8900-8990 for the two `regression-*.js` files,
   22300-22499 / 22600-22799 for `regression-audit-fixes.js`).
3. The script reads the freshly auto-generated `.alongside-token` from the
   temp dir and hands it to `__tb(page, TOKEN)` so the page boots without
   the login modal.
4. After all assertions, `child.kill('SIGTERM')` and
   `fs.rmSync(tmp, {recursive:true,force:true})` destroy the world; real
   port 8787 and the real `alongside.db` are never touched.

### `docs/regression-2026-09.js`

22 assertions covering fixes in the 2026-09 wave. T-grouped
(`docs/regression-2026-09.js:6-15`):

| Group | Line | Assertion (selected) |
|---|---|---|
| T1a | `docs/regression-2026-09.js:54-62` | Unauthenticated `fetch('/api/session')` → 401 |
| T1b | `docs/regression-2026-09.js:72-73` | Token-injected editor boots with no login modal |
| T1c | `docs/regression-2026-09.js:74-75` | `apiFetch('/api/session')` returns 200 |
| T1d-0..6 | `docs/regression-2026-09.js:78-98` | Note delete chain (`DELETE /api/notes`, 404 on missing, compat route `POST /api/notes/delete`, cross-user block) |
| T1e | `docs/regression-2026-09.js:101-109` | Local `vendor/mermaid.js` is reachable (no CDN dependency) |
| T2a/T2b | `docs/regression-2026-09.js:111-119` | `esc` and `escT` quote-escape correctness |
| T3a-e | `docs/regression-2026-09.js:121-147` | Table round-trip with `\|`, no-tail-`|`, lone-`|`, docToMarkdown escape, full re-import |
| T4 | `docs/regression-2026-09.js:149-162` | `<blockquote>` with two paragraphs survives both HTML and Markdown export |
| T5 | `docs/regression-2026-09.js:164-179` | `fetchHistory` drops an orphan `tool_calls` assistant message and reorders a "user-interrupt" message correctly |
| T6 | `docs/regression-2026-09.js:181-193` | A legacy archive without the v2 envelope is not silently swapped for the SEED note |
| T7 | `docs/regression-2026-09.js:195-205` | Body text ending in `HH:MM` is not truncated when the time chip is stripped |
| T8/T9 | `docs/regression-2026-09.js:207-241` | (only when real model config is present) streaming `<think>` strip + `new_note` UID coherence between screen / system prompt / DB |

T8/T9 self-skip with a warning when `__tb.modelCfg()` returns null
(`docs/regression-2026-09.js:67`).

### `docs/regression-ops-coverage.js`

Targets the AI's per-block tool surface. The script's stated goal
(`docs/regression-ops-coverage.js:1-12`) is "every note operation a user
could ask an agent for must actually succeed". 38 checks organised A-D:

- **A — 11 atomic ops** (A1-A14) — `insert_after`, `insert_before`,
  `prepend`, `append`, `replace`, `replace_range`, `replace_text` (three
  variants including `##` prefix tolerance and empty-string delete),
  `delete`, `move_after`, `move_before`, `replace_all`, `set_title`.
  Every assertion reads the BN document back through `getDocument()`
  (`docs/regression-ops-coverage.js:79-146`).
- **B — structured content** (B1-B11) — standard table, missing-separator
  table auto-fill, blank-line-between-rows tolerance, checkListItem with
  done state, two mindmap vocabularies (`【缩进即层级】` and
  `[!ALONGSIDE]`) auto-translated to mermaid, native mermaid fence
  pass-through, `[!tip]` callout, ordered/unordered/nested lists, image
  markdown → `image` block, inline format triple
  (`docs/regression-ops-coverage.js:148-209`).
- **C — error recovery** (C1-C8) — bad `target_id` error message includes
  the current 12-block index; retrying with the embedded id succeeds;
  ambiguous `replace_text` reports the hit count; retrying with disambiguating
  context succeeds; a batch with a failing second op rolls back atomically;
  empty markdown is rejected; unknown op names list supported ones;
  neighbour ids survive a multi-block chain
  (`docs/regression-ops-coverage.js:211-265`).
- **D — chained real scenarios** (D1-D5) — convert a paragraph to a table,
  append a checklist, change the title, replace_all for a section
  restructure, verify `docToMarkdown` round-trip, and exercise the
  `undoWorkspaceChange()` rollback that the agent relies on
  (`docs/regression-ops-coverage.js:267-297`).

The seed wrapper installs a `window.__ops` helper that exercises the same
`executeToolCall` path the model uses (`docs/regression-ops-coverage.js:55-76`).

### `docs/regression-audit-fixes.js`

The largest regression file (709 lines, 59 assertions). The header
describes it as the "audit fix isolation regression"
(`docs/regression-audit-fixes.js:1-3`). It pairs an isolated bridge with
an in-process fake SSE server that returns `尾包` (eof), `<think>推理到一半`
(length), or hanging chunks via URL-routed suffixes
(`docs/regression-audit-fixes.js:34-48`).

Subject areas (selected; not exhaustive):

| Subject | Line |
|---|---|
| Static-file + CORS hardening (token/db returns 404, no wildcard ACAO) | `docs/regression-audit-fixes.js:54-58` |
| Cross-user log isolation; negative `limit` does not bypass | `docs/regression-audit-fixes.js:63-65` |
| Note CAS rejection of stale or absent `expected_version` | `docs/regression-audit-fixes.js:77-86` |
| Rename ≠ copy (old title returns 404) | `docs/regression-audit-fixes.js:83-85` |
| Same-title same-content produces distinct `note_uid`s; title lookup returns 409 rather than silently picking one | `docs/regression-audit-fixes.js:88-93` |
| Mismatch between server identity and local draft does not bind them together | `docs/regression-audit-fixes.js:95-110` |
| Legacy-art → BN round-trip preserves body after the component | `docs/regression-audit-fixes.js:135-218` |
| `prepend` keeps the original title and does not duplicate it | `docs/regression-audit-fixes.js:219` |
| `replace_text` empty-string delete | `docs/regression-audit-fixes.js:220` |
| Coloured highlight does not throw | `docs/regression-audit-fixes.js:221` |
| Old table HTML attributes (e.g. `onclick=…`) are sanitised by `tryParseHTMLToBlocks` | `docs/regression-audit-fixes.js:222` |
| Cross-document undo does not bleed (setEditorHTML hard-remounts the undo stack) | `docs/regression-audit-fixes.js:223` |
| Save queue serialises same-tab saves and the latest version reaches DB | `docs/regression-audit-fixes.js:225-241` |
| `new_note` continuation rebuilds system prompt with the visible UID/title | `docs/regression-audit-fixes.js:243-254` |
| `load_note` switches UID exactly (and refreshes continuation), atomic on parse failure | `docs/regression-audit-fixes.js:256-276` |
| `save_note` cannot rewrite the visible title from model arguments | `docs/regression-audit-fixes.js:278-284` |
| Save CAS conflict becomes a tool failure, not a silent success | `docs/regression-audit-fixes.js:286-294` |
| In-flight save does not send a stale beacon on `beforeunload` | `docs/regression-audit-fixes.js:296-308` |
| Focus mode toggle dims non-cursor blocks via PM decoration | `docs/regression-audit-fixes.js:310-334` |
| Anchor Ctrl+click toggle semantics + `pmCalcImageAnchor` paths | `docs/regression-audit-fixes.js:336-389` |
| Native checkListItem behaviour (Enter split, Backspace promote, agent replace identity) | `docs/regression-audit-fixes.js:391-559` |
| Mindmap Tab/Shift+Tab nesting | `docs/regression-audit-fixes.js:561-591` |
| Trailing-paragraph focus when last block is a list/image | `docs/regression-audit-fixes.js:593-608` |
| Table tolerance (blank-separator empty / with-data / wrapped / header-only) | `docs/regression-audit-fixes.js:610-632` |
| SSE eof / `finish=length` / half-open stream idle timeout | `docs/regression-audit-fixes.js:634-647` |
| `file://` mode still launches the PM editor | `docs/regression-audit-fixes.js:648-652` |
| HTML export: exactly one `note-title` (even when inline-bold) and a fallback when title is empty | `docs/regression-audit-fixes.js:653-671` |
| Legacy-schema migration: duplicate/missing UID rows are renumbered but never deleted | `docs/regression-audit-fixes.js:674-699` |

A `browserRef` is captured before `firefox.launch` so the `finally` block
can still close the browser on a FATAL path
(`docs/regression-audit-fixes.js:32, 705-709`) — the comment notes that a
stranded firefox child would otherwise keep the Node event loop alive and
turn a failing run into an infinite hang.

### `docs/audit-full-verify.js`

A real Firefox product audit (357 lines, 9 items). It targets
`http://localhost:8787/alongside-notes.html` directly and assumes the dev
is already running `npm start` — the script does *not* spawn an isolated
bridge (`docs/audit-full-verify.js:1-10, 22-37`). Each item records pass /
fail + detail, and bugs collected with `{现象, 复现步骤, 疑似根因}`
(`docs/audit-full-verify.js:15-19`):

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
`node docs/audit-full-verify.js` — useful before declaring a BN upgrade
safe.

## E2E package (`docs/e2e/`)

Three files plus the orchestrator. None of them are wired into `npm test`.

### `docs/_tb.js`

The shared bridge base for every Playwright script (`docs/_tb.js:1-7`):

- **Token injection** — `__tb(page, token)` reads from `process.env.ALONGSIDE_TOKEN`
  if set, otherwise from the repo-root `.alongside-token` (the file the
  bridge writes on first launch), otherwise throws. It `addInitScript`s
  both `localStorage.alongside_bridge_token` and a `window.fetch` patch
  that adds `X-Alongside-Token` to *same-origin* requests only
  (`docs/_tb.js:11-29`). The comment notes the asymmetry: external model
  calls need their own headers (e.g. `Authorization`), and patching those
  would trigger CORS preflight and be rejected.
- **Real-model config** — `modelCfg()` first looks for
  `ALONGSIDE_TEST_MODEL` (a JSON string `{"base","key","model"}`), then
  falls back to `ALONGSIDE_API_BASE` + `ALONGSIDE_API_KEY` +
  `ALONGSIDE_MODEL`, then reads `~/.config/alongside/test.env` (a
  0600 file of `export …=…` lines). The persisted form is documented
  alongside (`docs/_tb.js:30-51`).
- **`applyCfg`** — writes the resolved cfg to `localStorage.alongside.cfg`
  so the page's `useRealAPI()` returns true.
- **`waitSettled`** — waits for `window.pmView` and the absence of the
  token modal, then samples `workspaceHTML()` three times to confirm the
  boot restore / conflict resolution flow has finished
  (`docs/_tb.js:59-71`). The header of this function explains why it
  exists: older scripts that hit the page immediately after `goto` race
  against `restoreHistory`.

### `docs/e2e/mock-model.js`

A 60-line programmable SSE model. It listens on a configurable port
(default 22777), reads `body.messages`, finds the most recent user
message, and matches against a `PAYLOADS` dictionary keyed on user text
(`清单`/`表格`/`导图`/`提示块`/`故事`/`图片`)
(`docs/e2e/mock-model.js:1-17`). On a hit it extracts the active block id
from the system prompt (`[block id="…"]`) and emits a `tool_calls` SSE
chunk pointing at `edit_workspace` with the matching markdown payload
(`docs/e2e/mock-model.js:38-49`). On a miss it streams plain text reply
characters one-by-one (`docs/e2e/mock-model.js:50-55`). The header notes
this is "aligned with the real agent: read the block id from the system
prompt snapshot, locate insertion with `insert_after`".

### `docs/e2e/env.sh`

Single-purpose Bash orchestrator: copies the bridge assets into a temp
dir, writes a fresh token, launches both `alongside-bridge.js` and
`mock-model.js` on random ports, polls for readiness, and prints a
single `OK URL=… MODEL_PORT=… TOKEN=… TMP=… BRIDGE_PID=… MODEL_PID=…` line
(`docs/e2e/env.sh:1-17`). Downstream `agent-browser` steps read this line
to wire up. CORS headers are permissive (`Access-Control-Allow-Origin`
echoes the request `Origin`) because the mock is intentionally a free
cross-origin target.

### `docs/e2e/real-full-scenario.js`

End-to-end script that drives *real* provider turns via the bubble input
box. Pre-flights: `modelCfg()` must be present (`docs/e2e/real-full-scenario.js:33-35`),
the env vars are trimmed in-place to defend against CRLF corruption of
keys (`docs/e2e/real-full-scenario.js:21-23`), a temp dir is created
with the bridge + assets + `vendor/` + `bn-assets/`, the bridge runs on
a random port 9100-9499, and a pre-seeded note titled "旅行清单" is
posted via `/api/notes` for the later S8/S9 lookups
(`docs/e2e/real-full-scenario.js:36-78`).

The "handshake" driver `askAndWait(text)` is the protocol-level contract
for a real round (`docs/e2e/real-full-scenario.js:93-112`): wait for
`generating===false` (because `send()` swallows messages while a turn is
in flight), fill the input, press Enter, and confirm `bInput.value === ""`
as the "send consumed the message" signal. If the box does not clear in
10s the turn is re-attempted. Then wait for `generating===true`,
`generating===false`, and two consecutive stable samples of
`docToMarkdown()` plus `.b-msg.ai` count.

Nine scenarios S1-S9 exercise one user-facing operation each
(`docs/e2e/real-full-scenario.js:116-172`), then M1/M2 layer mode and
proactive-comment behaviour on top
(`docs/e2e/real-full-scenario.js:186-248`). The proactive-comment path
relies on `page.keyboard.type` with a 30 ms delay so `onTransaction`'s
`armPauseTimer` actually fires (see `docs/e2e/real-full-scenario.js:202-209`).

### `docs/e2e/real-markdown-coverage.js`

Companion to the scenario script: rather than exercising N user prompts,
it asks the real model to overwrite the note body verbatim with
`FULL_MD` (`docs/e2e/real-markdown-coverage.js:27-67, 122-124`), then
flattens `window.__alongsideBN.getDocument()` recursively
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
| F18 | `| … | … |` table → table block | `docs/e2e/real-markdown-coverage.js:196-197` |
| F19 | ` ```mermaid ` fence → diagram block | `docs/e2e/real-markdown-coverage.js:198-199` |
| F20 | `【思维导图】` sentinel → mindmap block | `docs/e2e/real-markdown-coverage.js:200-201` |
| F22 | `---` → divider | `docs/e2e/real-markdown-coverage.js:202-203` |
| F21 | Protocol markers (`==`, `- [ ]`, `---`) not leaked into body text | `docs/e2e/real-markdown-coverage.js:204` |

The block-level `getDocument()` is treated as the source of truth
(the comment at the top of `docs/e2e/real-markdown-coverage.js:6`).
The flat dump is written to `/tmp/mdcov-doc.json` for offline inspection
(`docs/e2e/real-markdown-coverage.js:156-157`).

## Which tests need a real provider

| Need real provider | Self-skip on missing config | Need Playwright + bridge |
|---|---|---|
| `docs/audit-full-verify.js` (relies on `localhost:8787` being up — manual `npm start`) | No (errors if bridge missing) | Yes |
| `docs/e2e/real-full-scenario.js` | Yes (exits 2 if `modelCfg()` is null) | Yes |
| `docs/e2e/real-markdown-coverage.js` | Yes (exits 2 if `modelCfg()` is null) | Yes |
| T8/T9 inside `docs/regression-2026-09.js` | Yes (warns and skips) | Yes |
| Everything else | n/a | Unit: no; regressions: yes (isolated) |

## Configuration summary

| Variable / file | Effect | Reference |
|---|---|---|
| `ALONGSIDE_TOKEN` | Override for the bridge auth token used by `_tb` | `docs/_tb.js:12-17` |
| `.alongside-token` (repo root) | Default token file (auto-written by bridge on first launch) | `docs/_tb.js:13-14` |
| `ALONGSIDE_TEST_MODEL` | JSON `{base,key,model}`; preferred over split vars | `docs/_tb.js:46-48` |
| `ALONGSIDE_API_BASE` / `ALONGSIDE_API_KEY` / `ALONGSIDE_MODEL` | Split form for real-model config | `docs/_tb.js:49-50` |
| `~/.config/alongside/test.env` | Persisted 0600 file with `export …=…` lines | `docs/_tb.js:35-43` |
| `ALONGSIDE_ALLOWED_ORIGINS` | Bridge CORS whitelist for page↔bridge split-origin | `README.md:59` |
| `ALONGSIDE_HOST` | Bridge bind address (e.g. `127.0.0.1`) | `README.md:54` |

## Conventions every Playwright script follows

These patterns recur across `docs/regression-*.js`, `docs/audit-full-verify.js`,
and `docs/e2e/real-*.js`. They are the operational contract:

1. **Isolation** — every regression spawns a fresh temp directory, copies
   bridge + HTML + build + CSS + `vendor/`, picks a random port, and
   tears it all down in `finally`. The real port 8787 and the real
   `alongside.db` are never touched
   (`docs/regression-2026-09.js:36-50`,
   `docs/regression-ops-coverage.js:34-44`,
   `docs/regression-audit-fixes.js:11-21`,
   `docs/e2e/real-full-scenario.js:37-67`).
2. **Token bootstrap** — `__tb(page, TOKEN)` is called *before* `page.goto`,
   so `apiFetch` and any direct `window.fetch` to the bridge carry the
   token header and the login modal never appears
   (`docs/_tb.js:18-29`, used in every regression above).
3. **Real-model opt-in** — `__tb.applyCfg(page)` writes the cfg to
   `localStorage.alongside.cfg` and is only called by scripts that need
   a real provider; all other scripts omit it so the page falls back to
   the SSE mock.
4. **Editor-readiness gate** — scripts that touch BN must wait for
   `window.__alongsideBN && window.__alongsideBN.ready()` (BlockNote
   mounts in a React effect, so `pmView` is synchronous but document
   state is async — `docs/regression-2026-09.js:189-191`,
   `docs/e2e/real-full-scenario.js:73-74`).
5. **`finally` close** — `browser.close()` and `child.kill()` sit in
   `finally` (or after the work) so a failing assertion does not leave
   firefox holding the Node loop open. The FATAL-path `browserRef`
   workaround is described in `docs/regression-audit-fixes.js:32, 705-709`.
6. **Counts as gate** — the npm policy is "`npm test` 全链 187 项为升级
   唯一门禁" (`README.md:24`); all four scripts in `npm test` exit
   non-zero on any failed assertion, which is what makes the chain a
   release gate.
