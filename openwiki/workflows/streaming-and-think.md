---
type: workflow
title: Streaming Chat, <think> Stripping, Idle Timeout, Cancellation
description: How alongside posts an OpenAI-compatible chat completion, parses SSE chunks while stripping cross-boundary <think>…</think> from reasoning models, aborts silent streams after a configurable idle timeout, and routes AbortController signals from the manual stop button, workspace switches, and user edits of the editor.
tags: [streaming, sse, think, reasoning-models, idle-timeout, abortcontroller, cancellation, finish-reason, empty-body, continuation, max-tokens]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-d60a7d7013dfda2ca53618c6
    resource: repo://docs/regression-audit-fixes.js
  - id: openwiki-source-20ee389e00599480074c5db4
    resource: repo://docs/repair-acceptance-current.md
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Streaming Chat, <think> Stripping, Idle Timeout, Cancellation

The host's chat surface in `alongside-notes.html` calls a single function — `callRealAPI(userText, quote, onDelta, options)` (`alongside-notes.html:2887-3053`) — for both the user-facing send path and the recursive continuation after `tool_calls` have executed. That function owns five concerns this page documents:

1. The cross-chunk `<think>…</think>` stripper that keeps reasoning models' chain-of-thought out of the visible reply.
2. The SSE parser that accumulates `content` deltas and `tool_calls` deltas from chunked `data:` lines.
3. The stream-idle timeout that aborts a silent provider.
4. The `finish=length` vs truly empty body distinction and the corresponding user-facing copy.
5. The `AbortController` shared via `state.activeAbort` and the four places that signal it (manual stop, workspace switch, user edit, request-level abort).
6. The synthetic "（继续完成当前工具任务）" user message that bridges a tool round into its continuation request.

## Request envelope and dual-mode dispatch

`callRealAPI` always POSTs to `<base>/chat/completions` (`alongside-notes.html:2911-2934`) with the same body shape; the only switch between streaming and non-streaming is `stream: !!onDelta` (`alongside-notes.html:2932`):

```text
{ model, messages: [system, ...history, ...(continuation ? [] : [user])], tools: TOOLS, tool_choice: "auto",
  max_tokens: Number(c.max_tokens) || 16384, temperature: 0.7, stream: !!onDelta }
```

(`alongside-notes.html:2919-2933`, condensed.)

Three knobs are sourced from `localStorage["alongside.cfg"]` (`alongside-notes.html:2379-2385`, `3185-3192`): `base`, `key`, `model`, and an optional `max_tokens` override. The `max_tokens` default was bumped from `4000` to `16384` after `docs/repair-acceptance-current.md:49` documented that reasoning models spent the smaller budget inside `<think>` and reported `finish_reason=length` against zero visible content.

`callRealAPI` also snapshots `{noteUid, revision, session}` (`alongside-notes.html:2889`) and re-checks them after `fetchHistory` and `buildSystemPrompt` return (`alongside-notes.html:2893-2894`); if any differ the request throws before POSTing, which keeps the model from answering under an identity it did not see.

The non-streaming branch (`alongside-notes.html:2941-2953`) reads the single JSON `choices[0].message` and runs `stripThink(msg.content)` before either returning `{ toolCalls, body }` (line `2947`) or falling back to `emptyBodyNotice(finishReason)` when the body is empty (line `2952`). The streaming branch is the one that owns chunked parsing and is the focus of the next sections.

## SSE parser with cross-chunk <think> stripping

After the response headers pass, the streaming branch opens a `ReadableStream` reader (`alongside-notes.html:2958-2959`) and runs two cooperating loops:

1. **`feed(chunk)`** (`alongside-notes.html:2966-2986`) treats `chunk` as a UTF-8 fragment of the model's full `content` output and walks the accumulated `raw` buffer left-to-right looking for `<think>` and `</think>`. The `tailLen(s, tag)` helper (`alongside-notes.html:2961-2964`) is the cross-boundary trick: when no `<think>` boundary is found in the current buffer, the function keeps the suffix of length up to `tag.length - 1` so a `<thi` chunk followed by an `nk>` chunk does not get treated as visible text and pushed to the bubble. The symmetric case for `</think>` (line `2972`) keeps a suffix that could grow into the closing tag. The visible delta is then pushed out via `onDelta(visible)` (`alongside-notes.html:2985`).

   The comment at `alongside-notes.html:2956-2957` is the rule: "跨 chunk 安全的 <think> 剥离：标签可能被 chunk 边界切开（如 '<thi'+'nk>'），始终保留可能是标签前缀的尾缳到下一 chunk 再判定".

2. **`consumeSSELine(line)`** (`alongside-notes.html:2988-3009`) accepts `data: ` lines only, treats `[DONE]` as a no-op terminator, and JSON-parses the payload. Three fields are extracted: `choices[0].finish_reason` (stored on the outer `finishReason`), `choices[0].delta.tool_calls` (concatenated by `index` into a single `toolCalls` array — `alongside-notes.html:2997-3006`), and `choices[0].delta.content` (handed to `feed`). Lines that fail to parse increment `sseParseFails` and are logged with `dlogErr("SSE", ...)` (`alongside-notes.html:3009`); they do not abort the stream.

Two end-of-stream disciplines matter:

- The reader's `TextDecoder` is flushed explicitly at `done` (`alongside-notes.html:3026`) so multi-byte characters that fell on a chunk boundary are not lost, and any unterminated SSE line is handed to `consumeSSELine` after the buffer trim (`alongside-notes.html:3027`). The `docs/regression-audit-fixes.js:644` check (`"SSE EOF 尾包不丢失"`) pins this: a fake `/eof` route returns `尾包` without a trailing newline and the test asserts the visible body is exactly `尾包`.
- After the loop, any leftover `raw` that was sitting inside an unclosed `<think>` is dropped (`alongside-notes.html:3028`); "未闭合的 <think> 内容不外泄" is the rule. A second-pass regex strip at `alongside-notes.html:3043` (`/<think>[\s\S]*?<\/think>/g` and `/<think>[\s\S]*$/`) is the safety net that catches anything `feed` could not, including anything stored in `raw` (the comment explains the `visible || raw` choice).

`stripThink` (`alongside-notes.html:3054-3056`) is the non-streaming equivalent that the host also applies to the final body in `send()` (`alongside-notes.html:1775`) and the post-tool continuation reply (`alongside-notes.html:1924`); it is the same regex pair.

## Stream-idle timeout and abort lifecycle

The idle timeout is a per-read race, not a wall-clock timeout over the whole response. After the response headers have arrived (guarded by `apiFetch`'s own `timeoutMs: 180000`, `alongside-notes.html:2917`), each iteration of the reader loop races `reader.read()` against a `setTimeout(reject("stream timeout"), idleMs)` (`alongside-notes.html:3011-3023`):

```js
const idleMs = Math.max(Number(options.streamIdleMs) || 60000, 1000);
…
packet = await Promise.race([
  reader.read(),
  new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("stream timeout")), idleMs); }),
]);
```

The 60 s default and the 1 s floor are documented in `alongside-notes.html:3011`. On a timeout the code path is: `await reader.cancel(err.message)`, `requestCtrl.abort(err)`, rethrow — so the same `AbortController` cancels both the underlying `fetch` and the reader pipe (`alongside-notes.html:3019-3023`). The error message is the literal `"stream timeout"` which `friendlyError` (`alongside-notes.html:1934-1950`) maps to a user-friendly "模型响应超时了…" with the rule `/abort|timeout|timed out/i`.

`docs/regression-audit-fixes.js:639-647` pins the contract: the `hang` fake route opens an SSE chunk and never sends another; the test asserts both `error` matches `/stream timeout/` and `elapsed < 3000` when `streamIdleMs: 1000`. Because the race fires on the first read attempt, the abort lands within roughly one idle-window plus a few ticks — the same window the production default would surface as a 60-second silence.

The `options.streamIdleMs` knob is also how the SSE regression tells the EOF and `finish=length` routes to use the same 1 s idle cap without timing out a normal stream (`alongside-notes.html:637-638` in the test).

## finish=length vs truly empty body

When the stream finishes without `tool_calls` and the visible body is empty (`alongside-notes.html:3043-3050`), the host must distinguish a `finish_reason === "length"` truncation from a provider that legitimately returned nothing. The user-facing copy and the diagnostic log are picked from `finishReason`:

```text
emptyBodyNotice("length")  →  "这次回复达到了模型输出长度上限，思考还没结束就被截断了。点击重发再试一次；如果反复出现，先把笔记拆短一点再让我处理。"
emptyBodyNotice(other)     →  "（模型返回为空）"
```

(`alongside-notes.html:3059-3063`, with the length-specific body at line 3061.)

The same branch emits two different log messages (`alongside-notes.html:3047-3049`): a `dlogErr("callRealAPI", "finish=length 截断…")` for truncations (with the literal prefix `"finish=length"` so operators can grep) versus a generic `"空回复! finish=… raw=…"` for everything else. `docs/repair-acceptance-current.md:49` records the user-facing reason this distinction was added: with `max_tokens: 4000`, reasoning models would burn the budget inside `<think>` and produce a zero-character visible body, and the previous single "模型返回为空" misled users into thinking the request had failed entirely.

`docs/regression-audit-fixes.js:645` enforces the user-facing side: `stream.len.body` must include `/长度上限|截断/` and must **not** contain the literal `"模型返回为空"`. Together with the max-tokens default check at `docs/regression-audit-fixes.js:643-646` (`max_tokens >= 8000`), the test guarantees both halves of the same fix.

## AbortController: four sources of cancellation

`state.activeAbort` (`alongside-notes.html:1068`) is a single slot that holds the in-flight request's `AbortController`. The `#bSend` button title flips between `"发送"` and `"停止生成"` (`alongside-notes.html:2906`, `2909`) so the same click target both sends and stops. The call site (`alongside-notes.html:1975-1982`):

```js
bSend.addEventListener("click", () => {
  if(state.generating && state.activeAbort){
    state.activeAbort.abort(new Error("用户停止生成"));
    bSend.title = "发送";
    return;
  }
  send();
});
```

`finishGenerating()` (`alongside-notes.html:1083-1088`) is the other half of the same contract — it `abort()`s whatever is in `state.activeAbort`, clears the slot, and resets the button title. The release path inside `callRealAPI` (`alongside-notes.html:2907-2910`, `2948-2952`, `3042`, `3051`) is identity-aware: it only clears `state.activeAbort` if the slot still holds `requestCtrl`, so a later abort from a different source does not accidentally clear a fresh request.

Three other call sites inject reasons into the same slot:

| Reason | Site | Effect |
| --- | --- | --- |
| `"workspace switched"` from `toolLoadNote` | `alongside-notes.html:3602` | Cancels in-flight before saving the outgoing note; the load cannot see stale tool results for the previous note |
| `"workspace switched"` from `toolNewNote` | `alongside-notes.html:3683` | Same role, but for the new-note path |
| `"workspace edited"` from the editor's `onTransaction` | `alongside-notes.html:3865-3868` | When the user (not a remote/AI write) edits the doc during a generation, the round's reply is no longer authoritative — `showToast("工作区已变化，已停止旧上下文回复")` surfaces the reason to the user |

The `"workspace edited"` guard at `alongside-notes.html:3865` is the one that distinguishes user edits from agent writes: the predicate `!tr.getMeta("alongside-remote")` skips the abort when the transaction was driven by `applyWorkspaceOps`. The companion silence is `state.switchingWorkspace` at `alongside-notes.html:3870`, which suppresses `armPauseTimer` and `saveAll` while a workspace commit is in flight.

`apiFetch`'s own `AbortController` (`alongside-notes.html:2275-2293`) is a separate layer: it owns the response-header `timeoutMs` timer and merges a caller-supplied `signal` via a one-shot `addEventListener("abort", …)`. The `signal: requestCtrl.signal` passed at `alongside-notes.html:2918` is what threads the manual-stop and workspace-switch reasons into the underlying `fetch` — so clicking "停止生成" not only rejects the parser, it tears down the network request as it tries to drain.

## Continuation: the "继续完成当前工具任务" user message

After a tool round executes, `handleToolCalls` (`alongside-notes.html:1865-1931`) builds a self-contained `toolHistory` and recurses into `callRealAPI` with `continuation: true` and `historyOverride: toolHistory` (`alongside-notes.html:1912-1914`). The recursion is the only place where `callRealAPI` runs with an empty `userText`: the synthetic message in `toolHistory` plays that role:

```text
user:        "【本轮选区，仅供本轮请求】<quote>\n【当前用户请求，优先于全部历史】（继续完成当前工具任务）"
assistant:   { content: null, tool_calls: normalized }
tool(1..N):  { tool_call_id, content: JSON.stringify(result) }
```

(`alongside-notes.html:1903-1907`, condensed.) The literal Chinese phrase `（继续完成当前工具任务）` appears at `alongside-notes.html:1868` (initial context) and `alongside-notes.html:1904` (per-round followup) — it is a stand-in user turn that survives OpenAI's role-alternation requirement so the `assistant(tool_calls) → tool(result)` adjacency stays intact for the provider.

Because the continuation has `continuation: true`, `callRealAPI` does **not** append the `{ role: "user", content: contextMsg }` it would otherwise prepend (`alongside-notes.html:2924`); the `historyOverride` already includes the synthetic user message. The `fetchHistory` adjacency rule (documented in `/openwiki/workflows/ai-tool-roundtrip.md`) then keeps the round whole on the wire and in the persisted log.

`buildSystemPrompt` is rebuilt at the top of the recursive call (`alongside-notes.html:2890`); the comment at `alongside-notes.html:1901-1902` makes the consequence explicit: "load/new 后因此立即切到新 UID". The continuation therefore sees the current note, not the one it was first asked about.

## End-to-end sequence

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
sequenceDiagram
  participant U as User
  participant H as Host (alongside-notes.html)
  participant PM as Editor Island
  participant M as Model provider

  U->>H: send() / aiRespond() / startupGreeting()
  H->>H: state.activeAbort = new AbortController()<br/>bSend.title = "停止生成"
  H->>M: POST /chat/completions<br/>(stream:true, signal, timeoutMs:180000)
  alt headers never arrive
    H-->>H: apiFetch timer fires<br/>abort("timeout")
  end
  loop reader loop
    M-->>H: SSE chunk(s) [data: …]
    H->>H: consumeSSELine → delta.tool_calls<br/>delta.content → feed() → strip <think> across chunks
    H->>U: onDelta(visible) (bubble text grows)
    alt stream idleMs w/o new chunk
      H-->>H: Promise.race rejects "stream timeout"<br/>reader.cancel + requestCtrl.abort(err)
    end
    alt user click "停止生成"
      H->>H: state.activeAbort.abort("用户停止生成")
    end
    alt user edits the editor (non-remote tr)
      H->>H: state.activeAbort.abort("workspace edited")<br/>showToast(...)
    end
    alt toolLoadNote / toolNewNote
      H->>H: state.activeAbort.abort("workspace switched")
    end
  end
  alt finishReason && visible === ""
    H->>H: emptyBodyNotice(finishReason)<br/>length ⇒ 截断; else ⇒ （模型返回为空）
  end
  alt tool_calls present
    H->>H: handleToolCalls<br/>toolHistory = [user("（继续完成当前工具任务）"),<br/>assistant(tool_calls),<br/>tool(result)…]
    H->>M: callRealAPI("",null,null,{continuation:true,<br/>historyOverride:toolHistory})
  else final body
    H->>U: bubble shows reply
  end
  H->>H: releaseRequest → state.activeAbort = null
```

*Caption: One round of `callRealAPI`, including the four abort sources (`用户停止生成`, `workspace edited`, `workspace switched`, `stream timeout`), the `<think>` cross-chunk stripper in `feed()`, and the `（继续完成当前工具任务）` continuation user message.*

## Configuration and extension points

| Knob | Source | Default | Effect |
| --- | --- | --- | --- |
| `alongside.cfg.max_tokens` | `localStorage` (`alongside-notes.html:3185-3192`) | `16384` (`alongside-notes.html:2930`) | Reasoning models spend tokens inside `<think>`; a small budget is the most common cause of `finish=length` against an empty visible body |
| `options.streamIdleMs` | `callRealAPI` arg | `60000` (`alongside-notes.html:3011`, floor `1000`) | Wall-clock the SSE parser waits between chunks before `reader.cancel` + `requestCtrl.abort("stream timeout")` |
| `timeoutMs` to `apiFetch` for chat | `alongside-notes.html:2917` | `180000` | Response-header only; the idle timeout governs the body once headers are in |
| `state.activeAbort` | single slot on `state` (`alongside-notes.html:1068`) | `null` | The handle the four sources abort |
| `depth > 5` | `alongside-notes.html:1870-1873` | `5` | Tool-round depth cap, but unrelated to abort signals |

The two regexes in `stripThink` (`alongside-notes.html:3055`) and the symmetric tail-keep logic in `feed` (`alongside-notes.html:2961-2986`) are the only places where reasoning-model output is allowed to be discarded silently; anything else the model produces passes through untouched.

## Tests that exercise this surface

- **`docs/regression-audit-fixes.js:634-647`** — covers all four contract points in one assertion block:
  - `eof` route returns `尾包` without a trailing newline; `body === "尾包"` exercises the `TextDecoder.decode()` flush + buffer trim at `alongside-notes.html:3026-3027`.
  - `len` route returns `finish=length` against empty visible content; `body` includes `/长度上限|截断/` and excludes `"模型返回为空"` — the user-facing branch at `alongside-notes.html:3059-3063`.
  - `max_tokens >= 8000` — the bumped default at `alongside-notes.html:2930`.
  - `hang` route streams an SSE chunk and stalls; `error` matches `/stream timeout/` and `elapsed < 3000` — the idle race at `alongside-notes.html:3011-3023`.
- **`docs/regression-2026-09.js:207-241`** — the T8/T9 group; only runs when a real model config is present. T8 calls `callRealAPI` with a `<think>` reasoning model, asserts no `<think` ever appears in the visible bubble and the reply is non-empty (cross-chunk strip at `alongside-notes.html:2966-2986` + EOF flush at `alongside-notes.html:3028`). T9 drives `new_note` and asserts `state.noteUid` matches both the on-screen title and the SQLite row.
- **`docs/repair-acceptance-current.md:49`** — the fix record that drove the `max_tokens` bump and the `finish=length` branch; the regression item labelled "focus mode + finish=length notice + max_tokens default" is one of the 37 audit regressions.

## See also

- `/openwiki/concepts/system-prompt-and-tools.md` — `stripThink` (lines 3054-3056) and the streaming-parser contract (lines 2961-2986).
- `/openwiki/workflows/ai-tool-roundtrip.md` — the `assistant(tool_calls) → tool(result) → assistant(final)` round; how the continuation `toolHistory` is built and why `（继续完成当前工具任务）` keeps the wire shape valid.
- `/openwiki/integrations/external-tools.md` — `alongside.cfg` shape, `callRealAPI` call site, and the `idleMs` race against `ReadableStream.read()`.
- `/openwiki/operations/build-and-run.md` — how to set `max_tokens` and other env-free knobs.
