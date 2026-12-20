/* 右侧轻量分屏对照面板：复用右侧栏位只读对照任意书架笔记，不挤压左侧写作区 */
import { apiFetch } from './bridge.js';
import { $, el, showToast } from './dom.js';
import { t } from './i18n.js';
import { state } from './state.js';
import { setRightDockActive } from './workspace-layout.js';
import { openSearchTarget } from './search-target.js';

let pane = null;
let tagEl = null;
let selectEl = null;
let bodyEl = null;
let editBtn = null;
let closeBtn = null;
let curUid = '';
let curTarget = {};
let listSeq = 0;
let loadSeq = 0;
let bound = false;

function setStatusMessage(msg) {
  if (!bodyEl) return;
  bodyEl.replaceChildren(el('p', 'split-pane-empty', msg));
}

function sanitizeSplitHtml(rawHtml) {
  const wrap = document.createElement('div');
  wrap.innerHTML = String(rawHtml || '');
  wrap.querySelectorAll('script, iframe, object, embed, style, link, meta, base, form, textarea, select, input:not([type="checkbox"])').forEach(n => n.remove());
  wrap.querySelectorAll('*').forEach(n => {
    if (n.tagName === 'INPUT') n.setAttribute('disabled', '');
    for (const attr of Array.from(n.attributes)) {
      const name = attr.name.toLowerCase();
      const val = (attr.value || '').trim();
      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction' || name === 'action' || name === 'srcset' || name === 'xlink:href') {
        n.removeAttribute(attr.name);
      } else if (name === 'href' && !/^(https?:|mailto:|#)/i.test(val)) {
        n.removeAttribute(attr.name);
      } else if (name === 'src') {
        if (n.tagName === 'IMG' && /^(https?:|data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,|\/api\/media\/|\/images\/)/i.test(val)) continue;
        n.removeAttribute(attr.name);
      }
    }
  });
  return wrap.innerHTML;
}

function applyLocale() {
  if (!pane) return;
  pane.setAttribute('aria-label', t('右侧分屏对照'));
  if (tagEl) tagEl.textContent = t('右侧对照');
  if (selectEl) selectEl.setAttribute('aria-label', t('选择对照笔记'));
  if (editBtn) editBtn.textContent = t('切去编辑');
  if (closeBtn) {
    closeBtn.title = t('关闭分屏对照');
    closeBtn.setAttribute('aria-label', t('关闭分屏对照'));
  }
  if (isSplitNoteOpen()) refreshNoteOptions(curUid);
}

function ensurePane() {
  if (pane) return pane;
  pane = el('aside', 'split-note-pane');
  pane.id = 'splitNotePane';
  pane.hidden = true;
  pane.setAttribute('aria-label', t('右侧分屏对照'));

  const head = el('div', 'split-pane-head');
  tagEl = el('span', 'split-pane-tag', t('右侧对照'));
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
    try {
      await openSearchTarget(uid, curTarget);
      closeSplitNote();
    } catch (e) {
      showToast(e?.message || t('加载笔记失败'));
    }
  });

  closeBtn = el('button', 'split-pane-close', '×');
  closeBtn.type = 'button';
  closeBtn.title = t('关闭分屏对照');
  closeBtn.setAttribute('aria-label', t('关闭分屏对照'));
  closeBtn.addEventListener('click', () => closeSplitNote());

  head.append(tagEl, selectEl, editBtn, closeBtn);
  bodyEl = el('div', 'split-pane-body');
  pane.append(head, bodyEl);
  document.body.append(pane);
  return pane;
}

async function refreshNoteOptions(selectedUid) {
  const seq = ++listSeq;
  try {
    const res = await apiFetch('/api/notes');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json().catch(() => ({}));
    if (seq !== listSeq) return '';
    const list = Array.isArray(data) ? data : (Array.isArray(data.notes) ? data.notes : []);
    selectEl.replaceChildren();
    if (!list.length) {
      const opt = el('option', '', t('暂无可对照笔记'));
      opt.value = '';
      selectEl.append(opt);
      curUid = '';
      if (editBtn) editBtn.disabled = true;
      setStatusMessage(t('暂无可对照笔记'));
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
    if (selectEl.value !== pick && selectEl.options.length) {
      pick = selectEl.options[0].value;
      selectEl.value = pick;
    }
    return pick;
  } catch {
    if (seq !== listSeq) return '';
    setStatusMessage(t('读取失败，请重试'));
    return '';
  }
}

async function loadSplitNoteContent(noteUid, target = {}) {
  if (!noteUid) return;
  const seq = ++loadSeq;
  curUid = noteUid;
  curTarget = target;
  if (editBtn) editBtn.disabled = noteUid === state.noteUid && (!target.pageId || target.pageId === state.pageId);
  setStatusMessage(t('正在加载对照内容…'));
  try {
    const res = await apiFetch('/api/notes/get', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note_uid: noteUid, page_id: target.pageId }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json().catch(() => ({}));
    if (seq !== loadSeq || !isSplitNoteOpen()) return;
    const note = data.note || data;
    const md = note?.content_md || '';
    if (md && typeof window.mdToNoteHTMLSafe === 'function') {
      bodyEl.innerHTML = sanitizeSplitHtml(window.mdToNoteHTMLSafe(md));
    } else if (note?.content_html) {
      bodyEl.innerHTML = sanitizeSplitHtml(note.content_html);
    } else {
      setStatusMessage(t('这篇笔记暂无内容'));
    }
    bodyEl.scrollTop = 0;
    if (target.query) {
      const q = target.query.toLowerCase();
      const hit = [...bodyEl.querySelectorAll('p,li,td,th,h1,h2,h3,h4,h5,h6,pre')].find(n => n.textContent.toLowerCase().includes(q));
      if (hit) bodyEl.scrollTop = hit.getBoundingClientRect().top - bodyEl.getBoundingClientRect().top - bodyEl.clientHeight / 2;
    }
  } catch {
    if (seq !== loadSeq || !isSplitNoteOpen()) return;
    setStatusMessage(t('读取失败，请重试'));
  }
}

export function isSplitNoteOpen() {
  return !!(pane && !pane.hidden);
}

export async function openSplitNote(noteUid = '', target = {}) {
  ensurePane();
  pane.hidden = false;
  setRightDockActive('split', true, () => closeSplitNote());
  $('#splitPaneBtn')?.classList.add('on');
  $('#splitPaneBtn')?.setAttribute('aria-pressed', 'true');
  const pick = await refreshNoteOptions(noteUid);
  if (!isSplitNoteOpen()) return;
  if (pick) await loadSplitNoteContent(pick, pick === noteUid ? target : {});
}

export function closeSplitNote() {
  if (!pane || pane.hidden) return;
  loadSeq++;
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
  if (bound) return;
  bound = true;
  $('#splitPaneBtn')?.addEventListener('click', () => toggleSplitNote());
  document.addEventListener('alongside:locale', applyLocale);
  document.addEventListener('alongside:workspace-revision', () => {
    if (editBtn) editBtn.disabled = !curUid || curUid === state.noteUid;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented && isSplitNoteOpen()) {
      e.preventDefault();
      e.stopPropagation();
      closeSplitNote();
      $('#splitPaneBtn')?.focus();
    }
  });
}
