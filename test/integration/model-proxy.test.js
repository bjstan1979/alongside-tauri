'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/integration/ 前的目录 */
/* Model proxy integration: the browser never receives the key, while the
   bridge forwards OpenAI-compatible requests with the stored credential. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const {freePort}=require('../_ports');

const root = path.resolve(HERE, '..');
const wait = async (fn, ms = 20000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if (await fn()) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('fixture timeout');
};

test('model proxy keeps keys server-side and forwards stream/non-stream', async t => {
  const harness=require('../_harness');
  const tmp = harness.fixtureDir({ kind:'full', prefix:'alongside-model-proxy-' });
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
  const token = 'model-proxy-fixture';
  const bridge = await harness.startBridge({ cwd: tmp, token, stdio: 'ignore' });
  const base = bridge.base, child = bridge.child;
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

test('deepseek-flash 思考模型：合成及真实工具续轮保留/补齐 reasoning_content，上游 400 透传 upstream_status', async t => {
  const harness = require('../_harness');
  const tmp = harness.fixtureDir({ kind: 'full', prefix: 'alongside-deepseek-proxy-' });
  const upstreamPort = await freePort();
  const requests = [];
  let force400 = false;
  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      requests.push(parsed);
      if (force400) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'forced invalid request' } }));
        return;
      }
      const missingReasoning = parsed.messages?.find(m => m.role === 'assistant' && m.tool_calls?.length && (typeof m.reasoning_content !== 'string' || !m.reasoning_content.trim()));
      if (missingReasoning) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Missing reasoning_content field in the assistant message' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '读取完成，共两句原文。' }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise(resolve => upstream.listen(upstreamPort, '127.0.0.1', resolve));
  const token = 'deepseek-proxy-fixture';
  const bridge = await harness.startBridge({ cwd: tmp, token, stdio: 'ignore' });
  t.after(() => {
    upstream.close();
    try { bridge.child.kill('SIGKILL'); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const api = (route, body) => fetch(bridge.base + route, {
    method: 'POST',
    headers: { 'X-Alongside-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  let response = await api('/api/model-config', {
    expected_version: 0,
    config: { provider: 'openai', base: 'http://127.0.0.1:' + upstreamPort + '/v1', key: 'sk-deepseek', model: 'deepseek-flash' },
  });
  assert.equal(response.status, 200);

  // 合成 resume 工具调用续轮（无 reasoning_content，content: null）→ 自动补齐后上游返回 200
  response = await api('/api/chat/completions', {
    model: 'deepseek-flash',
    stream: false,
    messages: [
      { role: 'user', content: '听听自己的声音' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'resume-1', type: 'function', function: { name: 'read_workspace', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'resume-1', content: '{"ok":true}' },
    ],
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).choices[0].message.content, '读取完成，共两句原文。');
  assert.equal(requests.at(-1).messages[1].content, '');
  assert.ok(requests.at(-1).messages[1].reasoning_content.trim().length > 0);

  // 真实工具调用带 reasoning_content → 原样透传给上游
  response = await api('/api/chat/completions', {
    model: 'deepseek-flash',
    stream: false,
    messages: [
      { role: 'user', content: '再看一次' },
      { role: 'assistant', content: null, reasoning_content: '需要先读历史版本', tool_calls: [{ id: 'call_real', type: 'function', function: { name: 'note_history', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'call_real', content: '{"ok":true}' },
    ],
  });
  assert.equal(response.status, 200);
  assert.equal(requests.at(-1).messages[1].reasoning_content, '需要先读历史版本');

  // 上游明确返回 400 → 代理响应包含 upstream_status:400 与 HTTP 400 文案
  force400 = true;
  response = await api('/api/chat/completions', {
    model: 'deepseek-flash',
    stream: false,
    messages: [{ role: 'user', content: '触发400' }],
  });
  assert.equal(response.status, 502);
  const errPayload = await response.json();
  assert.equal(errPayload.upstream_status, 400);
  assert.match(errPayload.error, /HTTP 400/);
});
