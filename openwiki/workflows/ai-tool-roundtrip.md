---
type: "Reference"
title: "AI Tool Round-Trip"
description: "One round of model tool execution in alongside: prompt assembly, streaming + tool-call dispatch, atomic workspace edits with snapshot-then-rollback, logExchange stamping of docEpoch, and the continuation request that closes the loop."
tags: [ai-roundtrip, tool-calls, system-prompt, workspace-snapshot, microstate, doc-epoch, atomicity, rollback, undo, read-only, alongside-notes]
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
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# AI Tool Round-Trip

This page traces a single round of model tool execution in alongside, from the moment the user taps **Send** to the moment the final assistant reply is logged. The round is the smallest unit in which "AI can change the workspace": every persisted tool result belongs to one round, and only the `assistant(tool_calls) → tool(result)` pair can prove a workspace mutation actually happened (`docs/context-integrity.md` lines 22-33).

Four host functions in `alongside-notes.html` and one island function in `src/bn/island.jsx` carry the round end-to-end:

- **`buildSystemPrompt()`** (`alongside-notes.html` lines 3958-3991) — assembles the resident system message: highest-priority rule + persona + frozen OPS discipline + long-term memory + agreement prompt + mode interaction prompt + identity preamble + title + workspace micro-state. The body itself is **not** embedded; it is pulled on demand by the `read_workspace` tool from `workspaceSnapshotText()` (`alongside-notes.html` lines 3927-3956).
- **`callRealAPI()`** (`alongside-notes.html` lines 4074-4260) — POSTs the request, branches on whether the response contains `tool_calls`, accumulates streamed tool-call fragments, strips the `<think>…</think>` envelope, and recursively re-enters itself for the continuation. The non-streaming branch returns `{toolCalls, body, baseHistory}` at line 4150; the streaming branch returns at line 4244.
- **`executeToolCall(tc, options)`** (`alongside-notes.html` lines 2755-2776) and **`handleToolCalls(toolCalls, depth, context)`** (`alongside-notes.html` lines 2778-2853) — dispatch each tool call to `TOOL_REGISTRY[name].run`, log the `assistant(tool_calls)` and `tool(result)` rows with `meta.kind` set to `"tool_calls"` / `"tool_result"`, and build the continuation history.
- **`applyWorkspaceOps(view, ops)`** in the island (`src/bn/island.jsx` lines 668-789) — the atomic batch executor behind the eleven `edit_workspace` ops. Takes a full-document JSON snapshot, runs ops against BlockNote's editor, and on any throw restores the whole document with `editor.replaceBlocks`.

After reading this page you should be able to answer four questions: what the model sees before it acts; how a single tool call lands in the workspace; why a partial failure cannot leave the document torn; and how the tool result is folded back into the next request.

## Operations discipline

Two host rules make the round survivable; both are referenced again later but stated here because they govern everything below.

- **`read_workspace` must precede `edit_workspace`.** The OPS discipline instructs the model "本轮要修改、整理、引用笔记具体内容前，先调用 read_workspace 取当前快照与块 id（系统提示只带微状态，不带全文）" (`alongside-notes.html` line 3409) and the workspace identity check in `callRealAPI` aborts the request if `{noteUid, workspaceRevision, session}` drifted between snapshot and POST (`alongside-notes.html` lines 4088-4092 and 4096-4097). A round that issues `edit_workspace` without a fresh `read_workspace` is acting on stale ids and the catch path in `applyWorkspaceOps` will surface the error with the actual current block ids (see `/openwiki/concepts/identity-and-snapshot.md`).
- **Tool throws are wrapped, never propagated.** A tool whose `entry.run` throws cannot tear the round apart: `executeToolCall` (`alongside-notes.html` lines 2755-2776) converts the throw to `{ok:false, tool, error:String(err.message || err)}` at line 2776, and `handleToolCalls` re-wraps anything that escapes at lines 2803-2807. The OpenAI-compatible `assistant(tool_calls) → tool(tool_call_id, result)` adjacency is preserved even if the tool body is broken, because a `tool(result)` row is still emitted for every `tool_call_id`.

The accompanying self-healing pattern is the "当前文档前12块：[id]text" suffix appended to `applyWorkspaceOps` errors (`src/bn/island.jsx` lines 784-786). The model can pick a correct id from the same response and retry in the same round without waiting for the next snapshot.

## Overview of one round

```mermaid
sequenceDiagram
  participant U as User
  participant H as Host (alongside-notes.html)
  participant PM as Editor Island (src/bn/island.jsx)
  participant M as Model provider
  participant DB as Bridge or SQLite

  U->>H: send(userText, quote, options)
  H->>H: buildSystemPrompt identity plus micro-state only
  H->>DB: fetchHistory() (rewrites stale-epoch tool results)
  H->>M: POST /chat/completions messages TOOLS tool_choice auto
  alt tool_calls present
    M-->>H: assistant(tool_calls)
    H->>DB: logExchange(assistant, tool_calls, meta kind tool_calls, epoch)
    loop for each tool_call
      H->>H: executeToolCall to TOOL_REGISTRY name run args
      opt edit_workspace
        H->>PM: snapshot equals JSON clone of editor.document
        loop over ops
          H->>PM: editor updateBlock or removeBlocks or insertBlocks or replaceBlocks
          PM-->>H: ok or throw
        end
        alt any op throws
          H->>PM: editor.replaceBlocks(editor.document, snapshot)
          PM-->>H: rolled back
          H-->>H: error equals message plus inline index of first 12 blocks
        end
        H->>H: lastSnapshot equals pre-edit HTML for undo button
      end
      opt other workspace tools
        H->>PM: __alongsidePM.set_title or setEditorHTML or pmCalcImageAnchor
        H->>PM: __alongsideBN.insertBlocks (insert_image)
      end
      opt bridge-only tools
        H->>DB: POST /api/memory or /api/search or /api/extract or /api/upload_image
      end
      H->>DB: logExchange(tool, tool_call_id, result, meta kind tool_result, ok, epoch)
    end
    H->>H: build toolHistory with assistant(tool_calls) plus each tool(result)
    H->>H: callRealAPI("", null, null, continuation true, historyOverride toolHistory)
    Note over H: buildSystemPrompt rebuilt picks up load_note or new_note
    H->>M: POST /chat/completions messages system plus historyOverride
    alt followup tool_calls
      M-->>H: assistant(tool_calls) then handleToolCalls(followup, depth+1)
    else plain final
      M-->>H: assistant(final)
    end
    H->>DB: logExchange(assistant, text, meta kind response_after_tool, epoch)
  else plain reply (no tool_calls)
    M-->>H: assistant(final) stream
    H->>DB: logExchange(assistant, text, meta kind response, epoch)
  end
```

*Caption: the four-message round shape `user → assistant(tool_calls) → tool(result) → assistant(final)`, as orchestrated by `handleToolCalls` (lines 2778-2853) and `callRealAPI` (lines 4074-4260).*

## 1. The system prompt and the pull-style workspace

`buildSystemPrompt()` produces the resident system message that the model reads at every turn (`alongside-notes.html` lines 3958-3991). The string is concatenated in this fixed order:

```text
【最高优先级规则】 (must-call-tools for any content-changing request; lines 3981)
+ personaText()
+ OPS_PROMPT.join("\n")
+ memory (only if state.memory.trim())
+ agreementPrompt(agreement)        (line 3981 — this-note writing agreement)
+ modeInteractionPrompt()           (line 3982 — companion mode instructions)
+ identity preamble: note_uid + session + workspace_revision (lines 3983-3984)
+ title block: 改标题用 set_title 工具 (lines 3985)
+ micro-state block: revision # N, freshness, unread block events, anchor1, anchor2, 字数 (lines 3986-3990)
```

(`alongside-notes.html` lines 3981-3990, condensed.)

The contract lines that fix the round's authority frame:

- **The body snapshot is on-demand, not embedded.** The OPS discipline tells the model "本轮要修改、整理、引用笔记具体内容前，先调用 read_workspace 取当前快照与块 id（系统提示只带微状态，不带全文）" at line 3409. `workspaceSnapshotText()` (`alongside-notes.html` lines 3927-3956) is the single authority; it says "唯一权威快照，与用户屏幕完全一致；块 id 只在本快照里，历史对话/历史工具结果里的旧 id 一律作废" at line 3955. The matching runtime enforcement is `fetchHistory`'s stale-epoch rewrite at lines 4042-4051 (see `/openwiki/concepts/identity-and-snapshot.md`).
- **The body's own `[block …]` / `[/block]` text is stripped before re-emit.** `workspaceSnapshotText` applies `md0.replace(/\[\\?\/?block\b[^\]]*\]/gi, "〔已删除的定位标记〕")` at line 3941, so a user who types literal fence text in the note body cannot confuse the model with double-positioning markers.
- **Snapshot size is capped.** When `blocks.join("\n\n").length > 24000` and more than ten blocks remain, the loop at `alongside-notes.html` lines 3951-3953 drops oldest blocks from the head and appends the truncation note. Anchors and the most recent content are more likely to survive.
- **Persona is prepend-only.** `personaText()` (`alongside-notes.html` lines 3433-3436) returns the user-customizable string from `localStorage["alongside.persona"]`, falling back to `PERSONA_PROMPT.join("\n")` (lines 3370-3389). Because it is concatenated before `OPS_PROMPT.join("\n")` at line 3981, the OPS discipline always appears after any persona text — the persona cannot append or override OPS.
- **The "最高优先级规则" line comes first.** Line 3981 starts with the rule "用户本轮请求凡是要求改变笔记内容…必须实际调用工具完成（先 read_workspace 再 edit_workspace）" — this lives in front of the long persona segment so instruction-following position-weighting keeps it ahead of any persona wording.
- **Read-only mode prepends a discussion banner.** When `send()` is called with `readOnly:true` (`alongside-notes.html` line 3054), `callRealAPI` prepends "【本轮只读陪伴】用户邀请你一起想，不授权修改…" at line 4093 and filters `TOOLS` to `DISCUSSION_TOOLS = {read_workspace, note_history, read_note, search_notes}` at line 4127. `executeToolCall` enforces the same restriction at runtime: any tool outside the set returns `{ok:false, error:"本轮是只读讨论，不执行修改…"}` at line 2758.

The block-id-tagged fences themselves are produced at `alongside-notes.html` lines 3934-3946:

```text
[block id="<bn-id>" index="<n>" anchor1 anchor2]
<markdown of the block, with any [block …]/[/block] stripped from note body>
[/block]
```

Each `anchor1` / `anchor2` mark is added when `pmGetAnchors().a` or `.b` equals the block id (lines 3943-3944). The trailing empty paragraph (BN's auto-appended blank) is skipped at line 3936 because it carries no semantic content.

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart TD
  A["user taps Send"] --> B["buildSystemPrompt"]
  B --> P1["personaText<br/>localStorage override<br/>or PERSONA_PROMPT"]
  B --> P2["OPS_PROMPT<br/>frozen array<br/>操作纪律 plus 长期记忆 plus 工具使用"]
  B --> P3["state.memory<br/>if non-empty"]
  B --> P4["agreementPrompt<br/>this-note writing agreement"]
  B --> P5["modeInteractionPrompt<br/>companion mode instructions"]
  B --> P6["identity preamble<br/>note_uid plus session plus workspace_revision"]
  B --> P7["title block<br/>改标题用 set_title"]
  B --> P8["micro-state<br/>revision # N, freshness,<br/>anchor1, anchor2, 字数"]
  P1 --> S["system role message"]
  P2 --> S
  P3 --> S
  P4 --> S
  P5 --> S
  P6 --> S
  P7 --> S
  P8 --> S
  S --> H["history from fetchHistory<br/>stale-epoch rewrite applied"]
  H --> R["round also exposes read_workspace tool<br/>that returns workspaceSnapshotText"]
  R --> M["POST /chat/completions with TOOLS"]
  M --> D{"tool_calls?"}
  D -- yes --> TC["handleToolCalls<br/>executeToolCall dispatch<br/>logExchange per row"]
  TC --> CR["callRealAPI continuation"]
  CR --> F["assistant final or next tool_calls"]
  D -- no --> F
```

*Caption: composition of the resident system prompt and the request envelope. The body is no longer inline; `read_workspace` pulls it on demand. Persona is the only segment a user can change; OPS, memory framing, agreement prompt, mode interaction, identity preamble, and micro-state are not.*

## 2. Tool dispatch: `executeToolCall` and `handleToolCalls`

When the model returns `tool_calls`, `callRealAPI` returns `{ toolCalls, body, baseHistory }` (`alongside-notes.html` line 4150 in the non-streaming branch; in the streaming branch the fragments are accumulated into `toolCalls` at lines 4198-4207 and returned at line 4244). The user-visible `send()` (`alongside-notes.html` lines 2896-2918) hands the user prompt to `aiRespond()` (lines 2615-2709), which detects the tool-call branch at line 2660 and invokes `handleToolCalls`.

### `executeToolCall(tc, options)` — single-call dispatcher

`executeToolCall` (`alongside-notes.html` lines 2755-2776) is a thin wrapper that:

1. Enforces the read-only discussion gate at line 2757 — if `options.readOnly` is set and the tool is not in `DISCUSSION_TOOLS = {read_workspace, note_history, read_note, search_notes}` (line 2745), the function returns `{ok:false, error:"本轮是只读讨论，不执行修改、切换笔记或写入记忆"}`.
2. Parses `tc.function.arguments` as JSON; a parse failure is caught and returned as `{ok:false, tool:name, error:"工具参数不是合法 JSON：..."}` (line 2761).
3. Looks up `TOOL_REGISTRY[name]`; an unknown tool returns `{ok:false, tool:name, error:"不支持这个工具"}` (line 2764).
4. Wraps the actual run with `state.toolMutationDepth` accounting (lines 2762-2775 call the `withToolMutation` helper at lines 2746-2754 that flips the `toolExecuting` flag for the duration of the call).
5. For `DOC_TOOLS = {edit_workspace, set_title, insert_image}` (line 2744) that succeeded, writes an `agent` revision at lines 2768-2774 — except when `edit_workspace` ran in proposal mode (`proposalModeOn()` is true), because in that case the revision is only committed on `applyProposal` (line 2265).
6. A throw inside `entry.run` is caught at line 2776 and converted to `{ok:false, tool:name, error:String(err.message || err)}`.

The wrapping is deliberate: a bug in any one tool implementation cannot tear the round apart. The OpenAI-compatible tool-call protocol stays legal even if a tool throws synchronously, because the round still produces a `tool(result)` row for every `tool_calls` entry. The matching outer try/catch in `handleToolCalls` (`alongside-notes.html` lines 2803-2807) re-wraps anything that escapes `executeToolCall` itself.

### `handleToolCalls(toolCalls, depth, context)` — round orchestrator

`handleToolCalls` (`alongside-notes.html` lines 2778-2853) is the round's conductor. It runs in five phases:

1. **Depth guard.** If `depth > 5` the function shows a toast "工具连续回合过多，先停在这里，你可以继续补充指令" and returns without recursing (`alongside-notes.html` lines 2783-2788). This caps fan-out even when the model keeps emitting new `tool_calls` in the continuation.
2. **Normalize and log `assistant(tool_calls)`.** Each `tc` is given a synthetic `id` if the provider omitted one (lines 2789-2792), then the whole array is logged with `meta:{kind:"tool_calls"}` and `status:"pending"` (line 2793).
3. **Execute each tool call.** For each normalized call, `handleToolCalls` opens a UI line via `ctx.toolUI?.line(toolCallLabel(...))` (line 2799), awaits `executeToolCall(tc, {readOnly:!!ctx.readOnly})` inside a try/catch (lines 2801-2807), lights the line green or red via `ln?.done(ok, summary)` (line 2808), then logs the `tool` row with `meta:{kind:"tool_result", ok:result.ok}` and `status: result.ok ? "success" : "error"` (lines 2810-2814). A failure of one tool does not stop the rest of the round.
4. **Build the continuation history.** The replacement message list is constructed in two parts (`alongside-notes.html` lines 2818-2822):

   ```text
   base prefix: "(可选【本轮选区】quote)\n【当前用户请求，优先于全部历史】userText"
   { role: "assistant", content: null, tool_calls: normalized }
   for each result: { role: "tool", tool_call_id: tc.id, content: JSON.stringify(result) }
   ```

   The base prefix comes from `ctx.toolHistory`, which the initial `aiRespond` initializes from `reply.baseHistory` (the full `fetchHistory + user message` set returned by the initial `callRealAPI` at line 4150) at line 2669 — the continuation does *not* re-read the database's old session. `handleToolCalls` carries the in-flight `toolHistory` forward (line 2820) so cross-round `assistant(tool_calls) ↔ tool(tool_call_id)` adjacency is preserved. This is the load-bearing contract `docs/regression-tool-continuation.js` verifies: a prior regression where `historyOverride` *replaced* `fetchHistory` instead of extending it caused the model to "lose memory" of what its own previous-round message had said (see `docs/regression-tool-continuation.js` lines 1-9).
5. **Recurse or finalize.** `handleToolCalls` calls `callRealAPI("", null, null, { continuation:true, session: state.session, historyOverride: toolHistory, readOnly:!!ctx.readOnly, signal: ctx.signal })` (lines 2828-2830). If the continuation returns more `tool_calls`, it recurses with `depth + 1` (line 2840). Otherwise the streamed/stripped `body` is rendered, an `actions:[{ label:"撤销修改", onClick: undoWorkspaceChange }]` is attached when the round contained an `edit_workspace` and proposal mode is off (lines 2847-2848), and the final assistant message is logged with `meta:{kind:"response_after_tool"}` (line 2851).

Two structural guarantees make the round survive partial failures:

- **Throw containment.** Both `executeToolCall` (line 2776) and the for-loop (lines 2803-2807) catch exceptions and emit `{ok:false}` tool results. A bug in `set_title` cannot stop `edit_workspace` from running in the same round. The historical regression at `docs/repair-acceptance-current.md` lines 81-87 documents the original symptom and the fix: previously the for-loop had no try/catch, so a tool that threw would interrupt everything and leave `state.generating` latched on — the spinner would spin forever and no further request would ever go out.
- **Workspace identity check.** `callRealAPI` snapshots `{ noteUid, workspaceRevision, session }` at line 4088 and throws "workspace context changed before request; retry" at lines 4091-4092 and 4096-4097 if any of them differ at the throw check. If `load_note` or `new_note` ran in a prior round of the same recursion, `buildSystemPrompt()` (line 4093, invoked again at line 4093 before the throw check) will pick up the new identity.

## 3. The atomic write: `applyWorkspaceOps` snapshot-then-rollback

All eleven `edit_workspace` operations run through `applyWorkspaceOps(view, ops)` in the editor island (`src/bn/island.jsx` lines 668-789). This is the function whose atomicity guarantee the round depends on: the tool's promise to the model is "操作批次原子执行，失败不改变工作区" (literally "the operation batch executes atomically; failure does not change the workspace"), declared in the schema description (`alongside-notes.html` line 3473).

The atomicity guarantee is implemented by:

```js
const snapshot = JSON.parse(JSON.stringify(editor.document));
const restore = () => {
  try { editor.replaceBlocks(editor.document, JSON.parse(JSON.stringify(snapshot))); }
  catch (e2) { console.error("[BN] edit_workspace 回滚失败:", e2 && e2.message); }
};
try {
  for (let i = 0; i < ops.length; i++) {
    // run each op against editor.updateBlock / removeBlocks / insertBlocks / replaceBlocks
  }
  ensureAnchorBadges();
  return null;     // null = success
} catch (e) {
  restore();
  ensureAnchorBadges();
  return ((e && e.message) || String(e)) + "。当前文档前12块：" + idx;
}
```

(`src/bn/island.jsx` lines 674-787; the `snapshot → run ops → on failure replaceBlocks(snapshot)` sequence is the contract cited in the page instructions and must not be weakened.)

Four properties of this design matter for the round:

1. **Snapshot is full-document and taken before any op runs.** `JSON.parse(JSON.stringify(editor.document))` at line 674 captures every top-level block's id, type, props, content, and children. A late op that throws will restore the document to the exact shape it had when `applyWorkspaceOps` was entered — including any block the model expected to still exist after `delete`.
2. **`replaceBlocks` is the only rollback primitive.** BlockNote 0.54 does not expose a transactional API, so the island simulates one by replacing the entire `editor.document` with the snapshot array (line 676). `ensureAnchorBadges()` runs after rollback (line 781) because the anchor ids may have pointed at blocks that the snapshot still has.
3. **Self-healing error feedback.** When the catch block fires at line 779, the function does not return a bare error string. It builds an inline block index of the first twelve blocks of the document at that moment (`src/bn/island.jsx` lines 784-786):

   ```js
   const idx = editor.document.slice(0, 12)
     .map(b => "[" + b.id + "]" + (plainOf(b).trim().slice(0, 20) || ("（" + b.type + "）")))
     .join("；");
   return ((e && e.message) || String(e)) + "。当前文档前12块：" + idx;
   ```

   The intent is that the model can pick a correct id from the same response and retry without waiting for the next snapshot — a single user turn can therefore self-correct. `fetchHistory` matches on the literal string `当前文档前12块` to find the inline list, and rewrites it with an expiry notice in cross-epoch contexts (`alongside-notes.html` lines 4042-4051; see `/openwiki/concepts/identity-and-snapshot.md`).
4. **Per-op validation, not per-op transactions.** Each op inside the loop throws on the first failure (e.g. `findBlock` at line 681, `replace_text` non-unique match at lines 736-738, `move` destination-id-equals-source-id at line 752). The matching runtime guarantee is therefore "all or nothing", not "the failing op is reverted and earlier ones kept". The `restore()` call restores the whole document to its pre-call shape even if op #7 of 10 threw after ops #1-6 had already committed.

The matching primitive at the AI Block Protocol layer (`__alongsideBN.batch` at `src/bn/island.jsx` lines 1036-1080) implements the same discipline — snapshot before pre-flight at line 1040, then either run every op or `editor.replaceBlocks(editor.document, snapshot)` at line 1066 — but the production edit path the model exercises is `applyWorkspaceOps`. The header comment at `src/bn/ai-protocol.js` lines 10-15 makes that the editorial decision: "生产编辑链路走 island.jsx 的 applyWorkspaceOps（快照回滚），两者平行".

The `AIProtocolEngine` class reachable through `__alongsideBN.createAIProtocolEngine` (`src/bn/ai-protocol.js` lines 1129-1538 plus the file header at lines 1-16) is explicitly **frozen**: its tree/graph block shapes for `flowchart` / `chart` / `todo` never matched the Mermaid-text `diagram` storage actually in the document. The engine is reachable for inspection but is not wired into the live editor; the test at `test/ai-protocol.test.js` stays green as a safety net.

```mermaid
flowchart TD
  A["executeToolCall to edit_workspace.run"] --> B["applyWorkspaceOps view, ops"]
  B --> S["snapshot equals JSON clone of editor.document"]
  S --> L{"loop over ops"}
  L -- op ok --> L
  L -- op throws --> C["catch"]
  C --> R["restore editor.replaceBlocks editor.document, snapshot"]
  R --> X["return error plus inline index of first 12 blocks"]
  L -- all done --> D["ensureAnchorBadges"]
  D --> Z["return null equals success"]
  X --> E["logExchange tool meta kind tool_result ok false"]
  Z --> E2["logExchange tool meta kind tool_result ok true"]
  E2 --> M["set lastSnapshot equals pre-edit HTML for undo button"]
```

*Caption: the atomicity discipline of `applyWorkspaceOps`. Snapshot is taken before any op runs; rollback is full-document `replaceBlocks(snapshot)`. The self-healing error message embeds the first twelve block ids so the model can retry in the same turn.*

### What the host does around `applyWorkspaceOps`

The host-side runner in `alongside-notes.html` lines 3498-3586 wraps `applyWorkspaceOps` with three responsibilities that are not part of the island contract but are part of the round:

- **`snapshotBefore = workspaceHTML()`** at line 3503 captures the entire editor HTML *before* the batch runs. On success it is stored in the module-scoped `lastSnapshot` at line 3523. The user-visible "撤销修改" button offered on the round's final assistant message (`alongside-notes.html` lines 2847-2848) calls `undoWorkspaceChange()` (`alongside-notes.html` lines 3217-3229), which awaits `setEditorHTML(lastSnapshot, "撤销修改")` (line 3220), resets PM history (line 3225), and immediately calls `toolSaveNote(null, true)` so the database cannot keep the AI's version behind a 5-second debounce (line 3227).
- **Pre-index of the affected blocks.** Lines 3505-3518 build `preTop = __alongsideBN.getDocument()` and a `preIdxById` map. Each operation's `target_id` is resolved to its pre-edit index, next-neighbour id, and the first 60 chars of its old text via `preInfo`. These are used after success to render a per-op preview segment.
- **Post-edit preview.** Lines 3544-3580 walk `afterTop = __alongsideBN.getDocument()` and emit, for each operation, the actually affected range rendered through `__alongsideBN.blockToMarkdown` (the same serializer as `workspaceSnapshotText`). The summary returned in the `tool(result)` is therefore `args.reply + "\n操作后笔记中相关块的实际内容（这就是笔记当前唯一内容，与用户屏幕一致；历史消息里你提交过的操作参数不是笔记里的另一份）：\n" + afterParts` at line 3580. The model reads the same Markdown vocabulary it sees in `read_workspace` and is told "this is the actual content of the note right now; nothing else exists" — preventing the failure mode where a model hallucinates a "ghost copy" of the note inside its own tool arguments.

In proposal mode (default on; controlled by `localStorage["alongside.review"]` via `proposalModeOn()` at line 2130), a successful edit goes through `beginProposal(...)` instead of being treated as immediately committed (`alongside-notes.html` lines 3526-3540). The user sees a floating bar with `应用修改` / `撤销` / `忽略`; `applyProposal()` writes the agent revision at line 2265, `undoProposal()` rolls back only agent-touched blocks via `undoProposalBlocks` (line 2285). The undo button on the final assistant message still works against `lastSnapshot`, so even after a proposal is applied, a stale round can be reverted to the pre-batch HTML.

## 4. The continuation request

`callRealAPI("", null, null, { continuation:true, session: state.session, historyOverride: toolHistory, readOnly:!!ctx.readOnly, signal: ctx.signal })` (`alongside-notes.html` lines 2828-2830 → 4074-4260) is the second leg of the round. Its differences from a normal user-initiated call:

- `userText` is the empty string and `quote` is `null`, so no new user prefix is appended to the messages array. The `messages` envelope at lines 4122-4126 reads `...(options.continuation ? [] : [{ role: "user", content: contextMsg }])`; for the continuation, the assistant + tool rows carried by `historyOverride` already end with a tool result, so the request body is just `system + history`.
- `options.historyOverride` short-circuits `fetchHistory` at line 4094 — `history = options.historyOverride.slice()`. This is the only place `historyOverride` is consulted, and its purpose is to preserve `assistant(tool_calls) ↔ tool(tool_call_id)` adjacency across the round boundary, with the initial `reply.baseHistory` from the first request already prepended by `aiRespond` (line 2669) so the model never loses context of its own prior messages in deep rounds.
- `options.session` overrides the implicit `state.session` lookup in `fetchHistory(8, options.session || state.session)` (line 4094), even though `handleToolCalls` already refreshed the in-flight context to the new `state.session` at line 2823.

`buildSystemPrompt()` runs again on line 4093 before the throw check at lines 4096-4097. This is load-bearing when the prior round ran `load_note` or `new_note`: those tools end with a `commitWorkspace` + `setEditorHTML` that increments `state.docEpoch` (and possibly `state.noteUid` and `state.session`) (`alongside-notes.html` lines 1623-1636). The next continuation therefore sees the fresh identity preamble and a fresh micro-state; if the body was rebuilt the model still has to call `read_workspace` again to learn the new ids.

If the continuation itself returns more `tool_calls`, `handleToolCalls` recurses with `depth + 1` (line 2840). If the continuation returns a plain text body, that body is rendered with the optional `actions:[{ label:"撤销修改", onClick:()=>undoWorkspaceChange() }]` and the final assistant message is logged with `meta:{kind:"response_after_tool"}` (line 2851). The two distinct final-message kinds are:

| Branch | `meta.kind` | When |
| --- | --- | --- |
| Plain reply at the user turn | `response` | `callRealAPI` returned `{body}` with no `tool_calls` (logged at `alongside-notes.html` line 2689 inside `aiRespond`) |
| Reply after tool execution | `response_after_tool` | `handleToolCalls` finished with no further tool calls (`alongside-notes.html` line 2851) |

The `meta.kind` matters at read time: `fetchHistory` drops `tool_claim`, `proactive_comment`, `meta.ok === false`, and missing-kind assistant messages (line 4065), so the model never sees a fake "I already saved the note" reply that was generated by the host's mock path — and the `epoch` field that `logExchange` stamps onto every payload (line 2119) is the lever `fetchHistory` uses to invalidate block-id lists embedded in tool results from prior documents.

## 5. `logExchange` and `docEpoch`

Every row of the round is persisted via `logExchange(role, payload)` (`alongside-notes.html` lines 2103-2122). The function always stamps the current `state.docEpoch` into `meta`:

```js
meta: payload.meta ? { ...payload.meta, epoch: state.docEpoch || 0 } : { epoch: state.docEpoch || 0 },
```

(`alongside-notes.html` line 2119.) So `assistant(tool_calls)`, each `tool(result)`, and the final `assistant` reply all carry the same `epoch` value, which is the epoch that was in effect when `setEditorHTML` last rebuilt the editor.

`setEditorHTML` (`alongside-notes.html` lines 1623-1636) is the single point where the epoch bumps:

```js
async function setEditorHTML(html, reason){
  cancelProactive();
  if (activeProposal) confirmProposal("superseded");
  state.docEpoch = (state.docEpoch || 0) + 1;   // line 1628
  state.systemReplacing = true;
  try { return await setEditorHTMLInner(html, reason); }
  finally { state.systemReplacing = false; resetProactiveContext(); }
}
```

If a later `setEditorHTML` (note load via `loadNote` at line 1759, new note via `commitWorkspace` at line 1672, undo, Markdown import at line 1750, boot restore) bumps `docEpoch`, every old tool message becomes "from a previous document", and any "当前文档前12块" list inside an old tool result is replaced by the expiry notice in `fetchHistory` (`alongside-notes.html` lines 4042-4051).

The four messages the round produces therefore look like this on the wire:

```text
user            (kind: "request",              epoch: E)
assistant       (tool_calls: [...],            meta: { kind: "tool_calls", status: "pending", epoch: E })
tool (1)        (tool_call_id, content: JSON,  meta: { kind: "tool_result", ok, status, epoch: E })
tool (2)        (tool_call_id, content: JSON,  meta: { kind: "tool_result", ok, status, epoch: E })
assistant       (text: body,                   meta: { kind: "response_after_tool", status: "complete", epoch: E })
```

(`alongside-notes.html` lines 2793, 2810-2814, 2851, plus the universal epoch stamp at line 2119.)

## 6. Failure containment — what does *not* tear the round

The round is designed to degrade, not abort, on three classes of failure:

- **Tool throws.** `executeToolCall` wraps the throw as `{ok:false, error: String(err.message || err)}` (`alongside-notes.html` line 2776); the outer for-loop in `handleToolCalls` re-wraps anything that escaped (`alongside-notes.html` lines 2803-2807). The round keeps going; the failure shows as a red `b-tool-line` and the next tool in the round still runs.
- **`edit_workspace` op throws.** `applyWorkspaceOps` rolls back via `replaceBlocks(snapshot)` (`src/bn/island.jsx` lines 675-678, 779-780) and returns the self-healing error message with the inline block index. `handleToolCalls` logs `meta:{kind:"tool_result", ok:false}`; the model's continuation sees the failure and can retry in the same turn using the id it just learned.
- **Whole-round exception.** A `handleToolCalls` exception (e.g. log failure) is caught at the call site in `aiRespond` (`alongside-notes.html` lines 2672-2678) and turned into a single AI message that asks the user to retry; `finishGenerating()` resets the generation flag and the bubble unlocks.

There are also three classes of failure that *do* abort the round cleanly:

- **Workspace identity changed mid-round.** `callRealAPI` snapshots `{noteUid, workspaceRevision, session}` (line 4088) and throws if any differ at the throw check (lines 4091-4092 and 4096-4097). The throw propagates to the caller (`handleToolCalls` lines 2831-2837 catches it, logs a `kind:"tool_result", ok:false` AI message, and stops the round — the model was asked a question under identity `X` and is not allowed to answer under identity `Y`).
- **Depth cap.** `handleToolCalls` returns without recursing once `depth > 5` (`alongside-notes.html` lines 2783-2788).
- **Empty body after `finishReason === "length"`.** A length truncation strips the visible body; `emptyBodyNotice(finishReason)` (lines 4266-4270) returns a specific user-facing explanation that distinguishes length truncation from a true empty reply.

## 7. Undo and `lastSnapshot`

The user-visible "撤销修改" button is wired only for rounds that included an `edit_workspace` call AND that ran in direct mode (not proposal mode) (`alongside-notes.html` lines 2847-2848). The button is offered by the final assistant message in the round and calls `undoWorkspaceChange()` (`alongside-notes.html` lines 3217-3229):

```js
async function undoWorkspaceChange(){
  if (!lastSnapshot) { showToast("没有可撤销的修改"); return; }
  const ok = await setEditorHTML(lastSnapshot, "撤销修改");
  lastSnapshot = null;
  if (!ok) { showToast("撤销失败，工作区未变化"); return; }
  if (window.__alongsidePM?.resetHistory) window.__alongsidePM.resetHistory(window.pmView);
  saveAll(); updateWatch();
  await toolSaveNote(null, true);   // immediate save — bypass 5s debounce
  showToast("已撤销，工作区回到修改前");
}
```

Three properties to preserve:

1. **`lastSnapshot` is captured before the batch, not after.** It is the pre-edit full HTML (`workspaceHTML()` at `alongside-notes.html` line 3503). A later `setEditorHTML` bumps `docEpoch`, so any further tool result in this session belongs to a different document than the one being rolled back.
2. **The undo is itself a `setEditorHTML`.** Because `state.docEpoch` increments on every `setEditorHTML` (`alongside-notes.html` line 1628), a subsequent round in the same session sees the rolled-back document as "epoch `E+1`", and any earlier tool result with embedded block ids from epoch `E` is replaced by the expiry notice in `fetchHistory` (lines 4042-4051). The model therefore cannot use an old tool result's id to act on the rolled-back document.
3. **The save is forced, not debounced.** `toolSaveNote(null, true)` at line 3227 passes the "immediate" flag so the rollback is persisted in the same request, not queued behind the 5-second debounce. Without this, a refresh within the debounce window would resurrect the AI's version from the database.

## 8. End-to-end invariants

Six invariants hold across the round and are the reason a partial failure cannot desynchronize the model from the user's screen:

- **`assistant(tool_calls) → tool(tool_call_id)` adjacency.** `fetchHistory` groups rows into a round and drops the whole round if any `tool_call_id` is missing (`alongside-notes.html` lines 4023-4054). The continuation's `historyOverride` carries the in-flight round across `callRealAPI` recursion (line 2820), initialized from `reply.baseHistory` at line 2669, so a multi-round sequence never breaks adjacency.
- **Snapshot is the only authoritative id source.** The OPS discipline and the snapshot's preamble both state the rule (`alongside-notes.html` lines 3409 and 3955); `fetchHistory` enforces it by rewriting stale-epoch lists (`alongside-notes.html` lines 4042-4051). A model's prior tool result can never re-introduce an id from a previous document.
- **`applyWorkspaceOps` is all-or-nothing.** Snapshot is taken before any op runs (`src/bn/island.jsx` line 674); rollback is full-document `replaceBlocks(snapshot)` (lines 675-678, 779-780). The schema description the model reads (`alongside-notes.html` line 3473) and the host comment (`src/bn/island.jsx` lines 668-671) both promise "失败不改变工作区"; the implementation matches.
- **Self-healing error message.** `applyWorkspaceOps`'s catch block embeds the first twelve block ids of the post-rollback document (`src/bn/island.jsx` lines 784-786). The model can self-correct in the same round instead of waiting for the next snapshot.
- **Same serializer for snapshot and preview.** Both the snapshot block fences (`alongside-notes.html` line 3937 via `BN.blockToMarkdown`) and the `edit_workspace` post-edit summary (lines 3544-3580 via `window.__alongsideBN.blockToMarkdown` at `src/bn/island.jsx` lines 870-885) go through the same Markdown serializer. The model cannot read one Markdown vocabulary in `read_workspace` and see a different one in its own tool results.
- **`epoch` travels with every message.** `logExchange` stamps `state.docEpoch` into every `meta` (`alongside-notes.html` line 2119), so the round's `assistant(tool_calls)`, every `tool(result)`, and the final `assistant` reply all share one `epoch` value. That value changes only on `setEditorHTML` (`alongside-notes.html` line 1628).

## 9. Configuration and extension points

The round's "knobs":

- **Max tokens and model URL** — `localStorage["alongside.cfg"]` (`alongside-notes.html` line 4130 reads `Number(c.max_tokens) || 16384`, default 16384; line 4121 reads `c.model`). Reasoning models can spend all of `max_tokens` inside `<think>…</think>` and produce a visible body of zero characters — `emptyBodyNotice` (lines 4266-4270) distinguishes this from a true empty reply.
- **Stream idle timeout** — `idleMs = Math.max(Number(options.streamIdleMs) || 60000, 1000)` (`alongside-notes.html` line 4212). The 60-second default is the wall-clock time the SSE parser is willing to wait between chunks before it aborts and surfaces a timeout error.
- **Snapshot length cap** — `SNAPSHOT_LIMIT = 24000` chars (`alongside-notes.html` line 3948). A doc longer than this has its oldest blocks dropped from the snapshot head with an explanatory note.
- **Tool round depth** — `depth > 5` stops recursion (`alongside-notes.html` lines 2783-2788). The value is fixed; changing it is a deliberate policy edit.
- **Proposal mode** — `proposalModeOn()` reads `localStorage["alongside.review"]` (`alongside-notes.html` line 2130). Default on; turning it off makes `edit_workspace` write the agent revision immediately at `executeToolCall` lines 2768-2774 instead of going through the proposal bar, and re-enables the "撤销修改" button on the round's final assistant message (the button is suppressed in proposal mode at lines 2847-2848 because the floating bar already carries undo).
- **Read-only discussion mode** — `send({readOnly:true})` (line 3054) prepends the discussion banner at line 4093 and restricts `TOOLS` to `DISCUSSION_TOOLS = {read_workspace, note_history, read_note, search_notes}` at line 4127. `executeToolCall` enforces the same gate at runtime (line 2757-2758): any document-mutating tool is rejected before its `entry.run` ever runs.

To add a new tool, the comment at `alongside-notes.html` lines 3438-3442 is unambiguous: add an entry to `TOOL_REGISTRY`, and `TOOLS` (the array sent to the model at lines 3920-3923) and the `executeToolCall` dispatcher pick it up automatically. The OPS-prose paragraph that names the tool is hand-maintained (lines 3408-3428) and must be edited in lockstep — the prose order and wording are tested by `docs/regression-ops-coverage.js`.

## 10. Tests that exercise this round

The round is exercised end-to-end by three Playwright-driven audits and one standalone mock-server regression:

- **`docs/audit-full-verify.js`** is the host-side audit suite. Item 5 (`docs/audit-full-verify.js` lines 143-224) — the "九工具矩阵" — calls `executeToolCall` for `set_title` (line 149), then runs all eleven `edit_workspace` ops via `PM.applyWorkspaceOps` (lines 165-180), then explicitly asserts the rollback-on-bad-id property by sending `[{ op:"delete", target_id:"不存在的ID" }]` and confirming the doc is unchanged after the failed call (lines 183-184). It also asserts `replace_text` rejects non-unique matches (lines 189-190) and unknown op names (line 187) — both are the same catch path that produces the inline block-index error message in production. Item 7 (lines 297-312) exercises `undoWorkspaceChange()` with `lastSnapshot=null` and expects the toast "没有可撤销的修改". Item 8 (lines 314-341) seeds a doc with `setEditorHTML(...)` and a title, then deletes every block including the title and asserts `applyWorkspaceOps` returns `null` (success) and the document is empty.
- **`docs/regression-ops-coverage.js`** is the live regression script that drives `executeToolCall` directly through `window.__ops.call(name, args)` (line 102). Group A (lines 117-185) runs each of the eleven atomic ops against a known seed and asserts the post-state. Group C (lines 250-300+) is the self-healing path: bad id returns an error containing `当前文档前12块`, the script parses the embedded index to recover a real id, retries, and succeeds (C1/C2); an ambiguous `replace_text` reports the hit count and a more specific `find_text` succeeds (C3/C4); a batch whose second op fails is rolled back whole (C5); empty markdown reports an error containing `为空` (C6); unknown ops list the supported set (C7).
- **`docs/regression-tool-continuation.js`** is a mock-model regression that records every `/chat/completions` POST. It scripts a 6-call conversation where rounds 2 and 3 each emit tool calls before resolving to a plain reply. Assertions (1) the continuation request carries the full conversation base — earlier user and assistant turns, not just the latest tool round — (2) the base persists across multi-tool rounds, (3) the assistant/tool adjacency is legally shaped for OpenAI compatibility, and (4) the final reply renders. The script header at lines 1-9 documents the historical regression that motivated it: a previous version of `historyOverride` *replaced* `fetchHistory` instead of extending it, so the model's first tool result saw no prior context at all.
- **`docs/context-integrity.md` lines 39-42** documents the live-model verification of the four-message round shape: SSE streaming, model-driven `replace_text`, atomic batch + one-click undo, `append` table block, mermaid image placeholder → real image at `/images/`, refresh-restores-session-and-note, pause-comment (companion mode). The key used for that verification was invalidated by the provider (401, code-independent); swapping in a valid key re-enables the live-model check.

The `AIProtocolEngine` regression at `test/ai-protocol.test.js` exercises the frozen engine separately and is not part of the live round — it exists only as a safety net for the day someone revives the engine under the `docs/design-decisions.md` §11 dual-track plan.

## See also

- `/openwiki/concepts/ai-block-protocol.md` — the projection layer, frozen `AIProtocolEngine`, and the `__alongsideBN` tool surface.
- `/openwiki/concepts/contracts.md` — the `__alongsidePM.applyWorkspaceOps` / `__alongsideBN.batch` contract, the `TOOL_REGISTRY` schema/run pair, and the host/island member list with version semantics.
- `/openwiki/concepts/identity-and-snapshot.md` — `note_uid`, `version` CAS, `docEpoch`, and the schema-2 envelope; the `fetchHistory` stale-epoch rewrite that makes this round safe across document rebuilds.
- `/openwiki/concepts/system-prompt-and-tools.md` — the two-part system prompt (persona + OPS), the `TOOL_REGISTRY` derivation of the `TOOLS` array, and the four-message round's broader framing.
- `/openwiki/architecture/editor-island.md` — how `applyWorkspaceOps` and `__alongsideBN.batch` are mounted into the BlockNote/React island, the focus-mode plugin, and the anchor Ctrl+click semantics.
- `/openwiki/workflows/save-and-cas.md` — the `setEditorHTML` / `commitWorkspace` / `toolSaveNote` path that bumps `docEpoch` and persists the document after the round.
- `/openwiki/workflows/streaming-and-think.md` — the streaming SSE parser, the `stripThink` cross-chunk-safe `<think>` handling, and `emptyBodyNotice`.
- `/openwiki/workflows/companion-modes.md` — how the `readOnly:true` discussion flag is wired into `send`, `executeToolCall`, and `TOOL_REGISTRY` filtering.
