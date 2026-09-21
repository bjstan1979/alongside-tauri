---
type: workflow
title: Pause Detection, Proactive Comments & Quiet Mode
description: How alongside watches the editor for typing pauses (PM onTransaction → armPauseTimer → PAUSE_MS), decides whether to interject by sampling rules against the current paragraph and current mode's cooldown, suppresses interjection completely in quiet mode, and what keeps a fixed-text proactive comment from ever re-entering a real-model context.
tags: [pause-detection, proactive-comment, rules-engine, cooldown, quiet-mode, mode-switch, epoch-stamp, fetch-history, mason]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Pause Detection, Proactive Comments & Quiet Mode

Alongside's "AI in the room" feeling comes from one tiny contract: **observation is continuous, expression is async, the model can stay silent forever**. This page traces that contract end to end — from the moment a keystroke cancels the previous timer, through the rule pool that picks what to say, to the meta tag that guarantees a hand-written comment can never poison a later real-model request.

Three concerns together make the contract work, and they all live next to each other in `alongside-notes.html`:

- The **pause timer** (`armPauseTimer` / `onPause` / `PAUSE_MS`, `alongside-notes.html` lines 1089, 2004-2011) — the only thing that ever calls the proactive path.
- The **comment engine** (`RULES` + `maybeComment` + `say`, `alongside-notes.html` lines 2014-2078, 2081-2103, 1952-1961) — the heuristics and the rules that decide whether the host even tries to open its mouth.
- The **mode switch and cooldowns** (`#modeSwitch`, `state.mode`, `COOLDOWN`, `alongside-notes.html` lines 815-819, 1064, 1090, 2247-2259) — the user-facing lever, the mode-keyed gate, and the per-mode cooldown that prevents the same rule from re-firing as the user keeps writing.

A fourth concern sits underneath and is what makes the prose safe to look like a real assistant line:

- The **`proactive_comment` meta kind** + **`fetchHistory` filter** (`alongside-notes.html` lines 1957, 2369-2375, 2875-2880) — the tag stamped on every host-generated message and the drop-rule that removes them when the next real-model request is built.

## Sequence: from keystroke to bubble

```mermaid
sequenceDiagram
  participant U as User
  participant PM as Editor (ProseMirror)
  participant T as armPauseTimer
  participant M as maybeComment
  participant R as RULES pool
  participant S as say
  participant H as Message log
  participant F as fetchHistory
  participant M3 as Real model

  Note over U,PM: Each keystroke lands as a PM transaction
  PM->>T: onTransaction(docChanged) → armPauseTimer()
  Note over T: clearTimeout(old); setTimeout(onPause, 2200ms)
  Note over PM: tr has meta "alongside-remote"? skip arm (lines 3870-3872)
  T-->>M: onPause() → maybeComment()
  M->>M: gate: mode≠quiet AND !generating AND useRealAPI()
  M->>M: gate: Date.now() - state.lastAI ≥ COOLDOWN[state.mode]
  M->>PM: window.__alongsidePM.pmCurrentParaText(pmView)
  M->>M: repeat-word scan (CJK ≥2 chars ×3+)
  M->>R: for rule in RULES: if rule.when(c), push weight-times
  alt pool empty or para &lt; 12 chars
    M-->>M: return (silent)
  else
    R-->>M: pool[]
    M->>M: rule = pool[random(pool.length)]
    M->>S: say(quote, body from rule.make(c))
    S->>S: dedup against existing .b-msg:not(.user)
    S->>H: addAIMsg → logExchange(meta.kind="proactive_comment")
    S-->>S: state.lastAI = Date.now()
  end

  Note over F,M3: much later (after user message arrives)
  H->>F: GET /api/messages (turns=8)
  F->>F: drop assistant msgs whose meta.kind ∈ {tool_claim, proactive_comment}<br/>drop ok:false, drop msgs without meta.kind
  F-->>M3: messages[] excluding stale proactive_comments
```

*Caption: a keystroke becomes a 2.2 s debounce (`PAUSE_MS = 2200`); if gates pass and the rule pool picks something, the comment is logged as `proactive_comment` and never leaks into a real-model request.*

## 1. The pause timer

The single entry point is `armPauseTimer()` (`alongside-notes.html` lines 2004-2007):

```js
let pauseTimer = null;
function armPauseTimer(){
  clearTimeout(pauseTimer);
  pauseTimer = setTimeout(onPause, PAUSE_MS);
}
```

`PAUSE_MS` is the constant `2200` (`alongside-notes.html` line 1089) — 2.2 s after the last keystroke the host considers typing paused. `onPause()` is a one-liner that calls `maybeComment()` (lines 2009-2011); the comment engine is the only thing the timer wakes.

What re-arms the timer is locked to **real user input**, not tool-driven writes. The PM editor's `onTransaction` callback (`alongside-notes.html` lines 3861-3874) only fires `armPauseTimer()` when the transaction is *not* annotated with the `"alongside-remote"` meta, and only when `state.switchingWorkspace` is false:

```js
onTransaction: (tr, state) => {
  if (tr.docChanged) {
    state.workspaceRevision++;
    if(!tr.getMeta("alongside-remote") && state.generating && state.activeAbort){
      state.activeAbort.abort("workspace edited");
      showToast("工作区已变化，已停止旧上下文回复");
    }
    window.__alongsidePM.ensurePMBlockIds(window.pmView);
    if(!state.switchingWorkspace){
      updateWatch(); saveAll();
      if(!tr.getMeta("alongside-remote")) armPauseTimer();
    }
  }
}
```

The single `alongside-remote` check is what separates user keystrokes from tool-driven writes (`setEditorHTML` at line 1170 sets the meta on the replace transaction; tool batch writers should set it too). Without that filter, every AI edit would re-arm a timer that would then `maybeComment()` on AI-written text — a self-talking editor.

The comment above the function (`alongside-notes.html` line 2008) explains why this is the only trigger today: the older plain `input` listener on the legacy DOM editor is gone, and PM transactions are the new fire path.

## 2. The RULES array — what can fire

The seven heuristics in `RULES` (`alongside-notes.html` lines 2014-2078) all share the same shape: `{ weight, when(c), make(c) }` where `c` is the per-fire context object (`{ para, paras, note, repeatedWord, seenBook }`), `when` is a guard, and `make` returns `{ quote, body }` for `say()` to render.

| # | Heuristic | `when(c)` | `weight` | `quote` strategy | Sentence shape |
| --- | --- | --- | --- | --- | --- |
| 1 | Question ending | `/？\s*$/.test(c.para)` | 3 | full paragraph | "听起来你还没想好答案——是想先放着，还是想现在聊聊？" |
| 2 | Time pressure | `/待办|周[一二三四五日]|明天|deadline|截止|来不及/.test(c.para)` | 3 | none | names the matched trigger; offers "整理成清单吗？还是先说说哪件最压着你？" |
| 3 | Book / study mention | `/《.+?》/.test(c.para) && !c.seenBook` | 2 | full paragraph | extracts the 《…》 title; asks what struck them |
| 4 | Long paragraph | `c.para.length > 130` | 1 | none | "想继续写就继续，想说给我听也可以" |
| 5 | Repeated word | `c.repeatedWord` | 3 | none | names the recurring token; asks what it means to them |
| 6 | Transition words | `/但是|其实|不过|然而|说实话/.test(c.para)` | 2 | first 60 chars | names the transition; "转折的地方往往是你还没说服自己的地方" |
| 7 | Emotional words | `/累|烦|焦虑|担心|害怕|难过|压力大|崩溃|烦死了/.test(c.para)` | 4 | first 50 chars | names the matched word; "看到你写「累」。最近是不是不太好受？想说的话我在" |

Three things to notice about the table:

- **`weight` doubles as a probability.** Inside `maybeComment()` (`alongside-notes.html` lines 2095-2098) the rule object is pushed into the pool `weight` times before a random pick: emotional words (weight 4) are four times more likely to fire than "long paragraph" (weight 1). This is what makes the engine unevenly weighted instead of uniformly random.
- **`quote` is intentionally asymmetric.** Time pressure and long paragraph speak without a quote (so the user isn't shown a sentence they've already read); emotional and question comments attach a quote so the bubble's "click to locate" affordance can scroll back to the place that triggered it (`addAIMsg` at line 1629 renders `.b-quote` as the click-anchor).
- **`seenBook` is dead-coded for now.** The field is set `false` at line 2090 and never read elsewhere — the guard `!c.seenBook` is therefore always true. It exists as a hook for the future one-book-per-fire rule (e.g. a per-session "have I already asked about this title?" flag).

The repeated-word scan is hand-rolled at lines 2092-2093 and only counts CJK tokens ≥2 chars appearing 3+ times in the same paragraph:

```js
const words = paraText.match(/[\u4e00-\u9fa5]{2,}/g) || [];
for(const w of words){ if(paraText.split(w).length - 1 >= 3){ c.repeatedWord = w; break; } }
```

English/Pinyin tokens are deliberately excluded; the regex class is `\u4e00-\u9fa5` only. The split-count `≥ 3` means three occurrences (split returns the parts around each match).

## 3. `maybeComment()` — gates before saying a word

```js
function maybeComment(){
  if(state.mode === "quiet" || state.generating) return;
  if(!useRealAPI()) return;
  if(Date.now() - state.lastAI < COOLDOWN[state.mode]) return;
  if(window.pmView){
    const paraText = window.__alongsidePM.pmCurrentParaText(window.pmView);
    const noteParasPM = () => [...window.pmView.state.doc.content.content].map(n => n.textContent);
    const c = { para: paraText, paras: noteParasPM(), note: noteParasPM().join("\n"),
      repeatedWord: null, seenBook: false };
    const words = paraText.match(/[\u4e00-\u9fa5]{2,}/g) || [];
    for(const w of words){ if(paraText.split(w).length - 1 >= 3){ c.repeatedWord = w; break; } }
    if(!c.para || c.para.length < 12) return;
    const pool = [];
    RULES.forEach(r=>{ if(r.when(c)) for(let i=0;i<r.weight;i++) pool.push(r); });
    if(!pool.length) return;
    const rule = pool[Math.floor(Math.random()*pool.length)];
    const payload = rule.make(c);
    if(say(payload)) state.lastAI = Date.now();
    return;
  }
}
```

(`alongside-notes.html` lines 2081-2103.) Four guards and one early return define every "no, I won't speak" outcome:

1. **`mode === "quiet"`** → silent. Quiet mode is a hard wall; nothing else inside the function executes in quiet mode.
2. **`state.generating`** → silent. While a real-model request is in flight, a comment would compete with the user's stream and confuse the output.
3. **`!useRealAPI()`** → silent. The host refuses to simulate caring when no real model is configured: there's no "fake concern" path. (`addAIMsg` is still reachable via the separate `noModelNotice()` path which is the *honest placeholder*; see §5.)
4. **`Date.now() - state.lastAI < COOLDOWN[state.mode]`** → silent. This is the throttle that keeps an engaged companion from firing on every paragraph break.

After the gates, three more "no" branches short-circuit:

- **`!c.para || c.para.length < 12`** — too short to interpret; the heuristic floor at 12 chars is also what prevents the rule from firing on prose like "嗯…" or stray punctuation.
- **`!pool.length`** — no rule matched; the engine has nothing to say, so it says nothing.
- **`say(payload)` returns false** — `say()` itself dedupes against identical bodies already in the bubble; if the exact same rule body is already on screen, it silently no-ops without bumping `state.lastAI` (`alongside-notes.html` lines 1953-1956).

Only on success does `state.lastAI = Date.now()` run (line 2100), which is what the cooldown compares against next time.

### The `say()` dedup

`say()` is a thin wrapper around `addAIMsg` that does exactly one extra check (`alongside-notes.html` lines 1952-1961):

```js
function say({ quote, body }){
  const alreadyShown = [...bThread.querySelectorAll(".b-msg:not(.user)")]
    .some(m => m.dataset.messageBody === (body || ""));
  if(alreadyShown) return false;
  addAIMsg({ quote, body, meta:{kind:"proactive_comment"} });
  if(state.collapsed) orb.classList.add("has-new");
  mascotTalk();
  return true;
}
```

The check `.dataset.messageBody === body` is strict-equality against the dataset filled in `addAIMsg` (line 1639: `m.dataset.messageBody = body || ""`). Because the seven `RULES.make()` outputs are *literal strings* (not templates), this dedup is reliable — it stops the same template from re-firing on the same paragraph, which matters when the user sits on the same paragraph typing slowly without tripping a fresh pause. The `mascotTalk()` call flips the mascot to "talk" for 2.8 s, the same animation timing as real replies (`alongside-notes.html` line 1339).

## 4. Cooldown per mode — and why quiet is `Infinity`

The whole per-mode rhythm lives in three constants (`alongside-notes.html` line 1090):

```js
const PAUSE_MS = 2200;
const COOLDOWN = { quiet: Infinity, companion: 24000, active: 11000 };
```

| Mode | Mascot | Cooldown | `maybeComment` runs? | Notes |
| --- | --- | --- | --- | --- |
| `quiet` | `sleep` | n/a (effectively never) | no — first gate returns | The user explicitly opted out; also blocks `startupGreeting` and `refreshBtn`-triggered greetings (see §5). |
| `companion` (default) | `listen` | 24 s | yes | The "watchful friend" default; once per ~24 s as long as a rule keeps matching. |
| `active` | `listen` | 11 s | yes | Closer to "chatty"; ~half the cooldown. |

The cooldown is a single value compared against `state.lastAI` (line 2084). `state.lastAI` starts at 0 (`alongside-notes.html` line 1065) so the very first `maybeComment()` call always passes the gate; thereafter it is only updated inside `maybeComment` (line 2100) and at the end of `startupGreeting` (line 3977), where the opening greeting counts as an AI utterance and arms the cooldown too — the user does not get an opening greeting and a proactive comment two seconds later.

### `Infinity` is a tell

`quiet: Infinity` is an intentional unused slot: since `mode === "quiet"` is checked *first*, the cooldown is never actually evaluated in quiet mode. Writing `Infinity` instead of, say, `0` makes the contract explicit at the constant — the row is reserved for quiet mode and a future refactor that lifts the `mode === "quiet"` check would still produce "quiet has no throttle rather than always throttling".

## 5. Quiet Mode — what it actually blocks

Quiet mode is the most thoroughly guarded entry point. The same prefix `state.mode === "quiet"` is checked across six distinct paths, and the check is repeated per-path rather than centralised because the optimisation needed varies (some paths return immediately, others need `setMascot` to flip to `sleep`):

| Where | Line | Effect |
| --- | --- | --- |
| `maybeComment` first line | 2082 | No proactive comment, ever. |
| `startupGreeting` early return | 3949 | No opening greeting. |
| `refreshBtn` `#refreshBtn` handler | 1508 | Refresh clears the bubble but skips the re-read greeting. |
| Mode switch toast | 2257 | Toast text: "我安静了，划选或直接找我说话". |
| Mode switch mascot flip | 2255 / 1339 / 3975 | Mascot locked at `sleep` until mode leaves quiet (auto-revert in `mascotTalk` and at startup greeting close). |
| Default initial toggle state | 2255 | Quiet clicks immediately flip mascot to `sleep`. |

What quiet mode does **not** block:

- **Selection-driven `聊聊这句` and `bubble` placeholders.** The `selectionchange` listener (lines 2107-2161) runs regardless of mode, so the user can still select text and explicitly invoke the AI; it's the *proactive* path that is silenced.
- **Manual messages** typed in the bubble — `send()` does not check mode.
- **Tool calls initiated by explicit user messages** — once the user says "改一下这条", the whole tool round runs.

The mode switch is just `state.mode = b.dataset.mode; syncModeUI(); setMascot(...); saveAll(); showToast(...)` (`alongside-notes.html` lines 2251-2259); it persists via `localStorage["alongside.mode"]` and re-hydrates in `loadNote()` (line 1274-1275: `if(m && COOLDOWN.hasOwnProperty(m)){ state.mode = m; syncModeUI(); }`). The `COOLDOWN.hasOwnProperty(m)` guard means a typo in storage (e.g. an old "coexist" key) is silently ignored — the default `companion` wins on next boot.

## 6. The `proactive_comment` meta kind — stale comments never poison context

The whole "AI in the room" contract could be undermined if a heuristic utterance ever leaked into a real-model request. Two pieces of the host combine to make that impossible:

1. **`addAIMsg` is called with `meta:{kind:"proactive_comment"}`** from `say()` (`alongside-notes.html` line 1957). `addAIMsg` then logs that payload through `logExchange("assistant", { text, quote, meta })` on line 1651 — proactive comments **are** persisted to the SQLite message log via `POST /api/messages`.
2. **`fetchHistory` filters them out at read time** (`alongside-notes.html` lines 2875-2880):

```js
if(m.role === "assistant" && m.text){
  let meta = null;
  try{ meta = m.meta ? JSON.parse(m.meta) : null; }catch(e){}
  if(meta?.kind === "tool_claim" || meta?.kind === "proactive_comment"
     || meta?.ok === false || !meta?.kind) continue;
  out.push({ role: "assistant", content: m.text });
}
```

A comment with `meta.kind === "proactive_comment"` simply never reaches the assembled `messages` array; only `assistant` rows with a real `meta.kind` like `response` or `response_after_tool` do. The `epoch` field that `logExchange` stamps on every payload (`alongside-notes.html` line 1596) is what defends the same filter against the **tool-results** branch — if a tool result message embedded old block IDs from a previous document generation, those are rewritten to a "stale" notice (`alongside-notes.html` lines 2850-2864) instead of poisoning the model with a "current" ID list it cannot actually find.

The same `meta.kind` tag is used by `noModelNotice()` (`alongside-notes.html` lines 2366-2376), but with `skipLog: true` to suppress persistence entirely. That's how the honest "I have no model wired up" line stays out of the database too: `logExchange` would otherwise store a fake model reply that `fetchHistory` could only filter at read time, which would still leave dead rows. The dual approach lets the host pick the cheaper path per call site:

| Source | Persists? | Filtered at read? | Rationale |
| --- | --- | --- | --- |
| `say(payload)` (proactive comment) | yes | yes (`proactive_comment`) | Replay-only — `restoreHistory` and bubble re-render need the row to know what to redraw. |
| `noModelNotice()` (no-model notice) | no (`skipLog: true`) | n/a | No replay needed; the bubble redraws fresh each session, and the "first vs subsequent" wording is gated by `state.noModelTold`, not by history. |
| Real-model reply (`addAIMsg` with no special meta) | yes (`response`) | no | Goes to the model next round as legitimate conversation. |

Both pieces of the contract matter at once: persistence alone would let the heuristic rule's *literal text* survive into the model's next reply ("As I said earlier, the recurring word '累' is your real signal…"), where the model would treat it as a prior assistant turn and build on it. Without the filter, every stale proactive comment becomes a future hallucination seed.

## 7. Where the watcher watches from

The user-visible affordances are deliberately minimal — the `[data-mode=…]` button strip in the header (`alongside-notes.html` lines 815-819):

```html
<div class="mode-switch" id="modeSwitch" title="AI 陪伴的程度">
  <button data-mode="quiet">安静</button>
  <button data-mode="companion" class="on">陪伴</button>
  <button data-mode="active">活跃</button>
</div>
```

and the `bWatch` line in the bubble head that displays the live note title and word/paragraph count (`updateWatch` at lines 1343-1355). Neither shows up in the bubble as a "talking" channel — there is no "AI is currently commenting" indicator and no trailing dots during `maybeComment`'s decision-making. The whole pipeline is supposed to be invisible when it decides not to speak.

## Operational references

- **Mode switch behaviour** — `alongside-notes.html` lines 2247-2259 (`syncModeUI` + click handler + toast variants per mode).
- **State init and lastAI** — `alongside-notes.html` lines 1063-1081 (the default `mode: "companion"`, `lastAI: 0`); the constants `PAUSE_MS = 2200`, `COOLDOWN = { quiet: Infinity, companion: 24000, active: 11000 }` on line 1090.
- **armPauseTimer + onPause** — `alongside-notes.html` lines 2003-2011.
- **The RULES table** — `alongside-notes.html` lines 2014-2078.
- **maybeComment implementation** — `alongside-notes.html` lines 2081-2103.
- **say() and dedup** — `alongside-notes.html` lines 1952-1961.
- **noModelNotice** — `alongside-notes.html` lines 2366-2376.
- **PM `onTransaction` arm path** — `alongside-notes.html` lines 3861-3876.
- **fetchHistory's drop rule for stale proactive comments** — `alongside-notes.html` lines 2870-2885 (especially the `continue` on line 2878) and the parallel stale-tool-result rewrite for `tool` messages on lines 2850-2864.

## Tests that exercise the path

- `docs/e2e/real-full-scenario.js` lines 186-248 ("M1 三种模式切换与吉祥物状态" and "M2 主动评论三态") — the canonical e2e: switches through quiet/companion/active, types paragraphs that satisfy specific rules, asserts that `companion` mode *does* produce a comment (~M2a on a 累 sentence), `active` mode *does* again after the 11 s cooldown (~M2b on a 明天截止 sentence), and `quiet` mode *does not* (~M2c on a similar emotional sentence). The script also reaches into `state.lastAI` and `COOLDOWN[state.mode]` (lines 235-239) to print a diagnostic dump on failure.
- `docs/audit-full-verify.js` lines 32 and 71 — the audit script pins `localStorage["alongside.mode"] = "quiet"` for the whole run so `"全程安静模式：主动评论只测第4项"`; its editor-write probe dispatches a transaction *without* `alongside-remote` so it exercises the same `armPauseTimer` → `maybeComment → quiet → return` path that real users hit.
- `docs/bughunt2-anchor-race.js`, `docs/bughunt2-undo-deep.js`, `docs/bughunt2-xss-perf.js`, `docs/bughunt2-xss2.js` — all set `alongside.mode = "quiet"` on launch (line 18 in each) to keep the proactive path silent during their respective adversarial probes; they rely on the quiet-mode wall that §5 documents to avoid noise that would complicate assertions.

## Failure modes and intentional non-features

- **Quiet mode *plus* a freshly-typed paragraph that hits a weight-4 rule.** The `mode === "quiet"` early return on line 2082 wins; the comment never lands. By design.
- **Custom-mode "coexist" referenced in older docs does not exist.** Only `quiet | companion | active` (line 1090, 1275, 2252). `loadNote()`'s `COOLDOWN.hasOwnProperty(m)` check (line 1275) silently rejects any other value.
- **The `seenBook` flag is dead code.** Set `false` (line 2090), referenced in rule #3, never written elsewhere. Future single-fire-per-title behaviour would live here.
- **`onTransaction` arm-pause-with-no-stale-check.** A long paste that was done by the user (not the model) will still arm the pause timer and can produce a comment. The `alongside-remote` meta only suppresses *tool-driven* writes, not user-driven ones of any length.
- **Cooldown comparison is wall-clock.** `Date.now()` based; tab sleep or system clock jumps bigger than `COOLDOWN[state.mode]` will briefly change behaviour. Not load-bearing.
- **Quiet mode does not affect `startupGreeting`'s mascot flip — only the greeting itself.** The mascot still flips to `thinking` then back, which means the bubble still shows the "thinking" indicator for ~1 s after mode change in some race windows (`alongside-notes.html` lines 3949-3975).
