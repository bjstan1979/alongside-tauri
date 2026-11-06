# 网络搜索、提取与安全拦截恢复

`web_search → POST /api/search → tvly search --json`；`web_extract → POST /api/extract → tvly extract --json`。
CLI 使用 `execFile` 参数数组（无 shell），位置参数前插入 `--`。固定JSON输出，不允许客户端传入output文件路径、密钥、命令或可执行路径。

## 参数

搜索请求支持 `query`、`max_results`（0–20，默认5）、`search_depth`（ultra-fast/fast/basic/advanced，兼容depth）、`topic`（general/news/finance）、`time_range`（day/week/month/year）、`start_date`/`end_date`（YYYY-MM-DD）、`include_domains`/`exclude_domains`（域名数组）、`country`、`include_answer`（basic/advanced）、`include_raw_content`（markdown/text）、`include_images`、`include_image_descriptions`、`chunks_per_source`（1–3，非ultra-fast）、`client_name`。

提取支持 `url` 或 `urls`（互斥，最多20个HTTP(S)地址，无内嵌登录凭据）、`query`、`chunks_per_source`（1–5，需query）、`extract_depth`（basic/advanced）、`format`（markdown/text）、`include_images`、`timeout`（1–60秒）、`client_name`。未知字段/无效类型/日期/范围会返回400，而非静默忽略。

HTTP成功返回 `{result,raw}`，前者为结构化对象，后者是同一对象的JSON兼容文本。结果最多20项，保留标题/URL/评分/发布日期；单次正文共20万字符、每条搜索content最多2万、每页raw_content最多10万，答案最多1.6万。图片为URL/描述，不自动下载进多模态上下文。超限标记 `truncated` 和 `limit_notice`，未提供部分不可视为已读；可按URL分批再读。不再裁成前4条、每条250字符。CLI输出缓冲16MiB、90秒进程超时，编码后结果大于900000字节明确失败，避免工具记录无法落库。

## 安全恢复而非绕过

- Tavily拒绝内容时，返回中性的 `CONTENT_BLOCKED` 工具错误，不把CLI原始错误/命令/凭据输出给模型。该工具链本轮不再执行搜索/提取重试。认证、限流、超时另行报告，不伪造结果。
- 上游明确返回 SAFETY／PROHIBITED_CONTENT 等标记（历史 Google 链路曾出现，检测规则仍保留）或 content_filter／content_policy_violation 等，统一成 CONTENT_BLOCKED；规则由 `alongside-web.js` 的 `isContentBlocked` 判定。普通422、401、网络失败不自动当成内容安全事件。
- 收到模型内容安全拦截后，停止本轮，不自动修改关键词或重新请求。按用户、笔记、session、turn_id写入 `context_excluded_turns`；messages原文保留，来路/笔记不变。该轮包括用户消息、工具调用和资料，不再自动带入后续模型输入。
- 使该会话context_views失效并推进CAS版本，拒绝旧窗口迟到缓存写入；下次从其他原始消息重建。刷新后的模型输入也遵守隔离。界面明确告知隔离，可继续其他讨论。
- 这不是禁词替换或降低模型安全设置。新请求仍可能被上游拒绝；如果隔离落库失败，会如实提示，当前页面下次调用先重试隔离写入，不重发被拒请求。外部资料及用户手动重新引用的资料仍需遵守提供方规则。

服务端认证由tvly已有登录配置或TAVILY_API_KEY提供。默认 `~/.local/bin/tvly`，可设置ALONGSIDE_TVLY_BIN。切换 Tavily 认证无需重新进行 ChatGPT 授权，也不影响另存的兼容接口配置。原始查询及URL会交给Tavily，结果会进入所选模型的上下文；不读取用户日常浏览器登录态。

后台任务的search_web复用同一搜索参数与CLI，任务extract_web仍为独立受限公共网页读取器，和前台web_extract不同。任务原有计费不确定确认及执行预算不变。

验证：`node scripts/run-tests.cjs browser/tools:web-search`（隔离CLI/模型fixture和真实Chrome），`node --test test/unit/web-search.test.js test/unit/context.test.js test/unit/antigravity.test.js`（末项文件名保留为 1.6.1 兼容名，内容按 OpenAI OAuth 适配）；真实搜索/提取另做小规模公开资料烟测。合成拦截验证不是实际敏感内容攻击，也不保证任意服务的私有错误格式均被识别。
