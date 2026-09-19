# 并肩 · Alongside

陪伴式 AI 笔记工作区。一个 ProseMirror 笔记编辑器 + 本地桥接服务：你写笔记，AI 在旁边陪着——不打断心流、不弹窗、不索取回应，但随时能聊、能改、能画。

它不是"带 AI 的笔记软件"，而是"悬浮在工作流之上的陪伴气泡"。AI 不是笔记 agent，而是陪伴者：它在意的是你写笔记时的处境和感受，笔记是你了解彼此的窗口。

## 它是什么样的

整页是纯净的笔记工作区，AI 住在一个**可拖动、可缩放、可收起的悬浮气泡**里。气泡上住着小家伙「阿伴」，会根据状态变化表情。

核心交互全部围绕"主动权在用户"：

- **停顿即关心**：写完一段停 2 秒，AI 才开口——优先关心你的处境和感受（反复出现的词、转折处的犹豫、情绪字眼），而不是点评笔记结构；有冷却时间防话痨
- **划选即谈**：选中文字 → 「聊聊这句」→ 引用条挂在气泡输入框上方，等你补一句话一起发送
- **Ctrl+点击下锚点**：在任意段落（含标题）标记「锚点1」「锚点2」，对 AI 说"补上两个锚点之间的剧情"——模型流式写作，文字实时长在正文里
- **结构化组件**：一句话多指令——markdown 表格 → 表格块、`- [ ]` → 行动清单块、`[!ALONGSIDE] 导图` → 思维导图块、insert_image → AI 生图块
- **双向链接**：正文里写 `[[笔记标题]]`，渲染为可点击链接；笔记下方有反向链接面板（链接到 → / ← 被这些笔记引用），点标签即可互跳
- **标题一等公民**：标题是文档的独立节点（Notion 式大标题区），AI 用专属 `set_title` 工具修改，不再在正文里猜文本
- **MD 存取**：一键导出/导入 Markdown，表格、导图、图片、待办块全部保真往返；外部 MD 导入时标签全转义、链接与图片源走协议白名单

## 运行

### 方式一：纯静态（无图片生成）

双击 `alongside-notes.html` 即可。聊天、停顿评论、编辑指令全部可用。

### 方式二：完整功能（推荐）

图片生成、网络搜索、长期记忆、笔记持久化需要本地桥接：

```bash
node alongside-bridge.js        # 默认端口 8787（需 Node ≥ 22.5，依赖内置 node:sqlite）
```

首次启动会自动生成**访问令牌**（打印在终端，同时存入桥接目录的 `.alongside-token`，可用环境变量 `ALONGSIDE_TOKEN` 覆盖）。浏览器打开页面时粘贴一次即可，令牌保存在浏览器 localStorage，之后无需重复输入。所有 `/api/*` 接口均需令牌（计时安全比较），防止局域网内其它设备或你浏览器里的其它网页未授权读写笔记；页面/图片等静态资源不设防。

然后打开 `http://localhost:8787/alongside-notes.html`。桥接服务提供：

- **mmx 图片生成**（MiniMax image-01，需 mmx CLI 已登录）
- **AnySearch 网络搜索 + 网页正文提取**（AI 可 search → extract 连用）
- **SQLite 持久化**：笔记、完整对话历史、运行日志存 `alongside.db`，刷新自动恢复
- **跨会话长期记忆**：`memory.md`，设置面板可查看编辑；AI 在你明确要求记住时更新它

## 配置模型

右上角设置面板，填入 OpenAI 兼容接口：

| 字段 | 说明 |
|---|---|
| 接口地址 | 任意 OpenAI 兼容接口，如 `https://api.deepseek.com/v1`、`https://api.minimax.cn/v1` |
| API Key | 本机浏览器 localStorage 保存，不上传 |
| 模型 | 如 `deepseek-chat`、`MiniMax-M3`（推理模型的 `<think>` 自动剥离） |

不填则暂不接入模型——对话里会明确提醒你尚未连接（编辑器与本地功能不受影响）。

## AI 的十个工具

模型通过原生 function calling 调用，页面严格校验：只有工具真实成功才能声称完成，禁止"声称改完"。

| 工具 | 说明 |
|---|---|
| `edit_workspace` | 11 种原子操作：insert_before/after、replace、replace_text、replace_range、delete、move_before/after、prepend/append、replace_all；按稳定 block ID 定位，单事务原子应用，失败整批拒绝 |
| `set_title` | 修改笔记标题（标题是独立节点，不走正文编辑） |
| `insert_image` | 结合笔记情绪创作画面描述 → 本机 mmx 生图 → 落盘 → 插入 art 节点（支持锚点定位） |
| `search_notes` / `load_note` | 找回写过的内容 / 打开历史笔记（AI 承担笔记管理职能） |
| `save_note` / `new_note` | 保存 / 新开笔记（自动开新会话，旧对话永久保留） |
| `web_search` / `web_extract` | 网络搜索 / 读取网页正文（带截断与注入防御） |
| `update_memory` | 跨会话记忆更新（乐观锁，冲突时内嵌最新全文让模型重试） |

撤销：AI 修改前自动快照，对话流里点「撤销修改」一键回退（回滚同时重置撤销栈并立即落库）。

## 技术架构

```
alongside-notes.html   主应用（约 3300 行，内嵌 UI 与工具链）
alongside-pm.js        ProseMirror 编辑器内核（esbuild 构建，源码在 src/）
src/pm/editor.js       schema / 事务 / 工具函数（title/art/锚点/历史）
src/entry-pm.js        构建入口，暴露 window.__alongsidePM
alongside-bridge.js    本地桥接（SQLite + mmx + 搜索 + 记忆 + 日志）
alongside.db           SQLite（笔记/消息/事件，已 gitignore）
memory.md              跨会话长期记忆
```

- **ProseMirror 编辑器**（2026-09 迁移完成）：旧 contenteditable 编辑器已彻底删除。文档模型 = `title` 节点 + 正文块（paragraph/heading/blockquote/art）。位置是整数 pos，锚点随编辑自动映射，AI 的批量修改是一个原子事务
- **唯一真相源**：笔记正文以 PM doc 为准，`docToMarkdown`/`docToHTML` 序列化供存储与快照；行内格式（加粗/斜体/高亮/链接）全程保留
- **快照协议**：系统提示将笔记呈现为 `【笔记标题】`+`【笔记正文】`（按 block ID 的定位元数据），超 24K 自动截断保尾部；正文里的伪造 block 标签会被剥离（注入防御）
- **陪伴引擎**：本地规则引擎触发停顿关心（情绪词/反复词/转折/时间压力），真模型生成个性化回应；跨会话记忆自然融入对话
- **构建**：`npm run build`（即 `npx esbuild src/entry-pm.js --bundle --format=iife --outfile=alongside-pm.js`）

## 隐私与安全

- 笔记内容只存本机 localStorage 与 SQLite；`alongside.db*` 与密钥相关文件已 gitignore
- AI 生成的 HTML 全部转义，图片/链接源走协议白名单，外部 MD 导入防注入
- 冲突保护：启动时检测本地草稿与库内版本不一致，弹出选择（保留本地 / 用数据库版本），不静默覆盖

## 文档索引

- `docs/design-decisions.md` —— 设计决策演进线
- `docs/pm-migration-plan.md` —— ProseMirror 迁移方案与收尾记录
- `docs/workspace-edit-architecture.md` —— 编辑协议架构
- `docs/context-integrity.md` —— 上下文完整性验证
- `docs/code-review-2026-09.md` —— 全面代码审核报告（bug/死代码/优化项清单与修复记录）
- `docs/regression-2026-09.js` —— 综合回归：完全隔离（自带临时桥接实例与临时库），覆盖 token 鉴权/转义/表格往返/协议重组/流式 think 剥离
- `docs/_tb.js` —— 回归脚本公共底座：令牌注入、真实模型配置（读环境变量）、boot 等稳工具
- `docs/audit-*.js`、`docs/bughunt*.js`、`docs/pm-ops-test.js`、`docs/fix-verify.js` —— 自动化审计与回归脚本（Playwright，已接入令牌注入；部分脚本需真实模型，读 `ALONGSIDE_API_*` 环境变量）
- `docs/archive/` —— 历史一次性调试脚本存档（依赖已删除的旧 DOM/API，不可对当前代码运行）

## 测试

```bash
node docs/regression-2026-09.js        # 综合回归（推荐，完全隔离）
ALONGSIDE_API_BASE=… ALONGSIDE_API_KEY=… ALONGSIDE_MODEL=… \
  node docs/bughunt-ai-5.js            # 需要真实模型的脚本（MiniMax/DeepSeek 等 OpenAI 兼容接口）
```

需要真实模型的脚本从环境变量读配置：`ALONGSIDE_TEST_MODEL`（JSON）或 `ALONGSIDE_API_BASE`/`ALONGSIDE_API_KEY`/`ALONGSIDE_MODEL`；可写入 `~/.config/alongside/test.env`（脚本自动加载，格式 `export ALONGSIDE_API_BASE=…` 三行）。
