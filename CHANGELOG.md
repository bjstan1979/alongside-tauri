# 更新日志（CHANGELOG）

格式参考 Keep a Changelog；版本号语义化。条目按用户可感知的变化组织，
工程细节见对应 git 提交与 docs/。

## [1.6.9] — 2026-11-07

### 修复

- **ChatGPT OAuth 模型的「关闭思考」从未生效**：1.6.7 加的 `reasoning_effort:'none'
  在 OAuth 路径上会直接抛「无效的思考等级」，随后又读错字段（`effortMap.off`
  而目录里是独立的 `off`），所以选了也没用。现在按目录的 `thinkingLevelMap.off` 判定：
  - `gpt-6-luna`、`gpt-6-sol`、`gpt-6.1-terra`、`gpt-5.5`、`gpt-5.6-luna` 等
    （`off: "none"`）**支持**关闭，发 `reasoning:{effort:'none'}`
  - `gpt-6.1-sol`、`gpt-5.5-pro`、`gpt-5-pro`、`o1/o3` 系列（`off: null`）
    **不支持**，现在明确报「当前模型不支持关闭思考」，不再静默忽略
  - 非推理模型（`gpt-4o` 等）本来就不思考：当作既成事实，不报错也不发字段
- 目录与 `/api/openai-oauth/models` 新增 `can_disable_thinking`，设置界面据此**禁用**
  不支持该选项的模型，避免选了才失败。
- 回答具体问题：**`gpt-6-luna` 支持关闭思考**（`off: "none"`）；不支持的是
  `gpt-6.1-sol` / `gpt-5.5-pro` 这类 `off: null` 的型号。

### 验证边界

- 单测覆盖：支持关闭的型号发出 `effort:'none'`、不支持的型号明确报错、
  非推理型号不报错也不发字段、`can_disable_thinking` 与目录一致。
- `node --test test/unit/*.test.js` 599 项全通过；`browser/chat:compression-picker`、
  `browser/data` 通过；eslint 0 error。界面实测：`gpt-5.5` 可关闭、
  `gpt-5.5-pro` 该选项被禁用。
- 未验证：真实 ChatGPT 账号对 `effort:'none'` 的实际行为（需你的账号）。

## [1.6.8] — 2026-11-07

### 修复

- **22/24 段成功后整轮作废、白付 token**：压缩模型按段整理，旧实现只要有一段最终失败就
  `throw`，于是前面已经成功的摘要全部丢弃、`context_archives` 一条都不写——用户付了 22 次
  调用却零进度，重试还要再付一遍。现在 segments 模式下单段失败改为写一条占位记忆并继续
  （原文仍可 `read_context` 回查），其余段照常归档。实测「24 段中最后 2 段失败」的场景：
  22 段摘要全部保留、压缩推进到 950 条。
- **摘要长度上限 8000 字过紧**：单个 100k 字符的原文分片，模型按要求分项整理时写
  7000–8000 字很常见，且 `finish_reason` 仍是 `stop`（不是截断）。旧代码把这种「已经写完」
  的结果判成长度失败，重试又要求 1800 字，必然再次超限。上限放宽到 20000 字
  （估算 18000），只拦真正异常的冗长输出。
- 顺带确认：这次 `reason:"too_long"` 的两条诊断都是 `finish_reason:"stop"`、
  `content_chars` 7000 与 7647——即模型正常写完却被判失败，不是输出被截断。

### 验证边界

- 新增单测：一段超长不得丢弃先前已完成的摘要（断言保留段数与归档次数）；
  长度上限调整后原有「持久失败」用例改为验证占位记忆而非整轮抛出。
- `node --test test/unit/*.test.js` 598 项全通过；`integration`、`browser/chat` 通过；
  eslint 0 error。
- 未验证：真实账号下把这段 4481 条会话一次跑完 24 段的全流程（需你的账号与额度）。

## [1.6.7] — 2026-11-07

### 修复

- **压缩模型无法真正关闭思考**：界面只有「默认 · 跟随模型 / 低 / 中 / 高」，而对推理型
  模型（如 `deepseek-flash`）**「默认」就是开着思考**。本机实测同一条摘要请求：
  不传 `reasoning_effort` → 2842ms、正文 174 字、**思考 394 字**；
  显式关闭 → 1374ms、思考 0 字。也就是说旧界面的「默认」既不更快，也照样挤占
  `max_tokens`（此前 `finish_reason=length` 的根因就在这里）。
  现在「压缩时的思考等级」新增「**关闭思考 · 只输出摘要**」：客户端发
  `reasoning_effort:'none'`，桥接对 DeepSeek 另发 `thinking:{type:'disabled'}`，
  其它兼容接口用 `reasoning_effort:'none'`。主模型的思考等级不受影响，仍只有
  默认/低/中/高。
- 「关闭思考」选项不再被模型能力列表禁用：它表示「不思考」，与具体模型的
  `thinking_efforts` 无关，之前会被 `syncThinkingChoices` 误禁。

### 验证边界

- 本机对 DeepSeek 实测四种形态：不传（思考 394 字）、`low`（494）、
  `none`（0，1373ms）、`thinking:{type:'disabled'}`（0，974ms）。
- 新增单测：默认不得发送 effort、`none` 必须真的关闭、`low` 仍按设置发送；
  浏览器回归覆盖「关闭思考」选项存在、可保存、刷新后仍为 `none`。
- `node --test test/unit/*.test.js` 597 项全通过；`browser/chat`、`browser/data` 通过；
  eslint 0 error，静态门禁通过。

## [1.6.6] — 2026-11-07

### 修复

- **压缩模型失败只显示「整理失败（HTTP 502）」、无从判断原因**：桥接把上游的
  400/422/500/503 等一律映射成 502，诊断里也只留映射后的码。现在
  `providerErrorFor` 保留 `upstreamStatus`，桥接在响应里带 `upstream_status`，
  压缩诊断记录 `upstream_status`，提示文案也按真实类别区分（参数被拒 / 服务端故障 /
  限流 / 鉴权）。400/422 不再标成可重试，5xx 标为可重试。
- **非流式响应体没有超时**：`headerTimer` 在响应头到达后立即清除，之后
  `response.text()` 完全无限期等待；上游发完头却不发 body 时会一直挂着，最终由外层
  60 秒摘要看门狗抛出一个与真实原因无关的 502。现在非流式 body 也有明确超时，
  超时报 504 而不是误导性的 502。
- 顺带核对过：本次 `deepseek-flash` 的上游调用在直连、4 并发、真实摘要请求体
  （含 100k 分片与 `reasoning_effort: low` / 关闭思考两种形态）下均返回 200，
  耗时 2–8 秒；因此这次的 502 属于一次性上游/传输失败，而不是配置或额度问题。
  修好可观测性后，同样情况会直接显示真实状态码与类别。

### 验证边界

- 新增单测：上游 400/422/500/503/418 的真实状态码必须出现在错误里且可重试标记正确；
  非流式 body 卡住时按超时失败；压缩诊断保留 `upstream_status`。
- `node --test test/unit/*.test.js` 596 项全通过；`integration` 与 `browser/chat` 通过；
  eslint 0 error，静态门禁通过。
- 未验证：真实 DeepSeek 账号在限流/故障时的原始状态码透传（需真实故障才可见）。

## [1.6.5] — 2026-11-06

### 修复

- **长会话出现「本次摘要整理已完成」紧接着「无效的模型消息」**：真实会话的视图有
  4481 条消息，而传输层（`buildRequest`）拒绝超过 1000 条。旧逻辑在条数压力下仍然
  只按 token 预算 `cap` 截断，一次 compact 只摘掉 200 多条，4481 → 4275 条就返回，
  于是「摘要整理已完成」但请求仍然超限，被上游按「无效的模型消息」拒绝。
  现在条数压力是一条独立目标：分批（每批 ≤24 段）推进到 `MAX_MESSAGES - MARGIN`
  以下才返回，实测同一份 4481 条视图一次调用即可压到 950 条。
- 修正截断批次与「删除范围」不一致的隐患：单轮只摘要前若干单元时，删除与插入必须
  都用真正送去摘要的 `chosen`，否则会把没整理的原文删掉、只留下一句「已整理」。
- 批次截断改为按消息组（assistant `tool_calls` + 其 `tool` 结果）推进，不再按原始索引
  切，避免切出孤立工具结果（会触发「工具历史缺少调用记录」）。
- 修正「未缩小上下文」的误报：一段记忆本身也有 token 成本，只压掉少量消息时估算
  token 可能不降反升；现在只要条数确有下降，就不算失败。
- 发酵（后台联想）的条数预算改为按「不含 system」计算：`relation.messages` 自带
  一条 system、调用方还会再补一条，旧算法会稳定多出两条并反复撞 `952 > 950`。

### 验证边界

- 新增单测：2600+ 条会话必须在**一次** compact 内压到 1000 条以下（旧实现只减几百条）、
  最后一轮原话逐字保留、条数确实下降时不得报「未缩小」。
- 用你机器上的真实视图（4481 条）离线复算：`compact` 后 950 条，满足传输上限。
- `node --test test/unit/*.test.js` 593 项全通过；`browser/chat`、`browser/data`、
  `browser/references`、`integration` 与全部静态门禁通过（`voice-local` 仍因缺语音模型 SKIP）。
- 未验证：真实 ChatGPT 账号下这次修复后的整段长会话续聊。

## [1.6.4] — 2026-11-06

### 修复

- **任务里 `search_web` 连续「未完成」**：根因是模型为「今天的新闻」自然写成
  `start_date === end_date`，而 Tavily CLI 明确拒绝这种同日区间
  （`start_date and end_date cannot be the same`），退出码 4。旧实现把它笼统归类成
  `SEARCH_FAILED`，模型看到「服务失败、换个更宽泛的关键词」就换个措辞原地重试，
  于是真实运行里连续出现 14 条搜索失败。现在同日区间在参数层就折叠成只是
  `start_date`（语义仍是「该日及之后」），真正的多日区间原样保留。
- 同时新增 `SEARCH_ARGUMENT` 错误类别（HTTP 400），把 CLI 的自有参数/用法错误与
  服务故障区分开；提示直接告诉模型「日期区间需两天以上，只要单日请只传 start_date」，
  不再让模型原样重放。识别只依据 CLI 的 stderr/stdout/退出码，避免把用户查询里的
  `api-key` 之类字样误判成认证失败。
- 运行记录里每条失败的工具调用只记一行。旧代码在 catch 分支和共用工具日志各写一次，
  界面就出现成对的「search_web · 未完成」。

### 验证边界

- 单测覆盖同日区间折叠、多日区间保留、参数错误/限流/认证三类互不误判、
  以及「一次失败只产生一条运行记录」；`browser/tools:web-search` 与 `integration` 通过。
- 已在 Windows 安装版上实测：直接跑包内 `tvly` 对同一查询串行 3 次、并发 8 次全部成功，
  说明搜索链路本身正常，失败完全来自同日日期参数。

## [1.6.3] — 2026-11-06

### 修复

- **任务表单「执行预算」无法编辑**：任务表单是 flex 纵列，折叠的 `details` 被压缩成约 30px，
  里面的数字输入被 `overflow` 裁掉却仍算 visible，点击落在标题上，四个预算字段都改不了。
  现在 `.task-form>details{flex:0 0 auto}` 保证折叠块保持自然高度；已用真实 Chrome 验证
  展开后 412px、四个输入可逐项填写，并补进 `browser/tasks:tasks` 回归。
- **模型目录缺少 Pi 能用的新型号（如 `gpt-6.1-terra`）**：目录原来转写的是 pi-ai 包内自带的
  `providers/data/openai.json` 快照，而 Pi 会从供应商实时刷新到 `~/.pi/agent/models-store.json`，
  因此 1.6.2 少了 3 个型号（`gpt-6.1-terra`、`gpt-5.6-cyber`、`chat-latest`）。现改为完整转写
  Pi 刷新后的 44 个 Responses 聊天型号，并加单测钉住这些 ID。
- **独立压缩模型（如 `deepseek-flash`）报「摘要被截断」**：推理型压缩模型把 thinking token
  计入同一个 `max_tokens`，4096/6144 的预算被思考吃光，两次都 `finish_reason=length`。
  现在首轮给 8192、重试轮给 32768 且在重试时显式关闭思考（`no_thinking` →
  `reasoning_effort:'none'` 与 DeepSeek 的 `thinking:{type:'disabled'}`），失败时也不再
  让思考静默挤占正文额度；聊天、后台任务、发酵三条压缩路径一致。

### 验证边界

- 三处修复均有真实 Chrome / 本地 mock 上游的可复现证据：预算字段可编辑、
  `gpt-6.1-terra` 出现在目录与选择器、压缩重试轮请求体不再带思考参数。
- 仍属未验证：真实 ChatGPT 账号对新型号与 `image_generation` 的权限、真实 DeepSeek
  账号下超长会话的完整压缩验收。

## [1.6.2] — 2026-11-06

### 接入方式与版本

- 版本号从 1.6.1 升到 1.6.2；Windows 双目标产物已构建到
  `desktop-dist/alongside-1.6.2-openai-oauth/`：`alongside Setup 1.6.2.exe`（NSIS）与
  `alongside 1.6.2.exe`（portable），同目录含 `SHA256SUMS.txt` 与 `latest.yml`。
  产物已从两个 exe 内层 `app-64.7z` 解包并与工作树逐字节比对，见下方验证记录；
  安装、卸载与真实 ChatGPT 账号推理仍需使用者自行验收。
- 用 OpenAI ChatGPT OAuth（「Sign in with ChatGPT / OpenAI OAuth」）替换
  Google Antigravity／Gemini OAuth：登录走 `https://auth.openai.com/api/accounts/authorize`，
  loopback 回调 `http://127.0.0.1:1455/auth/callback`（1455 可能与未完成的 Pi／Codex CLI 登录冲突），
  端口占用或跨设备时手动粘贴完整回调 URL。旧 Google 凭据不复用、不迁移，必须重新登录。
- 聊天、压缩、生图与后台任务由桥接统一调用 `POST https://api.openai.com/v1/responses`（SSE 流式）；
  聊天模型目录来自 Pi 1.4.0 `@earendil-works/pi-ai` 的 `providers/data/openai.json` 快照（当时 41 个聊天型号，
  不含 realtime／classifier；1.6.3 已补齐到 Pi 刷新后的 44 个），目录只是请求 ID，不保证账号或订阅有访问权限。
- 生图改用 Responses 的 `image_generation` 工具：固定 `chatgpt-image-latest`、
  `output_format:'png'`，一次一张、同一账号串行、总预算 180 秒；`insert_image` 的笔记锚点插入不变，
  替换原 `gemini-3.1-flash-image` 描述。
- 模型设置保留 `API Key（OpenAI 兼容）` 与 `Sign in with ChatGPT / OpenAI OAuth` 两个选择：
  `provider:'antigravity'` 作为 `openai-oauth` 的旧值别名被接受，旧 Gemini 模型 ID 不再可用、
  须改选 OpenAI 模型；独立的兼容接口链路未改动。
- 凭据改为按 Alongside 用户隔离的 `.alongside-openai-oauth.json`（0600、原子替换），
  access／refresh／id token 不下发浏览器；状态中的账号邮箱可能为 `null`，不从 id_token 推断身份。
- 第三方许可：移除已无对应 Google 协议代码的 pi-antigravity MIT 归属，新增
  `@earendil-works/pi-ai` 1.4.0（MIT，Copyright (c) 2025 Mario Zechner）许可全文；
  OAuth／Responses 实现为转写，不是 vendored 的运行时依赖。

### 验证边界

- 本轮实际验证记录（全部为离线／模拟，不使用真实 OpenAI 账号）：
  `node --test test/unit/*.test.js` 590 项全部通过；`npm run test:coverage` 677 项全部通过
  （statements/lines 80.49%、functions 80.55%、branches 75.24%，均高于门禁）；
  `node scripts/run-tests.cjs integration` 2/2 目标通过；`browser/chat`、`browser/data`、
  `browser/references`、`browser/security`、`browser/tasks`、`browser/editor`、`browser/workspace`、
  `browser/media`、`browser/pages`、`browser/tools`、`browser/companion` 全部通过；
  `test/e2e/real-gen-lock.js` 与 `real-proposal-autosave.js` 两个 mock E2E 通过；
  `depcruise` 与 `eslint` 无 error，其余静态门禁（runtime contract、package manifest、
  测试登记、夹具复用、push 触发表）通过。`browser/tasks:voice-local` 因本机缺少 850MB 语音模型而
  如期 SKIP（退出码 2），不属于本改动回归。
- 产物可信性：两个 exe 分别解出内层 `$PLUGINSDIR/app-64.7z`，与 `win-unpacked` 目录 `diff -r`
  无差异；`resources/server` 下 55 个 `alongside-*.js` 与页面/样式产物逐字节等于工作树，
  `resources/server/package.json` 为 1.6.2，`latest.yml` 为 1.6.2，`SHA256SUMS.txt` 校验通过；
  包内不含旧的 `alongside-antigravity.js`，也不含令牌、密钥、数据库或 OAuth 凭据。
- Windows 冒烟：用 `ELECTRON_RUN_AS_NODE=1` 与隔离数据目录运行包内 `alongside.exe →
  alongside-bridge.js`，`/api/environment`、`/api/openai-oauth/status` 与主页均 200；
  `/api/openai-oauth/login` 返回 `auth.openai.com` 授权 URL（含 PKCE、`chatgpt.tokens.use.direct`、
  `urn:uuid:` 设备标识）；旧 `/alongside-antigravity.js`、凭据文件与新 OAuth 模块均 404。
- 仍属未验证：安装/卸载体验、真实 Windows 桌面窗口、真实 ChatGPT 账号登录与推理、
  账号对所选模型与 `image_generation` 的权限，均需用户自行登录验收。

## [Unreleased]

### 修复

- `reorder_pages` 在 `order` 含重复页 ID 时未做集合校验，直接弹出「并肩请求重排」确认条并等待用户确认（实测空等 120 秒才返回 `cancelled`）。模型看到的是「用户未确认」而非「参数有误」。现在重复/未知/含首页的 ID 在确认条之前就报错，并指明具体是哪个 ID。附带效果：`regression-note-pages` 从 131 秒降到 11 秒。

### 测试基础设施

- 测试按 `test/unit`、`test/integration`、`test/browser` 分层，旧 per-suite npm 命令改用 `node scripts/run-tests.cjs <层>/<域>:<套件>`。迁移阶段保留原断言，只更新入口与包装；各域套件仍使用独立子进程、桥接与临时库，默认共享浏览器，支持 `ALONGSIDE_SHARE_BROWSER=0` 对照。`test:fast` 包含 unit + integration，pre-commit 的测试层仅 unit；Windows/真人/真实模型验收不进自动链。用法见 [测试指南](test/README.md)，新旧与共享开关验证见待补齐的 [验证报告](docs/test-refactor-verification.md)。

以下性能数字与旧基线属于各次历史记录；命令已换为当前重跑入口，不表示新入口已重新执行。

- 新增覆盖率门禁 `npm run test:coverage`（c8，阈值 lines 72 / functions 77 / branches 74，实测基线 73.4 / 78.2 / 75.6）；已接入完整 `test:chain`，只允许棘轮上调；当前阈值为 lines 77 / functions 80 / branches 75。
- 新增测试入口登记门禁 `node scripts/check-test-registry.cjs`：test/ 下每个文件必须被脚本引用、匹配单元 glob、或是显式登记的手动工具，杜绝"永远不会运行的测试"。已接入 pre-commit 与 `test:chain`，当前按分层目录及手动层 README 登记。
- 11 个孤儿测试完成定夺：`regression-vendor-import.js`（31 断言）与 `ocr-browser.js` 接入链内（`node scripts/run-tests.cjs browser/references:vendor-import`、`node scripts/run-tests.cjs browser/media:ocr`）；其余 9 个在 `docs/README.md` 与 `scripts/check-test-registry.cjs` 显式登记用途；`regression-multipage-proposals.js` 与 `regression-workspace-ui.js` 记录了具体冲突原因与修复方向。
- 新增 `node scripts/clean-test-tmp.cjs` / `node scripts/clean-test-tmp.cjs --all`：清理回归套件在系统临时目录的残留（本轮清出 1523 个目录、41 GB）。
- pre-push 触发面新增 `node scripts/run-tests.cjs browser/workspace:materials-layout`（侧栏版式）与 `node scripts/run-tests.cjs browser/references:vendor-import`（Word 导入），共 5 个套件 × 36 个触发路径。
- 新增 `test/_harness.js` 共享测试夹具：静态资源改用符号链接（41.7MB→0.7ms/次，50 套件单轮少写约 2GB）、`freePort()`+`waitForBridge()` 消除端口竞态、`close()`/`t.after()` 必清理临时目录。已迁移 4 个套件（riso/inbox/materials-layout/toolbar-toggles），源码净减约 40 行引导。
- 新增 `node scripts/check-fixture-reuse.cjs` 门禁：已迁移套件退回手写引导即失败；新增手写引导超过基线（102）也失败。接入 pre-commit 与 `test:chain`。
- pre-push 支持一条规则展开多个套件：改动 `_harness`/`_ports`/`_server-files` 会自动跑全部 4 个消费者。
- 历史上将页面巨石测试拆为三组并行，记录墙钟 238s → 69s；当前按页面与媒体域归档，用 `node scripts/run-tests.cjs browser/pages browser/media` 重跑，旧耗时不代表当前域运行器基线。
- `_harness.assertNoHorizontalOverflow()` 统一 14 个套件各自复制的 `scrollWidth<=innerWidth` 断言，失败时列出真正溢出的元素与溢出行数。
- 夜读色值断言从 3 个套件收敛到 `node scripts/run-tests.cjs browser/workspace:theme-controls`；其余套件只切主题截图，不再重复校验 `rgb(23,24,27)` 一类色值。
- 新增 `test/_ports.js` 共享端口租约：消除「`listen(0)` → `close()` → 子进程绑定」的 TOCTOU 竞态。此前并行跑批时空窗被别的套件抢占，会表现为 `bridge startup failed` 或「拿到别人的 bridge 后返回 401」的无关失败（实测复现）。8 个自起桥接的单测改用 `freePort()` + `waitForBridge()`。

## [1.6.1] — 2026-10-19

### 界面

- 品牌口号统一为「并肩 · AI陪伴笔记」（页面标题、HTML 导出页脚、日志头、使用指南与英文文案）。
- 「资料与任务」侧栏重做版式：资料库／任务／技能库／命令工具／收件箱改为五个常驻等宽页签，标题随页签变化；不再把工具藏进「更多工具」折叠项。
- 栏内统一 13px 正文、11.5px 元信息、发丝分隔与单层浮起列表；按钮收敛为主行动／常规／安静三级，任务状态改为 11px 语义胶囊，空状态改为居中说明。长文块（任务说明、执行正文、技能说明、差异对照）改为可拖高阅读面。新增 `node scripts/run-tests.cjs browser/workspace:materials-layout` 守护页签常驻、统一尺度与无横向溢出。

## [1.6.0] — 2026-10-19

### 安全与隐私

- 兼容接口请求改由桥接服务代发：浏览器只请求 `/api/chat/completions`（压缩模型使用 `?compression=1`），API Key 不再下发页面，也不依赖提供方 CORS。
- 模型配置接口只返回掩码和 `key_set` 标记；空字符串提交表示保留已保存的 Key，`null` 才清除。压缩模型和搜索 Key 使用同一规则。

### 性能与稳定性

- FTS5 索引回填移到 worker；文件数据库主线程在回填期间继续服务，搜索自动回落 `LIKE`，内存数据库保持同步回填。
- 本地草稿记录 `baseMd`/`baseVersion`：只有服务端更新时自动采用服务端版本，只有本地未保存修改时自动保存，双方都变化才进入冲突选择。
- 摘要输出预算调整为首次 4096、截断/思考未结束时重试 6144；修复关闭独立压缩模型后摘要仍带 `compression=1` 的问题。

## [1.5.8] — 2026-10-19

### 单用户版

- 服务端只接受数据目录主令牌，所有认证请求固定为内部 `owner`；移除 `/api/users*` 成员接口、成员图片 Cookie 与成员鉴权。
- 旧 `users` 表、旧成员笔记/对话/资料原样保留在库中，但成员令牌不再能登录；备份/迁移不清除旧数据，也不恢复登录入口。
- 设置里的「管理员入口」改为「数据与备份」，直接打开备份对话框；移除成员管理 UI 与 `admin.css`。
- 修复缺少 `AbortSignal.any` 的旧 WebView 中 `apiFetch` 响应头超时失效。
- 更新单用户回归：旧成员令牌 401、成员接口移除、备份入口与错误令牌反馈。

## [1.5.7] — 2026-10-19

### 安全与桌面修复

- 鉴权拒绝空令牌：无令牌请求不再能匹配 users 表中 token 为空/NULL 的行；启动迁移会禁用空 token 成员。
- 桌面导入旧数据时数据库搬运失败会停止启动并保留 import 整包，不再先搬图片后启动空库、导致下次永久跳过导入；修正错误框换行与重复提示。
- 桌面 server-runner 不再继承外部 ALONGSIDE_TOKEN，始终使用自身数据目录令牌，避免 45 秒未就绪或 401。
- `/images/` 实现单区间 Range/206/416 和流式返回，音视频 seek 不再拿 200 全量；二进制静态资源也进入缓存；安装包排除未引用的源字体。
- MCP 不再吞掉请求体 413/408，超限会正确断开上传流而非返回 200 Invalid Request。

## [1.5.6] — 2026-10-18

### 修复

- 后台任务把 Tavily 的确定性错误（参数/日期/auth/额度）当成“结果不确定”，导致每次点“继续执行”都重放同一个失败搜索并再次停下；现在这类错误作为工具失败返回给模型换查询，只有真正的网络中断才保留确认检查点。

## [1.5.5] — 2026-10-18

### 发酵与任务

- 未解问题一键转后台持续追踪：新增 `note_ferment.kind` / `tracked_task_id`，question 卡片可创建每日后台任务并在任务区查看报告。
- 文档菜单第一项改为“在当前笔记新建页”。

## [1.5.4] — 2026-10-18

### 架构与思辨庭

- 新增编号迁移账本 `schema_migrations`：已应用迁移不可原地改版本；`core-identity` 纳入账本，书架/图片等可修复迁移保持幂等重跑。
- 新增租户 SQL 审计：`test/unit/tenant-isolation.test.js` 禁止新增无 `user` 条件的租户表访问；存量 90 条进入只减不增的基线，见 `docs/tenant-isolation.md`。
- 后台任务支持独立 worker：设置 `ALONGSIDE_TASK_WORKER=1` 后主进程只服务 HTTP，任务由子进程执行；任务表新增租约列，领取使用原子条件更新。见 `docs/task-worker.md`。
- `AIProtocolEngine` 及引擎测试归档到分支 `archive/ai-protocol-engine-2026-10-18`，master 只保留在用的投影层；见 `docs/archive/ai-protocol-engine.md`。
- 新增持久索引队列 `index_jobs`：笔记/资料索引入队、租约领取、失败指数退避；查询触发的机会式索引与后台 tick 共用同一队列，`/api/embed/status` 返回队列计数。
- 新增 FTS+向量 RRF 混合排序（`rrfMerge`），`/api/notes/search` 返回 `hybrid` 名次；`search_notes` 用该名次排列字面结果，避免语义命中只在末尾重复。
- 新增共享契约 `alongside-contracts.js`：HTTP 错误响应统一补 `code`，工具返回与 `TOOL_REGISTRY` schema 在启动时校验；前端工具分发同一套校验。
- 前端新增可订阅 `store` 与 `actions`：`state` 写入产生合帧通知；翻页身份/过渡与对话交换字段改由 actions 收口，旧模块仍可渐进迁移。
- 修复思辨庭在 Antigravity 分支未携带当前模型、被误报“Gemini 模型不在可用列表”的问题；每次席位请求现在都显式带 `model` 与配置中的思考等级。
- 修复思辨庭把 `max_tokens` 设得过小导致 Gemini 思考 token 挤占正文、裁判/辩手输出半句话的问题；席位统一给足输出预算，并在 `finish_reason=length` 时明确报错而不是落库半句。
- 修复 Antigravity 偶发只发 `[DONE]`、不发 `finishReason` 时被误判为“Google 响应提前结束”的问题；辩论席位在尚未输出任何增量时对提前断流自动重试一次。
- 思辨庭最后一轮中场改为陈述式收束，不再向辩手提问；终局新增 `crux_answer` 直接回答争点，并在界面解释证据/逻辑/边界评分含义。
- 终局评分改为正反方各自独立的证据/逻辑/边界三项；citations 分方记录，某方无有效引用时只封顶该方证据分。旧扁平评分记录按“整体”兼容展示。
- 完整辩论过程持久保留：新增记录列表/详情/采纳标记端点，抽屉内“记录”和文档菜单“思辨记录”可重看逐席发言与终局；采纳稳健或锋利稿都会记录，且不会删除过程。
- 思辨抽屉新增“本场资料证据”，把 `[E1]` 等编号映射到资料标题、章节/段落和摘录；不存在的编号显示为“[未匹配证据]”。“复制判词”改为可读 Markdown 表格与分节，引用资料带位置和摘录，并清理标题里的下载站链接。
- 后台发酵与定时任务打通：模型把未解疑问标为 `kind=question` 后，卡片提供“交给后台持续追踪”，一键创建每天 09:00 的后台监测任务，并在发酵记录里标记已转任务；普通联想不显示此按钮。
- 文档菜单第一项由“新建主题笔记”改为“在当前笔记新建页”，只新增当前笔记的一页；新主题笔记仍在书架视图创建。修复新笔记首次保存时 noteUid 刚分配导致第一次新建页失败的问题。
- 思辨记录支持删除：沿用资料库的两击确认方式，无弹窗；删除同时清理该场辩论的逐席发言，进行中的记录需先停止。
- 思辨庭三席改为共享一次“陪伴者调查上下文”：当前页与同笔记其他页、同书架旧笔记检索、当前书架对话历史、资料库目录/资料证据、网络搜索。三席看到同一份材料，避免各自开工具循环导致费用与延迟失控。
- 新增“纸边思辨庭”最小实现：选中原文后由正方、反方、主审裁判顺序发言，默认 3 轮；SSE 推送并持久化到 `note_debates`/`note_debate_turns`，终局可生成待审修订提案。首版不做页边批注与分席位模型。

## [1.5.3] — 2026-10-18

### 修复（1.5.2 反馈复核）

- 后台任务/唤醒读取图片资料时改用外置原件 `references/<id>`（数据库 `original` 为空时回读文件），不再给模型发送空图片；任务报告也外置保存，不再重新长回 BLOB。
- 任务报告入库后同步写入 `reference_search`；启动时对账补录缺失索引，FTS 0 命中继续回落文档扫描，避免旁路写入导致资料搜不到。
- 兼容接口统一使用设置中的当前模型：旧任务存有 `claude-*`、`deepseek-*` 等任意旧模型名时不再直接发往新供应商导致 404。
- 前端 `new_note`/`load_note`/`read_note`/`search_notes`/`save_note` 改用结构化结果判定成败，不再匹配中文返回文案。
- `DESIGN.md`、`README.md` 清理浮动气泡/拖动缩放的旧描述，与 1.5.1 双栏固定对话栏一致。

## [1.5.2] — 2026-10-18

### 后台任务与发酵

- 后台任务与后台发酵不再硬绑 Google OAuth：按设置中的当前聊天模型选路，Google OAuth 与 OpenAI 兼容接口都可用。兼容接口支持流式、工具调用、reasoning_content、429 重试标记与超时/大小限制；老任务里的 Gemini 模型 id 会自动回落到当前配置模型。
- 任务表单与发酵面板按 provider 显示模型：兼容接口固定使用设置中的当前模型，不再请求 Google 模型目录；错误文案改为模型连接提示。

### 检索与存储

- 参考资料原件从 SQLite BLOB 外置到 `references/<id>`（目录 0700、文件 0600）：旧库启动自动迁移，读取兼容未迁移行；删除资料或书架时清理文件；快照、NAS、迁移包、恢复与导入流程一并包含 `references/`。

- 笔记搜索新增 FTS5 trigram 索引（`notes` 首页 + `note_pages` 后续页），中文子串可直接命中；FTS 不可用时自动回落 LIKE。启动时一次性回填并做行数对账，触发器同步后续写入/更新/删除。
- 资料搜索改为块级 FTS5 索引，`/api/references/search` 不再每次请求 `JSON.parse` 全部共享资料并在内存里扫块；旧库启动时一次性回填，删除资料由触发器清理。

### 工程效率

- 数据库结构收敛：13 个功能模块的 `CREATE TABLE` / `ALTER TABLE` 全部迁入 `alongside-db-schema.js`，按功能分组、幂等安装；数据迁移与顺序敏感索引仍留在所属模块。新增 `test/unit/schema-consolidation.test.js` 防止语句回流。

- 发酵/嵌入/书架模块的 `sqlite_master` 与 `PRAGMA` 探测改为进程内缓存（只缓存命中，兼容安装后动态建表），搜索与后台循环不再重复查 schema。
- ESLint 全局把 `no-unused-vars` / `no-useless-assignment` 调为 warn，新模块仍为 error；存量告警按批清理。

- 新增 `scripts/test-parallel.cjs` 与 `node scripts/run-tests.cjs unit integration browser`（默认并发 2）：静态门禁/单测后并行跑重套件；串行 `npm test` 保留为权威链路。
- ESLint 对新模块（模型门面/凭据/检索）启用 `no-unused-vars` 与 `no-useless-assignment` 为 error，旧模块按批迁移。

### 凭据加密

- `model_configs.config` 中的 `key` / `tavilyKey` / `anysearchKey` / `compression.key` 改为 AES-256-GCM 加密落库；读取时透明解密，旧库启动时自动迁移。
- 成员访问令牌只保存 SHA-256（鉴权）与 AES-GCM 密文（owner 查看），数据库不再出现令牌明文；外部直接写入的明文令牌仍可登录并在下次启动时迁移。
- 主密钥在数据目录 `.alongside-secret`（0600，可用 `ALONGSIDE_SECRET` 覆盖），已加入 `.gitignore`；丢失只影响已保存的 Key/可查看令牌，不影响笔记与对话。

### 修复

- 审阅模式下存在未处理提案时，`open_page` / `new_page` 明确拒绝并提示先应用或撤销，避免翻页绕过提案。

- MCP 只读端点补齐多页：`list_notes` 报整本页数与总字数，`search_notes` 通过 `pages` 返回第 2..N 页命中，`read_note` 默认按页序拼接整本（可用 `page_id` 单页读取），不再只读 `notes` 第 1 页。
- 「相关回访」改用当前页（或请求指定的 `page_id`）构造查询，不再固定用第 1 页正文。
- 跨源来源校验提前到路由分发之前：`/mcp` 与静态路径不再绕过 Origin 白名单；`initialize` 的 `serverInfo.version` 读真实 `package.json` 版本。
- 桌面端图片抓取加 SSRF 守卫：逐跳解析并拒绝私有/保留地址，重定向手动跟随并重新校验。
- 双栏工作区不再挂载 `layout.js` 的 resize/ResizeObserver/MutationObserver（`--paper-max` 在该布局下无读者），删掉每帧无效测量。

### 文档

- README、DESIGN、`docs/note-pages.md`、`docs/host-modules.md` 与 1.5.1 双栏布局对齐：移除右缘翻页箭头、悬浮气泡拖动/让位等旧描述。

## [1.5.1] — 2026-10-17

### 工作区布局

- 对话不再是浮在纸面上的气泡窗，改为与笔记并立的右栏：正文与对话之间用朱色双细线分隔，输入区固定在右栏底部；移动端改为顶部「笔记正文 / 与陪伴者对话」两页切换，对话占满一屏。
- 分隔线可左右拖动调整正文与对话宽度，`←`/`→` 微调、`Home`/`End` 到两端；宽度存入本机，重开继续沿用，移动端不显示手柄。
- 新建空白笔记时对话栏更宽；写入内容后正文栏更宽，符合「先聊、再写下来」的流程。
- 正文列自己纵向滚动，翻页仍由顶部页面选择控制；长页面可完整浏览，不再被裁切，也不会带着对话栏一起滚动。

### 对话排版

- 陪伴者消息采用楷体墨色正文，去掉气泡边框、阴影、胶带装饰与逐条重复署名；用户消息为浅灰圆角块。
- 对话正文 18px、用户消息与输入框 16px；折叠轮次显示问题与回复首句，展开后不再重复问题，时间仅显示时分，完整日期与时区保留在提示中。
- 旧轮次超过八行的长回复默认显示前四行，可展开全文；最新轮不截断。搜索定位同步展开全文与无障碍状态，分栏宽度变化后重新评估。
- 只突出失败、停止与进行中；旧轮次操作在悬停或键盘聚焦时显示，触屏与最新轮始终保留。

### 修复

- 恢复正文空白处手型拖动：拖动实际正文列，保留文字选区、Alt/Option 拖动与触屏原生滚动。
- 移除正文右缘的上下翻页箭头：它贴着滚动条、连续翻页时会抖动；翻页改用顶栏页选择或直接让陪写「另起一页」。
- 正文可写区加宽：去掉编辑器两侧多余的 40px 内边距，左右留白改为随列宽收缩；页宽仍以设计稿的 720px 为上限。
- 空笔记默认对话栏更宽、写出内容后自动把笔记栏放宽（手动拖过分隔线后不再自动调整）。
- 工具栏按钮改为开关：书架笔记、资料与任务、设置、对话搜索、专注模式都是同一个按钮点开、再点收起；在任务视图点「资料与任务」会先切回资料视图，不会把侧栏关掉。
- 三点菜单「笔记与写作」里「双向链接」补上文字标签，不再只有图标。
- 恢复顶部格式工具栏（马克笔、四色荧光笔、撤销、字号、页面选择、删除页面）。
- 恢复 `auto / paper / sepia / bamboo / night` 五套主题在工作区的差异，此前被布局覆盖压成同一套配色。
- 修复资料抽屉收起后右侧把手常驻、对话栏顶部残留旧状态条的问题。
- 打开「资料与任务」不再挤压正文列：面板接手右侧对话区，正文宽度、内边距与滚动位置保持不变。
- 划选讨论改为按编辑器视口矩形判定，避免右栏改版后 `elementFromPoint` 误判导致选不中。

## [1.5.0] — 2026-10-17

### 安全、完整性与发布

- HTML 导入预处理改用惰性文档，callout 纯文本不再重新解释为 HTML。
- 编辑器播种失败和超时会明确失败，不再永久等待或写入半成品修订。
- Markdown 和表格导出保留失败批次与字面内容，避免静默丢块。
- AI 批量编辑在单一事务中提交，失败不会破坏锚点或提交部分修改。
- 备份媒体复用改用内容摘要校验，兼容 SQLite schema 0，拒绝未来版本清单。
- 自动媒体回收继续关闭；媒体生命周期设计已记录，待后续实现安全引用登记与可恢复隔离协议。

- 陪伴者自己派出的后台任务完成后默认唤醒本篇陪伴者读成果并回应（此前回报要用户先授权「AI 唤醒」且默认关闭，导致派单做完没有任何回响）；「允许陪伴者为本篇安排定时唤醒」现在只约束陪伴者自主安排的定时唤醒，完成回报不再需要授权、也不占每篇 24 小时 6 次的定时唤醒额度；用户自建的后台任务仍按表单勾选（默认不勾，成果留在资料区）。
- 语音读出补上工具执行后的最终回复；关闭读出立即停止排队与播放，系统语音失败不再被误报为播放成功；超长单句拆成短段合成。
- 语音合成切换到微软迁移后的服务地址，修复旧地址拒绝连接导致的 30 秒超时；连接失败及时报错，并清理超时连接。
- 审阅模式支持连续修改同一笔记的多页：逐页独立保存待审稿，助手不再每改一页就停下等待应用；同页续改合并到原待审稿，全部处理结束后再由用户逐页审核。
- 翻页、保存和刷新不再隐式接受待审稿，取消自动应用计时；应用时核对目标页基线，其他页的改动不阻塞，目标页的并发修改则保留待审稿并提示冲突。删除、搬移及重排仍须明确确认。

- 长会话切换到较小上下文窗口时，旧摘要不再无限常驻：保留小量近期摘要，其余原样存入本机回查记录，窗口内仅留一个历史索引。旧摘要不会再次交给模型概括，原聊天与原文回查句柄保留。
- 区分已加载历史与当前请求的预算整理，保留当前输入及活跃工具协议；无法容纳的当前输入仍明确报错，不静默截断。

- 接续此前经历而当前窗口缺少背景时，陪伴者主动进行聚焦的历史查阅；换种说法或关键词未命中时按意思寻找用户原话，核对较新的更正，不将历史当作当前事实。
- 保留当前会话近期上下文与按预算压缩机制，不自动注入全部聊天历史；普通独立任务不必查史。消息语义回忆仍需逐书架授权，召回不授权自动写入长期记忆或确认持续牵挂。

- 持续牵挂移除「下一步」字段，不要求用户预先安排陪伴方式；旧字段不再进入陪伴提示。
- 消息语义索引一次点击自动逐批建立；支持当前批次结束后停止、保留进度继续，失败或无进展自动暂停，切换书架停止续批。

## [1.4.0] — 2026-10-11

### 架构与发布

- 统一宿主编辑器访问，并拆分工作区编辑、草稿恢复、持久化和控制器职责；保留兼容门面、CAS、保存队列与恢复安全语义。
- 增强真实模型端到端验收，覆盖结构化编辑、持久化、历史笔记搜索与加载、生成期间工作区锁定及生成生命周期。
- 桌面发布同时提供 NSIS 安装程序和 Windows portable 版本。

### 提交审核修复（2026-10-11）

- 思考流合帧在 SSE 失败、超时或停止时也冲刷并清理定时器，避免最后一段思考
  晚于错误/停止保存、或在回合结束后更新 UI；增加失败路径与真实模型停止/重载回归。
- 语义向量缓存改用 SQLite 事务内触发器代际，覆盖等片段数重建、rowid 复用、原地向量更新
  与其他连接写入；估算缓存校验消息原始字段，嵌套消息与工具 schema 不再按引用缓存。
- 笔记列表聚合只查询返回的 note_uid，避免 limit/搜索请求扫描全库附加页；Antigravity
  请求体错误保留 400/408/413，不再被包装为 502。
- vendor 按需加载增加超时和导出符号校验，失败后允许重试；Word 导入在等待脚本/转换
  期间绑定工作区与修订代际，切换或编辑后不覆盖新内容。
- 明确 SQLite WAL + synchronous=NORMAL 的持久性取舍：普通进程崩溃可保留提交，
  但断电/操作系统崩溃可能丢失最后 WAL 同步以来的多个已确认事务，并非最多一个。

### 性能快赢（2026-10-10 第三批：P2 清单）

- vendor 三件改按需加载：mermaid（3.4MB）/mammoth（634KB）/turndown（27KB）不再启动
  即载，首次画图/导入 Word 时才拉取；首屏加载体积减约 4MB（T1e 契约同步更新）。
- WAL 下加 `PRAGMA synchronous=NORMAL`：免每事务提交 fsync（降低断电持久性；
  断电/操作系统崩溃可能丢失最后 WAL 同步以来的多个已确认事务）。基准实测 boot
  1271ms→141ms，种子 600 次保存 9.6s→3.0s，save_medium p50 13ms→4ms。
- GET /api/notes 列表 N+1 改单次 GROUP BY 聚合（200 篇 = 201 次查询 → 2 次）；
  书架 catalog 同样去每篇两个关联子查询，且不再携带 persona 全文（前端只用
  agent_name，人格全文由身份端点按需提供）。
- 路由表 Map 化：每请求线性扫 100+ 项 → 哈希直取。
- 鉴权 users 表读语句提升复用（免每请求重新编译 SQL；不做行缓存——外部进程直写
  users 表是受支持场景，桥接预提交门禁的 bridge-safety 回归拦下了会漏检外部写的
  指纹方案，改为每请求直查可见最新状态，成员表极小直查近零成本）。
- readBody 增 json 模式：大 body（上传 140MB/长上下文代理 24MB）免调用方对同一
  字符串的第二次全量 JSON.parse（事件循环双倍阻塞减半）。

### 修复（2026-10-10 第二批：测试发现的既有缺陷与性能提交回归）

- 修复语音播放行被「操作记录」折叠埋没：命令工具产出的音频播放控件不再收进
  关闭的折叠区，直接可播（回合收拢功能引入的回归，语音链路测试长期红灯的根因）。
- 修复选中讨论入口凭空消失：选区自身 scrollIntoView 的晚到滚动事件会把刚出现的
  入口藏掉且再无事件带回（实测 +82ms 到达）；入口放置后 350ms 内忽略滚动隐藏。
  键盘 Shift+方向键扩选同样受益。
- 撤回性能提交中轮次刷新的 400ms 节流：refreshChatTurns 切换折叠会改内容高度，
  延迟刷新与滚动跟随几何竞态（chat-controls 多项时序断言轮番失败）；改回
  microtask 合并（历史加载仍 O(N)），流式降本由无搜索词不物化全对话文本承担。
- chat-grab 回归改按实际字形矩形采样：字体度量/加载状态使盒顶固定偏移落进
  行高留白而误报（曾长期在部分环境确定性失败）。
- voice-player 回归接受「已自然播完」：0.5s 测试片段在链路负载下轮询到时已
  ended（paused 复归 true），断言永不满足。

### 性能优化（2026-10-10 扫描驱动）

- 流式回复渲染从逐帧（60fps）全量重排降为 150ms 合帧；模型思考流同样合帧；对话轮次
  分组刷新曾引入 400ms 首/尾双沿合帧（后续因滚动竞态撤回，现为 microtask 合并），
  无搜索词时不再构建全对话文本索引。长对话+长回复
  期间的主线程卡顿显著缓解，终态渲染不变。
- 语义检索向量缓存：解码与范数一次性物化，检索只做点积（实测暖缓存约 5× 提速），
  文本/标题按 top-K 回查，笔记删除/改名即时反映；查询前补索引改为最多等 3 秒，
  不再被远程嵌入 API 阻塞。
- 保存链瘦身：文档校验不再无条件深克隆（字符串输入免克隆，对象输入仍快照），
  修订去重同串短路免两次解析与排序序列化；主保存不再为页列表重读整行大 blob。
- 上下文 token 估算按消息记忆化：同轮内反复全量扫描降为单次计算，撤回/归档代际
  变化自动失效。
- GET /api/tasks（前端每 3 秒轮询）不再拼整本正文后丢弃：改为存在性探针；任务
  校验/检查点同享轻量路径，快照路径保留全量读取。

### 生成中锁定正文

- 生成期间正文完全锁定：真实发送路径锁自动生效（提示条+输入拦截），流结束自动解锁；
  流式生成中键入/粘贴/输入法不再落盘，也不再打断回应（4a56b56/2e4197f/08edafb）。
- 修复生成期间文档全量替换（冲突恢复/撤销等触发编辑器重挂）后锁定静默丢失的问题：
  重挂后新编辑器实例继承锁定状态，流中重挂仍不可编辑。
- 端到端回归（真实浏览器+真实发送+流式回包）：发送→锁定→流中键入拦截→（流中重挂仍锁）
  →自动解锁→回复显示，全链断言。

## [1.3.0] — 2026-10-07

### 资料阅读器

- 阅读器重构为独立浮窗：点击资料直接弹出（面板保持列表可继续切换），头部任意处可拖拽、
  位置跨会话记忆、独立关闭按钮；不再挤压正文布局，大窗模式修复；纸色跟随应用主题
  （独立纸色设置移除），沉浸大窗与字号五档保留。
- 图片全链路：md 带图直传（导入期抓为 data URL 入库），md/docx/epub/zip 的图在阅读器
  原位渲染 + 点击灯箱；老资料残留图片语法原位显示，超预算不再误吞正文。
- 搜索修复：同段多命中逐处高亮前进（原先高亮原地不动）；EPUB/PDF 原版式内"下一处"
  瞬时跳转，不再时灵时不灵、不再整页重开。
- 右键全选限定在阅读器范围内，不再把正文编辑器与聊天一并选入（Electron）。
- 资料库支持拖拽入库；弃用 browser-companion 浏览器扩展（收窄 CORS 攻击面）。

### 对话与记忆

- 长会话摘要整理撞模型内容安全墙（SUMMARY_BLOCKED）不再卡死整轮：分段模式降级为
  占位记忆，其余段照常整理、压缩继续推进，原文可随时回查。
- 数千条大会话自动摘要连续"没有成功"实为 413 调用上限：压缩调用预算改为按积压分段
  扩容，积压压得完。
- 任务工具 get/cancel 拿错 id 类型时明确指路（运行ID vs 任务编号），不再三轮重试失败。

### 稳定性与安全

- tool call 全链路专项修复 12 处（schema/分发/流式解析/续轮循环/结果回传，5 HIGH 全修）；
  PM 内核安全修复（原型污染、版本假冲突、新块输入死锁）。
- 语音播放器四修（暂停卡⏸态、双声道齐鸣、孤儿 Audio、文件消失悬挂）；outbox 占位项
  重启后不再永久搁浅；调研任务执行时限上限 10→30 分钟。
- 九轮 OCR 深度审查：~550 findings 逐条验收、160+ 实修，误报逐条记档（媒体/语音/压缩/
  资料簇为主）。

### 工程与门禁（本发布周期收尾）

- 测试资产整体迁移 docs/ → test/（82 个回归套件 + 公共底座 + fixtures），脚本与文档同步。
- 浏览器启动收编 tb.launchBrowser()：环境变量 → 本机 Chrome 探测 → Playwright Chromium
  三级回退，73 处硬编码迁移；regression-context 挂起修复（超时诊断 + 断言锚定）。
- npm test 改容错执行器：逐段硬超时（进程组整体回收，不泄 Chrome/bridge）、一段失败不再
  中断全链、结尾统一汇总。
- 移除远端 CI（私有仓 Actions 计费停摆），全量门禁收敛本地：npm test + pre-commit
  bundle 同步校验。
- apiFetch 流式请求上游中断不再吞掉 abort；antigravity agy CLI 1.2.4 线协议对齐。

## [1.2.2] — 2026-09-28

### 聊天修复

- 中文标点不再吞掉加粗：新增 markdown-it-cjk-friendly，「**《书》**」「**“重点”**」等
  紧贴书名号/引号的强调标记正常渲染（单测 + 回归覆盖）。
- 上滑回读历史后发送消息：聊天自动回到底部并恢复流式跟随。
- 设置「界面语言」两个选项在窄面板/大字号下不再上下堆叠。

## [1.2.1] — 2026-09-28

### i18n 全量迁移合入

- 三批并行迁移合入：设置与静态页（含 HTML 全量 data-i18n*）、笔记与来路、对话与资料；
  目录扩充至 903 键，主界面（顶栏/设置/历史笔记/资料侧栏/来路/对话动作/确认框）完成中英文切换。
- 新增 data-i18n-placeholder 机制并迁移 19 处输入框占位提示。
- i18n 重构为零依赖叶子模块（locale 由入口注入），Node 单测链不再受宿主模块顶层副作用影响。
- 修复迁移过程中的三处回归：errors.js 底座依赖违规（架构门禁拦截后回退）、
  notes.js/notes-list.js 局部变量 t 遮蔽导致的 new_note 工具与笔记列表渲染故障。
- 迁移规范更新：底座模块（state/dom/errors/bridge）列入不迁移清单，见 docs/i18n.md。

## [1.2.0] — 2026-09-28

### i18n 基础设施（中文/English 可切换）

- 界面语言抽象落地：**中文为源语言与键**，English 走目录、查不到回退中文，增量迁移不破版
  （规范与术语表见 `docs/i18n.md`）。
- 设置面板新增「界面语言」行（中文 / English），按用户持久化（`locale` 偏好，服务端白名单校验）。
- 试点迁移面：顶栏全部按钮的 title/aria/文本、翻页导航（含动态 title）；切换即时生效
  （广播 `alongside:locale`）、刷新保持、可往返切回。
- 时间本地化：用户可见时间戳不再硬编码时区/locale（服务端「醒来后留下的想法」页戳
  从 `Asia/Shanghai` 改为设备本地时区）。
- 测试：`test/unit/i18n.test.js`（目录完整性与回退）+ `test/regression-i18n.js`（浏览器端
  切换/持久化/往返，9 项断言），已并入 `npm test` 链（`node --test test/unit/i18n.test.js && node scripts/run-tests.cjs browser/workspace:i18n`）。

## [1.1.2] — 2026-09-28

### 商业化与合规基础

- 闭源商业许可落地：根目录 `LICENSE`、最终用户许可协议草案（`docs/eula.zh.md`）、
  隐私声明草案（`docs/privacy.zh.md`）。
- 第三方组件许可汇总 `THIRD-PARTY-NOTICES.md`（vendored 7 项 + npm 生产/开发依赖 +
  Electron 运行时，含完整许可文本；`scripts/collect-third-party-licenses.cjs` 随打包自动刷新），
  并随 Windows 安装包/便携版一同分发。
- 发布流程：git tag、本 CHANGELOG、发布产物 SHA256 校验清单
  （`npm run release:hash` → `SHA256SUMS.txt`）。
- package.json 门禁（`node scripts/verify-package-manifest.cjs`，test 链第一段）：防止清单被误改/抹掉
  （2026-09-28 曾发生 scripts 字段被本地未提交编辑整体删除、CI 与打包入口全断的事故）。

### 安全加固

- 成员令牌校验改为 timing-safe 比较（与主令牌一致）。
- 服务器形态启动日志不再每次全量打印访问令牌：仅首次生成时展示一次供保存，
  之后只显示前 8 位；完整令牌始终在 `.alongside-token`（0600）。
- 桌面版 `bridge.log` 增加轮转（5MB 滚动，保留 2 份历史）。

### 修复

- **翻页后整页布局崩坏**：翻页的 `scrollIntoView` 会级联滚动 `overflow:hidden` 的文档
  （反链区在视口高的正文区之后形成隐藏溢出），把顶栏滚出视口、反链区滚入屏内且无法滚回。
  改为只滚动正文区自身并重置文档滚动。
- **翻页箭头定位**：布局系统为箭头预留右侧轨道（箭头宽 + 8px + 滚动条位），
  箭头稳定落在纸面与滚动条之间，不再压正文或滚动条。
- **审阅开关竞态**（15002a0 回归）：关闭审阅后立即发起的修改不再因偏好持久化网络往返
  而误入提案路径；偏好保存改为乐观生效、失败回滚提示。
- 工具凭据库主密码最短长度 12 → 8 位。

### 已随 1.1.1 发布之后合入的功能（本版一并交付桌面安装包）

- 加密工具凭据库与内置 CLI 工具管理（9077fc8）、便携同级技能/CLI 发现（4366870）、
  本地 tvly 与 AnySearch 捆绑（b1d1ce7）、对话轮次撤回与恢复（9a77906）、
  右键插入双向页面链接（e0905b6）、陪伴基础的情感温度（bc5d7a1）、
  OAuth 压缩模型目录选择（edd762d）、压缩与聊天模型失败区分（3cac35a）等。

## [1.1.1] — 2026-09-27

首个 Windows 桌面发布版（NSIS 安装包 + 便携版 exe，Electron 外壳 + 内嵌桥接服务，
数据落 `%APPDATA%\alongside`，便携版落 exe 旁 `alongside-data\`）。此前以
服务器/WSL 形态分发。要点：

- Windows 桌面化：托盘、单实例、开机自启、令牌自动注入免粘贴、
  WSL 一键迁移既有数据（`docs/desktop-windows.md`）。
- 每用户持久化模型设置与界面偏好（15002a0）、独立压缩模型配置（cf9ec8a）。
- 桌面/移动文本选择菜单简化（0b9428b）、原生复制粘贴右键菜单（06f61c5）、
  确认对话框跟随阅读主题（6269307）。

## [1.1.0 及更早]

多 agent 并行开发期，未单独发版。功能面与设计决策见
[README](README.md)、[docs/product-narrative.md](docs/product-narrative.md) 与
[docs/project-assessment-2026-09.md](docs/project-assessment-2026-09.md)；
完整提交历史见 `git log`。
