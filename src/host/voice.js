// voice: 命令工具（如 mmx TTS）生成的合成语音在对话与执行记录中的播放控件。
// 设计：单声道策略（同时只播一个）；每条音频一行 [▶ 播放/⏸ 暂停] 文件名 · 时长；
// 字节经 /api/skills/command-audio 按运行登记鉴权下发，浏览器 <audio> 原生解码。
import { BRIDGE_URL, bridgeToken } from './bridge.js';
import { el } from './dom.js';
import { t } from './i18n.js';

let playing = null;   // 当前在播的 { audio, button }

function fmtDuration(sec){
  if(!Number.isFinite(sec) || sec < 0) return '';
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return m + ':' + String(s).padStart(2, '0');
}

/* 在 container 里渲染音频播放列表。
   audio: [{name,size}]（运行登记的产物）；runId/noteUid 用于构造鉴权播放地址。 */
export function renderVoiceList(container, audio, runId, noteUid){
  if(!Array.isArray(audio) || !audio.length || !runId || !noteUid) return;
  const list = el('div', 'voice-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', t('合成语音'));
  for(const f of audio){
    const row = el('div', 'voice-item');
    const audio = new Audio(BRIDGE_URL + '/api/skills/command-audio?' + new URLSearchParams({
      token: bridgeToken(), note_uid: noteUid, id: runId, name: f.name,
    }));
    audio.preload = 'metadata';
    audio.className = 'voice-audio'; audio.hidden = true;   // 入 DOM 便于测试与无障碍树追踪，不占版面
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
      if(audio.paused){
        if(playing && playing.audio !== audio){ playing.audio.pause(); }
        audio.play().then(() => { setState(true); playing = { audio, button: btn }; }).catch(() => setState(false));
      }else{
        audio.pause(); setState(false);
        if(playing?.audio === audio) playing = null;
      }
    });
    audio.addEventListener('loadedmetadata', () => { const d = fmtDuration(audio.duration); if(d) dur.textContent = d; });
    audio.addEventListener('ended', () => { setState(false); if(playing?.audio === audio) playing = null; });
    audio.addEventListener('error', () => { setState(false); dur.textContent = t('无法播放'); });
    row.append(btn, label, dur, audio);
    list.appendChild(row);
  }
  container.appendChild(list);
  return list;
}
