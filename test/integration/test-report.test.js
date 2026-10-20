"use strict";
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { runSegment, segmentsOf, timeoutMs, resolveChain } = require('../../scripts/test-report.cjs');
const ROOT = path.resolve(__dirname, '../..');
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;

// All process fixtures are offline and temporary. Never scan or kill by name.
function fixture(t, chain = 'node scripts/run-tests.cjs integration/services') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-report-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'test/integration'), { recursive: true });
  for (const file of ['scripts/test-report.cjs', 'scripts/run-tests.cjs', 'test/_domain.js']) {
    fs.copyFileSync(path.join(ROOT, file), path.join(root, file));
  }
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { 'test:chain': chain } }));
  fs.writeFileSync(path.join(root, 'test/integration/services.js'), `
    const fs = require('node:fs');
    fs.writeFileSync('domain.pid', String(process.pid));
    require('../_domain.js').defineDomain(module, { browser: false }, {
      hang: { origin: 'fixture.js', run() {
        require('node:fs').writeFileSync('suite.pid', String(process.pid));
        process.on('SIGTERM', () => {});
        setInterval(() => {}, 1000);
      } }
    });
  `);
  t.after(() => {
    for (const file of ['suite.pid', 'domain.pid']) {
      try { process.kill(Number(fs.readFileSync(path.join(root, file), 'utf8')), 'SIGKILL'); } catch {}
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}
function start(root, seconds = '15') {
  const child = spawn(process.execPath, [path.join(root, 'scripts/test-report.cjs')], {
    cwd: root, env: { ...process.env, TEST_REPORT_TIMEOUT: seconds,
      ALONGSIDE_TEST_OWNER: '', ALONGSIDE_SHARE_BROWSER: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '', err = '';
  child.stdout.on('data', b => { out += b; });
  child.stderr.on('data', b => { err += b; });
  const result = once(child, 'exit').then(([code, signal]) => ({ code, signal, out, err }));
  return { child, result };
}
async function ready(root, child) {
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(path.join(root, 'suite.pid'))) {
    assert.equal(child.exitCode, null, 'report exited before suite started');
    assert.ok(Date.now() < deadline, 'suite startup deadline');
    await delay(20);
  }
}
function running(pid) {
  try {
    process.kill(pid, 0);
    // Orphans can remain zombies until the container init reaps them.
    if (process.platform === 'linux') {
      return !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'));
    }
    return true;
  } catch (e) { if (e.code === 'ESRCH' || e.code === 'ENOENT') return false; throw e; }
}
async function assertReaped(root) {
  for (const file of ['domain.pid', 'suite.pid']) {
    const pid = Number(fs.readFileSync(path.join(root, file), 'utf8'));
    const deadline = Date.now() + 2000;
    while (running(pid) && Date.now() < deadline) await delay(20);
    assert.equal(running(pid), false, `${file} (${pid}) still running`);
  }
}

test('report helpers retain their contracts', () => {
  assert.deepEqual(segmentsOf('one && node -e "a && b" && three'), ['one', 'node -e "a && b"', 'three']);
  assert.equal(timeoutMs('0.05'), 50);
  for (const input of ['0', '-1', 'NaN', 'Infinity', '2147484']) assert.throws(() => timeoutMs(input));
  assert.equal(resolveChain('test:fast').key, 'test:fast:chain');
});

test('runSegment preserves separate output, command, and nonzero status', { skip: process.platform === 'win32' }, async () => {
  const cmd = `${quote(process.execPath)} -e 'process.stdout.write("hello");process.stderr.write("oops");process.exitCode=7'`;
  const result = await runSegment(cmd, { timeout: 5000 });
  assert.equal(result.cmd, cmd);
  assert.equal(result.out, 'hello');
  assert.equal(result.err, 'oops');
  assert.equal(result.code, 7);
  assert.equal(result.signal, null);
  assert.equal(result.timedOut, false);
  assert.ok(result.ms >= 0 && result.ms < 5000);
  const ok = await runSegment('printf success', { timeout: 5000 });
  assert.equal(ok.code, 0);
  assert.equal(ok.out, 'success');
  const missing = await runSegment('/nonexistent/alongside-test-report', { shell: false, timeout: 5000 });
  assert.equal(missing.code, 1);
  assert.match(missing.err, /ENOENT/);
});

test('report timeout reaps actual nested run-tests/domain detached groups', { skip: process.platform === 'win32', timeout: 10000 }, async t => {
  const root = fixture(t);
  const { child, result } = start(root, '2');
  t.after(() => child.kill('SIGKILL'));
  await ready(root, child);
  const exit = await result;
  assert.equal(exit.code, 1, exit.err);
  assert.match(exit.out, /超时/);
  await assertReaped(root);
});

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  test(`report ${signal} exits ${code} after nested cleanup`, { skip: process.platform === 'win32', timeout: 10000 }, async t => {
    const root = fixture(t);
    const { child, result } = start(root);
    t.after(() => child.kill('SIGKILL'));
    await ready(root, child);
    child.kill(signal);
    const exit = await result;
    assert.equal(exit.code, code, exit.err);
    assert.equal(exit.signal, null);
    await assertReaped(root);
  });
}

test('CLI continues after failure and reports the aggregate exit code', { timeout: 10000 }, async t => {
  const root = fixture(t, 'node -e "process.exit(7)" && node -e "console.log(123)"');
  const { result } = start(root);
  const exit = await result;
  assert.equal(exit.code, 1, exit.err);
  assert.match(exit.out, /失败 1，超时 0/);
  assert.match(exit.out, /✓ \[2\/2\]/);
});
