// voice: 命令工具（如 mmx TTS）生成的合成语音在对话与执行记录中的播放控件。
// 设计：单声道策略（同时只播一个）；每条音频一行 [▶ 播放/⏸ 暂停] 文件名 · 时长；
// 字节经 /api/skills/command-audio 按运行登记鉴权下发，浏览器 <audio> 原生解码。
import { BRIDGE_URL, bridgeToken } from './bridge.js';
import { el } from './dom.js';
import { t } from './i18n.js';

let playing = null;   // 当前在播的 { clip }（OCR：原 button 字段无人消费，删）

/* OCR：面板重绘（drawVoice/loadCommandLibrary/renderHistory 等先 replaceChildren）
   会让在播的 Audio 变孤儿——声音继续但控件已不在 DOM，用户无从暂停。
   renderVoiceList 是所有重绘路径的必经点，入口先清理游离实例。 */
export function stopDetachedVoice(){
  if(playing && !playing.clip.isConnected){ try{ playing.clip.pause(); }catch{} playing = null; }
}

function fmtDuration(sec){
  if(!Number.isFinite(sec) || sec < 0) return '';
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return m + ':' + String(s).padStart(2, '0');
}

/* 在 container 里渲染音频播放列表。
   audio: [{name,size}]（运行登记的产物）；runId/noteUid 用于构造鉴权播放地址。 */
export function renderVoiceList(container, clips, runId, noteUid){
  stopDetachedVoice();
  if(!Array.isArray(clips) || !clips.length || !runId || !noteUid) return;
  const list = el('div', 'voice-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', t('合成语音'));
  for(const f of clips){
    /* OCR：重命名内层变量，不再遮蔽同名形参 */
    const clip = new Audio(BRIDGE_URL + '/api/skills/command-audio?' + new URLSearchParams({
      token: bridgeToken(), note_uid: noteUid, id: runId, name: f.name,
    }));
    clip.preload = 'metadata';
    clip.className = 'voice-audio'; clip.hidden = true;   // 入 DOM 便于测试与无障碍树追踪，不占版面
    const row = el('div', 'voice-item');
    const btn = el('button', 'voice-btn');
    btn.type = 'button';
    const label = el('span', 'voice-name', f.name);
    const dur = el('span', 'voice-dur', f.size ? Math.round(f.size / 1024) + ' KB' : '');
    const setState = playing_ => {
      btn.textContent = playing_ ? '⏸ ' + t('暂停') : '▶ ' + t('播放');
      btn.setAttribute('aria-label', (playing_ ? t('暂停') : t('播放')) + ' ' + f.name);
      row.classList.toggle('playing', playing_);
    };
    setState(false);
    btn.addEventListener('click', () => {
      if(clip.paused){
        /* OCR：同步占位 playing——旧实现只在 play() resolve 后赋值，A 曲 play()
           pending 期间点 B 不触发 mono-policy 暂停，双声道齐鸣 */
        if(playing && playing.clip !== clip){ try{ playing.clip.pause(); }catch{} }
        playing = { clip };
        setState(true);
        /* OCR：play() 被浏览器策略拒绝时只回退本行 UI；playing 占位立即让位，
           避免残留幽灵占位阻塞下一曲的 mono-policy 暂停 */
        clip.play().catch(() => { if(playing?.clip === clip) playing = null; setState(false); });
        /* Chromium's headless audio clock can remain at zero for a short WAV even
           while playback is active. Keep the browser-native state authoritative;
           a later timeupdate/ended event will update the row normally. */
      }else{
        clip.pause(); setState(false);
        if(playing?.clip === clip) playing = null;
      }
    });
    clip.addEventListener('loadedmetadata', () => { const d = fmtDuration(clip.duration); if(d) dur.textContent = d; });
    /* OCR：补 pause 监听——mono-policy 切歌、重绘清理都会程序化 pause，
       旧实现只有用户点本行按钮才回 UI，其余路径行永远停在 ⏸ 态 */
    clip.addEventListener('pause', () => { if(clip.ended) return; setState(false); if(playing?.clip === clip) playing = null; });
    clip.addEventListener('ended', () => { setState(false); if(playing?.clip === clip) playing = null; });
    clip.addEventListener('error', () => { setState(false); dur.textContent = t('无法播放'); });
    row.append(btn, label, dur, clip);
    list.appendChild(row);
  }
  container.appendChild(list);
  return list;
}
