#!/usr/bin/env node
'use strict';
/* pre-push 触发表静态门禁：scripts/githooks/pre-push 的"改动面 → 套件"表，每个路径都必须真实
   存在、每个套件脚本都必须在 package.json 里存在，钩子本身必须带可执行位。
   背景：触发表是"改名即静默失去覆盖"的结构——重命名 src/host/proposals.js 或 alongside-tasks.js
   之后钩子照样绿、对应套件再也不跑（git 只在钩子带 +x 时才执行它），属于本门禁要堵的同一类
   静默漂移，所以把"表指向的文件是否还在"变成秒级静态检查，入 pre-commit 与 test:chain。
   检测规则：解析不到表（结构变了）、套件数 < 2、路径不存在、表内重复、npm 脚本缺失、
   钩子无可执行位 → 红。
   已知取舍：只校验"表里指向的东西还在"，不校验"该进表却漏进表的文件"（后者靠 review 与全量 npm test）。 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const hookFile = path.join(root, 'scripts/githooks/pre-push');
const { SUITES } = require('./githooks/pre-push');
const scripts = require(path.join(root, 'package.json')).scripts || {};
let fail = 0;
const bad = (msg) => { console.error('✗ ' + msg); fail = 1; };

if (!Array.isArray(SUITES) || SUITES.length < 2) {
  bad('解析不到 pre-push 触发表（钩子结构变了？require 导出的 SUITES 缺失或过少）——请同步本检查');
} else {
  for (const s of SUITES) {
    /* 一条规则要么给单个 script，要么给 suites 数组（共享夹具的多个消费者）。 */
    const names = s.suites || [s.script];
    if (!Array.isArray(names) || !names.length) bad(`套件规则缺少 script 或 suites：${JSON.stringify(s.why || s)}`);
    for (const name of names) if (!scripts[name]) bad(`触发表引用了 package.json 里不存在的套件脚本：${name}`);
    if (!Array.isArray(s.files) || !s.files.length) { bad(`套件 ${s.script} 的触发路径为空`); continue; }
    if (new Set(s.files).size !== s.files.length) bad(`套件 ${s.script} 的触发路径有重复`);
    for (const f of s.files)
      if (!fs.existsSync(path.join(root, f))) bad(`触发路径不存在：${f}（${s.script}）——文件改名后请同步 scripts/githooks/pre-push`);
  }
}
try {
  if (!(fs.statSync(hookFile).mode & 0o111)) bad('scripts/githooks/pre-push 没有可执行位——git 会静默跳过该钩子（chmod +x）');
} catch { bad('找不到 scripts/githooks/pre-push'); }

if (fail) process.exit(1);
const paths = new Set(SUITES.flatMap(s => s.files));
const allSuites = [...new Set(SUITES.flatMap(s => s.suites || [s.script]))];
console.log(`✓ push 触发表完整：${SUITES.length} 条规则 / ${allSuites.length} 个套件（${allSuites.join("、")}）× ${paths.size} 个触发路径，钩子可执行`);
