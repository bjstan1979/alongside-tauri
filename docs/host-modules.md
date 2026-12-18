# 宿主页面模块

`alongside-notes.html` 只维护页面结构。宿主逻辑源文件在 `src/host/`，由
`src/entry-host.js` 组合；`alongside-host.js` / `alongside-host.css` 是提交到仓库的
构建产物，不手工编辑。`npm run build:host` 只重建宿主，`npm run build` 重建全部产物。

## 职责与状态归属

| 模块 | 负责的边界 |
| --- | --- |
| `state`、`store`、`actions` | `state` 是唯一工作区身份与共享运行状态；`store` 提供可订阅的代理与合帧通知，`actions` 收口翻页/交换等跨模块转换；均不引入 UI/模型模块 |
| `workspace` | 兼容入口与可变导出、工作区身份/提案/修订时序、数据库保存/CAS/串行队列及 beforeunload；保持既有测试钩子 |
| `workspace-editor`、`workspace-draft` | 动态 editor-adapter 读取、文档/Markdown 序列化与未就绪时的草稿 HTML 回退 |
| `workspace-persistence`、`workspace-controller` | 本地身份信封构造、编辑器异步替换/settle 与替换后修订；依赖注入保留 facade 的状态归属 |
| `notes`、`bookshelf` | 笔记导航、书架网格与主题笔记创建 |
| `sessions`、`revisions` | 会话指针与对话持久化、修订串行写入及用户编辑合并窗口 |
| `chat`、`generation`、`messages` | 对话调度、发送/停止、消息渲染和回复收录 |
| `debate`、`debate.css` | 纸边思辨庭：消费 `/api/debates` SSE，渲染三席发言与终局；采纳改写时复用现有提案流程；不改正文结构 |
| `chat-markdown` | 消息正文的安全 Markdown 展示与合帧流式渲染；不改原始消息或笔记收录格式 |
| `chat-scroll` | 聊天自动跟随：主动上翻暂停，回到底部恢复；统一思考计时、回复流式及工具活动的滚动入口，新会话重置 |
| `model`、`model-config`、`prompts` | 模型请求/SSE/历史、配置、上下文和提示词 |
| `context` | 前台阅读记忆、版本化缓存与原始记录回查；预算和压缩算法与后台任务共用 |
| `tools`、`tool-runner`、`proposals` | 工具 schema/实现、执行与续轮、修改提案及逐块审阅与编辑保护（按钮组从 ui-structure.json 构建） |
| `panel` | 面板生命周期公共件：忙态守卫 `panelBusy`、语言切换订阅 `onLocaleRefresh`（backlinks/insights 等共用，勿复制公式） |
| `agreement`、`alongside-core.js` | 固定全局相处规则（COMPANION_FOUNDATION，供聊天/发酵/任务共用）、按笔记保存的三项意图、六种陪伴方式与前后台共享的优先级提示；旧主动观察调度已移除 |
| `history`、`bookshelf`、`backlinks`、`insights` | 来路版本/讨论/恢复与块传记、书架笔记搜索/加载/删除/移动、双向链接、本页洞察（大纲/相关段落/口语版回顾） |
| `revision-reasons` | 作者短注的独立读写、版本冲突保护与作者主动选择的同书架回看 |
| `paragraph-history`、`voice-traces`、`resume` | 同页段落的精确定位和原文对照，供来路和只读历史工具共用；`voice-traces` 从日常修订中按需识别改回或保留的句级线索（零主动标记）。「接着想」负责起点预览、提问与聊天来源回查 |
| `settings`、`oauth`、`appearance` | 设置与记忆、Sign in with ChatGPT 授权表单（旧 `#ag*` ID 与 `antigravity` provider 值保留作兼容别名）、主题/字体/专注（含全局 Alt/Option 临时手型拖动与 Esc 退出） |
| `companion-memory` | 书架级精炼记忆缓存、容量提示、保存错误结构化透传与最近 100 版修订读取/恢复。 |
| `identity` | 用户级名字与人格的读取、版本校验保存、旧本地人格兼容与安全文本展示 |
| `bubble`、`selection`、`formatting`、`export`、`layout` | 悬浮窗、选区引用、正文工具栏与预览、文件导入导出；`layout` 仅服务旧的无 `.workspace-shell` 页面（`--paper-max/--paper-shift` 测量与气泡避让），1.5.1 双栏工作区不再挂载其 resize/observer |
| `reference-import`、`reference-zip`、`references` | 图片/MD/EPUB/ZIP 资料（flomo 导出等）、只读阅读、章节进度、来源与多模态内容 |
| `materials` | 右侧资料/任务视图、执行记录／研究关联／成果对照、成果收录；不在浏览器调度任务 |
| `task-form` | 任务创建／编辑／继续研究表单、周期与预算、明确继承资料；异步表单拥有独立代际 |
| `guide`、`guide-content` | 首次介绍、可跳过的独立练习与本地使用指南；不自行发送模型请求或恢复版本 |
| `protection` | 管理员备份状态、开启开关与恢复指引；调度和磁盘操作只在桥接端执行 |
| `bridge`、`logging`、`errors`、`dom` | HTTP/令牌/图片请求、日志、错误文案、基础 DOM 工具 |
| `alongside-contracts.js` | 服务端与宿主共享的错误码、工具返回/注册表契约；零运行时依赖 |
| `boot` | 会话恢复、本地/数据库冲突选择、编辑器装载与回调接线 |

依赖使用显式 ES module imports；计时器、请求计数、保存/修订 Promise 链归所属模块。
跨模块修改私有绑定须调用所属模块的方法，例如 `clearPendingUserEdit`、
`rememberWorkspaceSnapshot`，不能直接重绑别的模块变量。共享 `state` 仍沿用现有身份模型；`store.js` 在其外加了可订阅代理与合帧通知，
`actions.js` 已收口翻页身份/过渡与对话交换字段。其余旧模块仍可直接赋值，迁移按模块逐步进行。

上述边界由机器门禁固化：`depcruise src --config .dependency-cruiser.cjs`（dependency-cruiser，规则在
`.dependency-cruiser.cjs`）已在 `npm test` 链中——宿主不得 import `src/bn/`（岛与宿主只走
window 契约）、`state`/`dom`/`errors`/`bridge` 零宿主依赖、`logging` 只依赖底座、`boot` 只被
入口引用、浏览器打包不得引入 Node 内置模块、根级 `alongside-*.js` 仅白名单内的 UMD 共享契约
（core/web/context/task-tools/history/page-links/contracts）可被引用。新增例外须改规则并同步本文件。

### 全局相处规则的情感表达

`alongside-core.js` 的 `COMPANION_FOUNDATION` 在事实归属、记忆来源、判断纠错、
未知动机、行动权限等原有规则之外，加入相处底色、分歧中的关心和情感回应。
温度通过具体回应、耐心、分享喜悦、尊重分歧和实际帮助表达；不要求固定安慰开场、
强制亲昵或虚假附和，不覆盖每位陪伴者的自定义人格。`prompts.js` 的操作段与此一致。

修改后需 `build:host`；`node scripts/run-tests.cjs browser/security:identity` 检查真实浏览器发出的请求包含完整基础且位于人格之前，
`test/unit/tasks.test.js` 与 `test/unit/ferment.test.js` 检查后台路径复用基础及身份隔离。
这些检查验证提示词接入，不证明真实模型在所有情境下都能稳定表现出预期温度。
网页刷新后加载新前端；已运行的后台进程需重启才能载入新 core，Windows 安装版需更新包。

聊天与压缩的错误归属由 `model` 按实际请求阶段标记，`errors` 显示对应模型名称。
ChatGPT OAuth 的规范路由为 `/api/openai-oauth/*`，`/api/antigravity/*` 仅作 1.6.1 配置兼容别名；
只有本次调用完成过压缩才在聊天失败时说明“摘要整理已完成”；既有摘要缓存不算本次完成。
`context-summary` 诊断记录压缩模型和 provider，聊天请求日志记录聊天模型和 provider；不记录凭据。
这些提示不改变内容过滤后的隔离、摘要失败时保留原文或停止重试的规则。

这是渐进拆分，不是声称业务依赖已完全单向：保存、修订、聊天之间仍有循环调用。
模块级初始化仅建立自身状态与 DOM 引用，不启动请求或调用另一模块的运行流程。
事件注册集中在各模块的 `bind…()`，入口在模块求值完毕后统一调用，最后才 `startHost()`。
新增依赖时不要在模块顶层读取其他业务模块尚未初始化的状态。

`boot` 在宿主恢复和编辑器异步播种完成时通知 `alongside:ready`；引导同时确认两者就绪后才显示。引导状态按用户存入 `user_guides`，练习笔记的 UID 必须属于当前用户。指南使用可关闭对话框，不另占一个常驻侧栏。

服务端 `alongside-protection.js` 管理管理员路由与定时检查，`alongside-backup-data.js` 在子进程中制作、校验和复制快照；CLI 复用同一校验/隔离恢复实现，不加载桥接或任务调度。具体安全边界见 [数据保护](data-protection.md)。

## 不改变的契约

- 版本化 BlockNote JSON 与既有笔记 SQLite/API 格式不变。陪伴身份新增独立表及接口，不重写笔记或历史。
- 异步操作继续捕获工作区身份与代际；旧写入只提交被冻结的快照，不更新新工作区 UI。
- 编辑选区 `selRange` 仅用于候选入口；点击“聊聊这句”/“说不清这里”后才创建
  待发送的 `state.selection` 与带块 ID 的 `discussionQuote`。发送只消费已确认引用，
  不读取当前编辑选区或重新定位；发送后保留的原文卡片不代表下轮仍会附带引用。
- 编辑器仍动态加载原 `alongside-pm.js`，通过 `window.__alongsidePM` /
  `window.__alongsideBN` 对接。它是生成文件，本轮不拆包或改变加载方式。
- 顶部工具栏只保留高亮与字号，标题、加粗、斜体、下划线和列表统一使用 BlockNote 原生选区工具栏；旧列表命令桥接仍由 `src/bn/list-format.js` 支持。显式 `FormattingToolbarController` 将整个格式栏弹层设为 z-index 44，高于宿主讨论按钮的 40，因此内嵌标题下拉也不会被挡住。回归通过真实重叠后的元素命中与点击验证，不只比较子元素 z-index。格式栏、块类型下拉及斜杠菜单继续共用 `ui-overrides.css` 实底兜底。
- 宿主编译成经典 IIFE，而非浏览器直接加载 ESM，保留 HTTP 与 `file://` 使用方式。
- `styles.css` 按原顺序抽取，保留层叠、媒体查询和主题，不夹带视觉改版。
- 静态服务仅新增两个明确允许的构建产物，不能将整个 `src/` 暴露给浏览器。

## 回归与调试

`node scripts/run-tests.cjs browser/editor:host-modules,editor-adapter` 检查普通发布页面（不启用测试钩子）的启动、静态资源边界、设置、聊天、
编辑保存/刷新、桌面/移动/夜间截图和离线 `file://`。unit 验证 HTML 边界与产物可复现。
完整回归仍使用 `npm test`，原有竞态、停止、工具续轮、历史与 JSON 持久化断言不删减。

旧回归曾直接访问内联脚本的全局变量。`test/_tb.js` 现在在测试页面导航前安装
`__ALONGSIDE_TEST_HOOK__`，模块提供实时 getter；只保留原有故障注入需要的少数 setter。
正式页面没有这些全局变量，也不依赖测试钩子。新验收优先用真实 UI、HTTP 和既有编辑器接口。
单独启动旧回归页面时可以调用 `require('./_tb').hostHarness(page)`，无需伪造登录信息。

隔离桥接 fixture 必须同时复制 `alongside-host.js` 和 `alongside-host.css`。
共读和任务功能还需复制服务端 `alongside-references.js`、`alongside-tasks.js`、`alongside-task-schedule.js`；新增数据表与内容块契约见 [reference-reading.md](reference-reading.md) 和 [planned-tasks.md](planned-tasks.md)，不改变既有笔记 JSON 格式。

阅读记忆还需复制 `alongside-context.js`、`alongside-context-store.js`，隔离回归夹具必须一并带上。后者是服务端存储，不对浏览器静态开放；前者打包进宿主，供前台/任务共用。见 [reading-memory.md](reading-memory.md)。
发布须同时提交 HTML、模块源文件、构建产物及桥接白名单；浏览器刷新后使用新入口。
此拆分目标是可维护性，不宣称编辑器 bundle 体积或首屏性能已优化。

## 管理员入口与引导

单用户版由 `src/host/admin.js` 只负责把设置里的「数据与备份」直接交给 `protection.js`；不再有成员管理对话框或 `admin.css`。`protection.js` 保留备份/迁移页；`guide.js` 的「结束练习」清空练习关联并持久化完成状态，不写入或删除笔记。`node scripts/run-tests.cjs browser/security:admin` 改为验证旧成员令牌不再登录、成员接口移除、备份入口与练习退出。

## 聊天 Markdown

用户消息、模型回复及恢复的历史（含旧主动观察）统一渲染 Markdown；引用卡片、来源按钮、工具活动和收录按钮仍是独立 UI。
支持标题、粗斜体、删除线、列表/只读任务列表、引用、链接、代码块、表格；代码与表格在气泡内横向滚动，使用现有昼夜主题。
`markdown-it` 固定版本并打入宿主，不使用 CDN。关闭原始 HTML，拒绝非白名单 URL 协议，外链隔离 opener；Markdown 图片展示为显式链接，不自动加载远程追踪资源。
`markdown-it-cjk-friendly` 仅修正中文/日文/韩文标点旁 `**` 的 CommonMark 强调判定；原始消息、模型上下文和收录 Markdown 保持不变。
数据库、模型上下文和“加入笔记”保留原始 Markdown，不能从渲染后的 `innerText` 回写。
流式内容每动画帧最多更新一次，完成/停止/报错时取消尚未执行的渲染，避免覆盖消息尾部操作。
`node scripts/run-tests.cjs browser/chat:chat-markdown` 用隔离桥接与真实 Chrome 检查渲染、流式/停止、历史恢复、原文收录、安全和窄屏昼夜显示；不调用真实模型或写生产数据。

## 固定相处基础与自定义人格

`alongside-core.js` 的 `COMPANION_FOUNDATION` 是跨用户、跨笔记的固定系统规则：事实归属、具体纠错、未知动机边界、陪伴分寸、不确定性及行动能力边界。此处不放年龄、性别、昵称、亲昵程度或某段关系的私人约定。

- `prompts.buildSystemPrompt` 每轮加入固定基础，再拼接笔记人格和操作规则；模板、手写人格、空白/重置及旧本地人格都不能从请求中移除它。人格文本按 JSON 字符串传入，并明确低于固定基础。
- `fermentContext`、`createTaskSession.prepare` 共享同一常量。唤醒的人格与长期记忆经当前笔记解析到 `(user, bookshelf_uid)` 读取，不能回退到其他书架或旧账号全局记忆。
- 独立研究任务也加入固定基础，但不继承陪伴者的人格和记忆。旧任务检查点恢复时补上固定规则；它们仍受后台任务自己的工具边界约束。
- 设置界面只编辑个性层；已有自定义文本不做自动迁移或删除。系统提示的优先级表达不等于对模型行为的绝对保证。

验证：`npm run build:host`、`depcruise src --config .dependency-cruiser.cjs`、`node scripts/run-tests.cjs browser/security:identity`、`node --test test/unit/tasks.test.js test/unit/ferment.test.js`。身份回归通过隔离 Chrome 捕获真实请求，检查三种模板、自定义冲突文本、重置及其他用户仍携带固定基础；不使用生产会话或付费模型调用。

发布：前端需加载新构建，后台服务需重新启动才能载入新共享规则；Windows 安装版需要包含新文件的安装包。仅修改源码/构建不代表既有 Windows 进程已更新。

## 账号模型配置与界面偏好

- `model-config` 通过认证的 `GET/POST /api/model-config` 读取/保存 `model_configs` 表；键为服务端解析的 USER，令牌轮换不会改变归属。主模型、兼容接口地址/API Key、思考等级、备选模型以及压缩模型配置一起保存。`provider:'openai-oauth'` 为 Sign in with ChatGPT，旧值 `antigravity` 仍作别名；旧 Gemini 模型 ID 回落到 `gpt-5.5`，应在设置中重新选号。页面只保留掩码配置（Key 为空字符串，另有 `key_set` 标记）；空 Key 提交表示保留旧值，`null` 才清除。数据库保存成功后才生效；`expected_version` 拒绝其他页面的过时覆盖。打开设置重新读取可解决冲突。
- `preferences` 管理 `GET/POST /api/preferences` 与 `user_preferences` 表。主题、字号、专注、审阅开关、EPUB 阅读模式、资料栏开关/宽度、气泡位置/大小/收起状态均按用户保存；布局恢复受当前视口约束。字段补丁串行提交，服务端合并字段，避免不同页面修改不同设置时相互覆盖。保存失败有提示，主题/字号/专注等恢复上次保存值。
- 启动先读取账号设置，再恢复编辑器。未认证不读私有配置；请求跨越身份变化时丢弃结果。旧浏览器配置没有用户身份，只允许主账号在数据库尚无配置时自动迁移；成员账号不会继承旧全局 Key。迁移成功后移除对应 localStorage 键。成员应在自己的设置页保存一次。
- file:// 可继续离线编辑；账号模型与偏好保存需要连接桥接服务。草稿/待发送队列/阅读进度等恢复数据不在本次迁移范围内。
- 名字和语气按 USER + bookshelf_uid 保存；笔记仅用于解析当前书架。与账号级模型/界面偏好不同。
- 完整数据库副本包含模型 Key；应用内数据保护/迁移快照沿用排除凭据的约定，去除主模型和压缩模型 Key，保留其余参数和界面偏好。恢复这类快照后需重新填写 Key。
- `node scripts/run-tests.cjs browser/data:model-config` 使用真实 Chrome、临时数据库和合成 Key，验证登录恢复、清空存储、服务重启、用户隔离、令牌轮换、旧配置迁移、冲突及保存失败。测试不得继续通过写 localStorage 修改已加载配置，应调用测试钩子中的 `saveModelConfig` / `savePreference` 并等待保存完成；预启动 legacy 种子仅用于迁移测试。

### 选区菜单的平台分工

Electron preload 只暴露 `alongsideDesktop.selectionMenu` 标记；主进程右键菜单向宿主 `__alongsideSelectionMenu.capture(x,y)` 请求不含正文的临时 ticket，点击后调用 `run(ticket, action)`。宿主验证笔记、页、文档版本与选区后复用引用和只读讨论逻辑；普通输入框、只读回复、资料子窗口不提供正文讨论入口。

`src/selection-platform.js` 统一手机窄屏或主触屏判断。移动端不挂载 BlockNote FormattingToolbarController，并隐藏宿主选区讨论浮层，保留系统选择菜单；横竖屏/窗口变化会更新，返回桌面视口可恢复格式栏，不重建笔记文档。桌面浏览器仍保留原有讨论按钮；Electron 将其收进原生右键菜单。

### 整轮撤回与上下文代际

`turn-controls.js` 负责确认、撤回/恢复按钮及跨窗口刷新；`sessions.js` 通过 messages 的 display 模式显示撤回占位，不重放原文。`context_turn_controls` 分开保存手动撤回和服务拦截，原有 `context_excluded_turns` 是所有排除原因的联合索引。状态变更使用每轮 version CAS，在事务内重置 context_views、增加 context_archive_epochs、标记旧 context_archives 为 revoked；原始消息及归档本体保留，旧 handle 即使恢复后也不能被工具读回。

前端各次模型/压缩请求校验对话 epoch，view/archive 写入校验 epoch 与 CAS；跨窗口生成租约、后台任务及发酵运行时拒绝撤回/恢复，避免在途上下文混用。聊天读史、陪伴历史/搜索、修订的对话关联、任务唤醒和发酵均过滤排除索引；不回滚正文、任务、长期记忆等已完成的结果。渲染刷新要校验账号、笔记与生成状态，不能覆盖新生成中的聊天。

## 页级双向链接

`alongside-page-links.js` 是新增浏览器根级共享契约白名单：负责固定 fragment href 的生成/校验和 Markdown 出链解析。`alongside-links-store.js` 注册 targets/graph 接口，使用认证用户名筛选 notes 首页与 note_pages，候选全文解析避免 excerpt 截断遗漏。查询按 note_uid/page_id 区分出入链，旧标题仅唯一匹配到首页；目标已删或同名返回显式状态，不猜测替代目标。不增加链接表，原始链接以标准 link inline 和 Markdown 保存在页面正文里。

书架只是链接选择与展示的父级，不是稳定目标身份的一部分。targets/graph 返回目标页当前 `bookshelf_uid/bookshelf_title/agent_name`；选择器支持当前笔记、当前书架（排除当前笔记）与全部书架，并按书架分组，搜索也匹配书架名和角色名。页尾出入链显示“书架 / 笔记 · 页码 · 页面”。笔记移动到其他书架后，fragment `#alongside/NOTE_UID/PAGE_ID` 与历史正文不变，解析和展示使用新归属；这比把 bookshelf_uid 写进链接更适合整理书架。无书架表的旧测试夹具仍返回空书架元数据并保留 `scope=same/other` 兼容语义。

`backlinks.js` 管理右键入口、页面选择器和页尾引用；`electron/context-menu.js` 接收不含正文的短期 ticket，并保留原生复制粘贴与两项选区讨论。浏览器桌面提供右键菜单，手机页尾提供入口，不增加工具栏。插入快照检查账号、工作区/页面、文档对象与忙碌状态；BlockNote 岛通过 pmCaptureLinkSelection/pmInsertPageLink 插入标准link mark，单次事务保留选中文字已有样式。同笔记跳转沿用 turnNotePage，跨笔记 toolLoadNote 可带 pageId，并保留旧保存失败不切换/异步导航身份约束。

### 页转移到接收笔记

`move_pages_to_note` 是多页结构迁移的唯一工具：模型先用 `read_page` 取得源附加页 ID；目标为已有笔记时再用 `read_bookshelf` 确认同书架 `note_uid`，目标为新笔记时传 `target_title`。服务端 `/api/note-pages/move-to-note` 在一个 SQLite 事务内完成源页删除与重排、目标页插入、双方修订账本和版本更新。新建目标时第一张选定页成为目标首页，其余页按顺序追加；已有目标始终追加到末尾并要求 `target_expected_version` CAS。跨书架、目标等于源、选择 `page-1`、目标过期或中途失败都会整体拒绝/回滚。前端复用提案条，用户点“应用”后才执行。

## 夜读原生控件与弹层

宿主在根和 body 上维护 `color-scheme`，并让 `dialog/input/select/textarea` 继承；夜读时 Chrome 的原生下拉、日期/时间弹出和表单自动填充使用暗色。所有 `select option` 显式使用 `--paper/--ink`，书架切换/移动、页跳转、设置、任务、资料阅读器和代码块语言选项共用该契约。令牌输入弹窗、通用输入/确认框、来路、写作约定、资料任务表单和链接选择器使用主题变量；BlockNote portal 菜单把 `--bn-colors-*` 映射到 `--paper/--ink/--line`，块类型、斜杠菜单、六点菜单和颜色子菜单在夜读下为暗底浅字。PDF 页面与 EPUB 内容的白色属于资料本体，不改成应用背景。

## 桥接端数据库结构

所有 `CREATE TABLE` / `ALTER TABLE` 语句物理集中在 `alongside-db-schema.js`。它按功能分组（`core`、`bookshelves`、`context`、`embed`、`ferment`、`pages`、`proposals`、`references`、`skills`、`tasks` 等）导出 `ensureSchema(db, groups)`：建表用 `IF NOT EXISTS`，加列先用 schema probe 判重，因此对任意旧库和独立测试夹具都幂等。`openBridgeDatabase` 启动时一次安装全部分组；单独安装某个模块（测试或工具脚本）只安装自己的分组，避免给简化夹具添加无关列。

数据迁移、回填、去重和触发器仍留在所属模块。少数索引必须跟在迁移之后建立（`idx_notes_uid` 在重复 UID 收敛后、`note_reference_shelf_owner` 在旧引用合并后），这些语句与迁移代码同处，避免启动顺序回归。FTS5 虚表与触发器因依赖可选扩展，仍由 `alongside-search-index.js` / `alongside-references.js` 的 `try/catch` 路径维护。

新增功能表时：在 `alongside-db-schema.js` 的对应分组添加建表/加列语句，更新 `test/unit/schema-consolidation.test.js` 的表清单。该测试同时禁止 13 个功能模块重新出现 `CREATE TABLE` / `ALTER TABLE`。
