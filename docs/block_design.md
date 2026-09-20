我按“Agent 永远只碰高层结构，不碰底层 UI / layout / editor 实现”这个原则，给你写一版可以直接交给 Agent 实施的协议草案。

# AI Block Protocol v0.1

## 1. Goal

AI Block Protocol 定义 AI Agent 与笔记编辑器之间的最小交互层。

目标：

- Agent 只处理语义和结构。
- Agent 不直接操作 DOM、React、ProseMirror、SVG、Canvas。
- Agent 不负责节点布局、坐标计算、连线路径、图片尺寸等 UI 逻辑。
- Agent 和人类操作同一份结构化数据。
- 人类手工修改后，Agent 可以继续局部修改，而不是重新生成整个元素。
- 所有操作尽可能可逆、可审计、可 undo。

核心原则：

> Agent expresses intent.  
> Runtime owns rendering, layout, validation and persistence.

---

# 2. Document Model

整个笔记由 Block 构成：

```ts
interface Block<T = unknown> {
  id: string
  type: BlockType
  data: T

  meta?: {
    createdBy?: "user" | "ai"
    createdAt?: string
    updatedAt?: string
    locked?: boolean
  }
}
```

例如：

```json
{
  "id": "block_123",
  "type": "paragraph",
  "data": {
    "text": "心理灵活性包含六个核心过程。"
  }
}
```

---

# 3. Block Types

第一阶段只支持少量稳定类型：

```ts
type BlockType =
  | "paragraph"
  | "heading"
  | "quote"
  | "callout"
  | "todo"
  | "table"
  | "image"
  | "mindmap"
  | "flowchart"
  | "chart"
  | "divider"
```

后续通过 registry 扩展，不修改 Agent 协议。

---

# 4. Agent Tools

Agent 默认只获得 7 个核心工具。

## 4.1 `get_blocks`

读取文档结构。

```ts
get_blocks({
  ids?: string[],
  range?: {
    from?: string,
    to?: string
  },
  includeData?: boolean
})
```

示例：

```json
{
  "ids": ["block_123", "block_124"]
}
```

返回：

```json
[
  {
    "id": "block_123",
    "type": "paragraph",
    "data": {
      "text": "ACT主要包含六个核心过程。"
    }
  }
]
```

---

## 4.2 `insert_block`

插入新元素。

```ts
insert_block({
  position: {
    before?: string
    after?: string
    inside?: string
  },

  block: {
    type: BlockType
    data: unknown
  }
})
```

例如插入 Todo：

```json
{
  "position": {
    "after": "block_123"
  },
  "block": {
    "type": "todo",
    "data": {
      "items": [
        {
          "id": "todo_1",
          "text": "联系学校",
          "checked": false
        },
        {
          "id": "todo_2",
          "text": "整理咨询记录",
          "checked": false
        }
      ]
    }
  }
}
```

---

# 5. `update_block`

修改已有 Block。

原则：

> 默认 patch，不 replace。

```ts
update_block({
  id: string
  patch: object
})
```

例如修改标题：

```json
{
  "id": "block_123",
  "patch": {
    "data.text": "心理灵活性的六个核心过程"
  }
}
```

不要要求 Agent 提交整个 block。

这样可以避免覆盖用户手工修改。

---

# 6. `delete_block`

```ts
delete_block({
  id: string
})
```

默认进入 undo history。

不直接永久删除。

---

# 7. `move_block`

```ts
move_block({
  id: string,
  position: {
    before?: string
    after?: string
    inside?: string
  }
})
```

Agent 不管理数组 index。

全部基于稳定 ID。

---

# 8. `transform_block`

用于改变表示形式。

例如：

正文：

```text
ACT包括接纳、解离、当下、观察者自我、价值和承诺行动。
```

用户说：

> 做成思维导图。

Agent 调用：

```ts
transform_block({
  id: "block_123",
  targetType: "mindmap"
})
```

Runtime 可把原 Block 保存在 undo history 中。

Agent 不需要：

```text
delete paragraph
create mindmap
move mindmap
restore metadata
```

这些由 Runtime 完成。

---

# 9. `batch`

一次完成多个原子操作。

```ts
batch({
  operations: [...]
})
```

例如：

```json
{
  "operations": [
    {
      "op": "update_block",
      "id": "block_10",
      "patch": {
        "data.text": "本周计划"
      }
    },
    {
      "op": "insert_block",
      "position": {
        "after": "block_10"
      },
      "block": {
        "type": "todo",
        "data": {
          "items": []
        }
      }
    }
  ]
}
```

整个 batch：

- 成功则全部提交。
- 失败则全部回滚。
- 生成一个 undo entry。

---

# 10. Mindmap Schema

Mindmap 不让 Agent 管坐标。

```ts
interface MindmapData {
  root: MindmapNode
}

interface MindmapNode {
  id: string
  text: string
  children?: MindmapNode[]

  style?: {
    emphasis?: "normal" | "strong"
    colorRole?: string
  }
}
```

例如：

```json
{
  "root": {
    "id": "n1",
    "text": "ACT",
    "children": [
      {
        "id": "n2",
        "text": "接纳"
      },
      {
        "id": "n3",
        "text": "认知解离"
      },
      {
        "id": "n4",
        "text": "价值",
        "children": [
          {
            "id": "n5",
            "text": "家庭"
          },
          {
            "id": "n6",
            "text": "成长"
          }
        ]
      }
    ]
  }
}
```

Runtime：

```text
Mindmap JSON
    ↓
layout engine
    ↓
React Flow
```

---

# 11. Preserve Human Layout

用户拖动节点之后：

```ts
interface MindmapRuntimeState {
  layoutOverrides?: {
    [nodeId: string]: {
      x: number
      y: number
    }
  }
}
```

注意：

`layoutOverrides` 默认不暴露给 Agent。

Agent 修改：

```json
{
  "nodeId": "n4",
  "text": "个人价值"
}
```

Runtime 保留：

```text
x
y
width
collapsed state
selection
viewport
```

因此：

> AI 修改内容，不破坏人的布局。

---

# 12. Mindmap Semantic Operations

不要让 Agent 修改深层 JSON path。

额外提供高层操作：

```ts
mindmap_add_node({
  blockId: string
  parentId: string
  text: string
})
```

```ts
mindmap_update_node({
  blockId: string
  nodeId: string
  patch: {
    text?: string
    style?: object
  }
})
```

```ts
mindmap_move_node({
  blockId: string
  nodeId: string
  newParentId: string
  afterNodeId?: string
})
```

```ts
mindmap_delete_node({
  blockId: string
  nodeId: string
})
```

Agent 看到的是：

```text
节点
父子关系
语义内容
```

Agent 看不到：

```text
x/y
React Flow
handle
Bezier path
zoom
viewport
SVG
```

---

# 13. Table Schema

```ts
interface TableData {
  columns: {
    id: string
    name: string
    type?: "text" | "number" | "date" | "boolean"
  }[]

  rows: {
    id: string
    cells: Record<string, unknown>
  }[]
}
```

例如：

```json
{
  "columns": [
    {
      "id": "task",
      "name": "任务",
      "type": "text"
    },
    {
      "id": "status",
      "name": "状态",
      "type": "text"
    }
  ],
  "rows": [
    {
      "id": "r1",
      "cells": {
        "task": "完成需求设计",
        "status": "进行中"
      }
    }
  ]
}
```

Agent 不应该使用：

```text
row 3
column 2
```

应该使用：

```text
rowId
columnId
```

这样用户排序以后不会修改错数据。

---

# 14. Todo Schema

```ts
interface TodoData {
  items: TodoItem[]
}

interface TodoItem {
  id: string
  text: string
  checked: boolean

  children?: TodoItem[]

  metadata?: {
    due?: string
    priority?: "low" | "medium" | "high"
  }
}
```

Agent：

```ts
todo_update_item({
  blockId: "block_20",
  itemId: "todo_4",
  patch: {
    checked: true
  }
})
```

---

# 15. Image Block

Agent 只描述“需要什么图片”。

```ts
image_create({
  prompt: string

  purpose?: string

  insertAfter?: string

  aspectRatio?: string
})
```

图片生成、上传、CDN、缓存、尺寸全部由 Runtime 管理。

最终 Image Block：

```json
{
  "type": "image",
  "data": {
    "assetId": "asset_932",
    "caption": "心理灵活性六角模型",
    "alt": "ACT心理灵活性六个核心过程示意图"
  }
}
```

Agent 默认不操作：

```text
URL
blob
filesystem path
base64
```

---

# 16. Flowchart

Flowchart 和 Mindmap 使用不同数据模型。

```ts
interface FlowchartData {
  nodes: {
    id: string
    text: string
    kind?: "process" | "decision" | "start" | "end"
  }[]

  edges: {
    id: string
    from: string
    to: string
    label?: string
  }[]
}
```

Agent 只创建逻辑关系。

布局由系统完成。

用户手工拖动后的布局独立保存。

---

# 17. Chart

Agent 提供：

```json
{
  "type": "bar",
  "x": ["一月", "二月", "三月"],
  "series": [
    {
      "name": "咨询人数",
      "values": [12, 17, 21]
    }
  ]
}
```

Runtime 将其转成 ECharts option。

禁止 Agent 直接生成完整 ECharts configuration。

否则模型会被大量：

```text
axis
tooltip
grid
series styling
legend
animation
```

污染上下文。

---

# 18. Component Registry

UI 层维护：

```ts
registerBlock({
  type: "mindmap",

  schema: MindmapSchema,

  renderer: MindmapRenderer,

  editor: MindmapEditor,

  ai: {
    readable: true,
    creatable: true,
    editable: true
  }
})
```

以后新增：

```text
timeline
calendar
kanban
audio
video
map
flashcard
formula
code
knowledge graph
```

Agent Protocol 不需要修改。

---

# 19. AI Context

不要把整个文档 JSON 全塞进上下文。

每个 Block 提供：

```ts
toAIContext(block)
```

例如 Mindmap：

```json
{
  "id": "block_50",
  "type": "mindmap",
  "summary": "ACT心理灵活性模型，共7个节点",
  "content": {
    "root": "ACT",
    "children": [
      "接纳",
      "认知解离",
      "当下",
      "观察者自我",
      "价值",
      "承诺行动"
    ]
  }
}
```

不发送：

```text
layout coordinates
viewport
internal renderer state
CSS
React props
history
```

---

# 20. Human + AI Concurrency

所有 Agent 修改都带：

```ts
{
  blockId: "block_10",
  expectedVersion: 12
}
```

如果用户已经修改：

```text
currentVersion = 13
```

Runtime 返回：

```json
{
  "error": "version_conflict",
  "currentVersion": 13
}
```

Agent 重新读取再修改。

禁止静默覆盖。

---

# 21. Change Preview

对较大修改：

```text
AI
 ↓
proposed transaction
 ↓
preview
 ↓
Accept / Reject
 ↓
commit
```

小修改可以即时执行。

例如：

```text
改一个 typo
勾选 todo
添加一个 mindmap node
```

大型操作：

```text
重构整篇笔记
删除多个 block
把十段内容改成表格
重建 mindmap
```

建议进入 preview。

---

# 22. Undo

Agent 每次操作必须产生 transaction：

```ts
{
  transactionId: "tx_1024",

  actor: "ai",

  operations: [...],

  timestamp: "...",

  reversible: true
}
```

人类可以：

```text
Undo AI change
```

而不是只能：

```text
Undo last keystroke
```

---

# 23. Recommended Agent Tool Surface

最终不要把几十个工具直接暴露给模型。

第一版建议只提供：

```text
get_blocks
insert_block
update_block
delete_block
move_block
transform_block
batch
```

当 Agent 操作特殊 Block 时，再动态提供：

```text
mindmap.*
table.*
todo.*
flowchart.*
```

例如 Agent 当前没有接触 mindmap，就不要把：

```text
mindmap_add_node
mindmap_move_node
mindmap_delete_node
...
```

全部塞进 context。

---

# 24. Example

用户笔记：

```text
最近读ACT，我感觉最重要的是：

接纳不舒服的感觉
和想法保持距离
明确自己真正想要什么
然后行动
```

用户：

```text
帮我整理一下。
```

Agent 判断适合：

```text
paragraph
+
mindmap
+
todo
```

执行：

```text
update_block(block_12)

insert_block(
  type = mindmap
)

insert_block(
  type = todo
)
```

生成：

```text
ACT实践
├── 接纳
├── 认知解离
├── 价值
└── 承诺行动
```

Todo：

```text
☐ 今天识别一个需要接纳的情绪
☐ 写下一个正在纠缠的想法
☐ 写一个重要价值
☐ 做一个5分钟价值行动
```

用户手动：

```text
拖动“价值”
改成“我真正重视的东西”
删掉一个 Todo
```

之后说：

```text
再把自我觉察补进去。
```

Agent：

```ts
mindmap_add_node({
  blockId: "block_20",
  parentId: "n1",
  text: "自我觉察"
})
```

现有布局和用户修改全部保留。

---

# 25. Architecture

```text
                    User
                     │
             edit / drag / click
                     │
                     ▼
┌─────────────────────────────────────┐
│             Note Runtime            │
│                                     │
│  BlockNote                          │
│  React Flow                         │
│  ECharts                            │
│  Excalidraw                         │
└──────────────────┬──────────────────┘
                   │
             Block Model
                   │
       ┌───────────┴───────────┐
       │                       │
     Human                   Agent
                               │
                         AI Block API
                               │
                   ┌───────────┴───────────┐
                   │ semantic operations   │
                   │ no UI implementation  │
                   └───────────────────────┘
```

---

# 26. Core Invariant

整个系统始终维持一个不变式：

> Human and AI manipulate the same semantic object.

不是：

```text
AI generates artifact
      ↓
human edits rendered result
      ↓
AI regenerates artifact
      ↓
human changes disappear
```

而是：

```text
        Semantic Block
          ↑       ↑
          │       │
        Human     AI
          │       │
          ↓       ↓
        same object
```

这是 AI-native 笔记软件最重要的架构原则。

---

# 27. First Implementation Scope

第一版只实现：

```text
paragraph
heading
todo
table
image
mindmap
```

Agent tools：

```text
get_blocks
insert_block
update_block
delete_block
move_block
transform_block
batch
```

Mindmap：

```text
mindmap_add_node
mindmap_update_node
mindmap_delete_node
mindmap_move_node
```

不要第一版就做：

```text
whiteboard
kanban
timeline
knowledge graph
calendar
advanced chart
```

先验证最关键闭环：

> 用户写文字  
> → AI 转成结构化 Block  
> → 用户手工修改  
> → AI 再次局部修改  
> → 用户修改不丢失

只要这个闭环跑通，后面的 Block 类型基本都是扩展问题，而不是架构问题。

这里面我觉得最值得你坚持的不是具体 API 名字，而是两个不变式：**Agent 不碰 layout**，以及 **AI 和人始终操作同一个 semantic object**。这两个守住以后，后面换 BlockNote、React Flow，甚至换整个前端框架，都不会伤到核心架构。
