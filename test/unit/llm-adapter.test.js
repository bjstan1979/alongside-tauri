'use strict';
/* 后台任务模型门面：OpenAI 兼容路径的流式/非流式、工具调用与 provider 选路。
   用本地 mock HTTP，不触真实供应商。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { ProviderError } = require('../../alongside-openai-oauth.js');
const { createLLM, openaiGenerate, resolveModel, normalizeMessages } = require('../../alongside-llm.js');

function fakeDb(config) {
  return { prepare: () => ({ get: () => ({ config: JSON.stringify(config) }) }) };
}
function fakeOAuth() {
  return {
    calls: [],
    status: () => ({ connected: true, needsLogin: false }),
    generate(...args) { this.calls.push(args); return Promise.resolve({ choices: [{ index: 0, message: { role: 'assistant', content: 'from-openai-oauth' }, finish_reason: 'stop' }] }); },
  };
}
function startServer(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, base: 'http://127.0.0.1:' + server.address().port + '/v1' }));
  });
}

test('resolveModel: 兼容接口与 ChatGPT OAuth 固定当前模型，旧 Gemini id 回落 gpt-5.5', () => {
  const openai = { provider: 'openai', model: 'gpt-4o-mini' };
  assert.equal(resolveModel(openai, 'gemini-3-pro-high'), 'gpt-4o-mini');
  assert.equal(resolveModel(openai, 'claude-sonnet-4-5'), 'gpt-4o-mini');
  assert.equal(resolveModel(openai, 'deepseek-chat'), 'gpt-4o-mini');
  assert.equal(resolveModel(openai, ''), 'gpt-4o-mini');
  assert.equal(resolveModel({ provider: 'openai', model: '' }, 'qwen-max'), 'qwen-max');
  for (const provider of ['openai-oauth', 'antigravity']) {
    assert.equal(resolveModel({ provider, model: 'gpt-5.5' }, 'gemini-2.5-pro'), 'gpt-5.5');
    assert.equal(resolveModel({ provider, model: 'gpt-5.5' }, 'claude-sonnet-4-5'), 'gpt-5.5');
    assert.equal(resolveModel({ provider, model: 'gpt-5.5' }, ''), 'gpt-5.5');
    assert.equal(resolveModel({ provider, model: 'gemini-3-pro' }, 'gemini-2.5-pro'), 'gpt-5.5');
    assert.equal(resolveModel({ provider, model: 'gemini-3-pro' }, 'claude-sonnet-4-5'), 'gpt-5.5');
    assert.equal(resolveModel({ provider, model: 'gemini-3-pro' }, ''), 'gemini-3-pro');
  }
});

test('normalizeMessages: 去掉历史 Google 签名，保留 Responses/工具调用契约', () => {
  const out = normalizeMessages([
    { role: 'assistant', content: 'x', reasoning_content: '思考过程', extra_content: { google: {} }, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_note', arguments: '{"a":1}' }, extra_content: { google: {} } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'ok' },
  ]);
  assert.deepEqual(out[0], { role: 'assistant', content: 'x', reasoning_content: '思考过程', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_note', arguments: '{"a":1}' } }] });
  assert.deepEqual(out[1], { role: 'tool', content: 'ok', tool_call_id: 'c1' });
  const stripped = normalizeMessages([
    { role: 'assistant', content: 'x', reasoning_content: '思考过程', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_note', arguments: '{"a":1}' } }] },
  ], { preserveReasoning: false });
  assert.equal(stripped[0].reasoning_content, undefined);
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

test('no_thinking 只影响本次压缩重试：关闭思考并保留用户设置不变', async () => {
  let seen;
  const { server, base } = await startServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      seen = JSON.parse(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }));
    });
  });
  try {
    await openaiGenerate({ provider: 'openai', base, key: 'k', model: 'deepseek-flash', reasoning_effort: 'low' },
      { model: 'deepseek-flash', messages: [{ role: 'user', content: 'hi' }], no_thinking: true });
    assert.equal(seen.reasoning_effort, 'none', 'retry must ask the provider to stop thinking');
    assert.deepEqual(seen.thinking, { type: 'disabled' }, 'DeepSeek needs its own thinking switch');
    await openaiGenerate({ provider: 'openai', base, key: 'k', model: 'deepseek-flash' },
      { model: 'deepseek-flash', messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'low' });
    assert.equal(seen.reasoning_effort, 'low', 'normal calls keep the configured level');
    assert.equal(seen.thinking, undefined);
  } finally { server.close(); }
});

test('压缩模型的「关闭思考」真的关掉思考，而「默认」是不传、跟随模型', async () => {
  /* Measured against DeepSeek: omitting reasoning_effort leaves thinking on (394 chars of
     reasoning for one summary), so the UI's 「默认 · 跟随模型」 is NOT "thinking off".
     Only an explicit switch stops it. */
  let seen;
  const { server, base } = await startServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      seen = JSON.parse(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }));
    });
  });
  try {
    const cfg = { provider: 'openai', base, key: 'k', model: 'deepseek-flash' };
    const body = { model: 'deepseek-flash', messages: [{ role: 'user', content: 'x' }] };

    await openaiGenerate(cfg, { ...body });
    assert.equal(seen.reasoning_effort, undefined, 'default must not send an effort');
    assert.equal(seen.thinking, undefined, 'default must not disable thinking');

    await openaiGenerate(cfg, { ...body, reasoning_effort: 'none' });
    assert.equal(seen.reasoning_effort, 'none');
    assert.deepEqual(seen.thinking, { type: 'disabled' }, 'DeepSeek needs its own switch');

    await openaiGenerate(cfg, { ...body, reasoning_effort: 'low' });
    assert.equal(seen.reasoning_effort, 'low');
    assert.equal(seen.thinking, undefined);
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

test('上游失败保留真实状态码与可重试标记，不把一切压成无名 502', async () => {
  /* Regression (2026-11-07): a summary run failed with 「整理失败（HTTP 502）」 and the
     upstream status was invisible — it turned out to be an unclassified 5xx/transport
     failure. Callers need the real status to decide between retry and re-auth. */
  const cases = [
    [400, /HTTP 400/, false],
    [422, /HTTP 422/, false],
    [503, /HTTP 503/, true],
    [500, /HTTP 500/, true],
    [418, /HTTP 418/, false],
  ];
  for (const [upstream, pattern, retrySafe] of cases) {
    const { server, base } = await startServer((req, res) => { req.resume(); res.writeHead(upstream, { 'Content-Type': 'text/plain' }); res.end('upstream says no'); });
    try {
      await assert.rejects(
        () => openaiGenerate({ provider: 'openai', base, key: 'k', model: 'm' }, { model: 'm', messages: [] }),
        e => {
          assert.match(e.message, pattern, 'upstream status must be visible');
          assert.equal(e.upstreamStatus, upstream);
          assert.equal(e.retrySafe, retrySafe, 'retrySafe follows the real upstream class');
          return true;
        },
      );
    } finally { server.close(); }
  }
});

test('非流式响应体卡住时按超时失败，而不是让外层看门狗产生误导性的 502', async () => {
  /* The header timer used to be cleared as soon as headers arrived, leaving
     response.text() unbounded; the summary watchdog then reported a 502 unrelated to
     the real cause. */
  const http = require('node:http');
  const sockets = [];
  const server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"partial":');
    sockets.push(res);           // never end: body stays open
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/v1';
  try {
    const started = Date.now();
    await assert.rejects(
      () => openaiGenerate({ provider: 'openai', base, key: 'k', model: 'm', timeoutMs: 300 }, { model: 'm', messages: [] }),
      e => e.status === 504,
    );
    assert.ok(Date.now() - started < 5000, 'non-stream body deadline should follow config.timeoutMs');
  } finally {
    for (const res of sockets) { try { res.destroy(); } catch {} }
    server.closeAllConnections?.();
    server.close();
  }
});

test('流式响应体空闲卡住时按 config.timeoutMs 超时失败 (504)', async () => {
  const http = require('node:http');
  const sockets = [];
  const server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': connected\n\n');
    sockets.push(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/v1';
  try {
    const started = Date.now();
    await assert.rejects(
      () => openaiGenerate({ provider: 'openai', base, key: 'k', model: 'm', timeoutMs: 300 }, { model: 'm', stream: true, messages: [] }),
      e => e.status === 504,
    );
    assert.ok(Date.now() - started < 5000, 'stream idle timeout should follow config.timeoutMs');
  } finally {
    for (const res of sockets) { try { res.destroy(); } catch {} }
    server.closeAllConnections?.();
    server.close();
  }
});

test('createLLM：按 provider 选路，connected 与配置一致', async () => {
  const oauth = fakeOAuth();
  const openai = createLLM({ db: fakeDb({ provider: 'openai', base: 'http://127.0.0.1:9/v1', key: 'k', model: 'gpt-4o-mini' }), antigravity: oauth });
  assert.equal(openai.provider('u'), 'openai');
  assert.equal(openai.connected('u'), true);
  assert.equal(createLLM({ db: fakeDb({ provider: 'openai', base: '', key: '', model: '' }), antigravity: oauth }).connected('u'), false);
  const canonical = createLLM({ db: fakeDb({ provider: 'openai-oauth', model: 'gpt-5.5' }), antigravity: oauth });
  assert.equal(canonical.provider('u'), 'antigravity'); /* internal label retained for compatibility */
  assert.equal(canonical.connected('u'), true);
  const out = await canonical.generate('u', { model: 'gemini-3-pro', messages: [] });
  assert.equal(out.choices[0].message.content, 'from-openai-oauth');
  assert.equal(oauth.calls[0][1].model, 'gpt-5.5');
  const legacy = createLLM({ db: fakeDb({ provider: 'antigravity', model: 'gemini-3-pro' }), antigravity: oauth });
  assert.equal(legacy.config('u').provider, 'openai-oauth');
  assert.equal(legacy.config('u').model, 'gpt-5.5');
  await legacy.generate('u', { model: 'gemini-2.5-pro', messages: [] });
  assert.equal(oauth.calls[1][1].model, 'gpt-5.5');
  assert.equal(oauth.calls.length, 2);
});

test('createLLM：未选择或未知 provider 明确返回 400，不偷偷落到 OAuth', async () => {
  for (const config of [{}, { provider: 'unknown', model: 'gpt-5.5' }, { model: 'gpt-5.5' }]) {
    const llm = createLLM({ db: fakeDb(config), antigravity: fakeOAuth() });
    assert.equal(llm.connected('u'), false);
    await assert.rejects(async () => llm.generate('u', { model: 'gpt-5.5', messages: [] }), error =>
      error instanceof ProviderError && error.status === 400 && /选择聊天模型接入方式/.test(error.message));
  }
});

test('deepseek-flash 工具续轮：保留原文 reasoning_content，合成 tool_calls 补齐思考占位与空字符串正文', async () => {
  const seen = [];
  const { server, base } = await startServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      seen.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }));
    });
  });
  try {
    const cfg = { provider: 'openai', base, key: 'k', model: 'deepseek-flash' };
    const toolCall = { id: 'resume-1', type: 'function', function: { name: 'read_workspace', arguments: '{}' } };

    // 1. 合成工具调用（无 reasoning_content 且 content: null）在默认/低思考下自动补齐非空 reasoning_content 和 content:''
    await openaiGenerate(cfg, {
      model: 'deepseek-flash',
      messages: [
        { role: 'user', content: '听听自己的声音' },
        { role: 'assistant', content: null, tool_calls: [toolCall] },
        { role: 'tool', tool_call_id: 'resume-1', content: '{"ok":true}' },
      ],
    });
    assert.equal(seen[0].messages[1].content, '');
    assert.ok(typeof seen[0].messages[1].reasoning_content === 'string' && seen[0].messages[1].reasoning_content.trim().length > 0);

    // 2. 真实模型工具调用带 reasoning_content 时必须原样保留
    await openaiGenerate(cfg, {
      model: 'deepseek-flash',
      reasoning_effort: 'low',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: null, reasoning_content: '原样保留这段推理', tool_calls: [toolCall] },
        { role: 'tool', tool_call_id: 'resume-1', content: '{"ok":true}' },
      ],
    });
    assert.equal(seen[1].messages[1].reasoning_content, '原样保留这段推理');

    // 3. 明确关闭思考时（no_thinking / reasoning_effort:'none'）不注入合成 reasoning_content
    await openaiGenerate(cfg, {
      model: 'deepseek-flash',
      no_thinking: true,
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: null, tool_calls: [toolCall] },
        { role: 'tool', tool_call_id: 'resume-1', content: '{"ok":true}' },
      ],
    });
    assert.equal(seen[2].messages[1].reasoning_content, undefined);

    await openaiGenerate(cfg, {
      model: 'deepseek-flash',
      reasoning_effort: 'none',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: null, tool_calls: [toolCall] },
        { role: 'tool', tool_call_id: 'resume-1', content: '{"ok":true}' },
      ],
    });
    assert.equal(seen[3].messages[1].reasoning_content, undefined);

    // 4. 原生 OpenAI api.openai.com 不发送也不注入 reasoning_content
    let nativeSeen = null;
    await openaiGenerate(
      { provider: 'openai', base: 'https://api.openai.com/v1', key: 'k', model: 'deepseek-flash' },
      {
        model: 'deepseek-flash',
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: null, reasoning_content: '不应发给官方OpenAI', tool_calls: [toolCall] },
          { role: 'tool', tool_call_id: 'resume-1', content: '{"ok":true}' },
        ],
      },
      {},
      async (_url, init) => {
        nativeSeen = JSON.parse(init.body);
        return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    );
    assert.equal(nativeSeen.messages[1].reasoning_content, undefined);
  } finally { server.close(); }
});

test('openaiGenerate 非流式读取响应体时及时响应 signal 取消，且已取消 signal 不发起 fetch', async () => {
  const cfg = { provider: 'openai', base: 'https://example.invalid/v1', key: 'sk-test', model: 'gpt-4o', timeoutMs: 2000 };
  const pre = new AbortController();
  pre.abort(new Error('already cancelled'));
  let calls = 0;
  await assert.rejects(
    () => openaiGenerate(cfg, { stream: false, messages: [{ role: 'user', content: 'hi' }] }, { signal: pre.signal }, async () => { calls++; throw new Error('should not fetch'); }),
    /already cancelled/,
  );
  assert.equal(calls, 0);

  const ctrl = new AbortController();
  let cancelled = false;
  setTimeout(() => ctrl.abort(new Error('client disconnected')), 40);
  const t0 = Date.now();
  await assert.rejects(
    () => openaiGenerate(cfg, { stream: false, messages: [{ role: 'user', content: 'hi' }] }, { signal: ctrl.signal }, async () => ({
      ok: true,
      status: 200,
      body: { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => { cancelled = true; } }) },
    })),
    /client disconnected/,
  );
  assert.ok(Date.now() - t0 < 800, 'should abort promptly rather than waiting for body timeout');
  assert.equal(cancelled, true);
});

test('兼容接口持续发心跳和空工具列表仍应超时并取消读取', async () => {
  let cancelled = false;
  const fetchImpl = async () => new Response(new ReadableStream({
    start(controller) {
      this.timer = setInterval(() => controller.enqueue(new TextEncoder().encode(
        ': ping\n\ndata: {"choices":[{"delta":{"tool_calls":[]}}]}\n\n'
      )), 20);
      this.end = setTimeout(() => { clearInterval(this.timer); controller.close(); }, 1500);
    },
    cancel() { cancelled = true; clearInterval(this.timer); clearTimeout(this.end); },
  }));
  await assert.rejects(openaiGenerate({base:'https://example.invalid', key:'k', model:'m', timeoutMs:150},
    {stream:true, messages:[]}, {}, fetchImpl), e => e.status === 504);
  assert.equal(cancelled, true);
});
