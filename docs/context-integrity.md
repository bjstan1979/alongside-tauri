# 上下文与工具真实性架构（2026-09）

## 问题结论

“未调用工具却声称完成”与“答非所问”不是单一提示词问题，主要来自上下文协议：旧实现把模型回复、真实工具结果和客户端确认都压成普通 assistant 文本；同时用户消息异步落库后立即读取历史，并盲目删除最后一条 user，可能误删上一轮请求。

数据库样本中已经观察到同一 assistant 完成回复在同一秒重复写入，以及大量无 provenance 的旧 assistant 文本。这些文本会被重新送给模型，可能把未经验证的完成声明变成后续上下文中的“事实”。

## 当前修复

- `logExchange()` 返回 Promise；`send()` 等待当前 user 请求成功落库后再调用模型，消除写入/读取竞态。
- 历史去重只在最后一条 user 内容与当前请求完全一致时执行，不再盲目 `pop()`。
- 当前请求使用明确边界 `【当前用户请求，优先于全部历史】`；历史 assistant 消息标记为“仅供对话连贯，不代表本轮工具已执行”。
- 迁移前没有结构化 meta 的 assistant 记录不再进入模型上下文。
- 工具执行记录使用 `{kind:"tool_result", tool, ok}`；失败记录不会回灌为可信历史。
- 是否调用工具由模型结合当前请求与工具描述自主决定，客户端不再用关键词推断动作意图，也不再因没有 `tool_calls` 而拦截普通回复。
- 框架只信任客观执行证据：只有标准 `assistant(tool_calls) → tool(result)` 回合能改变工作区或证明工具已运行；普通 assistant 文本不会触发任何副作用。
- 普通模型回复只展示、持久化一次，删除了旧的重复显示/重复写库路径和未定义 `actions` 路径。
- 搜索后的第二轮保留完整原始请求，不再截断到 80 字。
- 系统提示明确：当前请求优先；笔记是工作材料而非默认话题；只有本轮成功工具结果可以证明动作已完成。

## 标准工具回合

工具执行使用完整协议：

```text
user
assistant(tool_calls)
tool(tool_call_id, result)
assistant(final)
```

消息表已增加 `turn_id`、`request_id`、`tool_call_id`、`tool_name`、`tool_calls_json` 与 `status`。`search_notes` 与 `web_search` 的结果作为 tool 消息回交模型综合回答。当前笔记 session 同时保存在 localStorage 与 bridge state，刷新后先恢复 session 再恢复对话。

2026-09-23 起，模型历史不再固定丢弃八轮以前的内容：完整对话仍落库，较早讨论与工具结果整理为可回查记忆，保留最近轮次与完整工具协议；前台与后台共用预算。契约、限额与误差见 [reading-memory.md](reading-memory.md)。本页下方为早期验证记录，不代表当前提供方或生图实现。
## 验证

- JavaScript 与 bridge 语法检查通过。
- `git diff --check` 通过。
- 数据库增量迁移不会删除旧消息。
- ~~尚需使用真实 provider 完成标准工具回合端到端验收。~~
  **已完成（2025，agent-browser + DeepSeek chat 真实接口）**：SSE 流式回复、模型自主生成
  `replace_text` 精确改写正文、克隆事务 + 一键撤销恢复、`append` 表格 art 块插入文末、
  mmx 图片占位→真图落盘 /images/、刷新后会话与笔记恢复、停顿评论（陪伴模式）均验证通过。
  MiniMax Key 因订阅失效未参与验收（401，与代码无关）；更换有效 key 即可。
