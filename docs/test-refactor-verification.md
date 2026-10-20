# Test refactor verification

This document records the offline verification of the layered test-suite refactor.

## Scope and invariants

The snapshot was selectively applied to test infrastructure, test files, runners, gates, hooks, package configuration, and documentation. Product source, generated bundles, and production SQLite were not imported or regenerated. AST/source comparison against clean HEAD `48bc93855a5a38df6ee9789fa5375a34b52ef55d` found 93 migrated domain suites and 87 migrated unit tests with no lost assertions; 85 domain function bodies were byte-identical and 8 differed only by removal of a shebang.

Each domain suite remains an independent child process with its own bridge, temporary database, ports, and BrowserContext. A domain may share one Playwright BrowserServer; `ALONGSIDE_SHARE_BROWSER=0` disables that optimization. Runner and report timeouts own and reap nested process groups, including stubborn descendants.

## Reproducible offline commands

```sh
node scripts/check-test-registry.cjs
node scripts/check-fixture-reuse.cjs
node scripts/check-push-suites.cjs
node scripts/check-tb-binding.cjs
node scripts/check-runtime-contract.cjs
node scripts/verify-package-manifest.cjs
npx eslint .
npm run test:fast:chain
```

The offline preload used for browser comparisons removes inherited model configuration and blocks non-loopback Node TCP connections. It must not be used for production or real-model tests. Manual and Windows layers are not part of the automatic offline chain.

## Results

- Latest unit/integration fast chain and c8 run: 675 tests passed, 0 failed (`/tmp/final-fast.log`, `/tmp/final-coverage.log`). Under concurrent coverage load, the readiness-diagnostics test exposed a 100ms budget flake; the two HTTP/body-diagnostic waits now allow 1000ms without removing or weakening their assertions.
- Latest coverage: statements/lines 80.23%, branches 75.45%, functions 80.29%; configured thresholds passed.
- ESLint: 0 errors (592 warnings remain and are reported by the command).
- Runner, report, and gate integration tests: 30 passed, including timeout, signal, nested-child, browser-server interruption, static-discovery, fail-closed, and negative-gate cases.
- Package artifact verification passed without building or changing bundles during this refactor.
- The initial 93-suite comparison completed both sides, 90 successful each, but with different failed sets. See [all 93 comparison rows](test-refactor-comparison.md). The new `tool-continuation` failure was a real migration path regression, fixed by changing its dynamic import from `../src/host/tool-budget.js` to `../../src/host/tool-budget.js`. The old harness's 100-second timeout was shorter than this suite's actual ~120-second duration. `page-links` (new-side initial failure), `skills-offline` (old-side initial failure), and `tool-continuation` were subsequently repeated **twice on each side** with a 330-second budget: all 12 runs passed (`/tmp/alongside-final-repeats.json`). The optional voice-local model remains absent on both sides and its deep suite is not claimed as passed. Initial body-preservation evidence describes the migration before the explicitly documented path/comment/test-budget repairs, not byte identity of every final file.

## Same-version shared-browser comparison

Both runs used the offline preload, the same 12 domain targets, and `TEST_CONCURRENCY=2`. They ran concurrently with each other; timing is evidence under that load, not a controlled performance benchmark.

| Mode | Passed targets | Wall time | Sum of target times | Failed suites |
|---|---:|---:|---:|---|
| Sharing enabled | 10/12 | 9m37s | 1030.9s | chat-controls (lock hint absent); voice-local (optional model absent) |
| Sharing disabled | 11/12 | 9m38s | 1039.9s | voice-local (optional model absent) |

Logs: `/tmp/final-shared.log`, `/tmp/final-unshared.log`. In the failed chat assertion the workspace was locked, edits did not land, and streaming completed, but the required hint was absent. This assertion is retained; this single contrast does not establish sharing as the cause. Old baseline and new sharing-on/off targeted repeats then passed twice each (6/6, `/tmp/chat-repeats.json`, about 9–10 seconds each). The load-sensitive failure is not proven fixed. Use `ALONGSIDE_SHARE_BROWSER=0` for the accepted full-domain path; sharing remains an optimization with this recorded qualification, not an unconditionally accepted improvement. Both complete runs passed the repaired tools domain.

### Lock-hint follow-up: confirmed defect and regression

The investigation after `9448b8e` found a production defect independent of shared-browser ownership. `createPMEditor` precreates a hidden `.workspace-lock-hint` after `#pmHost`; `setWorkspaceLocked` identified it only through `host.nextElementSibling`. However, `orderPageTail` inserts backlinks and pageInsights after that same host. Once reordered, lock/unlock no longer updates the hint. Depending on its prior state, it stays hidden during generation or remains visible after generation.

Runtime traces captured the latter without forced changes: generation and workspace lock were false while the hint remained visible after pageInsights (`/tmp/lock-trace-342471.json`). A controlled fresh-hidden-state reproduction with sharing **disabled** produced the original failure signature: locked true, editable false, hint false, no edit landed, normal second frame and no stop (`/tmp/lock-reorder-fresh.log`). This proves the mechanism, not the exact event history of the earlier uninstrumented failure. No shared-context contamination has been demonstrated.

The fix retains the precreated hint node by ownership reference, rather than sibling adjacency; generation's synchronous lock path still creates/removes no DOM nodes. The regression checks the real reordered layout, no stale hint after a previous turn, visibility while locked, and hiding after normal completion. It failed against the old bundle (`/tmp/lock-regression-red.log`) and passed with the rebuilt bundle in both sharing modes (`/tmp/lock-fixed-1.log`, `/tmp/lock-fixed-0.log`).

A separate test fragility is also removed: the previous readiness wait could match an earlier reply and the mock ended on a fixed 500ms timer. The test now waits for the current request and latest reply, holds the mock response open during the locked interaction, then ends it normally. Original behavior assertions remain. Optional `ALONGSIDE_LOCK_TRACE=1` saves focus, input events, generation/lock state and hint DOM state to `/tmp/lock-trace-<pid>.json`.

The rebuilt full-domain runs both completed at 10/12 targets, and **both passed the original locked-edit/hint check**. Sharing on failed later in chat-controls at normal-request recovery; sharing off failed later at hidden-reasoning search. Both also reported the absent voice-local model. Logs: `/tmp/lock-fixed-full-on.log`, `/tmp/lock-fixed-full-off.log`; target-time sums 1096.7s/1089.4s, wall times 10m07s/9m56s. These are not full-domain passes and the earlier sharing qualification is not lifted. The newly exposed chat failures are being investigated separately; neither is attributed to sharing. A diagnostic-only repeat added optional recovery request/UI and search dataset/result logging without changing the failing assertions or product send/search code. Targeted sharing on/off each passed four times (8/8), `/tmp/chat-follow-{on,off}-{1,2,3,4}.log`. Both subsequent full-domain runs passed the complete chat target: off 11/12 (only missing voice model; wall 9m47s, target sum 1055.6s), on 10/12 (missing voice model plus companion-memory timeout at `test/browser/companion.js:563`, waiting for bookshelf owner after companion creation; wall 10m06s, target sum 1075.8s). Logs `/tmp/chat-diagnostic-full-{on,off}.log`. These passes do not explain or fix the earlier intermittent recovery/search failures. Source inspection identified incorrect companion test predicates: `a` is `{uid,session,shelf}`, but `state.noteUid !== a` compared a string with the whole object (already true), and `state.bookshelfUid === a.shelf` waited for the old shelf although independent companion creation creates a new shelf. The test now captures the actual creation response and waits for its new shelf, changed note UID, persisted note ID and completed creation; original memory isolation assertions remain. Corrected companion-memory passed sharing on/off (6.9s/7.1s suite time), `/tmp/companion-owner-fixed-{on,off}.log`. This is a test-only correction, not evidence of shared-context contamination. Post-correction full-domain runs completed at 11/12 targets in both modes: only voice-local was unavailable due to the missing model; chat, companion and every other target passed. Logs `/tmp/post-owner-full-{on,off}.log`; wall on/off 10m16s/10m15s, summed target times 1098.1s/1108.4s. Thus the corrected regression passed both complete domain contexts, but neither run is an all-green full-domain pass. Earlier intermittent chat failures remain unexplained, so shared acceptance stays qualified and no performance improvement is claimed from concurrent wall times. Original diagnostic full-domain runs were cancelled before rebuilding and are not counted as completed. The rebuilt offline generation-lock and proposal-autosave E2Es both passed (`/tmp/lock-fixed-e2e-gen.log`, `/tmp/lock-fixed-e2e-autosave.log`).

The first staged fast run passed 675/675, but its coverage run passed 674/675: the readiness diagnostic test expected HTTP 401 while the helper's last result was a timeout. Coverage thresholds themselves passed. Rather than enlarging 1000ms again, the test now separates real HTTP authentication (including status/body checks) from diagnostic formatting in an isolated VM with a controlled clock and scripted Response objects. Actual hanging-header/body deadline tests remain unchanged. The diagnostic regression checks the real helper source with both original HTTP/body regex assertions; it does not patch process-global time or fetch. The focused lifecycle file passed 13/13 (`/tmp/lock-lifecycle-deterministic.log`); the complete final fast chain and coverage run both passed 676/676, 0 failed/skipped (`/tmp/lock-final-fast.log`, `/tmp/lock-final-coverage.log`). Final coverage: statements/lines 80.23%, branches 75.45%, functions 80.29%, all thresholds passed.

Unlike the test-only refactor, this follow-up intentionally changes production `src/bn/island.jsx` and rebuilds `alongside-pm.js`. `verify-package.cjs` now correctly reports both existing 1.6.1 executables as containing an older PM bundle; other checked server bundles match. Existing release artifacts have not been overwritten or rebuilt, and this follow-up is not packaged-release acceptance.

The two offline mock E2Es (`real-gen-lock.js`, `real-proposal-autosave.js`) passed independently before this follow-up; this is not a claim that real-provider branches or the full `npm test` chain passed.

## Manual/model layers

`test/e2e`, `test/manual`, and `test/windows` remain explicit opt-in layers. They are not claimed by the offline result above. Real-model tests require the documented opt-in configuration and may incur provider cost.
