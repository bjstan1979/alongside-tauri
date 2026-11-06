# Sign in with ChatGPT（OpenAI OAuth）

Alongside 1.6.2 的 OAuth 接入基于 Pi 1.4.0 的 `@earendil-works/pi-ai` 默认登录流程与
OpenAI Responses 协议转写，实现位于 `alongside-openai-oauth.js`、`alongside-openai-models.js`；
这些是**协议转写**，不是 vendored 的运行时依赖，也不读取 Pi／Codex CLI 的登录凭据或要求它们运行。
转写来源按 MIT 许可归属，许可全文见 [pi-ai 1.4.0 MIT](licenses/pi-ai-1.4.0-MIT.txt) 与
`THIRD-PARTY-NOTICES.md`。

这是非官方 ChatGPT 接入，**不是** OpenAI API Key 接口，也不复用 1.6.1 的 Google Antigravity／Gemini
凭据。是否可登录、模型权限、额度、生图能力与服务持续可用性取决于账号、订阅与上游；
没有额度绕过、账号轮换或第三方模型接入。本轮没有真实 ChatGPT 账号验收，离线／模拟测试通过
不能代替用户自行登录后的验证。

## 使用

1. 刷新页面，打开「设置 → 模型参数」，接入方式选 `Sign in with ChatGPT（OpenAI OAuth）`。
2. 点「Sign in with ChatGPT」，再点「打开 OpenAI 授权页」；在 OpenAI 页面核对所请求的权限后完成授权。
   授权请求包含 `openid profile email offline_access resource.invoke chatgpt.tokens.use.direct`，
   `resource` 为 `https://api.openai.com/v1`。
3. 自动回调成功时状态变为「已连接 ChatGPT」，页面读取内置模型目录；从「OpenAI 模型」中选择聊天模型，
   设置该模型支持的思考等级，点「保存模型参数」。
4. 若自动回调没有完成（跨设备、1455 被占用等），把浏览器地址栏里的**完整回调 URL** 复制到设置中的
   「回调地址」，点「完成授权」。URL 含一次性授权码和 `state`，不要分享；页面也不会把它写入日志。
5. 点「断开连接」删除 Alongside 为该用户保存的本地凭据。它不主动撤销 OpenAI 账号侧授权；
   如需彻底撤权，请到 OpenAI 账号的连接／权限页面操作。

自动回调地址固定为 `http://127.0.0.1:1455/auth/callback`，只监听 loopback，不能改成网页的 HTTPS 地址。
1455 可能被正在进行的 Pi／Codex CLI 登录占用；此时适配器不会接管端口，改用手动粘贴流程。不要将回调端口
公开到局域网。授权页为 `https://auth.openai.com/api/accounts/authorize`，令牌端点为
`https://auth.openai.com/api/accounts/oauth/token`。

保留原 `API Key（OpenAI 兼容）` 接入方式及配置；切换接入方式不会清掉兼容接口地址与 Key。
1.6.1 保存的 `provider:'antigravity'` 和 `/api/antigravity/*` 仅作兼容别名，正常路由是
`/api/openai-oauth/*`；旧 Gemini 模型 ID 不会作为 Responses 请求 ID 发出，OAuth 链路会回落到
`gpt-5.5`，应在设置中重新选择可用 OpenAI 模型。

## 请求、模型目录与思考等级

桥接统一调用 `POST https://api.openai.com/v1/responses`（SSE 流式），把 Chat Completions 风格的
消息、工具定义与工具续轮转换为 Responses `input`、`function_call` / `function_call_output`，
再把增量映射回 Alongside 使用的流式 `choices[].delta` 形状。ChatGPT access token 不是 `sk-` API Key；
请求不发送 `temperature`、`max_output_tokens` 或 prompt-cache 保留字段，只使用转写时验证过的兼容字段。
`user` 字段被映射为 `prompt_cache_key`；内容安全错误统一按 `CONTENT_BLOCKED` 处理，不回显上游原始错误正文。

内置目录转写自 Pi 1.4.0 **刷新后**的模型结果（`~/.pi/agent/models-store.json` 里 provider `openai`、
api `openai-responses`、type `chat`），共 **44 个聊天型号**，不含 classifier。Pi 以
`providers/data/openai.json` 为起点再向供应商刷新，因此包内快照会比 Pi 界面少几个新型号
（1.6.2 就缺了 `gpt-6.1-terra`、`gpt-5.6-cyber`、`chat-latest`，1.6.3 已补齐）。
目录只是请求 ID 与能力元数据清单，**不代表任何账号或订阅已经获得访问权限**。
目录读取不需要额外网络请求，也不保证所列型号、额度或 `image_generation` 工具对当前账号可用。

「设置 → 模型参数 → 思考等级」提供默认／低／中／高。默认不发送等级；明确选择且模型支持时，
请求带 `reasoning.effort` 与 `include:['reasoning.encrypted_content']`，推理摘要片段转换为
`reasoning_content`，在聊天的「查看思考」中默认折叠。目录不支持的等级在界面禁用，后端也拒绝；
不虚构型号或等级变体。每回合最多保留 64000 字符，不收录进笔记、不作为普通聊天历史回传；
兼容接口另使用 `reasoning_effort` 及文本 `reasoning_content`／`reasoning`／`<think>` 片段。

## 图片生成

`insert_image` 工具保留原笔记锚点插入方式；桥接 `POST /api/image` 调用 Responses 的
`image_generation` 工具，固定 `chatgpt-image-latest`、`output_format:'png'`、`quality:'medium'`，
一次一张，同一账号串行，总预算 180 秒。提示词 1–8000 字，`aspect_ratio` 默认 `1:1`，支持
`1:1 / 2:3 / 3:2 / 3:4 / 4:3 / 4:5 / 5:4 / 9:16 / 16:9 / 21:9`；不允许工具参数换模型，
也不自动回退到其它图片模型。描述、生成结果和拒绝／错误流都经过格式、MIME／魔数、Base64
与大小校验，原始上游错误或推理文本不回显到页面或日志。

生图复用已授权的 ChatGPT 账号：即使聊天仍使用 `API Key（OpenAI 兼容）`，`insert_image` 仍需要
先完成 Sign in with ChatGPT。桥接把结果保存到 `images/`，登记用户归属，返回 `{url,model}`；
`/images/` 继续校验登录身份和归属，浏览器使用图片专用 HttpOnly Cookie，不在 URL 中附加主令牌。
旧文件不改名，仅在可确定唯一归属时登记；归属不明的文件保持私有且不删除。停止生成／断线会中止上游，
断开账号或重新授权使旧操作失效；图片回到页面时还会复核工作区代际、取消信号和锚点，避免插到另一篇笔记。

## 凭据、状态与网络边界

- 所有 OAuth 与推理路由要求现有桥接令牌，按桥接用户隔离。access／refresh／id token 只存服务端
  `.alongside-openai-oauth.json`（权限 `0600`、临时文件原子替换、Git 忽略，静态路由不公开）；
  access token 到期前三分钟自动续期，并发刷新合并。退出／新授权会使旧异步请求失效。
- 状态接口只返回 `connected`、`email`、`needsLogin`、`pending`、`error`。**邮箱可能为 `null`**：
  适配器不从 `id_token` 解码邮箱，不据此推断身份。浏览器不会收到 access／refresh token。
- OAuth 使用随机独立 `state`、PKCE S256、`nonce`、10 分钟待授权期限、完整回调地址与 `client_id`
  校验；自动回调还检查 Host 为 `127.0.0.1:1455` 或 `localhost:1455`。手动回调也必须匹配
  `http://127.0.0.1:1455/auth/callback` 的 origin 与路径，且只允许一个 `code`、一个 `client_id`
  和一个 `state`。凭据文件无法安全读取时启动失败，不静默用空凭据继续。
- 桥接服务器需能访问 `auth.openai.com` 与 `api.openai.com`；远程访问网页仍应使用受信网络／HTTPS
  或安全隧道，不要把携带桥接令牌和笔记的明文 HTTP 暴露到不受信网络。原有桥接令牌、HTTPS 与
  图片鉴权边界不变，详见 [HTTPS](https.md)。
- 401／403 提示重新授权或无模型权限，429 提示额度／限流；这些提示不伪装成 Alongside 桥接令牌错误，
  也不把 OpenAI 原始错误正文或授权码写日志。

## 验证与限制

`test/unit/antigravity.test.js` 文件名保留为历史兼容名称，内容覆盖 OAuth state／PKCE／重放／过期、
按用户隔离、0600 凭据与重启加载、刷新竞态、Host 校验、1455 端口占用回退手动、Responses 请求构造、
SSE 分片／截断、工具续轮、错误脱敏、固定生图模型与比例、串行限制、图片编码与拒绝／无图响应。
相关浏览器回归使用隔离桥接、SQLite 与模拟上游；**离线／模拟（mock、fixture）测试不等于真实账号验收**。

1.6.2 本次实际跑过的门禁：`node --test test/unit/*.test.js`（590 项）、`npm run test:coverage`（677 项，
覆盖率均高于阈值）、`node scripts/run-tests.cjs integration`、11 个 browser 域、两个 mock E2E、
`depcruise`／`eslint` 与全部静态门禁；`browser/tasks:voice-local` 因本机无语音模型按设计 SKIP。

真实 ChatGPT 授权是否批准、跨设备网络能否自动回调、账号订阅是否允许所选模型与 `image_generation`、
额度与生图质量，均需用户自行登录后另行记录。2026-09／10 文档中的 Google 真实账号验收只描述当时的
旧接入，不代表 1.6.2 已通过验证。OAuth 与 Responses 协议可能变化，需要同步维护转写。

协议参考：Pi 1.4.0 `@earendil-works/pi-ai` 的 `auth/oauth/openai-chatgpt.js`、
`api/openai-responses.js`、`api/openai-responses-shared.js` 与 `providers/data/openai.json`。
上游许可：Copyright (c) 2025 Mario Zechner，[MIT 全文](licenses/pi-ai-1.4.0-MIT.txt)。
