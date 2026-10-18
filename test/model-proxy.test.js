'use strict';
/* Model proxy integration: the browser never receives the key, while the
   bridge forwards OpenAI-compatible requests with the stored credential. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const freePort = () => new Promise(resolve => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
});
const wait = async (fn, ms = 20000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if (await fn()) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('fixture timeout');
};

test('model proxy keeps keys server-side and forwards stream/non-stream', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-model-proxy-'));
  const upstreamPort = await freePort();
  const requests = [];
  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      requests.push({ url: req.url, auth: req.headers.authorization, body: parsed });
      if (parsed.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '流式回答' }, finish_reason: null }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '普通回答' }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise(resolve => upstream.listen(upstreamPort, '127.0.0.1', resolve));
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const token = 'model-proxy-fixture';
  const child = spawn(process.execPath, [path.join(root, 'alongside-bridge.js'), String(port)], {
    cwd: tmp,
    env: { ...process.env, ALONGSIDE_DATA_DIR: tmp, ALONGSIDE_HOST: '127.0.0.1', ALONGSIDE_TOKEN: token },
    stdio: 'ignore',
  });
  t.after(() => {
    upstream.close();
    try { child.kill('SIGKILL'); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const api = (route, body, method = 'POST') => fetch(base + route, {
    method,
    headers: { 'X-Alongside-Token': token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await wait(async () => (await fetch(base + '/api/session')).status === 401);

  let response = await api('/api/model-config', {
    expected_version: 0,
    config: {
      provider: 'openai', base: 'http://127.0.0.1:' + upstreamPort + '/v1',
      key: 'sk-main-proxy', model: 'proxy-main',
      compression: { enabled: true, provider: 'openai', base: 'http://127.0.0.1:' + upstreamPort + '/v1', key: 'sk-summary-proxy', model: 'proxy-summary' },
    },
  });
  assert.equal(response.status, 200);
  response = await api('/api/model-config', undefined, 'GET');
  const masked = await response.json();
  assert.equal(masked.config.key, '');
  assert.equal(masked.config.key_set, true);
  assert.equal(masked.config.compression.key, '');
  assert.equal(masked.config.compression.key_set, true);
  assert.equal(JSON.stringify(masked).includes('sk-main-proxy'), false);
  assert.equal(JSON.stringify(masked).includes('sk-summary-proxy'), false);

  response = await api('/api/chat/completions', { model: 'ignored', messages: [{ role: 'user', content: 'hello' }], stream: false });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).choices[0].message.content, '普通回答');
  assert.equal(requests.at(-1).auth, 'Bearer sk-main-proxy');
  assert.equal(requests.at(-1).body.model, 'proxy-main');
  assert.equal(requests.at(-1).body.messages[0].content, 'hello');

  response = await api('/api/chat/completions', { model: 'ignored', messages: [{ role: 'user', content: 'stream' }], stream: true });
  assert.equal(response.status, 200);
  const stream = await response.text();
  assert.match(stream, /流式回答/);
  assert.match(stream, /\[DONE\]/);
  assert.equal(requests.at(-1).auth, 'Bearer sk-main-proxy');
  assert.equal(requests.at(-1).body.stream, true);

  response = await api('/api/chat/completions?compression=1', { model: 'ignored', messages: [{ role: 'user', content: 'summary' }], stream: false });
  assert.equal(response.status, 200);
  assert.equal(requests.at(-1).auth, 'Bearer sk-summary-proxy');
  assert.equal(requests.at(-1).body.model, 'proxy-summary');

  // Empty secret fields preserve the stored value; masked config never overwrites it.
  response = await api('/api/model-config', { expected_version: masked.version, config: { ...masked.config, model: 'proxy-main-2' } });
  assert.equal(response.status, 200);
  response = await api('/api/chat/completions', { model: 'ignored', messages: [{ role: 'user', content: 'after save' }], stream: false });
  assert.equal(response.status, 200);
  assert.equal(requests.at(-1).auth, 'Bearer sk-main-proxy');
  assert.equal(requests.at(-1).body.model, 'proxy-main-2');
});
