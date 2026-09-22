---
type: workflow
title: Streaming Chat, &lt;think&gt; Stripping, Idle Timeout, Cancellation
description: How alongside posts an OpenAI-compatible chat completion, parses SSE chunks while stripping cross-boundary &lt;think&gt;...&lt;/think&gt; from reasoning models, aborts silent streams after a configurable idle timeout, and routes AbortController signals from the manual stop button, workspace switches, and user edits of the editor.
tags: [streaming, sse, think, reasoning-models, idle-timeout, abortcontroller, cancellation, finish-reason, empty-body, continuation, max-tokens, generation-stopped, send-button, base-history]
sources:
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-d60a7d7013dfda2ca53618c6
    resource: repo://docs/regression-audit-fixes.js
  - id: openwiki-source-d6ebdedb6ec5512d02e8bc36
    resource: repo://docs/regression-chat-controls.js
  - id: openwiki-source-9e1aff4a03a749dbf9025278
    resource: repo://docs/regression-tool-continuation.js
  - id: openwiki-source-20ee389e00599480074c5db4
    resource: repo://docs/repair-acceptance-current.md
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# Streaming Chat, &lt;think&gt; Stripping, Idle Timeout, Cancellation

The host's chat surface in alongside-notes.html calls a single function — `callRealAPI(userText, quote, onDelta, options)` (alongside-notes.html lines 4155 to 4341) — for both the user-facing send path and the recursive continuation after `tool_calls` have executed. That function owns six concerns this page documents:

1. The cross-chunk `&lt;think&gt;…&lt;/think&gt;` stripper that keeps reasoning models' chain-of-thought out of the visible reply.
2. The SSE parser that accumulates `content` deltas and `tool_calls` deltas from chunked `data:` lines.
3. The stream-idle timeout that aborts a silent provider.
4. The `finish=length` vs truly empty body distinction and the corresponding user-facing copy.
5. The two-controller abort architecture (`state.generationAbort` for the foreground turn, `state.activeAbort` for the in-flight request) and the four places that signal cancellation (manual stop, workspace switch, user edit, stream-idle timeout).
6. The synthetic `（继续完成当前工具任务）` user message and the `baseHistory` continuation plumbing that bridges a tool round into its follow-up request.

The page also covers the supporting machinery — `beginGenerating` / `stopGenerating` / `finishGenerating`, the three-state `#bSend` button, the `GenerationStopped` error convention, and `showGenerationStopped` — because none of the streaming contract is reachable without them.

## Request envelope and dual-mode dispatch

`callRealAPI` always POSTs to `/chat/completions` (alongside-notes.html lines 4193 to 4215) with the same body shape; the only switch between streaming and non-streaming is `stream: !!onDelta` (alongside-notes.html line 4213):

```text
{ model, messages: [system, ...history, ...(continuation ? [] : [user])],
  tools: options.readOnly ? TOOLS.filter(t => DISCUSSION_TOOLS.has(t.function.name))
        : (options.noTools ? undefined : TOOLS), tool_choice: "auto",
  max_tokens: Number(c.max_tokens) || 16384, temperature: 0.7, stream: !!onDelta }
```

(alongside-notes.html lines 4201 to 4214, condensed.) The four options change the wire envelope, not the streaming parser:

- `options.readOnly` — adds the `【本轮只读陪伴】` prefix to the system prompt (alongside-notes.html line 4174) and restricts `tools` to the `DISCUSSION_TOOLS` subset (e.g. `read_workspace`, `search_notes`, but not `edit_workspace` / `save_note` / `set_title` / `insert_image`) via `TOOLS.filter(...)` (alongside-notes.html line 4208).
- `options.noTools` — strips both the `tools` and `tool_choice` fields entirely (alongside-notes.html line 4208).
- `options.continuation` — omits the per-turn user prepend (alongside-notes.html line 4206), because the synthetic user message is already in `historyOverride`.
- `options.signal` — the external abort source (see [Cancellation architecture](#cancellation-architecture-stategenerationabort--stateactiveabort)); defaults to `state.generationAbort?.signal` (alongside-notes.html line 4156).
<!-- openwiki: broken internal link [#stream-idle-timeout] heading anchor "stream-idle-timeout" does not exist in /openwiki/workflows/streaming-and-think.md. Fix the href or restore the target, then delete this comment. -->
- `options.streamIdleMs` — overrides the default 60-second idle timeout (see [Stream-idle timeout](#stream-idle-timeout)).

Three knobs are sourced from `localStorage["alongside.cfg"]` via `cfg()` (alongside-notes.html lines 3335 to 3337): `base`, `key`, `model`, plus an optional `max_tokens` field the chat save path does not currently expose in the UI but is honoured if present. The `max_tokens` default was bumped from `4000` to `16384` after `docs/repair-acceptance-current.md:49` documented that reasoning models spent the smaller budget inside `&lt;think&gt;` and reported `finish_reason=length` against zero visible content.

Identity guarding changed shape: instead of snapshotting `{noteUid, revision, session}` and comparing strings, `callRealAPI` now captures `workspaceScope` (alongside-notes.html lines 1411, 4169) — a lane-keyed identity guard built on top of `state` — and calls `contextIdentity.current()` after `readNoteAgreement` (line 4172) and after `fetchHistory` (line 4177). A drift throws `"workspace context changed before request; retry"` before the POST, which keeps the model from answering under an identity it did not see. The trailing-duplicate-user-row check (alongside-notes.html lines 4179 to 4182) still runs — it pops a final user row only when `last.content === userText`, which now only fires for the non-continuation path because `continuation` skips the prepend.

The non-streaming branch (alongside-notes.html lines 4222 to 4235) reads the single JSON `choices[0].message`, runs `stripThink(msg.content)` (alongside-notes.html lines 4229, 4234) before either returning `{ toolCalls, body, baseHistory }` (alongside-notes.html line 4231) or falling back to `emptyBodyNotice(finishReason)` when the body is empty (alongside-notes.html line 4234). `baseHistory` is `null` for continuation requests and `[...history, {role:"user", content:contextMsg}]` otherwise (alongside-notes.html line 4188) — the round's complete conversation base that the tool round hands to itself so the continuation does not re-read the persisted log (`docs/regression-tool-continuation.js`). The streaming branch is the one that owns chunked parsing and is the focus of the next sections.

## SSE parser with cross-chunk &lt;think&gt; stripping

After the response headers pass, the streaming branch opens a `ReadableStream` reader (alongside-notes.html lines 4240 to 4241) and runs two cooperating loops:

1. **`feed(chunk)`** (alongside-notes.html lines 4248 to 4268) treats `chunk` as a UTF-8 fragment of the model's full `content` output and walks the accumulated `raw` buffer left-to-right looking for `&lt;think&gt;` and `&lt;/think&gt;`. The `tailLen(s, tag)` helper (alongside-notes.html lines 4243 to 4247) is the cross-boundary trick: it returns the length of the longest suffix of `s` (up to `tag.length - 1`) such that `tag.startsWith(suffix)` — so a `<thi` chunk followed by an `nk>` chunk does not get treated as visible text and pushed to the bubble, because the trailing `<thi` is held back until the next read. The symmetric case inside an open think block (alongside-notes.html line 4254) keeps a suffix that could grow into `&lt;/think&gt;`, and the opener case (alongside-notes.html lines 4259 to 4261) keeps a suffix that could grow into `&lt;think&gt;`.

   Incremental emission is the change worth noting: `visible` is accumulated as soon as raw text leaves a known-safe region (alongside-notes.html lines 4260, 4264), and a per-call `dirty` flag (alongside-notes.html lines 4250, 4267) gates `onDelta(visible)` so the callback only fires when visible actually grew. The `feed` comment at alongside-notes.html lines 4238 to 4239 is the rule: "跨 chunk 安全的 &lt;think&gt; 剥离：标签可能被 chunk 边界切开（如 '<thi'+'nk>'），始终保留可能是标签前缀的尾缳到下一 chunk 再判定".

2. **`consumeSSELine(line)`** (alongside-notes.html lines 4270 to 4292) accepts `data:` lines only, treats `[DONE]` as a no-op terminator, and JSON-parses the payload. Three fields are extracted: `choices[0].finish_reason` (stored on the outer `finishReason` — alongside-notes.html line 4277), `choices[0].delta.tool_calls` (concatenated by `index` into a single `toolCalls` array — alongside-notes.html lines 4279 to 4288), and `choices[0].delta.content` (handed to `feed` — alongside-notes.html lines 4289 to 4290). Lines that fail to parse increment `sseParseFails` and are logged with `dlogErr("SSE", ...)` (alongside-notes.html line 4291); they do not abort the stream.

   Tool-call accumulation uses the OpenAI streaming convention of `tc.index` to identify a parallel call: `const idx = tc.index != null ? tc.index : 0` (alongside-notes.html line 4282) defaults to `0` for providers that omit `index`. Each fragment is concatenated by field — `id` (assigned, not concatenated — alongside-notes.html line 4284), `function.name` (alongside-notes.html line 4285), and `function.arguments` (alongside-notes.html line 4286) — so a single tool-call entry is built incrementally from many small deltas.

Two end-of-stream disciplines matter:

- The reader's `TextDecoder` is flushed explicitly at `done` (alongside-notes.html line 4309) so multi-byte characters that fell on a chunk boundary are not lost, and any unterminated SSE line is handed to `consumeSSELine` after the buffer trim (alongside-notes.html line 4310). The `docs/regression-audit-fixes.js:724` check (`"SSE EOF 尾包不丢失"`) pins this: a fake `/eof` route returns `尾包` without a trailing newline and the test asserts the visible body is exactly `尾包`.
- After the loop, any leftover `raw` that was sitting inside an unclosed `&lt;think&gt;` is dropped (alongside-notes.html line 4311); "EOF 冲刷；未闭合的 &lt;think&gt; 内容不外泄" is the rule. A second-pass regex strip at alongside-notes.html line 4326 (`/&lt;think&gt;[\s\S]*?&lt;\/think&gt;/g` and `/&lt;think&gt;[\s\S]*$/`) is the safety net that catches anything `feed` could not, including anything still in `raw` (the `(visible || raw)` choice lets the stripper cover both paths).

A diagnostic line is emitted at alongside-notes.html lines 4321 to 4324 (`dlogRes("stream", "chunks=... | 解析失败=... | finish=... | visible=...字 | raw=...字" + toolCalls + visibleEmpty ? raw:""))`) so operators can confirm a reasoning model actually emitted `raw` thinking content versus truly returning nothing.

`stripThink` (alongside-notes.html lines 4343 to 4345) is the non-streaming equivalent — the same regex pair — and is applied to the final body in `aiRespond` (alongside-notes.html line 2730), the post-tool continuation reply (alongside-notes.html line 2916), the proactive summarisation entry (alongside-notes.html line 1562), and both non-streaming return paths in `callRealAPI` (alongside-notes.html lines 4229, 4234).

## Stream-idle timeout and abort lifecycle

The idle timeout is a per-read race, not a wall-clock timeout over the whole response. After the response headers have arrived (guarded by `apiFetch`'s own `timeoutMs: 180000`, alongside-notes.html line 4199), each iteration of the reader loop races `reader.read()` against a `setTimeout(reject(new Error("stream timeout")), idleMs)` (alongside-notes.html lines 4294 to 4305):

```js
const idleMs = Math.max(Number(options.streamIdleMs) || 60000, 1000);
…
packet = await Promise.race([
  reader.read(),
  new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("stream timeout")), idleMs); }),
]);
```

The 60 s default and the 1 s floor are documented at alongside-notes.html line 4293. On a timeout the code path is: `try { await reader.cancel(err.message) } catch (e) {}`, `requestCtrl.abort(err)`, rethrow — so the per-call `requestCtrl` (alongside-notes.html line 4158) cancels both the underlying `fetch` and the reader pipe (alongside-notes.html lines 4302 to 4304). The error message is the literal `"stream timeout"`, which `friendlyError` (alongside-notes.html lines 2931 to 2947, regex at line 2935) maps to a user-friendly "模型响应超时了…" via the rule `/abort|timeout|timed out/i`.

`docs/regression-audit-fixes.js:715-727` pins the contract: the `hang` fake route opens an SSE chunk and never sends another; the test asserts both `error` matches `/stream timeout/` and `elapsed < 3000` when `streamIdleMs: 1000`. Because the race fires on the first read attempt, the abort lands within roughly one idle-window plus a few ticks — the same window the production default would surface as a 60-second silence.

The `options.streamIdleMs` knob is also how the SSE regression tells the EOF and `finish=length` routes to use the same 1 s idle cap without timing out a normal stream (`docs/regression-audit-fixes.js:717-720`).

## finish=length vs truly empty body

When the stream finishes without `tool_calls` and the visible body is empty (alongside-notes.html lines 4326 to 4332), the host must distinguish a `finish_reason === "length"` truncation from a provider that legitimately returned nothing. The user-facing copy and the diagnostic log are picked from `finishReason`:

```text
emptyBodyNotice("length")  →  "这次回复达到了模型输出长度上限，思考还没结束就被截断了。点击重发再试一次；如果反复出现，先把笔记拆短一点再让我处理。"
emptyBodyNotice(other)     →  "（模型返回为空）"
```

(alongside-notes.html lines 4347 to 4351, with the length-specific body at line 4349.)

The same branch emits two different log messages (alongside-notes.html lines 4331 to 4332): a `dlogErr("callRealAPI", "finish=length 截断（推理或输出超过 max_tokens），可见内容为空")` for truncations (with the literal prefix `"finish=length"` so operators can grep) versus a generic `"空回复! finish=… raw=…"` for everything else. `docs/repair-acceptance-current.md:49` records the user-facing reason this distinction was added: with `max_tokens: 4000`, reasoning models would burn the budget inside `&lt;think&gt;` and produce a zero-character visible body, and the previous single "模型返回为空" misled users into thinking the request had failed entirely.

`docs/regression-audit-fixes.js:725` enforces the user-facing side: `stream.len.body` must include `/长度上限|截断/` and must **not** contain the literal `"模型返回为空"`. Together with the max-tokens default check at `docs/regression-audit-fixes.js:726` (`max_tokens >= 8000`), the test guarantees both halves of the same fix.

## Cancellation architecture: `state.generationAbort` + `state.activeAbort`

Cancellation is layered on two AbortControllers that live on `state`, plus a per-call `requestCtrl` inside `callRealAPI`. Reading the layer from outside in:

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart LR
  user([User clicks 停止生成]) --> bsend
  bsend[bSend click handler<br/>alongside-notes.html:2961-2967] --> stopGen
  stopGen[stopGenerating<br/>alongside-notes.html:1443-1450] --> genAbort
  stopGen --> actAbort

  load[toolLoadNote<br/>alongside-notes.html:5286-] --> actAbort
  new[toolNewNote<br/>alongside-notes.html:5430-] --> actAbort
  tr[Editor onTransaction<br/>alongside-notes.html:5656-5659] --> actAbort

  genAbort[state.generationAbort<br/>AbortController on state<br/>created in beginGenerating] -- signal.addEventListener abort --> reqCtrl
  actAbort[state.activeAbort<br/>per-call requestCtrl<br/>assigned in callRealAPI:4161] -.-> reqCtrl

  reqCtrl[requestCtrl<br/>alongside-notes.html:4158] --> fetch[fetch with requestCtrl.signal]
  reqCtrl --> reader[reader loop Promise.race]

  finish[finishGenerating<br/>alongside-notes.html:1468-1474] --> actAbort
  finish --> genAbort
```

*Caption: the foreground abort path — one source (the user) reaches both controllers; three sources (workspace switch, workspace edited, finish cleanup) reach `state.activeAbort` directly; the per-call `requestCtrl` translates both into the underlying `fetch` signal and the SSE reader race.*

| Slot | Created by | Scope | Held by |
| --- | --- | --- | --- |
| `state.generationAbort` | `beginGenerating()` (alongside-notes.html lines 1436 to 1441) | One per foreground turn (`send` → `finishGenerating`/`aiRespond`). Reset to `null` in `finishGenerating` (line 1472). | The turn itself — never per-call inside `callRealAPI` |
| `state.activeAbort` | `callRealAPI` (line 4161) | One per in-flight HTTP request. Cleared by `releaseRequest` (lines 4162 to 4165) only if the slot still holds the same controller. | The current `requestCtrl` for the current round |
| `requestCtrl` | `callRealAPI` (line 4158) | Local to one `callRealAPI` call. Forwarded into `fetch` and the reader-loop `Promise.race`. | None after return — the function's `releaseRequest` clears `state.activeAbort` if identity matches |

The reason the foreground uses **two** slots instead of one is the tool-round recursion: while `handleToolCalls` is mid-tool (depth ≥ 1), a separate `callRealAPI` may be in flight as the continuation, but the foreground `stopGenerating` must still reach it. Both controllers are signalled together (alongside-notes.html lines 1447 to 1448) so any in-flight `callRealAPI` aborts regardless of which round it belongs to. The `state.generationAbort` → `requestCtrl` chain is plumbed at `callRealAPI` setup time (alongside-notes.html lines 4156 to 4160):

```js
const signal = options.signal || state.generationAbort?.signal;
signal?.throwIfAborted();
const requestCtrl = new AbortController();
const cancel = () => requestCtrl.abort(signal.reason);
signal?.addEventListener("abort", cancel, {once:true});
state.activeAbort = requestCtrl;
```

When the external `signal` aborts, `cancel()` translates it into `requestCtrl.abort(signal.reason)`, propagating the *same reason object* (`name: "GenerationStopped"`) into the per-call controller and onward into `fetch` and the reader loop. The outer `try/catch/finally` at alongside-notes.html lines 4336 to 4340 then re-throws `signal.reason` directly so the caller sees the original `Error` (with `.name === "GenerationStopped"`), not a generic `AbortError`.

`finishGenerating()` (alongside-notes.html lines 1468 to 1474) is the reset path: it aborts whatever is still in `state.activeAbort` (defensively — the slot is normally already cleared by `releaseRequest` from `callRealAPI`'s `finally`), nulls both `state.activeAbort` and `state.generationAbort`, and calls `syncSendButton()` to restore the icon.

## The manual stop button and the `GenerationStopped` convention

The `#bSend` button has three visual states, switched by `syncSendButton()` (alongside-notes.html lines 1426 to 1435) which reads `state.generating` and the abort signal's `aborted` flag:

| State | Title / aria-label | Disabled | Icon |
| --- | --- | --- | --- |
| Idle | `"发送"` | no | `ph-paper-plane-tilt` (paper-plane) |
| Generating (request in flight) | `"停止生成"` | no | Filled square `&lt;rect&gt;` SVG |
| Stopping (`signal.aborted === true` but `state.generating` still `true`) | `"正在停止…"` | **yes** | Filled square (kept) |

The third state matters because `stopGenerating` is non-instant: an in-flight tool must finish settling before `callRealAPI` returns and the slot clears. While the button is locked into "正在停止…", the user cannot start a new send and the AI cannot be re-asked mid-cleanup. `docs/regression-chat-controls.js:110` pins this with `check("in-flight tool keeps stopping button disabled", await send.isDisabled() && await send.getAttribute("aria-label")==="正在停止…")`.

The click handler (alongside-notes.html lines 2961 to 2967) is the simplest possible dispatcher:

```js
bSend.addEventListener("click", ()=>{
  if(state.generating){
    stopGenerating();
    return;
  }
  send();
});
```

`stopGenerating()` (alongside-notes.html lines 1443 to 1450) is the rest:

```js
function stopGenerating(){
  if(!state.generating) return;
  const reason = new Error("用户停止生成");
  reason.name = "GenerationStopped";
  state.generationAbort?.abort(reason);
  state.activeAbort?.abort(reason);
  syncSendButton();
}
```

`isGenerationStopped(err)` (alongside-notes.html line 1442) checks `err?.name === "GenerationStopped"` and is the discriminator every caller uses:

- `send` (alongside-notes.html line 2989) — on stop, calls `showGenerationStopped()` (no `message` argument → synthesises a fresh `"已停止。已完成的操作会保留。"` row).
- `aiRespond` streaming branch (alongside-notes.html line 2725) — on stop mid-stream, calls `showGenerationStopped(m, partial)` where `partial` is the last `onDelta` value, so the in-place bubble becomes `partial + "\n\n已停止"` and the input draft is preserved.
- `aiRespond` tool branch (alongside-notes.html line 2748) — on stop during tool execution, calls `showGenerationStopped()` to drop the bubble state without an error message.
- `handleToolCalls` (alongside-notes.html line 2908) — re-throws the `GenerationStopped` error so `aiRespond`'s catch can render the stopped UI.
- `boot`'s manual re-read (alongside-notes.html line 2111) — calls `showGenerationStopped(m, m.textContent)` if the re-read was aborted.

`docs/regression-chat-controls.js:80, 88, 115` covers all three of these paths and asserts that (a) the user-visible bubble shows `"已停止"` or `partial + "\n\n已停止"`, (b) the input draft (`#bInput.value`) is preserved across the stop, and (c) the `paper-plane-tilt` icon returns after the round resets.

## Four sources of cancellation

Five call sites can abort an in-flight request. They collapse to the same three slots via three patterns: the `signal` cascade (manual stop), `state.activeAbort.abort(reason)` (workspace switch, workspace edited, finish cleanup), and `requestCtrl.abort(err)` (stream-idle timeout, which is local to one call).

| Reason | Site | Slot | User-facing effect |
| --- | --- | --- | --- |
| `"用户停止生成"` (with `name: "GenerationStopped"`) via `stopGenerating` → `bSend` click | alongside-notes.html lines 1443 to 1450 triggered by alongside-notes.html lines 2961 to 2967 | `state.generationAbort` + `state.activeAbort` | Bubble becomes `partial + "\n\n已停止"`; input draft preserved; button shows "正在停止…" then resets to "发送" |
| `"workspace switched"` from `toolLoadNote` | alongside-notes.html line 5294 | `state.activeAbort` | Cancels in-flight before saving the outgoing note; the load cannot see stale tool results for the previous note |
| `"workspace switched"` from `toolNewNote` | alongside-notes.html line 5433 | `state.activeAbort` | Same role, but for the new-note path |
| `"workspace edited"` from the editor's `onTransaction` | alongside-notes.html lines 5656 to 5659 | `state.activeAbort` | When the user (not a remote/AI write) edits the doc during a generation, the round's reply is no longer authoritative — `showToast("工作区已变化，已停止旧上下文回复")` surfaces the reason to the user |
| `"stream timeout"` from the reader race | alongside-notes.html lines 4302 to 4304 | Local `requestCtrl` (does **not** touch `state.activeAbort`) | `reader.cancel(err.message)` + `requestCtrl.abort(err)` + rethrow → `friendlyError("…模型响应超时了…")`; the foreground slot is then released by `callRealAPI`'s normal `finally` |

The `"workspace edited"` guard at alongside-notes.html line 5656 is the one that distinguishes user edits from agent writes: the predicate

```js
if(!tr.getMeta("alongside-remote") && !state.toolExecuting && !state.systemReplacing && state.generating && state.activeAbort){
  state.activeAbort.abort("workspace edited");
  showToast("工作区已变化，已停止旧上下文回复");
}
```

skips the abort when the transaction's meta was set by a remote write, when a tool is mid-execution, when the editor is mid-`setEditorHTML`, or when nothing is generating. The `!state.toolExecuting && !state.systemReplacing` guards prevent aborting our own in-flight writes from triggering a self-abort. The `alongside-remote` meta flag is also used to suppress `saveAll`, `onPossibleUserEdit`, and `enforceProposalGuard` in the same `onTransaction` body (alongside-notes.html lines 5660 to 5667). The companion silence is `state.switchingWorkspace` (which now lives at alongside-notes.html line 1408), set around `setEditorHTML` to suppress saves while a workspace commit is in flight.

`apiFetch` (alongside-notes.html lines 3225 to 3250) is a separate layer: it owns the response-header `timeoutMs` timer (default `15000` for ordinary calls; `180000` for chat — alongside-notes.html line 4199) and merges a caller-supplied `signal` via a one-shot `addEventListener("abort", () => ctrl.abort(signal.reason), {once:true})` (alongside-notes.html lines 3230 to 3232). The `signal: requestCtrl.signal` passed at alongside-notes.html line 4200 is what threads the manual-stop and workspace-switch reasons into the underlying `fetch` — so clicking "停止生成" not only rejects the parser, it tears down the network request as it tries to drain. `apiFetch` also rebuilds `fetch`'s URL via `new URL(url, BRIDGE_URL)` (alongside-notes.html lines 3227 to 3228) so paths starting with `/` get the bridge prefix and full URLs (e.g. `chat/completions`) pass through — the chat path uses a full URL constructed in `callRealAPI`.

The `generationRead(promise, signal)` helper at alongside-notes.html lines 1452 to 1460 is the in-turn primitive for racing any auxiliary read against the abort signal: it rejects with `signal.reason` if the signal fires before the wrapped promise settles, used at `callRealAPI` for `readNoteAgreement` (line 4170) and `fetchHistory` (line 4175) so an abort mid-preparation does not start a request (`docs/regression-chat-controls.js:94-101` pins this with `check("stop during preparation prevents model request", calls.length===n)`).

## Continuation: `baseHistory`, `toolHistory`, and the "继续完成当前工具任务" user message

After a tool round executes, `handleToolCalls` (alongside-notes.html lines 2853 to 2928) builds a self-contained `toolHistory` and recurses into `callRealAPI` with `continuation: true` and `historyOverride: toolHistory` (alongside-notes.html lines 2903 to 2905). Three things have to be true for the continuation to behave like the same conversation to the provider:

1. **The conversation base is preserved.** The initial `callRealAPI` returns `baseHistory = [...history, {role:"user", content:contextMsg}]` (or `null` for continuation, line 4188). `aiRespond` (alongside-notes.html line 2744) threads it into `handleToolCalls` as `toolHistory: reply.baseHistory || []`. Inside `handleToolCalls` (alongside-notes.html line 2895), `toolHistory` is taken as-is when non-empty, and only synthesised from scratch when empty. The new `assistant(tool_calls)` and each `tool(result)` are appended (lines 2896 to 2897). This is the load-bearing contract `docs/regression-tool-continuation.js` verifies: a prior regression where `historyOverride` *replaced* `fetchHistory` instead of extending it caused the model to "lose memory" of what its own previous-round message had said.

2. **The synthetic user message survives.** When `toolHistory` is built from scratch, the `requestText` (lines 2893 to 2894) starts with the quote-prefix then `"【当前用户请求，优先于全部历史】" + (ctx.userText || "（继续完成当前工具任务）")`. The literal Chinese phrase `（继续完成当前工具任务）` appears in two places: the round orchestrator's initial `ctx.userText` (alongside-notes.html line 2856) and as the per-round followup default (alongside-notes.html line 2894). It is a stand-in user turn that survives OpenAI's role-alternation requirement so the `assistant(tool_calls) → tool(result)` adjacency stays intact for the provider.

3. **The continuation request envelope omits the normal user prepend.** Because the continuation has `continuation: true`, `callRealAPI` does **not** append the `{ role: "user", content: contextMsg }` it would otherwise prepend (alongside-notes.html line 4206); the `historyOverride` already includes the synthetic user message. The `historyOverride.slice()` short-circuit at line 4175 also avoids re-reading `fetchHistory` — the entire `messages` list comes from the in-flight `toolHistory`.

The recursive call (alongside-notes.html lines 2903 to 2905) also forwards the outer signal:

```js
followup = await callRealAPI("", null, null, {
  continuation:true, session:state.session, historyOverride:toolHistory, readOnly:!!ctx.readOnly, signal:ctx.signal
});
```

so a user-stop or workspace-switch during the continuation round cascades the same way it would in the initial round.

`buildSystemPrompt` is rebuilt at the top of the recursive call (alongside-notes.html line 4174); the comment at alongside-notes.html lines 2891 to 2892 makes the consequence explicit: "continuation 不再重读旧 session：直接携带本轮合法工具协议，并在请求发出前由 callRealAPI 重新构建当前可见工作区系统提示。load/new 后因此立即切到新 UID." The continuation therefore sees the current note, not the one it was first asked about.

A tool throw does not tear the round apart (alongside-notes.html lines 2878 to 2882): an exception from `executeToolCall` is converted to `{ok:false, tool, error}` and emitted as a normal `tool(result)` row, so the `assistant(tool_calls) → tool(result)` adjacency stays legal even if the tool body is broken. The matching outer try/catch in `handleToolCalls` (alongside-notes.html lines 2906 to 2912) re-wraps anything that escapes the tool layer; the inner check `if(isGenerationStopped(err)) throw err` (line 2908) makes sure a user-stop propagates without being repackaged as a tool error.

## End-to-end sequence

```mermaid
sequenceDiagram
  participant U as User
  participant H as Host
  participant E as Editor Island
  participant M as Model provider

  U->>H: send
  H->>H: beginGenerating — state.generationAbort created
  H->>H: syncSendButton — 发送 → 停止生成
  H->>M: POST /chat/completions (stream:true, signal:requestCtrl.signal, timeoutMs:180000)

  alt headers never arrive
    H-->>H: apiFetch timer fires, abort(timeout)
  end

  loop reader loop
    M-->>H: SSE chunk(s)
    H->>H: consumeSSELine then delta.tool_calls, delta.content into feed() then strip &lt;think&gt; across chunks
    H->>H: visible accumulator grows, onDelta(visible) fires when dirty
    H->>U: onDelta(visible), bubble text grows
    alt stream idleMs window passes without new chunk
      H-->>H: Promise.race rejects stream timeout, reader.cancel and requestCtrl.abort(err)
      H-->>U: friendlyError maps to "模型响应超时了"
    end
    alt user clicks 停止生成
      H->>H: stopGenerating aborts state.generationAbort and state.activeAbort with reason GenerationStopped
      H->>H: external signal listener forwards abort to requestCtrl
      H->>U: showGenerationStopped(m, partial) — bubble becomes "partial\n\n已停止"
      H->>U: draft preserved
    end
    alt user edits the editor (non-remote tr, !toolExecuting, !systemReplacing)
      H->>H: state.activeAbort.abort "workspace edited"
      H->>U: showToast "工作区已变化，已停止旧上下文回复"
    end
    alt toolLoadNote or toolNewNote
      H->>H: state.activeAbort.abort "workspace switched"
    end
  end

  alt finishReason set and visible is empty
    H->>H: emptyBodyNotice(finishReason). length ⇒ 截断. else ⇒ （模型返回为空）
  end

  alt tool_calls present
    H->>H: handleToolCalls. baseHistory is initial history+user. toolHistory = baseHistory + assistant(tool_calls) + tool(result)
    H->>M: recursive callRealAPI("",null,null,{continuation:true, historyOverride:toolHistory, signal})
  else final body
    H->>U: bubble shows reply
  end

  H->>H: releaseRequest clears state.activeAbort if identity matches
  H->>H: finally rethrows signal.reason if signal was aborted
  H->>H: finishGenerating clears state.activeAbort and state.generationAbort, syncSendButton — 停止生成 → 发送
```

*Caption: One round of `callRealAPI`, including the two-controller abort architecture (`state.generationAbort` + `state.activeAbort` + per-call `requestCtrl`), the four abort sources (`用户停止生成`, `workspace edited`, `workspace switched`, `stream timeout`), the `&lt;think&gt;` cross-chunk stripper in `feed()`, and the `（继续完成当前工具任务）` continuation user message.*

## Configuration and extension points

| Knob | Source | Default | Effect |
| --- | --- | --- | --- |
| `alongside.cfg.max_tokens` | `localStorage` via `cfg()` (alongside-notes.html lines 3335 to 3337) | `16384` (alongside-notes.html line 4211) | Reasoning models spend tokens inside `&lt;think&gt;`; a small budget is the most common cause of `finish=length` against an empty visible body |
| `options.streamIdleMs` | `callRealAPI` arg | `60000` (alongside-notes.html line 4293, floor `1000`) | Wall-clock the SSE parser waits between chunks before `reader.cancel` + `requestCtrl.abort("stream timeout")` |
| `timeoutMs` to `apiFetch` for chat | alongside-notes.html line 4199 | `180000` | Response-header only; the idle timeout governs the body once headers are in |
| `state.generationAbort` | created in `beginGenerating()` (alongside-notes.html line 1439), reset in `finishGenerating()` (alongside-notes.html line 1472) | `null` | The handle the user click aborts; cascades into `requestCtrl` via the listener at alongside-notes.html lines 4159 to 4160 |
| `state.activeAbort` | per-call, assigned in `callRealAPI` (alongside-notes.html line 4161), cleared identity-aware in `releaseRequest` (alongside-notes.html lines 4162 to 4165) | `null` | The handle workspace switch, workspace edited, and finish-cleanup abort |
| `options.readOnly` | `callRealAPI` arg | `false` | Prefixes `【本轮只读陪伴】` to system prompt and restricts `tools` to `DISCUSSION_TOOLS` |
| `options.noTools` | `callRealAPI` arg | `false` | Strips `tools` and `tool_choice` from the request envelope |
| `options.historyOverride` | `callRealAPI` arg | `undefined` | Replaces `fetchHistory`; used only by the tool continuation (alongside-notes.html lines 4175, 4206) |
| `options.signal` | `callRealAPI` arg | `state.generationAbort?.signal` (alongside-notes.html line 4156) | The external abort source; its `reason` is propagated into `requestCtrl.abort(signal.reason)` and re-thrown by the outer `catch` |
| `depth > 5` | `handleToolCalls` (alongside-notes.html line 2859) | `5` | Tool-round depth cap, but unrelated to abort signals |
| `showToast` reason copy | alongside-notes.html line 5658 | `"工作区已变化，已停止旧上下文回复"` | Surfaces the "workspace edited" abort reason to the user |

The two regexes in `stripThink` (alongside-notes.html line 4344) and the symmetric tail-keep logic in `feed` (alongside-notes.html lines 4243 to 4268) are the only places where reasoning-model output is allowed to be discarded silently; anything else the model produces passes through untouched. There is no `custom_strip_thinking` configuration option — the strip is always on, always the same two regexes, and the same code path runs in streaming and non-streaming modes.

## Tests that exercise this surface

- **`docs/regression-audit-fixes.js:715-727`** — the streaming assertion block, all four contract points:
  - `eof` route returns `尾包` without a trailing newline; `body === "尾包"` exercises the `TextDecoder.decode()` flush + buffer trim at alongside-notes.html lines 4309 to 4310.
  - `len` route returns `finish=length` against empty visible content; `body` includes `/长度上限|截断/` and excludes `"模型返回为空"` — the user-facing branch at alongside-notes.html lines 4326 to 4332 and `emptyBodyNotice` at alongside-notes.html lines 4347 to 4351.
  - `max_tokens >= 8000` — the bumped default at alongside-notes.html line 4211.
  - `hang` route streams an SSE chunk and stalls; `error` matches `/stream timeout/` and `elapsed < 3000` — the idle race at alongside-notes.html lines 4293 to 4305.
- **`docs/regression-2026-09.js:231-266`** — the T8/T9 group; only runs when a real model config is present. T8 calls `callRealAPI` with a `&lt;think&gt;` reasoning model, asserts no `<think` ever appears in the visible bubble and the reply is non-empty (cross-chunk strip at alongside-notes.html lines 4248 to 4268 + EOF flush at alongside-notes.html line 4311). T9 drives `new_note` and asserts `state.noteUid` matches both the on-screen title and the SQLite row.
- **`docs/regression-chat-controls.js`** — covers the three-state button, the user-stop preservation of partial text and input draft, the in-flight-tool button lock, and the stop-during-preparation contract. Specifically:
  - lines 78 to 80 — `waiting for headers shows stop square` and `stop aborts network before headers and is not an API error`.
  - lines 86 to 88 — `Enter while generating preserves draft and does not send` and `stream stop preserves partial reply and draft`.
  - lines 110 to 112 — `in-flight tool keeps stopping button disabled` and `stop prevents remaining tools and model continuation`.
  - lines 114 to 115 — `stop cancels non-streaming tool continuation without error message`.
  - line 101 — `stop during preparation prevents model request`.
- **`docs/regression-tool-continuation.js`** — pins the `baseHistory` ↔ `toolHistory` adjacency rule: a prior regression where `historyOverride` replaced `fetchHistory` (instead of extending it) caused the model to lose context in deep tool rounds (`docs/regression-tool-continuation.js:1-9`); the fix is at alongside-notes.html lines 4188, 2744, 2895.
- **`docs/repair-acceptance-current.md:49`** — the fix record that drove the `max_tokens` bump and the `finish=length` branch; the regression item labelled "focus mode + finish=length notice + max_tokens default" is one of the 37 audit regressions.

## See also

- `/openwiki/workflows/ai-tool-roundtrip.md` — the `assistant(tool_calls) → tool(result) → assistant(final)` round; how the continuation `toolHistory` is built, why `（继续完成当前工具任务）` keeps the wire shape valid, and how `reply.baseHistory` bridges the initial request into `handleToolCalls` so the continuation sees its own prior messages.
- `/openwiki/workflows/pause-and-proactive-comments.md` — the background observation controller is intentionally **not** `state.generationAbort` (and not `state.activeAbort`); it is a third, independent AbortController with its own 45 s timeout. The two foreground slots are only for the user's chat turn.
- `/openwiki/concepts/system-prompt-and-tools.md` — `buildSystemPrompt` (which `callRealAPI` calls per request) and the `DISCUSSION_TOOLS` filter that `options.readOnly` enforces.
- `/openwiki/operations/build-and-run.md` — how to set `max_tokens` and the other `alongside.cfg` knobs that reach `cfg()` at alongside-notes.html lines 3335 to 3337.
