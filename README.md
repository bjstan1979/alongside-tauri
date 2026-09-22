# 并肩 · Alongside

陪伴式 AI 笔记工作区。一个 BlockNote 笔记编辑器 + 本地桥接服务：你写笔记，AI 在旁边陪着——不打断心流、不弹窗、不索取回应，但随时能聊、能改、能画。

它不是"带 AI 的笔记软件"，而是"悬浮在工作流之上的陪伴气泡"。AI 不是笔记 agent，而是陪伴者：它在意的是你写笔记时的处境和感受，笔记是你了解彼此的窗口。

## 当前状态

- 陪伴体验：默认人格改为具体读者式回应，不从停顿/删改或虚构文字揣测用户心理；可区分“先听我讲”“陪我捋一下”。自定义人格仍由用户控制。
- 划选后新增「说不清这里」：带着原句发起只读讨论。工具声明与执行层均禁止本轮改正文、切换笔记或写入记忆；普通聊天和明确修改请求保持原有能力。
- 气泡「这篇的约定」：记录写给谁、想写什么、想保留什么、下次从哪里继续；按用户与笔记 UID 存入 SQLite，独立版本冲突保护。可以手动编辑，也可明确让 AI 记下本篇约定；不自动提炼或写入个人长期记忆。下一轮模型请求读取当前约定，刷新/重新打开仍可接续。新增桥接端点需重启服务后可用。
- 陪伴专项验收：`npm run test:companion`（已纳入 `npm test`）；`ALONGSIDE_REAL_COMPANION=1 npm run test:companion` 可用现有测试模型配置运行合成笔记上的真实模型验收。
- 对话按钮一键发送/停止：空闲显示纸飞机，生成时显示方形停止图标。停止保留已输出文字和输入草稿，取消模型请求并阻止未开始的工具及续轮；已开始的工具会先结束，已完成的操作不会自动撤销。顶栏「···」支持点击外部、触屏点外部及 Esc 收起。
- 写作桌视觉更新：品牌与文档操作、文字格式分层；BlockNote 标题与正文采用统一纸面排版；导入/导出/日志收进顶栏「···」。支持手机布局与原有主题。
- 并肩导图样式：暖白画布、深绿中心、低饱和分支与逐层淡化；中文字体/长节点换行、无箭头树形连线。源码编辑、放射/树形、分栏和点击放大保留；夜读/跟随系统即时换色且不重排节点，HTML 导出保留内嵌配色。由项目统一呈现，模型只生成结构与内容。实现与边界见 [导图主题](docs/diagram-theme.md)。
- 自主收录：正常 AI 回复下方提供无常驻文字的收录图标，悬停提示「加入笔记」。仅点击才将该回复按 Markdown 格式追加到当前笔记文末，走用户编辑、自动保存和原生撤销路径，不标记成 agent 自动修改；成功变勾号，再点可查看。生成中及未处理提案时暂不收录。对话框继续自由拖动、缩放，不提供停靠或强制分栏。
- 对话顶部保留选中的完整原文，发送后仍可点击回到原段落；引用绑定当前笔记及块 ID，重复句子不猜位置，原文改动或删除后提示重新选择。下一条消息不会自动重复附带已发送的引用。
- 笔记名称同步：启动恢复及全量替换落地后，顶栏和陪伴气泡跟随工作区标题；无标题时显示「未命名笔记」，不再回退到示例名称。
- 顶栏「来路」：点击记录阅读当时版本，切换行内删改对比；旁边查看关联请求、完整回复和前后讨论，手机使用视图切换。收录回复仍归用户修改，并能追溯原消息。浏览不改正文；单独确认后恢复，当前内容保留为历史，恢复新增一条记录。详见 [历史浏览与恢复](docs/history-browser.md)。
- 产品差异定位、竞品证据与后续验证标准：[`docs/product-direction.md`](docs/product-direction.md)。
- BlockNote（ProseMirror 内核）是唯一编辑器：标题、正文块、表格/清单/引用/图片与 AI 批量编辑均使用同一事务模型（编辑器岛挂 #pmHost，React 只活在岛内）
- 已完成安全与数据完整性审计修复：静态白名单、CORS 限制、用户隔离、笔记版本 CAS、保存单飞、组件往返与持久化 XSS 防护
- 每篇笔记拥有不可变 `note_uid`（秒级时间 + 随机码）；同标题同内容可并存，保存只按 UID + version 更新，标题不再参与身份匹配
- 当前工作区身份、HTML、session 和版本以本地原子信封持久化；`load_note` / `new_note` 后续模型回合会重新注入屏幕上实际可见的 UID、标题和正文
- 流式回复支持尾包处理、空闲超时和手动停止；`finish=length` 明确提示截断而非误报空回复；纯 `file://` 与桥接模式均已通过真实 Firefox 验证
- 专注模式：光标所在块之外全文调暗；顶栏按钮是唯一开关（激活态高亮），设置面板不再重复放置
- 锚点：Ctrl+点击下锚（a 空填 a，否则 b）；**再点已下锚的块直接取消该锚（切换式，2026-09-21 起）**，点锚点徽章同样取消
- 行动清单：单击勾选完成态，双击就地编辑全文（Ctrl+Enter/失焦提交，Esc 取消），双击首击的误勾选会自动还原
- agent 工作区一致性：edit_workspace 回显与系统提示快照共用同一套组件结构化渲染（表格/清单/导图展开真实内容），并声明唯一权威视图，避免模型把历史工具参数误读为笔记里的重复内容
- 统一架构：agent 插入的 markdown 解析为标准文档节点（清单/列表/表格/提示引用），与用户共用同一套可编辑原语——直接点击编辑、Enter 拆条目、Tab 换单元格、点圆圈勾选；卡片质感只是 CSS 装饰，不再有带 payload 的 atom 组件（图片除外）。旧 art 组件 DOM 在加载解析时自动迁移为标准节点
- 文末常驻空段落：清单/表格/图片收尾时点击文末空白即可续写（光标不挤进块内），导出与快照自动跳过空尾段
- 表格人类友好：模型在表格行间夹空行不再拆散成正文段落；空表头自动起名（列1/列2…）、只剩表头补占位行、全空数据行丢弃、数据行列数与表头对齐；系统提示明确要求表头有意义、单元格写实
- `npm test` 当前覆盖单元测试 85 项（含文字差异 11 项、导图主题 5 项）、基础回归 25 项、审计修复回归 64 项、笔记操作回归 62 项、工具上下文 9 项、陪伴与标题同步专项 28 项、菜单与发送/停止交互 20 项、回复收录与引用定位 34 项、参与模式与后台观察 42 项、历史接口 16 项（合计 385 项），以及历史 UI、导图 UI 专项；另有可选真实模型陪伴验收
- 操作成功率保障：edit_workspace 失败时错误信息内嵌当前块索引（id + 开头文字），模型当轮即可用正确 id 重试；markdown 参数容错——缺分隔行表格自动补、行间空行合并、`> [!ALONGSIDE]` 与 `【思维导图】` 双词汇等价、`> [!tip]` 标记不泄漏进正文、`==高亮==`（含四色后缀）转为原生高亮样式
- 交互细节（2026-09-21 实测反馈修复）：荧光笔七色加深为记号笔档；笔记区光标统一 I 形（进出仅一次切换，块间隙不再回箭头）；斜杠菜单弹层实底白；空段落不再显示"输入 / 使用命令"占位提示（打 `/` 弹菜单不受影响）
- 依赖与升级策略：全部依赖精确锁定（无 `^`/`~`），`npm test` 全链为升级门禁；`__alongsidePM` 兼容契约 v2（contractVersion=2）成员清单与升级流程见 `docs/upgrade-policy.md`
- 修订账本（2026-09-21 生命周期一期+一期半）：每次修改入账（user/agent/system 归因，agent 绑定 turn_id 可回查触发请求原文），全量快照 diff 现算，**块级绑定**（哪块改/增/删 + 类型 + 前后文本=块级 diff），note_history 支持 list/detail/块传记三查询，微状态列出未读块变更，CLI 抽查 `node docs/revisions-recent.js`；上下文策略推→拉——系统提示只带微状态，新增 read_workspace（改前必读）与 note_history 两只读工具
- 会话与文档状态对齐（2026-09-21，文档代际机制）：每条消息落库时携带 docEpoch（页面 `setEditorHTML` 全量重建自增，meta JSON 免迁移）；组装上下文时旧代际工具结果内嵌的块索引自动替换为过期声明（同代际保留，保障当轮重试自愈），系统快照声明"历史中的块 id 一律作废"——根治模型从历史错误信息抄过期 id、以及拿旧文档状态当现状的问题
- 最新审计与验收记录：`docs/code-audit-current.md`、`docs/repair-acceptance-current.md`

## 它是什么样的

整页是纯净的笔记工作区，AI 住在一个**可拖动、可缩放、可收起的悬浮气泡**里。气泡上住着小家伙「阿伴」，会根据状态变化表情。

核心交互全部围绕"主动权在用户"：

- **三种参与程度**：安静只回应邀请；陪伴偶尔留一句具体观察；活跃可以多一个视角或小问题。只在实质新增后考虑留话，不把停顿解读成卡住；不展开窗口、不抢焦点、不滚动、不催回应。人格决定语气，模式决定参与程度，明确请求优先，详见 [模式说明](docs/companion-modes.md)
- **说不清也能聊**：选中文字 →「说不清这里」，带着原句一起想，本轮只读，不直接代写
- **接上上次的约定**：在气泡底部查看、修改「这篇的约定」；写作要求与继续的位置随笔记保存，回来后不用重新交代
- **划选即谈**：选中文字 → 对话顶部显示原文 → 补一句话一起发送；引用持续可见，点击可回到原段落
- **Ctrl+点击下锚点**：在任意段落（含标题）标记「锚点1」「锚点2」，对 AI 说"补上两个锚点之间的剧情"——模型流式写作，文字实时长在正文里
- **结构化组件**：一句话多指令——markdown 表格 → 表格块、`- [ ]` → 行动清单块、`[!ALONGSIDE] 导图` → 思维导图块、insert_image → AI 生图块
- **双向链接**：正文里写 `[[笔记标题]]`，渲染为可点击链接；笔记下方有反向链接面板（链接到 → / ← 被这些笔记引用），点标签即可互跳
- **标题一等公民**：标题是文档的独立节点（Notion 式大标题区），AI 用专属 `set_title` 工具修改，不再在正文里猜文本
- **MD 存取**：一键导出/导入 Markdown，表格、导图、图片、待办块全部保真往返；外部 MD 导入时标签全转义、链接与图片源走协议白名单

## 运行

### 方式一：纯静态（无图片生成）

双击 `alongside-notes.html` 即可。聊天与编辑指令可用；持久化笔记、修改历史和这篇的约定需要桥接服务。

### 方式二：完整功能（推荐）

图片生成、网络搜索、长期记忆、笔记持久化需要本地桥接：

```bash
npm start                       # 默认 0.0.0.0:8787，局域网可访问（需 Node ≥ 22.5）
# 如需仅限本机：ALONGSIDE_HOST=127.0.0.1 npm start
```

首次启动会自动生成**访问令牌**（打印在终端，同时存入桥接目录的 `.alongside-token`，可用环境变量 `ALONGSIDE_TOKEN` 覆盖）。浏览器打开页面时粘贴一次即可，令牌保存在浏览器 localStorage，之后无需重复输入。所有 `/api/*` 接口均需令牌（计时安全比较）；静态服务采用白名单，只公开页面、构建产物与 `/images/`，不会公开数据库、记忆、令牌或源码。

然后在本机打开 `http://localhost:8787/alongside-notes.html`，或从局域网设备打开 `http://<宿主机局域网IP>:8787/alongside-notes.html`。若页面与 API 分属不同 Origin，可通过逗号分隔的 `ALONGSIDE_ALLOWED_ORIGINS` 配置精确 CORS 白名单。桥接服务提供：

- **Google Gemini 图片生成**（固定 `gemini-3.1-flash-image`，复用设置里的 Antigravity OAuth，不依赖 mmx CLI）
- **思考等级**：模型设置支持默认／低／中／高，适配 Antigravity 与支持 `reasoning_effort` 的 OpenAI 兼容接口
- **AnySearch 网络搜索 + 网页正文提取**（AI 可 search → extract 连用）
- **SQLite 持久化**：笔记、完整对话历史、运行日志存 `alongside.db`，刷新自动恢复
- **跨会话长期记忆**：存 `alongside.db` 的 `memories` 表（与笔记/对话一体，随库同备份）；设置面板可查看编辑，AI 在你明确要求记住时更新它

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
| `insert_image` | 创作画面描述 → Google Antigravity 生图 → 本机落盘 → 插入 image 块（支持锚点定位和图片比例，逐张生成） |
| `search_notes` / `load_note` | 找回写过的内容 / 打开历史笔记（AI 承担笔记管理职能） |
| `save_note` / `new_note` | 保存 / 新开笔记（自动开新会话，旧对话永久保留） |
| `web_search` / `web_extract` | 网络搜索 / 读取网页正文（带截断与注入防御） |
| `update_memory` | 跨会话记忆更新（乐观锁，冲突时内嵌最新全文让模型重试） |

撤销：AI 修改前自动快照，对话流里点「撤销修改」一键回退（回滚同时重置撤销栈并立即落库）。

## 技术架构

```
alongside-notes.html   页面结构（宿主源码在 src/host/，不再内联业务逻辑与样式）
alongside-host.js/css  宿主构建产物（入口 src/entry-host.js，勿手工修改）
alongside-md.js        Markdown 导入解析器同步产物（源码 src/bn/md-import.js，岛加载前可用）
alongside-pm.js        编辑器内核（BlockNote 岛，esbuild 构建，源码在 src/bn/）
vendor/mermaid.min.js  本地 vendored 依赖（mermaid 11.17.2，离线可用，见 vendor/README.md）
src/bn/island.jsx      编辑器岛 + window.__alongsidePM 契约面 + __alongsideBN 协议工具面
src/bn/ai-protocol.js  AI Block Protocol 引擎（块投影/导图/流程图/事务栈）
src/bn/advanced-blocks.js 16 种块 schema：diagram（Mermaid 预览/源码/分栏）、mindmap、Slash 菜单
src/entry-pm.js        构建入口，暴露 window.__alongsidePM
alongside-bridge.js    本地桥接（SQLite + Google OAuth 生图 + 搜索 + 记忆 + 日志）
alongside.db           SQLite（笔记/消息/事件/长期记忆，已 gitignore）
```

- **BlockNote 编辑器**（2026-09 阶段1 内核换装 + 阶段2 协议落地）：编辑器岛 `src/bn/island.jsx` 挂进 #pmHost，对外维持 `window.__alongsidePM` 契约 + `window.__alongsideBN` 协议面。文档 = 标题 h1 + 标准块（paragraph/heading/列表/表格/quote/image/diagram/mindmap）。AI 批量修改（edit_workspace 11 种 op）原子事务 + 块 id 身份保持；旧 art 组件 DOM 在导入时自动迁移为标准块
- **AI Block Protocol 工具面**（阶段2）：`__alongsideBN` 提供 get_blocks / insert_block / update_block / delete_block / move_block / transform_block / batch（block_design.md §4-9），batch 预演+失败回滚原子性；```mermaid 围栏与【思维导图】md 词汇可往返（快照/工具参数/落库同语法）；锚点为块 id 引用（徽章 = PM decoration，Ctrl+点击下锚/点徽章取消，快照 anchor1/anchor2 marks 联动）
- **结构化存储**：编辑时以编辑器文档为准，保存和“来路”采用版本化 BlockNote JSON；Markdown/HTML 作为搜索、导出与阅读投影。旧笔记在正常保存时逐篇升级，无须批量转换。结构、排版与稳定块 ID 一并保留，详见 [持久化契约](docs/structured-persistence.md)。
- **保存状态**：顶栏分别显示本地草稿与数据库同步状态；失败可重试，版本冲突需选择，不把旧快照的成功响应误报成最新草稿已同步。
- **快照协议**：系统提示将笔记呈现为 `【笔记标题】`+`【笔记正文】`（按 block ID 的定位元数据），超 24K 自动截断保尾部；正文里的伪造 block 标签会被剥离（注入防御）
- **陪伴体验**：具体读者式回应、划选只读讨论、按笔记保存的写作约定；陪伴/活跃可在实质新增后留下只读观察，安静禁用。个人长期记忆与单篇写作约定分别存储
- **构建**：`npm run build` 重建编辑器、Markdown 解析器和宿主；`npm run build:host` 只重建宿主。职责、启动顺序和测试接线见 [宿主模块说明](docs/host-modules.md)。

## 隐私与安全

- 笔记内容只存本机 localStorage 与 SQLite（长期记忆同库）；`alongside.db*`、旧版 `memory*.md` 遗留文件与密钥相关文件已 gitignore。早期版本的 `memory.md` 文件在桥接启动时自动迁移入库，原文件改名 `.migrated` 留作本机备份
- 静态服务器只公开应用 HTML、构建 JS/CSS 与 `/images/`；数据库、令牌、记忆、源码和 `.git` 均不可通过 HTTP 读取
- AI 生成的 HTML 全部转义；表格按结构化行列重建，图片/链接源走协议白名单，外部 MD 导入防注入
- 多用户的笔记、消息、记忆和日志按用户隔离；`owner` 是保留身份，不能创建同名子用户
- 冲突保护：启动时检测本地草稿与库内版本不一致并弹出选择；保存使用版本号 CAS 与单飞队列，多个标签页不会静默覆盖
- 桥接默认监听 `0.0.0.0` 供局域网访问；请配置防火墙并妥善保管访问令牌；仅本机使用可设置 `ALONGSIDE_HOST=127.0.0.1`
- `/images/` 为便于浏览器直接显示而不鉴权；不要把不希望局域网访问的文件放入该目录

## 文档索引

- `docs/design-decisions.md` —— 设计决策演进线
- `docs/pm-migration-plan.md` —— ProseMirror 迁移方案与收尾记录
- `docs/upgrade-policy.md` —— 依赖与升级策略（全量精确锁定、npm test 为升级门禁、
  `__alongsidePM` 兼容契约清单；BlockNote 0.x 漂移风险的对冲制度）
- `docs/note-lifecycle-design.md` —— 笔记生命周期管理设计（修订账本：diff/归因/
  请求-修改绑定/对话上下文关联；快照式方案，一期已落地）
- `docs/revisions-recent.js` —— 修订账本 CLI 抽查：`node docs/revisions-recent.js [note_uid]`，
  详情 `node docs/revisions-recent.js <id> --detail`
- `docs/block_design.md` / `docs/block_protocol_feasibility.md` —— AI Block Protocol v0.1 设计与可行性评估
- `src/bn/ai-protocol.js` —— 协议引擎：块投影（bnBlockToProto/protoBlockToBN）、导图/流程图语义操作、
  Mermaid/Graphviz/ECharts 转换器、乐观并发（expectedVersion）、变更预览与 AI 撤销事务栈
- `src/bn/advanced-blocks.js` —— 16 种块扩展 schema：diagram（Mermaid 源码/预览/分栏）、mindmap（缩进即层级）、
  扩展 Slash 菜单
- `test/` —— 协议与高级块单元测试（node --test）
- `docs/workspace-edit-architecture.md` —— 编辑协议架构
- `docs/context-integrity.md` —— 上下文完整性验证
- `docs/code-review-2026-09.md` —— 历史全面代码审核报告
- `docs/code-audit-current.md` —— 当前安全、正确性、性能与工程审计记录
- `docs/repair-acceptance-current.md` —— 本轮修复范围、自动回归与真实模型验收记录
- `docs/regression-2026-09.js` —— 基础综合回归：完全隔离（自带临时桥接实例与临时库）
- `docs/regression-audit-fixes.js` —— 安全、租户隔离、CAS、编辑器数据完整性、SSE 与 file 模式回归
- `docs/_tb.js` —— 回归脚本公共底座：令牌注入、真实模型配置（读环境变量）、boot 等稳工具
- `docs/audit-*.js`、`docs/bughunt*.js`、`docs/pm-ops-test.js`、`docs/fix-verify.js` —— 自动化审计与回归脚本（Playwright，已接入令牌注入；部分脚本需真实模型，读 `ALONGSIDE_API_*` 环境变量）
- `docs/archive/` —— 历史一次性调试脚本存档（依赖已删除的旧 DOM/API，不可对当前代码运行）

## 测试

```bash
npm test                               # 构建 + 全部回归（含历史/导图 UI 与数据完整性专项）
npm run test:host                      # 宿主发布产物、无全局变量启动、保存刷新、离线与布局
npm run test:integrity                 # 数据往返/局部改字/提案/锚点/异常请求；隔离 Chrome
npm run test:diagrams                  # 导图昼夜/布局/源码/导出/手机；隔离 Chrome，无模型调用
npm run test:controls                  # 菜单关闭、发送/停止、取消后恢复；隔离 Chrome + 模拟流式服务
npm run test:replies                   # 自由悬浮、引用定位、主动收录、用户归因及撤销；隔离 Chrome
npm run test:audit                     # 仅运行 59 项审计修复回归
npm run test:ops                       # 仅运行 38 项笔记操作全覆盖回归（edit_workspace 11 种 op ×

git config core.hooksPath scripts/githooks   # 启用 pre-commit 快速档（build + 单测，<5s）；全量测试由 CI 执行
                                       #   全部结构化内容 × 错误自愈 × 链式场景；经真实 executeToolCall 管线）
ALONGSIDE_API_BASE=… ALONGSIDE_API_KEY=… ALONGSIDE_MODEL=… \
  node docs/bughunt-ai-5.js            # 需要真实模型的脚本（MiniMax/DeepSeek 等 OpenAI 兼容接口）
```

需要真实模型的脚本从环境变量读配置：`ALONGSIDE_TEST_MODEL`（JSON）或 `ALONGSIDE_API_BASE`/`ALONGSIDE_API_KEY`/`ALONGSIDE_MODEL`；可写入 `~/.config/alongside/test.env`（脚本自动加载，格式 `export ALONGSIDE_API_BASE=…` 三行）。

### 浏览器测试稳定性约定

- 不用 `networkidle` 判断应用就绪：页面含流式请求、自动保存和卸载保存，网络空闲不是可靠生命周期信号。导航只等待 `commit`，随后显式等待 `window.pmView` 和目标 UI 状态。
- 涉及刷新/关闭的用例在修改旧版 localStorage 前先移除当前页的 `beforeunload` 监听，或复用同一页面；否则卸载保存可能把测试刚构造的旧状态覆盖。
- 浏览器、临时 bridge、假模型服务必须在 `finally` 中关闭；导航失败后若仍有活动句柄，内部 30 秒错误会表现成外层命令等满数分钟。
- 排障时分开运行 `node docs/regression-2026-09.js`、`npm run test:audit`、`npm audit`，不要先用一条长链隐藏具体超时阶段。
- Playwright 负责可重复断言；`agent-browser` 用于真实交互冒烟验收（新建、加载、保存、刷新恢复），不能替代自动回归。
