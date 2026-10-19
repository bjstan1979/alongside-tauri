# docs/ 文档与脚本索引

## 目录职责

| 路径 | 用途 |
|---|---|
| `../src/` | 可维护源码：宿主模块、编辑器与 Markdown 入口 |
| `../test/` | Node 单元测试 |
| `regression-*.js` | 现行隔离回归，由 `../package.json` 的测试命令调度 |
| `_tb.js` / `antigravity-fixture.cjs` | 回归公共底座与模型接入测试夹具 |
| `e2e/` / `e2e-lifecycle-ai.js` | 历史手动验收素材，使用前需复核（见下文） |
| `../scripts/` | 开发辅助脚本与 Git 钩子 |
| `../vendor/` / `../bn-assets/` | 页面实际加载的本地依赖与字体 |

根目录中的 `alongside-host.js`、`alongside-md.js`、`alongside-pm.js` 及其样式是发布产物，由页面直接加载，不是临时文件。`node_modules/` 是本地运行与构建依赖，也不作为垃圾清理。

`alongside.db*`（包括 WAL/SHM）、`images/`、`references/`、`.alongside-token`、`.alongside-secret*`、`.alongside-antigravity.json*` 是运行数据或凭据，禁止当作测试残留删除。`.alongside-secret` 是凭据加密主密钥：备份数据库时应单独妥善保管，丢失后已保存的 API Key 需重填、成员令牌需重置。

## 核心文档

| 文件 | 内容 |
|---|---|
| `../README.md` | 产品说明、运行方式、工具表、架构总览、**给并行 Agent 的开发规范（动工前必读）** |
| `host-modules.md` | 宿主模块划分、构建与兼容接口 |
| `structured-persistence.md` | 结构化笔记存储与同步状态 |
| `multi-page-proposals.md` | 多页连续修改、独立待审存储与显式应用 |
| `reply-readout.md` | 回复自动朗读、工具后说明、语音故障与验收口径 |
| `antigravity.md` | Google OAuth 与模型接入 |
| `https.md` | 自签名 HTTPS、证书信任与 HTTP 迁移 |
| `product-narrative.md` / `product-direction.md` / `companion-modes.md` | 产品取舍裁判、产品方向与陪伴模式 |
| `history-browser.md` / `note-lifecycle-design.md` | 来路浏览、修订账本与对话关联 |
| `reference-reading.md` | 图片/MD/EPUB 参考资料、共读与来源链接 |
| `planned-tasks.md` | 后台任务、定时与重启边界、右侧资料和成果 |
| `cognitive-fermentation.md` | 后台发酵：离线认知循环、碰撞源与限额 |
| `data-protection.md` | 自动备份、恢复演练与多设备迁移包 |
| `perf-baseline.md`（工具 `benchmark-perf.js`） | 性能基线数据与复跑对照（120 篇笔记规模） |
| `distribution-security-review.md` | 分发安全复审：陌生环境标准逐项结论与对外分发检查单 |
| `diagram-theme.md` | 统一导图样式 |
| `design-decisions.md` | 设计决策及推翻旧方案的理由 |
| `code-audit-current.md` / `repair-acceptance-current.md` | 审计与修复验收记录 |
| `workspace-edit-architecture.md` / `context-integrity.md` | 编辑架构与上下文完整性 |
| `block_design.md` / `BN_advanced.md` | AI Block Protocol 与高级块参考 |
| `upgrade-policy.md` | 依赖升级门禁与编辑器兼容契约 |
| `project-assessment-2026-09.md` | 2026-09 全项目评估：分维度评价与分优先级改进建议 |
| `audit-report.md` / `code-review-2026-09.md` | 历史审计与评审报告 |
| `pm-migration-plan.md` / `block_protocol_feasibility.md` | 编辑器迁移与协议可行性历史记录 |
| `licenses/` | 第三方许可声明 |

## 现行测试与工具

测试入口以 `../package.json` 为准，完整门禁为 `npm test`：构建、单元测试，再运行基础、安全、操作覆盖、工具上下文、陪伴、聊天控制、引用与收录、模式、历史、导图、数据完整性、持久化、OAuth 和宿主模块回归。单项命令可通过 `npm run` 查看。

现行回归使用独立临时桥接、测试库和测试模型服务，不应修改日常笔记库或依赖正在使用的 8787 服务。浏览器测试产生的截图、日志和临时配置应留在任务专用临时目录。`regression-md-roundtrip.js` + `md-roundtrip-corpus.json` 是 Markdown 往返黄金语料性质门禁（忠实/幂等/结构/黄金四层断言；序列化改动或 BlockNote 升级导致输出漂移时变红，重锁须 `--bless` 并人工审查 diff）；`npm run test:deps` 是宿主/编辑器依赖边界门禁（规则见 `.dependency-cruiser.cjs` 头注与 [host-modules.md](host-modules.md)）。

### 测试分层与门禁

| 层 | 命令 | 预算 | 何时跑 |
| --- | --- | --- | --- |
| L0 单元/契约 | `npm run test:unit` | < 30 秒 | 每次提交（pre-commit 已接入） |
| L0 覆盖率 | `npm run test:coverage` | < 40 秒 | 每个 PR / 发版前 |
| L0 静态门禁 | `npm run test:registry` / `test:fixture-reuse` / `test:tb-binding` | < 3 秒 | 每次提交 |
| L1 集成 | `npm run test:bridge-longrun`、`npm run test:migrate:schema` 等 | < 2 分钟 | 每个 PR |
| L2 E2E 冒烟 | `npm run test:fast` / `npm run test:smoke` | < 5 分钟 | 每次推送 |
| L3 E2E 深度 | `npm run test:chain`（78 段） | 夜间 | 每日 / 发版前 |
| L4 真实模型 | `npm run test:real-provider-smoke` 等 | 手动 | 发版前 |

覆盖率门禁由 `c8` 执行，阈值写死在 `test:coverage`（当前 lines 72 / functions 77 / branches 74，实测基线 73.4 / 78.2 / 75.6）。补测试后应上调阈值——**只允许棘轮上调，不允许下调**。覆盖率产物在 `coverage/`，已 gitignore。

### 共享测试夹具

新套件请用 `test/_harness.js`，不要再手写引导：

```js
const h = await harness.create({ token: 'my-suite', page: true });
try {
  await h.api('notes', { title: 'x', content_md: 'y' });   // 带 token，非 2xx 抛错
  await page.locator('#bInput').fill('...');                // h.openPage() 已注入 token
} finally { await h.close(); }                              // 杀桥接 + 删夹具目录
```

它替换掉过去每个套件各写一遍的四件事：

| 手写引导的问题 | harness 的做法 |
| --- | --- |
| `cpSync` 复制 41.7MB（vendor+bn-assets）→ 50 个套件单轮约 **2GB** 纯 I/O | 默认**符号链接**指向仓库（实测 68ms → 0.7ms/次，静态资源照常 200） |
| `listen(0)` → `close()` → 子进程绑定，存在 **TOCTOU 抢端口**（表现为 `bridge startup failed` 或连到别人的 bridge 拿 401） | `_ports.freePort()` bind 探测 + 进程内租约 |
| 就绪判断只要「拿到任意 200」 | `waitForBridge()` 校验 token 真的属于本实例 |
| 60 个套件不清理临时目录（曾累积 **41GB**） | `t.after()` / `h.close()` 必删；截图用 `h.artifacts()` 单独留存、由 `test:clean` 按 TTL 回收 |

`npm run test:fixture-reuse` 把这件事变成门禁：已迁移的套件退回手写引导会失败，新增手写引导超过基线（当前 102）也会失败。`--report` 看完整清单。

测试临时目录长期不清理会吃满磁盘并让后续套件随机失败：

```bash
npm run test:clean       # 清理 2 小时前的残留（安全，可在跑测试时执行）
npm run test:clean:all   # 全部清理（不要在跑测试时用）
npm run test:clean -- --dry   # 只统计
```

`revisions-recent.js` 是只读修订账本抽查工具：

```bash
node test/revisions-recent.js [note_uid]
node test/revisions-recent.js <id> --detail
```

## 手动验收素材

保留 `e2e-lifecycle-ai.js`、`e2e/real-full-scenario.js`、`e2e/real-markdown-coverage.js` 及 `e2e/env.sh`、`e2e/mock-model.js`，用于参考真实模型生命周期、完整交互和 Markdown 格式场景。它们不属于当前自动化门禁，部分环境复制清单和宿主接口已落后于模块拆分，不能视为开箱即用的现行测试。

以下脚本刻意不进 `test:chain`，但**已登记归属**，不再是"没人知道它是什么"的孤儿：

| 脚本 | 用途 | 运行方式 |
| --- | --- | --- |
| `test/benchmark-perf.js` | 性能基线（120 篇笔记） | `node test/benchmark-perf.js --json /tmp/perf.json`，对照 [perf-baseline](perf-baseline.md) |
| `test/revisions-recent.js` | 修订账本只读抽查 | `node test/revisions-recent.js [note_uid]` |
| `test/ocr-electron.js` | 真实 Electron 主进程外链拦截 | `node test/ocr-electron.js`（需桌面会话，较慢） |
| `test/e2e-human-features.js` | 真人视角全流程走查 | `node test/e2e-human-features.js`（含真实打字时序，偏慢） |
| `test/regression-mmx-real.js` | 真实 mmx CLI 语音链路 | 需本机 mmx；不存在时跳过 |
| `test/regression-multipage-proposals.js` | 多页提案连续修改 | 已纳入 `test:pages-misc`（agent 单轮多页暂存契约） |

`test/regression-workspace-ui.js` 同样不在链内：它的移动端气泡高度断言（24vh cap）与当前双栏布局不一致，需先修断言再接入。已接入链内的孤儿修复见 `test:vendor-import`（Word/DOCX 导入，31 断言）与 `test:ocr`（移动端浮层、夜间打印、SVG 转 PNG 安全）。

使用前须复核隔离实例的依赖、当前接口、浏览器与失败清理路径，并显式提供测试模型配置；不要指向生产服务。真实模型配置的现行政策（仅测试入口，不限制产品模型）见 [real-model-testing.md](real-model-testing.md)：当前 canonical acceptance model 为 `gpt-6.1-sol`，`glm-5.3-flash` 严格拒绝，缺省模型自动采用 canonical。未配置模型时也不要假定所有脚本都会自动跳过。`e2e/env.sh` 始终只启动 mock 模型，不迁移 provider 配置。

## 临时文件约定

- 一次性探针、排障截图和日志放到 `mktemp -d /tmp/alongside-<主题>-XXXXXX` 创建的目录，不再在 `docs/` 堆积 `bughunt` 或 `archive` 脚本。
- 值得长期保留的复现转为 `test/` 单测或 `regression-*.js`，并接入测试命令；设计结论写入对应文档。
- 旧一次性调试脚本及 `e2e/final-state.png` 已从工作树移除，可从 Git 历史找回。历史审计报告中的旧路径是当时的证据，不代表现行执行入口。

## 门禁

本项目不使用远端 CI（GitHub Actions 对私有仓按分钟计费，已停用）。全量门禁只有本地 `npm test` 链。本地钩子（`git config core.hooksPath scripts/githooks`，`npm install` 会自动设置）分两档：**pre-commit** 跑构建、单元测试与产物同步校验（< 10 秒）；**pre-push** 按改动面条件触发对应 Playwright 套件——改动 `src/host/proposals.js`、`src/host/materials.js`、`alongside-proposals.js` 等提案／资料区文件时跑 `npm run test:ops`，改动 `alongside-tasks.js`、`alongside-task-session.js`、`src/host/task-form.js` 等后台任务文件时跑 `npm run test:tasks`，其余改动不触发。套件跑的是工作区，推送树在这些文件上与工作区不一致时 pre-push 直接拒绝（与 pre-commit 的分歧拦截同源）。触发清单自身由 `npm run test:push-suites` 静态校验（路径改名后失效、套件脚本改名、钩子丢了可执行位都会红），免得改名后静默失去覆盖。这是为了堵住「产品改了、套件断言没跟着改」的静默漂移（238b7c6 废掉 regression-tasks 断言、de3d049 废掉 test:ops F1b/F3b/F4，两个提交都静默过了钩子）。`ALONGSIDE_PUSH_SUITES_DRY=1` 只看命中不执行，`ALONGSIDE_SKIP_PUSH_SUITES=1`（或 `git push --no-verify`）显式跳过。钩子只覆盖这两处高回归面，改动是否全绿仍取决于提交者是否跑过完整 `npm test` 链。
