/* 写作与阅读手感模块：页内查找替换、悬浮文档大纲、代码块一键复制、写作状态胶囊与打字机居中模式 */
import * as editorAdapter from './editor-adapter.js';
import { $, el, showToast } from './dom.js';
import { t } from './i18n.js';
import { highlightMarkdownLines } from './md-source-highlight.js';
import { state } from './state.js';
import { bindSplitPane } from './split-pane.js';
import { bindQuickOpen } from './quick-open.js';
import { bindPublishDialog } from './publish-dialog.js';

const TW_KEY = 'alongside.typewriter';
const ZOOM_KEY = 'alongside.docZoom';
const ZOOM_STEPS = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75, 2];
let curZoom = 1;
const WIDTH_KEY = 'alongside.paperWidth';
const LEADING_KEY = 'alongside.paperLeading';
const WIDTH_PRESETS = [
  ['narrow', '窄', '640px'],
  ['standard', '标准', '780px'],
  ['wide', '宽', '960px'],
  ['full', '全宽', '100%'],
];
const LEADING_PRESETS = [
  ['compact', '紧凑', '1.6'],
  ['comfort', '舒适', '1.82'],
  ['relaxed', '宽松', '2.1'],
];
let curWidth = 'standard';
let curLeading = 'comfort';
let widthButtons = {};
let leadingButtons = {};
const FOCUS_DIM_KEY = 'alongside.focusDim';
const FOCUS_DIM_PRESETS = [['off', '关'], ['paragraph', '段落'], ['sentence', '句子']];
let curFocusDim = 'off';
let focusDimButtons = {};
let scrapDrawer = null;
let scrapListEl = null;
let scrapCountBadge = null;
let sourceMode = false;
let sourceWrap = null;
let sourceBackdrop = null;
let sourceTextarea = null;
let sourceInitialMd = '';
let sourceActiveLine = -1;

let findBar = null;
let findInput = null;
let replaceRow = null;
let replaceInput = null;
let findCountEl = null;
let caseBtn = null;
let caseSensitive = false;
let outlineWrap = null;
let outlineBtn = null;
let outlinePanel = null;
let outlineList = null;
let outlineHeadings = [];
let statusWrap = null;
let statusPill = null;
let statusText = null;
let statusPop = null;
let statNodes = null;
let typewriterOn = false;

function getNoteColumn() {
  return document.querySelector('.workspace-note-column') || document.querySelector('.page');
}

function syncFloatingRight() {
  const col = getNoteColumn();
  if (!col) return;
  const r = col.getBoundingClientRect();
  const visible = r.width >= 160 && r.height >= 120;
  const rightPx = Math.max(14, Math.round(window.innerWidth - r.right + 16));
  const findTop = Math.max(12, Math.round(r.top + 12));
  if (findBar) {
    findBar.style.right = `${rightPx}px`;
    findBar.style.top = `${findTop}px`;
    if (!visible && !findBar.hidden) closeFindBar();
  }
  if (outlineWrap) {
    outlineWrap.style.right = `${rightPx}px`;
    outlineWrap.style.top = `${findBar && !findBar.hidden ? findTop + (replaceRow && !replaceRow.hidden ? 84 : 48) : findTop}px`;
    outlineWrap.style.visibility = visible ? '' : 'hidden';
  }
  if (statusWrap) {
    statusWrap.style.right = `${rightPx}px`;
    statusWrap.style.visibility = visible ? '' : 'hidden';
  }
}

function updateFindBadge(res) {
  if (!findCountEl) return;
  const q = findInput?.value || '';
  if (!q) {
    findCountEl.textContent = '';
    findCountEl.classList.remove('empty');
    return;
  }
  if (!res || !res.count) {
    findCountEl.textContent = t('无匹配');
    findCountEl.classList.add('empty');
  } else {
    findCountEl.textContent = `${res.index + 1} / ${res.count}`;
    findCountEl.classList.remove('empty');
  }
}

function runFind(scroll = true) {
  if (!findInput) return;
  const res = editorAdapter.findSet(findInput.value, { caseSensitive, scroll });
  updateFindBadge(res);
}

export function closeFindBar() {
  if (!findBar || findBar.hidden) return;
  findBar.hidden = true;
  editorAdapter.findClear();
  syncFloatingRight();
  editorAdapter.focus();
}

export function openFindBar(withReplace = false) {
  if (!findBar) return;
  const sel = String(window.getSelection?.() || '').trim();
  if (sel && sel.length <= 60 && !sel.includes('\n')) {
    findInput.value = sel;
  }
  findBar.hidden = false;
  if (replaceRow) replaceRow.hidden = !withReplace;
  syncFloatingRight();
  findInput.focus();
  findInput.select();
  if (findInput.value) runFind(true);
}

function buildFindBar() {
  findBar = el('div', 'wc-findbar');
  findBar.hidden = true;
  findBar.setAttribute('role', 'search');
  findBar.setAttribute('aria-label', t('页内查找与替换'));

  const row1 = el('div', 'wc-find-row');
  const toggleRepBtn = el('button', 'wc-find-btn', '▸');
  toggleRepBtn.type = 'button';
  toggleRepBtn.title = t('展开/收起替换');
  findInput = el('input', 'wc-find-input');
  findInput.type = 'text';
  findInput.placeholder = t('查找当前页…');
  findCountEl = el('span', 'wc-find-count', '');
  caseBtn = el('button', 'wc-find-btn', 'Aa');
  caseBtn.type = 'button';
  caseBtn.title = t('区分大小写');
  caseBtn.setAttribute('aria-pressed', 'false');
  const prevBtn = el('button', 'wc-find-btn', '↑');
  prevBtn.type = 'button';
  prevBtn.title = t('上一个匹配');
  const nextBtn = el('button', 'wc-find-btn', '↓');
  nextBtn.type = 'button';
  nextBtn.title = t('下一个匹配');
  const closeBtn = el('button', 'wc-find-btn', '✕');
  closeBtn.type = 'button';
  closeBtn.title = t('关闭');

  row1.append(toggleRepBtn, findInput, findCountEl, caseBtn, prevBtn, nextBtn, closeBtn);

  replaceRow = el('div', 'wc-find-row');
  replaceRow.hidden = true;
  replaceInput = el('input', 'wc-find-input');
  replaceInput.type = 'text';
  replaceInput.placeholder = t('替换为…');
  const repOneBtn = el('button', 'wc-find-btn text-btn', t('替换'));
  repOneBtn.type = 'button';
  const repAllBtn = el('button', 'wc-find-btn text-btn', t('全部替换'));
  repAllBtn.type = 'button';
  replaceRow.append(replaceInput, repOneBtn, repAllBtn);

  findBar.append(row1, replaceRow);
  document.body.append(findBar);

  toggleRepBtn.addEventListener('click', () => {
    replaceRow.hidden = !replaceRow.hidden;
    toggleRepBtn.textContent = replaceRow.hidden ? '▸' : '▾';
    syncFloatingRight();
    if (!replaceRow.hidden) replaceInput.focus();
  });
  findInput.addEventListener('input', () => runFind(true));
  findInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      updateFindBadge(editorAdapter.findStep(e.shiftKey ? -1 : 1));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeFindBar();
    }
  });
  replaceInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      updateFindBadge(editorAdapter.findReplace(replaceInput.value));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeFindBar();
    }
  });
  caseBtn.addEventListener('click', () => {
    caseSensitive = !caseSensitive;
    caseBtn.setAttribute('aria-pressed', String(caseSensitive));
    runFind(true);
  });
  prevBtn.addEventListener('click', () => updateFindBadge(editorAdapter.findStep(-1)));
  nextBtn.addEventListener('click', () => updateFindBadge(editorAdapter.findStep(1)));
  closeBtn.addEventListener('click', closeFindBar);
  repOneBtn.addEventListener('click', () => updateFindBadge(editorAdapter.findReplace(replaceInput.value)));
  repAllBtn.addEventListener('click', () => {
    const res = editorAdapter.findReplaceAll(replaceInput.value);
    updateFindBadge(res);
    if (res.replaced > 0) showToast(t('已替换') + ' ' + res.replaced + ' ' + t('处'));
  });
}

/* ---- 悬浮文档大纲（TOC） ---- */
function collectHeadings() {
  const host = $('#pmHost');
  if (!host) return [];
  const nodes = host.querySelectorAll('.bn-block-content[data-content-type="heading"]');
  const list = [];
  for (const node of nodes) {
    const inline = node.querySelector('.bn-inline-content') || node;
    const clone = inline.cloneNode(true);
    clone.querySelectorAll('.alongside-heading-toggle').forEach(b => b.remove());
    const text = (clone.textContent || '').trim();
    if (!text) continue;
    const level = Math.min(4, Math.max(1, Number(node.getAttribute('data-level')) || 1));
    const blockId = node.closest?.('[data-id]')?.getAttribute('data-id') || null;
    list.push({ node, text, level, blockId });
  }
  return list;
}

function updateActiveOutline() {
  if (!outlineList || outlinePanel?.hidden || !outlineHeadings.length) return;
  const col = getNoteColumn();
  if (!col) return;
  const colTop = col.getBoundingClientRect().top;
  let activeIdx = 0;
  for (let i = 0; i < outlineHeadings.length; i++) {
    const top = outlineHeadings[i].node.getBoundingClientRect().top - colTop;
    if (top <= 110) activeIdx = i;
    else break;
  }
  const items = outlineList.children;
  for (let i = 0; i < items.length; i++) {
    items[i].classList.toggle('active', i === activeIdx);
  }
}

function refreshOutline() {
  if (!outlineWrap || !outlineList) return;
  outlineHeadings = collectHeadings();
  const show = outlineHeadings.length >= 2 || (outlineHeadings.length >= 1 && !outlinePanel.hidden);
  outlineWrap.hidden = !show;
  if (!show) {
    outlinePanel.hidden = true;
    outlineBtn?.setAttribute('aria-expanded', 'false');
    return;
  }
  outlineList.textContent = '';
  outlineHeadings.forEach((h, idx) => {
    const btn = el('button', 'wc-outline-item', h.text);
    btn.type = 'button';
    btn.dataset.level = String(h.level);
    btn.title = h.text + (h.blockId ? ' — ' + t('拖拽可重排章节') : '');
    let suppressNextClick = false;
    if (h.blockId) {
      btn.dataset.blockId = h.blockId;
      btn.addEventListener('pointerdown', e => {
        if (e.button !== 0 || sourceMode) return;
        const startX = e.clientX;
        const startY = e.clientY;
        let dragging = false;
        let curTargetBtn = null;
        let curPlace = 'before';
        const clearIndicators = () => {
          outlineList.querySelectorAll('.drag-over-top,.drag-over-bottom')
            .forEach(x => x.classList.remove('drag-over-top', 'drag-over-bottom'));
        };
        const onMove = ev => {
          if (!dragging) {
            if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
            dragging = true;
            btn.classList.add('dragging');
            outlineList.classList.add('wc-outline-dragging');
            try { btn.setPointerCapture(e.pointerId); } catch {}
          }
          ev.preventDefault();
          clearIndicators();
          curTargetBtn = null;
          const rows = [...outlineList.querySelectorAll('.wc-outline-item[data-block-id]')];
          for (const row of rows) {
            if (row === btn) continue;
            const r = row.getBoundingClientRect();
            if (ev.clientY >= r.top && ev.clientY <= r.bottom) {
              curTargetBtn = row;
              curPlace = (ev.clientY - r.top) < r.height / 2 ? 'before' : 'after';
              row.classList.toggle('drag-over-top', curPlace === 'before');
              row.classList.toggle('drag-over-bottom', curPlace === 'after');
              break;
            }
          }
          if (!curTargetBtn && rows.length > 1) {
            const first = rows.find(r => r !== btn);
            const last = [...rows].reverse().find(r => r !== btn);
            if (first && ev.clientY < first.getBoundingClientRect().top) {
              curTargetBtn = first; curPlace = 'before'; first.classList.add('drag-over-top');
            } else if (last && ev.clientY > last.getBoundingClientRect().bottom) {
              curTargetBtn = last; curPlace = 'after'; last.classList.add('drag-over-bottom');
            }
          }
        };
        const cleanup = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          clearIndicators();
          btn.classList.remove('dragging');
          outlineList.classList.remove('wc-outline-dragging');
          try { btn.releasePointerCapture(e.pointerId); } catch {}
        };
        const onUp = () => {
          const didDrag = dragging;
          const targetId = curTargetBtn?.dataset?.blockId || null;
          const place = curPlace;
          cleanup();
          if (!didDrag) return;
          suppressNextClick = true;
          setTimeout(() => { suppressNextClick = false; }, 120);
          if (targetId && targetId !== h.blockId && editorAdapter.moveSection(h.blockId, targetId, place)) {
            showToast(t('章节顺序已调整（可 Ctrl+Z 撤销）'));
            setTimeout(refreshOutline, 80);
          }
        };
        const onCancel = () => { cleanup(); };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      });
    }
    btn.addEventListener('click', () => {
      if (suppressNextClick) { suppressNextClick = false; return; }
      h.node.scrollIntoView({ behavior: 'smooth', block: 'start' });
      h.node.classList.remove('wc-jump-pulse');
      void h.node.offsetWidth;
      h.node.classList.add('wc-jump-pulse');
      for (let i = 0; i < outlineList.children.length; i++) {
        outlineList.children[i].classList.toggle('active', i === idx);
      }
    });
    outlineList.append(btn);
  });
  updateActiveOutline();
}

export function toggleOutline(force) {
  if (!outlinePanel || !outlineBtn) return;
  outlineHeadings = collectHeadings();
  const nextOpen = typeof force === 'boolean' ? force : outlinePanel.hidden;
  if (nextOpen && !outlineHeadings.length) {
    showToast(t('当前页还没有标题'));
    return;
  }
  outlineWrap.hidden = false;
  outlinePanel.hidden = !nextOpen;
  outlineBtn.setAttribute('aria-expanded', String(nextOpen));
  if (nextOpen) refreshOutline();
}

function buildOutline() {
  outlineWrap = el('div', 'wc-outline-wrap');
  outlineWrap.hidden = true;
  outlineBtn = el('button', 'wc-outline-btn');
  outlineBtn.type = 'button';
  outlineBtn.setAttribute('aria-expanded', 'false');
  outlineBtn.title = t('文档大纲');
  outlineBtn.innerHTML = '<i class="ph ph-list-bullets" aria-hidden="true"></i><span>' + t('大纲') + '</span>';

  outlinePanel = el('div', 'wc-outline-panel');
  outlinePanel.hidden = true;
  const head = el('div', 'wc-outline-head');
  const title = el('span', '', t('文档大纲'));
  const closeBtn = el('button', 'wc-find-btn', '✕');
  closeBtn.type = 'button';
  closeBtn.title = t('收起');
  closeBtn.addEventListener('click', () => toggleOutline(false));
  head.append(title, closeBtn);
  outlineList = el('div', 'wc-outline-list');
  outlinePanel.append(head, outlineList);

  outlineWrap.append(outlineBtn, outlinePanel);
  document.body.append(outlineWrap);

  outlineBtn.addEventListener('click', () => toggleOutline());
}



/* ---- 字数统计与打字机居中模式 ---- */
function computeStats() {
  const view = editorAdapter.getView?.();
  const raw = (sourceMode && sourceTextarea) ? sourceTextarea.value : (view?.state?.doc?.textContent || $('#pmHost .ProseMirror')?.textContent || '');
  const cjk = (raw.match(/[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF]/g) || []).length;
  const latinWords = (raw.replace(/[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF]/g, ' ').match(/[A-Za-z0-9_]+(?:[-'][A-Za-z0-9_]+)*/g) || []).length;
  const nonSpace = raw.replace(/\s+/g, '').length;
  const words = cjk + latinWords;
  const mins = words > 0 ? Math.max(1, Math.round(words / 350)) : 0;
  const paras = $('#pmHost')?.querySelectorAll('.bn-block-content').length || 0;
  return { words, cjk, latinWords, nonSpace, mins, paras };
}

function refreshStats() {
  if (!statusText) return;
  const s = computeStats();
  statusText.textContent = s.words > 0
    ? `${s.words.toLocaleString()} ${t('字')} · ${s.mins} ${t('分钟')}`
    : `0 ${t('字')}`;
  if (statNodes) {
    statNodes.words.textContent = s.words.toLocaleString();
    statNodes.cjk.textContent = s.cjk.toLocaleString();
    statNodes.latin.textContent = s.latinWords.toLocaleString();
    statNodes.chars.textContent = s.nonSpace.toLocaleString();
    statNodes.paras.textContent = s.paras.toLocaleString();
    statNodes.mins.textContent = s.mins ? `${s.mins} ${t('分钟')}` : `< 1 ${t('分钟')}`;
  }
}

function centerCaretInColumn() {
  if (!typewriterOn) return;
  const col = getNoteColumn();
  const pm = $('#pmHost .ProseMirror');
  if (!col || !pm || !pm.contains(document.activeElement)) return;
  const sel = window.getSelection?.();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  if (!pm.contains(range.startContainer)) return;
  const rects = range.getClientRects();
  const rect = rects.length ? rects[0] : range.getBoundingClientRect();
  if (!rect || (!rect.top && !rect.height)) return;
  const colRect = col.getBoundingClientRect();
  const targetY = colRect.top + colRect.height * 0.42;
  const delta = rect.top - targetY;
  if (Math.abs(delta) > 28) {
    col.scrollBy({ top: delta, behavior: 'smooth' });
  }
}

function buildStatusPill() {
  try { typewriterOn = localStorage.getItem(TW_KEY) === '1'; } catch { typewriterOn = false; }
  statusWrap = el('div', 'wc-status-wrap');
  statusPop = el('div', 'wc-status-pop');
  statusPop.hidden = true;

  const makeRow = (label) => {
    const row = el('div', 'wc-stat-row');
    const val = el('strong', '', '0');
    row.append(el('span', '', t(label)), val);
    statusPop.append(row);
    return val;
  };
  statNodes = {
    words: makeRow('总字词数'),
    cjk: makeRow('中文字数'),
    latin: makeRow('英文词数'),
    chars: makeRow('字符数（不含空格）'),
    paras: makeRow('段落/块数'),
    mins: makeRow('预计阅读'),
  };

  const twLabel = el('label', 'wc-tw-toggle');
  const twCheck = el('input');
  twCheck.type = 'checkbox';
  twCheck.checked = typewriterOn;
  twLabel.append(el('span', '', t('打字机居中书写')), twCheck);
  statusPop.append(twLabel);

  const makeSegRow = (titleKey, presets, dataAttr, onPick, store) => {
    const row = el('div', 'wc-seg-row');
    row.append(el('span', 'wc-seg-label', t(titleKey)));
    const seg = el('div', 'wc-seg');
    for (const [key, labelKey] of presets) {
      const btn = el('button', '', t(labelKey));
      btn.type = 'button';
      btn.dataset[dataAttr] = key;
      btn.addEventListener('click', () => onPick(key));
      store[key] = btn;
      seg.append(btn);
    }
    row.append(seg);
    statusPop.append(row);
  };
  makeSegRow('纸张宽度', WIDTH_PRESETS, 'paperWidth', k => setPaperWidth(k), widthButtons);
  makeSegRow('正文行距', LEADING_PRESETS, 'paperLeading', k => setPaperLeading(k), leadingButtons);
  makeSegRow('聚焦淡化', FOCUS_DIM_PRESETS, 'focusDim', k => setFocusDim(k), focusDimButtons);

  const scrapRow = el('div', 'wc-scrap-actions');
  const openScrapBtn = el('button', 'wc-scrap-open-btn');
  openScrapBtn.type = 'button';
  scrapCountBadge = el('span', 'wc-scrap-badge', '0');
  openScrapBtn.append(el('span', '', t('废稿箱')), scrapCountBadge);
  openScrapBtn.addEventListener('click', () => {
    statusPop.hidden = true;
    statusPill.setAttribute('aria-expanded', 'false');
    toggleScrapDrawer(true);
  });
  const cutScrapBtn = el('button', 'wc-scrap-cut-btn', t('剪入废稿'));
  cutScrapBtn.type = 'button';
  cutScrapBtn.title = t('将选中文本剪入废稿箱（Ctrl+Shift+X / Alt+X）');
  cutScrapBtn.addEventListener('mousedown', e => e.preventDefault());
  cutScrapBtn.addEventListener('click', () => cutToScrap());
  scrapRow.append(openScrapBtn, cutScrapBtn);
  statusPop.append(scrapRow);

  statusPill = el('button', 'wc-status-pill');
  statusPill.type = 'button';
  statusPill.setAttribute('aria-expanded', 'false');
  statusPill.title = t('字数统计、版式与打字机模式');
  statusPill.addEventListener('mousedown', e => e.preventDefault());
  if (typewriterOn) statusPill.classList.add('tw-on');
  const dot = el('span', 'wc-status-dot');
  statusText = el('span', '', '0 ' + t('字'));
  statusPill.append(dot, statusText);

  statusWrap.append(statusPop, statusPill);
  document.body.append(statusWrap);

  statusPill.addEventListener('click', e => {
    e.stopPropagation();
    const open = statusPop.hidden;
    statusPop.hidden = !open;
    statusPill.setAttribute('aria-expanded', String(open));
    if (open) refreshStats();
  });
  twCheck.addEventListener('change', () => {
    typewriterOn = twCheck.checked;
    statusPill.classList.toggle('tw-on', typewriterOn);
    try { localStorage.setItem(TW_KEY, typewriterOn ? '1' : '0'); } catch {}
    if (typewriterOn) centerCaretInColumn();
  });
  document.addEventListener('click', e => {
    if (!statusPop.hidden && !statusWrap.contains(e.target)) {
      statusPop.hidden = true;
      statusPill.setAttribute('aria-expanded', 'false');
    }
    if (outlinePanel && !outlinePanel.hidden && !outlineWrap.contains(e.target)) {
      toggleOutline(false);
    }
  });
}

function applyDocZoom(val, persist = true) {
  const clamped = Math.max(0.5, Math.min(2, Math.round(Number(val || 1) * 100) / 100));
  curZoom = clamped;
  document.documentElement.style.setProperty('--doc-zoom', String(clamped));
  const btn = $('#zoomResetBtn');
  if (btn) {
    btn.textContent = `${Math.round(clamped * 100)}%`;
    btn.classList.toggle('zoomed', Math.abs(clamped - 1) > 0.005);
  }
  if (persist) {
    try { localStorage.setItem(ZOOM_KEY, String(clamped)); } catch {}
  }
  return clamped;
}

export function zoomIn() {
  const next = ZOOM_STEPS.find(z => z > curZoom + 0.005) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  return applyDocZoom(next, true);
}

export function zoomOut() {
  let prev = ZOOM_STEPS[0];
  for (const z of ZOOM_STEPS) {
    if (z < curZoom - 0.005) prev = z;
  }
  return applyDocZoom(prev, true);
}

export function zoomReset() {
  return applyDocZoom(1, true);
}

function bindDocZoom() {
  try {
    const saved = Number(localStorage.getItem(ZOOM_KEY));
    if (Number.isFinite(saved) && saved >= 0.5 && saved <= 2) curZoom = saved;
  } catch {}
  applyDocZoom(curZoom, false);
  $('#zoomInBtn')?.addEventListener('click', () => zoomIn());
  $('#zoomOutBtn')?.addEventListener('click', () => zoomOut());
  $('#zoomResetBtn')?.addEventListener('click', () => zoomReset());
  const col = getNoteColumn();
  col?.addEventListener('wheel', e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    e.preventDefault();
    if (e.deltaY < 0) zoomIn();
    else if (e.deltaY > 0) zoomOut();
  }, { passive: false });
}

function applyPaperWidth(key, persist = true) {
  const item = WIDTH_PRESETS.find(([k]) => k === key) || WIDTH_PRESETS[1];
  curWidth = item[0];
  document.documentElement.style.setProperty('--paper-width', item[2]);
  for (const [k, btn] of Object.entries(widthButtons)) {
    btn.classList.toggle('on', k === curWidth);
  }
  if (persist) {
    try { localStorage.setItem(WIDTH_KEY, curWidth); } catch {}
  }
  return curWidth;
}

function applyPaperLeading(key, persist = true) {
  const item = LEADING_PRESETS.find(([k]) => k === key) || LEADING_PRESETS[1];
  curLeading = item[0];
  document.documentElement.style.setProperty('--paper-leading', item[2]);
  for (const [k, btn] of Object.entries(leadingButtons)) {
    btn.classList.toggle('on', k === curLeading);
  }
  if (persist) {
    try { localStorage.setItem(LEADING_KEY, curLeading); } catch {}
  }
  return curLeading;
}

export function setPaperWidth(key) { return applyPaperWidth(key, true); }
export function setPaperLeading(key) { return applyPaperLeading(key, true); }

function bindPaperPrefs() {
  try {
    const w = localStorage.getItem(WIDTH_KEY);
    if (w) curWidth = w;
    const l = localStorage.getItem(LEADING_KEY);
    if (l) curLeading = l;
  } catch {}
  applyPaperWidth(curWidth, false);
  applyPaperLeading(curLeading, false);
}

function getSourceActiveLine() {
  if (!sourceTextarea || document.activeElement !== sourceTextarea) return -1;
  const pos = sourceTextarea.selectionStart || 0;
  return sourceTextarea.value.slice(0, pos).split('\n').length - 1;
}

function renderSourceHighlight(forceFull = false) {
  if (!sourceBackdrop || !sourceTextarea) return;
  const active = getSourceActiveLine();
  if (!forceFull && sourceBackdrop.dataset.val === sourceTextarea.value) {
    if (active !== sourceActiveLine) {
      const prev = sourceBackdrop.children[sourceActiveLine];
      if (prev) prev.classList.remove('is-active');
      const cur = sourceBackdrop.children[active];
      if (cur) cur.classList.add('is-active');
      sourceActiveLine = active;
    }
    return;
  }
  sourceBackdrop.dataset.val = sourceTextarea.value;
  sourceActiveLine = active;
  sourceBackdrop.innerHTML = highlightMarkdownLines(sourceTextarea.value, active);
}

function buildSourceEditor() {
  if (sourceWrap) return;
  sourceWrap = el('div', 'wc-source-wrap');
  sourceWrap.hidden = true;
  const inner = el('div', 'wc-source-inner');
  const head = el('div', 'wc-source-head');
  const backBtn = el('button', 'wc-source-back', t('返回预览'));
  backBtn.type = 'button';
  backBtn.title = t('切换 Markdown 源码模式（Ctrl+Shift+/）');
  backBtn.addEventListener('click', () => toggleSourceMode(false));
  head.append(el('span', 'wc-source-tag', t('Markdown 源码模式')), backBtn);

  const stage = el('div', 'wc-source-stage');
  sourceBackdrop = el('div', 'wc-source-backdrop');
  sourceBackdrop.setAttribute('aria-hidden', 'true');
  sourceTextarea = el('textarea', 'wc-source-textarea');
  sourceTextarea.spellcheck = false;
  sourceTextarea.setAttribute('autocomplete', 'off');
  sourceTextarea.setAttribute('autocorrect', 'off');
  sourceTextarea.setAttribute('autocapitalize', 'off');
  sourceTextarea.setAttribute('aria-label', t('Markdown 源码编辑器'));

  const syncCaret = () => renderSourceHighlight(false);
  sourceTextarea.addEventListener('input', () => {
    renderSourceHighlight(true);
    refreshStats();
  });
  sourceTextarea.addEventListener('click', syncCaret);
  sourceTextarea.addEventListener('keyup', syncCaret);
  sourceTextarea.addEventListener('mouseup', syncCaret);
  sourceTextarea.addEventListener('focus', syncCaret);
  sourceTextarea.addEventListener('blur', syncCaret);
  sourceTextarea.addEventListener('keydown', e => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const start = sourceTextarea.selectionStart;
      const end = sourceTextarea.selectionEnd;
      const val = sourceTextarea.value;
      if (e.shiftKey) {
        const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        if (val.slice(lineStart, lineStart + 2) === '  ') {
          sourceTextarea.value = val.slice(0, lineStart) + val.slice(lineStart + 2);
          sourceTextarea.selectionStart = Math.max(lineStart, start - 2);
          sourceTextarea.selectionEnd = Math.max(lineStart, end - 2);
        }
      } else {
        sourceTextarea.value = val.slice(0, start) + '  ' + val.slice(end);
        sourceTextarea.selectionStart = sourceTextarea.selectionEnd = start + 2;
      }
      renderSourceHighlight(true);
      refreshStats();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      toggleSourceMode(false);
    }
  });

  stage.append(sourceBackdrop, sourceTextarea);
  inner.append(head, stage);
  sourceWrap.append(inner);
  const pmHost = $('#pmHost');
  if (pmHost?.parentNode) pmHost.parentNode.insertBefore(sourceWrap, pmHost.nextSibling);
  else getNoteColumn()?.append(sourceWrap);
}

export function isSourceMode() { return sourceMode; }

export function syncSourceModeIfOpen() {
  if (!sourceMode || !sourceTextarea) return false;
  const md = sourceTextarea.value;
  if (md === sourceInitialMd) return false;
  const html = typeof window.mdToNoteHTMLSafe === 'function' ? window.mdToNoteHTMLSafe(md) : md;
  if (!editorAdapter.setEditorHTML(html)) return false;
  sourceInitialMd = md;
  return true;
}

export function toggleSourceMode(force) {
  const next = typeof force === 'boolean' ? force : !sourceMode;
  if (next === sourceMode) return sourceMode;
  if (!sourceWrap) buildSourceEditor();
  const pmHost = $('#pmHost');
  const btn = $('#sourceModeBtn');
  if (next) {
    const md = editorAdapter.docToMarkdown() || '';
    sourceInitialMd = md;
    sourceTextarea.value = md;
    if (pmHost) pmHost.hidden = true;
    sourceWrap.hidden = false;
    sourceMode = true;
    if (btn) { btn.classList.add('on'); btn.setAttribute('aria-pressed', 'true'); }
    sourceTextarea.focus();
    renderSourceHighlight(true);
    refreshStats();
  } else {
    syncSourceModeIfOpen();
    sourceWrap.hidden = true;
    if (pmHost) pmHost.hidden = false;
    sourceMode = false;
    if (btn) { btn.classList.remove('on'); btn.setAttribute('aria-pressed', 'false'); }
    editorAdapter.focus();
    refreshStats();
    refreshOutline();
  }
  return sourceMode;
}

export function setFocusDim(mode, persist = true) {
  const valid = FOCUS_DIM_PRESETS.some(([k]) => k === mode) ? mode : 'off';
  curFocusDim = valid;
  for (const [k, btn] of Object.entries(focusDimButtons)) {
    btn.classList.toggle('active', k === valid);
    btn.setAttribute('aria-pressed', String(k === valid));
  }
  editorAdapter.setFocusMode(valid);
  if (persist) { try { localStorage.setItem(FOCUS_DIM_KEY, valid); } catch {} }
  return valid;
}

function scrapKey() { return 'alongside.scrap.' + (state.noteUid || 'default'); }
function loadScraps() {
  try { const arr = JSON.parse(localStorage.getItem(scrapKey()) || '[]'); return Array.isArray(arr) ? arr : []; }
  catch { return []; }
}
function saveScraps(items) {
  try { localStorage.setItem(scrapKey(), JSON.stringify(items)); } catch {}
  if (scrapCountBadge) scrapCountBadge.textContent = String(items.length);
}
function renderScrapList() {
  const items = loadScraps();
  if (scrapCountBadge) scrapCountBadge.textContent = String(items.length);
  if (!scrapListEl) return;
  scrapListEl.textContent = '';
  if (!items.length) {
    scrapListEl.append(el('div', 'wc-scrap-empty', t('选中不想彻底删掉的段落，按 Ctrl+Shift+X 剪入此处暂存。')));
    return;
  }
  items.forEach((item, idx) => {
    const card = el('div', 'wc-scrap-card');
    const meta = el('div', 'wc-scrap-meta', `${item.time || ''} · ${item.text.length} ${t('字')}`);
    const body = el('div', 'wc-scrap-text', item.text);
    const bar = el('div', 'wc-scrap-card-actions');
    const insBtn = el('button', '', t('插回原处'));
    insBtn.type = 'button';
    insBtn.addEventListener('click', () => {
      if (sourceMode) { showToast(t('请切回预览模式再插回原处')); return; }
      const res = editorAdapter.restoreScrap(item.text, item.anchor);
      if (res && res.ok) {
        const next = loadScraps();
        const curIdx = next.findIndex(x => x.id === item.id);
        if (curIdx >= 0) { next.splice(curIdx, 1); saveScraps(next); renderScrapList(); }
        showToast(res.mode === 'origin' ? t('已插回原处') : t('原位置已变动，已插回光标处'));
      }
    });
    const cpBtn = el('button', '', t('复制'));
    cpBtn.type = 'button';
    cpBtn.addEventListener('click', async () => { try { await navigator.clipboard.writeText(item.text); showToast(t('已复制废稿片段')); } catch {} });
    const delBtn = el('button', 'danger', t('删除'));
    delBtn.type = 'button';
    delBtn.addEventListener('click', () => { const next = loadScraps(); next.splice(idx, 1); saveScraps(next); renderScrapList(); });
    bar.append(insBtn, cpBtn, delBtn);
    card.append(meta, body, bar);
    scrapListEl.append(card);
  });
}
function ensureScrapDrawer() {
  if (scrapDrawer) return scrapDrawer;
  scrapDrawer = el('aside', 'wc-scrap-drawer');
  scrapDrawer.id = 'scrapDrawer';
  scrapDrawer.hidden = true;
  scrapDrawer.setAttribute('aria-label', t('废稿箱'));
  const head = el('div', 'wc-scrap-head');
  const title = el('strong', '', t('废稿箱'));
  const closeBtn = el('button', 'wc-find-btn', '✕');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', t('关闭'));
  closeBtn.addEventListener('click', () => toggleScrapDrawer(false));
  head.append(title, closeBtn);
  scrapListEl = el('div', 'wc-scrap-list');
  scrapDrawer.append(head, scrapListEl);
  document.body.append(scrapDrawer);
  return scrapDrawer;
}
export function toggleScrapDrawer(force) {
  const drawer = ensureScrapDrawer();
  const next = typeof force === 'boolean' ? force : drawer.hidden;
  drawer.hidden = !next;
  if (next) renderScrapList();
  return next;
}
export function cutToScrap() {
  if (sourceMode) { showToast(t('请切回预览模式再剪入废稿箱')); return false; }
  const res = editorAdapter.cutSelectionText();
  const raw = typeof res === 'string' ? res : (res && res.ok ? res.text : '');
  const trimmed = String(raw || '').trim();
  if (!trimmed) { showToast(t('请先选中要移入废稿箱的文字')); return false; }
  const items = loadScraps();
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  items.unshift({ id: Date.now(), text: trimmed, time, anchor: (res && typeof res === 'object' && res.anchor) ? res.anchor : null });
  if (items.length > 80) items.length = 80;
  saveScraps(items);
  renderScrapList();
  showToast(t('已剪入废稿箱（可随时插回）'));
  return true;
}

export function bindWritingCraft() {
  if (typeof window !== 'undefined') window.__alongsideCutToScrap = cutToScrap;
  bindDocZoom();
  buildFindBar();
  buildOutline();
  buildStatusPill();
  bindPaperPrefs();
  try { const savedDim = localStorage.getItem(FOCUS_DIM_KEY); if (savedDim) curFocusDim = savedDim; } catch {}
  setFocusDim(curFocusDim, false);
  setTimeout(() => editorAdapter.setFocusMode(curFocusDim), 600);
  if (scrapCountBadge) scrapCountBadge.textContent = String(loadScraps().length);
  bindSplitPane();
  bindQuickOpen();
  bindPublishDialog({ syncSource: syncSourceModeIfOpen });
  $('#sourceModeBtn')?.addEventListener('click', () => toggleSourceMode());
  syncFloatingRight();

  let refreshTimer = null;
  const scheduleRefresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshOutline();
      refreshStats();
      syncFloatingRight();
    }, 120);
  };

  const attachHostObserver = () => {
    const host = $('#pmHost');
    if (!host) return false;
    const mo = new MutationObserver(scheduleRefresh);
    mo.observe(host, { childList: true, subtree: true, characterData: true });
    scheduleRefresh();
    return true;
  };
  if (!attachHostObserver()) {
    const waitMo = new MutationObserver(() => {
      if (attachHostObserver()) waitMo.disconnect();
    });
    waitMo.observe(document.body, { childList: true, subtree: true });
  }

  const col = getNoteColumn();
  if (col) {
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(syncFloatingRight).observe(col);
    }
    col.addEventListener('scroll', updateActiveOutline, { passive: true });
  }
  window.addEventListener('resize', syncFloatingRight, { passive: true });
  document.addEventListener('alongside:workspace-view', syncFloatingRight);
  document.addEventListener('alongside:workspace-revision', scheduleRefresh);
  // Scraps only change through their own actions or when switching notes.
  document.addEventListener('alongside:page', renderScrapList);

  let twTimer = null;
  const scheduleTypewriter = () => {
    if (!typewriterOn) return;
    clearTimeout(twTimer);
    twTimer = setTimeout(centerCaretInColumn, 60);
  };
  document.addEventListener('keyup', e => {
    if (e.target?.closest?.('#pmHost .ProseMirror')) scheduleTypewriter();
  });
  document.addEventListener('input', e => {
    if (e.target?.closest?.('#pmHost .ProseMirror')) scheduleTypewriter();
  });
}
