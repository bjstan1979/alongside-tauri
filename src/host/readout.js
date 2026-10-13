/* readout: AI 回复语音播报（v1 半双工）。
   设计：
   - 句级队列：流式 chunk 为累计全文（chat.js 约定），feed(fullText) 提取自上次已读
     之后的新增文本，按句读切分（。！？!?…；;\n）入队；无句读的超长从逗号处断句兜底。
   - 引擎：桥端 POST /api/voice/tts（edge-tts，返回 mp3 base64 + 词级时间戳）→
     WebAudio decodeAudioData 播放；桥端失败（离线/未安装）回退 speechSynthesis。
     走 buffer 而非 <audio>：为 Live2D 口型（词级时间戳 + AnalyserNode 振幅）预留。
   - 中断：abort() 立即清队、停当前源、取消在途合成。新发送（beginGenerating 之后）、
     停止生成、模型错误路径都会调用（chat.js / generation.js）。
   - 状态：#orb[data-speaking] 供 CSS 呼吸光效；回归可注入 window 钩子。
   - 开关：preference('voiceReadout')，关闭时 feed/end 是 no-op。 */
import { apiFetch } from './bridge.js';
import { orb, showToast } from './dom.js';
import { t } from './i18n.js';
import { preference } from './preferences.js';

const MAX_PENDING_CHARS = 1200;   // 队列积压上限：超出丢弃最旧未播句（防雪崩）
const LONG_CLAUSE_CHARS = 90;     // 无句读时的强制断句长度

const state = {
  queue: [],          // 待播文本
  spokenIdx: 0,       // 已 feed 的累计字符数
  buf: '',            // 未成句缓冲
  pumping: false,     // 播放循环进行中
  aborted: 0,         // 中断代次：使在途合成/播放失效
  ctx: null,          // AudioContext（惰性）
  source: null,       // 当前 AudioBufferSourceNode
  fallback: null,     // 当前 SpeechSynthesisUtterance
  paused: false,      // 用户暂停（朗读条 ⏸）
  pauseWaiters: [],   // 暂停期间等待恢复的 pump 循环
  prefetch: null,     // 单槽预取（下一句合成）：startPrefetch 写入，awaitPrefetch 消费
  warnedGen: -1,      // 每轮只弹一次播报失败提示
  inflight: null,     // 在途合成的 AbortController（abort 时连取消）
};

export function readoutEnabled(){ return preference('voiceReadout') === true; }

function setSpeaking(on){
  if(orb) orb.toggleAttribute('data-speaking', on);
  const bar = document.getElementById('readoutBar');
  if(bar){
    bar.hidden = !on;
    if(on) syncBar();
  }
  /* 注意：这里不重置 state.paused——暂停只能由 readoutResume/readoutAbort 解除。
     播放生命周期事件若清掉暂停态，暂停期间入队的句子会静默恢复播放。 */
}

/* 状态条文案/图标随暂停态切换；条不存在（旧页面）时静默跳过 */
function syncBar(){
  const bar = document.getElementById('readoutBar');
  if(!bar) return;
  const label = bar.querySelector('#readoutText'), btn = document.getElementById('readoutPause');
  if(label) label.textContent = state.paused ? t('已暂停朗读') : t('正在朗读');
  if(btn){
    btn.title = state.paused ? t('继续朗读') : t('暂停朗读');
    btn.setAttribute('aria-label', btn.title);
    btn.innerHTML = `<i class="ph ${state.paused ? 'ph-play' : 'ph-pause'}" aria-hidden="true"></i>`;
  }
}

export function readoutIsPaused(){ return state.paused; }

export function readoutPause(){
  /* 不再以 voiceReadout 开关为前置条件：暂停正在播的音频永远安全；
   开关关闭后残余队列仍会播完，此时 ⏸ 必须可用。 */
  state.paused = true;
  try{ state.ctx?.suspend(); }catch{}
  try{ speechSynthesis?.pause(); }catch{}
  syncBar();
}

export function readoutResume(){
  if(!state.paused) return;
  state.paused = false;
  try{ state.ctx?.resume(); }catch{}
  try{ speechSynthesis?.resume(); }catch{}
  const waiters = state.pauseWaiters.splice(0);
  for(const w of waiters) w();
  syncBar();
  pump();
}

function waitUnpaused(){
  if(!state.paused) return Promise.resolve();
  return new Promise(r => state.pauseWaiters.push(r));
}

/* 从播报文本中剥离代码块/行内码/链接/图片/强调符号；朗读只关心「话」。 */
function speakable(md){
  return md
    .replace(/```[\s\S]*?(?:```|$)/g, t => ' ' + (t.match(/^``` *(\S+)/)?.[1] || '') + ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|~~)/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\|/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/* 从 buf 头部取出一段完整文本（含句读），返回 null 表示还没有可播的完整句。 */
function takeSentence(){
  const m = state.buf.match(/^[^。！？!?…；;\n]*[。！？!?…；;\n]/);
  if(m && m[0].length <= LONG_CLAUSE_CHARS){ state.buf = state.buf.slice(m[0].length); return m[0]; }
  if(state.buf.length >= LONG_CLAUSE_CHARS){
    const cut = Math.max(
      state.buf.lastIndexOf('，', LONG_CLAUSE_CHARS),
      state.buf.lastIndexOf(',', LONG_CLAUSE_CHARS),
      state.buf.lastIndexOf('、', LONG_CLAUSE_CHARS));
    const at = (cut > 10 ? cut : LONG_CLAUSE_CHARS) + 1;
    const head = state.buf.slice(0, at); state.buf = state.buf.slice(at);
    return head;
  }
  return null;
}

/* chat.js 流式回调：chunk 为累计可见文本。关闭时也推进游标，中途打开不会重读全文。 */
export function readoutFeed(fullText){
  const text = String(fullText || '');
  if(text.length < state.spokenIdx){ state.spokenIdx = 0; state.buf = ''; }  // 工具回合替换了正文
  const fresh = text.slice(state.spokenIdx);
  state.spokenIdx = text.length;
  if(!readoutEnabled()){ state.buf = ''; return; }
  state.buf += fresh;
  for(;;){
    const s = takeSentence();
    if(!s) break;
    enqueue(s);
  }
}

/* 工具后的最终说明是新文本段，不能沿用工具前开场白的累计游标。 */
export function readoutReply(text){
  state.spokenIdx=0;state.buf='';
  readoutFeed(text);readoutEnd();
}

/* 一轮流式结束（成功路径）：把余下的半句读掉。 */
export function readoutEnd(){
  if(!readoutEnabled()) return;
  const tail = state.buf; state.buf = '';
  if(tail.trim()) enqueue(tail);
}

function enqueue(text){
  const clean = speakable(text);
  if(!clean) return;
  state.queue.push(clean);
  while(state.queue.length > 1 && state.queue.join('').length > MAX_PENDING_CHARS) state.queue.shift();
  pump();
}

async function synth(text, gen){
  const ctrl = new AbortController();
  state.inflight = ctrl;
  try{
    const res = await apiFetch('/api/voice/tts', {
      method: 'POST', body: JSON.stringify({ text }), timeoutMs: 45000, signal: ctrl.signal,
    });
    if(gen !== state.aborted) throw new Error('aborted');
    if(!res.ok){
      let msg = ''; try{ msg = (await res.json()).error || ''; }catch{}
      throw Object.assign(new Error(msg || 'TTS HTTP ' + res.status), { status: res.status });
    }
    const data = await res.json();
    const bytes = Uint8Array.from(atob(data.b64), c => c.charCodeAt(0));
    return { bytes, mime: data.mime || 'audio/mpeg', boundaries: data.boundaries || [] };
  } finally {
    if(state.inflight === ctrl) state.inflight = null;
  }
}

/* ---------- 句级合成预取：播放当前句的同时合成下一句，消除句间网络往返停顿 ----------
   停顿根因：串行「读完→请求→网络→合成→播放」，每句间夹一次 edge-tts 往返。
   用单槽预取（下一句文本 → bytes）：播放 start() 前把下下句派去合成。
   只预取下一句（限流礼貌）；文本超长时不预取（避免双请求 5MB 级响应挤压）。 */
const PREFETCH_MAX_CHARS = 300;
function prefetchKey(text){ return `${state.aborted}|${text}`; }

function peekNextText(){
  /* 队列消费模式不变：只看队头（当前句出队后下一句就是队头） */
  return state.queue[0] || null;
}

function startPrefetch(){
  if(state.paused) return;
  const next = peekNextText();
  if(!next || next.length > PREFETCH_MAX_CHARS) return;
  const key = prefetchKey(next);
  if(state.prefetch && state.prefetch.key === key) return;
  state.prefetch = { key, promise: synth(next, state.aborted).then(
    r => ({ ok: true, r }),
    e => ({ ok: false, error: e })) };
}

async function awaitPrefetch(text){
  const p = state.prefetch;
  state.prefetch = null;
  if(!p || p.key !== prefetchKey(text)) return null;   // 无匹配预取：走常规合成
  const out = await p.promise;
  if(!out.ok) throw out.error;
  return out.r;
}

function ensureCtx(){
  if(!state.ctx) state.ctx = new (window.AudioContext || window.webkitAudioContext)();
  /* 用户暂停挂起的 context 不能在这里被偷偷恢复（autoplay 解冻只服务非暂停场景） */
  if(state.ctx.state === 'suspended' && !state.paused) state.ctx.resume().catch(() => {});
  return state.ctx;
}

function playBuffer(bytes, gen){
  return new Promise((resolve, reject) => {
    const ctx = ensureCtx();
    ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      buf => {
        if(gen !== state.aborted) return resolve();
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        let done = false;
        const finish = ok => { if(done) return; done = true; clearTimeout(wd); if(state.source === src) state.source = null; ok ? resolve() : reject(new Error('播放停滞')); };
        src.onended = () => finish(true);
        state.source = src;
        /* 看门狗：context 被 autoplay 策略冻结时 onended 永不触发，
           挂死即转系统语音兑底；正常播放墙钟 ≈ duration + 余量。
           暂停挂起期间看门狗必须顺延（每秒重臂），否则墙钟必然误判停滞。 */
        let wd = null;
        /* 完整墙钟看门狗：正常播放墙钟 ≈ duration + 余量；
           暂停挂起期间不杀，转入 1s 巡检，恢复播放后重置完整墙钟（剩余时长粗粒度安全），
           而不是像旧实现那样恢复后下一秒轮询就直接 stop+finish 误杀正常播放 */
        const fullWatchdog = () => setTimeout(() => {
          if(ctx.state === 'suspended' && state.paused){ wd = arm(); return; }
          try{ src.stop(); }catch{}
          finish(false);
        }, Math.max(5000, buf.duration * 1000 + 3000));
        const arm = () => setTimeout(() => {
          if(ctx.state === 'suspended'){ wd = arm(); return; }
          wd = fullWatchdog();
        }, 1000);
        wd = fullWatchdog();
        if(!state.paused) ctx.resume().catch(() => {});
        src.start();
      },
      err => reject(Object.assign(new Error('音频解码失败'), { cause: err })));
  });
}

function playFallback(text, gen){
  return new Promise(resolve => {
    if(!('speechSynthesis' in window) || gen !== state.aborted) return resolve(false);
    const u = new SpeechSynthesisUtterance(text);
    const zh = speechSynthesis.getVoices().find(v => /^zh(-|_)/i.test(v.lang));
    if(zh) u.voice = zh;
    u.lang = 'zh-CN';
    /* 在 onend/onerror 落地，pump 才会等系统语音读完再进下一句——
       否则与后续 Web Audio 播放重叠出双声，且 spoke 恒真使失败提示不可达。
       兕底时钟只防个别引擎永不回调（挂死比早退更糟）；暂停期间由
       speechSynthesis.pause() 本身延迟 onend，与序列化语义一致。 */
    let done = false;
    const finish = ok => { if(done) return; done = true; clearTimeout(failsafe); if(state.fallback===u)state.fallback=null; resolve(ok); };
    const failsafe = setTimeout(()=>{finish(false);speechSynthesis.cancel();}, Math.max(8000, text.length * 120));
    u.onend = ()=>finish(true);
    u.onerror = ()=>finish(false);
    state.fallback = u;
    speechSynthesis.speak(u);
  });
}

async function pump(){
  if(state.pumping) return;
  state.pumping = true;
  setSpeaking(true);
  try{
    for(;;){
      /* 暂停闸门：每轮迭代先等恢复——暂停期间不取句、不合成、不播放，
         队列与网络都冻结（waitUnpaused 此前从未被调用，暂停形同虚设）。 */
      await waitUnpaused();
      if(state.paused) continue;   // resume 已由恢复路径 pump()，这里防同刻竞态
      const text = state.queue.shift();
      if(text === undefined) break;
      const gen = state.aborted;
      try{
        /* 先取上一轮播前预派的本句合成结果（命中则零等待），
           再在播放前把下一句派去合成——网络往返被播放时间吸收 */
        const r = (await awaitPrefetch(text)) || await synth(text, gen);
        startPrefetch();
        await playBuffer(r.bytes, gen);
      }catch(e){
        if(gen !== state.aborted) break;             // 已被中断：整个循环废弃
        const spoke = await playFallback(text, gen); // 桥端不可用：离线兜底
        /* 两路都出不了声时给可见反馈，不再静默吞错 */
        if(!spoke && gen === state.aborted && state.warnedGen !== state.aborted){
          state.warnedGen = state.aborted;
          showToast(t('语音播报失败：') + (e?.message || ''));
        }
      }
    }
  } finally {
    state.pumping = false;
    if(!state.queue.length) setSpeaking(false);
    else pump();                                     // 中断间隙又入队的情况
  }
}

/* 立即安静：清队、停播、作废在途合成、解除暂停态。 */
export function readoutAbort(){
  state.aborted++;
  state.queue = []; state.buf = ''; state.spokenIdx = 0; state.paused = false;
  const waiters = state.pauseWaiters.splice(0);
  for(const w of waiters) w();
  try{ state.source?.stop(); }catch{}
  state.source = null;
  try{ state.inflight?.abort(); }catch{}   // 在途合成一并取消，旧 pump 立即退出
  try{ state.ctx?.resume(); }catch{}   // 暂停中被中止时，恢复 context 供下一轮使用
  if('speechSynthesis' in window) speechSynthesis.cancel();
  setSpeaking(false);
}

/* 会话切换等场景：静默丢尾（不清播放在途的已读内容也可以，但半双工下直接停更直觉） */
export function readoutReset(){
  readoutAbort();
}

if(typeof window.__ALONGSIDE_TEST_HOOK__ === 'function') window.__ALONGSIDE_TEST_HOOK__({
  get readoutState(){ return state; },
  readoutFeed, readoutEnd, readoutAbort, readoutPause, readoutResume,
});
