'use strict';
// Gate-only discovery: never require a candidate test file (even --list can have side effects).
const fs = require('node:fs');
const espree = require('espree');
function parse(source) {
  return espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module', range: true, ecmaFeatures: { jsx: true } });
}
function properties(node) {
  if (node?.type !== 'ObjectExpression') throw new Error('expected a static object literal');
  const out = new Map();
  for (const p of node.properties) {
    if (p.type !== 'Property' || p.computed || p.kind !== 'init') throw new Error('dynamic/spread metadata is not supported');
    const key = p.key.type === 'Identifier' ? p.key.name : p.key.value;
    if (typeof key !== 'string' || out.has(key)) throw new Error('invalid or duplicate metadata key');
    out.set(key, p.value);
  }
  return out;
}
function literal(node) {
  if (node?.type === 'Literal') return node.value;
  if (node?.type === 'ArrayExpression') return node.elements.map(literal);
  if (node?.type === 'ObjectExpression') return Object.fromEntries([...properties(node)].map(([k, v]) => [k, literal(v)]));
  throw new Error('expected literal metadata');
}
function readDomain(file, source = fs.readFileSync(file, 'utf8')) {
  try {
    const ast = parse(source);
    const imported = ast.body.some(n => n.type === 'VariableDeclaration' && n.declarations.some(d =>
      d.id.type === 'ObjectPattern' && d.id.properties.some(p => p.key?.name === 'defineDomain' && p.value?.name === 'defineDomain') &&
      d.init?.type === 'CallExpression' && d.init.callee.name === 'require' && /^\.\.\/\_domain(?:\.js)?$/.test(d.init.arguments[0]?.value)));
    const calls = ast.body.filter(n => n.type === 'ExpressionStatement' && n.expression.type === 'CallExpression' && n.expression.callee.name === 'defineDomain').map(n => n.expression);
    if (!imported || calls.length !== 1) throw new Error('expected one top-level defineDomain from ../_domain');
    const call = calls[0];
    if (call.arguments.length !== 3 || call.arguments[0].name !== 'module') throw new Error('expected defineDomain(module, options, suites)');
    const options = literal(call.arguments[1]);
    if (!options || Array.isArray(options) || typeof options !== 'object') throw new Error('options must be an object');
    const suites = [], origins = Object.create(null), sources = Object.create(null);
    for (const [name, node] of properties(call.arguments[2])) {
      if (!/^[a-zA-Z0-9][\w-]*$/.test(name)) throw new Error('invalid suite name');
      const fields = properties(node), origin = literal(fields.get('origin')), run = fields.get('run');
      if (typeof origin !== 'string' || !/^[\w-]+\.(?:c|m)?js$/.test(origin)) throw new Error('invalid origin');
      if (!['FunctionExpression', 'ArrowFunctionExpression'].includes(run?.type)) throw new Error('run must be a function literal');
      suites.push(name); origins[name] = origin; sources[name] = source.slice(...run.range);
    }
    if (!suites.length) throw new Error('empty domain');
    return { suites, origins, sources, options };
  } catch (e) { throw new Error(`${file}: static domain metadata: ${e.message}`); }
}
module.exports = { parse, literal, readDomain };
