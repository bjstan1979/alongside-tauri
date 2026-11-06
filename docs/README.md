# docs/ 文档与维护索引

## 目录职责

| 路径 | 用途 |
| --- | --- |
| `../src/` | 宿主、编辑器与 Markdown 可维护源码 |
| `../test/unit/` | Node 单元/契约测试 |
| `../test/integration/` | 较重的 Node 测试与 services 域 |
| `../test/browser/` | 按功能域组织的隔离浏览器回归 |
| `../test/e2e/` | mock 自动 E2E 与真实模型手动验收 |
| `../test/manual/` / `../test/windows/` | 真人、本机依赖与 Windows 打包产物手动验收 |
| `../scripts/` | 开发辅助脚本、测试运行器与 Git 钩子 |
| `../vendor/` / `../bn-assets/` | 页面使用的本地依赖与字体 |

根目录 `alongside-host.js`、`alongside-md.js`、`alongside-pm.js` 及样式是发布产物，不是临时文件。数据库（含 WAL/SHM）、图片、资料、令牌、密钥和 OAuth 配置是运行数据或凭据，禁止当作测试残留清理；备份时单独妥善保管凭据主密钥。

## 核心文档

- [根 README](../README.md)：产品、运行、架构与并行 Agent 开发规范。
- [测试指南](../test/README.md)：分层、目标语法、隔离、共享浏览器及新增套件。
- [测试重构验证报告](test-refactor-verification.md)：验证工作补齐的新旧逐套件对照、开关结果、失败归因与未执行项；本索引不声明全量验证通过。
- [宿主模块](host-modules.md)、[结构化持久化](structured-persistence.md)、[编辑架构](workspace-edit-architecture.md)、[上下文完整性](context-integrity.md)。
- [多页提案](multi-page-proposals.md)、[回复朗读](reply-readout.md)、[OpenAI OAuth](OpenAI-OAuth.md)、[HTTPS](https.md)。
- [产品叙事](product-narrative.md)、[产品方向](product-direction.md)、[参与模式](companion-modes.md)、[设计决策](design-decisions.md)。
- [来路](history-browser.md)、[生命周期](note-lifecycle-design.md)、[资料共读](reference-reading.md)、[后台任务](planned-tasks.md)、[后台发酵](cognitive-fermentation.md)。
- [数据保护](data-protection.md)、[性能基线](perf-baseline.md)、[分发安全](distribution-security-review.md)、[Windows 桌面](desktop-windows.md)、[依赖升级](upgrade-policy.md)。
- [导图](diagram-theme.md)、[AI Block Protocol](block_design.md)、[高级块](BN_advanced.md)。
- [当前审计](code-audit-current.md)、[修复验收](repair-acceptance-current.md)、[项目评估](project-assessment-2026-09.md)、[历史审计](audit-report.md)、[历史评审](code-review-2026-09.md)。
- [编辑器迁移历史](pm-migration-plan.md)、[协议可行性历史](block_protocol_feasibility.md)、[第三方许可](licenses/)。

## 现行测试与工具

实际入口以 [package.json](../package.json) 与 `node scripts/run-tests.cjs --list` 为准。目录决定层级，不再为每个套件新增 npm 脚本。

| 用途 | 命令 |
| --- | --- |
| 完整本地门禁 | `npm test` |
| 快档：静态门禁 + unit/integration 的全部 Node 测试 | `npm run test:fast` |
| 精选浏览器冒烟 | `npm run test:smoke` |
| 仅 unit | `npm run test:unit` |
| 集成层 / 浏览器层 | `npm run test:integration` / `npm run test:browser` |
| 单个域 / 单套件 | `node scripts/run-tests.cjs browser/pages` / `node scripts/run-tests.cjs browser/pages:title-xss` |
| Node 测试覆盖率 | `npm run test:coverage`（unit + integration；c8 阈值 lines 77 / functions 80 / branches 75） |
| 静态门禁 | `node scripts/check-test-registry.cjs`、`node scripts/check-fixture-reuse.cjs`、`node scripts/check-tb-binding.cjs`、`node scripts/check-push-suites.cjs`、`node scripts/check-runtime-contract.cjs` |
| 依赖边界 / lint | `npx depcruise src --config .dependency-cruiser.cjs` / `npx eslint .` |

fast 不等于 pre-commit：fast 包括 integration 的 Node 测试，提交钩子的测试层仍只跑 unit（另有构建、静态门禁和产物校验）。不作未经实测的固定耗时承诺。覆盖率产物在已忽略的 `coverage/`，阈值只允许棘轮上调。

每个域内套件保留独立子进程、临时桥接与数据库，域内默认共享浏览器进程；`ALONGSIDE_SHARE_BROWSER=0` 可关闭共享排查干扰。不要修改日常笔记库或依赖正在使用的 8787 服务。截图、日志与临时配置留在任务专属目录。

Markdown 黄金语料门禁：`node scripts/run-tests.cjs browser/editor:md-roundtrip`，配合 `test/md-roundtrip-corpus.json` 做忠实/幂等/结构/黄金四层断言。重锁用 `node scripts/run-tests.cjs browser/editor:md-roundtrip -- --bless`，必须人工审查 diff。

### 共享夹具与清理

新套件使用 `test/_harness.js`、`test/_tb.js`、`test/_ports.js`、`test/_server-files.js`，不要复制手写引导。`finally` / `t.after()` 中关闭实例，失败路径也回收桥接和临时数据；截图可用 `h.artifacts()` 单独保留。夹具复用门禁按 Node 测试文件和域内套件块检查。

```bash
node scripts/clean-test-tmp.cjs          # 按 TTL 清理旧残留
node scripts/clean-test-tmp.cjs --dry    # 只统计
node scripts/clean-test-tmp.cjs --all    # 全部清理；有测试运行时不要执行
node scripts/revisions-recent.js [note_uid]
node scripts/revisions-recent.js <id> --detail
npm run bench:perf
npm run bench:tenant
npm run test:bridge-soak -- 1800
```

## 手动验收

- [manual 层](../test/manual/README.md)：真人走查、模型生命周期、真实 mmx 与 Electron。
- [Windows 层](../test/windows/README.md)：已打包产物；`npm run test:windows` 仅打印说明，不代替执行。
- [E2E 层](../test/e2e/README.md)：只有两个自带 mock 的 E2E 进入自动链，其余真实模型验收需显式手动 opt-in。

真实模型/TTS 可能产生费用；按 [真实模型测试政策](real-model-testing.md) 和脚本授权开关人工确认构建、账号、模型及预算。mock 通过不代表真实模型质量。manual 与 windows 不进入 `npm test`、fast、smoke；手动脚本目录与 README 登记由 registry 门禁双向校验。

## 临时文件与本地钩子

一次性探针、截图与日志放任务专属临时目录，不在 docs 堆积脚本；长期复现转为对应测试层的文件或域套件。历史证据路径保留其历史含义，不是当前执行入口。

项目使用本地门禁，无远端 CI。`npm install` 自动设置 `core.hooksPath=scripts/githooks`。pre-push 按改动面选 `browser/tools:ops-coverage`、`browser/tasks:tasks` 等目标，触发表由 `node scripts/check-push-suites.cjs` 校验；域文件变更可能触发同域关联规则，这是宁多勿漏的取舍。`ALONGSIDE_PUSH_SUITES_DRY=1` 查看命中不执行，`ALONGSIDE_SKIP_PUSH_SUITES=1` 显式跳过。工作区与推送树不一致时钩子拒绝执行；选择性钩子不代替完整 `npm test`。
