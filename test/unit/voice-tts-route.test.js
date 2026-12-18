'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installVoice } = require('../../alongside-voice.js');

test('alongside-voice exposes only TTS routes and omits ASR/STT endpoints', async () => {
  const routes = {};
  const replies = [];
  installVoice({
    route(method, path, handler) { routes[`${method} ${path}`] = handler; },
    readBody: async req => req.body || '',
    json(res, status, data) { replies.push({ status, data }); },
  });

  assert.ok(routes['GET /api/voice/status'], 'GET /api/voice/status must remain');
  assert.ok(routes['POST /api/voice/tts'], 'POST /api/voice/tts must remain');
  assert.equal(routes['POST /api/voice/stt'], undefined, 'ASR /api/voice/stt must be removed');
  assert.equal(routes['POST /api/voice/model/download'], undefined, 'ASR model download must be removed');

  routes['GET /api/voice/status']({ res: {} });
  assert.equal(replies[0].status, 200);
  assert.equal(replies[0].data.asr, undefined);
  assert.equal(replies[0].data.tts.engine, 'edge-websocket');

  await routes['POST /api/voice/tts']({ req: { body: JSON.stringify({ text: '' }) }, res: {} });
  assert.equal(replies[1].status, 400);
});

test('GET /api/voice/status returns tts.default_voice', () => {
  const routes = {};
  const replies = [];
  installVoice({
    route: (method, path, fn) => { routes[`${method} ${path}`] = fn; },
    readBody: async () => '{}',
    json: (_res, status, data) => { replies.push({ status, data }); },
  });
  routes['GET /api/voice/status']({ res: {} });
  assert.equal(replies[0].status, 200);
  assert.equal(typeof replies[0].data.tts.default_voice, 'string');
  assert.ok(replies[0].data.tts.default_voice.length > 0);
});
