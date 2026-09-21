---
type: "Reference"
title: "AI Tool Round-Trip"
openwiki_generated: true
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-bbc4ccbd40f90333715aed58
    resource: repo://docs/context-integrity.md
  - id: openwiki-source-7aee02b7475ea6b58960f19a
    resource: repo://docs/workspace-edit-architecture.md
  - id: openwiki-source-79e728721640c53343b83c51
    resource: repo://src/bn/ai-protocol.js
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---


# AI Tool Round-Trip

This page traces a single round of model tool execution in alongside, from the moment the user taps **Send** to the moment the final assistant reply is logged. The round is the smallest unit of "AI can change the workspace": every tool result is part of one of these rounds, and only the `assistant(tool_calls) → tool(result)` pair can prove a workspace mutation actually happened (`docs/context-integrity.md` lines 22-33).

The round is implemented by three host functions in `alongside-notes.html` and one React-side function in `src/bn/island.jsx`:

- **`buildSystemPrompt()`** (`alongside-notes.html` lines 2783-2823) — assembles the persona + OPS + memory + identity + title + `[block id=…]…[/block]` snapshot the model reads as its system message.
- **`callRealAPI()`** (`alongside-notes.html` lines 2887-2953, streaming branch 2955-3053) — POSTs the request, branches on whether the response contains `tool_calls`, and recursively re-enters itself for the continuation.
- **`executeToolCall()`** + **`handleToolCalls()`** (`alongside-notes.html` lines 1854-1931) — dispatch each tool call to `TOOL_REGISTRY[name].run`, log the `assistant(tool_calls)` and `tool(result)` rows, and build the continuation history.
- **`applyWorkspaceOps()`** in the island (`src/bn/island.jsx` lines 385-502) — the atomic batch executor with snapshot-then-rollback that backs the eleven `edit_workspace` ops.

A reader of this page should be able to answer four questions: what the model sees before it acts, how a single tool call lands in the workspace, why a partial failure cannot leave the document torn, and how the tool result is folded back into the next request.

## Overview of one round

```mermaid
sequenceDiagram
  participant U as User
  participant H as Host (alongside-notes.html)
  participant PM as Editor Island (src/bn/island.jsx)
  participant M as Model provider
  participant DB as Bridge / SQLite

  U->>H: send(userText, quote)
  H->>H: buildSystemPrompt()<br/>identity + [block id=…] snapshot
  H->>DB: fetchHistory() (rewrites stale-epoch tool results)
  H->>M: POST /chat/completions {messages, TOOLS, tool_choice:"auto"}
  alt tool_calls present
    M-->>H: assistant(tool_calls)
    H->>DB: logExchange("assistant", {tool_calls, meta:{kind:"tool_calls", epoch}})
    loop for each tool_call
      H->>H: executeToolCall → TOOL_REGISTRY[name].run(args)
      opt edit_workspace
        H->>PM: snapshot = JSON.parse(JSON.stringify(editor.document))
        loop over ops
          H->>PM: editor.{updateBlock|removeBlocks|insertBlocks|replaceBlocks}
          PM-->>H: ok or throw
        end
        alt any op throws
          H->>PM: editor.replaceBlocks(editor.document, snapshot)
          PM-->>H: rolled back
          H-->>H: error = message + "当前文档前12块：[id]text"
        end
        H->>H: lastSnapshot = pre-edit HTML (undo button)
      end
      opt other workspace tools
        H->>PM: __alongsidePM.set_title / setEditorHTML / pmCalcImageAnchor
        H->>PM: __alongsideBN.insertBlocks (insert_image)
      end
      opt bridge-only tools
        H->>DB: POST /api/memory | /api/search | /api/extract | /api/upload_image
      end
      H->>DB: logExchange("tool", {tool_call_id, text:JSON(result), meta:{kind:"tool_result", ok, epoch}})
    end
    H->>H: build toolHistory = [...user, assistant(tool_calls), tool, tool, ...]
    H->>H: callRealAPI("", null, null, {continuation:true, historyOverride:toolHistory})
    Note over H: buildSystemPrompt rebuilt at line 2890 picks up any load_note/new_note
    H->>M: POST /chat/completions {messages: [system + historyOverride]}
    alt followup tool_calls
      M-->>H: assistant(tool_calls) → handleToolCalls(followup, depth+1)
    else plain final
      M-->>H: assistant(final)
    end
    H->>DB: logExchange("assistant", {text:body, meta:{kind:"response_after_tool", epoch}})
  else plain reply (no tool_calls)
    M-->>H: assistant(final) stream
    H->>DB: logExchange("assistant", {text, meta:{kind:"response", epoch}})
  end
```

*Caption: The four-message round — `user → assistant(tool_calls) → tool(result) → assistant(final)` — as orchestrated by `handleToolCalls` and `callRealAPI` (`alongside-notes.html` lines 1768-1794, 1851-1931, 2887-2953).*

## 1. The snapshot preamble: what the model reads before it acts

`buildSystemPrompt()` produces the system message that the model sees at every turn (`alongside-notes.html` lines 2783-2823). The string is concatenated in this order:

```text
personaText() + "\n\n" + OPS_PROMPT.join("\n") + memory
+ identity preamble (note_uid / session / workspace_revision)
+ title block ("改标题用 set_title 工具")
+ body snapshot ([block id="…" index="…" anchor1 anchor2]…[/block])
```

(`alongside-notes.html` lines 2818-2822, condensed.)

The contract lines that fix the round's authority frame:

- **Block IDs are authoritative only in this snapshot.** Line 2822 states "快照每次请求都重新生成——历史对话、历史工具结果、历史错误信息里出现过的任何块 id 都属于过去的文档状态，一律作废，定位只用本快照里的 id". The matching runtime enforcement is `fetchHistory`'s stale-epoch rewrite (`alongside-notes.html` lines 2855-2864; see `/openwiki/concepts/identity-and-snapshot.md`).
- **Block IDs come from the live editor.** `bnDoc = BN.getDocument()` (`alongside-notes.html` line 2789) and `blockToMarkdown` (`alongside-notes.html` line 2795) read from BlockNote's current document. Any `setEditorHTML` call (note load, new note, undo, import, boot restore) bumps `state.docEpoch` (`alongside-notes.html` line 1156), invalidating IDs that were captured in earlier tool results.
- **Body content is anti-spoofed.** The line `md.replace(/\[\\?\/?block\b[^\]]*\]/gi, "〔已删除的定位标记〕")` (`alongside-notes.html` line 2799) strips any literal `[block …]` or `[/block]` that the note body might carry, so the model cannot confuse user-typed text with the snapshot's positioning fences.
- **Snapshot size is capped.** When `blocks.join("\n\n").length > 24000` and more than ten blocks remain, the loop at `alongside-notes.html` lines 2806-2812 drops oldest blocks from the head and appends an explanatory truncation note. Anchors and the most recent content are therefore more likely to survive.
- **Persona is prepend-only.** `personaText()` (`alongside-notes.html` lines 2444-2447) returns the user-customizable string from `localStorage["alongside.persona"]`, falling back to `PERSONA_PROMPT`. Because it is concatenated before `OPS_PROMPT.join("\n")`, the OPS discipline (nine numbered rules + `update_memory` policy + tool-use prose at lines 2406-2440) always appears after any persona text and the persona cannot append or override it.

The block-id-tagged fences themselves are produced at `alongside-notes.html` lines 2792-2804:

```text
[block id="<bn-id>" index="<n>" anchor1 anchor2]
<markdown of the block, with any [block …]/[/block] stripped from note body>
[/block]
```

Each `anchor1` / `anchor2` mark is added when `pmGetAnchors().a` or `.b` equals the block id (`alongside-notes.html` lines 2800-2802). The trailing empty paragraph (BN's auto-appended blank) is skipped at line 2794 because it carries no semantic content.

The same `blockToMarkdown` serializer is what `edit_workspace`'s post-edit preview uses (`alongside-notes.html` lines 2538-2546, 2795), so what the model reads in the system prompt and what the model is told it produced are guaranteed to be the same Markdown vocabulary.

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart TD
  A[user taps Send] --> B[buildSystemPrompt]
  B --> P1[personaText<br/>localStorage override<br/>or PERSONA_PROMPT]
  B --> P2[OPS_PROMPT<br/>frozen array<br/>9 rules + memory + tools]
  B --> P3[state.memory<br/>if non-empty]
  B --> P4[identity preamble<br/>note_uid + session + workspace_revision]
  B --> P5[title block<br/>'改标题用 set_title']
  B --> P6[body snapshot<br/>[block id=…]…[/block]<br/>SNAPSHOT_LIMIT = 24000]
  P1 --> S[system role message]
  P2 --> S
  P3 --> S
  P4 --> S
  P5 --> S
  P6 --> S
  S --> H[+ history from fetchHistory<br/>stale-epoch rewrite applied]
  H --> M[POST /chat/completions with TOOLS]
  M --> R{tool_calls?}
  R -- yes --> TC[handleToolCalls<br/>executeToolCall dispatch<br/>logExchange per row]
  TC --> CR[callRealAPI continuation]
  CR --> F[assistant final or next tool_calls]
  R -- no --> F
```

*Caption: Composition of the system prompt and the request envelope. Persona is the only segment a user can change; OPS, memory framing, identity preamble, and block-id snapshot are not.*

## 2. Tool dispatch: `executeToolCall` and `handleToolCalls`

When the model returns `tool_calls`, `callRealAPI` returns `{ toolCalls, body }` (`alongside-notes.html` lines 2945-2949 in the non-streaming branch, or 2987-3008 + 3042 in the streaming branch where `tool_calls` are accumulated from `delta.tool_calls`). The user-visible `send()` (`alongside-notes.html` lines 1768-1794) detects this case at line 1780 and hands off to `handleToolCalls`.

### `executeToolCall(tc)` — single-call dispatcher

`executeToolCall` (`alongside-notes.html` lines 1854-1864) is a thin wrapper that:

1. Parses `tc.function.arguments` as JSON; a parse failure is caught and returned as `{ok:false, error:"工具参数不是合法 JSON：..."}` (line 1858).
2. Looks up `TOOL_REGISTRY[name]`; an unknown tool returns `{ok:false, error:"不支持这个工具"}` (line 1861).
3. Awaits `entry.run(args)`. Any throw inside the tool is caught here and converted to `{ok:false, tool:name, error:"工具内部错误：..."}` (line 1863).

The wrapping is deliberate: a bug in any one tool implementation cannot tear the round apart. The OpenAI-compatible tool-call protocol stays legal even if a tool throws synchronously, because the round still produces a `tool(result)` row for every `tool_calls` entry.

### `handleToolCalls(toolCalls, depth, context)` — round orchestrator

`handleToolCalls` (`alongside-notes.html` lines 1865-1931) is the round's conductor. It runs in five phases:

1. **Depth guard.** If `depth > 5` the function shows a toast "工具连续回合过多，先停在这里，你可以继续补充指令" and returns without recursing (`alongside-notes.html` lines 1870-1873). This caps fan-out even when the model keeps emitting new `tool_calls` in the continuation.

2. **Normalize and log `assistant(tool_calls)`.** Each `tc` is given a synthetic `id` if the provider omitted one (`alongside-notes.html` lines 1875-1878), then the whole array is logged with `meta:{kind:"tool_calls", status:"pending"}` (line 1879). The pending status is a hint to downstream UI that the round is mid-flight.

3. **Execute each tool call.** For each normalized call, `handleToolCalls` opens a UI line via `ctx.toolUI?.line(toolCallLabel(...))` (line 1884), awaits `executeToolCall(tc)` inside a try/catch that turns any outer exception into `{ok:false, error:"工具内部错误：..."}` (lines 1886-1892), lights the line green or red via `ln?.done(ok, summary)` (line 1893), then logs the `tool` row with `meta:{kind:"tool_result", ok:result.ok}` and `status: result.ok ? "success" : "error"` (lines 1895-1899). A failure of one tool does not stop the rest of the round.

4. **Build the continuation history.** The replacement message list is constructed in three parts (`alongside-notes.html` lines 1903-1907):

   ```text
   (optional user prefix) "【当前用户请求，优先于全部历史】" + userText
   { role:"assistant", content:null, tool_calls: normalized }
   for each result: { role:"tool", tool_call_id:tc.id, content: JSON.stringify(result) }
   ```

   The `historyOverride` is what `callRealAPI` uses instead of `fetchHistory` when `options.continuation === true` (line 1892 + 1912-1914). Importantly the continuation does *not* re-read the old session's history — `handleToolCalls` carries the in-flight `toolHistory` forward (line 1908) so cross-round `assistant(tool_calls) ↔ tool(tool_call_id)` adjacency is preserved.

5. **Recurse or finalize.** `handleToolCalls` calls `callRealAPI("", null, null, { continuation:true, session: state.session, historyOverride: toolHistory })` (lines 1912-1914). If the continuation returns more `tool_calls`, it recurses with `depth + 1` (line 1923). Otherwise the streamed/stripped `body` is rendered, an `actions: [{ label:"撤销修改", onClick: undoWorkspaceChange }]` is attached when the round contained an `edit_workspace` (line 1927), and the final assistant message is logged with `meta:{kind:"response_after_tool"}` (lines 1924-1930).

Two structural guarantees make the round survive partial failures:

- **Throw containment.** Both `executeToolCall` (line 1863) and the for-loop (lines 1888-1892) catch exceptions and emit `{ok:false}` tool results. A bug in `set_title` cannot stop `edit_workspace` from running in the same round.
- **Workspace identity check.** `callRealAPI` snapshots `{ noteUid, revision, session }` at line 2889 and throws "workspace context changed before request; retry" if any of them differ at line 2893. If `load_note` or `new_note` ran in a prior round of the same recursion, `buildSystemPrompt()` (line 2890, invoked again at line 2890 before the throw check) will pick up the new identity, but if the workspace changed underneath the round the whole call aborts cleanly.

## 3. The atomic write: `applyWorkspaceOps` snapshot-then-rollback

Eleven of the eleven `edit_workspace` operations are run by `applyWorkspaceOps(view, ops)` in the editor island (`src/bn/island.jsx` lines 385-502). This is the function whose atomicity guarantee the round depends on: the tool's promise to the model is "失败不改变工作区" (literally "failure does not change the workspace" — the schema description at `alongside-notes.html` line 2484).

The atomicity guarantee is implemented by:

```js
const snapshot = JSON.parse(JSON.stringify(editor.document));
const restore = () => {
  try{ editor.replaceBlocks(editor.document, JSON.parse(JSON.stringify(snapshot))); }
  catch(e2){ console.error("[BN] edit_workspace 回滚失败:", e2 && e2.message); }
};
try{
  for(let i = 0; i < ops.length; i++){ /* run each op via editor.{updateBlock, removeBlocks, insertBlocks, replaceBlocks} */ }
  ensureAnchorBadges();
  return null;                          // null = success
}catch(e){
  restore();                            // snapshot full doc → run ops → on failure replaceBlocks(snapshot)
  ensureAnchorBadges();
  return ((e && e.message) || String(e)) + "。当前文档前12块：" + idx;
}
```

(`src/bn/island.jsx` lines 385-501; the `snapshot → run ops → on failure replaceBlocks(snapshot)` sequence is the contract cited in the page instructions and must not be weakened.)

Four properties of this design matter for the round:

1. **Snapshot is full-document and taken before any op runs.** `JSON.parse(JSON.stringify(editor.document))` at line 387 captures every top-level block's id, type, props, content, and children. A late op that throws will restore the document to the exact shape it had when `applyWorkspaceOps` was entered — including any block the model expected to still exist after `delete`.

2. **`replaceBlocks` is the only rollback primitive.** BN 0.54 does not expose a transactional API, so the island simulates one by replacing the entire `editor.document` with the snapshot array (line 389). `ensureAnchorBadges()` runs after rollback (line 494) because the anchor ids may have pointed at blocks that the snapshot still has.

3. **Self-healing error feedback.** When the catch block fires at line 492, the function does not return a bare error string. It builds an inline block index of the first twelve blocks of the document at that moment:

   ```js
   const idx = editor.document.slice(0, 12)
     .map(b => "[" + b.id + "]" + (plainOf(b).trim().slice(0, 20) || ("（" + b.type + "）")))
     .join("；");
   return ((e && e.message) || String(e)) + "。当前文档前12块：" + idx;
   ```

   (`src/bn/island.jsx` lines 495-501.) The intent is that the model can pick a correct id from the same response and retry without waiting for the next snapshot — a single user turn can therefore self-correct. `fetchHistory` matches on the literal string `当前文档前12块` to find the inline list, and rewrites it with an expiry notice in cross-epoch contexts (see `/openwiki/concepts/identity-and-snapshot.md`).

4. **Per-op validation, not per-op transactions.** Each op inside the loop throws on the first failure (e.g. `findBlock` at line 393, `replace_text` non-unique match at line 449-451, `move` destination-id-equals-source-id at line 465). The matching runtime guarantee is therefore "all or nothing", not "the failing op is reverted and earlier ones kept". The `restore()` call restores the whole document to its pre-call shape even if op #7 of 10 threw after ops #1-6 had already committed.

The matching primitive at the AI Block Protocol layer (`__alongsideBN.batch` at `src/bn/island.jsx` lines 717-761) implements the same discipline — snapshot before pre-flight at line 720, then either run every op or `editor.replaceBlocks(editor.document, JSON.parse(JSON.stringify(snapshot)))` at line 756 — but the production edit path the model exercises is `applyWorkspaceOps` (the comment at `src/bn/ai-protocol.js` lines 12-15 makes that the editorial decision: "生产编辑链路走 island.jsx 的 applyWorkspaceOps（快照回滚），两者平行").

The `AIProtocolEngine` class reachable through `__alongsideBN.createAIProtocolEngine` (`src/bn/ai-protocol.js` lines 1117-1158 and lines 1-16 of the file header) is explicitly **frozen**: its tree/graph block shapes for `flowchart`/`chart`/`todo` never matched the Mermaid-text `diagram` storage actually in the document (`src/bn/ai-protocol.js` lines 1-16, `docs/design-decisions.md` §11). The engine is reachable for inspection but is not wired into the live editor; the test at `test/ai-protocol.test.js` stays green as a safety net.

```mermaid
flowchart TD
  A[executeToolCall → edit_workspace.run] --> B[applyWorkspaceOps view, ops]
  B --> S[snapshot = JSON.parse JSON.stringify editor.document]
  S --> L{loop over ops}
  L -- op ok --> L
  L -- op throws --> C[catch]
  C --> R[restore: editor.replaceBlocks editor.document, JSON.parse JSON.stringify snapshot]
  R --> X[return error + '当前文档前12块：…']
  L -- all done --> D[ensureAnchorBadges]
  D --> Z[return null = success]
  X --> E[logExchange 'tool' meta.kind tool_result ok false]
  Z --> E2[logExchange 'tool' meta.kind tool_result ok true]
  E2 --> M[set lastSnapshot = pre-edit HTML for undo button]
```

*Caption: The atomicity discipline of `applyWorkspaceOps`. Snapshot is taken before any op runs; rollback is full-document `replaceBlocks(snapshot)`. Self-healing error message embeds the first twelve block ids so the model can retry in the same turn.*

### What the host does around `applyWorkspaceOps`

The host-side runner in `alongside-notes.html` lines 2509-2580 wraps `applyWorkspaceOps` with three responsibilities that are not part of the island contract but are part of the round:

- **`snapshotBefore = workspaceHTML()`** at line 2514 captures the entire editor HTML *before* the batch runs. On success it is stored in the module-scoped `lastSnapshot` (line 2534). The user-visible "撤销修改" button offered on the round's final assistant message (`alongside-notes.html` line 1927) calls `undoWorkspaceChange()` (`alongside-notes.html` lines 2342-2353), which awaits `setEditorHTML(lastSnapshot)`, resets PM history, and immediately calls `toolSaveNote(null, true)` so the database cannot keep the AI's version behind a 5-second debounce.
- **Pre-index of the affected blocks.** Lines 2516-2531 build `preTop = __alongsideBN.getDocument()` and a `preIdxById` map. Each operation's `target_id` is resolved to its pre-edit index, next-neighbour id, and the first 60 chars of its old text via `preInfo`. These are used after success to render a per-op preview segment.
- **Post-edit preview.** Lines 2538-2574 walk `afterTop = __alongsideBN.getDocument()` and emit, for each operation, the actually affected range rendered through `__alongsideBN.blockToMarkdown` (the same serializer as the system-prompt snapshot). The summary returned in the `tool(result)` is therefore `args.reply + "\n操作后笔记中相关块的实际内容（这就是笔记当前唯一内容，与用户屏幕一致；历史消息里你提交过的操作参数不是笔记里的另一份）：\n" + afterParts`. The model reads the same Markdown vocabulary it sees in the system prompt and is told "this is the actual content of the note right now; nothing else exists" — preventing the failure mode where a model hallucinates a "ghost copy" of the note inside its own tool arguments.

## 4. The continuation request

`callRealAPI("", null, null, { continuation:true, session: state.session, historyOverride: toolHistory })` (`alongside-notes.html` lines 1912-1914) is the second leg of the round. Its differences from a normal user-initiated call:

- `userText` is the empty string and `quote` is `null`, so no new user prefix is appended to the messages array (`alongside-notes.html` line 2924 — `(options.continuation ? [] : [...])` controls whether the user message is added).
- `options.historyOverride` short-circuits `fetchHistory` at line 2892 — `history = options.historyOverride.slice()`. This is the only place `historyOverride` is consulted, and its purpose is to preserve `assistant(tool_calls) ↔ tool(tool_call_id)` adjacency across the round boundary.
- `options.session` overrides the implicit `state.session` lookup in `fetchHistory(8, options.session || state.session)` (line 2892), even though `handleToolCalls` already refreshed the in-flight context to the new `state.session` at line 1908.

`buildSystemPrompt()` runs again on line 2890 before the throw check at line 2893. This is load-bearing when the prior round ran `load_note` or `new_note`: those tools end with a `commitWorkspace` + `setEditorHTML` that increments `state.docEpoch` (and possibly `state.noteUid` and `state.session`). The next continuation therefore sees the fresh identity preamble and a fresh `[block id=…]` snapshot — the model is never asked to act on the old document.

If the continuation itself returns more `tool_calls`, `handleToolCalls` recurses with `depth + 1` (line 1923). If the continuation returns a plain text body, that body is rendered with the optional `actions:[{ label:"撤销修改", onClick:()=>undoWorkspaceChange() }]` and the final assistant message is logged with `meta:{kind:"response_after_tool"}` (lines 1924-1930). The two distinct final-message kinds are:

| Branch | `meta.kind` | When |
| --- | --- | --- |
| Plain reply at the user turn | `response` | `callRealAPI` returned `{body}` with no `tool_calls` (`alongside-notes.html` lines 1648-1651) |
| Reply after tool execution | `response_after_tool` | `handleToolCalls` finished with no further tool calls (`alongside-notes.html` lines 1925-1930) |

The `meta.kind` matters at read time: `fetchHistory` drops `tool_claim` and `proactive_comment` assistant messages (lines 2876-2878) so the model never sees a fake "I already saved the note" reply that was generated by the host's mock path — and the `epoch` field that `logExchange` stamps onto every payload (line 1596) is the lever `fetchHistory` uses to invalidate block-id lists embedded in tool results from prior documents.

## 5. `logExchange` and the new docEpoch

Every row of the round is persisted via `logExchange(role, payload)` (`alongside-notes.html` lines 1581-1599). The function always stamps the current `state.docEpoch` into `meta`:

```js
meta: payload.meta ? { ...payload.meta, epoch: state.docEpoch || 0 } : { epoch: state.docEpoch || 0 },
```

(`alongside-notes.html` line 1596.) So `assistant(tool_calls)`, each `tool(result)`, and the final `assistant` reply all carry the same `epoch` value, which is the epoch that was in effect when `setEditorHTML` last rebuilt the editor. If a later `setEditorHTML` (note load, new note, undo, import, boot restore) bumps `docEpoch`, every old tool message becomes "from a previous document", and any "当前文档前12块" list inside an old tool result is replaced by the expiry notice in `fetchHistory` (`alongside-notes.html` lines 2855-2864).

The four messages the round produces therefore look like this on the wire:

```text
user            (kind: "request",              epoch: E)
assistant       (tool_calls: [...],            meta:{kind:"tool_calls", status:"pending", epoch: E})
tool (1)        (tool_call_id, content:JSON,   meta:{kind:"tool_result", ok, status, epoch: E})
tool (2)        (tool_call_id, content:JSON,   meta:{kind:"tool_result", ok, status, epoch: E})
assistant       (text: body,                   meta:{kind:"response_after_tool", status:"complete", epoch: E})
```

(`alongside-notes.html` lines 1879, 1895-1899, 1925-1930, plus the universal epoch stamp at 1596.)

## 6. Failure containment — what does *not* tear the round

The round is designed to degrade, not abort, on three classes of failure:

- **Tool throws.** `executeToolCall` wraps the throw as `{ok:false, error:"工具内部错误：..."}` (`alongside-notes.html` line 1863); the outer for-loop in `handleToolCalls` re-wraps anything that escaped (`alongside-notes.html` lines 1888-1892). The round keeps going; the failure shows as a red `b-tool-line` and the next tool in the round still runs.
- **`edit_workspace` op throws.** `applyWorkspaceOps` rolls back via `replaceBlocks(snapshot)` (`src/bn/island.jsx` lines 388-391, 492-493) and returns the self-healing error message with the inline block index. `handleToolCalls` logs `meta:{kind:"tool_result", ok:false}`; the model's continuation sees the failure and can retry in the same turn using the id it just learned.
- **Whole-round exception.** A `handleToolCalls` exception (e.g. log failure) is caught at the call site in `send()` (`alongside-notes.html` lines 1788-1792) and turned into a single AI message that asks the user to retry; the generation flag is reset by `finishGenerating()`.

There are also three classes of failure that *do* abort the round cleanly:

- **Workspace identity changed mid-round.** `callRealAPI` snapshots `{noteUid, revision, session}` (line 2889) and throws if any differ at the throw check (line 2893). The throw propagates to the caller (the stream handler at line 3022 calls `requestCtrl.abort(err)`), and the round stops — the model was asked a question under identity `X` and is not allowed to answer under identity `Y`.
- **Depth cap.** `handleToolCalls` returns without recursing once `depth > 5` (`alongside-notes.html` lines 1870-1873).
- **Empty body after `finishReason === "length"`.** A length truncation strips the visible body; `emptyBodyNotice(finishReason)` (lines 3059-3063) returns a specific user-facing explanation that distinguishes length truncation from a true empty reply.

## 7. Undo and lastSnapshot

The user-visible "撤销修改" button is wired only for rounds that included an `edit_workspace` call (`alongside-notes.html` line 1927). The button is offered by the final assistant message in the round and calls `undoWorkspaceChange()` (`alongside-notes.html` lines 2342-2353):

```js
async function undoWorkspaceChange(){
  if(!lastSnapshot){ showToast("没有可撤销的修改"); return; }
  const ok = await setEditorHTML(lastSnapshot);   // bumps state.docEpoch
  lastSnapshot = null;
  if(window.__alongsidePM?.resetHistory) window.__alongsidePM.resetHistory(window.pmView);
  saveAll(); updateWatch();
  await toolSaveNote(null, true);                 // immediate save — bypass 5s debounce
  showToast("已撤销，工作区回到修改前");
}
```

Three properties to preserve:

1. **`lastSnapshot` is captured before the batch, not after.** It is the pre-edit full HTML (`workspaceHTML()` at `alongside-notes.html` line 2514). A later `setEditorHTML` bumps `docEpoch`, so any further tool result in this session belongs to a different document than the one being rolled back.
2. **The undo is itself a `setEditorHTML`.** Because `state.docEpoch` increments on every `setEditorHTML` (`alongside-notes.html` line 1156), a subsequent round in the same session sees the rolled-back document as "epoch `E+1`", and any earlier tool result with embedded block ids from epoch `E` is replaced by the expiry notice in `fetchHistory` (lines 2855-2864). The model therefore cannot use an old tool result's id to act on the rolled-back document.
3. **The save is forced, not debounced.** `toolSaveNote(null, true)` at line 2352 passes the "immediate" flag so the rollback is persisted in the same request, not queued behind the 5-second debounce. Without this, a refresh within the debounce window would resurrect the AI's version from the database.

## 8. End-to-end invariants

Six invariants hold across the round and are the reason a partial failure cannot desynchronize the model from the user's screen:

- **`assistant(tool_calls) → tool(tool_call_id)` adjacency.** `fetchHistory` groups rows into a round and drops the whole round if any `tool_call_id` is missing (`alongside-notes.html` lines 2832-2871). The continuation's `historyOverride` carries the in-flight round across `callRealAPI` recursion (line 1908) so a multi-round sequence never breaks adjacency.
- **Snapshot is the only authoritative id source.** The system prompt states the rule (`alongside-notes.html` line 2822) and `fetchHistory` enforces it by rewriting stale-epoch lists (`alongside-notes.html` lines 2855-2864). A model's prior tool result can never re-introduce an id from a previous document.
- **`applyWorkspaceOps` is all-or-nothing.** Snapshot is taken before any op runs (`src/bn/island.jsx` line 387); rollback is full-document `replaceBlocks(snapshot)` (lines 388-391, 493). The schema description the model reads (`alongside-notes.html` line 2484) and the host comment (`src/bn/island.jsx` lines 381-384) both promise "失败不改变工作区"; the implementation matches.
- **Self-healing error message.** `applyWorkspaceOps`'s catch block embeds the first twelve block ids of the post-rollback document (`src/bn/island.jsx` lines 495-501). The model can self-correct in the same round instead of waiting for the next snapshot.
- **Same serializer for snapshot and preview.** Both the system-prompt block fences (`alongside-notes.html` line 2795) and the `edit_workspace` post-edit summary (`alongside-notes.html` lines 2538-2546) go through `__alongsideBN.blockToMarkdown`. The model cannot read one Markdown vocabulary in the prompt and see a different one in its own tool results.
- **`epoch` travels with every message.** `logExchange` stamps `state.docEpoch` into every `meta` (`alongside-notes.html` line 1596), so the round's `assistant(tool_calls)`, every `tool(result)`, and the final `assistant` reply all share one `epoch` value. That value changes only on `setEditorHTML` (`alongside-notes.html` line 1156).

## 9. Configuration and extension points

The round's "knobs":

- **Max tokens and model URL** — `localStorage["alongside.cfg"]` (`alongside-notes.html` line 2930 reads `Number(c.max_tokens) || 16384`, default 16384; 2920 reads `c.model`). Reasoning models can spend all of `max_tokens` inside `<think>…</think>` and produce a visible body of zero characters — `emptyBodyNotice` (lines 3059-3063) distinguishes this from a true empty reply.
- **Stream idle timeout** — `idleMs = Math.max(Number(options.streamIdleMs) || 60000, 1000)` (`alongside-notes.html` line 3011). The 60-second default is the wall-clock time the SSE parser is willing to wait between chunks before it aborts and surfaces a timeout error.
- **Snapshot length cap** — `SNAPSHOT_LIMIT = 24000` chars (`alongside-notes.html` line 2806). A doc longer than this has its oldest blocks dropped from the snapshot head with an explanatory note.
- **Tool round depth** — `depth > 5` stops recursion (`alongside-notes.html` lines 1870-1873). The value is fixed; changing it is a deliberate policy edit.

To add a new tool, the comment at `alongside-notes.html` lines 2449-2453 is unambiguous: add an entry to `TOOL_REGISTRY`, and `TOOLS` (the array sent to the model) and the `executeToolCall` dispatcher pick it up automatically (`alongside-notes.html` lines 2776-2780). The OPS-prose paragraph that names the tool is hand-maintained and must be edited in lockstep — the prose order and wording are tested (`alongside-notes.html` lines 2451-2453).

## 10. Tests that exercise this round

The round is exercised end-to-end by the audit suite `docs/audit-full-verify.js`, which runs a Playwright-driven page evaluate. The relevant checks:

- **Item 5 (九工具矩阵)** at `docs/audit-full-verify.js` lines 143-224 — calls `executeToolCall` for `set_title` (line 149), then runs all eleven `edit_workspace` ops via `PM.applyWorkspaceOps` (lines 161-191), then explicitly asserts the rollback-on-bad-id property by sending `[{ op:"delete", target_id:"不存在的ID" }]` and confirming the doc is unchanged after the failed call (lines 183-184). It also asserts `replace_text` rejects non-unique matches (lines 189-190) and unknown op names (lines 187) — both are the same catch path that produces the inline block-index error message in production.
- **Item 8 (删除整篇, 含 title)** at `docs/audit-full-verify.js` lines 313-340 — sends `delete` ops against every block including the title and asserts `applyWorkspaceOps` returns `null` (success) and the document is empty. The test seeds the doc with `setEditorHTML('<p class="h">…</p><p>…</p>')` and relies on the `__alongsidePM.ensurePMBlockIds` shim to mint `data-block-id` attributes (line 321) before issuing the ops.

These tests predate the BlockNote-island refactor (`docs/workspace-edit-architecture.md` lines 5-15 documents the migration), and the production rollback semantics they assert are the same ones `applyWorkspaceOps` now implements in the island (`src/bn/island.jsx` lines 385-502). The end-to-end round (real model provider + `assistant(tool_calls) → tool(result) → assistant(final)`) was verified with a real provider in 2025 (`docs/context-integrity.md` lines 39-42); MiniMax-M3 was not part of that verification because the subscription key was invalid (401).

## See also

- `/openwiki/concepts/contracts.md` — the `__alongsidePM.applyWorkspaceOps` / `__alongsideBN.batch` contract, the `TOOL_REGISTRY` schema/run pair, and the host/island member list with version semantics.
- `/openwiki/concepts/identity-and-snapshot.md` — `note_uid`, `version` CAS, `docEpoch`, and the schema-2 envelope; the `fetchHistory` stale-epoch rewrite that makes this round safe across document rebuilds.
- `/openwiki/concepts/system-prompt-and-tools.md` — the two-part system prompt (persona + OPS), the `TOOL_REGISTRY` derivation of the `TOOLS` array, and the four-message round's broader framing.
- `/openwiki/architecture/editor-island.md` — how `applyWorkspaceOps` and `__alongsideBN.batch` are mounted into the BlockNote/React island, the focus-mode plugin, and the anchor Ctrl+click semantics.
