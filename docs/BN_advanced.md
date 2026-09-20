我查了 BlockNote 现在的官方文档。对你正在做的 Agent 实现，最好分成三层来看：**默认内置、官方扩展、Custom Block**。

### BlockNote 默认就能插入这些

官方 Default Schema 目前直接包含这些 block：:chatgpt-content-reference{index="0"}

| 内容 | Block type | 说明 |
|---|---|---|
| 普通文本 | `paragraph` | 富文本段落 |
| 标题 | `heading` | H1–H6 |
| 折叠标题 | `heading` + `isToggleable` | 类似 Notion Toggle Heading |
| 引用 | `quote` | Quote |
| 无序列表 | `bulletListItem` | Bullet List |
| 有序列表 | `numberedListItem` | Numbered List |
| Todo / Checkbox | `checkListItem` | 可勾选 |
| 折叠列表 | `toggleListItem` | 可以展开/收起，内部还能嵌套 block |
| 代码块 | `codeBlock` | 可配置 syntax highlighting |
| 表格 | `table` | 真正的可编辑 Table |
| 文件 | `file` | 文件附件 |
| 图片 | `image` | URL / upload，caption，预览宽度等 |
| 视频 | `video` | 内嵌播放器 |
| 音频 | `audio` | 内嵌播放器 |
| 分隔线 | `divider` | Horizontal rule |

其中图片、视频、音频、文件都属于官方 Embed Blocks。图片和视频支持 caption、preview、宽度等属性。:chatgpt-content-reference{index="1"}

表格不是简陋的 Markdown table，它还原生支持：

- header row / column
- cell background color
- cell text color
- split cells

这些高级能力可以配置开启。:chatgpt-content-reference{index="2"}

### 文本内部还能插入什么

Block 内部不是只有纯字符串。BlockNote 的 inline content 支持：

```text
普通文字
粗体
斜体
下划线等 style
文本颜色
背景颜色
链接
```

而且 Agent 在修改 block 时可以直接用 `PartialBlock` / `PartialInlineContent`，不需要自己操作 ProseMirror 节点。官方 API 本身就是这种结构化操作方式。:chatgpt-content-reference{index="3"}

例如：

```ts
{
  type: "paragraph",
  content: [
    {
      type: "text",
      text: "重要内容",
      styles: { bold: true }
    },
    {
      type: "link",
      content: "BlockNote",
      href: "..."
    }
  ]
}
```

这对你现在做的 Agent 非常合适。

---

### 还有两个非常值得加的官方 Block

它们**不是 Default Schema 默认自带**，但都是 BlockNote 官方已经封装好的组件。

**Math / Equation：**

```text
@blocknote/math-block
```

支持：

- 独立公式 block
- inline math
- LaTeX 输入
- KaTeX 渲染

也就是 Agent 给：

```latex
E = mc^2
```

BlockNote 自己负责渲染。:chatgpt-content-reference{index="4"}

**Diagram：**

```text
@blocknote/diagram-block
```

直接接受 Mermaid source，然后 BlockNote 自己渲染 diagram。官方明确说支持 Mermaid 能表达的 flowchart、sequence diagram、Gantt 等类型。:chatgpt-content-reference{index="5"}

比如 Agent 只需要写：

```text
flowchart LR
  A[想法] --> B[行动]
  B --> C[结果]
```

不用处理 SVG。

这个其实很适合你先快速给 Agent 一个 `diagram` 能力。

---

### 最关键的是：BlockNote 并不限制你只能插这些

它有完整的 **Custom Block** 机制，可以直接用 React component 创建新的 block type：

```ts
createReactBlockSpec(...)
```

然后注册进 schema。官方甚至推荐把 Custom Block 加到 Slash Menu 里面，让人类也能手工插入。:chatgpt-content-reference{index="6"}

所以你前面计划的这些都可以成为真正的一等 Block：

```text
mindmap
flowchart
chart
kanban
timeline
calendar
callout
flashcard
excalidraw
React Flow
ECharts
地图
AI generated image
网页卡片
```

它们在 BlockNote 看来和：

```text
paragraph
table
image
todo
```

没有本质区别。

---

### 对你现在正在实施的版本，我建议 Agent 先支持这 15 个

```ts
paragraph
heading
quote

bulletListItem
numberedListItem
checkListItem
toggleListItem

table

image
file
video
audio

codeBlock
divider

diagram
```

再加你自己的：

```ts
mindmap
```

也就是 **16 种第一阶段 Block**。

其中只有 `mindmap` 真正需要你自己用 React Flow 做；`diagram` 可以直接利用官方 Mermaid block。

这样工程量比我们前面最初设想的还要小。

而且我刚看到 BlockNote 有一个特别适合你这个产品的官方抽象：**`SourceBlockWithPreview`**。它专门就是给这种：

> Agent/用户编辑结构化 source → 页面显示漂亮的可视化结果

使用的。BlockNote 自己的 Math 和 Mermaid Diagram 就建立在这个机制上。:chatgpt-content-reference{index="7"}

所以你甚至可以让 Agent 后面实现：

```text
mindmap source
      ↓
SourceBlockWithPreview
      ↓
React Flow preview
```

这个方向和你现在的 **“AI 生成 + 人类自由编辑 + AI 再修改”** 架构非常吻合。
