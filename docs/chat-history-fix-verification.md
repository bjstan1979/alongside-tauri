# Chat history race and Windows candidate rebuild

## Scope

Follow-up to `ba47b5b`. Offline loopback mocks and isolated temporary databases only. No production database or real/paid model API calls. Windows version remains 1.6.1; new candidate output is `desktop-dist/alongside-1.6.1-chat-history-fix`, leaving prior packages and installed applications untouched.

## Reproduced product defect

`restoreHistory({replace:true})` previously checked workspace identity and `!state.generating` only when committing its response. An old history request could remain in flight while a newer generation started **and finished**, then replace the newer reply while idle.

A real-browser regression captures the display-history response, holds delivery, completes a new normal request after the simulated API error, then releases the old response. Before the fix, the normal-response assertion passed but the new history-preservation assertion failed (`/tmp/chat-stale-history-red.log`). The implementation now captures `state.generationSerial` and rejects replacement if it changed. This preserves workspace/token checks and does not block fresh same-generation history restoration.

The same regression passed sharing on/off after rebuilding (`/tmp/chat-stale-history-green-{on,off}.log`). The final regression additionally asserts rejection of the stale response and successful fresh restoration, and passed both modes (`/tmp/chat-final-targeted-{on,off}.log`). No timeout increase or original assertion removal.

## Fixture lifecycle correction and causal limits

`tb.waitSettled()` waits for editor HTML, not completion of initial history or first-save session adoption. The chat-controls fixture now waits for boot and explicitly persists its temporary note before user interactions. It asserts the same note/session owns both URL and hidden-reasoning searches. Search on an actual conversation switch still resets, preserving isolation.

Source inspection identifies session changes as a path that can clear search matches between fills. However, the original intermittent failure had no identity snapshot. The new stale-history red/green proves a real lost-reply race; it does **not** reconstruct the original two failures or prove that the hidden-reasoning failure had the same cause. Subsequent passing runs must not be described as proof of their exact event histories.

Three earlier chat+companion load repeats passed, but overlapped code changes and are not counted as final fixed-version acceptance (`/tmp/chat-root-cause-load-{1,2,3}.log`).

## Final verification

Complete-domain sharing on/off both finished 11/12 targets: chat, companion and ten other domain targets were exercised; tasks was the failing target. Sharing off failed only voice-local (missing model); sharing on also failed skills-offline at `切回本机后技能列表应重新载入`. Raw evidence `/tmp/chat-fix-full-{on,off}.log`, wall 10m12s/10m26s, accumulated targets 1121.3s/1137.7s. The full runs began before the runner/preload follow-up changes, so they are product/chat revision evidence rather than verification of those later auxiliary changes. The skills failure was investigated separately and is not relabeled as a pass. A held native response deterministically reproduced the premature assertion (`/tmp/skills-offline-held-red.log`). Waiting for the card alone exposed a second fixture bug: trace `/tmp/skills-offline-trace.log` recorded `noteUid:null` and the later history request replacing the list with `笔记不存在`. The fixture now boots and persists its isolated note, deliberately holds the native response to assert the loading intermediate state, then waits for the native HTTP200 and rendered card. All original assertions retained; focused on/off both passed (`/tmp/skills-offline-final-{on,off}.log`). No product skills code changed. The complete 12-target run has not been repeated after this test-only correction. Fast exposed a nested runner defect (`Cannot find module '--test'`): the owned-child acknowledgement gate passed CLI flags into Module.runMain as a filename. Coverage did not start in that attempt. The runner now starts a real Node CLI child only after ownership acknowledgement and relays descendant registration. Three added regressions cover actual passing/failing `--test`, acknowledgement-before-execution, and detached descendant cleanup; focused 21/21 passed. A subsequent full run executed 679 tests, with 678 passing and one failure caused by the verification-only preload unconditionally overriding `modelCfg`, including explicit temporary fixture-file input. The preload now allows explicit fixture-file calls while disabling ambient configuration; config unit tests passed 4/4.

A proactive network-guard self-test also caught a preload bug: `net.connect` supplies normalized arguments as an array and the guard normalized them again, losing host. It now handles that array like Node itself; object, positional and direct non-loopback connection probes are all rejected before TCP. Earlier runs must not be credited as validating that guard. With corrected config-fixture handling, fast passed all 9 segments and coverage passed 679/679, no failed/cancelled/skipped tests (`/tmp/chat-fix-fast-verified.log`, `/tmp/chat-fix-coverage-verified.log`). Coverage statements/lines 80.27%, branches 75.46%, functions 80.29%. The stricter TCP array handling was added during that run; chat+companion on/off subsequently passed 2/2 targets in each mode after that change (`/tmp/chat-hardened-{on,off}.log`). No failed attempt is counted as a pass.

Both offline mock E2Es passed (`/tmp/chat-fix-e2e-gen.log`, `/tmp/chat-fix-e2e-autosave.log`). Both Windows targets built successfully (`/tmp/chat-fix-package.log`). Each EXE was directly extracted and all 3423 files compared byte-exact with win-unpacked; all 57 root bundles/styles/HTML matched current output, asar version is 1.6.1 and all seven Electron files match source. Evidence `/tmp/chat-fix-extraction.json`, extracted trees `/tmp/chat-fix-extract-p8xmz2ls`. Candidate SHA256SUMS.txt was generated and verified. Missing voice-local model is not a pass. Native runtime validation is distinct from installed GUI acceptance; no installer was executed and no installed app replaced.

### Candidate artifacts and Windows native checks

Output directory: `desktop-dist/alongside-1.6.1-chat-history-fix/` (old packages preserved).

| Target | Bytes | SHA256 |
| --- | ---: | --- |
| `alongside Setup 1.6.1.exe` | 195187548 | `f024381ed2e3b8793a040b9355c76749e566b0ce3982975f83c9c2c5873fadda` |
| `alongside 1.6.1.exe` | 195029877 | `58c91ef0664ff8353db6fe360e1df46e284db5567c61c39743243103623ea8f3` |

`verify-package.cjs` passed with both explicit EXE paths (`/tmp/chat-fix-verify-package.log`), not the old default directory. Packaged Windows Electron (44.4.5) ran `test/windows/portable-dirs.cjs` and `search.cjs` against the candidate win-unpacked resources, with PowerShell `Start-Process -Wait -PassThru` and checked exit codes. Both emitted PASS (`/tmp/chat-fix-native-awaited.log`): portable skill discovery, local CLI, same-database relocation, plus tvly/AnySearch real subprocesses with empty PATH, clean HOME and loopback HTTP/credentials. No real search/model APIs used. `commands.cjs`, `skills.cjs`, Electron GUI/context menu and actual installer flow were not run in this release check.
