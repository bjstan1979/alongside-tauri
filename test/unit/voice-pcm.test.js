'use strict';
/* CI 可跑的语音纯函数单元组（TASK-33，C1 方案A 拆分）。
   只测 alongside-voice.js 的 wavToPcm16k：零原生依赖、零网络、毫秒级，
   经 test:unit（node --test test/unit/*.test.js）自动进入 npm test 本地链。
   深层 ASR/TTS（真转写/真合成/渲染端 E2E）保留在 docs/regression-voice-local.js，
   属手动 nightly，不进 CI（850MB 模型 + 微软 edge-tts 网络依赖，见 TASK-10 报告 C1）。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const voice = require('../../alongside-voice.js');

function wavBytes({ rate = 16000, channels = 1, seconds = 1.0, freq = 440, format = 1 } = {}) {
  const n = Math.floor(rate * seconds), data = Buffer.alloc(n * channels * 2);
  for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++)
    data.writeInt16LE(Math.floor(9000 * Math.sin(2 * Math.PI * freq * (i + c * 7) / rate)), (i * channels + c) * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(format, 20); h.writeUInt16LE(channels, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * channels * 2, 28); h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

test('wavToPcm16k: 8k 一秒重采样为 16k 16000 样本', () => {
  const up = voice.wavToPcm16k(wavBytes({ rate: 8000, seconds: 1 }));
  assert.equal(up.length, 16000);
});

test('wavToPcm16k: 48k 立体声一秒混单并降至 16k 16000 样本', () => {
  const down = voice.wavToPcm16k(wavBytes({ rate: 48000, channels: 2, seconds: 1 }));
  assert.equal(down.length, 16000);
});

test('wavToPcm16k: 拒绝非 PCM16（IEEE float）→ status 400', () => {
  assert.throws(() => voice.wavToPcm16k(wavBytes({ format: 3 })), e => e.status === 400);
});

test('wavToPcm16k: 拒绝非 WAV 垃圾字节 → status 400', () => {
  assert.throws(() => voice.wavToPcm16k(Buffer.from('not a wav at all..........')), e => e.status === 400);
});
