/* 右侧轻量分屏对照面板：复用右侧栏位只读对照任意书架笔记，不挤压左侧写作区 */
import { apiFetch } from './bridge.js';
import { $, el, showToast } from './dom.js';
import { t } from './i18n.js';
import { state } from './state.js';
import { setRightDockActive } from './workspace-layout.js';
import { toolLoadNote } from './notes.js';

let pane = null;
let selectEl = null;
let bodyEl = null;
let editBtn = null;
let curUid = '';

function ensurePane() {
  if (pane) return pane;
  pane = el('aside', 'split-note-pane');
  pane.id = 'splitNotePane';
  pane.hidden = true;
  pane.setAttribute('aria-label', t('右侧分屏对照'));

  const head = el('div', 'split-pane-head');
  const tag = el('span', 'split-pane-tag', t('右侧对照'));
  selectEl = el('select', 'split-pane-select');
  selectEl.setAttribute('aria-label', t('选择对照笔记'));
  selectEl.addEventListener('change', () => {
    if (selectEl.value) loadSplitNoteContent(selectEl.value);
  });

  editBtn = el('button', 'split-pane-btn', t('切去编辑'));
  editBtn.type = 'button';
  editBtn.addEventListener('click', async () => {
    if (!curUid) return;
    const uid = curUid;
    closeSplitNote();
    try { await toolLoadNote(uid); } catch (e) { showToast(e?.message || t('加载笔记失败')); }
  });

  const closeBtn = el('button', 'split-pane-close', '×');
  closeBtn.type = 'button';
  closeBtn.title = t('关闭分屏对照');
  closeBtn.setAttribute('aria-label', t('关闭分屏对照'));
  closeBtn.addEventListener('click', () => closeSplitNote());

  head.append(tag, selectEl, editBtn, closeBtn);
  bodyEl = el('div', 'split-pane-body');
  pane.append(head, bodyEl);
  document.body.append(pane);
  return pane;
}

async function refreshNoteOptions(selectedUid) {
  try {
    const res = await apiFetch('/api/notes');
    const data = await res.json().catch(() => ({}));
    const list = Array.isArray(data) ? data : (Array.isArray(data.notes) ? data.notes : []);
    selectEl.replaceChildren();
    if (!list.length) {
      const opt = el('option', '', t('暂无可对照笔记'));
      opt.value = '';
      selectEl.append(opt);
      return '';
    }
    let pick = selectedUid || '';
    for (const n of list) {
      const uid = n.note_uid || n.uid || '';
      if (!uid) continue;
      const opt = el('option', '', (n.title || t('未命名笔记')) + (uid === state.noteUid ? ` (${t('当前')})` : ''));
      opt.value = uid;
      selectEl.append(opt);
      if (!pick && uid !== state.noteUid) pick = uid;
    }
    if (!pick && selectEl.options.length) pick = selectEl.options[0].value;
    selectEl.value = pick;
    return pick;
  } catch {
    return selectedUid || '';
  }
}

async function loadSplitNoteContent(noteUid) {
  if (!noteUid) return;
  curUid = noteUid;
  if (editBtn) editBtn.disabled = noteUid === state.noteUid;
  bodyEl.innerHTML = `<p class="split-pane-empty">${t('正在加载对照内容…')}</p>`;
  try {
    const res = await apiFetch('/api/notes/get', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note_uid: noteUid }),
    });
    const data = await res.json().catch(() => ({}));
    const note = data.note || data;
    const md = note?.content_md || '';
    const html = md && typeof window.mdToNoteHTMLSafe === 'function'
      ? window.mdToNoteHTMLSafe(md)
      : (note?.content_html || `<p class="split-pane-empty">${t('这篇笔记暂无内容')}</p>`);
    bodyEl.innerHTML = html;
    bodyEl.scrollTop = 0;
  } catch {
    bodyEl.innerHTML = `<p class="split-pane-empty">${t('读取失败，请重试')}</p>`;
  }
}

export function isSplitNoteOpen() {
  return !!(pane && !pane.hidden);
}

export async function openSplitNote(noteUid = '') {
  ensurePane();
  pane.hidden = false;
  setRightDockActive('split', true);
  $('#splitPaneBtn')?.classList.add('on');
  $('#splitPaneBtn')?.setAttribute('aria-pressed', 'true');
  const pick = await refreshNoteOptions(noteUid);
  if (pick) await loadSplitNoteContent(pick);
}

export function closeSplitNote() {
  if (!pane || pane.hidden) return;
  pane.hidden = true;
  setRightDockActive('split', false);
  $('#splitPaneBtn')?.classList.remove('on');
  $('#splitPaneBtn')?.setAttribute('aria-pressed', 'false');
}

export function toggleSplitNote() {
  if (isSplitNoteOpen()) closeSplitNote();
  else openSplitNote();
}

export function bindSplitPane() {
  $('#splitPaneBtn')?.addEventListener('click', () => toggleSplitNote());
}
