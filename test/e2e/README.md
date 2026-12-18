# test/e2e/ — 端到端脚本（mock 模型 + 真实模型）

本层脚本路径与独立运行方式在重构中保留；统一 `run-tests` 目标仅覆盖 unit/integration/browser，E2E 按下表直接执行。
两类脚本混在一起，区别只在要不要真实 API：

- **自带 mock 模型，可自动跑** —— 已在 `test:chain` 里，见下表「链」列。

真实模型、TTS 与联网调用可能产生费用，需人工确认账号/预算并显式 opt-in，遵循 [真实模型测试政策](../../docs/real-model-testing.md)。不要将 mock 链通过或缺凭据跳过记作真实模型验证通过。Windows 打包验证另见 [windows/README.md](../windows/README.md)，不属于自动 E2E。
- **需要真实模型/授权，手动跑** —— 不进任何链，跑之前要自己配好凭据。

| 脚本 | 链 | 怎么跑 | 说明 |
| --- | --- | --- | --- |
| `mock-model.js` | — | 不单独运行 | 可编程 mock 模型（按用户消息标记返回真实 `tool_calls`，SSE 流式），被下面的脚本 spawn |
| `real-gen-lock.js` | 是 | `node test/e2e/real-gen-lock.js` | 生成中锁定正文编辑。名字带 real 但**自带慢速 SSE mock**（~2.8s 锁窗口），不需要真实 API |
| `real-proposal-autosave.js` | 是 | `node test/e2e/real-proposal-autosave.js` | 提案预览期的自动保存 agency-leak 回归，用 `mock-model.js` |
| `real-full-scenario.js` | — | `ALONGSIDE_API_BASE=… ALONGSIDE_API_KEY=… ALONGSIDE_MODEL=… node test/e2e/real-full-scenario.js` | 真实模型全场景人机交互 |
| `real-companion-quality.js` | — | `node test/e2e/real-companion-quality.js` | 真实模型多轮陪伴对话，使用测试配置，产生调用费用。可在命令后指定场景名，见 [复测方法](../../docs/companion-quality.md) |
| `real-markdown-coverage.js` | — | 同上 | 真实模型创建全格式笔记的渲染覆盖 |
| `real-review-stream.js` | — | `node test/e2e/real-review-stream.js` | 真实厂商的流式审阅冒烟（opt-in，一次性运行时，证据脱敏） |
| `real-review-capability.js` | — | 不单独运行 | 被 `real-review-stream.js` require 的能力探测与 SSE 解析 helper |
| `real-reply-readout.js` | — | `ALONGSIDE_REAL_READOUT_AUTHORIZED=1 node test/e2e/real-reply-readout.js` | 真实 TTS 与真实 WebAudio 的回复朗读验收，无任何 mock |
| `real-multipage-proposals.js` | — | `ALONGSIDE_REAL_MULTIPAGE_AUTHORIZED=1 node test/e2e/real-multipage-proposals.js` | 真实模型多页提案；必须先人工检查生产构建再授权，只用合成内容，运行时 0700 |
| `env.sh` | — | `source test/e2e/env.sh` | 起一个临时桥接供上面的脚本复用的环境脚本 |

授权类脚本（`*_AUTHORIZED=1`）的那道环境变量不是形式：它要求跑之前人工确认被测的是检查过的
生产构建，且清楚这一轮会产生真实的模型/TTS 调用与费用。别在 CI 或批处理里绕过它。

注：`eslint.config.mjs` 对本目录关掉了门禁（`test/e2e/**` 在 ignores 里），
`scripts/check-tb-binding.cjs` 的 SKIP 也包含 `e2e`——这里是视口自动化夹具，不是门禁对象。
