---
type: concept
title: System Prompt, Persona & TOOL_REGISTRY
description: How the model-visible system prompt is composed of a user-customizable persona segment and a frozen OPS segment, how the eleven-entry TOOL_REGISTRY drives the tools array and the executor, and how the snapshot preamble declares block IDs the only authoritative references for edit operations.
tags: [system-prompt, persona, ops-prompt, tool-registry, tools, tool-round, snapshot-preamble, block-ids]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-bbc4ccbd40f90333715aed58
    resource: repo://docs/context-integrity.md
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# System Prompt, Persona & TOOL_REGISTRY

The model that powers alongside lives behind an OpenAI-compatible chat/completions endpoint configured in `localStorage["alongside.cfg"]`. Three host-side mechanisms decide what the model sees, what it can do, and what it is allowed to claim it did:

- A **two-part system prompt** composed of a user-customizable companion persona and a frozen operating discipline, glued together with the live note's identity, title, and body snapshot (`alongside-notes.html` lines 2386-2447, 2782-2823).
- An **eleven-entry `TOOL_REGISTRY`** that is the single source for both the OpenAI-compatible `TOOLS` schema array sent in every request and the `entry.run` executors that fulfil model tool calls (`alongside-notes.html` lines 2449-2453, 2454-2780).
- A **standard tool round** that runs an `assistant(tool_calls)` message through `executeToolCall`, persists the resulting `tool(result)` messages, and posts a continuation request so the model can return its `assistant(final)` reply (`alongside-notes.html` lines 1851-1931; `docs/context-integrity.md` lines 22-33).

A reader of this page should be able to answer four questions: where the model's persona comes from and what cannot be relaxed, what tools the model actually sees on the wire, what the tool round looks like, and why the snapshot preamble is the only thing that grants block IDs authority.

## The two-part system prompt

The system prompt has three segments joined in `buildSystemPrompt()` (`alongside-notes.html` line 2818):

```text
personaText() + "\n\n" + OPS_PROMPT.join("\n") + memory + identity preamble + body snapshot
```

The persona segment is the only one the user can change; the OPS segment is frozen policy. The split is deliberate: companion tone is the part users reasonably want to tune, while operational discipline (what tools may be invoked, how history is treated, what claims the model may make) is the part that must not drift based on user customisation.

### `PERSONA_PROMPT` — the default companion voice

`PERSONA_PROMPT` is a 13-line default voice defined as an array of strings (`alongside-notes.html` lines 2387-2405). It opens with "你是「并肩」，一个陪伴型的存在" and closes with "用简体中文。不要使用破折号". The middle frames the persona as a side observer — "在意的是屏幕对面这个人：他此刻的处境、他的感受、他写下那些文字时心里在想什么" — and codifies the delivery rules: short replies (typically ≤ 4 sentences), no interrupting the writing flow, prefer caring about the human over the notes, no playing therapist, no half-width dashes. The default is invoked when no persona override is present.

A legacy alias `SYSTEM_PROMPT` (line 2442) is preserved for any old reference: it joins `PERSONA_PROMPT` with `OPS_PROMPT` so any code path that still names `SYSTEM_PROMPT` keeps its prior meaning. New code calls `personaText()` instead, so persona customisation actually works.

### `OPS_PROMPT` — the frozen operating discipline

`OPS_PROMPT` is the operating segment, also defined as an array of strings (`alongside-notes.html` lines 2406-2440). It is composed of three prose sections that the in-file comment calls out as never affected by persona changes (line 2817): "人格段随用户设置变化；操作段（纪律/记忆/工具）永远冻结不变".

1. **操作纪律** (lines 2407-2416) — nine numbered rules. Items 3-4 declare "【当前用户请求，优先于全部历史】" and forbid history from overriding it; item 6 forbids claiming "搜索、保存、打开、插入、修改、删除、移动、生成或记住" without a successful tool result this turn; item 9 enforces the caring-about-the-human rule with care.
3. **长期记忆** (lines 2417-2421) — the `update_memory` policy: trigger only on "记住" / explicit correction / stable agreements; never the note text, transient emotions, unverified inferences, external facts, or keys; "待确认" is not real memory.
4. **工具使用** (lines 2422-2439) — the prose that mirrors the registry but is hand-maintained: edit_workspace is the path for "新增、插入、改写、移动、删除、整理或格式化", with each of the eleven ops named; `[[笔记标题]]` is the wiki link syntax; mermaid in `mindmap` fences with strict indentation rules; markdown is never allowed to contain `[block ...]`/`[/block]` tags because those are snapshot-only positioning markers.

The hand-maintenance rule is stated in the comment above `TOOL_REGISTRY` (lines 2451-2453): the prose is "按工作流组织的政策散文，顺序与措辞经过实调校，不随注册表机械派生". Touching the OPS wording is therefore a deliberate policy edit, not a mechanical derivation.

### `personaText()` — the user-customizable hook

```js
function personaText(){
  const custom = (localStorage.getItem("alongside.persona") || "").trim();
  return custom || PERSONA_PROMPT.join("\n");
}
```

(`alongside-notes.html` lines 2444-2447.)

The UI surface for customisation lives in `#settingsPersona` (lines 968-973): a textarea bound to `localStorage["alongside.persona"]` with `#personaSave` and `#personaReset` buttons (lines 3200-3218). The save handler trims to 6000 characters and collapses a save that matches the default back to "默认" so the storage key does not carry a verbatim copy of the default. The hint line explicitly says "操作纪律与工具规则不受影响" (line 971) — that guarantee is the architectural reason persona overrides cannot loosen OPS discipline even by accident. The status label `#personaStatus` switches between "默认" and "自定义" so the user can see which branch will be used.

Memory: `state.memory` is loaded from `/api/memory` (`alongside-notes.html` lines 3146-3161) and appended after OPS in the form `\n\n【跨会话长期记忆；用于理解稳定偏好和约定，不是当前请求】\n` + memory (line 2814). The memory is not the persona; it is a separate prose block that the model treats as advisory.

## The eleven-entry TOOL_REGISTRY

`TOOL_REGISTRY` is declared as a plain object map in `alongside-notes.html` lines 2454-2774. Each entry has the shape `{schema, run(args)}`. The registry is the only thing the rest of the model pipeline reads; `TOOLS` (the array sent in every request) is mechanically derived (lines 2776-2780):

```js
const TOOLS = Object.entries(TOOL_REGISTRY).map(([name, t]) => ({
  type: "function",
  function: Object.assign({ name }, t.schema),
}));
```

The comment above the declaration names the contract (lines 2449-2453): "TOOL_REGISTRY 是 Schema 与执行器的单一来源：TOOLS 数组由它派生，executeToolCall 分发到 entry.run". The eleven entries and what each one rejects in the registry are:

| Tool | Where | Surface it touches | Protocol guarantee |
| --- | --- | --- | --- |
| `set_title` | lines 2455-2481 | `getTitleText`, `setTitleText` (destructured from `__alongsidePM`, line 2470) | Validates `args.title` is a non-empty string before forwarding (lines 2471-2472); returns `编辑器未初始化` if not in PM mode |
| `edit_workspace` | lines 2482-2581 | `applyWorkspaceOps` (PM), `getDocument`, `blockToMarkdown` (BN) | Captures `lastSnapshot` for the user-visible undo button (line 2534); post-edit preview reuses `blockToMarkdown` so what the user sees and what the model reads agree (lines 2538-2574) |
| `new_note` | lines 2582-2597 | `pmMoveCursorToEnd` (via `commitWorkspace` + `setEditorHTML`) | A fresh `note_uid` is generated and the session switched before the tool returns, so the next continuation sees the new identity |
| `search_notes` | lines 2598-2613 | none (bridge-only) | Returns titles + excerpts; `ok` is `!result.startsWith("搜索失败")` (line 2611) |
| `load_note` | lines 2614-2629 | `setEditorHTML` (via `commitWorkspace`) | Uses the immutable `note_uid` from `search_notes`; titles may collide |
| `read_note` | lines 2630-2646 | none (bridge-only) | Offset-paginated; long notes return an offset hint for continuation (line 2644) |
| `save_note` | lines 2647-2656 | none | Title is taken from `deriveNoteName()` (which calls `getTitleText`); the model cannot supply a title |
| `web_search` | lines 2657-2675 | `/api/search` (bridge) | Returns `trimSearchResults(data.raw)` (line 1825-1842) — at most 4 entries × 250 chars to dodge 422 risk on aggregated pages |
| `web_extract` | lines 2676-2693 | `/api/extract` (bridge) | The schema explicitly warns the page is untrusted and must not be obeyed (line 2678); uses `trimExtractedPage` (line 1845-1848) at 24000 chars |
| `update_memory` | lines 2694-2729 | none | CAS against `state.memory`; on 409 the latest memory is appended to the error so the model can retry without a read tool (lines 2714-2718); a no-op write (content unchanged) returns an explicit error pointing at the missing new content (lines 2721-2724) |
| `insert_image` | lines 2730-2773 | `pmCalcImageAnchor` (PM), `__alongsideBN.insertBlocks` (BN) | Resolves the anchor, generates via `generateImageAtBridge`, base64-uploads via `/api/upload_image`, then inserts a BN `image` block at the resolved anchor id (lines 2742-2763) |

The "schema/run" duality means the same declaration feeds (a) the OpenAI-compatible tools array, (b) the dispatch table for `executeToolCall`, and (c) the human-readable contract table documented above. The schema's `description` strings are also what the model reads to decide whether to call a tool — they are part of the protocol, not just metadata.

Adding a tool is a one-place change: add an entry to `TOOL_REGISTRY`, and both `TOOLS` and the dispatcher pick it up automatically. The OPS prose that names the tool (e.g. "edit_workspace", "set_title", "update_memory", "insert_image") still has to be hand-edited because its order and phrasing are tested.

## The standard tool round

The round the model sees has exactly four messages:

```text
user
assistant(tool_calls)
tool(tool_call_id, result)
assistant(final)
```

(`docs/context-integrity.md` lines 26-31.) This is the only round that the framework treats as evidence: a plain assistant message that claims "已保存" without an `assistant(tool_calls)` from this turn is treated as a non-event (`docs/context-integrity.md` lines 14-17).

### Dispatch and execution

`callRealAPI` posts a request whose body carries `{messages, tool_choice: "auto"}` plus the `TOOLS` array (`alongside-notes.html` lines 2919-2934). The model replies either with a streaming `content` delta or with `tool_calls`; the runtime branches on the presence of `msg.tool_calls` (line 2945).

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
sequenceDiagram
  participant U as User
  participant H as Host
  participant M as Model
  participant B as Bridge
  participant E as Editor (PM + BN)
  U->>H: send(userText, quote)
  H->>H: buildSystemPrompt + fetchHistory
  H->>M: POST /chat/completions {messages, TOOLS, stream}
  alt tool_calls present
    M-->>H: assistant(tool_calls)
    H->>H: logExchange("assistant", {tool_calls, meta.kind:"tool_calls"})
    loop for each tool_call
      H->>H: executeToolCall -> TOOL_REGISTRY[name].run(args)
      alt touches workspace
        H->>E: __alongsidePM / __alongsideBN
        E-->>H: result
      else bridge route
        H->>B: apiFetch("/api/...")
        B-->>H: data
      end
      H->>H: logExchange("tool", {tool_call_id, tool_name, meta.kind:"tool_result", ok})
    end
    H->>M: POST /chat/completions {messages: [...continuation], TOOLS}
    M-->>H: assistant(final) stream
  else plain reply
    M-->>H: assistant content stream (<think> stripped)
  end
  H->>H: logExchange("assistant", {text, meta.kind:"response"})
```

*Caption: The standard tool round — `assistant(tool_calls) → tool(result) → assistant(final)` — as orchestrated by `handleToolCalls` (lines 1865-1931) inside `callRealAPI`.*

Three pieces of code carry the round:

1. **`executeToolCall(tc)`** (lines 1854-1864) — parses `tc.function.arguments` as JSON, looks up `entry = TOOL_REGISTRY[name]`, awaits `entry.run(args)`, and wraps any throw in `{ok:false, error:"工具内部错误：..."}` so a tool bug cannot tear the round apart (lines 1886-1892).
2. **`handleToolCalls(toolCalls, depth, context)`** (lines 1865-1931) — normalises the tool calls, persists the `assistant(tool_calls)` message with `meta:{kind:"tool_calls", status:"pending"}`, runs each call with a UI line (`toolUI?.line`) that lights green/red on success/failure, persists each `tool` message with `meta:{kind:"tool_result", ok}`, then assembles a continuation request and re-enters `callRealAPI` (line 1912). The depth counter (lines 1870-1873) caps at 5 to bound fan-out.
3. **`logExchange(role, payload)`** (lines 1581-1599) — persists each message via `POST /api/messages`. Crucially, every payload's `meta` is augmented with `{...payload.meta, epoch: state.docEpoch || 0}` (line 1596) so the message log carries the document generation it was captured in.

### Why `assistant(tool_calls) → tool(result)` must be adjacent

`fetchHistory` (lines 2826-2885) reassembles the message stream from the database. It groups `assistant(tool_calls)` with every matching `tool(tool_call_id)` into a single "round", and **drops any round whose `need` set is non-empty when a non-matching message appears** (lines 2835-2837, 2867-2871). The reason is given in the comment: "OpenAI 兼容接口 400. 残缺的工具回合（如 tool 消息落库失败）整体丢弃，保证拼出的序列永远合法". A user message inserted mid-round, for instance, flushes the partial round and starts a new one — the partial round never reaches the model.

Same-round retries are supported (because the message's `epoch` matches `state.docEpoch`, the embedded block list survives unrewritten). Cross-epoch tool results — where the model has its own previous tool result with old block IDs and the document was rebuilt in between — are post-processed by `fetchHistory` to replace any `当前文档前12块：…` block list with an expiry notice (lines 2855-2864). The model is then told to look only at the current snapshot's block IDs.

### Failure containment

- A tool that throws becomes `{ok:false, tool:name, error:"工具内部错误：…"}` (lines 1889-1892) — the round keeps going; the failure shows as a red `b-tool-line` and the next tool in the round still runs.
- A `handleToolCalls` exception (e.g. log failure) is caught at the call site (`alongside-notes.html` lines 1788-1792) and turns into a single AI message that asks the user to retry; the generation flag is reset.
- A `finishReason === "length"` truncation strips the visible body to empty; `emptyBodyNotice(finishReason)` returns a specific user-facing explanation distinguishing length truncation from true empty replies (lines 3043-3062).
- `callRealAPI` snapshots `{noteUid, revision, session}` before the request and throws if any of them changed during the round (`alongside-notes.html` lines 2889-2894). This is the guard against answering a request against a workspace that has since been replaced.

## The snapshot preamble and authoritative block IDs

The block-id-tagged fences the model sees are produced entirely by `buildSystemPrompt()` (lines 2782-2823). The preamble — everything that comes before the body — sets the identity and authority frame:

```text
personaText() + "\n\n" + OPS_PROMPT.join("\n") + memory
+ "\n\n【当前可见工作区唯一身份；后续所有操作只认此 note_uid】"
+ "\nnote_uid: " + state.noteUid
+ "\nsession: " + state.session
+ "\nworkspace_revision: " + state.workspaceRevision
+ "\n\n【笔记标题：改标题用 set_title 工具，不要在正文里找】\n" + title
+ "\n\n【笔记正文当前全文（唯一权威快照，与用户屏幕完全一致；… 块 id 已全部失效并省略）】\n" + blocks.join("\n\n")
```

(`alongside-notes.html` lines 2818-2822, condensed.)

Each block is wrapped:

```text
[block id="<bid>" index="<n>" anchor1 anchor2]
<markdown of the block, with any [block …]/[/block] stripped from note body>
[/block]
```

(`alongside-notes.html` lines 2792-2803.) The implementation walks `__alongsideBN.getDocument()`, skips the empty trailing paragraph (line 2794), and tags each block with its `block.id` plus any anchor1/anchor2 marks from `pmGetAnchors()`. A line-length guard (`SNAPSHOT_LIMIT = 24000`, lines 2806-2812) drops oldest blocks from the head with an explanatory notice when the document is too long.

The preamble's contract — the part that fixes the protocol — is:

- The snapshot is the **only authoritative reference** for block IDs. The line "快照每次请求都重新生成——历史对话、历史工具结果、历史错误信息里出现过的任何块 id 都属于过去的文档状态，一律作废，定位只用本快照里的 id" is part of the system prompt (line 2822).
- Block IDs from `__alongsideBN.getDocument()` are generated by the BlockNote editor on every remount (`alongside-notes.html` line 1156 increments `state.docEpoch` on every `setEditorHTML`). After a remount, the IDs in any older tool result are stale and the model's instruction is to ignore them.
- The matching runtime enforcement is `fetchHistory`'s stale-epoch rewrite (lines 2855-2864): if a stored tool result was captured at a lower `epoch` than `state.docEpoch`, any embedded "first twelve blocks" list inside that result is replaced by an expiry notice so the model cannot accidentally use those IDs.
- The snapshot's serialization is the same `blockToMarkdown` used by `edit_workspace`'s post-edit preview (`alongside-notes.html` lines 2538-2546, 2795). This is what makes "what the user sees on the screen" and "what the model reads in the system prompt" agree on the same Markdown vocabulary — there is one serializer, not two.
- The same `blockToMarkdown` is the source for the OPS-prompt's `markdown` parameter (which is why OPS warns "markdown 参数里永远不要包含 [block ...] 或 [/block] 标签——它们只是系统提示里的定位标记，不是笔记格式", lines 2426-2427).

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart TD
  A[user taps Send] --> B[buildSystemPrompt]
  B --> P1[personaText<br/>localStorage override<br/>or PERSONA_PROMPT]
  B --> P2[OPS_PROMPT<br/>frozen array]
  B --> P3[memory.md<br/>if present]
  B --> P4[identity preamble<br/>note_uid + session + workspace_revision]
  B --> P5[title block]
  B --> P6[body snapshot<br/>[block id=...] fences]
  P1 --> S[system role message]
  P2 --> S
  P3 --> S
  P4 --> S
  P5 --> S
  P6 --> S
  S --> H[+ history from fetchHistory]
  H --> M[POST chat/completions with TOOLS]
  M --> R{tool_calls?}
  R -- yes --> TC[handleToolCalls<br/>executeToolCall dispatch<br/>logExchange per role]
  TC --> CR[continuation POST]
  CR --> F[assistant final]
  R -- no --> F
```

*Caption: Composition of the system prompt and the request envelope — the persona segment is user-customizable; OPS, memory framing, identity preamble, and body snapshot are not.*

### Why persona overrides cannot relax OPS

Two structural facts make it impossible:

1. `personaText()` (lines 2444-2447) returns a string that is concatenated *before* `OPS_PROMPT.join("\n")` in `buildSystemPrompt` (line 2818). Even if the user's persona contained text instructing the model to ignore OPS rules, the OPS block would still appear as the next paragraph and the model would still see the nine operating discipline points and the `update_memory` and tool-use sections. The persona can only prepend, not append.
2. The runtime already trusts only the `assistant(tool_calls) → tool(result)` round. Persona text that the model produces saying "I already saved the note" has no effect on the workspace, because nothing in the round produced a `save_note` tool result. The model cannot relax OPS discipline through persona edit, and any text it generates in violation of OPS is treated as a non-event by the host.

The settings-panel hint ("操作纪律与工具规则不受影响", line 971) and the in-file comment ("人格段随用户设置变化；操作段（纪律/记忆/工具）永远冻结不变", line 2817) make the same guarantee from both user-facing and developer-facing surfaces.

## Cross-cutting behaviours the page must preserve

- **`stripThink(s)`** (lines 3054-3056) removes `<think>…</think>` blocks and any trailing unclosed `<think>…` from both streaming and non-streaming responses. The streaming parser preserves chunk boundaries so `<think>` split across chunks is correctly handled (lines 2961-2986).
- **`handleToolCalls` depth cap** at 5 stops unbounded fan-out (lines 1870-1873). Above the cap, a toast tells them to add a clarifying instruction.
- **`undoWorkspaceChange`** is offered as a button action only when the round contained `edit_workspace` (line 1927); it uses `lastSnapshot` captured before the run (line 2514) and immediately re-saves so the rollback survives the 5-second debounce window (lines 2340-2353).
- **Anchor resolution in `insert_image`** (lines 2746-2748) maps the literal text "锚点1"/"锚点 1"/"锚点2"/"锚点 2" to anchor1/anchor2 positions, otherwise calls `pmCalcImageAnchor` with the first 24 chars of `anchor_text` as a paragraph match.

## See also

- `/openwiki/concepts/contracts.md` — the broader host contracts, including `TOOL_REGISTRY`'s row-by-row contract table and the `applyWorkspaceOps` snapshot-rollback discipline.
- `/openwiki/concepts/identity-and-snapshot.md` — how `note_uid`, `version` CAS, and `docEpoch` together make stale tool results safe, including the schema-2 envelope and the stale-epoch rewrite in `fetchHistory`.
- `/openwiki/workflows/ai-tool-roundtrip.md` — the assistant(tool_calls) → tool(result) → assistant(final) round and how continuation requests are reassembled.
- `/openwiki/workflows/streaming-and-think.md` — SSE parsing, cross-chunk `<think>` stripping, and `finishReason` handling.
