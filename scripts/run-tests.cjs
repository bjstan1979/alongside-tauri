#!/usr/bin/env node
"use strict";
/* 分层测试运行器：package.json 不再为每个套件开一条脚本，入口统一到目标名。
   目标由目录决定（test/<层>/<文件>:<套件>），所以新增一个套件不需要再动 package.json，
   check-test-registry 也改成按目录规则校验（见 scripts/check-test-registry.cjs）。

   目标语法
     unit                        test/unit/*.test.js（node --test，一次进程内并发）
     integration                 test/integration/ 全部：13 个 *.test.js + services 域
     browser                     test/browser/ 全部 11 个域文件
     integration/services        单个域文件
     browser/chat                单个域文件
     browser/chat:title-xss      域文件里的单个套件（逗号可列多个）
     integration/bookshelves     单个 *.test.js
   多个目标可以并列；同一域的多个套件会合并成一次域运行，只起一个共享浏览器。

   选项
     --list                      列出全部可用目标后退出
     --only tests|domains        层目标只取 *.test.js 或只取域文件（test:fast 用 --only tests）
     --                          其后参数原样透传给域文件（例如 -- --bless）
   环境变量
     TEST_CONCURRENCY            并行跑几个目标，默认 2，上限 4（*.test.js 批次始终单独先跑）
     TEST_TARGET_TIMEOUT_MS      单个目标硬超时，默认 1200000；超时杀整个进程组
     TEST_SUITE_TIMEOUT_MS       透传给 test/_domain.js 的单套件超时（默认 300000）
     ALONGSIDE_SHARE_BROWSER=0   域内不共享浏览器（排查套件间干扰）

   用法示例
     node scripts/run-tests.cjs browser
     node scripts/run-tests.cjs browser/chat:title-xss,draft-base
     node scripts/run-tests.cjs integration --only tests
     node scripts/run-tests.cjs browser/editor:md-roundtrip -- --bless */
const fs = require("node:fs");
const path = require("node:path");
const { runOwned, positiveInteger } = require("../test/_domain.js");

const ROOT = path.resolve(__dirname, "..");
const TEST_DIR = path.join(ROOT, "test");
const LAYERS = ["unit", "integration", "browser"];

/* ── 目标解析 ──────────────────────────────────────────────────────── */

/* 层里有什么：*.test.js 走 node --test，其余 .js 视为域文件（必须导出 suites）。 */
function scanLayer(layer) {
  const dir = path.join(TEST_DIR, layer);
  if (!fs.existsSync(dir)) return { tests: [], domains: [] };
  const names = fs.readdirSync(dir).filter(n => n.endsWith(".js") && !n.startsWith("_")).sort();
  return {
    tests: names.filter(n => n.endsWith(".test.js")).map(n => `${layer}/${n.replace(/\.test\.js$/, "")}`),
    domains: names.filter(n => !n.endsWith(".test.js")).map(n => `${layer}/${n.replace(/\.js$/, "")}`),
  };
}

function suitesOf(layer, file) {
  const mod = require(path.join(TEST_DIR, layer, file + ".js"));
  if (!Array.isArray(mod.suites)) throw new Error(`test/${layer}/${file}.js 不是域文件（没有导出 suites）`);
  return mod.suites;
}

/* "browser/chat:title-xss,draft-base" → { layer, file, suites[] } */
function parseTarget(spec) {
  if (typeof spec !== "string" || !/^(unit|integration|browser)(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)?(?::[^:/]+)?$/.test(spec)) throw new Error(`无效目标：${spec}`);
  const [pathPart, suitePart] = spec.split(":");
  if (suitePart !== undefined && !pathPart.includes("/")) throw new Error("层目标不能指定套件");
  const [layer, file] = pathPart.split("/");
  if (!LAYERS.includes(layer)) throw new Error(`未知层：${layer}（可用：${LAYERS.join("、")}）`);
  if (!file) return { layer, file: null, suites: null };
  const testFile = path.join(TEST_DIR, layer, file + ".test.js");
  const domainFile = path.join(TEST_DIR, layer, file + ".js");
  if (fs.existsSync(testFile)) {
    if (suitePart) throw new Error(`${pathPart} 是 *.test.js，不能再指定套件名`);
    return { layer, file, kind: "test", suites: null };
  }
  if (!fs.existsSync(domainFile)) throw new Error(`找不到目标：${spec}（既没有 ${file}.test.js 也没有 ${file}.js）`);
  const available = suitesOf(layer, file);
  if (!suitePart) return { layer, file, kind: "domain", suites: null };
  const wanted = suitePart.split(",").map(s => s.trim());
  if (wanted.some(s => !s)) throw new Error("套件名不能为空");
  const unknown = wanted.filter(w => !available.includes(w));
  if (unknown.length) throw new Error(`${pathPart} 没有套件 ${unknown.join("、")}（可用：${available.join("、")}）`);
  return { layer, file, kind: "domain", suites: wanted };
}

/* 把目标列表展开成可执行的作业：*.test.js 合并成一个 node --test 批次，
   同一域文件的多个套件合并成一次域运行（共享一个浏览器）。 */
function plan(specs, only) {
  if (only != null && !["tests", "domains"].includes(only)) throw new Error("--only 只接受 tests 或 domains");
  const tests = [];                       // 绝对路径
  const domains = new Map();              // "layer/file" → Set(套件名) | null（全部）
  const addLayer = (layer) => {
    const { tests: t, domains: d } = scanLayer(layer);
    if (only !== "domains") for (const name of t) tests.push(path.join(TEST_DIR, layer, name.split("/")[1] + ".test.js"));
    if (only !== "tests") for (const name of d) domains.set(name, null);
  };
  for (const spec of specs) {
    const target = parseTarget(spec);
    if (!target.file) { addLayer(target.layer); continue; }
    const key = `${target.layer}/${target.file}`;
    if (target.kind === "test") {
      if (only !== "domains") tests.push(path.join(TEST_DIR, target.layer, target.file + ".test.js"));
      continue;
    }
    if (only === "tests") continue;
    if (!domains.has(key)) domains.set(key, target.suites ? new Set(target.suites) : null);
    else {
      const have = domains.get(key);
      if (have && target.suites) target.suites.forEach(s => have.add(s));
      else domains.set(key, null);        // 一边要全部，就跑全部
    }
  }
  const jobs = [];
  if (tests.length) jobs.push({ label: `node --test（${tests.length} 个文件）`, argv: ["--test", ...[...new Set(tests)].sort()] });
  for (const [key, suites] of domains) {
    const [layer, file] = key.split("/");
    const argv = [path.join(TEST_DIR, layer, file + ".js")];
    if (suites) argv.push("--suite", [...suites].join(","));
    jobs.push({ label: key + (suites ? `:${[...suites].join(",")}` : ""), argv });
  }
  return jobs;
}

function listTargets() {
  const out = [];
  for (const layer of LAYERS) {
    const { tests, domains } = scanLayer(layer);
    if (!tests.length && !domains.length) continue;
    out.push(layer);
    for (const name of tests) out.push("  " + name);
    for (const name of domains) {
      out.push("  " + name);
      for (const suite of suitesOf(layer, name.split("/")[1])) out.push(`    ${name}:${suite}`);
    }
  }
  return out;
}

async function runJob(job, passThrough, timeoutMs, serial) {
  const argv = job.argv[0] === "--test" ? job.argv : [...job.argv, ...passThrough];
  return { label: job.label, ...await runOwned(argv, { cwd: ROOT, timeoutMs, verbose: serial }) };
}

async function main(argv) {
  if (argv.length === 1 && argv[0] === "--list") { console.log(listTargets().join("\n")); return 0; }
  const dash = argv.indexOf("--");
  const passThrough = dash >= 0 ? argv.slice(dash) : [];
  const head = dash >= 0 ? argv.slice(0, dash) : argv;
  let only = null;
  const specs = [];
  for (let i = 0; i < head.length; i++) {
    if (head[i] === "--only") {
      if (only !== null || !["tests", "domains"].includes(head[i + 1])) throw new Error("--only 只接受 tests 或 domains");
      only = head[++i]; continue;
    }
    if (head[i].startsWith("-")) throw new Error(`未知选项：${head[i]}`);
    specs.push(head[i]);
  }
  if (only && !["tests", "domains"].includes(only)) throw new Error("--only 只接受 tests 或 domains");
  if (!specs.length) throw new Error("用法：node scripts/run-tests.cjs <目标> [目标 ...]（--list 列出全部目标）");

  const jobs = plan(specs, only);
  if (!jobs.length) throw new Error(`没有匹配的目标（--only ${only}）`);
  const timeoutMs = positiveInteger(process.env.TEST_TARGET_TIMEOUT_MS, 1200000, "TEST_TARGET_TIMEOUT_MS");
  positiveInteger(process.env.TEST_SUITE_TIMEOUT_MS, 300000, "TEST_SUITE_TIMEOUT_MS");
  const limit = positiveInteger(process.env.TEST_CONCURRENCY, 2, "TEST_CONCURRENCY", 4);
  console.log(`run-tests：${jobs.length} 个目标，并发 ${limit}，单目标超时 ${timeoutMs / 1000}s`);

  const results = [];
  /* node --test 批次自己已经并发跑文件，单独串行执行并直通输出；域文件之间才用并发。 */
  const batch = jobs.find(j => j.argv[0] === "--test");
  if (batch) {
    console.log(`▶ ${batch.label}`);
    results.push(await runJob(batch, passThrough, timeoutMs, true));
  }
  const queue = jobs.filter(j => j !== batch);
  const serialDomains = queue.length === 1;
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (;;) {
      const job = queue.shift();
      if (!job) return;
      if (!serialDomains) console.log(`▶ ${job.label}`);
      const r = await runJob(job, passThrough, timeoutMs, serialDomains);
      results.push(r);
      const secs = (r.ms / 1000).toFixed(1);
      if (r.ok) console.log(`✓ ${r.label} (${secs}s)`);
      else {
        console.log(`✗ ${r.label} ${r.timedOut ? `超时（>${timeoutMs / 1000}s，进程组已回收）` : `退出码 ${r.code}`} (${secs}s)`);
        if (!serialDomains) console.log(r.tail.replace(/^/gm, "  │ "));
      }
    }
  }));

  const failed = results.filter(r => !r.ok);
  const total = (results.reduce((n, r) => n + r.ms, 0) / 1000).toFixed(1);
  console.log(`\nrun-tests：${results.length - failed.length}/${results.length} 个目标通过（累计 ${total}s）` +
    (failed.length ? `；失败：${failed.map(r => r.label).join("、")}` : ""));
  return failed.length ? 1 : 0;
}

module.exports = { parseTarget, listTargets, scanLayer, suitesOf, plan, LAYERS, runJob, main };

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; },
    err => { console.error(`run-tests：${err.message}`); process.exitCode = 2; });
}
