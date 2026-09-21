# docs/ 文档与脚本索引

## 核心文档

| 文件 | 内容 |
|---|---|
| `../README.md` | 产品说明、运行方式、工具表、架构总览 |
| `design-decisions.md` | 设计决策史：每次推翻的理由（含 §11 协议引擎冻结决策） |
| `code-audit-current.md` | 当前代码审计快照（P0/P1/P2 溯源 + 修复记录） |
| `repair-acceptance-current.md` | 修复验收记录 |
| `workspace-edit-architecture.md` | 工作区编辑架构：稳定块 ID + DOM 局部事务 |
| `block_design.md` | AI Block Protocol v0.1 规范 |
| `BN_advanced.md` | 16 种高级块参考 |
| `audit-report.md` / `code-review-2026-09.md` | 历史审计与评审报告 |
| `pm-migration-plan.md` / `block_protocol_feasibility.md` | 编辑器内核迁移与协议可行性评估（历史档案） |

## 测试体系

| 路径 | 层级 | 规模 |
|---|---|---|
| `../test/*.test.js` | node:test 纯内存单测（ai-protocol / advanced-blocks / md-import） | 68 用例，<0.5s |
| `regression-2026-09.js` | 隔离桥接 E2E：token 门禁、XSS、MD 往返、**笔记删除链路** | 21 check |
| `regression-audit-fixes.js` | 隔离桥接 E2E + 假 SSE 模型：安全边界、工具链 | 58 check |
| `regression-ops-coverage.js` | 隔离桥接 E2E：edit_workspace 11 种 op、错误自愈 | 38 check |
| `_tb.js` | 回归公共底座：令牌注入 + waitSettled 防竞态 | — |
| `e2e/` | 可编程 mock 模型（mock-model.js）与环境编排（env.sh） |
| `e2e/real-full-scenario.js` | **真实模型全场景人机交互 E2E**（手动运行，需 `ALONGSIDE_API_*`）：9 类笔记 block 操作场景 + 三模式/吉祥物/主动评论，29 检查项 | — |
| `e2e/real-markdown-coverage.js` | **真实模型全格式渲染覆盖 E2E**（手动运行，需 `ALONGSIDE_API_*`）：22 种 markdown 词汇逐项断言 BN 块级渲染，24 检查项 | — |

约定：回归脚本全部在 mkdtemp 临时目录起独立桥接（新库 + 随机端口），跑完销毁，零接触真实数据与 8787 服务。真实模型用例需 `ALONGSIDE_API_*` 显式配置，否则自动跳过。

## bughunt 脚本（历史调试轮次，保留作回归素材）

- `bughunt-*.js`：第一轮浏览器深挖（AI 链路 / 撤销 / XSS / 锚点 / 标题）
- `bughunt2-*.js`：第二轮（AI 回合 / 锚点竞态 / 清理 / 深撤销）
- `bughunt5-clean.js` 等零散验证脚本
- `archive/`：更早已归档的 35 个调试脚本
- `audit-full-verify.js` / `fix-verify.js` / `pm-ops-test.js`：审计修复验证

新调试脚本命名建议 `bughunt<N>-<主题>.js`，定位为"一次性复现 + 隔离运行"；转为长期回归的用例应迁入三个 regression-*.js 之一。

## CI

`.github/workflows/ci.yml` 在 push/PR 时跑全量 `npm test`（约 2-4 分钟）；本地提交钩子（build + 单测快速档）用 `git config core.hooksPath scripts/githooks` 启用。
