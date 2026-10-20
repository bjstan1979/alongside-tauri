# 测试与验收

所有命令在仓库根目录运行。测试按目录分层；不再为每个回归套件保留一条 npm 脚本。实际入口以 [package.json](../package.json) 和 `node scripts/run-tests.cjs --list` 为准。

## 分层与常用命令

| 层 | 内容 | 命令 |
| --- | --- | --- |
| `unit/` | 不启动桥接或浏览器的 Node 单元/契约测试 | `npm run test:unit` 或 `node scripts/run-tests.cjs unit` |
| `integration/` | 较重的 `*.test.js`（部分使用浏览器）及 `services.js` 服务域 | `npm run test:integration` 或 `node scripts/run-tests.cjs integration` |
| `browser/` | 按功能域组织的浏览器回归 | `npm run test:browser` 或 `node scripts/run-tests.cjs browser` |
| `e2e/` | mock 模型自动 E2E 与真实模型手动验收 | 见 [e2e/README.md](e2e/README.md) |
| `manual/` | 真人走查、真实模型、Electron、本机 CLI | 见 [manual/README.md](manual/README.md)，不进入自动链 |
| `windows/` | 已打包 Windows 产物验证 | 见 [windows/README.md](windows/README.md)，不进入自动链；`npm run test:windows` 只打印说明 |

根目录只放共享 helper、被引用的夹具和数据，不新增测试入口。`integration/` 的分类不是“绝不使用浏览器”；与 unit 的关键区别是进程/运行代价。

```bash
npm test                         # 报告器包装的完整本地链（构建、静态门禁、覆盖率、服务域、浏览器域、两个 mock E2E、包校验）
npm run test:fast                 # 静态门禁 + unit 和 integration 的全部 *.test.js
npm run test:smoke                # 精选浏览器冒烟，不代表全量通过
npm run test:coverage             # c8：unit + integration 的 *.test.js
node scripts/run-tests.cjs integration --only tests
node scripts/run-tests.cjs integration --only domains
node scripts/run-tests.cjs unit/context integration/bookshelves
node --test test/unit/context.test.js test/integration/bookshelves.test.js
```

`test:fast` **包含 unit + integration**，不能等同于 pre-commit：提交钩子的测试层仍只跑 `test:unit`（另有构建、静态门禁和产物校验）。pre-push 按改动面选目标，不代替 `npm test`。链以 `&&` 串联，某段失败不说明后续已运行；应单独补跑未执行目标并记录结果。覆盖率阈值由 package.json 定义（lines 77 / functions 80 / branches 75），不因目录迁移而降低。

## 目标语法与单套件重跑

```bash
node scripts/run-tests.cjs --list
node scripts/run-tests.cjs browser/pages
node scripts/run-tests.cjs browser/pages:title-xss,draft-base
node scripts/run-tests.cjs browser/chat:chat-controls browser/data:model-config
node scripts/run-tests.cjs browser/editor:md-roundtrip -- --bless
```

语法为 `<层>`、`<层>/<文件名去扩展名>` 或 `<层>/<域>:<套件名>[,<套件名>...]`。`*.test.js` 目标不带 `:套件`。同次调用可列多个目标，同域套件会合并为一次域运行；`--only tests|domains` 筛选测试文件/域。`--` 后参数仅传给域套件；`--bless` 会重锁黄金语料，必须人工审查 diff，不是常规验证开关。

域文件也可直接运行：

```bash
node test/browser/pages.js --list
node test/browser/pages.js --suite title-xss,draft-base
node test/browser/editor.js --suite md-roundtrip -- --bless
```

浏览器依赖包含系统 Chrome 与部分套件使用的 Playwright Firefox；HTTPS 还需 OpenSSL。先安装锁定依赖并构建，不要把 mock 通过解释成真实供应商、账号额度或本机扬声器验证通过。

## 隔离、共享浏览器与诊断

每个域内套件仍在**独立子进程**执行，使用各自桥接、临时数据库与端口；共享的仅是浏览器进程，不是数据库或页面状态。套件按域内顺序执行，通过 `_tb` 连接共享浏览器并使用独立上下文。自带启动参数或直接调用 browser launch 的套件可仍自起浏览器；共享连接失败也可回落自起。不要连接日常 8787 服务或真实笔记库。

默认共享开启；比较开关时用同一目标、同一依赖与无其他测试清理干扰的环境，分别记录结果和耗时：

```bash
# POSIX shell；PowerShell 可先设置 $env:ALONGSIDE_SHARE_BROWSER = "0" 或 "1"
ALONGSIDE_SHARE_BROWSER=1 node scripts/run-tests.cjs browser/pages
ALONGSIDE_SHARE_BROWSER=0 node scripts/run-tests.cjs browser/pages
```

| 环境变量 | 作用 |
| --- | --- |
| `TEST_CONCURRENCY` | 域目标并发数，默认 2、上限 4；Node 测试文件先合成独立批次执行 |
| `TEST_TARGET_TIMEOUT_MS` | 统一运行器单目标硬超时，默认 1200000 ms |
| `TEST_SUITE_TIMEOUT_MS` | 域内单套件硬超时，默认 300000 ms |
| `TEST_VERBOSE=1` | 域内成功套件也输出完整日志 |
| `ALONGSIDE_SHARE_BROWSER=0` | 关闭域内浏览器共享，用于隔离干扰排查 |

超时和退出回收所属子进程树，不要用全局 `pkill chrome` 干扰别的运行。截图和日志保留在本轮专属临时目录；失败先保留证据再归因。

## 新增测试/套件

1. 纯函数/契约新增到 `unit/*.test.js`；会启动桥接/浏览器或较重的 Node 测试放 `integration/*.test.js`。运行器按目录发现，无需新增 per-suite npm 命令。
2. 浏览器回归加入对应 `browser/<域>.js` 的 `defineDomain` 套件表；服务域加入 `integration/services.js`。每项提供唯一套件名、`origin` 和 `run(require, __dirname, __filename)`。新域沿用现有域包装（浏览器域 `{ browser: true }`），并确认 `--list` 能发现它。
3. 使用 `_harness.js`、`_tb.js`、`_ports.js`、`_server-files.js` 公共底座，显式清理桥接、浏览器上下文与临时数据；异常路径也必须清理。迁移阶段保留原断言/套件正文，修正文档命令不应顺手重写断言。
4. 需要真实模型、桌面或本机二进制的脚本放手动层，并在该层 README 登记前提、命令与费用/授权要求。Windows 打包验证独立登记，不能混入自动链。
5. 执行新增目标及 `node scripts/check-test-registry.cjs`、`node scripts/check-fixture-reuse.cjs`、`node scripts/check-tb-binding.cjs`、`node scripts/check-push-suites.cjs`；如变更影响推送触发面，同步维护触发表。对新套件审查共享浏览器开/关和失败清理边界。

## 维护工具与手动费用边界

```bash
node scripts/clean-test-tmp.cjs          # TTL 清理，默认两小时前残留
node scripts/clean-test-tmp.cjs --dry    # 只统计
node scripts/clean-test-tmp.cjs --all    # 全清；有测试运行时不要执行
npm run bench:tenant                   # 租户隔离审计工具
npm run bench:perf                     # 性能基准
npm run test:bridge-soak -- 1800  # 手动 30 分钟 chaos soak
```

真实模型/TTS 可能产生费用，必须明确 opt-in 并遵循 [真实模型测试政策](../docs/real-model-testing.md) 和各脚本授权开关；提供凭据本身不等于允许无人值守批量调用。Windows 和 manual 层不被 `npm test`、fast 或 smoke 自动执行。

迁移的逐套件新旧对照、共享浏览器开关、失败归因与未执行项由 [测试重构验证报告](../docs/test-refactor-verification.md) 记录；该报告由验证工作补齐。本指南只描述入口和隔离契约，不声明全量验证通过。
