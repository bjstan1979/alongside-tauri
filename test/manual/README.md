# test/manual/ — 真人走查与本机依赖的手动验收

这一层**不进任何自动链**：要么耗时不可控（真实打字时序、真实模型），要么依赖本机环境
（桌面会话、本机二进制）。每项都由人手动跑、人看结果。

真实模型/真实 mmx 调用可能产生费用，必须先人工确认模型、账号与预算并显式选择运行；配好凭据不是无人值守批量调用的授权。遵循 [真实模型测试政策](../../docs/real-model-testing.md)，不要用生产笔记作为测试数据。统一目标运行器只发现 unit/integration/browser，手动层不会被 `npm test`、fast、smoke 调度。

| 脚本 | 怎么跑 | 前提 | 验证什么 |
| --- | --- | --- | --- |
| `human-features.js` | `node test/manual/human-features.js` | 本机 Chrome | 人类视角全流程走查：真实打字（含 markdown 快捷键）、真实滚轮、真实右键、真实点击；工具型功能经真实聊天回合（mock 模型只负责应答）。每步截图落在 `/tmp/human-e2e` |
| `lifecycle-ai.js` | `node test/manual/lifecycle-ai.js` | `~/.config/alongside/test.env` 配好 `ALONGSIDE_API_BASE/KEY/MODEL`，或同名环境变量 | 真实模型下的笔记生命周期验收 |
| `mmx-real.js` | `node test/manual/mmx-real.js` | 本机装有 `mmx` CLI（缺失时脚本自行跳过） | agent 调真实 mmx 生成语音的完整链路。与 `browser/tasks.js` 的 `voice-player` 套件互补：那条用伪 mmx 验管道，这条验真实二进制 |
| `ocr-electron.js` | `node test/manual/ocr-electron.js` | 桌面会话（真起 Electron 主进程） | Electron 主进程的外链拦截与 OCR 取图路径 |

失败判读：这几条都会把现场（截图、日志、临时目录）留在 `/tmp` 下，脚本结束时打印路径。
失败时先看现场再决定是产品回归还是环境问题，别直接当回归报。

这一层原先靠 `scripts/check-test-registry.cjs` 里的 MANUAL 豁免表登记；现在改为由本文件登记，
门禁检查「目录里的脚本」与「表里的条目」一一对应，漏写一个就红。
