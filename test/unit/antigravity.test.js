'use strict';
/* Unit coverage for the self-contained Sign in with ChatGPT / OpenAI Responses
   adapter. Every HTTP endpoint is a local deterministic Response; no account or
   network is contacted. Test filename is retained for registry compatibility. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  createOpenAIOAuth, buildRequest, buildImageRequest, collectResponses,
  collectImage, imageDataUrl, imageFromOutput, catalog,
  REDIRECT, IMAGE_MODEL, IMAGE_RATIOS, thinkingEfforts, resolveThinkingModel,
  OPENAI_MODELS,
} = require('../../alongside-openai-oauth.js');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ZkAAAAASUVORK5CYII=';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
const GIF = Buffer.from('GIF89a').toString('base64');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]).toString('base64');
const PNG_URL = 'data:image/png;base64,' + PNG;
const TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token';
const RESPONSES_URL = 'https://api.openai.com/v1/responses';
const AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize';
const SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const USAGE = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json', ...headers },
});
const event = data => 'data: ' + JSON.stringify(data) + '\r\n\r\n';
const messageItem = text => ({ type: 'message', id: 'msg_unit', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] });
const reasoningItem = text => ({ type: 'reasoning', id: 'rs_unit', summary: [{ type: 'summary_text', text }] });
const callItem = (name, args, id = 'call_read_workspace') => ({ type: 'function_call', call_id: id, name, arguments: args, status: 'completed' });
const imageItem = (data = PNG, output_format = 'png', status = 'completed') => ({ type: 'image_generation_call', status, result: data, output_format });
const completed = output => event({ type: 'response.completed', response: { status: 'completed', output, usage: USAGE } });
const chatFrames = (text = '你好', calls = []) => [
  event({ type: 'response.created', response: { id: 'resp_unit', status: 'in_progress', output: [] } }),
  event({ type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_unit', role: 'assistant' } }),
  event({ type: 'response.output_text.delta', output_index: 0, item_id: 'msg_unit', delta: text }),
  event({ type: 'response.output_item.done', output_index: 0, item: messageItem(text) }),
  ...calls.flatMap((call, i) => {
    const index = i + 1, args = call.arguments || '{}', id = call.call_id || 'call_unit_' + i;
    return [
      event({ type: 'response.output_item.added', output_index: index, item: { type: 'function_call', call_id: id, name: call.name, arguments: '' } }),
      event({ type: 'response.function_call_arguments.delta', output_index: index, item_id: id, delta: args }),
      event({ type: 'response.function_call_arguments.done', output_index: index, item_id: id, arguments: args }),
      event({ type: 'response.output_item.done', output_index: index, item: callItem(call.name, args, id) }),
    ];
  }),
  completed([messageItem(text), ...calls.map((call, i) => callItem(call.name, call.arguments || '{}', call.call_id || 'call_unit_' + i))]),
].join('');
const imageFrames = (data = PNG) => [
  event({ type: 'response.created', response: { id: 'resp_image_unit', status: 'in_progress', output: [] } }),
  event({ type: 'response.output_item.added', output_index: 0, item: { type: 'image_generation_call', status: 'in_progress' } }),
  event({ type: 'response.output_item.done', output_index: 0, item: imageItem(data) }),
  completed([imageItem(data)]),
].join('');
const sse = frames => new Response(frames, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
const streamed = (frames, chunkSize = 3, onCancel = () => {}) => {
  const bytes = new TextEncoder().encode(frames);
  let offset = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(offset, offset += Math.min(chunkSize, bytes.length - offset)));
    },
    cancel: onCancel,
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
};
const hanging = (signal, onCancel) => {
  let rejectPull;
  return new Response(new ReadableStream({
    pull() { return new Promise((_, reject) => { rejectPull = reject; }); },
    cancel(reason) { onCancel?.(); rejectPull?.(reason); },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
};
const validToken = extra => ({
  access_token: 'access-fixture-secret',
  refresh_token: 'refresh-fixture-secret',
  scope: SCOPE,
  expires_in: 3600,
  id_token: 'id-token-fixture-secret',
  ...extra,
});
const callback = (state, code = 'fixture-code') => REDIRECT + '?state=' + encodeURIComponent(state) + '&code=' + code + '&client_id=fixture-client-id';
const rawModel = id => resolveThinkingModel(catalog(), id);

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-openai-oauth-unit-'));
  const state = {
    time: 100000,
    requests: [],
    refreshes: 0,
    stream: chatFrames(),
    override: null,
    cancelled: false,
  };
  const fetchImpl = async (url, options) => {
    state.requests.push({ url, options });
    if (state.override) {
      const overridden = await state.override(url, options);
      if (overridden) return overridden;
    }
    if (url === TOKEN_URL) {
      const params = new URLSearchParams(options.body);
      const refresh = params.get('grant_type') === 'refresh_token';
      if (refresh) state.refreshes++;
      return json(validToken(refresh ? {
        access_token: 'access-fixture-secret-rotated',
        refresh_token: 'refresh-fixture-secret-rotated',
        id_token: undefined,
      } : {}));
    }
    if (url === RESPONSES_URL) return streamed(state.stream, 3, () => { state.cancelled = true; });
    throw new Error('Unexpected OpenAI unit URL: ' + url);
  };
  const options = { root, listen: false, fetchImpl, now: () => state.time };
  const provider = createOpenAIOAuth(options);
  t.after(() => { provider.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const login = async (user = 'alice') => {
    const start = await provider.start(user);
    const url = new URL(start.url);
    await provider.finish(user, callback(url.searchParams.get('state')));
    return url;
  };
  const lastRequest = () => state.requests.at(-1);
  const lastBody = () => JSON.parse(lastRequest().options.body);
  return { provider, state, root, options, login, lastRequest, lastBody };
}

test('OAuth start uses OpenAI dynamic client, PKCE S256, UUID host and direct Responses scope', async t => {
  const { provider: p, state } = fixture(t);
  const start = await p.start('alice');
  const url = new URL(start.url);
  assert.equal(start.automatic, false);
  assert.equal(url.origin + url.pathname, AUTHORIZE_URL);
  assert.equal(url.searchParams.get('client_id'), 'dynamic_agent_client');
  assert.equal(url.searchParams.get('agent_name_hint'), 'Alongside');
  assert.match(url.searchParams.get('ext_agent_host_id') || '', /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT);
  assert.equal(url.searchParams.get('resource'), 'https://api.openai.com/v1');
  assert.equal(url.searchParams.get('scope'), SCOPE);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('code_challenge') || '', /^[A-Za-z0-9_-]{43}$/);
  assert.match(url.searchParams.get('state') || '', /^[A-Za-z0-9_-]{43}$/);
  assert.match(url.searchParams.get('nonce') || '', /^[A-Za-z0-9_-]{43}$/);
  assert.equal(state.requests.length, 0);
});

test('OAuth callback validates state, origin, single code/client_id, id_token and 0600 credential restart', async t => {
  const { provider: p, state, root, options, login } = fixture(t);
  const start = await p.start('alice');
  const url = new URL(start.url), s = url.searchParams.get('state');
  const good = callback(s);
  await assert.rejects(p.finish('bob', good), /过期/);
  const badCallbacks = [
    [good.replace(s, 'wrong'), /校验码|登录已过期/],
    [good + '&state=' + s, /校验码|登录已过期/],
    [good + '&code=duplicate', /授权码|登录已过期/],
    [good + '&client_id=other', /客户端标识|登录已过期/],
    [good.replace('&client_id=fixture-client-id', ''), /客户端标识|登录已过期/],
    [good + '#fragment', /回调地址不匹配|登录已过期/],
    [good.replace('127.0.0.1', 'localhost'), /回调地址不匹配|登录已过期/],
  ];
  assert.equal(state.requests.length, 0);
  await p.finish('alice', good);
  for (const [bad, expected] of badCallbacks) {
    const second = await p.start('alice');
    const remapped = bad.replace(s, new URL(second.url).searchParams.get('state'));
    await assert.rejects(p.finish('alice', remapped), expected);
  }
  assert.equal(state.requests.length, 1);
  await assert.rejects(p.finish('alice', good + '&error=access_denied'), /授权未完成|登录已过期/);

  const tokenRequest = state.requests[0];
  assert.equal(tokenRequest.url, TOKEN_URL);
  assert.equal(tokenRequest.options.method, 'POST');
  assert.equal(tokenRequest.options.redirect, 'error');
  assert.equal(tokenRequest.options.headers.accept, 'application/json');
  const params = new URLSearchParams(tokenRequest.options.body);
  assert.equal(params.get('grant_type'), 'authorization_code');
  assert.equal(params.get('client_id'), 'fixture-client-id');
  assert.equal(params.get('code'), 'fixture-code');
  assert.equal(params.get('redirect_uri'), REDIRECT);
  assert.equal(params.get('resource'), 'https://api.openai.com/v1');
  assert.equal(crypto.createHash('sha256').update(params.get('code_verifier')).digest('base64url'), url.searchParams.get('code_challenge'));
  assert.notEqual(params.get('code_verifier'), s);
  await assert.rejects(p.finish('alice', good), /过期/);

  const file = path.join(root, '.alongside-openai-oauth.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(stored.schema, 1);
  assert.match(stored.deviceId, /^[0-9a-f-]{36}$/i);
  assert.ok(stored.accounts.alice.access);
  assert.equal(fs.existsSync(path.join(root, '.alongside-antigravity.json')), false);
  assert.ok(!JSON.stringify(p.status('alice')).includes('fixture-secret'));
  assert.equal(p.status('bob').connected, false);
  const restored = createOpenAIOAuth(options);
  try { assert.equal(restored.status('alice').connected, true); } finally { restored.close(); }
  await login('bob');
  p.logout('alice');
  assert.equal(p.status('bob').connected, true);
  assert.equal(p.status('alice').connected, false);
});

test('token exchange requires a complete response, direct-token scope and an id_token string', async t => {
  const { provider: p, state } = fixture(t);
  const incomplete = [
    validToken({ id_token: undefined }),
    validToken({ id_token: 42 }),
    validToken({ refresh_token: undefined }),
    validToken({ scope: 'openid profile email offline_access' }),
    validToken({ expires_in: '3600' }),
    validToken({ expires_in: 0 }),
  ];
  for (const payload of incomplete) {
    state.override = async url => url === TOKEN_URL ? json(payload) : null;
    const start = await p.start('alice');
    const url = new URL(start.url);
    await assert.rejects(p.finish('alice', callback(url.searchParams.get('state'))));
    assert.equal(p.status('alice').connected, false);
  }
  state.override = null;
});

test('pending authorization expires and logout fences an in-flight exchange', async t => {
  const { provider: p, state } = fixture(t);
  let url = new URL((await p.start('alice')).url);
  let done = callback(url.searchParams.get('state'), 'x');
  state.time += 600001;
  await assert.rejects(p.finish('alice', done), /过期/);
  assert.equal(p.status('alice').pending, false);

  url = new URL((await p.start('alice')).url);
  done = callback(url.searchParams.get('state'), 'x');
  let release, entered;
  const ready = new Promise(resolve => { entered = resolve; });
  state.override = async requestUrl => {
    if (requestUrl === TOKEN_URL) { entered(); await new Promise(resolve => { release = resolve; }); }
  };
  const finishing = p.finish('alice', done);
  await ready;
  p.logout('alice');
  release();
  await assert.rejects(finishing, /取消|切换/);
  assert.equal(p.status('alice').connected, false);
  state.override = null;
});

test('loopback callback validates state and Host, and occupied ports fall back to manual OAuth', async t => {
  const { options } = fixture(t);
  const receiver = createOpenAIOAuth({ ...options, listen: true });
  t.after(() => receiver.close());
  const start = await receiver.start('alice');
  if (!start.automatic) { t.skip('loopback port 1455 already owned by another application; manual fallback returned'); return; }
  const second = createOpenAIOAuth({ ...options, listen: true });
  t.after(() => second.close());
  assert.equal((await second.start('bob')).automatic, false);
  const state = new URL(start.url).searchParams.get('state');
  assert.equal((await fetch(callback('wrong'))).status, 400);
  const badHost = await new Promise((resolve, reject) => {
    require('node:http').get(callback(state, 'test'), { headers: { Host: 'evil.test:1455' } }, r => {
      r.resume(); resolve(r.statusCode);
    }).on('error', reject);
  });
  assert.equal(badHost, 400);
  const response = await fetch(callback(state, 'test'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(!(await response.text()).includes('fixture-secret'));
  assert.equal(receiver.status('alice').connected, true);
  assert.equal((await fetch(callback(state, 'test'))).status, 400);
});

test('refresh is single-flight, rotates the refresh token, and cannot resurrect a logged-out account', async t => {
  const { provider: p, state, root, login } = fixture(t);
  await login();
  state.time += 3600000;
  let release, entered;
  const ready = new Promise(resolve => { entered = resolve; });
  state.override = async url => {
    if (url === TOKEN_URL) { entered(); await new Promise(resolve => { release = resolve; }); }
  };
  const a = p.models('alice'), b = p.models('alice');
  await ready;
  p.logout('alice');
  release();
  const results = await Promise.allSettled([a, b]);
  assert.ok(results.every(r => r.status === 'rejected'));
  assert.equal(state.refreshes, 1);
  assert.equal(p.status('alice').connected, false);
  state.override = null;

  await login();
  state.time += 3600000;
  state.override = null;
  await p.models('alice');
  const firstRefresh = new URLSearchParams(state.requests.at(-1).options.body);
  assert.equal(firstRefresh.get('grant_type'), 'refresh_token');
  assert.equal(firstRefresh.get('refresh_token'), 'refresh-fixture-secret');
  assert.equal(firstRefresh.get('client_id'), 'fixture-client-id');
  const persisted = JSON.parse(fs.readFileSync(path.join(root, '.alongside-openai-oauth.json'), 'utf8'));
  assert.equal(persisted.accounts.alice.refresh, 'refresh-fixture-secret-rotated');
  state.time += 3600000;
  await p.models('alice');
  const secondRefresh = new URLSearchParams(state.requests.at(-1).options.body);
  assert.equal(secondRefresh.get('refresh_token'), 'refresh-fixture-secret-rotated');
  assert.equal(state.refreshes, 3);
});

test('failed refresh and Responses errors hide upstream bodies and mark the account invalid', async t => {
  const { provider: p, state, login } = fixture(t);
  await login();
  state.time += 3600000;
  state.override = async url => url === TOKEN_URL ? json({ secret: 'DO-NOT-LEAK' }, 400) : null;
  await assert.rejects(p.models('alice'), e => e.status === 502 && !e.message.includes('DO-NOT-LEAK'));
  assert.equal(p.status('alice').needsLogin, true);
  state.override = null;

  await login();
  for (const status of [429, 503, 401]) {
    state.override = async url => url === RESPONSES_URL ? new Response('UPSTREAM-DO-NOT-LEAK', { status, headers: { 'Content-Type': 'text/plain' } }) : null;
    const body = { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] };
    await assert.rejects(p.generate('alice', body), e => {
      assert.ok(!e.message.includes('UPSTREAM-DO-NOT-LEAK'));
      assert.equal(e.retrySafe, status === 429 ? true : false);
      assert.equal(e.status, status === 429 ? 429 : 502);
      return true;
    });
    if (status === 401) assert.equal(p.status('alice').needsLogin, true);
  }
  state.override = null;
});

test('static catalog exposes the full live OpenAI chat list with per-model thinking efforts', () => {
  /* Regression: the catalog used to be a snapshot of pi-ai's bundled openai.json, which
     lags Pi's live provider refresh. Users saw gpt-6.1-terra (and gpt-5.6-cyber,
     chat-latest) inside Pi but not here. Pin the ids that were missing. */
  assert.equal(OPENAI_MODELS.length, 44);
  assert.equal(catalog().length, 44);
  const all = catalog().map(m => m.id);
  assert.equal(new Set(all).size, all.length, 'catalog ids are unique');
  for (const id of ['gpt-6.1-terra', 'gpt-5.6-terra', 'gpt-5.6-cyber', 'chat-latest', 'gpt-6.1-sol'])
    assert.ok(all.includes(id), 'missing live model ' + id);
  assert.deepEqual(catalog().find(m => m.id === 'gpt-6.1-terra').thinking_efforts, ['low', 'medium', 'high']);
  assert.equal(resolveThinkingModel(catalog(), 'gpt-6.1-terra', 'high').id, 'gpt-6.1-terra');
  assert.equal(REDIRECT, 'http://127.0.0.1:1455/auth/callback');
  assert.equal(IMAGE_MODEL, 'chatgpt-image-latest');
  assert.deepEqual(IMAGE_RATIOS, ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']);
  const ids = catalog().map(m => m.id);
  assert.ok(ids.includes('gpt-5.5') && ids.includes('gpt-5.5-pro') && ids.includes('gpt-4o'));
  assert.ok(!ids.includes(IMAGE_MODEL), 'image model is a tool, not a chat model');
  assert.deepEqual(catalog().find(m => m.id === 'gpt-5.5').thinking_efforts, ['low', 'medium', 'high']);
  assert.deepEqual(catalog().find(m => m.id === 'gpt-5.5-pro').thinking_efforts, ['medium', 'high']);
  assert.deepEqual(catalog().find(m => m.id === 'gpt-4o').thinking_efforts, []);
  assert.deepEqual(thinkingEfforts(catalog(), { id: 'gpt-5.5' }), ['low', 'medium', 'high']);
  assert.equal(resolveThinkingModel(catalog(), 'gpt-5.5', 'high').id, 'gpt-5.5');
  assert.equal(resolveThinkingModel(catalog(), 'gpt-4o').id, 'gpt-4o');
  assert.equal(resolveThinkingModel(catalog(), 'not-a-model'), undefined);
  assert.throws(() => resolveThinkingModel(catalog(), 'gpt-5.5', 'invalid'), /无效/);
  assert.throws(() => resolveThinkingModel(catalog(), 'gpt-5.5-pro', 'low'), /不支持/);
  assert.equal('reasoning' in buildRequest({ messages: [{ role: 'user', content: 'x' }], reasoning_effort: 'high' }, rawModel('gpt-4o')), false,
    'stale reasoning effort is not sent for a non-reasoning model');
});

test('buildRequest emits Responses input, images, tools and tool rounds without ChatGPT-forbidden parameters', () => {
  const model = rawModel('gpt-5.5');
  const schema = { type: 'object', properties: { offset: { type: 'integer' } }, required: ['offset'], additionalProperties: false };
  const body = {
    model: 'gpt-5.5',
    messages: [
      { role: 'system', content: '开发者提示' },
      { role: 'user', content: [{ type: 'text', text: '看看这个' }, { type: 'image_url', image_url: { url: PNG_URL } }] },
      { role: 'assistant', content: '我先读取', tool_calls: [{ id: 'call_read_workspace', type: 'function', function: { name: 'read_workspace', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'call_read_workspace', content: [{ type: 'text', text: '{"ok":true}' }, { type: 'image_url', image_url: { url: PNG_URL } }] },
    ],
    tools: [{ type: 'function', function: { name: 'read_workspace', description: '读取工作区', parameters: schema } }],
    tool_choice: 'auto',
    temperature: 0.7,
    max_tokens: 4096,
    max_output_tokens: 4096,
    reasoning_effort: 'high',
    stream: true,
    user: 'alongside:s1',
  };
  const request = buildRequest(body, model);
  assert.equal(request.model, 'gpt-5.5');
  assert.equal(request.stream, true);
  assert.equal(request.store, false);
  assert.equal(request.prompt_cache_key, 'alongside:s1');
  assert.equal('temperature' in request, false);
  assert.equal('max_tokens' in request, false);
  assert.equal('max_output_tokens' in request, false);
  assert.deepEqual(request.reasoning, { effort: 'high', summary: 'auto' });
  assert.deepEqual(request.include, ['reasoning.encrypted_content']);
  assert.equal(request.tool_choice, 'auto');
  assert.deepEqual(request.tools, [{ type: 'function', name: 'read_workspace', description: '读取工作区', parameters: schema, strict: false }]);
  assert.equal(request.input[0].role, 'developer');
  assert.deepEqual(request.input[0].content, [{ type: 'input_text', text: '开发者提示' }]);
  assert.deepEqual(request.input[1].content[0], { type: 'input_text', text: '看看这个' });
  assert.deepEqual(request.input[1].content[1], { type: 'input_image', detail: 'auto', image_url: PNG_URL });
  const assistantMessage = request.input.find(item => item.type === 'message' && item.role === 'assistant');
  assert.equal(assistantMessage.content[0].type, 'output_text');
  assert.equal(assistantMessage.content[0].text, '我先读取');
  assert.equal(assistantMessage.status, 'completed');
  assert.match(assistantMessage.id, /^msg_[0-9a-f]{24}$/);
  assert.deepEqual(request.input.find(item => item.type === 'function_call'), {
    type: 'function_call', call_id: 'call_read_workspace', name: 'read_workspace', arguments: '{}', status: 'completed',
  });
  const output = request.input.find(item => item.type === 'function_call_output');
  assert.equal(output.call_id, 'call_read_workspace');
  assert.equal(output.output[0].type, 'input_text');
  assert.equal(output.output[1].type, 'input_image');
  assert.equal(output.output[1].image_url, PNG_URL);
  assert.equal(request.input.at(-1).role, 'user');
  assert.match(request.input.at(-1).content[0].text, /请继续回应当前请求/);
  assert.ok(!JSON.stringify(request).includes('extra_content.google'));

  const plain = buildRequest({ messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }], temperature: 0.2 }, rawModel('gpt-4o'));
  assert.equal(plain.input[0].role, 'system');
  assert.equal(plain.reasoning, undefined);
  assert.equal(plain.temperature, undefined);
  assert.throws(() => buildRequest({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://evil.test/x.png' } }] }] }, rawModel('gpt-4o')), /图片/);
  assert.equal('reasoning' in buildRequest({ messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'high' }, rawModel('gpt-4o')), false);
});

test('collectResponses handles split UTF-8, reasoning, text and call_id tool deltas without Google signatures', async () => {
  const frames = [
    event({ type: 'response.created', response: { id: 'resp_split', status: 'in_progress', output: [] } }),
    event({ type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', id: 'rs_unit' } }),
    event({ type: 'response.reasoning_summary_text.delta', output_index: 0, item_id: 'rs_unit', delta: '私人思考' }),
    event({ type: 'response.output_item.done', output_index: 0, item: reasoningItem('私人思考') }),
    event({ type: 'response.output_item.added', output_index: 1, item: { type: 'message', id: 'msg_unit', role: 'assistant' } }),
    event({ type: 'response.output_text.delta', output_index: 1, item_id: 'msg_unit', delta: '中文回复' }),
    event({ type: 'response.output_item.done', output_index: 1, item: messageItem('中文回复') }),
    event({ type: 'response.output_item.added', output_index: 2, item: { type: 'function_call', call_id: 'call_read_workspace', name: 'read_workspace', arguments: '' } }),
    event({ type: 'response.function_call_arguments.delta', output_index: 2, item_id: 'call_read_workspace', delta: '{"off' }),
    event({ type: 'response.function_call_arguments.delta', output_index: 2, item_id: 'call_read_workspace', delta: 'set":0}' }),
    event({ type: 'response.function_call_arguments.done', output_index: 2, item_id: 'call_read_workspace', arguments: '{"offset":0}' }),
    event({ type: 'response.output_item.done', output_index: 2, item: callItem('read_workspace', '{"offset":0}') }),
    completed([reasoningItem('私人思考'), messageItem('中文回复'), callItem('read_workspace', '{"offset":0}')]),
  ].join('');
  const chunks = [];
  const result = await collectResponses(streamed(frames, 3), { onChunk: chunk => chunks.push(chunk) });
  const choice = result.choices[0];
  assert.equal(choice.message.content, '中文回复');
  assert.equal(choice.message.reasoning_content, '私人思考');
  assert.equal(choice.finish_reason, 'tool_calls');
  assert.deepEqual(choice.message.tool_calls, [{ id: 'call_read_workspace', type: 'function', function: { name: 'read_workspace', arguments: '{"offset":0}' } }]);
  assert.equal(choice.message.tool_calls[0].extra_content, undefined);
  assert.ok(!JSON.stringify(choice).includes('extra_content.google'));
  assert.equal(chunks.map(c => c.choices[0].delta.reasoning_content || '').join(''), '私人思考');
  assert.equal(chunks.map(c => c.choices[0].delta.content || '').join(''), '中文回复');
  const parts = chunks.flatMap(c => c.choices[0].delta?.tool_calls || []);
  assert.deepEqual(parts.filter(tc => tc.id).map(tc => tc.id), ['call_read_workspace']);
  assert.equal(parts.map(tc => tc.function.name).join(''), 'read_workspace');
  assert.equal(parts.map(tc => tc.function.arguments).join(''), '{"offset":0}');
  assert.equal(chunks.at(-1).choices[0].finish_reason, 'tool_calls');
  assert.ok(chunks.every(c => !c.choices[0].delta.content?.includes('私人思考')));
});

test('collectResponses accepts terminal-only replay and typed length truncation, rejects unfinished or failed streams', async () => {
  const replay = await collectResponses(sse(completed([
    reasoningItem('摘要'), messageItem('完整回复'), callItem('read_note', '{}', 'call_replay'),
  ])));
  assert.equal(replay.choices[0].message.content, '完整回复');
  assert.equal(replay.choices[0].message.reasoning_content, '摘要');
  assert.equal(replay.choices[0].message.tool_calls[0].id, 'call_replay');
  assert.equal(replay.choices[0].finish_reason, 'tool_calls');

  const length = await collectResponses(sse(event({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [messageItem('截断')], usage: USAGE } })));
  assert.equal(length.choices[0].message.content, '截断');
  assert.equal(length.choices[0].finish_reason, 'length');

  const failures = [
    { frames: event({ type: 'response.created', response: { status: 'in_progress', output: [] } }) + event({ type: 'response.output_text.delta', delta: 'partial' }), re: /提前结束/ },
    { frames: event({ type: 'response.failed', response: { status: 'failed', error: { code: 'CONTENT_BLOCKED', message: 'blocked' } } }), code: 'CONTENT_BLOCKED' },
    { frames: event({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [], usage: USAGE } }), re: /未完成/ },
    { frames: event({ type: 'response.completed', response: { status: 'failed', error: { code: 'CONTENT_BLOCKED' }, output: [], usage: USAGE } }), code: 'CONTENT_BLOCKED' },
    { frames: 'data: invalid\n\n', re: /格式无效/ },
    { frames: 'data: [DONE]\n\n', re: /提前结束/ },
  ];
  for (const failure of failures) {
    await assert.rejects(collectResponses(sse(failure.frames)), e => {
      if (failure.code) {
        assert.equal(e.code, failure.code);
        assert.equal(e.status, 422);
      } else assert.match(e.message, failure.re);
      return true;
    });
  }
  let cancelled = false;
  const ctrl = new AbortController();
  const pending = collectResponses(hanging(ctrl.signal, () => { cancelled = true; }), { signal: ctrl.signal });
  ctrl.abort(new Error('cancel stream'));
  await assert.rejects(pending, /cancel stream/);
  assert.equal(cancelled, true);
});

test('provider generate sends a Responses request and exposes Chat Completions-shaped output', async t => {
  const { provider: p, state, login, lastRequest, lastBody } = fixture(t);
  await login();
  state.stream = chatFrames('OpenAI 回复', [{ name: 'read_note', arguments: '{}', call_id: 'call_generate' }]);
  const chunks = [];
  const result = await p.generate('alice', {
    model: 'gpt-5.5',
    messages: [{ role: 'system', content: '系统提示' }, { role: 'user', content: '读取' }],
    tools: [{ type: 'function', function: { name: 'read_note', parameters: { type: 'object' } } }],
    reasoning_effort: 'high',
    temperature: 0.7,
    max_tokens: 4096,
    max_output_tokens: 4096,
    user: 'alongside:unit',
    stream: false,
  }, { onChunk: chunk => chunks.push(chunk) });
  assert.equal(result.choices[0].message.content, 'OpenAI 回复');
  assert.equal(result.choices[0].message.tool_calls[0].id, 'call_generate');
  assert.equal(result.choices[0].finish_reason, 'tool_calls');
  assert.ok(chunks.some(c => c.choices[0].delta.content === 'OpenAI 回复'));
  const request = lastRequest();
  assert.equal(request.url, RESPONSES_URL);
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers.Authorization, 'Bearer access-fixture-secret');
  assert.ok(state.requests.every(r => r.url !== TOKEN_URL || new URLSearchParams(r.options.body).get('grant_type') === 'authorization_code'));
  assert.equal(request.options.headers.Accept, 'text/event-stream');
  const body = lastBody();
  assert.equal(body.model, 'gpt-5.5');
  assert.equal(body.stream, true);
  assert.equal(body.store, false);
  assert.equal(body.input[0].role, 'developer');
  assert.equal(body.prompt_cache_key, 'alongside:unit');
  assert.equal('temperature' in body, false);
  assert.equal('max_tokens' in body, false);
  assert.equal('max_output_tokens' in body, false);
  assert.deepEqual(body.reasoning, { effort: 'high', summary: 'auto' });
  assert.deepEqual(body.tools[0].strict, false);
  await assert.rejects(p.generate('alice', { model: 'not-in-catalog', messages: [{ role: 'user', content: 'x' }] }), /可用列表/);
});

test('buildImageRequest uses Responses image_generation and validates prompt/ratio', () => {
  const request = buildImageRequest(' 中文插画 ', '16:9');
  assert.equal(request.model, 'gpt-5.5');
  assert.equal(request.store, false);
  assert.equal(request.stream, true);
  assert.deepEqual(request.input, [{ role: 'user', content: [{ type: 'input_text', text: '中文插画' }] }]);
  assert.equal(request.tools.length, 1);
  assert.equal(request.tools[0].type, 'image_generation');
  assert.equal(request.tools[0].model, IMAGE_MODEL);
  assert.equal(request.tools[0].size, '1536x1024');
  assert.equal(request.tools[0].output_format, 'png');
  assert.equal(request.tools[0].partial_images, 0);
  assert.deepEqual(request.tool_choice, { type: 'image_generation' });
  for (const prompt of ['', null, 'x'.repeat(8001)]) assert.throws(() => buildImageRequest(prompt), /图片描述/);
  assert.throws(() => buildImageRequest('draw', 'invalid'), /图片比例/);
});

test('imageDataUrl and imageFromOutput validate MIME, magic bytes and base64 encoding', () => {
  assert.equal(imageDataUrl({ mimeType: 'image/png', data: PNG }), PNG_URL);
  assert.equal(imageDataUrl({ mimeType: 'image/jpeg', data: JPEG }), 'data:image/jpeg;base64,' + JPEG);
  assert.equal(imageDataUrl({ mimeType: 'image/gif', data: GIF }), 'data:image/gif;base64,' + GIF);
  assert.equal(imageDataUrl({ mimeType: 'image/webp', data: WEBP }), 'data:image/webp;base64,' + WEBP);
  assert.equal(imageFromOutput([imageItem(PNG)]), PNG_URL);
  assert.equal(imageFromOutput([imageItem(JPEG, 'jpeg')]), 'data:image/jpeg;base64,' + JPEG);
  assert.equal(imageFromOutput([{ type: 'message', content: [] }]), null);
  for (const part of [
    { mimeType: 'image/svg+xml', data: PNG },
    { mimeType: 'image/png', data: Buffer.from('<script>x</script>').toString('base64') },
    { mimeType: 'image/png', data: '!INVALID!' },
    { mimeType: 'image/png', data: '' },
    { mimeType: 'image/jpeg', data: PNG },
    { mimeType: 'image/png', data: 'A'.repeat(16 * 1024 * 1024 + 4) },
  ]) assert.throws(() => imageDataUrl(part));
});

test('collectImage accepts Responses output items and JSON, and rejects missing, failed or blocked images', async () => {
  assert.equal(await collectImage(sse(imageFrames()), new AbortController().signal), PNG_URL);
  assert.equal(await collectImage(json({ output: [imageItem(PNG)] }), new AbortController().signal), PNG_URL);
  assert.equal(await collectImage(sse(event({ type: 'response.image_generation_call.completed', item: imageItem(PNG) }) + completed([imageItem(PNG)])), new AbortController().signal), PNG_URL);
  const failures = [
    { response: sse(imageFrames().replace(completed([imageItem(PNG)]), '')), re: /提前结束/ },
    { response: sse(completed([])), re: /未返回图片/ },
    { response: sse(event({ type: 'response.incomplete', response: { status: 'incomplete', output: [] } })), re: /未完成/ },
    { response: sse(event({ type: 'response.failed', response: { error: { code: 'CONTENT_BLOCKED' } } })), code: 'CONTENT_BLOCKED' },
    { response: sse(event({ type: 'response.output_item.done', item: imageItem(PNG, 'png', 'failed') }) + completed([])), re: /图片生成失败/ },
    { response: new Response('not json', { headers: { 'Content-Type': 'application/json' } }), re: /格式无效/ },
    { response: json({ error: { code: 'CONTENT_BLOCKED' } }), code: 'CONTENT_BLOCKED' },
  ];
  for (const failure of failures) await assert.rejects(collectImage(failure.response, new AbortController().signal), e => {
    if (failure.code) assert.equal(e.code, failure.code);
    else assert.match(e.message, failure.re);
    return true;
  });
  let cancelled = false;
  const ctrl = new AbortController();
  const pending = collectImage(hanging(ctrl.signal, () => { cancelled = true; }), ctrl.signal);
  ctrl.abort(new Error('cancel image'));
  await assert.rejects(pending, /cancel image/);
  assert.equal(cancelled, true);
});

test('image generation uses the fixed image tool, gates one image per account and marks 429 retrySafe', async t => {
  const { provider: p, state, login, lastBody } = fixture(t);
  await login();
  state.stream = imageFrames();
  const result = await p.generateImage('alice', '生成一张画', { aspectRatio: '3:2' });
  assert.equal(result.model, IMAGE_MODEL);
  assert.equal(result.dataUrl, PNG_URL);
  const body = lastBody();
  assert.equal(body.model, 'gpt-5.5');
  assert.equal(body.tools[0].model, IMAGE_MODEL);
  assert.equal(body.tools[0].size, '1536x1024');
  assert.deepEqual(body.tool_choice, { type: 'image_generation' });
  assert.ok(body.input[0].content[0].text.includes('生成一张画'));
  await assert.rejects(p.generateImage('unconnected', 'a'), /登录/);
  for (const status of [429, 503]) {
    state.override = async url => url === RESPONSES_URL ? json({ secret: 'NEVER-LEAK' }, status) : null;
    await assert.rejects(p.generateImage('alice', 'quota'), e => {
      assert.ok(!e.message.includes('NEVER-LEAK'));
      assert.equal(e.retrySafe, status === 429);
      assert.equal(e.status, status === 429 ? 429 : 502);
      return true;
    });
  }
  state.override = null;

  await login('bob');
  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  state.override = async (url, options) => {
    if (url === RESPONSES_URL) {
      entered();
      return new Response(new ReadableStream({
        start(controller) { options.signal.addEventListener('abort', () => controller.error(options.signal.reason), { once: true }); },
      }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
  };
  const first = p.generateImage('alice', 'first');
  await ready;
  await assert.rejects(p.generateImage('bob', 'second'), e => e.status === 409 && /正在生成/.test(e.message));
  p.logout('alice');
  await assert.rejects(first, /取消|切换/);
  state.override = null;
  state.stream = imageFrames();
  assert.equal((await p.generateImage('bob', 'after')).dataUrl, PNG_URL);
});

test('upstream abort cancels a stalled Responses stream', async t => {
  const { provider: p, state, login } = fixture(t);
  await login();
  const ctrl = new AbortController();
  state.override = async (url, options) => {
    if (url !== RESPONSES_URL) return null;
    return new Response(new ReadableStream({
      start(controller) { options.signal.addEventListener('abort', () => controller.error(options.signal.reason), { once: true }); },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };
  const pending = p.generate('alice', { model: 'gpt-4o', messages: [{ role: 'user', content: 'stop' }] }, { signal: ctrl.signal });
  await new Promise(resolve => setImmediate(resolve));
  ctrl.abort(new Error('user-stop'));
  await assert.rejects(pending, e => e.message === 'user-stop');
  state.override = null;
});

test('closing thinking follows the catalog: gpt-6-luna supports it, gpt-6.1-sol does not', () => {
  /* gpt-6-luna's thinkingLevelMap.off is 'none' → it CAN stop thinking.
     gpt-6.1-sol's is null → it cannot, and the adapter must say so instead of
     silently ignoring the request (that silence is why "close thinking" appeared to
     do nothing on ChatGPT OAuth models). */
  const build = (id, body) => buildRequest({ messages: [{ role: 'user', content: 'x' }], ...body }, resolveThinkingModel(catalog(), id, ''));
  for (const id of ['gpt-6-luna', 'gpt-6-sol', 'gpt-6.1-terra', 'gpt-5.5', 'gpt-5.6-luna']) {
    assert.deepEqual(build(id, { reasoning_effort: 'none' }).reasoning, { effort: 'none' }, id + ' must support thinking off');
    assert.equal(build(id, {}).reasoning, undefined, id + ' default must not send reasoning');
    assert.deepEqual(build(id, { reasoning_effort: 'high' }).reasoning, { effort: 'high', summary: 'auto' });
  }
  assert.throws(() => build('gpt-6.1-sol', { reasoning_effort: 'none' }), /不支持关闭思考/);
  assert.equal(build('gpt-6.1-sol', {}).reasoning, undefined);
  /* 非推理模型本来就不思考：「关闭思考」是既成事实，不该报错，也不发 reasoning 字段。 */
  assert.equal(build('gpt-4o', { reasoning_effort: 'none' }).reasoning, undefined);
  assert.equal(catalog().find(m => m.id === 'gpt-4o').can_disable_thinking, true);
  assert.equal(catalog().find(m => m.id === 'gpt-6-luna').can_disable_thinking, true);
  assert.equal(catalog().find(m => m.id === 'gpt-6.1-sol').can_disable_thinking, false);
});

test('resolveThinkingModel 支持 reasoning_effort=none，且 no_thinking 重试不因 off=null 报 400', () => {
  assert.equal(resolveThinkingModel(catalog(), 'gpt-5.5', 'none').id, 'gpt-5.5');
  assert.equal(resolveThinkingModel(catalog(), 'gpt-4o', 'none').id, 'gpt-4o');
  assert.throws(() => resolveThinkingModel(catalog(), 'gpt-6.1-sol', 'none'), /不支持关闭思考/);
  /* 内部压缩重试传 no_thinking:true（不带 reasoning_effort:'none'）时，off:null 模型应退回不发 reasoning 而非抛 400 */
  const retryReq = buildRequest({ messages: [{ role: 'user', content: 'x' }], no_thinking: true }, resolveThinkingModel(catalog(), 'gpt-6.1-sol', ''));
  assert.equal(retryReq.reasoning, undefined);
});

test('OAuth 终帧已到但连接未关时，聊天和图片均及时结束并取消读取', async () => {
  for (const image of [false, true]) {
    let cancelled = false;
    const response = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(completed([image ? imageItem(PNG) : messageItem('完成')])));
      },
      cancel() { cancelled = true; },
    }));
    const signal = AbortSignal.timeout(800);
    if (image) assert.equal(await collectImage(response, signal), PNG_URL);
    else assert.equal((await collectResponses(response, {signal})).choices[0].message.content, '完成');
    assert.equal(cancelled, true);
  }
});

test('OAuth 工具参数可由单项或最终帧补齐，流式与非流式一致', async () => {
  for (const itemDone of [false, true]) {
    const item = callItem('read_workspace', '{"offset":12}');
    const prefix = event({type:'response.output_item.added', output_index:2, item:{...item, arguments:''}})
      + event({type:'response.function_call_arguments.delta', output_index:2, delta:'{"off'});
    const frames = prefix + (itemDone ? event({type:'response.output_item.done', output_index:2, item}) : '') + completed([item]);
    const parts = [];
    const result = await collectResponses(sse(frames), {onChunk:c => parts.push(...(c.choices[0].delta.tool_calls || []))});
    assert.equal(result.choices[0].message.tool_calls[0].function.arguments, item.arguments);
    assert.equal(parts.map(p => p.function.arguments).join(''), item.arguments);
    assert.equal(parts.filter(p => p.id).length, 1);
    await assert.rejects(collectResponses(sse(prefix + completed([{...item, arguments:'{"page":1}'}]))), /不一致/);
  }
});

test('OAuth 首帧自带参数片段时不丢前缀，重复调用按不同 ID 保留', async () => {
  const item = callItem('read_workspace', '{"offset":12}');
  const frames = event({type:'response.output_item.added', output_index:0, item:{...item, arguments:'{"off'}})
    + event({type:'response.function_call_arguments.delta', output_index:0, delta:'set":12}'})
    + completed([item,{...item,call_id:'call_other'}]);
  const parts = [];
  const result = await collectResponses(sse(frames), {onChunk:c => parts.push(...(c.choices[0].delta.tool_calls || []))});
  assert.deepEqual(parts.map(p => p.function.arguments), [item.arguments,item.arguments]);
  assert.deepEqual(result.choices[0].message.tool_calls.map(c => c.id), [item.call_id,'call_other']);
});

test('OAuth 只有终帧时保留服务端拒绝说明', async () => {
  const item = {...messageItem(''), content:[{type:'refusal',refusal:'无法回答该请求。'}]};
  const result = await collectResponses(sse(completed([item])));
  assert.equal(result.choices[0].message.content, '无法回答该请求。');
});
