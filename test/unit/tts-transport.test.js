'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { synthesize } = require('../../alongside-tts');
function harness() {
  let socket;
  class FakeSocket extends EventEmitter {
    constructor(url, options) { super(); Object.assign(this, { url, options, sent: [], terminated: 0 }); socket = this; }
    send(message) { this.sent.push(message); }
    terminate() { this.terminated++; this.emit('error', new Error('teardown')); this.emit('close', 1006); }
  }
  const run = (text = '你好 <&', voice = 'zh-CN-XiaoxiaoNeural', options = {}) => synthesize(text, voice, { socketConstructor: FakeSocket, ...options });
  return { run, get socket() { return socket; } };
}
function frame(path, body = '') { return Buffer.from(`Path:${path}\r\n\r\n${body}`); }
function audio(payload = Buffer.from([0xff, 0xf3, 0x64])) {
  const h = Buffer.from('Path:audio\r\nContent-Type:audio/mpeg\r\n');
  const length = Buffer.alloc(2); length.writeUInt16BE(h.length);
  return Buffer.concat([length, h, payload]);
}
function cleaned(socket) {
  assert.equal(socket.terminated, 1);
  for (const event of ['open', 'message', 'error', 'close', 'unexpected-response']) assert.equal(socket.listenerCount(event), 0, event);
}
test('success: migrated endpoint, safe SSML, MP3 and seconds, cleanup', async () => {
  const h = harness(), p = h.run();
  assert.match(h.socket.url, /^wss:\/\/api\.msedgeservices\.com\/tts\/cognitiveservices\/websocket\/v1\?Ocp-Apim-Subscription-Key=/);
  assert.equal(h.socket.options.handshakeTimeout, 10000);
  assert.equal(h.socket.options.maxPayload, 8 * 1024 * 1024);
  h.socket.emit('open');
  assert.equal(h.socket.sent.length, 2);
  assert.match(h.socket.sent[1], /你好 &lt;&amp;/);
  h.socket.emit('message', frame('audio.metadata', JSON.stringify({ Metadata: [{ Type: 'WordBoundary', Data: { Offset: 10000000, Duration: 2000000, text: { Text: '你好' } } }] })), false);
  h.socket.emit('message', audio(), true);
  h.socket.emit('message', frame('turn.end'), false);
  const r = await p;
  assert.equal(r.mime, 'audio/mpeg'); assert.equal(r.audio.length, 3);
  assert.deepEqual(r.boundaries, [{ offset: 1, duration: 0.2, text: '你好' }]);
  cleaned(h.socket);
});
for (const event of ['error', 'close', 'unexpected-response']) test(`opening ${event} rejects promptly and cleans`, async () => {
  const h = harness(), p = h.run();
  if (event === 'unexpected-response') {
    let resumed = false;
    h.socket.emit(event, {}, { statusCode: 403, resume() { resumed = true; } });
    assert.equal(resumed, true);
  } else h.socket.emit(event, event === 'error' ? new Error('connection failure') : 1006);
  await assert.rejects(p, e => e.status === 502 && (event !== 'unexpected-response' || /HTTP 403/.test(e.message)));
  cleaned(h.socket);
});
for (const opened of [false, true]) test(`absolute deadline ${opened ? 'after open' : 'while connecting'} terminates`, async () => {
  const h = harness(), p = h.run('你好', undefined, { timeoutMs: 15 });
  if (opened) h.socket.emit('open');
  assert.equal(h.socket.options.handshakeTimeout, 15);
  await assert.rejects(p, e => e.status === 504);
  cleaned(h.socket);
});
for (const [label, data, binary] of [
  ['short binary', Buffer.from([1]), true],
  ['bad length', Buffer.from([255, 255, 1]), true],
  ['missing text headers', Buffer.from('bad'), false],
  ['bad JSON', frame('audio.metadata', '{'), false],
  ['bad metadata', frame('audio.metadata', '{"Metadata":[{"Type":"WordBoundary","Data":{"Offset":-1}}]}'), false],
  ['oversized response', Buffer.alloc(8 * 1024 * 1024 + 1), true]
]) test(label, async () => {
  const h = harness(), p = h.run(); h.socket.emit('open'); h.socket.emit('message', data, binary);
  await assert.rejects(p, e => e.status === 502); cleaned(h.socket);
});
test('total response bound across individual valid frames', async () => {
  const h = harness(), p = h.run(); h.socket.emit('open');
  const b = audio(Buffer.alloc(1024 * 1024));
  for (let i = 0; i < 8; i++) h.socket.emit('message', b, true);
  await assert.rejects(p, e => e.status === 502); cleaned(h.socket);
});
test('turn.end without audio fails', async () => {
  const h = harness(), p = h.run(); h.socket.emit('message', frame('turn.end'), false);
  await assert.rejects(p, e => e.status === 502 && /未返回音频/.test(e.message)); cleaned(h.socket);
});
test('audio followed by premature close still fails', async () => {
  const h = harness(), p = h.run(); h.socket.emit('message', audio(), true); h.socket.emit('close');
  await assert.rejects(p, e => e.status === 502); cleaned(h.socket);
});
test('send and constructor exceptions reject and cleanup', async () => {
  const h = harness(), p = h.run(); h.socket.send = () => { throw new Error('send'); }; h.socket.emit('open');
  await assert.rejects(p, e => e.status === 502); cleaned(h.socket);
  await assert.rejects(synthesize('你好', undefined, { socketConstructor: class { constructor() { throw new Error('construct'); } } }), e => e.status === 502);
});
test('input validation rejects before opening socket', async () => {
  const h = harness();
  for (const text of ['', ' ', '\u0001']) await assert.rejects(h.run(text), e => e.status === 400);
  await assert.rejects(h.run('字'.repeat(5001)), e => e.status === 413);
  for (const voice of ["zh-CN-XiaoxiaoNeural' /><evil>", 'x', '']) await assert.rejects(h.run('你好', voice), e => e.status === 400);
  for (const timeoutMs of [0, -1, Infinity, NaN]) await assert.rejects(h.run('你好', undefined, { timeoutMs }), e => e.status === 400);
  assert.equal(h.socket, undefined);
});
test('module loads without ws installed and synthesize fails cleanly with 503', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { execFileSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-tts-nows-'));
  try {
    fs.copyFileSync(path.join(__dirname, '../../alongside-tts.js'), path.join(dir, 'alongside-tts.js'));
    const out = execFileSync(process.execPath, [
      '-e',
      "const { synthesize } = require('./alongside-tts.js'); synthesize('你好').then(() => process.exit(1), e => { console.log(e.status); });"
    ], { cwd: dir, encoding: 'utf8' });
    assert.equal(out.trim(), '503');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
