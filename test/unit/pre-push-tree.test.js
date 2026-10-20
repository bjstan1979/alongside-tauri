'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/unit/ 前的目录 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const hook = path.resolve(HERE, '../scripts/githooks/pre-push');
const ZERO = '0'.repeat(40);

function fixture(t, hit = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-push-tree-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, ALONGSIDE_PUSH_SUITES_DRY: '1' };
  delete env.ALONGSIDE_SKIP_PUSH_SUITES;
  // Keep caller git overrides from pointing the fixture at the real checkout.
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
  const put = (name, contents = 'changed\n') => {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  };
  git('init', '--quiet');
  git('config', 'user.email', 'hook-test@example.invalid');
  git('config', 'user.name', 'Hook test');
  git('config', 'core.hooksPath', '.git/disabled-hooks');
  for (const name of ['src/host/proposals.js', 'src/dependency.js', 'test/non-hit.js', 'package.json', 'package-lock.json', 'README.md'])
    put(name, 'original\n');
  put('package.json', '{}\n');
  put('.gitignore', '*.sqlite\ntmp/\n');
  git('add', '.');
  git('commit', '--quiet', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  put(hit ? 'src/host/proposals.js' : 'README.md');
  git('add', '.');
  git('commit', '--quiet', '-m', 'push');
  const sha = git('rev-parse', 'HEAD');
  const run = (refs = [{ sha, remote: base }]) => {
    const result = spawnSync(process.execPath, [hook], {
      cwd: dir, env, encoding: 'utf8', timeout: 10000,
      input: refs.map(r => `refs/heads/local ${r.sha} refs/heads/remote ${r.remote}\n`).join(''),
    });
    assert.ifError(result.error);
    return { ...result, output: result.stdout + result.stderr };
  };
  return { dir, env, git, put, base, sha, run };
}
function rejected(result, pattern) {
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, pattern);
  assert.doesNotMatch(result.output, /DRY RUN/);
}

test('clean pushed tree passes in dry mode, including ignored runtime SQLite/temp files', t => {
  const f = fixture(t);
  f.put('runtime.sqlite');
  f.put('tmp/runtime.js');
  const result = f.run();
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /browser\/tools:ops-coverage/);
  assert.match(result.output, /DRY RUN/);
});

test('new branch compares the full tree when origin/master is unavailable', t => {
  const f = fixture(t);
  const result = f.run([{ sha: f.sha, remote: ZERO }]);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /DRY RUN/);
});

for (const name of ['test/non-hit.js', 'src/dependency.js', 'package.json', 'package-lock.json']) {
  test(`dirty non-trigger dependency rejects: ${name}`, t => {
    const f = fixture(t);
    f.put(name);
    rejected(f.run(), new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  });
}

test('staged non-trigger change rejects even when worktree is restored to pushed contents', t => {
  const f = fixture(t);
  f.put('test/non-hit.js');
  f.git('add', 'test/non-hit.js');
  f.put('test/non-hit.js', 'original\n');
  rejected(f.run(), /test\/non-hit\.js/);
});

for (const name of ['test/new helper.js', 'src/new\ndependency.js', 'scripts/new-tool.sh']) {
  test(`untracked executable/test input rejects: ${JSON.stringify(name)}`, t => {
    const f = fixture(t);
    f.put(name);
    if (name.endsWith('.sh')) fs.chmodSync(path.join(f.dir, name), 0o755);
    rejected(f.run(), /未跟踪/);
  });
}

test('tracked deletion and filenames containing shell metacharacters are safely rejected', t => {
  const f = fixture(t);
  const name = 'test/space ; $(touch INJECTED).js';
  f.put(name);
  f.git('add', name);
  f.git('commit', '--quiet', '-m', 'odd filename');
  const sha = f.git('rev-parse', 'HEAD');
  fs.unlinkSync(path.join(f.dir, name));
  rejected(f.run([{ sha, remote: f.base }]), /INJECTED/);
  assert.equal(fs.existsSync(path.join(f.dir, 'INJECTED')), false);
});

test('every pushed sha must match, not just checked-out HEAD', t => {
  const f = fixture(t);
  rejected(f.run([{ sha: f.sha, remote: f.base }, { sha: f.base, remote: f.base }]), /src\/host\/proposals\.js/);
});

for (const failingArg of ['--cached', 'ls-files']) {
  test(`git guard failure fails closed after suite selection: ${failingArg}`, t => {
    const f = fixture(t);
    const bin = path.join(f.dir, '.git', 'test-bin');
    fs.mkdirSync(bin);
    // Forward actual git commands, failing only the selected guard operation.
    const wrapper = `#!${process.execPath}\nconst {spawnSync}=require('node:child_process');\nconst args=process.argv.slice(2);\nif(args.includes(${JSON.stringify(failingArg)})){console.error('injected git failure');process.exit(73);}\nconst r=spawnSync('git',args,{stdio:'inherit',env:{...process.env,PATH:${JSON.stringify(f.env.PATH)}}});\nprocess.exit(r.status === null ? 1 : r.status);\n`;
    fs.writeFileSync(path.join(bin, 'git'), wrapper, { mode: 0o755 });
    f.env.PATH = bin + path.delimiter + f.env.PATH;
    const result = f.run();
    rejected(result, /git 比较\/检查失败/);
    assert.match(result.output, /browser\/tools:ops-coverage/);
    assert.match(result.output, /injected git failure/);
  });
}

test('invalid comparison objects fail closed rather than silently selecting no suites', t => {
  const f = fixture(t);
  rejected(f.run([{ sha: f.sha, remote: '1'.repeat(40) }]), /git 比较\/检查失败/);
});

test('no hit remains a no-op despite tracked and untracked drift', t => {
  const f = fixture(t, false);
  f.put('test/non-hit.js');
  f.git('add', 'test/non-hit.js');
  f.put('src/dependency.js');
  f.put('test/untracked.js');
  const result = f.run();
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /无需跑套件/);
  assert.doesNotMatch(result.output, /DRY RUN/);
});
