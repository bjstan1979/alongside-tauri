---
type: testing
title: Historical Audit, Code Review & Bug Hunt Archive
description: Evidence index for the fixed-defect trail (docs/code-audit-current.md, docs/code-review-2026-09.md), the repair-acceptance ledger that records which fixes are wired into regressions (docs/repair-acceptance-current.md), and the frozen one-shot bug-hunt scripts under docs/archive/ that depend on removed APIs and must not be run against current code.
tags: [audit, code-review, repair-acceptance, archived-scripts, bughunt, evidence-index, historical-context]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-84e13b75768fa555152fc456
    resource: repo://docs/archive/audit-inline-debug.js
  - id: openwiki-source-6cdce0e78f3fd5b4ceb4ada6
    resource: repo://docs/archive/audit-verify.js
  - id: openwiki-source-8c19657a76b538d0098bc2e2
    resource: repo://docs/archive/bughunt-ai-3.js
  - id: openwiki-source-738da4db77f3195a6a476c5d
    resource: repo://docs/archive/pm-anchor-test.js
  - id: openwiki-source-89e6dcf846b9858ddc1c2621
    resource: repo://docs/code-audit-current.md
  - id: openwiki-source-32a123c235b28414a8737c6a
    resource: repo://docs/code-review-2026-09.md
  - id: openwiki-source-196170e31ff8ec60a116165b
    resource: repo://docs/README.md
  - id: openwiki-source-20ee389e00599480074c5db4
    resource: repo://docs/repair-acceptance-current.md
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Historical Audit, Code Review & Bug Hunt Archive

The repository keeps three sources of historical evidence about defects that
have been found and fixed, plus a directory of one-shot debugging scripts that
were preserved as regression raw material but are no longer runnable against
the current product. This page is an evidence index into those four artifacts:

- `docs/code-audit-current.md` — the post-fix audit snapshot; each P0/P1/P2
  finding records the original symptom, location, root cause, reproduction,
  impact, and the fix that closes it.
- `docs/code-review-2026-09.md` — the same-day comprehensive review that
  bundled the audit with a separate `H1`-`H4`/`M1`-`M10`/low-severity list and
  a five-batch fix log that was committed in `5917bd1` and `84b9388`.
- `docs/repair-acceptance-current.md` — the ledger of which fixes are wired
  into the regression suite and what the isolation tests proved end-to-end.
- `docs/archive/` — 35 frozen one-shot scripts whose assumptions about the
  editor, the bridge, and the page DOM no longer hold.

Together they form the audit trail that any future audit reviewer needs in
order to (a) understand what was already found and fixed, (b) verify which
fixes have automated coverage, and (c) avoid re-running scripts that depend
on removed APIs.

## What `docs/code-audit-current.md` records

The post-fix audit snapshot covers `alongside-bridge.js`,
`alongside-notes.html`, `src/pm/editor.js`, the build artifacts, the test
scripts, and the repository configuration
(`docs/code-audit-current.md` lines 5-9). It labels findings as P0
("directly exploitable"), P1 ("high"), and P2 ("medium"), and explicitly
states that every reproducible defect listed has been repaired in the same
round, with the originals kept below as traceable provenance
(`docs/code-audit-current.md` lines 1-3).

The two P0 items are the security chain. **Item 1** establishes that the
static server exposed the entire repository root, that the bridge listened
on `0.0.0.0`, and that CORS reflected any HTTP(S) Origin; it cites the
specific routes (`alongside-bridge.js:238-250, 517-536`) and the
reproduction that a tokenless request to `/.alongside-token` and
`/alongside.db` returns `200` and a malicious Origin reads the body
(`docs/code-audit-current.md` lines 13-19). **Item 2** establishes that
`owner` was not a reserved user name, that `authUser()` returned a name
string, and that `USER === "owner"` gated admin actions; a second user
named `owner` therefore received a second admin token
(`docs/code-audit-current.md` lines 21-27). Both fixes are described in
the same paragraphs.

The P1 items cover data-loss and cross-document pathologies:
table-component Markdown round-trip swallowing the paragraphs that follow
the component (`docs/code-audit-current.md` lines 31-37), local AI editing
using the full-document converter (`docs/code-audit-current.md` lines
39-45), cross-document undo (`docs/code-audit-current.md` lines 47-53),
silent save failure followed by destructive navigation
(`docs/code-audit-current.md` lines 55-60), legacy `content_html` /
localStorage tables reanimating as persistent XSS
(`docs/code-audit-current.md` lines 62-68), and unisolated multi-user
logs (`docs/code-audit-current.md` lines 70-76). Three further P1 items
cover smaller UI defects: color-highlight always throwing on non-empty
selection because `Node.nodesBetween()` returns `void`
(`docs/code-audit-current.md` lines 78-83), the README's double-click
HTML mode pointing at an absolute path
(`docs/code-audit-current.md` lines 85-90), the ProseMirror CSS bundle
building successfully but never being referenced
(`docs/code-audit-current.md` lines 92-97), and a stream that locks the
UI after the response header arrives
(`docs/code-audit-current.md` lines 99-104).

The P2 list (`docs/code-audit-current.md` lines 106-118) and the
performance/engineering tail (`docs/code-audit-current.md` lines 120-128)
are the lower-priority tail. The "验证结果" block records what was
actually executed — `npm run build`, `docs/regression-2026-09.js` 16/16,
`node --check` on both bundles, and the explicit list of extra isolation
tests that reproduced each P0/P1 (`docs/code-audit-current.md` lines
130-136). The recommended fix order (`docs/code-audit-current.md` lines
138-144) is the audit's own ordering; the actual ship order differs and
is recorded in the acceptance ledger.

## What `docs/code-review-2026-09.md` records

The same-day comprehensive review covers the same files at slightly
different line counts (`alongside-notes.html` 3324 lines,
`alongside-bridge.js` 415 lines, `src/pm/editor.js` 901 lines,
`docs/code-review-2026-09.md` lines 1-4). Its four H-class bugs are
**H1**: a missing comma in the `messages` schema (`status TEXT`
followed by `created_at` with no separator), reproducible in memory SQLite
as `default value of column [status] is not constant` on a fresh
database (`docs/code-review-2026-09.md` lines 10-13); **H2**: the `esc`
and `escT` helpers both failing to escape `"` and `'`, which lets a
backlink title such as `x" onmouseover="alert(1)` escape via
`data-target="' + esc(t) + '"` and lets a Markdown image URL such as
`http://a"onerror="alert(1)` survive protocol whitelisting into an
`<img src=…>` tag (`docs/code-review-2026-09.md` lines 15-19); **H3**:
the `pmCalcImagePos` function storing the resolved position as `$p` but
referring to it as `$pos`, silently degrading anchor-based image
insertion under a swallowed `catch{}` (`docs/code-review-2026-09.md`
lines 21-27); **H4**: the legacy upgrade regex `/(^|[>\\n])(#{1,4}\s|…)/`
where `[>\\n]` is the character class `{ >, \, letter-n }` rather than
`{ >, newline }`, which means `upgradeLegacyMarkdown` is effectively
dead (`docs/code-review-2026-09.md` lines 29-32).

The M-class table (`docs/code-review-2026-09.md` lines 36-49) covers
fetch with no timeout (`M1`), the SSE `<think>` stripper not preserving
cross-chunk boundaries (`M2`), a stray `i++` in the image-block branch
that swallowed the next block header (`M3`), a `草` vs `草稿` suffix
mismatch (`M4`), the `fetchHistory` reordering that could place a user
message between `assistant(tool_calls)` and `tool` (`M5`), the localStorage
archive being silently replaced with the seed sample (`M6`),
`toolSearchNotes` reporting server 5xx as "no results" (`M7`), table
round-trip losing cells with `|` and trailing rows (`M8`), the
`/\d{2}:\d{2}$/` stripper deleting sentences that happen to end in
`HH:MM` (`M9`), and the bridge listening on `0.0.0.0` with no auth and
reflected CORS (`M10`).

The low-severity list (`docs/code-review-2026-09.md` lines 51-62) and the
dead-code inventory (`docs/code-review-2026-09.md` lines 64-100) cover
timer leaks, unbounded reads, redundant indexes, unparameterized
content, missing null guards, missing `beforeunload` checks, hard-coded
chrome paths, and an unused `applyEdits` call. The "可优化点"
(`docs/code-review-2026-09.md` lines 103-114) is a separate section on
performance hotspots (O(n²) in `buildSystemPrompt` and the SSE `feed`
loop) and missing plumbing (`package.json` has no `name`/`scripts`,
`alongside-pm.css` is an orphan product). The "仓库卫生" section
(`docs/code-review-2026-09.md` lines 117-123) covers a tracked
`memory.md` containing PII, a tracked `docs/audit-snapshots/` directory
that nullifies an ignore rule, and a `package-lock.json` that was
itself ignored.

The same-day fix log (`docs/code-review-2026-09.md` lines 137-146)
records five batches. Batch 1 (commit `5917bd1`) closes H1/H2/H3/H4,
M3, and M4. Batch 2 closes M1 by routing 24 fetch sites through
`apiFetch` with explicit timeouts (image 260s, search/extract 100s,
chat 180s, all stopping the timer at first response header) and M2 by
rewriting the SSE stripper as a cross-chunk-safe state machine with EOF
flush, gated by eight passing unit tests. Batch 3 deletes the dead-code
inventory (HTML 18 items, PM `withinPara` dead param and duplicate
comment, bridge `/api/logs` wrapped in a transaction) and rebuilds the
artifacts; the duplicated conflict-asking UI and the triple mascot SVG
are noted as refactors not pure deletions. Batch 4 (commit `84b9388`)
archives the 35 one-shot scripts to `docs/archive/`, drops
`memory.md`, `audit-snapshots`, and `bughunt-ai-snaps` from tracking
into `.gitignore`, restores `package-lock.json`, and adds `scripts.build`
to `package.json`. Batch 5 implements bridge-token verification with
constant-time header-or-query transport and the `401` modal flow.

## What `docs/repair-acceptance-current.md` records

The acceptance ledger's "修复范围" section (`docs/repair-acceptance-current.md`
lines 3-11) names the eight categories of fixes that the audit and the
review agreed to ship — bridge security, data integrity, context
consistency, editor semantics, injection defense, runtime reliability,
and repository hygiene. The "自动验收" block (`docs/repair-acceptance-current.md`
lines 13-31) records the commands run (`npm test`, `npm audit --json`,
`node --check alongside-bridge.js`, `git diff --check`) and the
results: 17/17 base regression, 34/34 audit-fix regression, zero
`npm audit` findings, clean Node syntax check and diff whitespace
check. The "真实环境验收" block
(`docs/repair-acceptance-current.md` lines 33-44) records the same suite
running through a real OpenAI-compatible provider with the
`~/.config/alongside/test.env` credentials: PM launches, the real
provider streams a reply, the `new_note` tool returns a `note_uid`
matching the SQLite row and the visible title, and the conversation
round-trips into the message log.

The dated entries that follow are each a self-contained postmortem with
"现象 / 根因 / 修复 / 验证". The `2026-09-19` entry
(`docs/repair-acceptance-current.md` lines 46-50) documents the focus
mode that never worked because the settings-panel root called
`stopPropagation` and the focus toggle relied on document delegation,
plus the "pretty-print" tool returning empty because a reasoning model
burned `max_tokens:4000` inside `<think>` and `finish=length` was
treated as success; the fix raises the default `max_tokens` to 16384
and surfaces `finish=length` as a truncation prompt. The
`2026-09-20` entry on table fault tolerance
(`docs/repair-acceptance-current.md` lines 52-56) explains why blank
lines between pipe rows no longer split a table, why the separator row
must be index 1 with at least one `-` or `:`, why empty headers get
auto-named `列1/列2/...`, why data rows are aligned to the header
column count, and why empty data rows are preserved (the user-facing
N×M placeholder use-case). The `2026-09-20` "list after blank space"
entry (`docs/repair-acceptance-current.md` lines 58-63) introduces
`trailingParaPlugin` so a non-paragraph last block does not absorb
clicks at the bottom of the editor.

The "browser-agent 真实端到端测试" entry
(`docs/repair-acceptance-current.md` lines 65-71) records the CDP-driven
end-to-end pass with a programmable SSE mock model and isolation
bridge; the run inserted all six component types (checklist, table,
mindmap, callout, story, image) through the real agent round-trip,
asserted they were all editable with real keyboard and mouse input,
and uncovered two regressions that the suite had not caught — a
`list_item` content expression that forbade nested `bullet_list` and
therefore destroyed content on Tab indent, and a Shift+Tab promotion
direction error. The "组件降级为标准文档节点" entry
(`docs/repair-acceptance-current.md` lines 73-79) is the structural
decision: the `art` atom node is deleted, checklists become native
`checklist/check_item` with `checked` as an attribute, mindmaps and
regular lists become `bullet_list/list_item`, tables become
`table/table_row/th/td`, callouts become `blockquote` with a `tone`
attribute, and the image block is the only atom that survives.
`mdToNoteHTML` continues to emit the legacy `.art` DOM as a transport
syntax; `htmlToDoc` migrates it back on load so old notes need no
migration script. The "清单编辑不稳定与工具异常卡死修复" entry
(`docs/repair-acceptance-current.md` lines 81-87) describes why the
double-click editor was moved out of PM into a body-level textarea
overlay and why `handleToolCalls` now wraps `executeToolCall` in a
try/catch that converts thrown errors into `{ok:false}` tool results
so a failing tool never strands `state.generating` at `true`. The
"导出精美 HTML 双标题修复" entry
(`docs/repair-acceptance-current.md` lines 96-100) records that the
export handler used to manually concatenate a title on top of
`docToHTML`, which already exports the schema-mandated `title` node
as `p.note-title` — the manual line was removed, and the empty-title
fallback path is the only case that still concatenates.

The closing "测试超时复盘与防复发" entry
(`docs/repair-acceptance-current.md` lines 102-111) is a non-trivial
operational finding: the outer `npm test && npm audit …` wrapper
hitting 360 seconds was caused by Playwright `page.goto()` racing the
page's `beforeunload` save against the next navigation, the page using
`networkidle` / `domcontentloaded` as ready conditions, and the
subsequent 30-second Playwright error leaving a Firefox or a temp
server holding the event loop. The five rules that follow
(`docs/repair-acceptance-current.md` lines 106-110) are the response:
`waitUntil: "commit"` plus explicit `window.pmView` waits, fixture
isolation against `beforeunload` saves, mandatory `finally` cleanup,
separated execution and reporting of base regression, audit regression,
dependency audit, and real-model acceptance, and a clear division of
labor between Playwright as deterministic regression and `agent-browser`
as real-UI smoke.

## What `docs/archive/` is and why it is frozen

`docs/archive/` is the destination for the 35 scripts that were
preserved as historical evidence and labeled "read-only" by the page-level
instruction at the top of this entry
(`/openwiki/testing/historical-audit-context.md` mode `init`,
"Page-specific global instructions" line 1). The README explicitly
describes them as "更早已归档的 35 个调试脚本"
(`docs/README.md` line 37) and the same-day fix log describes them as
"一次性调试/过时脚本" archived in `docs/archive/`
(`docs/code-review-2026-09.md` line 97).

The dependency surfaces in the archive fall into three categories:

- **Asserted DOM functions that no longer exist.** The audit-verifier at
  `docs/archive/audit-verify.js` line 59 extracts a fixed list of
  function names (`firstChars`, `esc`, `escT`, `inlineMD`,
  `mdToNoteHTML`, `artWrap`, `applyEdits`, `extractEditCommands`,
  `repairTruncatedEditsJSON`, `extractTopic`, `tableHTML`,
  `stripThink`, `emptyTableHTML`, `noteToMarkdown`, `parseCommands`,
  `mindmapHTML`, `todoHTML`) from the HTML `<script>` block using a
  brace-balanced slicer. The function `artWrap` and the `mindmapHTML`
  / `todoHTML` / `emptyTableHTML` helpers were deleted in the dead-code
  cleanup (`docs/code-review-2026-09.md` lines 90-92), the `applyEdits`
  / `extractEditCommands` edit pipeline was replaced by
  `applyWorkspaceOps` over BN block ids (`docs/code-review-2026-09.md`
  line 92, also `openwiki/architecture/editor-island.md` lines 38-42),
  and `parseCommands` was replaced by the model-driven
  `__alongsideBN` tool surface
  (`docs/code-review-2026-09.md` line 64). Running this script against
  the current HTML would either fail the brace slicer on the rebuilt
  product code or assert on missing exports.

- **Hard-coded paths and removed query-string toggles.** Several scripts
  hard-code `/home/stan/.agent-browser/browsers/chrome-153.0.8010.47/chrome`
  as the Playwright executable path (`docs/archive/bughunt-ai-3.js` line 4,
  `docs/archive/bughunt-ai-4.js` line 4), assume the bridge is already
  serving on `http://localhost:8787/alongside-notes.html`, and pass
  `?pm=1` to load the now-removed dual-editor mode
  (`docs/archive/pm-anchor-test.js` line 8,
  `docs/archive/pm-toolbar-test.js`, `docs/archive/pm-ctrl-anchor-test.js`).
  `?pm=1` was the parallel-contenteditable editor that was deleted when
  the product moved to BlockNote-only
  (`docs/code-review-2026-09.md` line 91), and the hard-coded Chrome
  path is a one-author developer machine.

- **Single-action diagnostics with no test harness.** `audit-debug` and
  `pm-debug` scripts (`docs/archive/audit-inline-debug.js`,
  `docs/archive/audit-inline-debug2.js`,
  `docs/archive/audit-mark-debug.js`,
  `docs/archive/audit-mark-roundtrip.js`,
  `docs/archive/audit-typing.js`, `docs/archive/boot-debug.js`,
  `docs/archive/pm-title-debug.js`) are 30-60 line scripts that take
  one page through a single sequence — read state, dispatch one PM
  transaction, dump the result, close. The page-level instruction
  warns that running them "against current code will fail and may
  corrupt state" because they edit `setEditorHTML` directly,
  destructure `window.pmView` / `window.__alongsidePM`, and assume
  the contenteditable fallback `#editor` element still exists
  (`docs/archive/audit-inline-debug.js` line 11,
  `docs/archive/audit-typing.js` line 11,
  `docs/archive/pm-title-debug.js` line 14, the latter querying
  `document.getElementById("editor")` which the BlockNote rewrite
  removed). The Firefox heading test (`docs/archive/firefox-heading-test.js`)
  asserts on the legacy contenteditable drop-down that the BlockNote
  slash menu replaced.

The "valid" archive members (`docs/archive/audit-verify.js`) retain
documentation value because their assertions encode the pre-fix expected
behavior, but they are not part of `npm test`. The current
`npm test` gate runs `npm run build`, the unit tests at
`test/*.test.js`, `docs/regression-2026-09.js`,
`docs/regression-audit-fixes.js`, `docs/regression-ops-coverage.js`,
and `npm audit --json`
(`docs/repair-acceptance-current.md` lines 17-30,
`openwiki/operations/upgrade-policy.md` lines 102-108). Any future
audit reviewer should treat `docs/archive/` as a write-protected
provenance set — its scripts preserve the exact reproduction that
triggered the fix, not as a toolset to be re-executed.

## How the four artifacts fit together

The pipeline runs left to right: an audit or review finds a defect, the
fix is implemented, the acceptance ledger records which isolation
regression covers it, and the scripts that originally reproduced the
defect are moved to `docs/archive/` so the reproduction is preserved
but cannot be re-run against the fixed product.

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart LR
    Audit["docs/code-audit-current.md<br/>P0 / P1 / P2 清单"]
    Review["docs/code-review-2026-09.md<br/>H1-H4 / M1-M10 清单"]
    Audit --> Fixes["批量修复<br/>5917bd1, 84b9388"]
    Review --> Fixes
    Fixes --> Acceptance["docs/repair-acceptance-current.md<br/>修复范围 + 自动验收 + 真实环境验收"]
    Acceptance --> Tests["回归套件<br/>regression-2026-09 / regression-audit-fixes / regression-ops-coverage"]
    Audit --> Archive["docs/archive/<br/>35 个一次性脚本（read-only）"]
    Review --> Archive
    Tests -. covers .- Archive
```

_Caption: the audit (post-fix snapshot), the same-day review, and the
acceptance ledger together form the audit trail; the archive preserves
the original reproduction scripts but is intentionally not wired into
the regression gate._

Two practical implications follow. First, the page-level instruction at
the top of this entry states the rule: running any script in
`docs/archive/` "against current code will fail and may corrupt state."
A reviewer should instead consult the corresponding post-fix assertion
in `docs/regression-audit-fixes.js`, the test/unit suite, or the
acceptance ledger. Second, the `修复范围` list
(`docs/repair-acceptance-current.md` lines 3-11) is the canonical
"what got fixed" record — every audit or review item should map back
to one or more acceptance-ledger entries. If a future audit reviewer
cannot find a mapping, the entry is not yet accepted; if a regression
fires against a previously-accepted entry, the script under
`docs/archive/` is the reproduction reference, not the test target.

## Cross-references

- Bridge security defenses and their audit-fix labels:
  `/openwiki/operations/security-model.md`.
- Note identity, save CAS, `docEpoch`, and the envelope-first boot:
  `/openwiki/concepts/identity-and-snapshot.md`.
- Bridge architecture, data model, and request flow:
  `/openwiki/architecture/local-bridge.md`.
- BlockNote island, the `__alongsidePM` v2 contract, and the AI Block
  Protocol projection: `/openwiki/architecture/editor-island.md`.
- Frozen AI Protocol engine and the parallel-transaction risk:
  `docs/design-decisions.md` §11.
- Bridge token verification and the audit closure record:
  `docs/repair-acceptance-current.md` lines 144-146.
- Test-suite enumeration and the gate chain: `docs/README.md` lines
  17-31.
