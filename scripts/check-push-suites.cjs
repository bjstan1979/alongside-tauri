#!/usr/bin/env node
'use strict';
/* pre-push 触发表静态门禁：scripts/githooks/pre-push 的"改动面 → 目标"表，每个路径都必须真实
   存在、每个目标都必须解析得出（域文件在、套件名在该域的套件表里），钩子本身必须带可执行位。
   背景：触发表是"改名即静默失去覆盖"的结构——重命名 src/host/proposals.js 或 alongside-tasks.js
   之后钩子照样绿、对应套件再也不跑（git 只在钩子带 +x 时才执行它），属于本门禁要堵的同一类
   静默漂移，所以把"表指向的东西是否还在"变成秒级静态检查，入 pre-commit 与 test:chain。
   重构后右侧从 npm 脚本名换成 run-tests.cjs 的目标名，于是校验也从"package.json 里有这条脚本"
   换成"run-tests 能解析出这个目标"——套件改名、域文件挪位都会在这里红。
   检测规则：解析不到表（结构变了）、规则数 < 2、路径不存在、表内重复、目标解析失败、
   钩子无可执行位 → 红。
   已知取舍：只校验"表里指向的东西还在"，不校验"该进表却漏进表的文件"（后者靠 review 与全量 npm test）。 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const hookFile = path.join(root, 'scripts/githooks/pre-push');
const { parse, literal, readDomain } = require('./test-domain-metadata.cjs');
const hookAst = parse(fs.readFileSync(hookFile, 'utf8'));
const tables = hookAst.body.filter(n => n.type === 'VariableDeclaration').flatMap(n => n.declarations).filter(d => d.id.name === 'SUITES');
if (tables.length !== 1) throw new Error('expected one static SUITES table');
const SUITES = literal(tables[0].init);
function parseTarget(spec) {
  if (typeof spec !== 'string' || !/^(unit|integration|browser)\/[\w-]+(?::[\w-]+(?:,[\w-]+)*)?$/.test(spec)) throw new Error('invalid concrete target');
  const [base, selected] = spec.split(':');
  const test = `test/${base}.test.js`, domain = `test/${base}.js`;
  if (fs.existsSync(path.join(root, test))) {
    if (selected) throw new Error('test target cannot select suites');
    return test;
  }
  const mod = readDomain(path.join(root, domain));
  if (selected && selected.split(',').some(s => !mod.suites.includes(s))) throw new Error('unknown suite');
  return domain;
}
let fail = 0;
const bad = (msg) => { console.error('✗ ' + msg); fail = 1; };

if (!Array.isArray(SUITES) || SUITES.length < 2) {
  bad('解析不到 pre-push 触发表（钩子结构变了？require 导出的 SUITES 缺失或过少）——请同步本检查');
} else {
  for (const s of SUITES) {
    /* 一条规则要么给单个 target，要么给 targets 数组（共享夹具的多个消费者；
       这种规则的 target 字段只是条目标签，不参与解析）。 */
    const names = s.targets || [s.target];
    if (!Array.isArray(names) || !names.length) { bad(`规则缺少 target 或 targets：${JSON.stringify(s.why || s)}`); continue; }
    for (const name of names) {
      try {
        const self = parseTarget(name);
        if (!s.targets && !s.files?.includes(self)) bad(`规则 ${name} 缺少套件自身触发路径 ${self}`);
      }
      catch (e) { bad(`触发表里的目标解析失败：${name} —— ${e.message}（套件改名或域文件挪位后请同步 scripts/githooks/pre-push）`); }
    }
    if (!Array.isArray(s.files) || !s.files.length) { bad(`规则 ${s.target} 的触发路径为空`); continue; }
    if (new Set(s.files).size !== s.files.length) bad(`规则 ${s.target} 的触发路径有重复`);
    for (const f of s.files)
      if (typeof f !== 'string' || path.isAbsolute(f) || f.split('/').includes('..') || !fs.existsSync(path.join(root, f))) bad(`触发路径不存在：${f}（${s.target}）——文件改名后请同步 scripts/githooks/pre-push`);
  }
}
for (const hook of ['pre-commit', 'pre-push']) {
  try {
    if (!(fs.statSync(path.join(root, 'scripts/githooks', hook)).mode & 0o111)) bad(`${hook} 没有可执行位（chmod +x）`);
  } catch { bad(`找不到 ${hook}`); }
}
// Ratchet: shared fixture changes must retain all four previously protected consumers.
for (const target of ['browser/workspace:riso-ui', 'browser/companion:inbox', 'browser/workspace:materials-layout', 'browser/workspace:toolbar-toggles']) {
  for (const file of ['test/_harness.js', 'test/_ports.js', 'test/_server-files.js']) {
    if (!SUITES.some(s => (s.targets || [s.target]).includes(target) && s.files?.includes(file))) bad(`共享夹具 ${file} 缺少消费者 ${target}`);
  }
}

if (fail) process.exit(1);
const paths = new Set(SUITES.flatMap(s => s.files));
const allTargets = [...new Set(SUITES.flatMap(s => s.targets || [s.target]))];
console.log(`✓ push 触发表完整：${SUITES.length} 条规则 / ${allTargets.length} 个目标（${allTargets.join("、")}）× ${paths.size} 个触发路径，钩子可执行`);
