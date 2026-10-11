/* 本地语音网关（阶段0，全链路半双工）：
   ASR = transcribe.cpp（qwen3-asr-0.6b GGUF；后端 auto → Windows 上自动选 Vulkan）
   TTS = edge-tts-universal（微软 Edge 神经语音，mp3 + 词级时间戳，时间戳为后续口型同步预留）
   设计要点：
   - 引擎惰性加载：首次请求才 import('transcribe-cpp')，空闲 5 分钟自动 dispose 释放内存
     （qwen3 Q8_0 常驻约 850MB；spike 实测 Windows Vulkan 215ms/11s 音频，RTF≈0.02）
   - 模型文件放 DATA/voice-models/（不进安装包），首用经 /api/voice/model/download 下载（仅设备所有者），
     写 .part 原子改名，校验 GGUF 魔数、最小体积与可选 SHA-256；URL 可用 ALONGSIDE_VOICE_MODEL_URL 覆盖
   - STT 入口收 16k 单声道 WAV（PCM16）；非 16k 采样率线性重采样；立体声混为单声道
   - TTS 返回 {b64, mime, boundaries}；boundaries 单位秒（源数据 100ns 单位 ÷1e7）
   - 全部端点位于 /api 前缀下，鉴权由 bridge 入口统一解 USER 后显式传入
   - qwen3 族流式在 transcribe.cpp 未实现（status 2）→ 本阶段批式；Vulkan 批速足以
     支撑后续「增量重转写」伪流式，接口形态（pcmFloat32 → text）不变 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MODEL_DIRNAME = 'voice-models';
/* ALONGSIDE_VOICE_MODEL_FILE：模型文件覆盖（如复用 Handy 已下载的
   Qwen3-ASR-1.7B-Q5_K_M.gguf——transcribe-cpp 同一 arch 可直接加载）。
   覆盖后若未同时给 ALONGSIDE_VOICE_MODEL_URL，则下载端点禁用（fail-closed，
   防止把 0.6B 的 URL 下载到 1.7B 的文件名下），但文件已存在可直接用。 */
const MODEL_FILE_DEFAULT = 'qwen3-asr-0.6b-q8_0.gguf';
const MODEL_FILE = process.env.ALONGSIDE_VOICE_MODEL_FILE || MODEL_FILE_DEFAULT;
const MODEL_CUSTOM = MODEL_FILE !== MODEL_FILE_DEFAULT;
/* ALONGSIDE_VOICE_MODEL_DIR：模型目录覆盖（多实例共享一份模型，回归测试免拷 850MB） */
function modelDirFor(root){ return process.env.ALONGSIDE_VOICE_MODEL_DIR || path.join(root, MODEL_DIRNAME); }
function modelPathFor(root){ return path.join(modelDirFor(root), MODEL_FILE); }
const MODEL_MIN_BYTES = MODEL_CUSTOM ? 1024 * 1024 : 500 * 1024 * 1024;   // 完整性下限：默认 0.6B Q8_0 实际 ~850MB；自定义 GGUF 可能合法地小于 500MB，只拦明显截断（>1MB）
const MODEL_URL_DEFAULT = 'https://hf-mirror.com/memoravox/Qwen3-ASR-0.6B-gguf/resolve/main/' + MODEL_FILE_DEFAULT;
/* H9：下载总超时与无进展看门狗（env 可配，便于测试）；
   期望 SHA-256 为可选项（设置 ALONGSIDE_VOICE_MODEL_SHA256 才启用校验）——
   哈希口径（钉死 vs 两段式）待产品定稿，见 TASK-10 报告开放问题 14 */
const DL_TIMEOUT_MS = Number(process.env.ALONGSIDE_VOICE_DL_TIMEOUT_MS) || 10 * 60 * 1000;   // 总超时
const DL_STALL_MS = Number(process.env.ALONGSIDE_VOICE_DL_STALL_MS) || 60 * 1000;            // 无进展中止
const modelFamily = () => {
  const m = /([0-9.]+b)/i.exec(MODEL_FILE);   // 只跑一次：同一正则对同一字符串跑两遍是纯浪费
  return 'qwen3-asr' + (m?.[1] ? `-${m[1].toLowerCase()}` : '');
};
const ASR_IDLE_MS = 5 * 60 * 1000;                  // 空闲 5 分钟卸载模型
const TTS_TIMEOUT_MS = 30 * 1000;
const TTS_MAX_CHARS = 5000;
const STT_MAX_BYTES = 25 * 1024 * 1024;             // ≈13 分钟 16k mono PCM16
const DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural';

class VoiceError extends Error {
  constructor(status, msg){ super(msg); this.status = status; }
}

/* ---------- ASR：transcribe.cpp 惰性加载与空闲卸载 ---------- */
let asrModel = null, asrLoading = null, asrLastUsed = 0, asrBackend = '', asrBusy = 0;

async function getASR(modelPath){
  if(asrModel){ asrLastUsed = Date.now(); return asrModel; }
  if(!fs.existsSync(modelPath)) throw new VoiceError(409, '语音模型尚未下载，请先调用 POST /api/voice/model/download');
  if(asrLoading) return asrLoading;
  asrLoading = (async () => {
    let mod;
    try { mod = await import('transcribe-cpp'); }
    catch(e){ throw new VoiceError(501, '服务端未安装 transcribe.cpp 语音组件（npm i transcribe-cpp）：' + e.message); }
    const m = await mod.TranscribeModel.load(modelPath, { backend: 'auto' });
    asrBackend = (m.backend && m.backend.kind) || 'auto';
    asrModel = m; asrLastUsed = Date.now();
    return m;
  })();
  try { return await asrLoading; }
  finally { asrLoading = null; }
}
const asrUnloadTimer = setInterval(() => {
  if(asrModel && !asrBusy && Date.now() - asrLastUsed > ASR_IDLE_MS){
    try { asrModel.dispose(); } catch(e){}
    asrModel = null; asrBackend = '';
  }
}, 60 * 1000);
if(asrUnloadTimer.unref) asrUnloadTimer.unref();

/* WAV → Float32 16k mono。只认 PCM16（渲染端统一产 16k mono PCM16，此为约定格式；
   其他采样率线性重采样兜底，立体声混单声道，其余格式明确报错而非静默乱码）。 */
function wavToPcm16k(buf){
  if(buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE')
    throw new VoiceError(400, '音频必须是 RIFF/WAV');
  let fmt = null, data = null;
  let off = 12;
  while(off + 8 <= buf.length){
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if(id === 'fmt ') fmt = { tag: buf.readUInt16LE(off + 8), ch: buf.readUInt16LE(off + 10), rate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    else if(id === 'data'){ data = buf.subarray(off + 8, Math.min(off + 8 + size, buf.length)); }
    off += 8 + size + (size % 2);
    if(fmt && data) break;
  }
  if(!fmt || !data) throw new VoiceError(400, 'WAV 缺少 fmt/data 块');
  if(fmt.tag !== 1 || fmt.bits !== 16) throw new VoiceError(400, '仅支持 PCM16 WAV（收到 format=' + fmt.tag + ' bits=' + fmt.bits + '）');
  const frames = Math.floor(data.length / (2 * fmt.ch));
  let mono = new Float32Array(frames);
  for(let i = 0; i < frames; i++){
    let s = 0;
    for(let c = 0; c < fmt.ch; c++) s += data.readInt16LE((i * fmt.ch + c) * 2);
    mono[i] = s / fmt.ch / 32768;
  }
  if(fmt.rate === 16000) return mono;
  const outLen = Math.floor(frames * 16000 / fmt.rate);
  const out = new Float32Array(outLen);
  const step = frames / outLen;
  for(let i = 0; i < outLen; i++){
    const x = i * step, i0 = Math.floor(x), i1 = Math.min(i0 + 1, frames - 1);
    out[i] = mono[i0] + (mono[i1] - mono[i0]) * (x - i0);
  }
  return out;
}

async function transcribeWav(modelPath, buf){
  const pcm = wavToPcm16k(buf);
  if(pcm.length < 1600) throw new VoiceError(400, '录音太短（<0.1 秒）');
  const model = await getASR(modelPath);
  const t0 = Date.now();
  let r;
  asrBusy++;
  try { r = await model.transcribe(pcm, {}); }
  catch(e){ throw new VoiceError(500, '转写失败：' + (e.message || e)); }
  finally { asrBusy--; asrLastUsed = Date.now(); }
  return { text: String(r.text || '').trim(), language: r.language || '', ms: Date.now() - t0 };
}

/* ---------- TTS：edge-tts-universal ---------- */
let ttsMod = null;
async function getTTS(){
  if(!ttsMod){
    try { ttsMod = await import('edge-tts-universal'); }
    catch(e){ throw new VoiceError(501, '服务端未安装 edge-tts-universal 组件：' + e.message); }
  }
  return ttsMod;
}
async function synthesize(text, voice){
  const { EdgeTTS } = await getTTS();
  const run = (async () => {
    const t = new EdgeTTS(text, voice || DEFAULT_VOICE);
    const r = await t.synthesize();
    const audio = Buffer.from(await r.audio.arrayBuffer());
    /* 词级时间戳：100ns 单位 → 秒，供后续 Live2D 口型与逐词高亮复用 */
    const boundaries = (r.subtitle || []).map(b => ({ offset: (b.offset || 0) / 1e7, duration: (b.duration || 0) / 1e7, text: b.text || '' }));
    return { mime: 'audio/mpeg', audio, boundaries };
  })();
  let timer;
  run.catch(() => {}); // timeout may win while synthesis rejects later
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new VoiceError(504, 'TTS 合成超时')), TTS_TIMEOUT_MS); });
  try { return await Promise.race([run, timeout]); } finally { clearTimeout(timer); }
}

/* ---------- 模型下载任务（单飞，进度经 status 轮询） ---------- */
const dl = { active: false, received: 0, total: 0, error: null, done: false };
function startDownload(modelPath){
  if(fs.existsSync(modelPath) && fs.statSync(modelPath).size >= MODEL_MIN_BYTES){ dl.done = true; return; }
  if(dl.active) return;
  dl.active = true; dl.error = null; dl.received = 0; dl.total = 0;
  const tmp = modelPath + '.part';
  (async () => {
    let res = null, out = null, reader = null, overall = null, stall = null;
    /* H9：总超时 + 无进展看门狗都走同一 AbortController，中止 fetch 与读循环；
       abort 带上 VoiceError 作为 reason，使 fetch/read 的 rejection 直接携带用户可读信息 */
    const ac = new AbortController();
    const armStall = () => {
      clearTimeout(stall);
      stall = setTimeout(() => ac.abort(new VoiceError(504, '模型下载停滞（' + Math.round(DL_STALL_MS / 1000) + ' 秒无数据，已中止）')), DL_STALL_MS);
    };
    try {
      fs.mkdirSync(path.dirname(modelPath), { recursive: true });
      overall = setTimeout(() => ac.abort(new VoiceError(504, '模型下载总超时（' + Math.round(DL_TIMEOUT_MS / 60000) + ' 分钟，已中止）')), DL_TIMEOUT_MS);
      armStall();
      try { res = await fetch(process.env.ALONGSIDE_VOICE_MODEL_URL || MODEL_URL_DEFAULT, { signal: ac.signal }); }
      catch(e){ if(e instanceof VoiceError) throw e; throw new VoiceError(502, '模型下载连接失败：' + (e.message || e)); }
      if(!res.ok || !res.body) throw new VoiceError(502, '模型下载源返回 HTTP ' + res.status);
      dl.total = Number(res.headers.get('content-length') || 0);
      out = fs.createWriteStream(tmp);
      /* H6：写流全程监听 error（磁盘满 ENOSPC 等）→ reject，与 drain/out.end 竞速，
         不再无监听崩溃或悬挂 await drain（dl.active 永真） */
      const outFailed = new Promise((_, rej) => out.once('error', rej));
      outFailed.catch(() => {});   // 竞速已结算后再出错时避免 unhandledRejection
      const aborted = new Promise((_, rej) => ac.signal.addEventListener('abort', () => rej(ac.signal.reason || new VoiceError(504, '模型下载已中止')), { once: true }));
      aborted.catch(() => {});
      reader = res.body.getReader();
      for(;;){
        const { done, value } = await Promise.race([reader.read(), outFailed, aborted]);
        if(done) break;
        if(!out.write(Buffer.from(value))) await Promise.race([new Promise(r => out.once('drain', r)), outFailed, aborted]);
        dl.received += value.length;
        armStall();   // 有进展，重置无进展看门狗
      }
      clearTimeout(stall);
      /* 注意：out.end 的回调出错时会以 error 为实参被调，必须显式转 reject，
         否则 Promise 被以错误值 resolve，掩盖真实写错误（实测 EACCES 会被后续 openSync 的 ENOENT 遮盖） */
      await Promise.race([new Promise((resolve, reject) => out.end(e => e ? reject(e) : resolve())), outFailed, aborted]);
      const fd = fs.openSync(tmp, 'r'); const magic = Buffer.alloc(4);
      fs.readSync(fd, magic, 0, 4, 0); fs.closeSync(fd);
      if(magic.toString('ascii') !== 'GGUF') throw new VoiceError(502, '下载内容不是 GGUF 模型（源被劫持或限流页）');
      /* H9：可选 SHA-256 完整性校验（env 提供期望值才启用；截断/投毒均会被哈希拦住） */
      const expected = (process.env.ALONGSIDE_VOICE_MODEL_SHA256 || '').trim().toLowerCase();
      if(expected){
        const hash = crypto.createHash('sha256');
        await new Promise((resolve, reject) => {
          const rs = fs.createReadStream(tmp);
          rs.on('data', c => hash.update(c)); rs.on('end', resolve); rs.on('error', reject);
        });
        const actual = hash.digest('hex');
        if(actual !== expected) throw new VoiceError(502, '模型文件 SHA-256 校验不匹配（期望 ' + expected.slice(0, 12) + '…，实际 ' + actual.slice(0, 12) + '…），已丢弃下载');
      }
      if(fs.statSync(tmp).size < MODEL_MIN_BYTES) throw new VoiceError(502, '模型文件不完整');
      fs.renameSync(tmp, modelPath);
      dl.done = true;
    } catch(e){
      dl.error = e.message || String(e);
      /* H9：失败清理 .part 半成品；释放网络流与写流（abort 后不再占连接/句柄） */
      try { fs.rmSync(tmp, { force: true }); } catch(_){}
      try { if(reader) reader.cancel().catch(() => {}); } catch(_){}
      try { if(out) out.destroy(); } catch(_){}
    }
    finally { clearTimeout(overall); clearTimeout(stall); dl.active = false; }
  })();
}

/* ---------- 原始请求体（STT 二进制上传；bridge readBody 仅收 JSON） ---------- */
function readRawBody(req, limit){
  return new Promise((resolve, reject) => {
    const chunks = []; let bytes = 0, settled = false;
    req.on('data', c => {
      if(settled) return;
      bytes += c.length;
      if(bytes > limit){ settled = true; reject(new VoiceError(413, '音频超过 ' + Math.round(limit / 1024 / 1024) + 'MB 上限')); return; }
      chunks.push(c);
    });
    req.on('end', () => { if(!settled){ settled = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', err => { if(!settled){ settled = true; reject(err); } });
  });
}

function installVoice({ route, readBody, json, root }){
  const modelPath = modelPathFor(root);
  const modelStatus = () => {
    let present = false, size = 0;
    try { if(fs.existsSync(modelPath)){ size = fs.statSync(modelPath).size; present = size >= MODEL_MIN_BYTES; } } catch(e){}
    return { file: MODEL_FILE, present, size, complete: present, dir: path.dirname(modelPath) };
  };
  route('GET', '/api/voice/status', ({ res }) => json(res, 200, {
    asr: { engine: 'transcribe.cpp', family: modelFamily(), loaded: !!asrModel, backend: asrBackend, model: modelStatus(), streaming: false },
    tts: { engine: 'edge-tts-universal', default_voice: DEFAULT_VOICE },
    download: { active: dl.active, received: dl.received, total: dl.total, error: dl.error, done: dl.done, available: !MODEL_CUSTOM || !!process.env.ALONGSIDE_VOICE_MODEL_URL },
  }));
  route('POST', '/api/voice/model/download', ({ res, USER }) => {
    /* M8：与 alongside-skills.js 的 admin 门同口径——下载会向设备所有者磁盘写数百 MB，仅限 owner */
    if(USER !== 'owner') return json(res, 403, { error: '语音模型下载仅向设备所有者开放。' });
    /* 自定义模型文件未配下载源时 fail-closed：文件已在则直接成功，否则拒绝 */
    if(MODEL_CUSTOM && !process.env.ALONGSIDE_VOICE_MODEL_URL){
      if(fs.existsSync(modelPath) && fs.statSync(modelPath).size >= MODEL_MIN_BYTES){
        json(res, 200, { started: false, done: true, download: { active: false, error: null } });
      } else {
        json(res, 409, { error: '自定义模型需同时设置 ALONGSIDE_VOICE_MODEL_URL 才能自动下载；或直接放置已下载的模型文件' });
      }
      return;
    }
    startDownload(modelPath);
    json(res, dl.done ? 200 : 202, { started: !dl.done, done: dl.done, download: { active: dl.active, received: dl.received, total: dl.total, error: dl.error } });
  });
  route('POST', '/api/voice/stt', async ({ req, res }) => {
    try {
      const buf = await readRawBody(req, STT_MAX_BYTES);
      if(!buf.length) throw new VoiceError(400, '请求体为空，应为 WAV 音频字节');
      const r = await transcribeWav(modelPath, buf);
      json(res, 200, r);
    } catch(e){
      if(e instanceof VoiceError) json(res, e.status, { error: e.message });
      else if(e && e.status) json(res, e.status, { error: e.message });
      else throw e;
    }
  });
  route('POST', '/api/voice/tts', async ({ req, res }) => {
    try {
      const body = JSON.parse(await readBody(req, 64 * 1024) || '{}');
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

module.exports = { installVoice, wavToPcm16k, modelPathFor };
