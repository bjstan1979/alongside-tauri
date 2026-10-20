'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ERROR_CODES, codeForStatus, apiError, normalizeError, validateToolResult, validateToolRegistry,
} = require('../../alongside-contracts.js');

test('HTTP 状态码映射稳定错误码，响应层自动补 code', () => {
  assert.equal(codeForStatus(400), 'bad_request');
  assert.equal(codeForStatus(401), 'unauthorized');
  assert.equal(codeForStatus(404), 'not_found');
  assert.equal(codeForStatus(409), 'conflict');
  assert.equal(codeForStatus(413), 'payload_too_large');
  assert.equal(codeForStatus(418), 'bad_request');
  assert.equal(codeForStatus(500), 'internal_error');
  assert.equal(codeForStatus(502), 'internal_error');
  assert.equal(ERROR_CODES.conflict, 409);
  assert.deepEqual(apiError(404, '没有'), { error: '没有', code: 'not_found' });
  const n = normalizeError(Object.assign(new Error('冲突'), { status: 409, version: 3, id: 9, note_uid: 'n1' }));
  assert.equal(n.status, 409);
  assert.equal(n.body.code, 'conflict');
  assert.equal(n.body.version, 3);
});

test('工具返回契约：只接受带布尔 ok 的对象，失败必须有原因', () => {
  assert.equal(validateToolResult('t', { ok: true }).ok, true);
  assert.equal(validateToolResult('t', { ok: false, error: '失败' }).ok, true);
  assert.equal(validateToolResult('t', { ok: false, text: '失败' }).ok, true);
  for (const bad of [null, [], 'ok', {}, { ok: 'true' }, { ok: false }, { ok: false, error: '  ' }]) {
    assert.equal(validateToolResult('t', bad).ok, false, JSON.stringify(bad));
  }
});

test('工具注册表校验：缺 description/parameters/run 会被拒绝', () => {
  const good = {
    schema: { description: '做一件事', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } },
    run: () => ({ ok: true }),
  };
  assert.deepEqual(validateToolRegistry({ good }), []);
  assert.ok(validateToolRegistry({ good: { ...good, run: null } }).some(e => /run/.test(e)));
  assert.ok(validateToolRegistry({ good: { ...good, schema: { ...good.schema, description: '' } } }).some(e => /description/.test(e)));
  assert.ok(validateToolRegistry({ good: { ...good, schema: { description: 'x', parameters: { type: 'object', properties: { q: {} }, required: ['missing'] } } } }).some(e => /missing/.test(e)));
  assert.ok(validateToolRegistry({ 'bad name': good }).length > 0);
});

test('json 响应层补错误码但保留业务字段，成功响应不动', () => {
  const util = require('../../alongside-bridge-httputil.js')();
  const calls = [];
  const res = { writeHead(code) { calls.push(['head', code]); }, end(body) { calls.push(['body', body]); } };
  util.json(res, 404, { error: '没有', note_uid: 'n1' });
  assert.deepEqual(JSON.parse(calls[1][1]), { error: '没有', note_uid: 'n1', code: 'not_found' });
  util.json(res, 200, { ok: true });
  assert.deepEqual(JSON.parse(calls[3][1]), { ok: true });
});
