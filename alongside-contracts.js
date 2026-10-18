'use strict';
/* 服务端与前端共享的协议小内核：HTTP 错误码、工具返回契约、工具注册表校验。
   这里不依赖 Node 或浏览器 API，服务端 require、前端 bundle 都可以直接使用。
   目标不是替换全部业务 schema，而是先钉住最容易漂移的三处边界：
   - 状态码 → 稳定错误码（客户端不再靠中文文案分支）
   - tool result → 统一 {ok, tool, summary|text|error}
   - TOOL_REGISTRY → 每个工具都有可被模型消费的 JSON Schema 与执行器 */
const ERROR_CODES = Object.freeze({
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  payload_too_large: 413,
  timeout: 408,
  rate_limited: 429,
  internal_error: 500,
  unavailable: 503,
});
function codeForStatus(status) {
  const n = Number(status) || 500;
  for (const [code, value] of Object.entries(ERROR_CODES)) if (value === n) return code;
  if (n >= 500) return 'internal_error';
  if (n >= 400) return 'bad_request';
  return 'internal_error';
}
function apiError(status, message, code) {
  return { error: String(message || '请求未完成'), code: code || codeForStatus(status) };
}
function normalizeError(err, fallbackStatus = 500) {
  const status = Number(err?.status) || fallbackStatus;
  const body = apiError(status, err?.message || err || '请求未完成', err?.code);
  if (err?.version !== undefined) {
    body.id = err.id;
    body.note_uid = err.note_uid;
    body.version = err.version;
  }
  return { status, body };
}
/* 工具返回契约：必须是普通对象且 ok 为布尔值；失败必须能给出原因。
   其余字段（summary/text/error/result）保持各工具原有形状，避免大迁移。 */
function validateToolResult(name, result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { ok: false, error: `${name}: 工具必须返回对象` };
  }
  if (typeof result.ok !== 'boolean') {
    return { ok: false, error: `${name}: 缺少布尔 ok` };
  }
  if (!result.ok) {
    const reason = result.error ?? result.text ?? result.summary;
    if (typeof reason !== 'string' || !reason.trim()) return { ok: false, error: `${name}: 失败结果缺少 error/text` };
  }
  return { ok: true, value: result };
}
const TOOL_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
function validateToolRegistry(registry) {
  const errors = [];
  if (!registry || typeof registry !== 'object' || Array.isArray(registry)) return ['registry 必须是对象'];
  for (const [name, entry] of Object.entries(registry)) {
    if (!TOOL_NAME.test(name)) errors.push(`${name}: 名称不合法`);
    if (!entry || typeof entry !== 'object') { errors.push(`${name}: 缺少注册项`); continue; }
    if (typeof entry.run !== 'function') errors.push(`${name}: run 必须是函数`);
    const schema = entry.schema;
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) { errors.push(`${name}: 缺少 schema`); continue; }
    if (typeof schema.description !== 'string' || !schema.description.trim()) errors.push(`${name}: 缺少 description`);
    const p = schema.parameters;
    if (!p || typeof p !== 'object' || Array.isArray(p)) { errors.push(`${name}: parameters 必须是对象`); continue; }
    if (p.type !== 'object') errors.push(`${name}: parameters.type 必须是 object`);
    if (!p.properties || typeof p.properties !== 'object' || Array.isArray(p.properties)) errors.push(`${name}: parameters.properties 必须是对象`);
    if (p.required !== undefined && (!Array.isArray(p.required) || p.required.some(k => typeof k !== 'string'))) errors.push(`${name}: required 必须是字符串数组`);
    if (Array.isArray(p.required) && p.properties && typeof p.properties === 'object') {
      for (const key of p.required) if (!Object.hasOwn(p.properties, key)) errors.push(`${name}: required 引用了未声明属性 ${key}`);
    }
    if (p.additionalProperties !== undefined && typeof p.additionalProperties !== 'boolean') errors.push(`${name}: additionalProperties 必须是布尔值`);
  }
  return errors;
}
module.exports = { ERROR_CODES, codeForStatus, apiError, normalizeError, validateToolResult, validateToolRegistry };
