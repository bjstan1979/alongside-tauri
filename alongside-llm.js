'use strict';
/* 后台任务的模型门面：把「用户当前配置的聊天模型」暴露成统一形状的
   generate(user, body, {signal,onChunk})。

   - provider === 'openai-oauth'（兼容旧值 'antigravity'）：委托 Sign in with ChatGPT /
     OpenAI Responses 适配器；其返回契约仍是 Chat Completions 形状。
   - provider === 'openai'：调用用户配置的 OpenAI 兼容 /chat/completions，
     支持非流式、SSE 流式、工具调用与 reasoning_content。
   老任务可能存着 Gemini 模型 id 或任意旧名字：切到别的供应商后自动回落到
   配置里的 model，避免把旧名字发给不认识它的服务。 */
const { ProviderError } = require('./alongside-openai-oauth.js');
const { isContentBlocked } = require('./alongside-web.js');

const HEADER_TIMEOUT_MS = 180000;
const IDLE_TIMEOUT_MS = 120000;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const DEFAULT_OAUTH_MODEL = 'gpt-5.5';

function configOf(db, user, vault) {
  try {
    const parsed = JSON.parse(db.prepare('SELECT config FROM model_configs WHERE user=?').get(user)?.config || '{}');
    const config = vault ? vault.openConfig(parsed) : parsed;
    if (config?.provider === 'antigravity') { config.provider = 'openai-oauth'; if (/^gemini[-.]/i.test(String(config.model||''))) config.model = DEFAULT_OAUTH_MODEL; }
    if (config?.compression?.provider === 'antigravity') { config.compression.provider = 'openai-oauth'; if (/^gemini[-.]/i.test(String(config.compression.model||''))) config.compression.model = DEFAULT_OAUTH_MODEL; }
    return config;
  } catch { return {}; }
}

function isOpenAI(config) { return config && config.provider === 'openai'; }
function isOAuth(config) { return config && (config.provider === 'openai-oauth' || config.provider === 'antigravity'); }
function isLegacyModel(config) { return isOAuth(config) && /^gemini[-.]/i.test(String(config?.model || '')); }

function resolveModel(config, requested) {
  const asked = typeof requested === 'string' ? requested.trim() : '';
  const own = typeof config?.model === 'string' ? config.model.trim() : '';
  if (!asked) return own;
  /* 兼容接口与 ChatGPT OAuth 都固定使用设置里的当前模型：老任务可能存着
     Gemini/Claude/DeepSeek 等任意旧名字，换供应商后继续发旧 id 会直接失败。 */
  if ((isOpenAI(config) || isOAuth(config)) && own) {
    /* 1.6.1 saved Gemini IDs with provider `antigravity`; they are not Responses IDs. */
    return /^gemini[-.]/i.test(own) && isOAuth(config) ? DEFAULT_OAUTH_MODEL : own;
  }
  if (own && /^gemini[-.]/i.test(asked)) return own;
  return asked;
}

function endpointOf(base) {
  const b = String(base || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(b)) throw new ProviderError('兼容接口 Base URL 无效，请在设置中填写完整地址。', 400);
  return b + '/chat/completions';
}

const SYNTHETIC_TOOL_REASONING = '先调用工具获取所需资料。';

function isDeepSeekTarget(config, model) {
  return /deepseek/i.test(String(config?.base || '')) || /deepseek/i.test(String(model || ''));
}

function isThinkingToolModel(config, model, body) {
  if (isNativeOpenAIBase(config?.base) || body?.no_thinking === true || body?.reasoning_effort === 'none') return false;
  if (isDeepSeekTarget(config, model)) return true;
  const base = String(config?.base || '');
  const name = String(model || '');
  return (/moonshot/i.test(base) && /kimi-k2/i.test(name)) || /kimi-k2(?:\.5|-thinking)/i.test(name);
}

function isNativeOpenAIBase(base) {
  try {
    return new URL(String(base || '')).hostname.toLowerCase() === 'api.openai.com';
  } catch {
    return false;
  }
}

/* 请求侧保留 OpenAI 兼容字段，去掉历史 Google extra_content/thought 签名与内部标记；
   思维/工具续轮时（如 DeepSeek thinking mode）按目标接口需要保留或补齐 reasoning_content。 */
function normalizeMessages(messages, { preserveReasoning = true, requireToolReasoning = false } = {}) {
  if (!Array.isArray(messages)) return [];
  return messages.map(message => {
    if (!message || typeof message !== 'object') return message;
    const out = { role: message.role, content: message.content ?? null };
    if (typeof message.name === 'string') out.name = message.name;
    if (typeof message.tool_call_id === 'string') out.tool_call_id = message.tool_call_id;
    if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
      out.tool_calls = message.tool_calls.map(call => ({
        id: String(call?.id || ''),
        type: 'function',
        function: {
          name: String(call?.function?.name || ''),
          arguments: typeof call?.function?.arguments === 'string' ? call.function.arguments : JSON.stringify(call?.function?.arguments || {}),
        },
      }));
    }
    if (message.role === 'assistant') {
      const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content : '';
      if (preserveReasoning && reasoning.trim()) out.reasoning_content = reasoning;
      else if (preserveReasoning && requireToolReasoning && out.tool_calls?.length) out.reasoning_content = SYNTHETIC_TOOL_REASONING;
      if (preserveReasoning && requireToolReasoning && out.tool_calls?.length && out.content === null) out.content = '';
    }
    return out;
  });
}

function isReasoningModel(model) {
  return /^(o[1-9]|gpt-5)/i.test(String(model || ''));
}

function providerErrorFor(status, detail) {
  if (detail && isContentBlocked(detail)) return Object.assign(new ProviderError('模型服务触发内容安全拦截，本轮未完成。', 422), { code: 'CONTENT_BLOCKED' });
  /* 把上游状态码带进文案：以前所有非 401/404/429 都压成笼统的 502，
     用户只看到「整理失败（HTTP 502）」而无法判断是限流、超时还是服务端故障。 */
  const reason = status === 401 || status === 403
    ? '兼容接口认证失败，请检查 API Key 与访问权限。'
    : status === 404
      ? '兼容接口地址或模型不存在，请检查 Base URL 与模型名。'
      : status === 429
        ? '模型额度不足或请求过快，请稍后再试。'
        : status === 400 || status === 422
          ? '兼容接口拒绝了本次请求（HTTP ' + status + '），通常是模型名或参数不被接受。'
          : status >= 500
            ? '兼容接口服务端故障（HTTP ' + status + '），稍后重试。'
            : '兼容接口暂时不可用（HTTP ' + status + '）。';
  const error = new ProviderError(reason, status === 429 ? 429 : 502);
  error.retrySafe = status === 429 || status >= 500;
  error.upstreamStatus = status;
  return error;
}

function readWithIdleTimeout(reader, signal, idleMs = IDLE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      settle(value);
    };
    const timer = setTimeout(() => finish(reject, new ProviderError('兼容接口响应超时，请重试。', 504)), idleMs);
    const onAbort = () => finish(reject, signal?.reason || new Error('aborted'));
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.read().then(value => finish(resolve, value), error => finish(reject, error));
  });
}

/* 非流式响应体读取：上游可能在发完响应头后长期不发 body（或连接被重置）。
   给它一个明确的上限，失败时报 504 而不是让外层看门狗产生误导性的 502。 */
async function readBodyWithDeadline(response, ms, message, signal) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('body timeout')), ms);
  let reader = null;
  try {
    reader = response.body?.getReader();
    if (!reader) return await response.text();
    const decoder = new TextDecoder();
    let text = '', total = 0;
    for (;;) {
      signal?.throwIfAborted();
      if (controller.signal.aborted) break;
      let onTimeout, onSignal;
      const packet = await Promise.race([
        reader.read(),
        new Promise((_, reject) => {
          onTimeout = () => reject(new ProviderError(message, 504));
          onSignal = () => reject(signal.reason || Object.assign(new Error('aborted'), { name: 'AbortError' }));
          controller.signal.addEventListener('abort', onTimeout, { once: true });
          signal?.addEventListener('abort', onSignal, { once: true });
        }),
      ]).finally(() => {
        if (onTimeout) controller.signal.removeEventListener('abort', onTimeout);
        if (onSignal) signal?.removeEventListener('abort', onSignal);
      });
      if (packet.done) { text += decoder.decode(); return text; }
      total += packet.value.length;
      if (total > MAX_RESPONSE_BYTES) { try { await reader.cancel(); } catch {} throw new ProviderError('兼容接口响应超出大小限制。', 502); }
      text += decoder.decode(packet.value, { stream: true });
    }
    throw new ProviderError(message, 504);
  } catch (err) {
    try { await reader?.cancel(); } catch {}
    throw err;
  } finally { clearTimeout(timer); }
}

async function openaiGenerate(config, body, { signal, onChunk } = {}, fetchImpl = globalThis.fetch) {
  const model = resolveModel(config, body?.model);
  if (!config?.base || !config?.key || !model) throw new ProviderError('兼容接口尚未配置完整（Base URL、Key、模型名）。', 400);
  const url = endpointOf(config.base);
  const stream = body?.stream === true;
  const requireToolReasoning = isThinkingToolModel(config, model, body);
  const preserveReasoning = !isNativeOpenAIBase(config.base);
  const payload = { model, messages: normalizeMessages(body?.messages, { preserveReasoning, requireToolReasoning }), stream };
  const temperature = Number(body?.temperature);
  if (Number.isFinite(temperature)) payload.temperature = temperature;
  const maxTokens = Number(body?.max_tokens);
  if (Number.isFinite(maxTokens) && maxTokens > 0) payload[isReasoningModel(model) ? 'max_completion_tokens' : 'max_tokens'] = Math.floor(maxTokens);
  /* no_thinking：压缩重试专用的「关闭思考」信号。推理型兼容接口（DeepSeek 等）
     把 thinking token 算进同一个输出额度，重试时要把它全留给摘要正文。
     只影响本次请求，不改用户的思考等级设置。 */
  if (body?.no_thinking === true) {
    payload.reasoning_effort = 'none';
    if (isDeepSeekTarget(config, model)) payload.thinking = { type: 'disabled' };
  } else if (body?.reasoning_effort === 'none') {
    /* 「关闭思考」：摘要是纯整理任务，思考只会吃掉同一个 max_tokens 额度。
       DeepSeek 用 thinking 字段，其它兼容接口用 reasoning_effort:'none'。 */
    payload.reasoning_effort = 'none';
    if (isDeepSeekTarget(config, model)) payload.thinking = { type: 'disabled' };
  } else if (['low', 'medium', 'high'].includes(body?.reasoning_effort)) payload.reasoning_effort = body.reasoning_effort;
  if (Array.isArray(body?.tools) && body.tools.length) payload.tools = body.tools;
  if (body?.tool_choice !== undefined) payload.tool_choice = body.tool_choice;

  signal?.throwIfAborted();
  const controller = new AbortController();
  const timeoutMs = Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : HEADER_TIMEOUT_MS;
  const bodyTimeoutMs = Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : IDLE_TIMEOUT_MS;
  const headerTimer = setTimeout(() => controller.abort(new Error('header timeout')), timeoutMs);
  const forwardAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', forwardAbort, { once: true });
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.key, Accept: stream ? 'text/event-stream' : 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (controller.signal.aborted) throw new ProviderError('兼容接口响应超时，请重试。', 504);
    throw new ProviderError('无法连接兼容接口：' + (error?.message || error), 502);
  } finally {
    clearTimeout(headerTimer);
    signal?.removeEventListener('abort', forwardAbort);
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw providerErrorFor(response.status, detail);
  }

  if (!stream) {
    /* 非流式（压缩摘要走这里）必须自己管 body 超时：上面只清掉了「等响应头」的定时器，
       body 一卡就会一直挂着，最后由外层 60 秒摘要看门狗抛出一个与上游无关的 502，
       用户只看到「阅读记忆整理失败（HTTP 502）」，无从判断是限流、超时还是断连。 */
    const text = await readBodyWithDeadline(response, bodyTimeoutMs, '兼容接口响应超时，请重试。', signal);
    if (text.length > MAX_RESPONSE_BYTES) throw new ProviderError('兼容接口响应超出大小限制。', 502);
    let data;
    try { data = JSON.parse(text); } catch { throw new ProviderError('兼容接口返回了无法解析的 JSON。', 502); }
    if (data?.error) throw providerErrorFor(Number(data.error?.status ?? data.status) || 502, JSON.stringify(data.error));
    const choice = data?.choices?.[0];
    if (!choice?.message) throw new ProviderError('兼容接口未返回有效结果。', 502);
    const message = choice.message;
    const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content : typeof message.reasoning === 'string' ? message.reasoning : '';
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    return {
      choices: [{
        index: 0,
        message: {
          role: 'assistant',
          content: typeof message.content === 'string' ? message.content : '',
          ...(reasoning ? { reasoning_content: reasoning } : {}),
          ...(calls.length ? { tool_calls: calls } : {}),
        },
        finish_reason: calls.length ? 'tool_calls' : (choice.finish_reason || 'stop'),
      }],
    };
  }

  if (!response.body) throw new ProviderError('兼容接口没有返回响应流。', 502);
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '', content = '', reasoning = '', finish = null, received = false, total = 0, done = false;
  let lastProgress = Date.now();
  const calls = [];
  const emit = async delta => { if (onChunk) await onChunk({ choices: [{ index: 0, delta, finish_reason: null }] }); };
  const apply = async choice => {
    if (!choice) return;
    const delta = choice.delta || {}, out = {};
    if (typeof delta.content === 'string' && delta.content) { content += delta.content; out.content = delta.content; }
    const rs = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : typeof delta.reasoning === 'string' ? delta.reasoning : '';
    if (rs) { reasoning += rs; out.reasoning_content = rs; }
    if (Array.isArray(delta.tool_calls) && delta.tool_calls.length) {
      out.tool_calls = [];
      for (const part of delta.tool_calls) {
        const index = Number.isInteger(part?.index) && part.index >= 0 && part.index < 1000 ? part.index : calls.length;
        const call = calls[index] || (calls[index] = { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (part?.id) call.id = part.id;
        if (part?.function?.name && !call.function.name) call.function.name = part.function.name;
        if (typeof part?.function?.arguments === 'string') call.function.arguments += part.function.arguments;
        out.tool_calls.push({ index, ...part });
      }
    }
    if (choice.finish_reason) finish = choice.finish_reason;
    if (Object.keys(out).length) { received = true; await emit(out); lastProgress = Date.now(); }
  };
  const frame = async text => {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      if (raw === '[DONE]') { done = true; return; }
      let data;
      try { data = JSON.parse(raw); } catch { throw new ProviderError('兼容接口响应流格式无效。', 502); }
      if (data?.error) throw providerErrorFor(Number(data.error?.status ?? data.status) || 502, JSON.stringify(data.error));
      await apply(data.choices?.[0]);
    }
  };
  try {
    for (;;) {
      if (signal?.aborted) signal.throwIfAborted();
      // 注释心跳和空增量不延长生成期限，否则后台任务可能一直占用执行槽。
      const remaining = bodyTimeoutMs - (Date.now() - lastProgress);
      if (remaining <= 0) throw new ProviderError('兼容接口响应超时，请重试。', 504);
      const packet = await readWithIdleTimeout(reader, signal, remaining);
      if (packet.done) { buffer += decoder.decode(); if (buffer.trim()) await frame(buffer); break; }
      total += packet.value.length;
      if (total > MAX_RESPONSE_BYTES) throw new ProviderError('兼容接口响应超出大小限制。', 502);
      buffer += decoder.decode(packet.value, { stream: true });
      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        await frame(block);
        if (done) break;
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (!received) throw new ProviderError('兼容接口响应提前结束，请重试。', 502);
  const toolCalls = calls.filter(call => call && call.function.name).map((call, i) => ({
    ...call,
    id: call.id || 'call_' + i + '_' + Math.random().toString(16).slice(2, 10),
    function: { name: call.function.name, arguments: call.function.arguments || '{}' },
  }));
  const finishReason = toolCalls.length ? 'tool_calls' : finish === 'length' ? 'length' : 'stop';
  const choice = { index: 0, message: { role: 'assistant', content, ...(reasoning ? { reasoning_content: reasoning } : {}), ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, finish_reason: finishReason };
  if (onChunk) await onChunk({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }] });
  return { choices: [choice] };
}

function createLLM({ db, antigravity, secrets, fetchImpl }) {
  const fetchFn = fetchImpl || globalThis.fetch;
  const readConfig = user => configOf(db, user, secrets);
  return {
    config: readConfig,
    provider: user => isOpenAI(readConfig(user)) ? 'openai' : 'antigravity', /* internal label; OAuth branch is resolved by isOAuth */
    connected(user) {
      const config = readConfig(user);
      if (isOpenAI(config)) return !!(config.base && config.key && config.model);
      if (!isOAuth(config)) return false;
      const status = antigravity.status(user);
      return status.connected && !status.needsLogin;
    },
    generate(user, body, options) {
      const config = readConfig(user);
      if (isOpenAI(config)) return openaiGenerate(config, body, options, fetchFn);
      if (isOAuth(config)) return antigravity.generate(user, { ...body, model: isLegacyModel(config) ? DEFAULT_OAUTH_MODEL : resolveModel(config, body?.model) }, options);
      throw new ProviderError('请先在设置中选择聊天模型接入方式。', 400);
    },
  };
}

module.exports = { createLLM, openaiGenerate, resolveModel, normalizeMessages, isReasoningModel };
