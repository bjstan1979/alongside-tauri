'use strict';
/* 后台任务模型门面：OpenAI 兼容路径的流式/非流式、工具调用与 provider 选路。
   用本地 mock HTTP，不触真实供应商。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createLLM, openaiGenerate, resolveModel, normalizeMessages } = require('../../alongside-llm.js');

function fakeDb(config) {
  return { prepare: () => ({ get: () => ({ config: JSON.stringify(config) }) }) };
}
function fakeAntigravity() {
  return {
    calls: [],
    status: () => ({ connected: true, needsLogin: false }),
    generate(...args) { this.calls.push(args); return Promise.resolve({ choices: [{ index: 0, message: { role: 'assistant', content: 'from-antigravity' }, finish_reason: 'stop' }] }); },
  };
}
function startServer(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, base: 'http://127.0.0.1:' + server.address().port + '/v1' }));
  });
}

test('resolveModel: 兼容接口固定当前模型，Antigravity 仅回落老 Gemini id', () => {
  const openai = { provider: 'openai', model: 'gpt-4o-mini' };
  assert.equal(resolveModel(openai, 'gemini-3-pro-high'), 'gpt-4o-mini');
  assert.equal(resolveModel(openai, 'claude-sonnet-4-5'), 'gpt-4o-mini');
  assert.equal(resolveModel(openai, 'deepseek-chat'), 'gpt-4o-mini');
  assert.equal(resolveModel(openai, ''), 'gpt-4o-mini');
  assert.equal(resolveModel({ provider: 'openai', model: '' }, 'qwen-max'), 'qwen-max');
  assert.equal(resolveModel({ provider: 'antigravity', model: 'gemini-3-pro' }, 'gemini-2.5-pro'), 'gemini-3-pro');
  assert.equal(resolveModel({ provider: 'antigravity', model: 'gemini-3-pro' }, 'claude-sonnet-4-5'), 'claude-sonnet-4-5');
});

test('normalizeMessages: 去掉 antigravity 字段，保留工具调用契约', () => {
  const out = normalizeMessages([
    { role: 'assistant', content: 'x', extra_content: { google: {} }, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_note', arguments: '{"a":1}' }, extra_content: { google: {} } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'ok' },
  ]);
  assert.deepEqual(out[0], { role: 'assistant', content: 'x', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_note', arguments: '{"a":1}' } }] });
  assert.deepEqual(out[1], { role: 'tool', content: 'ok', tool_call_id: 'c1' });
});

test('非流式：解析 content/reasoning/tool_calls，并按模型选择 max_tokens 字段', async () => {
  let seen;
  const { server, base } = await startServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      seen = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body) };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '报告', reasoning_content: '想一想', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_note', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }));
    });
  });
  try {
    const out = await openaiGenerate({ provider: 'openai', base, key: 'sk-test', model: 'gpt-4o-mini' }, { model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }], max_tokens: 123, temperature: 0.2 });
    assert.equal(seen.url, '/v1/chat/completions');
    assert.equal(seen.auth, 'Bearer sk-test');
    assert.equal(seen.body.max_tokens, 123);
    assert.equal(out.choices[0].message.content, '报告');
    assert.equal(out.choices[0].message.reasoning_content, '想一想');
    assert.equal(out.choices[0].finish_reason, 'tool_calls');
    assert.equal(out.choices[0].message.tool_calls[0].function.name, 'read_note');
  } finally { server.close(); }
});

test('流式：累积正文/推理/工具参数，onChunk 收到增量', async () => {
  const { server, base } = await startServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      assert.equal(JSON.parse(body).stream, true);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const frames = [
        { choices: [{ index: 0, delta: { reasoning_content: '思' } }] },
        { choices: [{ index: 0, delta: { content: '你' } }] },
        { choices: [{ index: 0, delta: { content: '好' } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_note', arguments: '{"off' } }] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'set":0}' } }] }, finish_reason: 'tool_calls' }] },
      ];
      for (const frame of frames) res.write('data: ' + JSON.stringify(frame) + '\n\n');
      res.write('data: [DONE]\n\n'); res.end();
    });
  });
  const chunks = [];
  try {
    const out = await openaiGenerate(
      { provider: 'openai', base, key: 'sk-test', model: 'qwen-max' },
      { model: 'qwen-max', stream: true, messages: [{ role: 'user', content: 'hi' }] },
      { onChunk: chunk => chunks.push(chunk.choices[0].delta) },
    );
    assert.equal(out.choices[0].message.content, '你好');
    assert.equal(out.choices[0].message.reasoning_content, '思');
    assert.equal(out.choices[0].message.tool_calls[0].function.name, 'read_note');
    assert.equal(out.choices[0].message.tool_calls[0].function.arguments, '{"offset":0}');
    assert.equal(out.choices[0].finish_reason, 'tool_calls');
    assert.ok(chunks.some(d => d.content === '好'));
    assert.ok(chunks.some(d => d.tool_calls));
  } finally { server.close(); }
});

test('错误映射：429 retrySafe，401 明确认证失败', async () => {
  let status = 429;
  const { server, base } = await startServer((req, res) => { req.resume(); res.writeHead(status, { 'Content-Type': 'text/plain' }); res.end('quota'); });
  try {
    await assert.rejects(() => openaiGenerate({ provider: 'openai', base, key: 'k', model: 'm' }, { model: 'm', messages: [] }), e => e.status === 429 && e.retrySafe === true);
    status = 401;
    await assert.rejects(() => openaiGenerate({ provider: 'openai', base, key: 'k', model: 'm' }, { model: 'm', messages: [] }), e => e.status === 502 && /认证失败/.test(e.message));
  } finally { server.close(); }
});

test('createLLM：按 provider 选路，connected 与配置一致', async () => {
  const ag = fakeAntigravity();
  const openai = createLLM({ db: fakeDb({ provider: 'openai', base: 'http://127.0.0.1:9/v1', key: 'k', model: 'gpt-4o-mini' }), antigravity: ag });
  assert.equal(openai.provider('u'), 'openai');
  assert.equal(openai.connected('u'), true);
  assert.equal(createLLM({ db: fakeDb({ provider: 'openai', base: '', key: '', model: '' }), antigravity: ag }).connected('u'), false);
  const google = createLLM({ db: fakeDb({ provider: 'antigravity', model: 'gemini-3-pro' }), antigravity: ag });
  const out = await google.generate('u', { model: 'gemini-3-pro', messages: [] });
  assert.equal(out.choices[0].message.content, 'from-antigravity');
  assert.equal(ag.calls.length, 1);
});
