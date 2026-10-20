# Alongside 测试集重构工程文档

> 项目内规范版本。依据原始 `/tmp/test/Alongside测试集重构工程文档.md`、当前测试入口及本轮实际日志整理。**结构迁移、门禁与使用文档已落地；675 项 Node 测试与覆盖率、单侧失败双方各两次复跑及93套件交付表已完成；共享开关对照已完成并记录共享模式限制，平台/可选模型项明确列为未执行，不宣称“所有平台全部通过”。** 最终实测指标由[验证报告](test-refactor-verification.md)继续补齐；本文件不把预期数量当作通过数量。

## 1. 范围与不变量

本次是 **test-only 重构**：允许修改测试、helper、运行器、测试门禁、Git hooks、npm/ESLint 测试配置及相关文档；不修改产品实现，不从快照导入生产源码、生成 bundle 或生产 SQLite。本文整理自身只涉及本文件与原始工程文档顶部状态说明。

目标是按代价分层、按功能域收敛入口，在保留断言的前提下减少重复执行和浏览器启动成本，而非降低门槛或修产品来让测试变绿。

- 原有 87 个 `*.test.js` 分为 74 个 unit 与 13 个 integration；这些是**迁移基数**，后续增加的基础设施测试不能混进原有迁移数量。
- 原有 93 个独立回归脚本归入 12 个域：11 个 browser 域及 `integration/services.js`。
- 验证报告记录：相对干净 HEAD `48bc93855a5a38df6ee9789fa5375a34b52ef55d`，原有 93 个域套件与 87 个 Node 测试无断言丢失；85 个域正文逐字一致，8 个只去掉 shebang。路径与测试基础设施修正另行记录，不借此宣称最终运行全部通过。
- 每个套件仍使用独立子进程、桥接、临时数据库、端口和浏览器上下文；共享的只是 BrowserServer。不得连接日常服务或真实笔记库，不得全局 `pkill chrome` 干扰其他测试。

原文的 208 → 114 文件、118 → 26 脚本、611 条断言等数字属于 WIP 快照历史，不是当前最终统计。后来新增基础设施测试、恢复工具入口，不能继续照抄为交付指标。

## 2. 已落地的结构与运行入口

| 目录 | 职责 | 入口/边界 |
| --- | --- | --- |
| `test/unit/` | 不启动桥接或浏览器的纯函数、单元与契约测试 | `npm run test:unit`；pre-commit 的测试层 |
| `test/integration/` | 较重 Node 测试及 services 域 | `npm run test:integration`；部分 Node 测试确实使用浏览器 |
| `test/browser/` | pages、media、references、chat、tools、editor、workspace、companion、tasks、security、data | `npm run test:browser` |
| `test/e2e/` | mock 自动 E2E 与真实模型 opt-in 脚本 | 依该层 README 区分，不能整层宣称已跑 |
| `test/manual/` | 真人、真实模型、Electron、本机二进制 | 人工 opt-in，不进自动链 |
| `test/windows/` | Windows 打包产物验收 | 人工执行；`test:windows` 只输出说明 |
| `test/` 根 | 公共 helper、被引用夹具与数据 | 不新增测试入口 |

13 个原始 integration 文件：`apifetch-abort`、`bookshelves`、`bridge-body-limits`、`bridge-cas-save`、`bridge-longrun`、`bridge-safety`、`companion-cares`、`harness-lifecycle`、`html-import-security`、`model-proxy`、`note-proposals`、`schema-migrations`、`script-audit`。skills、voice-download 虽有等待但不启动桥接/浏览器，仍留 unit。

```sh
npm run test:fast                    # 静态门禁 + unit/integration 全部 *.test.js
npm run test:smoke                   # 精选冒烟，不代表全量
npm test                            # 含构建、覆盖率、域、两个 mock E2E 和包校验的完整链
node scripts/run-tests.cjs --list
node scripts/run-tests.cjs integration --only tests
node scripts/run-tests.cjs integration --only domains
node scripts/run-tests.cjs browser/pages:title-xss,draft-base
node test/browser/pages.js --suite title-xss,draft-base
```

`test:fast` 不等于 pre-commit；pre-push 按改动面选目标，也不等于完整验收。链使用 `&&`，前段失败时后段并未执行，需补跑并记录。原来 coverage 后显式重跑 8 个 Node 测试的重复入口已收敛：coverage 跑 Node 文件，integration 链段仅跑域。

命令细节、新增套件流程及手动层边界以 [test/README.md](../test/README.md) 为准。旧脚本到域的逐项历史对照保留在原始工程文档附录；当前可执行目标以 `--list` 和域 `origin` 为准，不另造可能失真的登记表。

## 3. 运行器、门禁和文档收尾

以下工程工作已落地，不再沿用原文“4/5 门禁完成、缺 espree 无法运行”的历史状态：

- `_domain.js` 保留原套件执行语义；`run-tests.cjs` 提供层/域/套件目标，同域请求合并、并发限制、逐套件与逐目标超时。
- suite 默认 300 秒、target 默认 20 分钟；报告器按链设置更长段超时。中断、超时及退出路径回收所属嵌套进程组，静态发现不执行套件正文。
- registry、fixture-reuse、push-suites、tb-binding、runtime-contract 五个静态门禁及 manifest 链完整性检查已收尾；门禁负例覆盖拒绝违规、解析错误及失效目标，不能只看正常仓库的绿灯。
- ESLint 路径与 hooks 已按新布局更新；pre-push 使用域目标，影响面可能比原单文件宽，属宁多勿漏的取舍。
- `test/README.md`、e2e/manual/windows 三层 README、相关使用命令与 CHANGELOG 已更新；WIP 快照的说明不再作为项目当前状态。
- `bench:tenant` 已恢复为 `node scripts/tenant-audit.cjs`，不再待用户决定是否找回；`bench:perf` 等维护入口保留。
- 清理使用 `node scripts/clean-test-tmp.cjs [--dry|--all]`。运行测试时不要执行全清。
- `test:bridge-soak` 已改用跨平台 Node 包装器：`npm run test:bridge-soak -- 1800`，无需 POSIX 环境变量前缀。**跨平台入口实现不等于 Windows 已执行，也不等于已完成 30 分钟 soak。** 现有 Linux 短时证据为 1 秒、1/1 通过，见 `/tmp/alongside-refactor-soak.log`。

基础设施专测 `/tmp/alongside-refactor-infra-final.log` 实测 **30/30 通过**，涵盖门禁负例、目标解析、超时/信号、嵌套子进程与 BrowserServer 中断回收。验证报告另记录 ESLint 0 errors、592 warnings 及包产物校验通过；本次文档整理不重新构建产物，不将 warning 写成零。

## 4. Node 测试数量与覆盖率：只引用已完成实测

| 阶段/证据 | 实际结果 | 正确解读 |
| --- | --- | --- |
| 原版基线 `/tmp/alongside-refactor-baseline-unit.log` | 645 tests，645 pass，0 fail | 本轮有依赖环境的迁移基线，不是旧快照缺包时的 611 |
| 迁移早期 `/tmp/alongside-refactor-new-unit.log` | 645 tests，642 pass，3 fail | 历史中间状态，不应隐藏，也不是当前最终通过数 |
| 后续完整快链 `/tmp/alongside-refactor-fast.log` | 663 tests，663 pass，0 fail | 当前已检查到的完整 unit/integration 通过证据 |
| 后续基础设施专测 `/tmp/alongside-refactor-infra-final.log` | 30 tests，30 pass，0 fail | 专项结果，不可再加到 663 作为全量通过数 |
| 最新完整快链与 c8，`/tmp/final-fast.log`、`/tmp/final-coverage.log` | **675 tests，675 pass，0 fail** | 实际执行通过；诊断测试100ms等待预算在覆盖率负载下不稳，已改为1000ms并保留所有断言 |

最新 c8 实测 statements/lines 80.23%、branches 75.45%、functions 80.29%，全部阈值通过。此前663项结果保留作历史，不能冒充最新指标。

覆盖率实测采用 c8，阈值保持 lines 77 / functions 80 / branches 75：

| 口径/日志 | statements / lines | branches | functions | 结论 |
| --- | --- | --- | --- | --- |
| unit-only，`/tmp/alongside-refactor-coverage-unit.log` | 76.87% | 76.13% | **79.91%** | lines 与 functions 均未达标，不能四舍五入当通过 |
| unit + integration Node 文件，`/tmp/alongside-refactor-coverage-all.log` | 80.30% | 75.47% | 80.54% | 当次 663/663 通过且覆盖率达标 |

因此 `test:coverage` 保留 **unit + integration**，integration 域另外执行；不能按原文推测“有依赖后 unit-only 可能就达标”而切回。表中为历史指标；新增12项后的最新指标见本节上方。

## 5. 93 套件新旧比较：首轮完成，不代表验收闭环

实际读取 `/tmp/alongside-refactor-results-old/results.json`、`/tmp/alongside-refactor-results-new/results.json` 及对应日志，两侧各 93 项。比较器关闭共享（`ALONGSIDE_SHARE_BROWSER=0`），两 worker、独立进程组、单套件 100 秒超时；其超时不同于正式运行器默认值，归因时必须注明。

| 首轮 | code 0 | 非成功项（实际记录） |
| --- | --- | --- |
| old | 90/93 | voice-local：2；skills-offline：1；tool-continuation：超时（code null） |
| new | 90/93 | page-links：1；voice-local：域包装退出 1；tool-continuation：1 |

不能将“三项失败各三项”推断为失败集合一致。voice-local 内层日志显示缺可选语音模型并以 2 退出，域包装可转为 1；这既不是通过，也不是产品回归的直接证据。应保留 skip/不可执行原因和实际退出码。

已有局部补证：

- `/tmp/alongside-refactor-page-links.log`：新版隔离重跑通过。
- `/tmp/alongside-refactor-tool-fixed.log`：移动后测试路径修正的重跑通过；报告记录 `../src/host/tool-budget.js` 修为 `../../src/host/tool-budget.js`，属于测试路径修正，不是生产代码修复。
- 原要求现已补齐：page-links、skills-offline、tool-continuation 双方各重跑2次，共12次全部通过。详见 `/tmp/alongside-final-repeats.json`。tool-continuation 旧比较器100秒预算短于实际约120秒，新路径错误则确属已修复的迁移回归，不能笼统归为环境问题。

### Linux Firefox 已有实跑，不是“无 Firefox 未执行”

已直接检查 old/new 的 `2026-09.log`、`audit-fixes.log` 和首轮结果：

| 套件 | old Linux 实测 | new Linux 实测 | 边界 |
| --- | --- | --- | --- |
| 2026-09 | 22 通过，0 失败，code 0 | 22 通过，0 失败，code 0 | 两侧日志均注明缺真实模型配置，T8 跳过 |
| audit-fixes | 70 通过，0 失败，code 0 | 70 通过，0 失败，code 0 | 不等于 Windows/Electron 人工验收 |

这两个直接启动 Firefox 的套件已在本轮 Linux 比较中成功执行；原始快照“本环境无 Firefox”已过时，不能继续列为本轮未执行。真实模型分支的跳过也不能因套件总体退出 0 被抹掉。

## 6. 浏览器共享开关：有结果，仍需完整对照表

`/tmp/alongside-refactor-shared.log` 已跑共享开启的 12 个域目标：**10/12 目标通过**；tasks 失败项为缺可选模型的 voice-local，tools 的该次输出有 tool-continuation 失败。不是“还没跑共享”，也不是“共享全部通过”。

关闭共享已有前述 93 套件首轮，开启共享有整域运行；但二者组织方式、超时及代码修正时点不完全相同。隔离重跑成功不能直接证明共享没有干扰，亦不能直接认定共享就是失败根因。

最新同版本完整对照已完成：共享开10/12，关闭11/12，耗时分别9分37秒、9分38秒；关闭仅voice-local缺模型，开启另有chat-controls提示断言失败。该套件旧版/新版开/新版关各两次定向复跑6/6通过，未稳定复现，不宣称根因修复。正式验收采用 `ALONGSIDE_SHARE_BROWSER=0`；共享优化保留但带此限制，详见验证报告。若确认共享引发干扰，可先用 `ALONGSIDE_SHARE_BROWSER=0` 回退优化，不必撤销分层。自定义启动参数/直接 launch 的套件本来可能仍自起浏览器，也应在最终表中说明覆盖边界。

## 7. 未执行与剩余验收清单

- [x] 测试分层、93 套件域合并、入口与重复执行收敛。
- [x] 门禁/hooks/静态发现与负例、运行器超时及回收专项验证。
- [x] 使用文档、手动层登记、bench:tenant 恢复、跨平台 soak 入口。
- [x] c8 实测决定保留 unit + integration 覆盖率口径。
- [x] old/new 93 套件首轮及 Linux Firefox 两套件实测证据。
- [x] 新增12项后的完整快链与c8：675/675实际通过。
- [x] 三个差异套件双方各2次，共12次全部通过；迁移路径错误和旧100秒超时已分别记录。
- [x] 同版本共享on/off完整结果及差异6次复跑已记录；正式验收使用关闭共享路径，共享负载下提示缺失仍列已知限制。
- [x] [93项逐套件对照表](test-refactor-comparison.md)与差异复跑记录已交付；共享开关整域耗时补入验证报告。
- [ ] 可选本地语音模型缺失：voice-local 未完成深层实跑；纯单元通过不替代模型链路。
- [ ] Windows 打包、manual 真人/Electron/真实模型验证：**本轮未执行，不宣称通过**。
- [ ] 30 分钟 soak：有跨平台入口和 Linux 短时通过证据，不宣称长时或 Windows 实测。

真实模型、TTS 可能产生费用，必须遵守[真实模型测试政策](real-model-testing.md)及 opt-in；现有离线 preload 不得用于生产或真实模型调用。无需为文档整理擅自下载可选模型或发起付费测试。

## 8. 风险、回退与交付标准

主要风险是共享浏览器干扰、移动后的动态路径遗漏、超时导致的假失败，以及静态门禁发现机制的副作用。保留原始日志、按套件隔离复跑；对共享可独立关闭，对路径只修测试基础设施，不改产品断言来掩盖失败。hooks 触发面变宽和大域审阅成本属于已知维护取舍。

原版基线及原始工程文档保留历史映射，可用于核查或按文件/套件回退；回退不得覆盖其他并行工作或生产数据。拆散日期/审计混合套件、统一所有直接 launch 的调用属于后续可选优化，不冒充本次已完成。

交付标准仍是：断言不丢失，新版通过集合不少于原版，差异有足够复跑证据，共享优化有对照，未执行项明确列出。当前状态是**工程落地与离线实测完成，待可回退提交与干净提交核心链复验**。验证报告现有简述若与本文列出的原始日志细节不一致，应按最新实际证据修订，不能用简述覆盖失败记录。
