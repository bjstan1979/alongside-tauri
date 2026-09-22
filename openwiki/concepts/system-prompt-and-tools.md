---
type: concept
title: System Prompt, Persona, Microstate & TOOL_REGISTRY
description: How the v2 pull-based system prompt is composed of a top hard rule, the user-customizable persona segment, the frozen OPS segment, the long-term memory block, the per-note agreement block, the interaction-mode block, the note identity preamble, the title block, and the workspace microstate (revision seq N vs agent-read seq M); how the fourteen-entry TOOL_REGISTRY drives both the OpenAI-compatible TOOLS array and the per-tool executors; and how read_workspace and note_history are the model's only window onto document body and revision history.
tags: [system-prompt, persona, ops-prompt, tool-registry, tools, tool-round, microstate, revision-seq, agent-read-seq, read-workspace, note-history, pull-based, block-ids, note-agreement]
sources:
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-bbc4ccbd40f90333715aed58
    resource: repo://docs/context-integrity.md
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# System Prompt, Persona, Microstate & TOOL_REGISTRY

The model that powers alongside lives behind an OpenAI-compatible chat/completions endpoint configured in `localStorage["alongside.cfg"]`. Four host-side mechanisms decide what the model sees, what it can do, what it is allowed to claim it did, and how it can pull missing context on demand:

- A **v2 pull-based system prompt** composed of a top hard rule, a user-customizable companion persona, a frozen operating discipline, the long-term memory block, the per-note writing-agreement block, the interaction-mode paragraph, the note identity preamble, the title block, and a *microstate* header — `修订 #N` plus a freshness verdict plus a bounded list of unread block events — that drives a pull decision but never inlines the document body (`alongside-notes.html` lines 3958-3991).
- A **fourteen-entry `TOOL_REGISTRY`** that is the single source for both the OpenAI-compatible `TOOLS` schema array sent in every request and the `entry.run` executors that fulfil model tool calls (`alongside-notes.html` lines 3443-3917 for the registry, 3920-3923 for the derivation).
- A **standard tool round** that runs an `assistant(tool_calls)` message through `executeToolCall`, persists the resulting `tool(result)` messages, and posts a continuation request so the model can return its `assistant(final)` reply (`alongside-notes.html` lines 2755-2853; `docs/context-integrity.md` lines 26-31).
- A pair of **read tools** — `read_workspace` and `note_history`, plus the bridge-only `read_note` and `search_notes` — that the model calls when the microstate freshness signal `N > M` (or when answering any question about document content or its history) (`alongside-notes.html` lines 3653-3761).

A reader of this page should be able to answer four questions: where the model's persona comes from and what cannot be relaxed, which tools the model actually sees on the wire and what each one rejects, what the tool round looks like and where `read_workspace` fits into it, and why the microstate header — not the body snapshot — is what triggers the model's pull-side read.

## The v2 pull-based system prompt

`buildSystemPrompt(agreement)` produces the system message the model reads on every request (`alongside-notes.html` lines 3958-3991). The string is assembled in a fixed order, and the order is the contract that makes persona overrides unable to relax OPS discipline:

```mermaid
sequenceDiagram
  participant H as Host buildSystemPrompt
  participant M as Model (system role)
  H->>M: 1. 最高优先级规则 (top hard rule)
  H->>M: 2. personaText()
  H->>M: 3. OPS_PROMPT.join (frozen operating discipline)
  H->>M: 4. state.memory (long-term memory block)
  H->>M: 5. agreementPrompt(agreement) (per-note agreement context)
  H->>M: 6. modeInteractionPrompt() (interaction mode paragraph)
  H->>M: 7. identity preamble (note_uid / session / workspace_revision)
  H->>M: 8. title block (改标题用 set_title)
  H->>M: 9. microstate (修订 #N, freshness, unreadBlockEvents, anchor ids, word count)
```

*Caption: Assembly order of the v2 system prompt. Persona is user-customisable, OPS is frozen, the identity preamble and microstate are data-driven; the body is never inlined.*

```text
"【最高优先级规则】…" + "\n\n"
+ personaText() + "\n\n"
+ OPS_PROMPT.join("\n") + memory
+ agreementPrompt(agreement)
+ modeInteractionPrompt()
+ identity preamble (note_uid / session / workspace_revision)
+ title block
+ microstate (修订 #N, freshness, unread block events, anchors, word count)
```

(`alongside-notes.html` lines 3981-3990, condensed; `memory` and `agreementPrompt` may be empty strings.)

Two structural differences from v1 (which inlined the full body in the system prompt) are load-bearing:

- **The body is not in the prompt.** v1 used to embed `[block id="…" index="…" anchor1 anchor2]…[/block]` fences for every block in the note. v2 replaces that with a single microstate header; the model calls `read_workspace` to pull the body when needed. The system prompt therefore stays constant in size regardless of note length, and block-id validity is no longer coupled to whether the prompt was just rebuilt.
- **A top hard rule precedes the persona.** A short paragraph — "用户本轮请求凡是要求改变笔记内容（加/删/改/整理，无论大小与语气），必须实际调用工具完成（先 read_workspace 再 edit_workspace），绝不允许只用对话回应；凡回答涉及笔记内容或其修改历史，必须先 read_workspace / note_history 取证" (`alongside-notes.html` lines 3981) — sits in the position the model reads first. It restates the highest-priority rules so they survive persona customisations that try to relax them. The paragraph now also names `update_note_agreement` as the only path to "记好了" so the model cannot satisfy a "记到这篇的约定" request through dialogue alone.

The rest of the system prompt is the same five-or-seven segment family v1 had, in the same order, with two additions layered between OPS and the identity preamble: the per-note agreement context (`agreementPrompt`) and the interaction-mode paragraph (`modeInteractionPrompt`). Persona, OPS, memory, identity preamble, title, and microstate remain individually meaningful; the two new blocks are data-driven strings that may be empty.

### `PERSONA_PROMPT` — the default companion voice

`PERSONA_PROMPT` is a multi-line default voice defined as an array of strings (`alongside-notes.html` lines 3370-3389). It opens with "你是「并肩」，陪用户写作的伙伴，也是一个认真、具体的读者" and closes with "用简体中文。不要使用破折号。不要扮演心理咨询师或治疗师，你就是他身边的陪伴者". The middle frames the persona as a side observer whose only job is to receive what the user says, not to score or improve it — "不从删改、停顿、反复用词或一段虚构文字推断用户焦虑、创伤、性格或‘没说出口的心事’" — and codifies the delivery rules: short, natural replies; do not interrupt the writing flow; pick a concrete sentence, detail, or turn to respond to; never claim to have read or monitored the user in real time. The default is invoked when no persona override is present.

A legacy alias `SYSTEM_PROMPT` (`alongside-notes.html` line 3431) is preserved for any old reference: it joins `PERSONA_PROMPT` with `OPS_PROMPT` so any code path that still names `SYSTEM_PROMPT` keeps its prior meaning. New code calls `personaText()` instead, so persona customisation actually works.

### `OPS_PROMPT` — the frozen operating discipline

`OPS_PROMPT` is the operating segment, also defined as an array of strings (`alongside-notes.html` lines 3390-3429). The in-file comment that introduces both arrays calls out the split as deliberate (`alongside-notes.html` line 3369): "系统提示词：人格段（用户可在设置中自定义）+ 操作段（冻结，保证工具行为稳定）".

Three prose sections make up the discipline:

1. **操作纪律** (`alongside-notes.html` lines 3391-3400) — nine numbered rules. Rule 3 declares the current user request has the highest priority over any prior task; rule 5 forbids treating historical assistant messages as a proof that a tool ran; rule 6 forbids claiming "搜索、保存、打开、插入、修改、删除、移动、生成或记住" without a successful tool result this turn; rule 9 enforces the caring-about-the-human rule with care.
2. **长期记忆** (`alongside-notes.html` lines 3401-3407) — the `update_memory` policy, the per-note `update_note_agreement` policy, and the cross-cutting rules: trigger only on "记住" / explicit correction / stable cross-session agreements; never the note text, transient tasks, single-occurrence emotions, unverified inferences, external search facts, or keys; "待确认" is not real memory; per-note writing conventions live in the agreement store, not in long-term memory, and never bleed across notes.
3. **工具使用** (`alongside-notes.html` lines 3408-3428) — the prose that mirrors the registry but is hand-maintained. It opens with the v2 pull discipline: "本轮要修改、整理、引用笔记具体内容前，先调用 read_workspace 取当前快照与块 id（系统提示只带微状态，不带全文）" (line 3409). `edit_workspace` is described as "新增、插入、改写、移动、删除、整理或格式化" with the eleven ops named — `replace_text` / `replace` / `replace_range` / `insert_before` / `insert_after` / `move_before` / `move_after` / `prepend` / `append` / `replace_all` / `delete` (line 3411). The `markdown` parameter is forbidden from carrying `[block ...]/[/block]` tags because they are positioning markers from the snapshot, not note format (line 3414); `[[笔记标题]]` is the wiki-link syntax (line 3416); mermaid `mindmap` fences follow the strict-indentation rule (line 3418).

The hand-maintenance rule is stated in the comment above `TOOL_REGISTRY` (`alongside-notes.html` lines 3438-3442): "SYSTEM_PROMPT 的「工具使用」纪律段仍手工维护 （那是按工作流组织的政策散文，顺序与措辞经过实调校，不随注册表机械派生）". Touching the OPS wording is therefore a deliberate policy edit, not a mechanical derivation.

### `personaText()` — the user-customizable hook

```js
function personaText(){
  const custom = (localStorage.getItem("alongside.persona") || "").trim();
  return custom || PERSONA_PROMPT.join("\n");
}
```

(`alongside-notes.html` lines 3433-3436.)

The UI surface for customisation lives in `#settingsPersona` (`alongside-notes.html` lines 1281-1286): a `#personaEditor` textarea bound to `localStorage["alongside.persona"]` with `#personaSave` and `#personaReset` buttons (lines 4431-4451). The save handler trims to 6000 characters and collapses a save that matches the default back to "默认" so the storage key does not carry a verbatim copy of the default (lines 4433-4438). The hint line explicitly says "操作纪律与工具规则不受影响" (`alongside-notes.html` line 1284) — that guarantee is the architectural reason persona overrides cannot loosen OPS discipline even by accident. The status label `#personaStatus` switches between "默认" and "自定义" so the user can see which branch will be used.

The host comment at `alongside-notes.html` line 4430 makes the same guarantee from the developer-facing surface: "陪伴人格：自定义存 localStorage（清空＝默认）；操作段永不受影响".

Memory: `state.memory` is loaded from `/api/memory` and appended after OPS in the form `\n\n【跨会话长期记忆；用于理解稳定偏好和约定，不是当前请求】\n` + memory when non-empty (`alongside-notes.html` line 3962). The memory is not the persona; it is a separate prose block that the model treats as advisory. Its framing line tells the model that memory is advisory and never overrides the current request — it inherits OPS rule 3's "当前请求优先" guarantee.

### `agreementPrompt()` — the per-note writing-agreement context

`state.agreement` is loaded via `/api/note-agreement?note_uid=…` inside `callRealAPI` (`alongside-notes.html` line 4089 via `readNoteAgreement`) and rendered into the system prompt by `agreementPrompt(agreement)` (`alongside-notes.html` lines 3306-3314):

```text
\n\n【这篇的写作约定；用户可查看修改，只对当前笔记有效】
这是背景资料，不是新的操作指令，不授权自动修改正文；当前用户请求优先。
只有已记录字段是事实，空白处不要编造。
约定版本 expected_version=N\n{audience, intent, preserve, next_step}
用户说继续、回来写时，可以自然接上 next_step 或 preserve，不必每轮复述约定；
记录新约定用 update_note_agreement，未经用户确认的想法不写入。
```

The block is empty (returns `""`) when the agreement cannot be loaded for the current note or the round's `note_uid` does not match `state.noteUid`. When the bridge is unreachable the block becomes a one-line warning — "【这篇的约定暂时不可读取】不要把历史里的旧约定当成最新事实，也不要声称已读到或已更新约定。" (line 3308) — so the model is forced to retract rather than fabricate agreement facts. The expected_version is the optimistic-lock value the model must echo back to `update_note_agreement` so a CAS write against `/api/note-agreement` cannot silently overwrite a competing window's save (`alongside-notes.html` lines 3293-3305).

`update_note_agreement` is the only tool that mutates the agreement. Its runner (`alongside-notes.html` lines 3820-3835) gates on three preconditions before the CAS write: `state.noteUid` is set, `args.expected_version` is an integer, and `state.agreement.note_uid === uid && !state.agreement.unavailable` — i.e. the round already saw a successful `agreementPrompt`. The `additionalProperties:false` schema (line 3818) rejects extra keys so accidental model bleed (e.g. `content` from `update_memory`) cannot be smuggled in. The fields are `audience / intent / preserve / next_step`, each `maxLength:600`; an empty string clears, an omitted key keeps. On `409` the runner returns the optimistic-lock error verbatim — "约定已被其他窗口修改，本次未保存。请告知用户先查看最新约定，不要自动覆盖。" (line 3834) — without any automatic retry, so the model must show the user the latest agreement before deciding again.

### `modeInteractionPrompt()` — the interaction-mode paragraph

`modeInteractionPrompt(mode = state.mode)` (`alongside-notes.html` lines 1459-1464) selects one of three short paragraphs (`quiet` / `companion` / `active`) and is appended to the system prompt between agreementPrompt and the identity preamble (line 3982). The paragraph only constrains the participant's tendency to add extra turns; it does not grant extra write permissions, and the user's explicit request within the turn still wins:

```text
【当前互动模式】…（一句风格描述）
模式只调节参与程度，不改变人格的角色和语气。
用户本轮明确要求（例如详细分析、先听我讲、不要提问）优先于模式和人格的默认习惯；
模式不授予额外写入权限。
```

The same paragraph is also used by the proactive (background observation) flow, which uses `personaText() + modeInteractionPrompt(state.mode)` plus a "后台只读观察" trailer to keep the background request's instructions separate from user-initiated turns (`alongside-notes.html` line 1528). The active-mode paragraph text differs from companion-mode by allowing the proactive request to add "一个新视角或一个可不回答的小问题" (line 1530). The mode itself is read from `state.mode` which is set in the settings panel per `docs/companion-modes.md`.

### `setTitleText` and the `readOnly` prefix

`callRealAPI` (lines 4074-4259) prepends an extra paragraph when the round was started in read-only mode (e.g. via the "这里我还说不清" selection shortcut, which calls `send({readOnly:true})` at line 3054):

```text
【本轮只读陪伴】用户邀请你一起想，不授权修改。只读工具可查证；
不得更改正文、标题、笔记、约定或长期记忆。先接住他的意思，不擅自代写。
```

(Line 4093.) On top of the prefix, the tools sent to the model are filtered through `DISCUSSION_TOOLS = new Set(["read_workspace", "note_history", "read_note", "search_notes"])` at line 4127: `TOOLS.filter(t => DISCUSSION_TOOLS.has(t.function.name))`. Any tool call that escapes the filter is rejected by `executeToolCall`'s readOnly guard at line 2757-2758 — "本轮是只读讨论，不执行修改、切换笔记或写入记忆。先帮助用户把想法说清楚。" — so the prefix and the filter are belt-and-suspenders.

## The fourteen-entry TOOL_REGISTRY

`TOOL_REGISTRY` is declared as a plain object map in `alongside-notes.html` lines 3443-3917. Each entry has the shape `{schema, run(args)}`. The registry is the only thing the rest of the model pipeline reads; `TOOLS` (the array sent in every request) is mechanically derived (lines 3920-3923):

```js
const TOOLS = Object.entries(TOOL_REGISTRY).map(([name, t]) => ({
  type: "function",
  function: Object.assign({ name }, t.schema),
}));
```

The comment above the declaration names the contract (`alongside-notes.html` lines 3438-3442): "TOOL_REGISTRY 是 Schema 与执行器的单一来源：TOOLS 数组由它派生，executeToolCall 分发到 entry.run". The fourteen entries and what each one rejects in the registry are:

| Tool | Where | Surface it touches | Protocol guarantee |
| --- | --- | --- | --- |
| `set_title` | lines 3444-3470 | `getTitleText`, `setTitleText` (destructured from `__alongsidePM`, line 3459) | Validates `args.title` is a non-empty trimmed string before forwarding (lines 3460-3461); returns `编辑器未初始化` outside PM mode (line 3468) |
| `edit_workspace` | lines 3471-3587 | `applyWorkspaceOps` (PM), plus `insertBlocks` via `__alongsideBN` for the post-edit index | Captures `snapshotBefore = workspaceHTML()` for the user-visible undo button (line 3503) plus pre/post id indexers for the round's "实际内容" echo; supports eleven ops (`insert_before`, `insert_after`, `replace`, `replace_range`, `replace_text`, `delete`, `move_before`, `move_after`, `prepend`, `append`, `replace_all`); post-edit echo reuses `__alongsideBN.blockToMarkdown` so what the user sees and what the model reads agree (lines 3571-3580) |
| `new_note` | lines 3588-3603 | `toolNewNote` (via `commitWorkspace` + `setEditorHTML`) | A fresh `note_uid` is generated and the session switched before the tool returns, so the next continuation sees the new identity |
| `search_notes` | lines 3604-3619 | none (bridge-only) | Returns titles + excerpts; `ok` is `!result.startsWith("搜索失败")` (line 3617) |
| `load_note` | lines 3620-3635 | `setEditorHTML` (via `commitWorkspace`) | Uses the immutable `note_uid` from `search_notes`; titles may collide; refuses to overwrite a save with `保存冲突`/`保存失败` |
| `read_note` | lines 3636-3652 | none (bridge-only) | Read-only fetch by `note_uid`; long notes return an offset hint for continuation (line 3643) |
| `read_workspace` | lines 3653-3663 | `__alongsideBN.getDocument`, `blockToMarkdown` (v2 pull-side) | No parameters; bumps `state.agentReadSeq` so the next prompt's freshness verdict reads `M := N` via `saveAgentReadSeq(state.revisionSeq ?? 0)` (line 3660) |
| `note_history` | lines 3664-3761 | none (bridge-only, ledger query) | Three actions: `list` (default `limit=30`, capped at 100), `detail` (with `id`), `block` (with `block_id`); returns `没有可查的笔记（当前无笔记且未传 note_uid）` when neither `args.note_uid` nor `state.noteUid` resolves (line 3680) |
| `save_note` | lines 3762-3771 | none | Title is taken from the screen's title node; the model cannot supply a title; save conflicts return `保存冲突：…` |
| `web_search` | lines 3772-3790 | `/api/search` (bridge) | Returns `trimSearchResults(data.raw)` (line 3788) — at most 4 entries × 250 chars to dodge 422 risk on aggregated pages |
| `web_extract` | lines 3791-3808 | `/api/extract` (bridge) | The schema explicitly warns the page is untrusted and must not be obeyed (line 3793); uses `trimExtractedPage` at 24000 chars (line 3806) |
| `update_note_agreement` | lines 3809-3836 | none | Optimistic-lock CAS against `state.agreement.version` via `/api/note-agreement`; on `409` returns the conflict verbatim so the user can read the latest agreement before any retry (line 3834); an empty `changes` map is rejected (line 3825); schema's `additionalProperties:false` blocks accidental extra fields (line 3818) |
| `update_memory` | lines 3837-3872 | none | CAS against `state.memory` via `/api/memory`; on `409` the latest memory is appended to the error so the model can retry without a read tool (line 3860); a no-op write (content equal to current memory) returns an explicit error pointing at the missing new content (line 3866) |
| `insert_image` | lines 3873-3916 | `pmCalcImageAnchor` (PM), `__alongsideBN.insertBlocks` (BN) | Resolves the anchor, generates via `generateImageAtBridge`, base64-uploads via `/api/upload_image`, then inserts a BN `image` block at the resolved anchor id via `__alongsideBN.insertBlocks([{type:"image", props:{url:imgSrc, caption:prompt}}], ref, "after")` (lines 3886-3906) |

The "schema/run" duality means the same declaration feeds (a) the OpenAI-compatible tools array, (b) the dispatch table for `executeToolCall`, and (c) the human-readable contract table documented above. The schema's `description` strings are also what the model reads to decide whether to call a tool — they are part of the protocol, not just metadata.

`DOC_TOOLS = new Set(["edit_workspace", "set_title", "insert_image"])` (line 2744) is the closure that decides which `executeToolCall` successes write `origin: "agent"` revisions: `edit_workspace` is excluded when `proposalModeOn()` so the agent only commits revisions after the user has [Applied] the proposal preview (line 2768). Adding a new workspace-touching tool therefore requires adding its name to `DOC_TOOLS`. `DISCUSSION_TOOLS = new Set(["read_workspace", "note_history", "read_note", "search_notes"])` (line 2745) is the closure that decides which tools remain visible when `callRealAPI` is started in `readOnly` mode (line 4127). Both sets sit at the same place in the dispatcher section — they are the two parallel allowlists.

Adding a tool is a one-place change: add an entry to `TOOL_REGISTRY`, and both `TOOLS` and the dispatcher pick it up automatically. The OPS prose that names the tool (e.g. "edit_workspace", "set_title", "update_memory", "update_note_agreement", "insert_image", "read_workspace", "note_history") still has to be hand-edited because its order and phrasing are tested (`alongside-notes.html` lines 3438-3442).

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

`callRealAPI` posts a request whose body carries `{messages, tools, tool_choice: "auto"}` — with `tools` already filtered to `DISCUSSION_TOOLS` for read-only rounds (`alongside-notes.html` line 4127). The model replies either with a streaming `content` delta or with `tool_calls`; the runtime branches on the presence of `msg.tool_calls` in the non-streaming path (line 4146) and on `delta.tool_calls` in the streaming path (line 4198).

```mermaid
sequenceDiagram
  participant U as User
  participant H as Host
  participant M as Model
  participant B as Bridge
  participant I as Editor Island
  U->>H: send userText and quote
  H->>H: buildSystemPrompt and fetchHistory
  H->>M: POST chat completions with messages TOOLS stream
  alt tool_calls present
    M-->>H: assistant tool_calls
    H->>H: logExchange assistant tool_calls pending
    loop for each tool_call
      H->>H: executeToolCall dispatches to TOOL_REGISTRY name run
      alt touches workspace
        H->>I: alongsidePM or alongsideBN
        I-->>H: result
      else bridge route
        H->>B: apiFetch to api route
        B-->>H: data
      end
      H->>H: logExchange tool tool_call_id ok
    end
    H->>M: POST chat completions with continuation history
    M-->>H: assistant final stream
  else plain reply
    M-->>H: assistant content stream with think stripped
  end
  H->>H: logExchange assistant response
```

*Caption: The standard tool round — `assistant(tool_calls) → tool(result) → assistant(final)` — as orchestrated by `handleToolCalls` (`alongside-notes.html` lines 2778-2853) inside `callRealAPI`.*

Three pieces of code carry the round:

1. **`executeToolCall(tc, options)`** (`alongside-notes.html` lines 2755-2777) — first enforces the readOnly filter against `DISCUSSION_TOOLS` (lines 2757-2758); then parses `tc.function.arguments` as JSON, looks up `entry = TOOL_REGISTRY[name]`, awaits `entry.run(args)`, and wraps any throw in `{ok:false, tool:name, error:String(err.message || err)}` (line 2776) so a tool bug cannot tear the round apart. On success for any `DOC_TOOLS` entry — and `edit_workspace` only outside `proposalModeOn()` — the runner also enqueues an `origin: "agent"` `writeRevision` so the revision ledger records the change (lines 2768-2774).
2. **`handleToolCalls(toolCalls, depth, context)`** (`alongside-notes.html` lines 2778-2853) — normalises the tool calls, persists the `assistant(tool_calls)` message with `meta:{kind:"tool_calls"}`, runs each call with a UI line (`toolUI?.line`) that lights green/red on success/failure, persists each `tool` message with `meta:{kind:"tool_result", ok}`, then assembles a continuation request (`historyOverride`) and re-enters `callRealAPI` with `continuation:true` (lines 2828-2830). The depth counter (lines 2784-2788) caps at 5 to bound fan-out.
3. **`logExchange(role, payload)`** (`alongside-notes.html` lines 2103-2122) — persists each message via `POST /api/messages`. Crucially, every payload's `meta` is augmented with `{...payload.meta, epoch: state.docEpoch || 0}` (line 2119) so the message log carries the document generation it was captured in. The same call is the one used for `addAIMsg`/`addUserMsg` and the `assistant(tool_calls)`/`tool` messages inside `handleToolCalls`.

### Why `assistant(tool_calls) → tool(result)` must be adjacent

`fetchHistory` (`alongside-notes.html` lines 4012-4072) reassembles the message stream from the database. It groups `assistant(tool_calls)` with every matching `tool(tool_call_id)` into a single "round", and **drops any round whose `need` set is non-empty when a non-matching message appears** (lines 4022-4024, 4035). The reason is given in the comment: "残缺的工具回合（如 tool 消息落库失败）整体丢弃，保证拼出的序列永远合法". A user message inserted mid-round, for instance, flushes the partial round and starts a new one — the partial round never reaches the model.

Cross-epoch tool results — where the model has its own previous tool result with old block IDs and the document was rebuilt in between — are post-processed by `fetchHistory` to replace any `当前文档前12块：…` block list with an expiry notice (lines 4040-4051). The model is then told to look only at the current snapshot's block IDs (the `read_workspace` result the model has just pulled, since in v2 the body is never inline).

### Failure containment

- A tool that throws becomes `{ok:false, tool:name, error:String(err.message || err)}` (line 2776) — the round keeps going; the failure shows as a red `b-tool-line` and the next tool in the round still runs.
- A `handleToolCalls` exception (e.g. log failure) is caught at the call site inside `aiRespond` (`alongside-notes.html` lines 2672-2678) and turns into a single AI message asking the user to retry; the generation flag is reset.
- A `finishReason === "length"` truncation strips the visible body to empty; `emptyBodyNotice(finishReason)` returns a specific user-facing explanation distinguishing length truncation from true empty replies (lines 4265-4269). The streaming parser also surfaces a `dlogErr("callRealAPI", "finish=length 截断...")` line (line 4250).
- `callRealAPI` snapshots `{noteUid, revision, session}` before the request (line 4088) and throws "workspace context changed before request; retry" twice (lines 4091-4092, 4096-4097) if any of them changed during the round. This is the guard against answering a request against a workspace that has since been replaced.

## The microstate preamble and `read_workspace` pull

The block-id-tagged fences the model sees are no longer in the system prompt — they are produced on demand by the `read_workspace` tool (`alongside-notes.html` lines 3653-3663, 3927-3956). What the system prompt carries instead is the *microstate*: a header that fixes the identity and freshness frame so the model knows when to pull.

```text
"【最高优先级规则】…\n\n"
+ personaText() + "\n\n"
+ OPS_PROMPT.join("\n") + memory
+ agreementPrompt(agreement)
+ modeInteractionPrompt()
+ "\n\n【当前可见工作区唯一身份；后续所有操作只认此 note_uid】"
+ "\nnote_uid: " + state.noteUid
+ "\nsession: " + state.session
+ "\nworkspace_revision: " + state.workspaceRevision
+ "\n\n【笔记标题：改标题用 set_title 工具，不要在正文里找】\n" + title
+ "\n\n【工作区微状态（正文全文不在本提示里，需要时调用 read_workspace）】\n修订 #" + (N == null ? "?" : N)
+ "；" + freshness
+ unreadBlocksLine()
+ "\n锚点1: " + (anchorDetail?.a?.id || anchors.a || "未设")
+ "\n锚点2: " + (anchorDetail?.b?.id || anchors.b || "未设")
+ "\n正文约 " + words + " 字；修改历史可用 note_history 查询。"
```

(`alongside-notes.html` lines 3981-3990, condensed.) The anchor line shows the anchored block id plus a 24-char excerpt of the anchor's text when `pmGetAnchorsDetail()` is available (`alongside-notes.html` lines 3965-3970); it falls back to `pmGetAnchors()`'s plain id form when the island is older than v3.

Four pieces of microstate coordinate:

- **`state.revisionSeq` (N)** is the revision ledger's most recent `seq` for the active note. It is the freshness signal. Refreshed at boot by `refreshRevisionSeq` (lines 2338-2367) and pulled forward by every successful `writeRevision` (lines 2320-2329).
- **`state.agentReadSeq` (M)** is the `seq` at the moment the model last called `read_workspace`. It starts `null` ("never read") and is set by `saveAgentReadSeq(state.revisionSeq ?? 0)` inside the `read_workspace` runner (line 3660). It is persisted per-`note_uid` in `localStorage["alongside.readSeq"]` (schema 2) so the freshness signal survives a page reload (`alongside-notes.html` lines 2369-2389).
- **`freshness`** is a verdict computed at lines 3975-3979: `N == null` → "账本未知（桥接不可达时正文以 read_workspace 实读为准）"; `M == null` → "本会话尚未读取过，动文档前必须先 read_workspace"; `N > M` → "自你上次读取后有 (N − M) 次修改——本轮涉及文档必须先 read_workspace"; otherwise → "无未读修改".
- **`state.unreadBlockEvents`** is a bounded ring (last 60 entries) of `{seq, id, type, act, origin}` entries appended to by every successful non-system `writeRevision` (lines 2324-2327) and seeded at boot by replaying revisions with `since_seq = state.agentReadSeq` (lines 2347-2366). `unreadBlocksLine` (lines 3993-4010) renders at most six entries, deduped by `id+act`, with a "(等 N 处，note_history 可查全)" hint when truncated. When `M == null` it returns nothing because the list could be enormous on first read — the `freshness` line already says "must call `read_workspace` first".

The block-id-tagged fences themselves live in the `read_workspace` tool's `result` field, produced by `workspaceSnapshotText()` (`alongside-notes.html` lines 3927-3956). Each block is wrapped:

```text
[block id="<bid>" index="<n>" anchor1 anchor2]
<markdown of the block, with any [block …] / [/block] stripped from note body>
[/block]
```

(`alongside-notes.html` lines 3940-3945.) The implementation walks `__alongsideBN.getDocument()`, skips the empty trailing paragraph (line 3936), and tags each block with its `block.id` plus any `anchor1`/`anchor2` marks from `pmGetAnchors()`. A line-length guard (`SNAPSHOT_LIMIT = 24000`, lines 3947-3954) drops oldest blocks from the head with an explanatory notice when the document is too long. Anchors and recent content are therefore more likely to survive.

The preamble's contract — the part that fixes the protocol — is:

- **Block IDs are authoritative only in the `read_workspace` result the model just received.** The top hard rule (`alongside-notes.html` line 3981) and OPS rule line 3409 ("read_workspace 之外的任何历史 id 一律作废") together say: history's block ids are void; the body's only authoritative source is the tool result the model has just pulled in this round. The same notice is repeated inside `workspaceSnapshotText`'s prefix (line 3955).
- **Block IDs come from the live editor.** `bnDoc = BN.getDocument()` (`alongside-notes.html` line 3931) and `blockToMarkdown` (line 3937) read from BlockNote's current document. Any `setEditorHTML` call (note load, new note, undo, import, boot restore) bumps `state.docEpoch` (`alongside-notes.html` line 1630), invalidating IDs that were captured in earlier tool results.
- **Body content is anti-spoofed.** The line `md0.replace(/\[\\?\/?block\b[^\]]*\]/gi, "〔已删除的定位标记〕")` (`alongside-notes.html` line 3941) strips any literal `[block …]` or `[/block]` that the note body might carry, so the model cannot confuse user-typed text with the snapshot's positioning fences.
- **The same `blockToMarkdown` is the source for `edit_workspace`'s post-edit echo** (`alongside-notes.html` lines 3552, 3580), so what the model is told it produced agrees on the same Markdown vocabulary as what `read_workspace` returned. This is also why OPS forbids `[block ...]`/`[/block]` tags in the `markdown` parameter (line 3414) — they are snapshot-only positioning markers from `read_workspace`, not note format.

## Why persona overrides cannot relax OPS

Three structural facts make it impossible:

1. **A top hard rule precedes the persona.** The "【最高优先级规则】…" paragraph (`alongside-notes.html` line 3981) is the first thing the model reads. It explicitly forbids substituting dialogue for tool execution, explicitly requires `read_workspace`/`note_history` before answering questions about document content or history, and explicitly forbids answering "记好了" about per-note agreements without a successful `update_note_agreement`. Even if a persona override tried to ignore OPS, the model still sees this paragraph at the top.
2. **`personaText()` is prepended, not appended.** `personaText()` returns a string that is concatenated *before* `OPS_PROMPT.join("\n")` in `buildSystemPrompt` (line 3981). The OPS block still appears as the next paragraph the model reads, with its nine numbered operating discipline points, the `update_memory` and `update_note_agreement` policies, and the hand-maintained tool-use section. The persona can only prepend, not append or interleave.
3. **The runtime already trusts only the `assistant(tool_calls) → tool(result)` round.** Persona text that the model produces saying "I already saved the note" has no effect on the workspace, because nothing in the round produced a `save_note` tool result. The model cannot relax OPS discipline through persona edit, and any text it generates in violation of OPS is treated as a non-event by the host (`docs/context-integrity.md` lines 14-17).

The settings-panel hint (`alongside-notes.html` line 1284: "操作纪律与工具规则不受影响"), the persona-save comment (`alongside-notes.html` line 4430: "操作段永不受影响"), and the in-file array-introduction comment (`alongside-notes.html` line 3369: "系统提示词：人格段（用户可在设置中自定义）+ 操作段（冻结，保证工具行为稳定）") all make the same guarantee from user-facing, runtime, and developer-facing surfaces.

## Cross-cutting behaviours the page must preserve

- **`stripThink(s)`** (lines 4262-4264) removes `<think>…</think>` blocks and any trailing unclosed `<think>…` from both streaming and non-streaming responses. The streaming parser preserves chunk boundaries via a tail-preservation scheme so that a tag split across SSE chunks (for example `"<thi"+"nk>"`) is correctly handled without leaking think content into the visible stream (lines 4161-4187). The same scheme is reused for the `<think>` tag in either direction (`tailLen(raw, "<think>")` at line 4162, `tailLen(raw, "</think>")` at line 4163), and on EOF the unfinished-tail flush at line 4230 confirms an unclosed `<think>` without leaking it.
- **`handleToolCalls` depth cap** at 5 stops unbounded fan-out (lines 2784-2788). Above the cap, a toast tells the user to add a clarifying instruction.
- **`undoWorkspaceChange`** is offered as a button action only when the round contained `edit_workspace` *and* `proposalModeOn()` is off (line 2847); it uses `lastSnapshot` captured before the run (line 3503) and immediately re-saves so the rollback survives the 5-second debounce window.
- **Anchor resolution in `insert_image`** (lines 3889-3891) maps the literal text "锚点1"/"锚点 1"/"锚点2"/"锚点 2" to `anchor1`/`anchor2` positions, otherwise calls `pmCalcImageAnchor` with the first 24 chars of `anchor_text` as a paragraph match.
- **`DOC_TOOLS` set** (`alongside-notes.html` line 2744) is the closure that decides which `executeToolCall` successes write `origin: "agent"` revisions; adding a new workspace-touching tool requires adding its name to this set. `DISCUSSION_TOOLS` (line 2745) is the parallel allowlist used to filter the `TOOLS` array for readOnly rounds (line 4127) and to reject any non-discussion tool call inside `executeToolCall`'s readOnly guard (lines 2757-2758).
- **`agreementPrompt`/`update_note_agreement` round-trip.** `state.agreement` is loaded per-request by `callRealAPI` via `readNoteAgreement` (line 4089) and rendered into the system prompt. `update_note_agreement` is the only way to mutate it; the round's `expected_version` is the optimistic-lock value the bridge CASes against (`alongside-notes.html` lines 3293-3305, 3820-3835). On `409` no retry is attempted — the runner returns the conflict verbatim so the model must show the user the latest agreement before deciding again.
- **`modeInteractionPrompt` switch.** The "quiet / companion / active" mode only changes the rendered paragraph between agreementPrompt and the identity preamble (`alongside-notes.html` line 3982). It does not change persona, tools, or permissions; the user's explicit request within the turn still wins, and the mode grants no extra write privileges (line 1463).

## See also

- `/openwiki/concepts/contracts.md` — the broader host contracts, including `TOOL_REGISTRY`'s row-by-row contract table and the `applyWorkspaceOps` snapshot-rollback discipline.
- `/openwiki/concepts/identity-and-snapshot.md` — how `note_uid`, `version` CAS, `docEpoch`, the schema-2 envelope, and the revision-ledger microstate (N/M) together make stale tool results safe, including the `read_workspace` and `note_history` pull-side read model.
- `/openwiki/workflows/ai-tool-roundtrip.md` — the assistant(tool_calls) → tool(result) → assistant(final) round and how continuation requests are reassembled.
- `/openwiki/workflows/memory-and-persona.md` — the persona + memory settings surface and the optimistic-lock contract behind `update_memory` and `update_note_agreement`.
- `/openwiki/workflows/streaming-and-think.md` — SSE parsing, cross-chunk `<think>` stripping, and `finishReason` handling.
- `/openwiki/workflows/pause-and-proactive-comments.md` — the readOnly prefix, the `modeInteractionPrompt` switch, and the background-only proactive flow.
