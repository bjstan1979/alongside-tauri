# AI Block Protocol 可行性评估

对照 `block_design.md`（AI Block Protocol v0.1）与当前代码库的诚实评估。
结论先行：**协议本身可行性高，且当前实现已完成约 80% 的协议语义——真正的决策点不是协议，而是编辑器内核要不要换成 BlockNote。要卸下编辑器维护负担（你的真实目标），答案是换。**

## 1. 现状与协议的映射（已覆盖部分）

| 协议要求 | 当前状态 | 差距 |
|---|---|---|
| get_blocks | read_note（12000 字/次 + offset 分页） | 形状已对 |
| insert_block | insert_before/after、prepend/append（blockId 定位） | payload 是 markdown，非 typed JSON |
| update_block(patch) | replace_text（find_text 唯一命中） | 弱于 path patch，无字段级定位 |
| delete_block | delete | ✓ |
| move_block | move_before/move_after | ✓ |
| batch | operations 数组，单事务原子提交/回滚 | ✓（早已实现） |
| transform_block | 无 | 新增，便宜 |
| 不变式1：Agent 不碰 layout | 天然满足（无坐标概念） | ✓ |
| 不变式2：人机同一 semantic object | 统一架构重构后已满足 | ✓ |
| 块级 expectedVersion | 有 workspace_revision + 笔记级 CAS | 块级粒度缺失 |
| Change Preview（accept/reject） | 只有整包"撤销修改" | 缺失 |
| todo item / table 列行的稳定 id | PM 节点无条目级 id | 缺失 |

结论：协议是对现有 edit_workspace 的**改名升格**，不是推倒。

## 2. 真正的决策：编辑器内核

回顾近两周的 bug：todo atom 与 PM 打架、Tab 缩进丢内容、表格空行解析、文末无法续写——**全部是自研编辑器内核的责任区**。BlockNote（基于 PM+Tiptap，MPL-2.0 宽松许可）已把这些趟平：块拖拽、嵌套、表格、键盘处理、slash 菜单都是上游维护的成熟件。

| 路径 | 编辑器维护负担 | 工作量 | 风险 |
|---|---|---|---|
| A. 协议 + BlockNote 内核（文档 §25） | **甩给上游**（你的目标） | 大（迁移期 1-2 周级） | React 栈、lossy 迁移、E2E 重写 |
| B. 协议先落在现有 PM，内核后换 | 仍在自己手里 | 中 | 条目级 id 在 PM 上补一遍、换内核时部分作废 |
| C. 只做协议不动内核 | 仍在自己手里 | 小 | 没解决真实痛点 |

**推荐 A，理由**：BlockNote 的块 API 天然就是协议形状（稳定 block.id、insertBlocks/updateBlock、typed props）——在它上面落协议比在 PM 上补 id 便宜得多；B 的部分工作会在换内核时作废。协议层的价值在于它是**换内核的接缝**：气泡/陪伴/会话/桥接/CAS/记忆全部框架无关， Investments 不动。

## 3. 路径 A 的分阶段计划

### 阶段 1：内核替换 + 协议落地（验证关键闭环）
- esbuild 管线已存在（alongside-pm.js 就是 bundle），React + @blocknote/core 打进同一 bundle；file:// 单文件模式保持（无外部请求）
- 编辑器挂进 #pmHost（小 React root），气泡/mascot/划选/停顿观察/保存钩子照旧（DOM 层，框架无关）
- 7 工具按协议重写，内部调 BlockNote block API；md 落库格式保留（对应 blocksToMarkdownLossy），DB/桥接/身份零改动
- 现有笔记迁移：HTML → BlockNote（官方 importHTML，lossy 已知）；旧 art DOM 先经现有 htmlToDoc 归一化再进
- E2E 骨架（mock-model + agent-browser）直接复用，断言层重写

### 阶段 2：视觉块 + 审阅流
- mindmap：自定义块 + React Flow（数据即协议 §10 的树 JSON，layout 全在 runtime）
- chart：ECharts 自定义块（协议 §17：agent 只给数据）
- Change Preview：大操作先进 suggestion 层（accept/reject 逐条落定）——协议 §21
- transform_block、块级 expectedVersion

### 明确不做（第一版）
flowchart、whiteboard、kanban、timeline、knowledge graph——协议 §27 同意先跑通核心闭环：
**用户写文字 → AI 转结构化块 → 用户手改 → AI 再局部改 → 用户修改不丢**

## 4. 风险表

| 风险 | 应对 |
|---|---|
| React/依赖面进入"零依赖单文件"哲学 | bundle 后仍是单文件；React 只活在编辑器岛内，气泡层保持原生 |
| lossy 迁移丢内容 | 迁移前 md 全量落库备份；迁移后 E2E 全类型对照（已有 61 项回归可移植） |
| BlockNote 表格/todo 与现有卡片外观差异 | 自定义块渲染/主题 CSS 适配（.art 卡片词汇可保留） |
| 自定义视觉块（mindmap 等）仍要自己写 | 这是"agent 不碰 layout"的另一侧，逃不掉；但 React Flow/ECharts 承担了最难的布局部分 |
| BlockNote 上游 breaking change | 锁版本；协议层隔离了破坏面 |
| E2E 重写成本 | mock-model/env.sh/断言思路全部复用，只换选择器与块断言 |

## 5. 与你的目标对齐

你的目标是把精力放回"陪伴/关系"。路径 A 之后：
- 编辑器 bug → 上游修（升级依赖）
- 你维护的只剩：气泡/陪伴交互、AI Block Protocol 适配层、自定义视觉块
- 协议两个不变式（agent 不碰 layout、人机同一 semantic object）在内核之上，换任何前端框架都不再伤核心
