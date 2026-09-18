# ProseMirror 内核迁移方案（决策记录 + 实施计划）

> 决策：路线 A（换编辑器内核），内核选 ProseMirror，接受开发期构建。
> 状态：**已完成**（2026-09-18）。ProseMirror 已成为默认主编辑器，旧编辑器保留为 ?legacy=1 回退开关与隐藏数据容器。

## 一、为什么是 ProseMirror

- **整数位置模型**（`pos`）：文档中每个字符/节点边界都有确定坐标，`posAtCoords` / `coordsAtPos` 双向映射——锚点、agent 定位、划选全部建立在确定性坐标上，`caretRangeFromPoint` 的浏览器怪癖从此出局
- **事务（Transaction）模型**：每次修改是一个原子事务，与 `edit_workspace` 的"克隆 DOM 整批执行、失败整批拒绝"语义一一对应；agent 的每批操作天然就是一个事务
- **插件即架构**：锚点、AI 徽章、art 块都是 Node/Plugin，不再靠 `contenteditable=false` 的 DOM 补丁
- Firefox/Chrome 行为统一由内核抽象层保证

## 二、功能迁移映射表

| 现有实现 | ProseMirror 对应 | 风险 |
|---|---|---|
| contenteditable `#editor` | EditorView + 自定义 Schema | 低 |
| `.h/.h2/.h3/.h4` 标题段落 | heading node (level 1-4) | 低 |
| art 块（tbl/mm/story/todo/img） | 自定义 Node（atom 或嵌套 content） | 中——img 的异步生成中占位→替换要用事务实现 |
| 锚点 badge（DOM span） | Decoration（Widget），锚点数据存 Plugin state | 低——彻底解决"命中 badge 就取消"的边界 |
| `edit_workspace` 十一种 op | 事务映射：replace→`tr.replaceWith`，replace_range→`tr.delete+insert`，move→`tr.step`… | 中——逐 op 映射+失败回滚由事务天然保证 |
| block ID（data-block-id） | 节点 attrs（`blockId`），getPos() 得到精确位置 | 低 |
| 系统提示的 [block id=N] 快照 | 从 ProseMirror doc 序列化生成，带整数 pos 区间 | 低——agent 可拿到更精确的"位置区间"而非只有 ID |
| 撤销（lastSnapshot） | 内置 history 插件（天然 step 级撤销） | 低 |
| MD 导入导出 | 现有 noteToMarkdown/mdToNoteHTML 逻辑改写为 doc↔MD | 中——保真标注块需自定义序列化器 |
| 停顿评论/划选即谈 | selectionchange → ProseMirror selection 更新钩子 | 低 |
| 气泡/桥接/SQLite/九工具 | 不动 | 无 |
| Ctrl+点击锚点 → 双击下锚 | 交互重设计：双击下锚 + 锚点管理面板（列出两个锚点、点击跳转、删除） | 低 |

## 三、实施步骤（建议 4 步，每步可独立验收）

1. **骨架**：esbuild 构建链 + ProseMirror 基础 Schema（heading/paragraph/table）+ 现有 CSS 复用；旧编辑器并存，`?pm=1` 参数切换预览
2. **读写闭环**：saveAll/loadNote 走 doc↔MD/HTML 桥；`edit_workspace` 全部 11 op 映射为事务；撤销切 history 插件
3. **专属交互**：锚点（双击+管理面板+Decoration）、art 块 Node、图片异步生成事务、划选即谈、停顿评论钩子
4. **收尾**：MD 往返保真回归（fix-verify 19 项适配）、真实模型端到端、默认切换 ProseMirror、旧编辑器降级开关保留一个版本

## 四、明确不做

- 不改桥接协议（SQLite 表结构、九个工具签名、系统提示的语义）
- 不改气泡交互与陪伴模式
- 不追求一次到位的协作编辑（Yjs）——单人场景用不上

## 五、验收标准

- `edit_workspace` 十一种 op 在 ProseMirror 事务下全部可用，失败回滚、撤销正常
- 锚点：双击下锚、双击已有锚取消、管理面板可见两个锚点；Ctrl+点击路径删除
- Firefox 全套回归（拖选/标题/锚点）通过 playwright 脚本
- MD 往返不丢内容（图片块、表格、标题对称）
