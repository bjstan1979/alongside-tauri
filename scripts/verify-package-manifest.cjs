#!/usr/bin/env node
'use strict';
/* package.json 门禁：防止清单被误改/抹掉（2026-09-28 事故：scripts 字段被未提交的本地编辑
   整体删除，npm start/test/desktop:package 与 CI 全部中断）。作为 test 链第一段执行。 */
const fs = require('node:fs');
const path = require('node:path');
const pkgPath = path.resolve(__dirname, '..', 'package.json');
const problems = [];
let pkg;
try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')); }
catch (e) { console.error('✗ package.json 不是合法 JSON：' + e.message); process.exit(1); }

const REQUIRED_SCRIPTS = ['start', 'test', 'build', 'build:host', 'build:pm', 'build:md',
  'desktop:package', 'test:unit', 'test:integration', 'test:browser', 'test:coverage',
  'test:fast', 'test:smoke', 'test:chain', 'test:fast:chain', 'test:smoke:chain', 'release:hash'];
const scripts = pkg.scripts || {};
const missing = REQUIRED_SCRIPTS.filter(s => typeof scripts[s] !== 'string' || scripts[s].trim()==='');
if (missing.length) problems.push(`缺少 scripts：${missing.join(', ')}`);
if (!pkg.engines || !/^\s*>=\s*\d+/.test(String(pkg.engines.node || ''))) problems.push('缺少 engines.node 下限（README 承诺 Node ≥ 22.16）');
if (!pkg.version || !/^\d+\.\d+\.\d+$/.test(pkg.version)) problems.push('version 不是 x.y.z 格式');
if (!pkg.license) problems.push('缺少 license 字段（闭源商业应为 UNLICENSED）');
if (pkg.name !== 'alongside') problems.push(`name 应为 alongside，现为 ${pkg.name}`);

/* test 链自引用完整性：test/test:chain/test:fast/test:smoke/test:full 里引用的每个 npm run 目标都必须存在 */
const chainRefs = [...new Set(['test','test:chain','test:fast','test:fast:chain','test:smoke','test:smoke:chain','test:full'].flatMap(key =>
  [...String(scripts[key] || '').matchAll(/npm run ([a-z0-9:_-]+)/g)].map(m => m[1])))];
const chainMissing = chainRefs.filter(s => typeof scripts[s] !== 'string' || scripts[s].trim()==='');
if (chainMissing.length) problems.push(`test 链引用了不存在的脚本：${chainMissing.join(', ')}`);

// Require executable, unconditional command segments, not mere substrings/comments.
const mandatory = ['verify-package-manifest', 'check-tb-binding', 'check-test-registry',
  'check-fixture-reuse', 'check-push-suites', 'check-runtime-contract'];
for (const chain of ['test:chain', 'test:fast:chain']) {
  const commands = String(scripts[chain] || '').split('&&').map(s => s.trim());
  for (const gate of mandatory) {
    if (!commands.includes(`node scripts/${gate}.cjs`)) problems.push(`${chain} 缺少必需门禁 node scripts/${gate}.cjs`);
  }
  if (/[|;\n\r#`<>$]/.test(String(scripts[chain] || ''))) problems.push(`${chain} 不允许绕过失败的控制操作符`);
}
for (const [entry, command] of Object.entries({ test: 'node scripts/test-report.cjs', 'test:fast': 'node scripts/test-report.cjs test:fast', 'test:smoke': 'node scripts/test-report.cjs test:smoke' })) {
  if (scripts[entry] !== command) problems.push(`${entry} 必须接入报告/chain 入口：${command}`);
}

if (problems.length) {
  console.error('✗ package.json 门禁未通过：');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log(`✓ package.json 门禁通过（${Object.keys(scripts).length} 个 scripts，test 链引用 ${new Set(chainRefs).size} 项齐全）`);
