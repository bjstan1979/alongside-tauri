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
   （假阴性，只会放过不会误伤；真漏网由运行时兜底）。
   重构后补了一层：域文件一个文件里装着 5–13 个套件，只按文件查的话「A 套件绑了、B 套件漏绑」
   会被整体判为已绑定。所以除整文件外，再按套件块各查一遍（通过共享静态 AST 元数据解析器
   读取 run 函数原文，不执行候选脚本；语法/元数据错误一律失败）。 */
const fs = require('node:fs');
const path = require('node:path');

const testDir = path.resolve(__dirname, '..', 'test');
const SKIP = new Set(['e2e', 'manual']); // 与 eslint ignores 一致：视口自动化夹具与真人走查素材非门禁对象
const { parse, readDomain } = require('./test-domain-metadata.cjs');
const isBinding = (node, name = 'tb') => {
  if (!node) return false;
  if (node.type === 'Identifier') return node.name === name;
  if (node.type === 'RestElement' || node.type === 'AssignmentPattern') return isBinding(node.argument || node.left, name);
  if (node.type === 'ArrayPattern') return node.elements.some(x => isBinding(x, name));
  if (node.type === 'ObjectPattern') return node.properties.some(p => p.type === 'RestElement'
    ? isBinding(p.argument, name) : isBinding(p.value, name));
  return false;
};
const inspect = src => {
  const ast = parse(src);
  let usage = false, binding = false;
  const walkAst = (node, parent) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'VariableDeclarator' && isBinding(node.id)) binding = true;
    if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type) &&
        (isBinding(node.id) || node.params.some(p => isBinding(p)))) binding = true;
    if ((node.type === 'ImportDefaultSpecifier' || node.type === 'ImportSpecifier') && isBinding(node.local)) binding = true;
    if (node.type === 'Identifier' && node.name === 'tb') {
      const member = parent?.type === 'MemberExpression' && parent.object === node;
      const call = parent?.type === 'CallExpression' && parent.callee === node;
      if (member || call) usage = true;
    }
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'range', 'tokens', 'comments'].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(child => walkAst(child, node));
      else if (value && typeof value === 'object') walkAst(value, node);
    }
  };
  walkAst(ast, null); return { usage, binding };
};

let flagged = 0, checked = 0, suitesChecked = 0;
const complain = (label) => {
  flagged++;
  console.error(`✗ ${label}：裸引用 tb 但未绑定 _tb（补 const tb=require('./_tb') 或去除引用）`);
};
const walk = dir => {
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    if (name.isDirectory()) { if (!SKIP.has(name.name)) walk(path.join(dir, name.name)); continue; }
    if (!/\.(c|m)?js$/.test(name.name)) continue;
    const file = path.join(dir, name.name);
    const rel = path.relative(path.dirname(testDir), file);
    const src = fs.readFileSync(file, 'utf8');
    let result;
    try { result = inspect(src); } catch (e) { flagged++; console.error(`✗ ${rel}: parse failed: ${e.message}`); continue; }
    if (result.usage) {
      checked++;
      if (!result.binding) complain(rel);
    }
    /* 域文件：再按套件块逐个查，避免同文件内一个套件绑定掩盖另一个套件漏绑。 */
    if (name.name.endsWith('.test.js') || name.name.startsWith('_')) continue;
    const layer = path.relative(testDir, dir);
    if (!['integration', 'browser'].includes(layer)) continue;
    let mod;
    try { mod = readDomain(file, src); } catch (e) { flagged++; console.error(`✗ ${rel}: ${e.message}`); continue; }
    for (const suite of mod.suites) {
      const unit = inspect('(' + mod.sources[suite] + ')');
      if (!unit.usage) continue;
      suitesChecked++;
      if (!unit.binding) complain(`${rel}:${suite}`);
    }
  }
};
walk(testDir);
console.log(`tb 绑定检查：${checked} 个文件 + ${suitesChecked} 个套件块引用 tb，${flagged} 个漏绑定`);
process.exit(flagged ? 1 : 0);
