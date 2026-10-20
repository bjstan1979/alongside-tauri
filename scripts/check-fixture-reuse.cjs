#!/usr/bin/env node
"use strict";
/* 夹具复用门禁：新套件不得再复制 100 多份引导代码。
   背景：仓库曾有 106 个文件各自 spawn 桥接、89 个各自 launch 浏览器、127 个各自 mkdtemp——
   引导代码占了测试总量的 568 行前 40 行，且 50 个套件各复制 37MB 静态资源（单轮约 2GB 纯 I/O），
   60 个套件不清理临时目录（累积 41GB）。现在共享 `test/_harness.js`（符号链接资源 + bind 探测端口
   + token 校验就绪 + 自动清理）。

   重构后检查单位从「文件」换成「套件块」：93 个回归脚本合并进 12 个域文件后，一个文件里装着
   5–13 个套件，按文件检查会把整个域一起算成一处违规（或被一处豁免整体放过）。套件源码直接取自
   静态 AST 中的 run 函数原文（scripts/test-domain-metadata.cjs），不 require 候选脚本，
   也不会把别的套件的引导算到头上。*.test.js 仍按整文件检查。

   本门禁不强制所有套件迁移（逐个迁移才安全），而是：
     1) 拒绝**新增**的手写引导（相对 MIGRATION_BASELINE 只许减少）；
     2) 显式豁免必须写清原因，且豁免项一旦不再手写引导就要摘掉（防僵尸豁免）。
   用法：node scripts/check-fixture-reuse.cjs [--report] */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const TEST_DIR = path.join(ROOT, "test");
const report = process.argv.includes("--report");
const { readDomain, parse } = require('./test-domain-metadata.cjs');
const MIGRATED = ['test/browser/security.js:audit-fixes', 'test/browser/references.js:word',
  'test/browser/tools.js:web-search', 'test/browser/companion.js:inbox',
  'test/browser/workspace.js:materials-layout', 'test/browser/workspace.js:riso-ui',
  'test/browser/workspace.js:toolbar-toggles'];

/* 每个套件用手写引导的痕迹。命中任意一条即算「未迁移」。
   相对层级写 \.\.?/ ：套件块里保留着原脚本的 './_harness'，移进层目录的 *.test.js 则是 '../_harness'。 */
const PATTERNS = [
  /cpSync\([^)]*vendor/,                                 // 复制 vendor 资产
  /cpSync\([^)]*bn-assets/,                              // 复制字体资产
  /require\(['"]\.\.?\/_server-files(?:\.js)?['"]\)\s*\.ALL\)\s*fs\.cpSync/,  // 全量复制夹具
  /spawn\(process\.execPath,\s*\[[^\]]*alongside-bridge\.js/,                 // 手起桥接
  /s\.listen\(0,\s*'127\.0\.0\.1'/,                       // listen(0) 端口猜测
  /require\(['"]\.\.?\/_tb['"]\)\.launchBrowser/,         // 从旧 _tb 拿浏览器（harness.launchBrowser 是共享路径，不算）
];

/* listen(0) 本身不是反模式：假 SSE / mock 模型服务也这么起本地端口。
   真正的反模式是「用 listen(0) 猜桥接端口再 spawn 桥接」。已迁移到 _harness
   的套件由 startBridge 统一分配端口，其中的 listen(0) 一律视为 mock 服务。 */
const HARNESS_EXEMPT = [/s\.listen\(0,\s*'127\.0\.0\.1'/];

/* 明确豁免：这些套件的引导形状与 harness 的假设冲突，硬套只会掩盖问题。
   键是完整 test/ 路径加 :套件名，或 *.test.js 完整路径，不能跨域继承豁免。 */
const EXEMPT = {
  "test/integration/services.js:desktop": "被测对象就是 Electron server-runner 自己的启动器：它 spawn 后要从 stdout 解析 token 与 port，用 harness 会把待测逻辑替换掉",
  "test/browser/pages.js:multipage-proposals": "需要 git archive 取历史 ref 作为运行时副本（对比旧版本的多页提案行为），fixtureDir 只能物化当前工作树",
  "test/integration/bridge-longrun.test.js": "长跑 chaos：固定端口供 chaos 代理持续指向，且 SIGKILL 后要在同一端口重启并采样 RSS/stderr",
};

/* 手写引导的存量基线：只许减少。改小之后不允许再调大。 */
const MIGRATION_BASELINE = 0;   // 2026-10-19：全部套件已达 harness 或显式 EXEMPT，新增手写引导一律失败

/* 检查单位：域文件里的每个套件块 + 每个 *.test.js 整文件。 */
function units() {
  const out = [];
  for (const layer of ["unit", "integration", "browser"]) {
    const dir = path.join(TEST_DIR, layer);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).sort()) {
      if (!/\.(c|m)?js$/.test(name) || name.startsWith("_")) continue;
      if (!name.endsWith('.js')) throw new Error(`test/${layer}/${name}: only .js is discoverable`);
      const full = path.join(dir, name);
      if (name.endsWith(".test.js")) {
        const src = fs.readFileSync(full, 'utf8');
        parse(src);
        out.push({ name: name.replace(/\.test\.js$/, ""), where: `test/${layer}/${name}`, src });
        continue;
      }
      const mod = readDomain(full);
      if (!mod || !mod.sources) throw new Error(`test/${layer}/${name} 没有导出 sources——域文件请用 _domain.defineDomain（本门禁按套件块检查）`);
      for (const suite of mod.suites)
        out.push({ name: suite, where: `test/${layer}/${name}:${suite}`, src: mod.sources[suite] });
    }
  }
  return out;
}

function inspect(unit) {
  const lines = unit.src.split("\n");
  const usesHarness = /require\(['"]\.\.?\/_harness['"]\)/.test(unit.src);
  const hits = [];
  for (const pattern of PATTERNS) {
    if (usesHarness && HARNESS_EXEMPT.some(p => p.source === pattern.source)) continue;
    lines.forEach((line, index) => {
      if (pattern.test(line)) hits.push({ line: index + 1, text: line.trim().slice(0, 90) });
    });
  }
  return { ...unit, hits, usesHarness };
}

const results = units().map(inspect);
const manual = results.filter(r => r.hits.length && !Object.hasOwn(EXEMPT, r.where));
const exempted = results.filter(r => r.hits.length && Object.hasOwn(EXEMPT, r.where));
const viaHarness = results.filter(r => r.usesHarness);

const problems = [];
for (const identity of MIGRATED) {
  const result = results.find(r => r.where === identity);
  if (!result) problems.push(`${identity}: MIGRATED suite is missing`);
  else if (!result.usesHarness || result.hits.length) problems.push(`${identity}: MIGRATED suite must retain _harness without handwritten bootstrap`);
}
for (const [name, reason] of Object.entries(EXEMPT)) {
  const found = results.filter(r => r.where === name);
  if (!found.length) { problems.push(`EXEMPT 名单里的 ${name} 已不是任何套件，请同步删除该豁免`); continue; }
  if (!found.some(r => r.hits.length))
    problems.push(`EXEMPT 名单里的 ${name} 已无手写引导，请从豁免中移除（${reason.slice(0, 20)}…）`);
}
for (const r of manual)
  problems.push(`${r.where} 有手写引导（第 ${r.hits.map(h => h.line).join("、")} 行，行号相对套件块）：改用 test/_harness.js，或在 EXEMPT 里写明原因`);
if (manual.length > MIGRATION_BASELINE)
  problems.push(`手写引导的套件数为 ${manual.length}，超过基线 ${MIGRATION_BASELINE}`);

if (report) {
  console.log(`检查单位：${results.length}（套件块 + *.test.js）`);
  console.log(`使用 _harness：${viaHarness.length}`);
  for (const r of manual.sort((a, b) => b.hits.length - a.hits.length)) console.log(`  手写引导 ${r.where}（${r.hits.length} 处）`);
  for (const r of exempted) console.log(`  豁免 ${r.where}：${EXEMPT[r.where]}`);
}

if (problems.length) {
  console.error("夹具复用门禁失败：");
  for (const problem of problems) console.error("  ✗ " + problem);
  process.exit(1);
}
console.log(`夹具复用：${results.length} 个检查单位，${viaHarness.length} 个用 _harness，` +
  `${exempted.length} 个显式豁免，手写引导 ${manual.length} ≤ 基线 ${MIGRATION_BASELINE}`);
