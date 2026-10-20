# 可靠性验收对照（3d08ecc 后续强化）

> 测试入口迁移说明：下文命令已换为当前重跑入口；历史结果与证据仍只属于原记录，不表示新入口已重新执行。当前迁移验证见 [test-refactor-verification.md](test-refactor-verification.md)。

这是范围对照，不是“九项全面完成”的声明。测试证据必须与被测版本对应。

| 原建议 | 实现/入口 | 已有证据 | 剩余限制 |
|---|---|---|---|
| 1 名称与参数 | `test/integration/bridge-longrun.test.js` 动态秒数；`test:bridge-soak` / `:30m` | smoke 与此前5m/30m运行 | npm 秒数脚本用 POSIX 环境赋值，原生 Windows 可直接设置环境后运行 Node |
| 2 启动性能 | `alongside-bridge-schema.js` `[startup] schema.*`；书架收敛快路径 | schema 迁移、书架回归；当前合成基准 | 未覆盖完整桌面启动各阶段；不应按 schema version 跳过所有数据修复 |
| 3 规模基准 | `scripts/bench-schema-startup.cjs` | 合成已收敛1k/10k/50k/100k成功 | 单次测量，非完整历史迁移矩阵；尚缺重复、二次启动、WAL大小；ready=false当前未设失败退出码 |
| 4 soak 报告 | JSON计数、RSS、延迟、每10秒进度 | 之前30m记录63381成功写入、0未预期错误 | RSS按请求而非等时间采样且跨重启；无独立HTML报告和恢复耗时统计 |
| 5 关联与持久化 | hash、integrity_check、UID/书架/revision/client_id检查；严格TRUNCATE返回值和重新打开校验 | 强化15秒真实Bridge通过 | revision/message表在此负载可能为空；不证明所有业务写入，也不模拟断电 |
| 6 真实provider | `node test/e2e/real-review-stream.js` → `real-review-stream.js` | 隔离临时库 + 真实浏览器；先断言首个可见回答/内容，再 stop/reload/complete；有 reasoning SSE 时保留 reasoning 面板断言，`gpt-6.1-sol` 隐式 reasoning 仅记录可选 `completion_tokens_details.reasoning_tokens`，不宣称 UI 有思考文本；严格拒绝 GLM | 不是工具调用+Bridge重启全链路；不属于默认无凭据测试链；HTTP/page errors 仍严格失败，需逐 URL 诊断已知错误 |
| 7 跨平台指标 | Linux `/proc` RSS；`rssAvailable=false`显式降级 | Linux/WSL运行 | 未实现Windows/macOS原生采样，不能把缺失指标称为内存验收 |
| 8 错误分类 | 严格transport cause白名单；HTTP错误/超时不计为断链；proxy响应到达计数；要求故障确实发生 | 强化15秒：cancel/drop各203，kill1，0未预期错误 | 证明客户端abort与代理回收，非取消生产后台任务；串行负载，无多用户并发 |
| 9 既有日志完善 | 复用console→桌面bridge.log及schema阶段日志；`docs/upgrade-policy.md` | 隔离Bridge启动日志 | 尚缺统一诊断导出、bundle版本、错误分类和恢复计数；日志分享前仍需人工脱敏 |

## 本轮新增严格条件

- 长测必须实际发生取消/断链，10秒以上必须执行一次SIGKILL及恢复。
- 取消前必须已收到Bridge上游响应；返回HTTP响应或取消超时不得冒充成功。
- 断链必须记录proxy真正销毁连接，并由客户端观察socket transport错误；HTTP 5xx及超时不合格。
- 每组故障后proxy正常查询必须返回200。
- crash窗口只允许已知连接错误；断言失败/HTTP错误不再豁免。
- 停止Bridge后检查checkpoint busy=0、log=0、checkpointed=0，再重新打开检查完整性和内容。
- SQLite `synchronous=NORMAL`仍是生产策略；这些断言不能推出断电不丢数据。

## 目录性能对照

`catalog()`以Map一次分组，保留SQL返回顺序及空书架。`test/unit/bookshelf-catalog-scale.test.js`用计数证明100k笔记仅读取100k次分组键，并测试与旧算法一致。

`node scripts/bench-bookshelf-catalog.cjs`使用真实内存SQLite查询、10k书架/100k笔记。一次本机测量：新SQL+分组316ms，移除Map的旧分组单独103679ms。它是合成对照，非用户真实库的API延迟保证；默认旧算法对照可能需要数分钟。

## 发布判断

当前证据支持本地单用户的基础稳定性和受控发布，不支持无限期运行无泄漏、任意存储故障不丢数据或多人高并发承诺。之前30分钟结果属于旧断言版本，不能替代强化版本验收。
