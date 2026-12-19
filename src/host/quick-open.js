/* Ctrl+K 全局瞬时检索与大纲级跳转（当前文档大纲 + 全书架笔记正文 + 资料库文件，支持一键右侧分屏对照） */
import { apiFetch } from './bridge.js';
import { $, el, showToast } from './dom.js';
import { t } from './i18n.js';
import { state } from './state.js';
import { toolLoadNote } from './notes.js';
import { getLoadedReferences, openReference } from './references.js';
import { openSplitNote } from './split-pane.js';

let modal = null;
let boxEl = null;
let inputEl = null;
let listEl = null;
let items = [];
let activeIdx = 0;
let searchTimer = null;
let reqSeq = 0;
let isComposing = false;
let bound = false;
let prevFocusEl = null;

function extractHeadingText(h) {
  const clone = h.cloneNode(true);
  clone.querySelectorAll('.alongside-heading-toggle').forEach(n => n.remove());
  return (clone.textContent || '').trim();
}

function getOutlineItems(q) {
  const host = $('#pmHost');
  if (!host) return [];
  const lower = q.toLowerCase();
  const out = [];
  let idx = 0;
  host.querySelectorAll('[data-content-type="heading"]').forEach(h => {
    const text = extractHeadingText(h);
    if (!text) return;
    if (lower && !text.toLowerCase().includes(lower)) return;
    const lv = h.getAttribute('data-level') || '1';
    out.push({
      key: `heading:${lv}:${idx++}:${text}`,
      kind: 'heading',
      badge: `H${lv}`,
      title: text,
      snippet: t('当前文档章节'),
      onOpen: () => { h.scrollIntoView({ behavior: 'smooth', block: 'center' }); },
    });
  });
  return out.slice(0, 12);
}

function getReferenceItems(q) {
  const refs = getLoadedReferences();
  const lower = q.toLowerCase();
  const out = [];
  for (const r of refs) {
    const title = r.title || r.name || '';
    const hay = `${title} ${r.name || ''} ${r.summary || ''}`.toLowerCase();
    if (lower && !hay.includes(lower)) continue;
    out.push({
      key: `ref:${r.id}`,
      kind: 'reference',
      badge: t('资料'),
      title,
      snippet: r.kind ? String(r.kind).toUpperCase() : t('参考资料'),
      canSplit: true,
      onOpen: () => openReference(r.id).catch(e => showToast(e?.message || t('打开资料失败'))),
      onSplit: () => openReference(r.id).catch(e => showToast(e?.message || t('打开资料失败'))),
    });
  }
  return out.slice(0, 10);
}

function makeNoteItem(uid, title, snippet) {
  return {
    key: `note:${uid}`,
    kind: 'note',
    badge: t('笔记'),
    title: title || t('未命名笔记'),
    snippet,
    canSplit: true,
    onOpen: () => toolLoadNote(uid).then(msg => { if (!String(msg || '').startsWith('《')) showToast(String(msg || t('加载笔记失败')).slice(0, 100)); }).catch(e => showToast(e?.message || t('加载笔记失败'))),
    onSplit: () => Promise.resolve(openSplitNote(uid)).catch(e => showToast(e?.message || t('加载笔记失败'))),
  };
}

async function fetchNoteMatches(q) {
  try {
    if (!q) {
      const res = await apiFetch('/api/notes');
      if (!res.ok) return [];
      const data = await res.json().catch(() => ({}));
      const list = Array.isArray(data) ? data : (Array.isArray(data.notes) ? data.notes : []);
      return list
        .filter(n => n.note_uid || n.uid)
        .slice(0, 10)
        .map(n => {
          const uid = n.note_uid || n.uid;
          const snip = uid === state.noteUid ? t('当前正在编辑') : (n.updated_at ? String(n.updated_at).slice(0, 16) : '');
          return makeNoteItem(uid, n.title, snip);
        });
    }
    const res = await apiFetch('/api/notes/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q, note_uid: state.noteUid }),
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => ({}));
    const seen = new Set();
    const out = [];
    const pushNote = (uid, title, snippet) => {
      if (!uid || seen.has(uid)) return;
      seen.add(uid);
      out.push(makeNoteItem(uid, title, String(snippet || '').replace(/\s+/g, ' ').slice(0, 110)));
    };
    for (const n of (data.notes || [])) pushNote(n.note_uid || n.uid, n.title || n.note_title, n.snippet || n.match || '');
    for (const s of (data.semantic || [])) pushNote(s.note_uid, s.note_title, s.snippet || '');
    return out.slice(0, 12);
  } catch {
    return [];
  }
}

function setActiveIndex(nextIdx, { scroll = true } = {}) {
  if (!items.length || !listEl) return;
  activeIdx = (nextIdx + items.length) % items.length;
  const rows = listEl.querySelectorAll('.qo-item');
  rows.forEach((n, i) => {
    const active = i === activeIdx;
    n.classList.toggle('active', active);
    n.setAttribute('aria-selected', String(active));
  });
  if (scroll && rows[activeIdx]) {
    rows[activeIdx].scrollIntoView({ block: 'nearest' });
  }
}

function renderResults() {
  listEl.replaceChildren();
  if (!items.length) {
    listEl.append(el('div', 'qo-empty', t('未找到匹配的章节、笔记或资料')));
    return;
  }
  if (activeIdx >= items.length) activeIdx = 0;
  items.forEach((item, idx) => {
    const row = el('div', 'qo-item' + (idx === activeIdx ? ' active' : ''));
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(idx === activeIdx));

    const main = el('div', 'qo-main');
    const top = el('div', 'qo-top');
    top.append(el('span', `qo-badge qo-${item.kind}`, item.badge), el('span', 'qo-title', item.title));
    main.append(top);
    if (item.snippet) main.append(el('div', 'qo-snippet', item.snippet));
    row.append(main);

    if (item.canSplit && item.onSplit) {
      const splitBtn = el('button', 'qo-split-btn', t('右侧对照'));
      splitBtn.type = 'button';
      splitBtn.title = t('在右侧分屏打开对照（Shift+Enter）');
      splitBtn.addEventListener('click', e => {
        e.stopPropagation();
        closeQuickOpen();
        item.onSplit();
      });
      row.append(splitBtn);
    }

    row.addEventListener('mouseenter', () => setActiveIndex(idx, { scroll: false }));
    row.addEventListener('click', () => {
      closeQuickOpen();
      item.onOpen?.();
    });
    listEl.append(row);
  });
}

async function runSearch(q) {
  const seq = ++reqSeq;
  const trimmed = String(q || '').trim();
  const headings = getOutlineItems(trimmed);
  const refs = getReferenceItems(trimmed);
  items = [...headings, ...refs];
  activeIdx = 0;
  renderResults();
  const notes = await fetchNoteMatches(trimmed);
  if (seq !== reqSeq || !modal || modal.hidden) return;
  const prevKey = items[activeIdx]?.key ?? null;
  items = [...headings, ...notes, ...refs];
  const restored = prevKey ? items.findIndex(it => it.key === prevKey) : -1;
  activeIdx = restored >= 0 ? restored : 0;
  renderResults();
}

function applyLocale() {
  if (!modal || !boxEl || !inputEl) return;
  boxEl.setAttribute('aria-label', t('全局快速检索'));
  inputEl.placeholder = t('搜索当前大纲、全库笔记正文或参考资料…');
  inputEl.setAttribute('aria-label', t('搜索当前大纲、全库笔记正文或参考资料'));
  if (!modal.hidden) runSearch(inputEl.value);
}

function ensureModal() {
  if (modal) return modal;
  modal = el('div', 'qo-backdrop');
  modal.id = 'quickOpenModal';
  modal.hidden = true;
  boxEl = el('div', 'qo-box');
  boxEl.setAttribute('role', 'dialog');
  boxEl.setAttribute('aria-modal', 'true');
  boxEl.setAttribute('aria-label', t('全局快速检索'));

  const head = el('div', 'qo-head');
  inputEl = el('input', 'qo-input');
  inputEl.type = 'search';
  inputEl.placeholder = t('搜索当前大纲、全库笔记正文或参考资料…');
  inputEl.setAttribute('aria-label', t('搜索当前大纲、全库笔记正文或参考资料'));
  const hint = el('span', 'qo-hint', 'Enter / Shift+Enter');
  head.append(inputEl, hint);

  listEl = el('div', 'qo-list');
  listEl.setAttribute('role', 'listbox');

  boxEl.append(head, listEl);
  modal.append(boxEl);
  document.body.append(modal);

  modal.addEventListener('click', e => { if (e.target === modal) closeQuickOpen(); });
  inputEl.addEventListener('compositionstart', () => { isComposing = true; });
  inputEl.addEventListener('compositionend', () => { isComposing = false; });
  inputEl.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch(inputEl.value), 120);
  });
  inputEl.addEventListener('keydown', e => {
    if (isComposing || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIndex(activeIdx + 1); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIndex(activeIdx - 1); return; }
    if (e.key === 'Enter' && items[activeIdx]) {
      e.preventDefault();
      const target = items[activeIdx];
      closeQuickOpen();
      if (e.shiftKey && target.onSplit) target.onSplit();
      else target.onOpen?.();
    }
  });
  return modal;
}

export function openQuickOpen() {
  ensureModal();
  clearTimeout(searchTimer);
  searchTimer = null;
  prevFocusEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  modal.hidden = false;
  inputEl.value = '';
  inputEl.focus();
  runSearch('');
}

export function closeQuickOpen() {
  if (!modal || modal.hidden) return;
  clearTimeout(searchTimer);
  searchTimer = null;
  reqSeq++;
  modal.hidden = true;
  if (prevFocusEl && prevFocusEl.isConnected) {
    try { prevFocusEl.focus(); } catch {}
  }
  prevFocusEl = null;
}

export function toggleQuickOpen() {
  if (modal && !modal.hidden) closeQuickOpen();
  else openQuickOpen();
}

export function bindQuickOpen() {
  if (bound) return;
  bound = true;
  $('#quickSearchBtn')?.addEventListener('click', () => openQuickOpen());
  document.addEventListener('alongside:locale', applyLocale);
  document.addEventListener('keydown', e => {
    if (isComposing || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && modal && !modal.hidden) {
      e.preventDefault();
      e.stopPropagation();
      closeQuickOpen();
    }
  });
}
