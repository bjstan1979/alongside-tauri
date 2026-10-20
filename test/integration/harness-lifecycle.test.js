'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const vm = require('node:vm');
const { waitForBridge, freePort, release, _leases } = require('../_ports');
const { stopChild } = require('../_process');
const harness = require('../_harness');

async function localServer(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

for (const phase of ['headers', 'body']) {
  test(`waitForBridge bounds hanging ${phase}`, { timeout: 5000 }, async t => {
    let requests = 0;
    const base = await localServer(t, (_req, res) => {
      requests++;
      if (phase === 'body') { res.writeHead(200); res.flushHeaders(); res.write('{"session":'); }
    });
    const started = Date.now();
    await assert.rejects(waitForBridge({ base, token: 'secret', timeoutMs: 200 }), error => {
      assert.match(error.message, /200ms/);
      assert.ok(error.message.includes(base));
      assert.match(error.message, /最后结果：.+/);
      return true;
    });
    assert.ok(requests > 0);
    assert.ok(Date.now() - started < 2000, 'fetch and response.text share the deadline');
  });
}

test('waitForBridge authenticates readiness and preserves HTTP/body diagnostics', async t => {
  const base = await localServer(t, (req, res) => {
    if (req.headers['x-alongside-token'] !== 'secret') { res.writeHead(401); res.end('unauthorized'); return; }
    res.end(req.url === '/html' ? '<html>ready</html>' : req.url === '/bad' ? '{}' : '{"session":{}}');
  });
  assert.equal(await waitForBridge({ base, token: 'secret', timeoutMs: 1000 }), true);
  assert.equal(await waitForBridge({ base, path: '/html', kind: 'html', token: 'secret', timeoutMs: 1000 }), true);
  // Real HTTP authentication is separate from the polling deadline's last diagnostic.
  const unauthorized = await fetch(base + '/api/session', { headers: { 'X-Alongside-Token': 'wrong' } });
  assert.equal(unauthorized.status, 401);
  assert.equal(await unauthorized.text(), 'unauthorized');
  await assert.rejects(waitForBridge({ base, timeoutMs: 0 }), /0ms/);
});

test('waitForBridge preserves HTTP/body diagnostics at its deadline deterministically', async () => {
  const source = fs.readFileSync(require.resolve('../_ports'), 'utf8');
  for (const scenario of [
    { status: 401, body: 'unauthorized', token: 'wrong', diagnostic: /HTTP 401/ },
    { status: 200, body: '{}', token: 'secret', diagnostic: /unexpected body: \{\}/ },
  ]) {
    let now = 0, requests = 0;
    const sandbox = { module: { exports: {} }, require, AbortSignal,
      Date: { now: () => now },
      fetch: async (url, options) => {
        requests++;
        assert.equal(url, 'http://127.0.0.1:12345/api/session');
        assert.equal(options.headers['X-Alongside-Token'], scenario.token);
        now = 1000; // Complete this response at the deadline: no retry/sleep race.
        return new Response(scenario.body, { status: scenario.status });
      },
      setTimeout: () => { throw new Error('unexpected retry after deadline'); },
    };
    vm.runInNewContext(source, sandbox, { filename: require.resolve('../_ports') });
    await assert.rejects(sandbox.module.exports.waitForBridge({
      base: 'http://127.0.0.1:12345', token: scenario.token, timeoutMs: 1000,
    }), scenario.diagnostic);
    assert.equal(requests, 1);
  }
});

async function readyChild(t, source) {
  const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => stopChild(child, 50));
  await once(child.stdout, 'data');
  return child;
}

test('stopChild reaps graceful children and removes temporary listeners', async t => {
  const child = await readyChild(t, "process.on('SIGTERM', () => process.exit(0)); console.log('ready'); setInterval(() => {}, 1000);");
  const before = { exit: child.listenerCount('exit'), error: child.listenerCount('error') };
  await stopChild(child, 500);
  assert.equal(child.exitCode, 0);
  assert.equal(child.listenerCount('exit'), before.exit);
  assert.equal(child.listenerCount('error'), before.error);
  await stopChild(child, 10);
});

test('stopChild accepts already-exited and absent children', async () => {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)']);
  await once(child, 'exit');
  await stopChild(child, 10);
  await stopChild(null);
  assert.equal(child.exitCode, 0);
  assert.equal(child.listenerCount('error'), 0);
});

test('stopChild escalates a real SIGTERM-ignoring child', { timeout: 5000 }, async t => {
  const child = await readyChild(t, "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000);");
  const started = Date.now();
  await stopChild(child, 100);
  assert.equal(child.signalCode, 'SIGKILL');
  assert.ok(Date.now() - started >= 90);
  assert.ok(Date.now() - started < 2000);
  assert.equal(child.listenerCount('exit'), 0);
  assert.equal(child.listenerCount('error'), 0);
});

const minimalBridge = `
const fs = require('node:fs');
const http = require('node:http');
fs.writeFileSync('child.pid', String(process.pid));
process.on('SIGTERM', () => {});
if (process.env.WRITE_TOKEN === '1') fs.writeFileSync('.alongside-token', 'generated-token');
if (process.env.NO_SERVER === '1') setInterval(() => {}, 1000);
else http.createServer((req, res) => {
  if (req.headers['x-alongside-token'] !== (process.env.ALONGSIDE_TOKEN || 'generated-token')) {
    res.writeHead(401); res.end(); return;
  }
  res.end('{"session":{}}');
}).listen(Number(process.argv[2]), '127.0.0.1');
`;

function bridgeDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-lifecycle-'));
  fs.writeFileSync(path.join(dir, 'alongside-bridge.js'), minimalBridge);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const failure of ['readiness', 'token']) {
  test(`startBridge cleans up ${failure} failure and releases its lease`, { timeout: 8000 }, async t => {
    const cwd = bridgeDir(t);
    const port = await freePort();
    t.after(() => release(port));
    const started = Date.now();
    await assert.rejects(harness.startBridge({
      cwd, port, token: failure === 'token' ? undefined : 'secret',
      env: { NO_SERVER: '1' }, timeoutMs: 300,
    }), failure === 'token' ? /\.alongside-token/ : /bridge 未在 300ms/);
    const pid = Number(fs.readFileSync(path.join(cwd, 'child.pid'), 'utf8'));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal(_leases.has(port), false);
    assert.ok(Date.now() - started < 6000);
  });
}

test('startBridge releases its lease on asynchronous spawn failure', { timeout: 5000 }, async t => {
  const cwd = path.join(bridgeDir(t), 'missing-directory');
  const port = await freePort();
  t.after(() => release(port));
  await assert.rejects(harness.startBridge({ cwd, port, timeoutMs: 1000 }), /ENOENT/);
  assert.equal(_leases.has(port), false);
});

test('startBridge supports probe:false and releases the lease on natural exit', { timeout: 5000 }, async t => {
  const cwd = bridgeDir(t);
  fs.writeFileSync(path.join(cwd, 'alongside-bridge.js'), 'setTimeout(() => process.exit(0), 100);');
  const bridge = await harness.startBridge({ cwd, token: 'secret', probe: false });
  t.after(bridge.stop);
  await once(bridge.child, 'exit');
  assert.equal(_leases.has(bridge.port), false);
  await bridge.stop();
});

test('startBridge reads generated token and stop is concurrent/idempotent', { timeout: 8000 }, async t => {
  const cwd = bridgeDir(t);
  const bridge = await harness.startBridge({ cwd, env: { WRITE_TOKEN: '1' }, timeoutMs: 2000 });
  t.after(bridge.stop);
  assert.equal(bridge.token, 'generated-token');
  assert.equal(_leases.has(bridge.port), true);
  await Promise.all([bridge.stop(), bridge.stop()]);
  assert.equal(bridge.child.signalCode, 'SIGKILL');
  assert.equal(_leases.has(bridge.port), false);
  await bridge.stop();
});

test('setup.close awaits escalation, cleanup hooks and directory removal', { timeout: 8000 }, async t => {
  const dir = bridgeDir(t);
  const bootstrap = path.join(dir, 'bootstrap.cjs');
  // Install only the temporary minimal script, before Node loads the main entry.
  fs.writeFileSync(bootstrap, `require('node:fs').copyFileSync(${JSON.stringify(path.join(dir, 'alongside-bridge.js'))}, require('node:path').join(process.cwd(), 'alongside-bridge.js'));`);
  harness.KINDS.lifecycleEmpty = [];
  t.after(() => { delete harness.KINDS.lifecycleEmpty; });
  const h = await harness.setup(null, {
    kind: 'lifecycleEmpty', token: 'secret', seed: { guide: false },
    env: { NODE_OPTIONS: `--require=${JSON.stringify(bootstrap)}` },
  });
  t.after(h.stop);
  const order = [];
  h.onCleanup(() => order.push('first'));
  h.onCleanup(() => order.push('second'));
  const started = Date.now();
  await h.close();
  assert.deepEqual(order, ['second', 'first']);
  assert.equal(h.child.signalCode, 'SIGKILL');
  assert.ok(Date.now() - started >= 2900);
  assert.ok(Date.now() - started < 6000);
  assert.equal(fs.existsSync(h.dir), false);
  assert.equal(_leases.has(h.port), false);
});
