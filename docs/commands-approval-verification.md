# Commands approval regression

## Failure and cause

Final commit `7fd28be` full domains ran with sharing on/off: both 11/12 targets. Both lacked the local voice model; sharing on additionally failed commands (`exit_code:null` at former test/browser/tasks.js:846), sharing off commands passed. Chat, companion and skills-offline passed both. Raw logs `/tmp/chat-final-full-domains-{on,off}.log`. Voice-local is explicitly out of scope for this follow-up.

The test clicked the approval button, then independently queried `/api/skills/run?wait_ms=10000`. A Playwright click does not await the async frontend approval callback (`src/host/skills.js`). The backend (`alongside-skills.js`) waits only for an already active worker; pending approval returns pending/null immediately. Therefore a 10-second wait argument cannot synchronize approval.

A held outbound approval request reproduced the exact null exit assertion deterministically: `/tmp/commands-held-red.log` records `status:pending`, `exit_code:null`, empty output. This proves the test race mechanism; the original full-run response did not capture status, so it is not retrospectively proven to be the only possible cause of that observation.

## Correction

Only the browser test changes. It holds the approval request scoped to note UID and run ID, checks that click completion still leaves the record pending with null exit and empty stdout, releases in finally, awaits the matching successful approval response, then queries with the original wait_ms=10000. Original zero exit and exact real CLI stdout assertions remain, with an additional completed-status assertion. No fixed sleeps, increased timeout, backend changes, or skipped behavior.

Final focused sharing on/off both passed (`/tmp/commands-final-{on,off}.log`), followed by three additional repetitions per mode, all six passed (`/tmp/commands-final-repeat-{on,off}.log`). `test:fast` passed 9/9 stages (`/tmp/commands-fast.log`); registry and fixture-reuse checks passed. Shared load validation runs all six non-voice-local tasks suites alongside browser/tools; results recorded after completion. No product assets changed, so the previously verified Windows candidate packages are unaffected.
