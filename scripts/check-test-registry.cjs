#!/usr/bin/env node
"use strict";
/* 测试入口登记门禁（目录规则版）：test/ 下每个文件都必须能被某条路径执行到，或是被引用的 helper/夹具。
   背景：仓库曾有 11 个测试文件既不在 npm 脚本里、也不匹配单元 glob——它们永远不会运行，却给出
   "有测试覆盖"的错觉。旧版本靠一张 MANUAL 豁免表兜底，而且只扫顶层 .js：.cjs 与 e2e/ 不在范围内，
   regression-portable-dirs-windows.cjs 与 regression-search-windows.cjs 就这样长期零引用。
   重构后层级由目录决定，于是登记表也换成目录规则——新增套件不再需要改任何表：

     test/（根）       只放 _ 开头的 helper 与 *-fixture*.cjs 夹具，以及语料等非代码文件；
                       每个都必须被 test/ 或 scripts/ 下的某个文件引用。根目录不得再有测试入口。
     test/unit/        *.test.js，由 test:unit 的 glob 覆盖
     test/integration/ *.test.js（同上）+ 域文件（run-tests.cjs integration）
     test/browser/     域文件（run-tests.cjs browser）
     test/e2e/ manual/ windows/   手动层：必须有 README.md，且每个脚本都在 README 里写明怎么跑

   域文件 = 静态可解析的 defineDomain(module, options, suites)，不得执行候选代码。
   用法：node scripts/check-test-registry.cjs */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const TEST_DIR = path.join(ROOT, "test");
const CODE = /\.(c|m)?js$/;
const { readDomain } = require('./test-domain-metadata.cjs');

const LAYERS = {
  unit: { tests: true, domains: false },
  integration: { tests: true, domains: true },
  browser: { tests: false, domains: true },
};
const MANUAL_DIRS = ["e2e", "manual", "windows"];

const problems = [];
const bad = (file, message) => problems.push(`${file}：${message}`);
const stats = { helper: 0, fixture: 0, data: 0, unit: 0, integration: 0, browser: 0, manual: 0, domains: 0, suites: 0 };

/* ── 根目录：只允许 helper / 夹具 / 数据，且必须被引用 ──────────────── */
const rootEntries = fs.readdirSync(TEST_DIR, { withFileTypes: true });
for (const entry of rootEntries) {
  if (entry.isDirectory() && ![...Object.keys(LAYERS), ...MANUAL_DIRS].includes(entry.name)) bad(`test/${entry.name}`, '未知测试根目录，运行器无法发现');
  if (entry.isSymbolicLink()) bad(`test/${entry.name}`, '不允许符号链接测试入口');
}
const rootFiles = rootEntries.filter(e => e.isFile()).map(e => e.name);

/* 引用面：test/ 与 scripts/ 下所有代码文件的正文。 */
const referenceText = [];
const collect = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { collect(full); continue; }
    if (CODE.test(entry.name) || entry.name.endsWith(".json")) referenceText.push({ full, src: fs.readFileSync(full, "utf8") });
  }
};
collect(TEST_DIR);
collect(path.join(ROOT, "scripts"));
/* require('./_ports') 不带扩展名，所以带扩展名和不带扩展名都算引用；
   后面加 (?![\w-]) 避免 _ports 命中 _ports-old 这类不同的文件。 */
const referenced = (name) => {
  const stem = name.replace(CODE, "");
  const probe = new RegExp(`${[name, stem].map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}(?![\\w-])`);
  return referenceText.some(f => path.basename(f.full) !== name && probe.test(f.src));
};

for (const name of rootFiles) {
  if (name === 'README.md') { stats.data++; continue; }
  const isHelper = name.startsWith("_");
  const isFixture = /-fixtures?\.(c|m)?js$/.test(name);
  if (CODE.test(name) && !isHelper && !isFixture) {
    bad("test/" + name, "根目录不再放测试入口——移到 test/unit、integration、browser 或手动层目录下");
    continue;
  }
  if (!CODE.test(name)) stats.data++;
  else if (isHelper) stats.helper++;
  else stats.fixture++;
  if (!referenced(name)) bad("test/" + name, "没有任何文件引用它（孤儿 helper/夹具：接入某个套件，或删除）");
}

/* ── 三个自动层 ────────────────────────────────────────────────────── */
for (const [layer, rule] of Object.entries(LAYERS)) {
  const dir = path.join(TEST_DIR, layer);
  if (!fs.existsSync(dir)) { bad("test/" + layer, "目录不存在"); continue; }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) { bad(`test/${layer}/${entry.name}`, "层目录下不再分子目录（层级由目录决定，再分一层就失去可达性保证）"); continue; }
    const name = entry.name;
    if (entry.isSymbolicLink()) { bad(`test/${layer}/${name}`, '不允许符号链接测试入口'); continue; }
    if (!CODE.test(name)) continue;                     // 语料、b64 等数据文件
    if (name.endsWith(".test.js")) {
      if (!rule.tests) bad(`test/${layer}/${name}`, `${layer}/ 不放 *.test.js（纯函数单测进 unit/，起桥接的进 integration/）`);
      else stats[layer]++;
      continue;
    }
    if (name.startsWith("_")) continue;                 // 层内 helper
    if (!rule.domains) { bad(`test/${layer}/${name}`, `${layer}/ 只接受 *.test.js`); continue; }
    if (!name.endsWith('.js')) { bad(`test/${layer}/${name}`, '域文件必须是 .js（运行器不发现 .cjs/.mjs）'); continue; }
    let mod;
    try { mod = readDomain(path.join(dir, name)); } catch (e) { bad(`test/${layer}/${name}`, e.message); continue; }
    if (!Array.isArray(mod.suites) || !mod.suites.length) {
      bad(`test/${layer}/${name}`, "不是域文件（没有通过 _domain.defineDomain 导出 suites）——域文件之外的脚本请放手动层");
      continue;
    }
    stats.domains++; stats.suites += mod.suites.length;
    if (layer === "browser") stats.browser++;
  }
}

/* ── 手动层：README 必须写明每个脚本怎么跑 ─────────────────────────── */
for (const dirName of MANUAL_DIRS) {
  const dir = path.join(TEST_DIR, dirName);
  if (!fs.existsSync(dir)) { bad("test/" + dirName, "目录不存在"); continue; }
  const readme = path.join(dir, "README.md");
  if (!fs.existsSync(readme)) {
    bad(`test/${dirName}/README.md`, "手动层必须有 README 说明用法（这是它替代 MANUAL 豁免表的唯一凭据）");
    continue;
  }
  const text = fs.readFileSync(readme, "utf8");
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() || entry.isSymbolicLink()) { bad(`test/${dirName}/${entry.name}`, '手动层不允许嵌套目录或符号链接'); continue; }
    if (!entry.isFile() || entry.name === "README.md") continue;
    if (!CODE.test(entry.name) && !entry.name.endsWith(".sh")) continue;
    stats.manual++;
    if (!text.includes(entry.name)) bad(`test/${dirName}/${entry.name}`, "README.md 里没有提到它——手动脚本必须写明谁在什么时候怎么跑");
  }
  /* 反向：README 以**裸文件名**提到的脚本必须还在本目录（避免僵尸说明）。
     带路径的写法（`test/browser/tasks.js`、历史上的 `test/regression-*.js`）不在此列——
     那是说明性引用，不是「这个目录里有这么个脚本」的登记。 */
  for (const m of text.matchAll(/(?<![\w/.-])([\w.-]+\.(?:c|m)?js|[\w.-]+\.sh)\b/g)) {
    if (![dir, ROOT, path.join(ROOT, "scripts")].some(d => fs.existsSync(path.join(d, m[1]))))
      bad(`test/${dirName}/README.md`, `以裸文件名提到了本目录里不存在的 ${m[1]}，请同步删除或补全路径`);
  }
}

if (problems.length) {
  console.error("测试入口登记门禁失败：");
  for (const p of problems) console.error("  ✗ " + p);
  console.error("\n规则见本文件头注释：层级由目录决定，手动层靠 README 登记。");
  process.exit(1);
}

console.log(
  `测试入口登记：unit ${stats.unit} · integration ${stats.integration} 个单测 + ${stats.domains - stats.browser} 个域 · ` +
  `browser ${stats.browser} 个域 · 域内套件合计 ${stats.suites} · 手动层 ${stats.manual} 个脚本 · ` +
  `根目录 helper ${stats.helper} / 夹具 ${stats.fixture} / 数据 ${stats.data}`,
);
