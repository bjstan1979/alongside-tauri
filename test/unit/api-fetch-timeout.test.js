'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('apiFetch keeps header timeout and caller abort without AbortSignal.any', async () => {
  globalThis.window = globalThis;
  globalThis.location = { protocol: 'http:', host: '127.0.0.1:9' };
  globalThis.localStorage = { getItem: () => '', setItem() {} };
  const realAny = AbortSignal.any;
  delete AbortSignal.any;
  const seen = [];
  globalThis.fetch = (_url, { signal }) => new Promise((_, reject) => {
    seen.push(signal);
    signal.addEventListener('abort', () => reject(signal.reason));
  });
  try {
    const { apiFetch } = await import('../../src/host/bridge.js?no-any');
    const started = Date.now();
    await assert.rejects(apiFetch('/api/x', { timeoutMs: 1000 }), /timeout/);
    assert.ok(Date.now() - started < 3000, 'header timeout must still fire');
    const caller = new AbortController();
    const pending = apiFetch('/api/x', { timeoutMs: 60000, signal: caller.signal });
    caller.abort(new Error('stop'));
    await assert.rejects(pending, /stop/, 'caller abort must still work');
  } finally {
    AbortSignal.any = realAny;
  }
});
