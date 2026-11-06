'use strict';
// Preload for isolated bridge suites. Deterministic local OpenAI OAuth/Responses
// double; no real OpenAI, ChatGPT account, or external network is contacted.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const provider = require('./alongside-openai-oauth.js');
const create = provider.createOpenAIOAuth;
const { REDIRECT, IMAGE_MODEL, catalog } = provider;
const FIXTURE_MODELS = ['gpt-5.5', 'gpt-5.5-pro'];

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ZkAAAAASUVORK5CYII=';
const SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const event = data => 'data: ' + JSON.stringify(data) + '\r\n\r\n';
const completed = (output = [], extra = {}) => event({ type: 'response.completed', response: { status: 'completed', output, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 }, ...extra } });
const textItem = (text, id = 'msg_fixture') => ({ type: 'message', id, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] });
const inputText = item => (item?.content || []).map(part => typeof part?.text === 'string' ? part.text : '').join('\n');
const inputItems = body => Array.isArray(body?.input) ? body.input : [];
const systemText = body => inputItems(body).filter(item => item.role === 'system' || item.role === 'developer').map(inputText).join('\n');
const allText = body => inputItems(body).map(item => {
  if (typeof item.output === 'string') return item.output;
  if (Array.isArray(item.output)) return item.output.map(part => part?.text || '').join('\n');
  return inputText(item);
}).join('\n');
const lastUserText = body => {
  const items = inputItems(body).filter(item => item.role === 'user');
  const raw = inputText(items.at(-1) || {});
  return raw.split('【当前用户请求，优先于全部历史】').at(-1) || '';
};
/* Each turn appends a new function_call_output; the current round's result is the
   last one. Using the first would replay step 1 forever after the second round. */
const functionOutput = body => inputItems(body).filter(item => item.type === 'function_call_output').at(-1);
const functionCalls = body => inputItems(body).filter(item => item.type === 'function_call');
const outputValue = item => {
  if (typeof item?.output === 'string') { try { return JSON.parse(item.output); } catch { return { text: item.output }; } }
  if (Array.isArray(item?.output)) {
    const text = item.output.find(part => part?.type === 'input_text')?.text;
    if (text) { try { return JSON.parse(text); } catch { return { text }; } }
  }
  return {};
};
const imageParts = item => Array.isArray(item?.output) ? item.output.filter(part => part?.type === 'input_image') : [];
const outputCall = (name, args, callId = 'call_fixture') => ({ type: 'function_call', call_id: callId, name, arguments: JSON.stringify(args), status: 'completed' });
const reasoningItem = text => ({ type: 'reasoning', summary: [{ type: 'summary_text', text }] });
const respond = ({ body = '', reasoning = '', calls = [], output = [], status = 'completed', incomplete = null }) => {
  const frames = [event({ type: 'response.created', response: { id: 'resp_fixture', status: 'in_progress', output: [] } })];
  let index = 0;
  if (reasoning) {
    frames.push(event({ type: 'response.output_item.added', output_index: index, item: { type: 'reasoning', id: 'rs_fixture' } }));
    frames.push(event({ type: 'response.reasoning_summary_text.delta', output_index: index, item_id: 'rs_fixture', delta: reasoning }));
    frames.push(event({ type: 'response.output_item.done', output_index: index++, item: reasoningItem(reasoning) }));
  }
  if (body) {
    frames.push(event({ type: 'response.output_item.added', output_index: index, item: { type: 'message', id: 'msg_fixture', role: 'assistant' } }));
    frames.push(event({ type: 'response.output_text.delta', output_index: index, item_id: 'msg_fixture', delta: body }));
    frames.push(event({ type: 'response.output_item.done', output_index: index++, item: textItem(body) }));
  }
  for (const call of calls) {
    const id = call.call_id || 'call_fixture_' + index;
    const args = typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments || {});
    const item = { type: 'function_call', call_id: id, name: call.name, arguments: args, status: 'completed' };
    frames.push(event({ type: 'response.output_item.added', output_index: index, item: { type: 'function_call', call_id: id, name: call.name, arguments: '' } }));
    frames.push(event({ type: 'response.function_call_arguments.delta', output_index: index, item_id: id, delta: args }));
    frames.push(event({ type: 'response.function_call_arguments.done', output_index: index, item_id: id, arguments: args }));
    frames.push(event({ type: 'response.output_item.done', output_index: index, item }));
    output.push(item); index++;
  }
  if (status === 'incomplete') {
    frames.push(event({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: incomplete || { reason: 'max_output_tokens' }, output, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }));
  } else {
    frames.push(completed(output));
  }
  return new Response(frames.join(''), { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
};
const stalled = (firstFrames, outputFrames, { root, signal, delay = 2500, marker = 'fixture-aborted' }) => new Response(new ReadableStream({
  start(controller) {
    const encoder = new TextEncoder();
    if (firstFrames) controller.enqueue(encoder.encode(firstFrames));
    let timer;
    const abort = () => {
      clearTimeout(timer);
      fs.writeFileSync(path.join(root, marker), 'yes');
      controller.error(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    if (outputFrames) timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      controller.enqueue(encoder.encode(outputFrames));
      controller.close();
    }, delay);
  },
}));
function imageFrames(prompt = 'fixture image') {
  const item = { type: 'image_generation_call', status: 'completed', result: PNG, output_format: 'png' };
  return [
    event({ type: 'response.created', response: { id: 'resp_image_fixture', status: 'in_progress', output: [] } }),
    event({ type: 'response.output_item.added', output_index: 0, item: { type: 'image_generation_call', status: 'in_progress' } }),
    event({ type: 'response.image_generation_call.partial_image', output_index: 0, item_id: 'ig_fixture', partial_image_b64: '' }),
    event({ type: 'response.output_item.done', output_index: 0, item }),
    completed([item]),
  ].join('');
}
const tokenPayload = params => ({
  access_token: 'fixture-access-DO-NOT-LEAK',
  refresh_token: params.get('grant_type') === 'refresh_token' ? 'fixture-refresh-DO-NOT-LEAK-rotated' : 'fixture-refresh-DO-NOT-LEAK',
  scope: SCOPE,
  expires_in: 3600,
  ...(params.get('grant_type') === 'authorization_code' ? { id_token: 'fixture-id-token-DO-NOT-LEAK' } : {}),
});

async function handle(href, o, options) {
    if (href === 'https://auth.openai.com/api/accounts/oauth/token') {
      const params = new URLSearchParams(o.body);
      if (params.get('grant_type') === 'authorization_code') {
        assert.equal(params.get('client_id'), 'dynamic_agent_client');
        assert.equal(params.get('code_verifier')?.length > 20, true);
        assert.equal(params.get('resource'), 'https://api.openai.com/v1');
        assert.equal(params.get('redirect_uri'), REDIRECT);
      } else if (params.get('grant_type') === 'refresh_token') {
        assert.equal(params.get('client_id'), 'dynamic_agent_client');
        assert.equal(params.get('resource'), 'https://api.openai.com/v1');
        assert.match(params.get('refresh_token') || '', /^fixture-refresh-DO-NOT-LEAK(?:-rotated)?$/);
      } else throw new Error('Unexpected OpenAI fixture token grant');
      return json(tokenPayload(params));
    }
    if (href === 'https://api.openai.com/v1/responses') {
      const body = JSON.parse(o.body);
      fs.appendFileSync(path.join(options.root, 'fixture-requests.jsonl'), JSON.stringify(body) + '\n');
      assert.equal(body.store, false, 'ChatGPT Requests must not retain Responses');
      assert.equal(body.stream, true);
      assert.equal(o.headers.Authorization, 'Bearer fixture-access-DO-NOT-LEAK');
      const imageTool = body.tools?.find(tool => tool.type === 'image_generation');
      if (imageTool) {
        assert.equal(imageTool.model, IMAGE_MODEL);
        assert.equal(body.tool_choice?.type, 'image_generation');
        assert.ok(FIXTURE_MODELS.includes(body.model));
        const prompt = inputText(body.input.find(item => item.role === 'user') || {});
        if (prompt.includes('quota-test')) return json({ error: { message: 'fixture-access-DO-NOT-LEAK' } }, 429);
        const frames = imageFrames(prompt);
        if (prompt.includes('image-wait')) return stalled('', frames, { root: options.root, signal: o.signal, delay: 1200, marker: 'fixture-image-aborted' });
        return new Response(frames, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
      }
      assert.ok(FIXTURE_MODELS.includes(body.model), 'Responses request uses a fixture catalog model');
      assert.ok(!('temperature' in body), 'ChatGPT tokens reject temperature');
      assert.ok(!('max_output_tokens' in body), 'ChatGPT tokens reject max_output_tokens');
      const last = lastUserText(body);
      const system = systemText(body);
      const full = allText(body);
      const responseItem = functionOutput(body);
      const callsInHistory = functionCalls(body);
      /* The current round is the trailing run of tool items; a user/assistant message
         starts a new turn, so outputs from earlier turns never answer this request. */
      const tailItems = [];
      for (const item of body.input.slice().reverse()) {
        const continuation = item.role === 'user' && /【应用续轮提示；不是用户新发言】/.test(inputText(item));
        if (continuation) continue;
        if (item.type !== 'function_call' && item.type !== 'function_call_output') break;
        tailItems.unshift(item);
      }
      const roundOutput = tailItems.filter(item => item.type === 'function_call_output').at(-1) || null;
      const response = roundOutput ? { name: callsInHistory.find(call => call.call_id === roundOutput.call_id)?.name, value: outputValue(roundOutput), images: imageParts(roundOutput) } : null;
      if (last.includes('quota-test')) return json({ error: { message: 'fixture-access-DO-NOT-LEAK' } }, 429);
      if (last.includes('stop-test')) {
        const first = event({ type: 'response.created', response: { id: 'resp_stop', status: 'in_progress', output: [] } }) +
          event({ type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_stop', role: 'assistant' } }) +
          event({ type: 'response.output_text.delta', output_index: 0, item_id: 'msg_stop', delta: '等待停止测试' });
        return stalled(first, event({ type: 'response.output_item.done', output_index: 0, item: textItem('等待停止测试', 'msg_stop') }) + completed([textItem('等待停止测试', 'msg_stop')]), { root: options.root, signal: o.signal, delay: 100000, marker: 'fixture-aborted' });
      }
      if (last.includes('truncated-test')) {
        return new Response(
          event({ type: 'response.created', response: { id: 'resp_truncated', status: 'in_progress', output: [] } }) +
          event({ type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_partial', role: 'assistant' } }) +
          event({ type: 'response.output_text.delta', output_index: 0, item_id: 'msg_partial', delta: '不完整的回复' }) +
          event({ type: 'response.output_item.done', output_index: 0, item: textItem('不完整的回复', 'msg_partial') }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
        );
      }
      if (last.includes('safety-test')) {
        return new Response(event({ type: 'response.failed', response: { status: 'failed', error: { code: 'CONTENT_BLOCKED', message: 'fixture blocked' } } }), { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
      }
      if (system.includes('原主会话中的陪伴者')) {
        assert.ok(full.includes('同一会话的记忆锚点'), 'wake retains original conversation');
        const names = (body.tools || []).map(tool => tool.name);
        assert.ok(names.includes('task_status'));
        assert.ok(!names.includes('task_manage'));
        assert.ok(names.includes('write_wake_page'));
        const step = response?.name;
        const cmdSteps = new Set(['list_command_tools', 'run_command', 'command_status']);
        if (system.includes('凌晨信笺') || last.includes('留一段语音信笺') || cmdSteps.has(step)) {
          const calls = step === 'list_command_tools' ? [outputCall('run_command', { tool_id: 'wake-voice', args: [] }, 'call_wake_cmd_1')]
            : step === 'run_command' ? [outputCall('command_status', { id: response.value?.id || '', wait_ms: 8000 }, 'call_wake_cmd_2')]
              : step === 'command_status' ? [outputCall('write_wake_page', { text: '醒来后想对你说的话，已录成语音。', audio: [{ run_id: String(response.value?.commandRunId || response.value?.id || ''), name: 'wake-voice.wav' }] }, 'call_wake_write')]
                : step === 'write_wake_page' ? [] : [outputCall('list_command_tools', {}, 'call_wake_cmd_0')];
          return respond({ body: step === 'write_wake_page' ? '语音信笺已留在专属页。' : '', calls });
        }
        const calls = step === 'task_status' ? [outputCall('write_wake_page', { text: '醒来后留下的精炼想法：慢一点，也可以看得更清楚。' }, 'call_wake_write')] : response ? [] : [outputCall('task_status', { action: 'list' }, 'call_wake_status')];
        return respond({ body: response ? '沿着同一会话的记忆锚点继续讨论，成果值得继续想。' : '', calls });
      }
      if (system.includes('独立的后台研究执行者')) {
        const rid = /ref-[a-f0-9-]{36}/.exec(full)?.[0];
        const previous = system.includes('这是周期任务');
        const report = '# 独立调研成果\n\n阅读后的 **重要结论**，保留给你选择。\n\n' + (previous ? '## 本次新增\n\n新的证据改变了之前的判断。\n\n' : '') + '| 主题 | 发现 |\n| --- | --- |\n| 共读 | 慢慢理解 |\n\n<script>window.taskXSS=1</script>';
        /* Fixture call ids differ from the page's ids; match the tool this round read. */
        const doneCalls = tailItems.filter(item => item.type === 'function_call_output').map(item => callsInHistory.find(call => call.call_id === item.call_id)?.name).filter(Boolean);
        const calls = doneCalls.includes('read_note') ? [] : [outputCall('read_note', {}, 'call_task_read'), ...(previous ? [outputCall('read_previous', {}, 'call_task_previous')] : []), ...(rid ? [outputCall('read_reference', { id: rid }, 'call_task_reference')] : [])];
        const answer = respond({ body: doneCalls.includes('read_note') ? report : '', calls });
        if (doneCalls.includes('read_note') && (system.includes('task-wait') || system.includes('task-stop')) && !fs.existsSync(path.join(options.root, 'resume-task'))) {
          const bytes = await answer.arrayBuffer();
          const outputFrames = new TextDecoder().decode(bytes);
          const first = event({ type: 'response.created', response: { id: 'resp_wait', status: 'in_progress', output: [] } }) +
            event({ type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_wait', role: 'assistant' } }) +
            event({ type: 'response.output_text.delta', output_index: 0, item_id: 'msg_wait', delta: '正在整理…\n\n' });
          return stalled(first, outputFrames, { root: options.root, signal: o.signal, delay: 2500, marker: 'fixture-aborted' });
        }
        return answer;
      }
      if (response) {
        assert.equal(response.name, 'read_workspace');
        assert.equal(responseItem.call_id, 'call_fixture_workspace');
        assert.equal(body.tools?.[0]?.type, 'function');
        assert.equal(body.tools?.[0]?.strict, false);
        assert.ok(body.tools?.[0]?.parameters, 'top-level Responses function tools keep their parameters');
        return respond({ reasoning: 'OpenAI 返回的续轮思考摘要', body: '已读取笔记，ChatGPT 工具续接成功。' });
      }
      return respond({ reasoning: 'OpenAI 返回的思考摘要', calls: [outputCall('read_workspace', {}, 'call_fixture_workspace')] });
    }
    throw new Error('Unexpected OpenAI fixture endpoint: ' + href);
}
provider.createOpenAIOAuth = options => {
const real = create({
  ...options,
  listen: false,
  fetchImpl: async (url, o) => {
    return await handle(String(url), o, options);
  },
});
/* Keep the browser dropdown deterministic while exercising the real catalog
   lookup and request builder for two genuine OpenAI Responses model IDs. */
const realModels = real.models;
real.models = async (user, opts) => {
  await realModels(user, opts);
  return catalog().filter(model => FIXTURE_MODELS.includes(model.id));
};
return real;
};
