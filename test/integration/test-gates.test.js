'use strict';
// Run only static gates in disposable repositories. No bridge, database, model, or browser is started.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '../..');
const { parse, literal } = require('../../scripts/test-domain-metadata.cjs');
const GATES = ['check-tb-binding', 'check-test-registry', 'check-fixture-reuse', 'check-push-suites', 'verify-package-manifest', 'check-runtime-contract'];
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-gates-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (name, source) => { const full = path.join(root, name); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, source); };
  const copy = name => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.cpSync(path.join(ROOT, name), path.join(root, name), { recursive: true }); };
  copy('test');
  put('eslint.config.mjs', ''); // README reference only; never loaded.
  for (const gate of [...GATES, 'test-domain-metadata']) copy(`scripts/${gate}.cjs`);
  for (const name of ['package.json', 'scripts/githooks/pre-push', 'scripts/githooks/pre-commit', 'src/runtime-contract.js', 'src/bn/island.jsx', 'src/host/editor-adapter.js', 'docs/upgrade-policy.md']) copy(name);
  const ast = parse(fs.readFileSync(path.join(root, 'scripts/githooks/pre-push'), 'utf8'));
  const table = ast.body.filter(n => n.type === 'VariableDeclaration').flatMap(n => n.declarations).find(d => d.id.name === 'SUITES');
  for (const file of literal(table.init).flatMap(s => s.files)) if (!fs.existsSync(path.join(root, file))) put(file, '');
  const run = gate => {
    const result = spawnSync(process.execPath, [`scripts/${gate}.cjs`], {
      cwd: root, encoding: 'utf8', timeout: 20000,
      env: { ...process.env, NODE_PATH: [path.join(ROOT, 'node_modules'), process.env.NODE_PATH].filter(Boolean).join(path.delimiter) },
    });
    assert.ifError(result.error);
    return { code: result.status, output: result.stdout + result.stderr };
  };
  const pass = gate => { const r = run(gate); assert.equal(r.code, 0, r.output); };
  const fail = (gate, expected) => { const r = run(gate); assert.notEqual(r.code, 0, r.output); assert.match(r.output, expected); };
  const mutate = (file, change) => put(file, change(fs.readFileSync(path.join(root, file), 'utf8')));
  return { root, put, run, pass, fail, mutate };
}
function domain(suites, prefix = '') {
  return `${prefix}\nconst { defineDomain } = require('../_domain');\ndefineDomain(module, {browser: false}, {${suites}});`;
}
test('tb gate: parse errors, cjs, per-suite binding, and side-effect-free discovery', t => {
  const f = fixture(t); f.pass('check-tb-binding');
  f.put('test/integration/probe.js', domain('good: {origin:"good.js", run: () => { const tb = {}; tb.ok(); }}, bad: {origin:"bad.js", run: () => { tb.ok(); }}', 'throw new Error("CANDIDATE_EXECUTED");'));
  f.fail('check-tb-binding', /probe.js:bad/);
  f.put('test/integration/probe.js', domain('good: {origin:"good.js", run: () => {}}', 'throw new Error("CANDIDATE_EXECUTED");'));
  f.pass('check-tb-binding');
  f.put('test/unit/probe.cjs', 'tb.missing();'); f.fail('check-tb-binding', /probe.cjs/);
  f.put('test/unit/probe.cjs', 'const = ;'); f.fail('check-tb-binding', /parse failed/);
  f.put('test/unit/probe.cjs', 'const tb = {}; tb.ok();'); f.pass('check-tb-binding');
  f.put('test/integration/probe.js', 'module.exports = { suites: ["fake"] };'); f.fail('check-tb-binding', /static domain metadata/);
});
test('registry: directory boundaries, extensions, README, and static metadata', t => {
  const f = fixture(t); f.put('test/README.md', '# Test layout'); f.pass('check-test-registry');
  f.put('test/unknown/probe.js', 'throw new Error("never execute");'); f.fail('check-test-registry', /未知测试根目录/);
  fs.rmSync(path.join(f.root, 'test/unknown'), { recursive: true });
  f.put('test/manual/nested/probe.js', ''); f.fail('check-test-registry', /不允许嵌套/);
  fs.rmSync(path.join(f.root, 'test/manual/nested'), { recursive: true });
  f.put('test/integration/probe.cjs', domain('a:{origin:"a.js",run:()=>{}}')); f.fail('check-test-registry', /必须是 .js/);
  fs.rmSync(path.join(f.root, 'test/integration/probe.cjs'));
  f.put('test/integration/probe.js', domain('a:{origin:"a.js",run:()=>{}}', 'throw new Error("CANDIDATE_EXECUTED");')); f.pass('check-test-registry');
  for (const suites of ['...unknown', '', 'a:{run:()=>{}}', 'a:{origin:"a.js",run:unknown}']) {
    f.put('test/integration/probe.js', domain(suites)); f.fail('check-test-registry', /static domain metadata/);
  }
  f.put('test/integration/probe.js', domain('a:{origin:"a.js",run:()=>{}},a:{origin:"b.js",run:()=>{}}')); f.fail('check-test-registry', /duplicate/);
});
test('fixture ratchets: qualified exemptions, inherited names, and seven migrated suites', t => {
  const f = fixture(t); f.pass('check-fixture-reuse');
  for (const name of ['toString', 'desktop', 'multipage-proposals']) {
    f.put('test/integration/probe.js', domain(`"${name}":{origin:"probe.js",run:()=>{ fs.cpSync('${'ven' + 'dor'}', 'copy'); }}`));
    f.fail('check-fixture-reuse', /probe.js/);
  }
  f.put('test/integration/probe.js', domain('a:{origin:"a.js",run:()=>{}}', 'throw new Error("CANDIDATE_EXECUTED");')); f.pass('check-fixture-reuse');
  for (const [file, suite] of [['security','audit-fixes'], ['references','word'], ['tools','web-search'], ['companion','inbox'], ['workspace','materials-layout'], ['workspace','riso-ui'], ['workspace','toolbar-toggles']]) {
    const name = `test/browser/${file}.js`, original = fs.readFileSync(path.join(f.root, name), 'utf8');
    // Replace just this run function, preserving all other suite metadata.
    const ast = parse(original), call = ast.body.find(n => n.expression?.callee?.name === 'defineDomain').expression;
    const prop = call.arguments[2].properties.find(p => p.key.value === suite);
    const run = prop.value.properties.find(p => p.key.name === 'run').value;
    f.put(name, original.slice(0, run.range[0]) + '()=>{}' + original.slice(run.range[1]));
    f.fail('check-fixture-reuse', /MIGRATED/); f.put(name, original);
  }
});
test('push gate: both executable hooks, target integrity, self triggers, shared consumers', t => {
  const f = fixture(t); f.pass('check-push-suites');
  for (const hook of ['pre-commit', 'pre-push']) {
    const name = path.join(f.root, 'scripts/githooks', hook), mode = fs.statSync(name).mode;
    fs.chmodSync(name, 0o644); f.fail('check-push-suites', /可执行位/); fs.chmodSync(name, mode);
  }
  const hook = 'scripts/githooks/pre-push', original = fs.readFileSync(path.join(f.root, hook), 'utf8');
  f.put(hook, original.replace('browser/tools:ops-coverage', 'browser/tools:unknown')); f.fail('check-push-suites', /unknown suite/);
  f.put(hook, original.replace('"test/browser/tools.js",', '')); f.fail('check-push-suites', /自身触发路径/);
  f.put(hook, original.replace('"browser/workspace:riso-ui",', '')); f.fail('check-push-suites', /缺少消费者/);
  f.put(hook, original.replace('"src/host/proposals.js"', '"missing-source.js"')); f.fail('check-push-suites', /触发路径不存在/);
  f.put(hook, original.replace('"src/host/proposals.js"', '"src/host/proposal-store.js"')); f.fail('check-push-suites', /触发路径有重复/);
  f.put(hook, original);
  f.mutate('test/browser/tools.js', s => 'throw new Error("CANDIDATE_EXECUTED");\n' + s); f.pass('check-push-suites');
});
test('manifest: actual chains pass and each mandatory gate is non-removable', t => {
  const f = fixture(t); f.pass('verify-package-manifest');
  const original = JSON.parse(fs.readFileSync(path.join(f.root, 'package.json'), 'utf8'));
  assert.equal(original.scripts['test:manifest'], undefined);
  for (const chain of ['test:chain', 'test:fast:chain']) for (const gate of GATES) {
    const pkg = structuredClone(original);
    pkg.scripts[chain] = pkg.scripts[chain].split(' && ').filter(s => s !== `node scripts/${gate}.cjs`).join(' && ');
    f.put('package.json', JSON.stringify(pkg)); f.fail('verify-package-manifest', /缺少必需门禁/);
  }
  for (const key of ['start', 'build', 'build:host', 'build:pm', 'build:md', 'desktop:package']) {
    const pkg = structuredClone(original); delete pkg.scripts[key]; f.put('package.json', JSON.stringify(pkg)); f.fail('verify-package-manifest', /缺少 scripts/);
  }
});
test('runtime contract gate rejects isolated version drift without starting runtime', t => {
  const f = fixture(t); f.pass('check-runtime-contract');
  f.mutate('src/runtime-contract.js', s => s.replace(/EDITOR_CONTRACT_VERSION\s*=\s*\d+/, 'EDITOR_CONTRACT_VERSION = 999999'));
  f.fail('check-runtime-contract', /contract version mismatch/);
  fs.copyFileSync(path.join(ROOT, 'src/runtime-contract.js'), path.join(f.root, 'src/runtime-contract.js'));
  f.mutate('src/host/editor-adapter.js', s => s.replaceAll('validateContract', 'removedValidation'));
  f.fail('check-runtime-contract', /not wired/);
});
