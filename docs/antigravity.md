# Google Antigravity OAuth

Alongside 的服务端适配器参考 [pi-antigravity](https://github.com/Rahularya01/pi-antigravity) 的 OAuth、项目/模型发现和原生 Gemini 请求协议。参考本机启用的 `0.8.0-local.6-pi086-source-5365019` 下游源码；不依赖 Pi 进程，不读取或导入 Pi 的账号凭据。

这是非官方 Google 集成，不是 Gemini API Key 接口。使用自己的获授权账号；是否能登录、可用模型、额度及服务持续可用性取决于 Google。没有额度绕过、账号轮换或第三方模型接入。第一版仅支持 Gemini 文字对话和 Alongside 现有工具；图片生成仍走原有桥接路径。

## 使用

1. 刷新页面，打开设置 → 模型参数 → Google Antigravity（OAuth）。
2. 点“登录 Google”，再点“打开 Google 授权页”。在 Google 页面核对请求的权限并完成授权。
3. 回到 Alongside，选择账号返回的 Gemini 模型，点“保存模型参数”。模型列表来自实时目录，不保证任何固定型号或套餐可用。
4. 若从另一台电脑访问，或者 Pi 占用了本机 51121 端口，自动回调可能无法完成。Google 跳转到 `http://localhost:51121/oauth-callback?...` 后，复制完整地址，在 Alongside 的回调输入框粘贴并点“完成授权”。即使 localhost 显示无法连接/校验失败也可复制；不要把一次性回调地址发送给他人。

保留原 OpenAI 兼容接口及 API Key；切换接入方式不会清掉原配置。原提供商的历史工具回合转成文本上下文，不冒充 Gemini 签名。Gemini 自己的工具调用签名随对话持久化，并原样用于续接。

## 凭据和网络边界

- 所有 OAuth 和推理路由要求现有桥接令牌，按桥接用户隔离。Google 访问令牌、刷新令牌只存服务器 `.alongside-antigravity.json`，权限 `0600`，原子替换，Git 忽略，静态路由不公开。
- 浏览器只持有原有桥接令牌、提供商选择、模型 ID 及授权期间的一次性回调信息；不会收到 Google access/refresh token。原 API Key 仍按既有设计存本机浏览器。
- OAuth 使用随机独立 state、PKCE S256、10 分钟待授权期限及完整回调地址校验。自动回调只监听 `127.0.0.1:51121`，端口占用时退回手动粘贴，不终止 Pi。不要将回调端口公开到局域网。
- 访问令牌到期前一分钟自动续期；同账号并发请求合并续期。退出/新授权会使旧异步操作失效，不允许旧请求恢复已删除的凭据。
- “断开连接”删除 Alongside 此用户的本地凭据，不主动撤销可能由其它客户端使用的 Google 授权。需要彻底撤权时去 [Google 账号连接管理](https://myaccount.google.com/connections)；相同 OAuth 客户端的其它应用可能也受影响。
- 请求沿用上游公开的 installed-app OAuth client；这不是用户个人密钥。可在服务端环境设置 `ALONGSIDE_ANTIGRAVITY_CLIENT_ID` 和 `ALONGSIDE_ANTIGRAVITY_CLIENT_SECRET` 替换，客户端注册需支持相同的 loopback redirect。不得将自建私有客户端秘密写入前端。
- 桥接服务器需能访问 Google OAuth、userinfo 和 Cloud Code 端点。保持原桥接安全边界；远程访问应使用受信网络/HTTPS 或安全隧道，勿把携带桥接令牌、回调和笔记的明文 HTTP 暴露到不受信网络。
- 不把 Google 原始错误正文或授权码写日志；账号无权限、额度耗尽、授权失效分别给出可操作的提示。Google 401 不伪装成 Alongside 桥接令牌错误。

## 验证与限制

`node --test test/antigravity.test.js` 覆盖 state/PKCE/重放/过期/账号隔离、凭据权限和重启加载、刷新竞态、原生 JSON Schema 和工具签名、UTF-8/SSE 分片及截断错误。另以真实 loopback HTTP 验证自动回调、Host 校验和端口冲突退回手动；若 51121 已被其它应用占用则此项明确跳过，不接管对方端口。

`npm run test:antigravity` 使用真实 Chrome、临时桥接/数据库和模拟 Google 上游，覆盖完整手动 OAuth UI、模型选择、原有 API Key 配置保留、工具续接/历史恢复、停止生成、额度/截断错误、凭据不泄漏及桌面/窄屏截图。模拟模块只通过测试子进程 preload 注入，生产接口没有 mock/任意上游地址选项。

真实 Google 授权是否批准、跨设备网络能否自动回调以及账号真实模型可用性需要用户自己完成登录后验证。模拟测试通过不等于真实 Google 推理验收。OAuth 和私有 Cloud Code 协议可能变化，需要同步维护。

协议参考：[Google installed-app OAuth / PKCE](https://developers.google.com/identity/protocols/oauth2/native-app)、[Gemini function calling](https://ai.google.dev/gemini-api/docs/function-calling)。上游授权声明见 [MIT 许可证](licenses/pi-antigravity-MIT.txt)。
