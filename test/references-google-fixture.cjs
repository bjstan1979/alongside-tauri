'use strict';
// Preload for isolated references regressions. Deterministic OpenAI Responses
// double; no real OpenAI/ChatGPT account or external network is contacted.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const provider = require('./alongside-openai-oauth.js');
const create = provider.createOpenAIOAuth;
const { REDIRECT } = provider;

const SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const RESOURCE = 'https://api.openai.com/v1';
const CLIENT_ID = 'dynamic_agent_client';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ZkAAAAASUVORK5CYII=';
const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AmgA//9k=';
const json = data => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
const event = data => 'data: ' + JSON.stringify(data) + '\r\n\r\n';
const completed = (output = []) => event({ type: 'response.completed', response: { status: 'completed', output, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
const textItem = text => ({ type: 'message', id: 'msg_ref_fixture', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] });
const inputText = item => (item?.content || []).map(part => typeof part?.text === 'string' ? part.text : '').join('\n');
const imagesIn = item => {
  const of = item?.output;
  return Array.isArray(of) ? of.filter(part => part?.type === 'input_image') : [];
};
const outputValue = item => {
  if (typeof item?.output === 'string') { try { return JSON.parse(item.output); } catch { return {}; } }
  const text = Array.isArray(item?.output) ? item.output.find(part => part?.type === 'input_text')?.text : '';
  if (text) { try { return JSON.parse(text); } catch { return {}; } }
  return {};
};
const responseFrames = ({ body = '', calls = [] }) => {
  const frames = [event({ type: 'response.created', response: { id: 'resp_ref_fixture', status: 'in_progress', output: [] } })];
  let index = 0;
  if (body) {
    frames.push(event({ type: 'response.output_item.added', output_index: index, item: { type: 'message', id: 'msg_ref_fixture', role: 'assistant' } }));
    frames.push(event({ type: 'response.output_text.delta', output_index: index, item_id: 'msg_ref_fixture', delta: body }));
    frames.push(event({ type: 'response.output_item.done', output_index: index, item: textItem(body) }));
    index++;
  }
  const output = body ? [textItem(body)] : [];
  for (const call of calls) {
    const id = call.id || 'call_ref_' + index;
    const args = typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments || {});
    const item = { type: 'function_call', call_id: id, name: call.name, arguments: args, status: 'completed' };
    frames.push(event({ type: 'response.output_item.added', output_index: index, item: { type: 'function_call', call_id: id, name: call.name, arguments: '' } }));
    frames.push(event({ type: 'response.function_call_arguments.delta', output_index: index, item_id: id, delta: args }));
    frames.push(event({ type: 'response.function_call_arguments.done', output_index: index, item_id: id, arguments: args }));
    frames.push(event({ type: 'response.output_item.done', output_index: index, item }));
    output.push(item); index++;
  }
  frames.push(completed(output));
  return frames.join('');
};
const dataMime = part => /^data:(image\/[^;]+);base64,/.exec(part?.image_url || '')?.[1] || '';
const dataBytes = part => /^data:image\/[^;]+;base64,([A-Za-z0-9+/]+={0,2})$/.exec(part?.image_url || '')?.[1] || '';

provider.createOpenAIOAuth = options => {
const real = create({
  ...options,
  listen: false,
  fetchImpl: async (url, o) => {
    const href = String(url);
    if (href === 'https://auth.openai.com/api/accounts/oauth/token') {
      const params = new URLSearchParams(o.body);
      const grant = params.get('grant_type');
      assert.equal(params.get('client_id'), CLIENT_ID);
      assert.equal(params.get('resource'), RESOURCE);
      assert.ok(['authorization_code', 'refresh_token'].includes(grant));
      if (grant === 'authorization_code') {
        assert.equal(params.get('redirect_uri'), REDIRECT);
        assert.ok((params.get('code_verifier') || '').length > 20);
      } else assert.match(params.get('refresh_token') || '', /^test-reference-refresh/);
      return json({
        access_token: 'test-reference-access',
        refresh_token: 'test-reference-refresh',
        scope: SCOPE,
        expires_in: 3600,
        ...(grant === 'authorization_code' ? { id_token: 'test-reference-id-token' } : {}),
      });
    }
    if (href === RESOURCE + '/responses') {
      const body = JSON.parse(o.body);
      fs.appendFileSync(path.join(options.root, 'model-requests.jsonl'), JSON.stringify(body) + '\n');
      assert.equal(body.model, 'gpt-5.5');
      assert.equal(body.store, false);
      assert.equal(body.stream, true);
      assert.equal(o.headers.Authorization, 'Bearer test-reference-access');
      const items = Array.isArray(body.input) ? body.input : [];
      const last = items.at(-1) || {};
      const userText = items.filter(item => item.role === 'user').map(inputText).join('\n');
      const text = userText + '\n' + inputText(last) + '\n' + (typeof last.output === 'string' ? last.output : '');
      const all = items.map(item => inputText(item) + '\n' + (typeof item.output === 'string' ? item.output : '')).join('\n');
      /* Answer only the call this turn's user text asks for: earlier reference
         rounds remain in history and would otherwise answer with a stale page. */
      const text_ = items.filter(item => item.role === 'user').map(inputText).join('\n');
      const lastText = inputText(items.filter(item => item.role === 'user').at(-1) || {});
      const wantsTool = /读取EPUB插图|读取PDF|读取工具图片|阅读第二章/.test(text_);
      const wantedTool = !wantsTool ? null : /读取EPUB插图/.test(text_) ? 'call_ref_epub' : /读取PDF/.test(text_) ? 'call_ref_pdf' : 'call_ref_read';
      const outputs = items.filter(item => item.type === 'function_call_output');
      let responseItem = wantedTool ? outputs.filter(item => item.call_id === wantedTool).at(-1) : null;
      const response = responseItem ? outputValue(responseItem) : null;
      const responseImages = responseItem ? imagesIn(responseItem) : [];
      /* Answer only the round this user text asked for. A fresh read request with no
         output for it (the tool call is issued below) must ignore stale outputs from
         earlier rounds, and a crop request must not reuse an uncropped page read. */
      if (wantedTool && !outputs.some(item => item.call_id === wantedTool)) responseItem = null;
      if (responseItem && /局部/.test(lastText) && outputValue(responseItem)?.crop === undefined) responseItem = null;
      if (responseItem && /阅读第二章/.test(lastText) && outputValue(responseItem)?.chapter !== 1) responseItem = null;
      if (responseItem && response?.reference_id === undefined) {
        // A generic tool round must not be treated as a reference read result.
        return new Response(responseFrames({ body: '工具结果已收到，可以继续当前讨论。', calls: [] }), { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
      }
      let answer, calls = [];
      if (responseItem) {
        assert.ok(response?.reference_id !== undefined, 'Missing reference result');
        if (response.image_index !== undefined) {
          assert.equal(dataMime(responseImages[0]), 'image/jpeg');
          answer = '已读取 EPUB 书中插图，可以结合这一张图继续讨论。';
        } else if (response.page) {
          if (response.page === 2) assert.equal(dataMime(responseImages[0]), 'image/jpeg');
          answer = '已读取 PDF 第 ' + response.page + ' 页' + (response.crop ? '局部图像' : '原页') + '，可以围绕这一页讨论。';
        } else if (responseImages.length) {
          assert.equal(dataMime(responseImages[0]), 'image/png');
          answer = '读取工具把真实图片交给了我，我们可以一起看它。';
        } else {
          assert.ok(response.blocks?.length);
          answer = '这一段谈的是相伴阅读：把注意力留给原文，再把自己的想法写下来。';
        }
      } else if (/读取EPUB插图/.test(text_)) {
        const id = /ref-[a-f0-9-]{36}/.exec(lastText)?.[0]; assert.ok(id);
        calls = [{ id: 'call_ref_epub', name: 'read_reference', arguments: { id, chapter: 0, image_index: 0 } }];
      } else if (/读取PDF/.test(text_)) {
        const id = /ref-[a-f0-9-]{36}/.exec(lastText)?.[0]; assert.ok(id);
        calls = [{ id: 'call_ref_pdf', name: 'read_reference', arguments: { id, page: 2, ...(text_.includes('局部') ? { crop: { x: 0.2, y: 0.25, width: 0.6, height: 0.5 } } : {}) } }];
      } else if (/(?:读取工具图片|阅读第二章)/.test(text_)) {
        const id = /ref-[a-f0-9-]{36}/.exec(lastText)?.[0]; assert.ok(id);
        calls = [{ id: 'call_ref_read', name: 'read_reference', arguments: { id, ...(text_.includes('阅读第二章') ? { chapter: 1, offset: 7, limit: 2 } : {}) } }];
      } else if ((last.content || []).some(part => part.type === 'input_image')) {
        const image = (last.content || []).find(part => part.type === 'input_image');
        assert.equal(dataMime(image), 'image/png');
        assert.equal(dataBytes(image), PNG);
        answer = '图片内容已经收到。你可以告诉我想从哪个细节开始讨论。';
      } else answer = '我们就从你引用的这一段开始读，先保留你的理解。';
      void all; void JPEG;
      return new Response(responseFrames({ body: answer || '', calls }), { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
    }
    throw new Error('Unexpected OpenAI references fixture URL: ' + href);
  },
});
const realModels = real.models;
real.models = async (user, opts) => {
  await realModels(user, opts);
  return [{ id: 'gpt-5.5', name: 'GPT-5.5', maxTokens: 128000, reasoning: true, thinking_efforts: ['low','medium','high'] }];
};
return real;
};
