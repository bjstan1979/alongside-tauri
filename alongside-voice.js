'use strict';
/* alongside-voice: 桥接层语音播报模块（仅保留 TTS，已移除本地 ASR）。
   TTS = edge-websocket（alongside-tts.js；联网用微软优质中文神经音色，返回 mp3 + 词级边界） */
const { synthesize, DEFAULT_VOICE } = require('./alongside-tts.js');

const TTS_MAX_CHARS = 2000;

class VoiceError extends Error {
  constructor(status, message){ super(message); this.status = status; }
}

function installVoice({ route, readBody, json }){
  route('GET', '/api/voice/status', ({ res }) => json(res, 200, {
    tts: { engine: 'edge-websocket', default_voice: DEFAULT_VOICE },
  }));
  route('POST', '/api/voice/tts', async ({ req, res }) => {
    try {
      const body = JSON.parse(await readBody(req, 64 * 1024) || '{}');
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new VoiceError(400, '请求体必须是 JSON 对象');
      const text = String(body.text || '').trim();
      if(!text) throw new VoiceError(400, 'text 不能为空');
      if(text.length > TTS_MAX_CHARS) throw new VoiceError(413, '单次播报最长 ' + TTS_MAX_CHARS + ' 字');
      const voice = body.voice ? String(body.voice).slice(0, 64) : undefined;
      const r = await synthesize(text, voice);
      json(res, 200, { b64: r.audio.toString('base64'), mime: r.mime, boundaries: r.boundaries });
    } catch(e){
      if(e instanceof VoiceError) json(res, e.status, { error: e.message });
      else if(e && e.status) json(res, e.status, { error: e.message });
      else if(e instanceof SyntaxError) json(res, 400, { error: '请求体必须是 JSON 对象' });
      else throw e;
    }
  });
}

module.exports = { installVoice };
