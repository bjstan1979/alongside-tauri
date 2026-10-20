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

The two offline mock E2Es (`real-gen-lock.js`, `real-proposal-autosave.js`) passed independently; this is not a claim that real-provider branches or the full `npm test` chain passed.

## Manual/model layers

`test/e2e`, `test/manual`, and `test/windows` remain explicit opt-in layers. They are not claimed by the offline result above. Real-model tests require the documented opt-in configuration and may incur provider cost.
