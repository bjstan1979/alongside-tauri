# Seven-commit review (2026-10-11)

> 测试入口迁移说明：下文命令已换为当前重跑入口；历史结果与证据仍只属于原记录，不表示新入口已重新执行。当前迁移验证见 [test-refactor-verification.md](test-refactor-verification.md)。

Range: `77554d3^..533e3c8`; commits `77554d3`, `df5a16a`, `929ca19`, `1759fc2`, `c631486`, `bf2184d`, `533e3c8`.

## Scope and rationale

- Task-result grouping and remembered expansion are display state, not a rewrite of task outputs or original conversation records. Stable group identifiers are appropriate. The newly supplied read-state snapshot needed reconciliation with newer local task runs.
- Block-menu avoidance solves a real stacking/geometry conflict. Geometry must be evaluated per menu, and observer ownership must match the editor mount lifecycle. Sharing one displacement between primary and secondary menus is not safe.
- Stream batching, lazy vendor loading, prepared statements, route lookup maps and task existence probes are reasonable performance changes. Their acceptance depends on terminal/error cleanup, bounded waits, retryability and unchanged client-error semantics.
- Vector caching and context-estimation memoization are useful only with reliable invalidation. Mutable object identity and `count + max(rowid)` are not reliable revisions.
- WAL `synchronous=NORMAL` is an intentional performance/durability trade-off, **not equivalent to FULL**. Process crashes and OS/power failures have different guarantees. No power-failure simulation was performed; the documentation now reflects SQLite's documented contract.
- Removing copies for parsed JSON strings retains fresh ownership; callers supplying mutable objects still need snapshots. Existing persistence/roundtrip tests exercise this contract.

## Confirmed defects and fixes

| Area | Defect | Change / regression |
| --- | --- | --- |
| `src/host/model.js` | Queued reasoning flush could survive a failed/stopped SSE loop and update an already-finished turn; final reasoning could miss persistence. | Flush/clear in `finally`; `test/regression-reasoning.js` failure-path coverage and real-provider stop/reload/complete. |
| `alongside-embed.js` | Equal-count replacement can reuse rowids; UPDATE leaves count/max unchanged. Cached vectors then disagree with current indexed text. | Per-user/table transactional SQLite trigger revisions; note/ref equal-count reindex plus external-connection UPDATE tests. |
| `alongside-context.js` | WeakMap keys assumed stable message/tool objects, so primitive or nested mutations bypassed budget checks. | Primitive-field snapshots; estimate nested structures/tools afresh. |
| `alongside-bridge-routes-notes.js` | Two-query list aggregation scanned all pages for a user even for `limit=1`/narrow searches. | Aggregate only returned note IDs; tenant isolation, filtered/limited and zero-hit regression. |
| `alongside-bridge-routes-companion.js` | New JSON-mode body errors were caught as upstream Antigravity failures (502). | Rethrow client `HttpError`/`SyntaxError` to central handler; assert status error identity and balanced foreground cleanup. |
| `src/host/vendor.js`, `src/bn/advanced-blocks.js` | Missing script events could wait forever; successful load without usable globals prevented recovery. | Explicit deadline/global validation, removal and pending-map release on failure. |
| `src/host/word.js` | Async library/conversion work could overwrite a workspace changed after confirmation. | Capture workspace/revision scope and import serial; verify at async boundaries and before backing up/replacing. |

Front-end findings under final verification: stale task-result unread metadata, ignored scroll events during selection-entry grace, observer lifetime across editor remount, per-menu viewport clamping, and ordinary expanded chat details blocking Escape from focus mode. The audio regression also accepted `ended` and subsequently demanded a playing-state button; the test must distinguish those outcomes without abandoning actual playback verification.

## Evidence collected

- `test/unit/perf-review.test.js`: context mutation, client-body errors, vendor retry/timeout/validation, bounded notes aggregation, note/reference vector invalidation. All five pass on the corrected source.
- Baseline control for context/notes/vector tests: all three fail with HEAD implementations copied to an isolated directory. Log: `/tmp/alongside-perf-control-4R5f8R/control.log`.
- Real MiniMax-M3 browser send → stop → reload → complete: `/tmp/alongside-review-real-PpHGt9/evidence.json` and screenshot; rerun after unified host/PM build also passes: `/tmp/alongside-review-real-q9PBK0/evidence.json`. `test/e2e/real-review-stream.js` reproduces this with the locally configured provider; it never embeds credentials.
- Newly added real-DOCX Word-import tests pass 31/31 after test isolation improvements (network-delay switch, conversion-delay switch, unchanged-workspace import and exact backup, HTTP 404 retry, HTTP 200/no-global retry). Retained artifacts: `/tmp/alongside-vendor-import-gLBX75`; log `/tmp/pi-better-background-tasks/tasks/bg_ahkn_mv2hpa46_18/output.log`.
- Final real-provider smoke passes `/tmp/alongside-review-real-xdhj37/evidence.json`; Antigravity actual Chrome + deterministic local provider fixture also passes `/tmp/alongside-antigravity-browser-tIroCp`. This latter run verifies browser/bridge integration, not external Google availability.
- Reasoning, Word export and diagram regressions pass after unified build: `/tmp/pi-better-background-tasks/tasks/bg_ahkn_mv2hjzej_10/output.log`.
- Targeted controls/selection/tasks/Word/diagrams run passed: `/tmp/pi-better-background-tasks/tasks/bg_ahkn_mv2h132y_3/output.log`.
- Original full-chain run: **62/67 segments passed**, 994.9 seconds, log `/tmp/pi-better-background-tasks/tasks/bg_ahkn_mv2gysb7_1/output.log`. This ran before all frontend fixes/final bundles and is not a final acceptance claim.
  - `node scripts/run-tests.cjs browser/security:audit-fixes`: Escape focus assertions; frontend fix and rerun required.
  - `node scripts/verify-package.cjs`: old Windows installer/portable executable bundles do not match modified working tree. Rebuilding those release artifacts is outside this code review; distribution remains unverified.
  - `node --test test/unit/skills.test.js && node scripts/run-tests.cjs browser/tasks:skills,skills-offline,voice-player`: voice fixture did not obtain a command run ID in this run.
  - commands/tool-auth UI: discovery buttons absent; investigation/rerun pending.
- Standalone unit rerun: 386/388 pass; the two failures compare fresh builds with Git index/HEAD rather than working-tree bundles. With refreshed artifacts in an **isolated temporary Git index**, all four bundle/HTML tests pass. The real user's index is untouched. Dependency-cruiser passes (125 modules, 501 dependencies). Final rerun with temporary index passes **389/389 unit tests**, lint and dependency-cruiser: `/tmp/pi-better-background-tasks/tasks/bg_ahkn_mv2ho7ys_17/output.log`.
- Build command names in this checkout are `build:pm` and `build:host`; there is no `build:bn` script.

## Acceptance status

**Review complete with explicit packaging limitation.** Source/build validation is green when bundle comparisons use the isolated temporary Git index: 389/389 unit tests, lint, and dependency-cruiser pass. The full 67-segment report reaches 65/67: all functional segments, including skills, commands and tool-auth, pass; the two failures are `test:unit`'s expected HEAD/index freshness comparison when run without the temporary index, and `node scripts/verify-package.cjs`, because the checked-in Windows installers still contain older host/PM bundles. The actual source bundles were rebuilt and tested in browser/bridge paths. Updating/rebuilding the Windows installers is outside this review and remains unverified; do not claim the existing EXEs contain these fixes.
