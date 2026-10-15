/* voice-input: 气泡输入行的「按住说话」（push-to-talk，v1 半双工）。
   设计：
   - 采集：getUserMedia(单声道+回声消除+降噪) → AudioContext(16k) → AudioWorklet 累积
     Float32 帧。worklet 代码用 Blob URL 注册（无 CSP 限制，免新增静态文件与打包改动）。
   - 编码：停按时拼合 → Int16 PCM → 16k 单声道 WAV（44 字节头）。
   - 转写：POST /api/voice/stt（桥端 transcribe.cpp，Windows 上自动 Vulkan 后端）。
     模型未下载（409）时自动触发 /api/voice/model/download 并提示进度，完成后可重试。
   - 结果：展开态文本插入输入框；收缩态显示短暂预览并交给聊天发送管线自动发送。
   - 状态：#bMic[data-state=recording|busy]；最短 300ms 防误触；Esc 取消。
   - 桌面版麦克风权限由 electron/main.js 的 setPermissionRequestHandler 放行。 */
import { apiFetch } from './bridge.js';
import { bInput, showToast } from './dom.js';
import { t } from './i18n.js';
import { readoutAbort, readoutIsPaused, readoutPause, readoutResume } from './readout.js';

const WORKLET_SRC = `
class PcmCollector extends AudioWorkletProcessor {
  constructor(){ super(); this.chunks = []; this.tick = 0; }
  process(inputs, outputs){
    const ch = inputs[0] && inputs[0][0];
    if(ch && ch.length) this.chunks.push(new Float32Array(ch));
    /* 输出保持静默；每 ~21ms 批量回传一帧，避免每个 128 样本量子都 postMessage */
    if(++this.tick >= 40 && this.chunks.length){
      const total = this.chunks.reduce((n, c) => n + c.length, 0);
      const merged = new Float32Array(total);
      let off = 0; for(const c of this.chunks){ merged.set(c, off); off += c.length; }
      this.chunks = []; this.tick = 0;
      this.port.postMessage(merged, [merged.buffer]);
    }
    return true;
  }
}
registerProcessor('pcm-collector', PcmCollector);
`;

let externalBeginPress = null;
let externalEndPress = null;

const capture = {
  active: false, busy: false,
  keyboard: false,      // 本次采集是否由 Ctrl+M 发起（keyup 只响应键盘发起的录制）
  pressHeld: false,     // 按键/按住仍在进行（松开瞬间未完成启动时用 releasePending 补停）
  releasePending: false,// 松开时采集尚未开始：启动完成后立即补停转写
  stream: null, ctx: null, node: null, src: null,
  chunks: [], startedAt: 0, gen: 0,
};

function setMicState(st){
  const b = document.getElementById('bMic');
  const orb = document.getElementById('orb');
  if(b){ if(st) b.setAttribute('data-state', st); else b.removeAttribute('data-state'); }
  if(orb){ if(st) orb.setAttribute('data-voice-state', st); else orb.removeAttribute('data-voice-state'); }
}

function encodeWav(pcm, rate = 16000){
  const data = new DataView(new ArrayBuffer(pcm.length * 2));
  for(let i = 0; i < pcm.length; i++){
    const s = Math.max(-1, Math.min(1, pcm[i]));
    data.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
  }
  const header = new ArrayBuffer(44), h = new DataView(header);
  const str = (off, s) => { for(let i = 0; i < s.length; i++) h.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); h.setUint32(4, 36 + data.byteLength, true); str(8, 'WAVE');
  str(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
  h.setUint32(24, rate, true); h.setUint32(28, rate * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true);
  str(36, 'data'); h.setUint32(40, data.byteLength, true);
  return new Blob([header, data], { type: 'audio/wav' });
}

async function startCapture(){
  if(capture.active || capture.busy) return false;
  let stream;
  try{
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  }catch(e){
    showToast(e && e.name === 'NotAllowedError'
      ? t('麦克风权限被拒绝：请在系统或应用设置里允许后重试')
      : t('无法打开麦克风：') + (e.message || e.name));
    return false;
  }
  const gen = ++capture.gen;
  try{
    const ctx = new AudioContext({ sampleRate: 16000 });
    const blobURL = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
    await ctx.audioWorklet.addModule(blobURL);
    URL.revokeObjectURL(blobURL);
    const node = new AudioWorkletNode(ctx, 'pcm-collector');
    const src = ctx.createMediaStreamSource(stream);
    src.connect(node);
    node.connect(ctx.destination);   /* 静默输出仍需入图：不连 destination 处理器不会被拉取 */
    Object.assign(capture, { active: true, stream, ctx, node, src, chunks: [], startedAt: Date.now(), gen });
    capture.port = node.port;
    capture.port.onmessage = ev => { if(capture.gen === gen) capture.chunks.push(ev.data); };
    setMicState('recording');
    return true;
  }catch(e){
    stream.getTracks().forEach(tr => tr.stop());
    showToast(t('录音初始化失败：') + (e.message || e.name));
    return false;
  }
}

function stopCapture(){
  if(!capture.active) return null;
  capture.gen++;
  const rate = capture.ctx.sampleRate, frames = capture.chunks;
  const total = frames.reduce((n, f) => n + f.length, 0);
  const pcm = new Float32Array(total);
  let off = 0; for(const f of frames){ pcm.set(f, off); off += f.length; }
  try{ capture.src?.disconnect(); }catch{}
  try{ capture.node?.disconnect(); }catch{}
  const ctx = capture.ctx, stream = capture.stream;
  try{ ctx.close().catch(() => {}); }catch{}
  stream.getTracks().forEach(tr => tr.stop());
  Object.assign(capture, { active: false, stream: null, ctx: null, node: null, src: null, chunks: [], keyboard: false, pressHeld: false, releasePending: false });
  setMicState(null);
  return { pcm, rate, ms: Date.now() - capture.startedAt };
}

async function ensureModel(){
  const st = await apiFetch('/api/voice/status', { timeoutMs: 10000 });
  if(!st.ok) throw new Error('语音状态查询失败：HTTP ' + st.status);
  const data = await st.json();
  if(data.asr?.model?.present) return true;
  showToast(t('首次使用需要下载语音模型（约850MB，仅此一次），已开始后台下载…'));
  const dl = await apiFetch('/api/voice/model/download', { method: 'POST', timeoutMs: 15000 });
  /* 下载指令被拒（如非设备所有者收到 403）不能静默：不提示的话用户会看到
     「下载中」提示却永远等不到进度，每次按麦克风都重复同样的误导循环。 */
  if(!dl.ok){
    const d = await dl.json().catch(() => ({}));
    throw new Error(dl.status === 403
      ? t('语音模型需要设备所有者先下载一次：请让设备所有者登录后点一次麦克风。')
      : (d.error || ('下载启动失败：HTTP ' + dl.status)));
  }
  pollModelReady();
  throw Object.assign(new Error(t('语音模型正在下载，完成后点麦克风重试')), { silent: true });
}

function pollModelReady(){
  const timer = setInterval(async () => {
    try{
      const st = await apiFetch('/api/voice/status', { timeoutMs: 10000 });
      const d = await st.json();
      if(d.asr?.model?.present){ clearInterval(timer); showToast(t('语音模型就绪，现在可以按住说话了')); }
      else if(d.download?.error){ clearInterval(timer); showToast(t('语音模型下载失败：') + d.download.error); }
      else if(!d.download?.active && !d.asr?.model?.present) clearInterval(timer);
    }catch{ /* 状态轮询失败不提示，下一轮再看 */ }
  }, 4000);
  setTimeout(() => clearInterval(timer), 30 * 60 * 1000);
}

async function transcribe({ pcm, rate, ms }){
  if(ms < 300) throw new Error(t('按得太快了，按住麦克风说话，松开结束'));
  const wav = encodeWav(pcm, rate);
  await ensureModel();
  setMicState('busy');
  const res = await apiFetch('/api/voice/stt', {
    method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav, timeoutMs: 120000,
  });
  const data = await res.json().catch(() => ({}));
  if(!res.ok){
    if(res.status === 409){ pollModelReady(); throw Object.assign(new Error(data.error || t('语音模型尚未就绪')), { silent: true }); }
    throw new Error(data.error || '语音转写失败：HTTP ' + res.status);
  }
  return String(data.text || '').trim();
}

function showCollapsedPreview(text){
  const preview = document.getElementById('orbVoicePreview');
  if(!preview) return;
  preview.textContent = text;
  preview.hidden = false;
  clearTimeout(showCollapsedPreview.timer);
  showCollapsedPreview.timer = setTimeout(() => { preview.hidden = true; }, 5000);
}

function insertAtCursor(text){
  if(!text) return;
  const start = bInput.selectionStart ?? bInput.value.length;
  const end = bInput.selectionEnd ?? start;
  const before = bInput.value.slice(0, start), after = bInput.value.slice(end);
  const glue = before && !/\s$/.test(before) && !/[\s，。！？；、)]$/.test(before) ? ' ' : '';
  bInput.value = before + glue + text + after;
  const pos = (before + glue + text).length;
  bInput.setSelectionRange(pos, pos);
  bInput.focus();
  bInput.dispatchEvent(new Event('input', { bubbles: true }));
}

async function stopAndTranscribe(){
  const captured = stopCapture();
  if(!captured) return;
  const collapsed = document.getElementById('bubble')?.style.display === 'none';
  capture.busy = true;
  try{
    const text = await transcribe(captured);
    if(text && collapsed){
      showCollapsedPreview(text);
      document.dispatchEvent(new CustomEvent('alongside:voice-transcript', { detail: { text } }));
    } else if(text) insertAtCursor(text);
    else showToast(t('没有听清，再试一次？'));
  }catch(e){
    if(!e?.silent) showToast(e.message || String(e));
  }finally{
    capture.busy = false;
    setMicState(null);
  }
}

function cancelCapture(){
  if(capture.active){ stopCapture(); showToast(t('已取消本次语音')); }
}

export function beginVoicePress(){ externalBeginPress?.(); }
export function endVoicePress(){ externalEndPress?.(); }

export function bindVoiceInput(){
  const mic = document.getElementById('bMic');
  /* 按下麦克风的统一入口：鼠标 pointerdown 与 Ctrl+M 共用。
     启动是异步链（状态查询→getUserMedia→worklet 编译）：松开若发生在
     active 置位之前，先记 releasePending，启动完成后立即补停转写——
     否则录杋会在无人按键的情况下继续录，只能靠 Esc 或失焦救回。 */
  const beginMicPress = keyboard => {
    capture.pressHeld = true;
    capture.releasePending = false;
    if(keyboard !== undefined) capture.keyboard = keyboard;
    ensureModel().then(async ok => {
      if(!ok || capture.active || capture.busy) return;
      const started = await startCapture();
      if(started && capture.releasePending){ capture.releasePending = false; stopAndTranscribe(); }
    }).catch(err => { if(!err?.silent) showToast(err.message); });
  };
  externalBeginPress = () => beginMicPress(false);
  externalEndPress = () => {
    capture.pressHeld = false;
    if(capture.active) stopAndTranscribe();
    else capture.releasePending = true;
  };
  if(mic){
    mic.addEventListener('pointerdown', e => { e.preventDefault(); beginMicPress(false); });
    mic.addEventListener('pointerup', e => {
      e.preventDefault(); capture.pressHeld = false;
      if(capture.active) stopAndTranscribe();
      else capture.releasePending = true;   // 启动链未完成时松开：补停标记
    });
    mic.addEventListener('pointerleave', () => { capture.pressHeld = false; if(capture.active) cancelCapture(); });
  }
  /* Ctrl+M 全局按住说话：必须用捕获相位——输入框的 keydown 处理器会
     stopPropagation()（chat.js），气泡层以下的冒泡事件到不了 window；
     捕获相位在目标处理之前执行，不受其影响。IMe 组合中不抢；
     dialog 打开时不抢；按住期间失焦视同取消（等同拖出按钮） */
  window.addEventListener('keydown', e => {
    if(e.key === 'Escape' && capture.active){ cancelCapture(); return; }
    if(e.code === 'KeyM' && e.ctrlKey && !e.altKey && !e.shiftKey && !e.repeat && !e.isComposing && !document.querySelector('dialog[open]')){
      e.preventDefault();
      beginMicPress(true);
    }
  }, true);
  window.addEventListener('keyup', e => {
    if(e.code !== 'KeyM' || !capture.pressHeld) return;
    capture.pressHeld = false;
    /* 只响应键盘发起的录制：鼠标按住时在输入框打字松开 M 不能截断录音；
       先 Ctrl 后 M 的合法松键顺序不受影响（pressHeld 只看 KeyM 抬起）。 */
    if(!capture.keyboard) return;
    e.preventDefault();
    if(capture.active) stopAndTranscribe();
    else capture.releasePending = true;
  });
  window.addEventListener('blur', () => { capture.pressHeld = false; if(capture.active) cancelCapture(); });
  /* 朗读条：暂停/继续 + 停止（readout.js 同步条显隐与文案） */
  const rPause = document.getElementById('readoutPause'), rStop = document.getElementById('readoutStop');
  rPause?.addEventListener('click', () => { readoutIsPaused() ? readoutResume() : readoutPause(); });
  rStop?.addEventListener('click', () => readoutAbort());
}

/* 测试钩子：无头回归用。真实环境（Windows Electron）走真麦克风；
   无头容器实时 AudioContext 不推进（currentTime 冻结、设备输入不供样本），
   采集/播放的图拉取无法在本环境验证，由 Windows 桌面回归覆盖。 */
if(typeof window.__ALONGSIDE_TEST_HOOK__ === 'function') window.__ALONGSIDE_TEST_HOOK__({
  get voiceCaptureState(){ return { active: capture.active, busy: capture.busy }; },
  voiceInputEncodeWav: encodeWav,
  voiceInputInsertText: insertAtCursor,
});
