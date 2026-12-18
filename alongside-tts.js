'use strict';
/* Microsoft's public Edge read-aloud endpoint migrated in October 2026.
   Own the socket lifecycle: an HTTP rejection must not become a 30s hang. */
const { createHash, randomBytes } = require('crypto');
let cachedWebSocket = null;
function loadWebSocket() {
  if (!cachedWebSocket) {
    try { cachedWebSocket = require('ws'); }
    catch { throw failure(503, 'TTS 运行依赖（ws）未安装'); }
  }
  return cachedWebSocket;
}
const TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'; // public Edge client token, not a user credential
const VERSION = '143.0.3650.75';
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_BOUNDARIES = 20000;
const DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural';
const id = () => randomBytes(16).toString('hex');
const escapeXML = value => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
function failure(status, message) { return Object.assign(new Error(message), { status }); }
function gec() {
  const seconds = Math.floor(Date.now() / 1000) + 11644473600;
  const ticks = BigInt(seconds - seconds % 300) * 10000000n;
  return createHash('sha256').update(`${ticks}${TOKEN}`, 'ascii').digest('hex').toUpperCase();
}
function headers(buffer) {
  const result = {};
  for (const line of buffer.toString('utf8').split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) result[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  }
  return result;
}
async function synthesize(text, voice = DEFAULT_VOICE, { timeoutMs = 30000, socketConstructor } = {}) {
  if (typeof text !== 'string' || !text.trim()) throw failure(400, 'text 不能为空');
  if (text.length > 5000) throw failure(413, '单次播报最长 5000 字');
  // Short Microsoft voice identifiers only; callers cannot inject SSML markup.
  if (typeof voice !== 'string' || !/^[a-z]{2,3}-[A-Z]{2}-[A-Za-z][A-Za-z0-9-]{0,48}Neural$/.test(voice)) throw failure(400, '语音名称无效');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw failure(400, 'TTS 超时设置无效');
  timeoutMs = Math.min(timeoutMs, 30000);
  text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
  if (!text.trim()) throw failure(400, 'text 不能为空');
  const SocketCtor = socketConstructor || loadWebSocket();
  const url = `wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key=${TOKEN}&Sec-MS-GEC=${gec()}&Sec-MS-GEC-Version=1-${VERSION}&ConnectionId=${id()}`;
  return new Promise((resolve, reject) => {
    let socket, timer, settled = false, receivedBytes = 0;
    const audio = [], boundaries = [];
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket) {
        for (const [event, listener] of Object.entries(listeners)) socket.removeListener(event, listener);
        // terminate() on CONNECTING emits an asynchronous error; consume only
        // teardown events, removing these guards on the eventual close.
        if (socket.readyState !== (SocketCtor.CLOSED ?? 3)) {
          const ignoreError = () => {};
          const release = () => socket.removeListener('error', ignoreError);
          socket.on('error', ignoreError);
          socket.once('close', release);
          try { socket.terminate(); } catch {
            socket.removeListener('error', ignoreError);
            socket.removeListener('close', release);
          }
        }
      }
      if (error) reject(error);
      else if (!audio.length) reject(failure(502, 'TTS 上游未返回音频'));
      else resolve({ audio: Buffer.concat(audio), mime: 'audio/mpeg', boundaries });
    };
    const listeners = {
      open() {
        try {
          const timestamp = new Date().toUTCString();
          socket.send(`X-Timestamp:${timestamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${JSON.stringify({ context: { synthesis: { audio: { metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'true' }, outputFormat: 'audio-24khz-48kbitrate-mono-mp3' } } } })}\r\n`);
          const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${escapeXML(voice)}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${escapeXML(text)}</prosody></voice></speak>`;
          socket.send(`X-RequestId:${id()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${timestamp}Z\r\nPath:ssml\r\n\r\n${ssml}`);
        } catch { finish(failure(502, 'TTS 上游发送失败')); }
      },
      error(error) { finish(failure(502, /timed out/i.test(error.message || '') ? 'TTS 上游连接超时' : 'TTS 上游连接失败')); },
      'unexpected-response'(_request, response) {
        response.resume();
        finish(failure(502, `TTS 上游拒绝连接 (HTTP ${response.statusCode})`));
      },
      close() { finish(failure(502, 'TTS 上游提前关闭连接')); },
      message(data, isBinary) {
        if (settled) return;
        try {
          const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
          receivedBytes += buffer.length;
          if (receivedBytes > MAX_BYTES) throw new Error('response too large');
          let h, payload;
          if (isBinary) {
            if (buffer.length < 2) throw new Error('missing binary header');
            const length = buffer.readUInt16BE(0);
            if (length > buffer.length - 2) throw new Error('invalid binary header');
            h = headers(buffer.subarray(2, length + 2));
            payload = buffer.subarray(length + 2);
            if (h.path !== 'audio') throw new Error('unexpected binary path');
            // Microsoft may send an empty final audio frame with no content type.
            if (!payload.length) return;
            if (h['content-type'] !== 'audio/mpeg') throw new Error('unexpected audio format');
            audio.push(payload);
          } else {
            const split = buffer.indexOf('\r\n\r\n');
            if (split < 0) throw new Error('missing text header');
            h = headers(buffer.subarray(0, split));
            payload = buffer.subarray(split + 4);
            if (h.path === 'turn.end') { finish(); return; }
            if (h.path === 'turn.start' || h.path === 'response') return;
            if (h.path !== 'audio.metadata') throw new Error('unexpected text path');
            const metadata = JSON.parse(payload.toString('utf8')).Metadata;
            if (!Array.isArray(metadata)) throw new Error('invalid metadata');
            for (const item of metadata) {
              if (item.Type === 'SessionEnd' || item.Type === 'SentenceBoundary') continue;
              if (item.Type !== 'WordBoundary') throw new Error('unknown metadata');
              const d = item.Data;
              if (!d || !Number.isFinite(d.Offset) || d.Offset < 0 || !Number.isFinite(d.Duration) || d.Duration < 0 || typeof d.text?.Text !== 'string') throw new Error('invalid boundary');
              if (boundaries.length >= MAX_BOUNDARIES) throw new Error('too many boundaries');
              boundaries.push({ offset: d.Offset / 1e7, duration: d.Duration / 1e7, text: d.text.Text });
            }
          }
        } catch { finish(failure(502, 'TTS 上游响应无效或超过限制')); }
      }
    };
    timer = setTimeout(() => finish(failure(504, 'TTS 合成超时')), timeoutMs);
    try {
      socket = new SocketCtor(url, {
        handshakeTimeout: Math.min(10000, timeoutMs), maxPayload: MAX_BYTES,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
          'Accept-Encoding': 'gzip, deflate, br, zstd', 'Accept-Language': 'en-US,en;q=0.9',
          Pragma: 'no-cache', 'Cache-Control': 'no-cache',
          Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
          Cookie: `muid=${id().toUpperCase()};`
        }
      });
      for (const [event, listener] of Object.entries(listeners)) socket.on(event, listener);
    } catch { finish(failure(502, 'TTS 上游连接失败')); }
  });
}
module.exports = { synthesize, DEFAULT_VOICE };
