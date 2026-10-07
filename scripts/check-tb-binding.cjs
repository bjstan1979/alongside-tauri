#!/usr/bin/env node
'use strict';
/* tb 绑定完整性检查：test/ 下凡裸引用 tb. / tb( 的文件必须绑定 test/_tb。
   背景（台账坑 2）：regression 测试依赖 require('./_tb') 的 tb 门面对象，
   漏绑定的文件要到运行时才炸（ESLint 对 test/ 关了 no-undef，静态查不到），
   曾两轮漏网共 11 个文件、靠全链跑才兜住。本检查把它变成秒级静态门禁。
   检测规则：文件含裸 tb 引用（tb. 或 tb( ）但没有任何声明语句绑定 tb → 红。
   绑定形式兼容：const {spawn}=..., tb=require('./_tb') 多声明符、
   const/let/var tb=、function tb、解构 {tb}/{tb:alias}。
   已知取舍：模板串内 page 侧代码若自带局部 const tb= 会被误判为已绑定
   （假阴性，只会放过不会误伤；真漏网由运行时兜底）。 */
const fs = require('node:fs');
const path = require('node:path');

const testDir = path.resolve(__dirname, '..', 'test');
const SKIP = new Set(['e2e']); // 与 eslint ignores 一致：视口自动化夹具非门禁对象
const USAGE_RE = /(?<![\w.$])tb\s*(\.|\()/;          // 裸引用：tb. 或 tb(
const BINDING_RE = /(?:\b(?:const|let|var)\b[^;]*\btb\b|\bfunction\s+tb\b|\{\s*tb\s*(?::|,|\}))/;

let flagged = 0, checked = 0;
const walk = dir => {
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    if (name.isDirectory()) { if (!SKIP.has(name.name)) walk(path.join(dir, name.name)); continue; }
    if (!name.name.endsWith('.js')) continue;
    const file = path.join(dir, name.name);
    const src = fs.readFileSync(file, 'utf8');
    if (!USAGE_RE.test(src)) continue;
    checked++;
    if (!BINDING_RE.test(src)) {
      flagged++;
      console.error(`✗ ${path.relative(path.dirname(testDir), file)}：裸引用 tb 但未绑定 ./_tb（补 const tb=require('./_tb') 或去除引用）`);
    }
  }
};
walk(testDir);
console.log(`tb 绑定检查：${checked} 个文件引用 tb，${flagged} 个漏绑定`);
process.exit(flagged ? 1 : 0);
