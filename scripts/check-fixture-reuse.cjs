#!/usr/bin/env node
"use strict";
/* 夹具复用门禁：新套件不得再复制 100 多份引导代码。
   背景：仓库曾有 106 个文件各自 spawn 桥接、89 个各自 launch 浏览器、127 个各自
   mkdtemp——引导代码占了测试总量的 568 行前 40 行，且 50 个套件各复制 37MB 静态资源
   （单轮约 2GB 纯 I/O），60 个套件不清理临时目录（累积 41GB）。
   现在共享 `test/_harness.js`（符号链接资源 + bind 探测端口 + token 校验就绪 + 自动清理）。
   本门禁不强制所有套件迁移（逐个迁移才安全），而是：
     1) 拒绝**新增**的手写引导（相对 MIGRATION_BASELINE 只许减少）；
     2) 已迁移到 harness 的套件若退回手写引导，直接失败。
   用法：node scripts/check-fixture-reuse.cjs [--report] */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const TEST_DIR = path.join(ROOT, "test");
const report = process.argv.includes("--report");

/* 每个套件用手写引导的痕迹。命中任意一条即算「未迁移」。 */
const PATTERNS = [
  /cpSync\([^)]*vendor/,                      // 复制 vendor 资产
  /cpSync\([^)]*bn-assets/,                   // 复制字体资产
  /require\(['"]\.\/_server-files(?:\.js)?['"]\)\s*\.ALL\)\s*fs\.cpSync/, // 全量复制夹具
  /spawn\(process\.execPath,\s*\[[^\]]*alongside-bridge\.js/,             // 手起桥接
  /s\.listen\(0,\s*'127\.0\.0\.1'/,            // listen(0) 端口猜测
  /require\(['"]\.\/_tb['"]\)\.launchBrowser/, // 从旧 _tb 拿浏览器（harness.launchBrowser 是共享路径，不算）
];

/* 已迁移到 _harness 的套件名单：只许增加。 */
const MIGRATED = [
  "regression-audit-fixes.js",
  "regression-word.js",
  "regression-web-search.js",
  "regression-inbox.js",
  "regression-materials-layout.js",
  "regression-riso-ui.js",
  "regression-toolbar-toggles.js",
];

/* 手写引导的存量基线：只许减少。改小之后不允许再调大。 */
const MIGRATION_BASELINE = 0;   // 2026-10-19：全部套件已达 harness 或显式 EXEMPT，新增手写引导一律失败

/* 明确豁免：这些套件的引导形状与 harness 的假设冲突，硬套只会掩盖问题。
   豁免必须写清原因，并且仍受「新增手写引导」门禁约束（不在名单里的新文件一律算违规）。 */
const EXEMPT = {
  "regression-desktop.js": "被测对象就是 Electron server-runner 自己的启动器：它 spawn 后要从 stdout 解析 token 与 port，用 harness 会把待测逻辑替换掉",
  "regression-multipage-proposals.js": "需要 git archive 取历史 ref 作为运行时副本（对比旧版本的多页提案行为），fixtureDir 只能物化当前工作树",
  "bridge-longrun.test.js": "长跑 chaos：固定端口供 chaos 代理持续指向，且 SIGKILL 后要在同一端口重启并采样 RSS/stderr",
};

/* listen(0) 本身不是反模式：假 SSE / mock 模型服务也这么起本地端口。
   真正的反模式是「用 listen(0) 猜桥接端口再 spawn 桥接」。已迁移到 _harness
   的套件由 startBridge 统一分配端口，其中的 listen(0) 一律视为 mock 服务。 */
const HARNESS_EXEMPT = [/s\.listen\(0,\s*'127\.0\.0\.1'/];

function inspect(name) {
  const source = fs.readFileSync(path.join(TEST_DIR, name), "utf8");
  const lines = source.split("\n");
  const usesHarness = /require\(['"]\.\/_harness['"]\)/.test(source);
  const hits = [];
  for (const pattern of PATTERNS) {
    const exempt = usesHarness && HARNESS_EXEMPT.some(p => p.source === pattern.source);
    if (exempt) continue;
    lines.forEach((line, index) => {
      if (pattern.test(line)) hits.push({ line: index + 1, pattern: pattern.source.slice(0, 40), text: line.trim().slice(0, 90) });
    });
  }
  return { name, hits, usesHarness };
}

const files = fs.readdirSync(TEST_DIR).filter(name => name.endsWith(".js") && !name.startsWith("_")).sort();
const results = files.map(inspect);
const manual = results.filter(result => result.hits.length && !EXEMPT[result.name]);
const exempted = results.filter(result => result.hits.length && EXEMPT[result.name]);
const viaHarness = results.filter(result => result.usesHarness);

const problems = [];
for (const name of MIGRATED) {
  const result = results.find(entry => entry.name === name);
  if (!result) { problems.push(name + "：在 MIGRATED 名单里但文件不存在"); continue; }
  if (!result.usesHarness) problems.push(name + "：已登记迁移到 _harness，但源码里没有 require('./_harness')");
  if (result.hits.length) problems.push(name + "：已迁移到 _harness，却仍有手写引导（第 " + result.hits.map(h => h.line).join("、") + " 行）");
}
for (const [name, reason] of Object.entries(EXEMPT)) {
  const result = results.find(entry => entry.name === name);
  if (!result) { problems.push("EXEMPT 名单里的 " + name + " 不存在了，请同步删除该豁免"); continue; }
  if (!result.hits.length) problems.push("EXEMPT 名单里的 " + name + " 已无手写引导，请从豁免中移除（" + reason.slice(0, 20) + "…）");
}
if (manual.length > MIGRATION_BASELINE) {
  problems.push("手写引导套件数为 " + manual.length + "，超过基线 " + MIGRATION_BASELINE + "；新套件请用 test/_harness.js");
}

if (report) {
  console.log("使用 _harness 的套件：" + viaHarness.map(r => r.name).join(", "));
  console.log("仍有手写引导：" + manual.length + " / " + results.length + "（基线 " + MIGRATION_BASELINE + "）");
  for (const entry of manual.sort((a, b) => b.hits.length - a.hits.length)) {
    console.log("  " + entry.name + "（" + entry.hits.length + " 处）");
  }
  for (const entry of exempted) console.log("  豁免 " + entry.name + "：" + EXEMPT[entry.name]);
}

if (problems.length) {
  console.error("夹具复用门禁失败：");
  for (const problem of problems) console.error("  ✗ " + problem);
  process.exit(1);
}
console.log("夹具复用：" + viaHarness.length + " 个套件已用 _harness；手写引导 " + manual.length + " ≤ 基线 " + MIGRATION_BASELINE);
