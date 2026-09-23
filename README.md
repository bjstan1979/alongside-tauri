# 并肩 · Alongside

你慢慢写，我陪你一起想。

从还说不清的念头，到有自己声音的作品。一路的对话、推敲与改变，都有来路。

并肩是一个本地部署的 AI 陪伴笔记工作区：你掌握作品的方向，AI 陪你讨论与推敲；值得留下的回应由你收进正文，「来路」见证作品怎样一步步成形。正文使用 BlockNote 编辑器，对话住在可自由拖动、缩放、收起的悬浮气泡里，不强制停靠。

它目前是自部署应用，不是云端托管服务。笔记可在未连接模型时编辑；AI、网络搜索与后台任务各有外部服务依赖。成员通过独立访问令牌使用各自的数据空间，不是多人实时共编同一篇笔记。

## 能做什么

### 写作与陪伴

- **正文编辑**：标题、富文本、有序／无序列表、待办、表格、引用、图片与导图；支持选区格式栏、专注模式、主题切换及 Markdown 导入／导出。Markdown 不承载全部编辑器属性，不等于完整备份。
- **边写边聊**：聊天支持 Markdown 标题、列表、表格、代码和链接；发送按钮在生成时变为停止按钮。停止保留已输出文字，阻止尚未开始的工具与续轮；已经完成的修改不会自动撤销。
- **明确引用再讨论**：选中文字后点击「聊聊这句」或「说不清这里」，才把原文加入聊天。普通选中、复制、剪切不会自动附带引用。点击引用可以回到原段落；已发送的引用不会自动重复附带到下一条消息。
- **自主收录**：回复下方只有一个收录图标，悬停提示「加入笔记」。点击才将回复追加到文末，按用户编辑记录，可撤销，并保留原消息关联；不会插入不确定的光标位置。
- **约定与记忆**：「这篇的约定」记录此刻想写点什么、写这篇笔记的意图、需要助手做什么。可选择六种陪伴方式或自填；当前明确请求优先。个人长期记忆独立存储，不自动从聊天猜测约定。
- **辅助修改**：AI 可读取当前正文、按块定位修改和调整标题；审阅模式下的正文修改以提案呈现，可应用或撤销。Ctrl+点击正文块可设置两个锚点，再点取消，便于指定讨论或改写范围。
- **笔记链接**：支持 `[[笔记标题]]` 与反向链接；笔记身份由稳定 UID 标识，而非标题。

对话窗口不使用头像，收起后是简洁的对话图标，仍可自由拖动、缩放。设置 → 名字与语气可独立填写名字：留空时标题栏只显示左对齐的“陪你写…”，填写后名字显示在它前面。名字与语气随当前用户保存，改名不重写历史；恢复默认语气将名字设为“并肩”，描述不包含名字。旧人格原样保留，仅采纳不与本篇意图、当前要求和工具边界冲突的语气偏好。

陪伴方式统一放在「我需要 XX 做什么」中：先听我说、陪我理清思路、给我不同的视角、帮我质疑和推敲、和我一起读资料、帮我修改文字。每种方式有具体回应边界，也可直接填写自己的需要。原来的安静／陪伴／活跃已撤下；编辑、停顿、打开页面或保存约定不触发自动评论。选择修改方式不代表立即授权改正文。见 [意图与陪伴方式](docs/companion-modes.md)。

「说不清这里」是本轮只读讨论：可以读正文与相关资料，不能改笔记、切换笔记或写记忆；不把所有普通对话都限制为只读。

### 一边读，一边讨论，一边记笔记

通过输入框旁的附件按钮上传图片、Markdown 或未加密 EPUB，也可将文件拖入气泡、将图片粘贴到输入框。

上传本身不触发模型、不覆盖正文。发送后，AI 才能按需读取这篇笔记中已分享的资料：书籍按章节和段落读取，不把整本书直接塞进上下文；图片通过真正的多模态内容块传给支持视觉的模型，不只是发送文件名。

讨论轮次或输入压力达到阈值后，会自动整理成可回查的阅读记忆，保留近期讨论、当前问题与引用；原书、完整聊天与笔记不删。前台聊天和后台任务使用同一套预算算法，AI 可通过 `read_context` 分页回查压缩前的记录。摘要有损、会增加模型调用，不是精确 token 计量，也不是自动探测模型上限；精确引用仍需回查原文。存档有容量上限，达到上限会报错，不自动删除证据。见 [阅读记忆与边界](docs/reading-memory.md)。

点击资料卡片或顶栏资料按钮打开右侧「资料与任务」；用「聊聊这段」明确引用，阅读位置自动保存。收录相关回复时保留笔记来源链接，方便回到原文。侧栏可收起、调整宽度，正文随之协调布局；聊天气泡仍可自由移动，不停靠。

目前支持 PNG／JPEG／WebP／GIF、MD／Markdown 和无 DRM EPUB；图片与 MD 单文件最多 4 MB，EPUB 上传最多 20 MB，每用户资料总量最多 256 MB（计入原文件与解析内容）。在浏览网页的同一个 Windows Chrome 安装可选的[当前页连接组件](docs/browser-companion.md)后，还能把已登录网页当前可读的文字从置顶对话窗预览并保存为带来源网址的资料，不自动发给模型。EPUB 提供文字阅读，不复刻原书排版、内嵌插图或音视频；不提供 PDF 导入或复杂书库。内部来源链接需要原应用与相应访问权限，不是公开分享链接。解析限制和移除行为见 [共读说明](docs/reference-reading.md)。

### 预先安排的任务

从「这篇的约定」进入任务列表，也可直接打开右侧「资料与任务 → 任务」。填写任务、勾选允许读取的资料，选择 Google 模型与思考等级，可先保存、立即执行、指定时间或按时区每天／每周执行。支持编辑、暂停／恢复、停止和归档；每次执行各自留有记录，错过时可跳过、补一次或等待确认。

后台开始时固定已同步的笔记、约定、人格与指定资料，独立查资料或写报告，不修改正文、不写入聊天。完成后成果进入侧栏资料列表，可阅读、引用讨论、下载 Markdown，或点击无文字收录按钮追加到笔记文末并保留来源。「继续研究」新建关联任务并明确继承资料，不覆盖旧报告；周期成果可展开与上次的文字对照。

**关闭网页不影响后台任务，但运行服务的电脑、桥接服务与网络必须在线；使用 WSL 部署时，WSL 也须保持运行。** 仅使用桥接端 Google OAuth，不读取浏览器里的兼容接口密钥。任务持久保存进度；重启后安全阶段可继续，模型／搜索结果不确定时先等确认，用户停止的任务不会自动恢复。可设置累计时限与请求上限（最多10分钟、9轮模型请求、16次工具调用）；重试计入上限，这不是精确费用预算。完整边界见 [后台任务](docs/planned-tasks.md)。

### 来路：版本、差异与当时的讨论

顶栏「来路」可以阅读某次修改后的版本，并查看行内差异：删去的文字保留并划线，新增文字着色。记录区分用户、AI 与系统修改，并展示有关联的请求和回复。

「查看前后讨论」展开上下文，再点「收起前后讨论」回到当时的对话，无需重新选择记录。浏览历史不会改正文；恢复需要单独确认，保留恢复前内容并新增修订记录。AI 也可通过只读 `note_history` 查询来路，但它拿到的讨论摘要与界面完整讨论视图不同。见 [历史浏览与恢复](docs/history-browser.md)。

### 导图与生图

导图由项目统一呈现：暖白底、深色中心、低饱和分支、中文换行与夜间适配；保留源码编辑、放射／树形布局、分栏与放大，模型负责结构和内容。见 [导图主题](docs/diagram-theme.md)。

生图使用 Google Antigravity OAuth，固定调用 `gemini-3.1-flash-image`，逐张生成并插入笔记，不再依赖 mmx CLI，也不自动把长提示词写成图注。需要账号实际提供该模型；聊天可以使用另一家兼容接口。

## 快速开始

需要 Node.js **≥ 22.16**（使用内置 SQLite 在线备份）和 npm。进入仓库目录后：

```bash
npm ci
npm start
```

打开 `http://localhost:8787/alongside-notes.html`。未配置 `ALONGSIDE_TOKEN` 且没有已有令牌文件时，服务生成主访问令牌并保存到项目的 `.alongside-token`；启动时会打印当前主令牌，请保护终端与服务日志。页面提示时粘贴，浏览器会记住它。`ALONGSIDE_TOKEN` 优先于文件，环境变量中的令牌不会自动写回该文件。

主令牌就是管理员凭据，不是模型 API Key，也不是 Google 登录。不要提交进 Git 或发给普通成员；需要多人使用时，从设置 → 管理员入口创建独立成员令牌，私下交给对方。

### 第一次使用与退出练习

首次进入空工作区会看到简短介绍，可直接开始写作，或创建独立练习笔记，走一遍「写两句 → 只读讨论 → 收录回应 → 查看来路」。已有笔记或本地草稿的用户不会被强制打断。设置 → **使用指南** 随时可打开。

练习每一步都有 **结束练习**，切到其他笔记后也可结束：保留写下的笔记，保存完成状态后，刷新不再自动出现。保存失败会提示并保留引导，可重试；结束不会取消已经发出的模型请求。「×」只是暂时收起，可从指南继续。结束后主动重进「第一篇练习」会新建一次练习，不覆盖旧笔记。详见 [第一篇笔记](docs/first-note.md)。

### 地址、HTTPS 与后台服务

默认监听 `0.0.0.0:8787`，允许局域网访问。只在本机使用时建议：

```bash
ALONGSIDE_HOST=127.0.0.1 npm start
```

局域网访问地址为 `http://<宿主机局域网IP>:8787/alongside-notes.html`。如页面与 API 分属不同 Origin，可用逗号分隔的 `ALONGSIDE_ALLOWED_ORIGINS` 配置精确白名单。不要将默认 HTTP 服务直接暴露到公网；不可信网络应使用可信 HTTPS 或安全隧道。

支持原生自签名 HTTPS：运行 `node scripts/create-local-tls.js <访问IP或域名>`，配置 `ALONGSIDE_TLS_KEY`、`ALONGSIDE_TLS_CERT` 后默认新增 HTTPS `8443` 端口。私钥仅留本机，浏览器需要核对并信任证书。HTTP 暂时保留用于迁移；确认草稿同步、在 HTTPS 重新填写浏览器模型设置后，可用 `ALONGSIDE_HTTP_DISABLED=1` 关闭明文入口。生成、systemd 配置、续期及迁移边界见 [HTTPS 部署](docs/https.md)。

`npm start` 不会自动安装 systemd 服务。若已配置 `alongside` 用户服务，日常仍用 `systemctl --user restart alongside` 重启，用 `systemctl --user status alongside` 查看状态；修改 unit 或 drop-in 后先执行 `systemctl --user daemon-reload`。WSL 本机访问可使用 `localhost`；另一台设备需要实际可达的宿主机地址、端口转发／防火墙与匹配证书，不能仅凭服务正在监听就认定局域网可访问。

仓库保留页面所需的构建产物，修改源码后用 `npm run build` 重建。直接打开 `alongside-notes.html` 可用于本地编辑与草稿，但完整功能以 HTTP 桥接模式为准：数据库同步、来路、资料共读、Google OAuth 等依赖桥接；外部模型直连还受提供方 CORS 限制。

聊天的网络搜索与网页提取、后台任务的网络搜索依赖外部 AnySearch：桥接通过 `python3` 调用当前系统用户目录下的 `.agents/skills/anysearch/scripts/anysearch_cli.py`。需另外安装并配置 AnySearch 及其提供方；`npm ci` 不会安装它，缺少时相应工具不可用。后台任务的网页正文读取使用独立的公开地址校验和有界 HTTP 读取器。

仓库默认是 HTTP、自动备份关闭；HTTPS、NAS 路径、备份开关与用户服务均是各部署实例的配置，不能把已有实例的设置当成新安装默认值。

## 配置模型

右上角「设置」→「模型参数」。未连接模型时仍可编辑笔记，聊天会提示配置，不会模拟模型回复。

### Google Antigravity OAuth

1. 选择 Google Antigravity OAuth，点击登录并打开授权页面。
2. 完成 Google 授权；若回调无法自动完成，可在设置中粘贴完整回调 URL。该 URL 含敏感授权信息，不要分享。
3. 从账号返回的模型目录选择聊天模型，设置思考等级，保存模型参数。

回调监听 `127.0.0.1:51121`；跨设备登录或端口占用时使用手动回调流程。并肩使用自己的凭据文件，不读取 Pi 的凭据，也不要求 Pi 进程运行。

这是参考 Pi Antigravity 适配的非官方 Google 接入方式，并非 Gemini API Key 接入；可用模型、额度和服务可用性取决于账号及上游。完整流程、凭据位置、退出登录与生图边界见 [Google OAuth 说明](docs/antigravity.md)。

### OpenAI 兼容接口

| 字段 | 填写方式 |
|---|---|
| 接口地址 | 提供方的 API 基础地址；应用在其后追加 `/chat/completions` |
| API Key | 对应提供方的密钥 |
| 模型 | 提供方实际支持的模型 ID |
| 思考等级 | 默认／低／中／高；不支持该参数时选择默认 |

兼容接口由浏览器直接请求，需支持相应 CORS、流式响应和工具调用；讨论图片还需要模型支持多模态输入。API Key 保存在本浏览器 localStorage，请求时通过 Authorization 发给你配置的提供方，**不是“不上传”**。

非默认思考等级向兼容接口发送 `reasoning_effort`；Google 接入按账号目录解析同模型系列的等级变体，不虚构可用型号。该设置不改变人格、参与模式或固定生图模型。切换提供方会保留原兼容接口配置。

## Agent 工具

前台聊天工具的定义与执行器位于 [src/host/tools.js](src/host/tools.js)，当前清单如下。实际可调用集合受本轮权限限制，例如只读讨论仅开放相关读取工具；后台任务使用独立的只读工具集合，不开放正文修改工具。

| 工具 | 用途 |
|---|---|
| `read_workspace` | 读取当前工作区与块 ID，修改前获取现状 |
| `read_context` | 按 `ctx-…` 编号分页回查压缩前的阅读与讨论记录，不代表当前正文 |
| `note_history` | 查询修订列表、详情或某个块的修改轨迹 |
| `read_note` | 读取其他笔记，不切换当前工作区 |
| `search_notes` | 搜索笔记 |
| `read_reference` | 读取当前笔记已分享的图片或分页文本资料 |
| `save_current_page` | 在置顶对话窗中预览、确认并保存当前浏览器标签页的可读文字 |
| `search_references` | 在当前笔记已分享的 MD／EPUB／网页快照中检索片段 |
| `set_title` | 修改当前笔记标题 |
| `edit_workspace` | 按块 ID 插入、替换、局部改字、删除、移动或重写正文，共 11 种操作 |
| `new_note` | 保存当前笔记并新建笔记 |
| `load_note` | 打开已有笔记并切换工作区 |
| `save_note` | 保存当前笔记 |
| `insert_image` | 经桥接生成图片并插入正文 |
| `web_search` | 通过 AnySearch 搜索网络 |
| `web_extract` | 提取网页正文 |
| `update_note_agreement` | 更新当前笔记的写作约定 |
| `update_memory` | 更新跨会话长期记忆 |

`note_history` 本身不能恢复版本；工具返回的关联讨论会截断，不等于 UI 中可展开的完整消息。工具结果是模型判断是否完成操作的依据，模型回复并非独立的成功凭证。

## 保存、隐私与备份

- **结构化存储**：编辑器文档与保存后的版本化 BlockNote JSON 是结构权威；Markdown／HTML 用于阅读、搜索、模型上下文和导出。旧笔记在正常保存时逐篇升级，旧修订仍可阅读。见 [持久化契约](docs/structured-persistence.md)。
- **保存状态分开显示**：本地草稿已保存，不等于数据库已同步。界面分别显示同步中、成功、失败或冲突；失败可重试，版本冲突需要选择，不静默覆盖。
- **本地数据**：浏览器 localStorage 保存草稿、模型参数与部分偏好；桥接的 `alongside.db` 保存笔记、修订、对话、约定、名字与人格、长期记忆、共读资料、阅读记忆及回查存档、后台任务、执行记录、报告、成员凭据和引导状态。不同用户的数据按身份隔离；HTTPS／HTTP、不同主机名及端口的浏览器存储不互通。
- **模型数据边界**：本地部署不代表 AI 离线运行。使用 AI 时，相关正文、引用、对话、约定／记忆和读取的资料会作为上下文发送给所选提供方；搜索词、待提取 URL 也会交给搜索服务。编辑和停顿不再触发后台观察请求；明确安排的后台任务仍会调用模型。
- **凭据**：兼容接口 Key 在浏览器本地；Google OAuth 凭据在桥接端 `.alongside-antigravity.json`，不把 Google access／refresh token 下发浏览器。访问令牌、凭据、数据库等运行数据不应提交 Git。
- **公开图片与私有资料不同**：生成图片在 `images/`，通过不鉴权的 `/images/` 提供；上传作为参考资料的图片存入 SQLite，受资料 API 鉴权保护。不要把私密原图放入公开图片目录。
- **展示安全**：聊天原始 HTML 不执行，链接使用协议白名单；Markdown 远程图片显示为可点击链接，不自动加载。静态服务只公开白名单资源，不公开源码、数据库、令牌或 `.git`。这些防护不等于对恶意模型输出或公网部署的绝对安全保证。

备份应同时考虑代码、SQLite、`images/`、桥接／OAuth 配置和实际使用的服务配置。不要在 WAL 写入期间只复制单个 `alongside.db`：使用 SQLite 一致性备份，或停服务后制作完整目录快照，再验证数据库完整性与归档校验和。

### 管理员入口与成员

设置 → **管理员入口**仅向持有主令牌的用户显示，分为「创建和管理成员令牌」与「数据与备份」。普通成员看不到入口，后端也拒绝其管理请求；Google 授权或人格名字不会改变权限。

成员名使用 1–32 位字母、数字、下划线或短横线，不能使用 `owner`，不允许大小写重复，暂不支持改名。令牌默认遮挡，需主动查看或复制；重置、停用、重新启用都需确认，保留成员的笔记和对话。重置／重新启用生成新令牌，旧令牌无法发起新请求。关闭成员页会清空临时显示，但不会清理已复制的剪贴板。

**停用令牌不是停止任务**：已接受的请求和安排的后台任务不会因此取消。需要停止任务时应先在相应成员的任务安排中处理。详见 [成员与管理员](docs/member-access.md)。

### 自动数据快照与完整备份

管理员入口 → **数据与备份**可开启自动数据快照、立即备份、查看本机/NAS 分别的状态和恢复指引。开启后每小时检查变化、每天同步已配置的 NAS，服务恢复后补检查一次。快照校验 SQLite 完整性和每个文件的 SHA-256，包含整库与 `images/`，但删除快照中的成员访问令牌，不收集 OAuth、TLS、浏览器草稿或模型设置。它不是代码/运行环境的完整 tarball，也未加密。默认未开启；部署配置、保留策略与隔离恢复命令见 [数据保护与恢复](docs/data-protection.md)。

本机保留最近 24 份；NAS 保留最近 7 份及 4 个有快照周的代表副本。内容未变化时沿用已校验副本；NAS 需配置且正确挂载，其失败不等于本机备份失败。备份依赖服务运行，不能唤醒已关机或休眠的电脑。

恢复需先用 `scripts/backup-data.js` 校验，再准备全新的隔离目录，不提供网页一键覆盖当前数据库。准备后的恢复副本暂停任务，成员令牌需按原成员名重新发放；核对并备份现状后才能停服务、替换数据。

项目 tarball **不包含浏览器未同步草稿、浏览器模型设置和系统 Node／浏览器安装**。含凭据的完整包属于敏感备份，应限制访问，必要时加密；Git 推送和 Markdown 导出都不能替代完整数据备份。恢复时先在独立目录校验，避免直接覆盖运行中的项目。

## 源码与构建

| 路径 | 职责 |
|---|---|
| `alongside-notes.html` | 页面结构 |
| `src/host/`、`src/entry-host.js` | 聊天、设置、资料、来路、保存与宿主样式 |
| `src/bn/`、`src/entry-pm.js` | BlockNote 编辑器岛、块协议与编辑适配 |
| `src/entry-md.js`、`src/bn/md-import.js` | Markdown 导入解析 |
| `alongside-core.js` | 浏览器与桥接共用的文档格式和异步身份逻辑 |
| `alongside-bridge.js` | HTTP、鉴权、SQLite、搜索与运行接口 |
| `alongside-antigravity.js` | Google OAuth、聊天与图片适配 |
| `alongside-references.js` | 私有参考资料存储与接口 |
| `alongside-tasks.js` | 持久任务队列、错过策略、执行预算、受限只读执行与成果 |
| `alongside-task-schedule.js` | 时区与周期安排校验、夏令时处理、下次执行时间计算 |
| `alongside-context.js`、`alongside-context-store.js` | 共用上下文预算、阅读记忆、用户/笔记/会话隔离的回查存档 |
| `alongside-protection.js`、`alongside-backup-data.js` | 管理员备份接口、引导状态、快照校验与隔离恢复 |
| `src/host/admin.js`、`src/host/guide.js`、`src/host/protection.js` | 管理员与成员页、使用指南与练习、备份界面 |
| `scripts/backup-data.js`、`scripts/create-local-tls.js` | 数据快照／恢复 CLI 与自签名证书生成 |
| `alongside-host.js/css`、`alongside-pm.js/css`、`alongside-md.js` | 提交到仓库的发布产物，不手工修改 |
| `vendor/`、`bn-assets/` | 本地依赖与编辑器字体 |
| `test/`、`docs/regression-*.js` | 单元测试与隔离回归 |

React 只负责编辑器岛，宿主通过 `window.__alongsidePM`／`window.__alongsideBN` 契约交互。宿主已按职责拆分；大 bundle 是构建结果，不应重新把业务逻辑堆回 HTML。启动顺序、模块边界和聊天渲染契约见 [宿主模块说明](docs/host-modules.md)。

```bash
npm run build          # 重建编辑器、Markdown 解析器、宿主及样式
npm run build:host     # 仅重建宿主
npm run build:pm       # 仅重建编辑器
npm run build:md       # 仅重建 Markdown 导入解析器
```

修改前端后需重建并刷新浏览器；修改桥接代码后需重启桥接。涉及数据迁移的发布先做一致性备份。依赖精确锁定，升级遵循 [升级策略](docs/upgrade-policy.md)。

## 验证与维护

```bash
npm run test:unit          # Node 单元测试
npm run test:formatting    # 列表按钮、选区与不透明格式栏
npm run test:chat-markdown # 聊天富文本、流式与安全边界
npm run test:references    # 图片/MD/EPUB 共读与来源
npm run test:tasks         # 后台执行、定时/停止/重启边界、成果与侧栏
npm run test:context       # 阅读记忆、刷新复用、原文回查与停止/切换隔离
npm run test:history-ui    # 历史阅读、讨论展开/收起、恢复
npm run test:persistence   # JSON 持久化、冲突与异步身份
npm run test:antigravity   # OAuth、模型与生图适配
npm run test:host          # 发布产物、启动、保存刷新与离线降级
npm run test:https         # 自签名 TLS、鉴权、浏览器保存与流式模型链路
npm run test:protection    # 首次引导、独立练习、备份与隔离恢复
npm run test:admin         # 成员迁移/权限/令牌管理、练习提前结束与保留笔记
npm test                   # 构建、单元测试及全部已注册回归
```

完整命令表以 [package.json](package.json) 为准，不在 README 固定测试数量。浏览器回归主要使用隔离桥接、临时数据库和受控模型服务，不能把模拟上游通过等同于真实账号／模型可用。

当前浏览器测试同时依赖 Playwright Firefox 和系统 Google Chrome：Firefox 可用 `npx playwright install --with-deps firefox` 安装，多项脚本固定读取 `/usr/bin/google-chrome`，运行前需准备该路径下的 Chrome。单装 Playwright Chromium 不能替代这项要求；HTTPS 回归还需要 OpenSSL。

可用 `git config core.hooksPath scripts/githooks` 启用提交前构建与单元测试。[CI 配置](.github/workflows/ci.yml) 在 push／PR 时执行 `npm test`，显式安装 Firefox，Chrome 则依赖 runner 预装的 `/usr/bin/google-chrome`；配置存在不代表每次远端运行已通过。本地完整测试也需上述浏览器环境，不承诺任意系统开箱即跑。真实模型手动验收素材、隔离要求与临时文件约定见 [维护索引](docs/README.md)，不要直接针对日常笔记库运行历史测试脚本。

## 文档入口

- 上手与管理：[第一篇笔记／结束练习](docs/first-note.md)、[成员与管理员](docs/member-access.md)、[数据保护与恢复](docs/data-protection.md)、[HTTPS 部署](docs/https.md)。
- 使用与功能：[Google OAuth](docs/antigravity.md)、[资料共读](docs/reference-reading.md)、[后台任务](docs/planned-tasks.md)、[阅读记忆](docs/reading-memory.md)、[来路](docs/history-browser.md)、[参与模式](docs/companion-modes.md)、[导图](docs/diagram-theme.md)。
- 架构与维护：[宿主模块](docs/host-modules.md)、[结构化持久化](docs/structured-persistence.md)、[编辑架构](docs/workspace-edit-architecture.md)、[上下文完整性](docs/context-integrity.md)、[依赖升级](docs/upgrade-policy.md)。
- 设计与历史：[产品方向](docs/product-direction.md)、[设计决策](docs/design-decisions.md)、[修订账本设计](docs/note-lifecycle-design.md)。审计、迁移和验收记录在 [docs 索引](docs/README.md)，反映各自编写时的状态，不代替当前源码和测试。
