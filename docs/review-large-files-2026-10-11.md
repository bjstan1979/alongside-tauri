# Large-file OCR review — 2026-10-11

> 测试入口迁移说明：下文命令已换为当前重跑入口；历史结果与证据仍只属于原记录，不表示新入口已重新执行。当前迁移验证见 [test-refactor-verification.md](test-refactor-verification.md)。

Original candidates: `/home/stan/alongside-ocr-large-files-report-2026-10-11.md` (15 Host + 21 PM). Generated bundles are not edited directly. Existing staged/unstaged work is preserved.

## Host assessment

| IDs | Assessment | Evidence/action |
|---|---|---|
| H01–H03 | Undefined-symbol claims rejected on normal startup path | `src/entry-md.js` installs escT/inlineMD/diffRevisionText on window; `alongside-notes.html` loads md bundle first. `references.js` documents the contract. Existing browser export/diagram baseline passes. Not a claim that host works without its required md bundle. |
| H04–H05 | Query-token exposure exists; security design review pending | `voice.js` audio and `workspace.js` unload beacon contain bridge token in query. Audio requests do not inherently create browsing history. Actual proxy/logging and media memory/unload reliability tradeoffs must be evaluated before replacing auth. No new protocol introduced yet. |
| H06 | Confirmed corrupt persistent queue blocks delivery | `message-outbox.js` parsed localStorage without protection and assumed entry/body shape. Changed to validate stored entries and isolate malformed ones without deleting recovery bytes; expanded real-browser outbox regression. Validation pending. |
| H07–H10 | Style only, not established bugs | Nullish equality is intentional; generated var and nested ternaries do not establish incorrect behavior. No mechanical rewrite. |
| H11 | Unused field confirmed, missing safety claim not established | `lastGen` was incremented but never read; actual `aborted` counter invalidates in-flight work and readoutAbort clears buffered tail. Removed only unused field/increment; no invented generation semantics. |
| H12–H13 | Dead code confirmed | Removed unused inboxLoaded and unused apiToken/who; no caching or new auth behavior added. |
| H14 | Intentional unsaved-draft 404 behavior | `agreement.js` documents request-start state and same-note race. No behavior change. |
| H15 | Duplication exists, not a demonstrated defect | Both retry waits handle abort/normal cleanup. Optional refactor deferred. |

## PM assessment

| IDs | Assessment | Evidence/action |
|---|---|---|
| P01, P09, P10 | Generated/minifier artifacts | No first-party source change warranted. |
| P02, P03, P05 | Third-party dependency internals | No reachable first-party invocation requiring a local patch was found. |
| P04, P15 | Confirmed listener lifecycle defect | `attachSourceEnterGuard` now acquires a per-view reference-counted listener from `useEffect`; cleanup removes it only after the last owner. Focused lifecycle tests pass. |
| P06 | First-party cleanup verified; third-party propagation remains unconfirmed | Upload callback removes failed placeholders, emits a toast, and rethrows; existing browser image-paste regression covers the path. Whether the dependency observes the rethrow is not independently established, so no stronger claim is made. |
| P07, P14 | Confirmed prototype-pollution defect | `applyProtoPatch` now rejects every path segment named `__proto__`, `constructor`, or `prototype`; regression covers top-level and nested `data`/`props` paths. |
| P08, P16 | Existing defenses | Mermaid strict security and escaped markdown handling are already present. |
| P11, P17 | Intentional offline vendor route | Relative Mermaid asset is served by the bridge's offline route. |
| P12, P13 | Not reproduced as reported | Real browser Word export succeeds for single/multi-page paths with `globalThis.Buffer` removed. |
| P18 | Defensive gap closed | Invalid diagram data URLs now enter the existing source fallback rather than dereferencing a missing match. |
| P19, P20 | P19 deferred; P20 fixed in frozen engine | P20 now rejects non-top snapshot undo before mutation/history changes; latest-only `canUndoAI` reflects the same invariant. Engine remains documented frozen and not production-wired. |
| P21 | Confirmed validation defect | Chart values now require finite numbers; regression covers strings, NaN, Infinity, null, undefined, and valid numeric data. |

## Evidence

- Before edits: `node scripts/run-tests.cjs browser/references:word && node scripts/run-tests.cjs browser/editor:diagrams && node scripts/run-tests.cjs browser/pages:outbox-window` exit 0, task `bg_ahkn_mv3lic94_43`.
- Word: 7/7 including damaged/missing image degradation.
- Diagram screenshots: `/tmp/alongside-diagrams-yngLU7`.
- Baseline staged and unstaged patches: `/tmp/alongside-large-review-start-staged.patch` and `/tmp/alongside-large-review-start-unstaged.patch`.

This is an active review, not a completion/acceptance report.
