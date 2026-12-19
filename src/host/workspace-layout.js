import { $ } from './dom.js';

const DESKTOP_QUERY = '(min-width: 901px)';
const SPLIT_KEY = 'alongside.workspace.split';
const AI_HIDDEN_KEY = 'alongside.workspace.aiHidden';
let aiHidden = false;
const activeRightDocks = new Map();

function readAiHidden() {
  try { return localStorage.getItem(AI_HIDDEN_KEY) === '1'; } catch { return false; }
}

function updateToggleAiBtn() {
  const btn = $('#toggleAiBtn');
  if (!btn) return;
  btn.classList.toggle('on', !aiHidden);
  btn.setAttribute('aria-pressed', String(!aiHidden));
}
const MIN_NOTE = 300;
const MIN_CHAT = 360;

function readSplit() {
  const value = Number.parseFloat(localStorage.getItem(SPLIT_KEY) || '');
  return Number.isFinite(value) ? value : null;
}

function clampSplit(value, width) {
  const min = Math.min(MIN_NOTE, Math.max(160, width - MIN_CHAT));
  const max = Math.max(min, width - Math.min(MIN_CHAT, Math.max(160, width - MIN_NOTE)));
  return Math.round(Math.min(max, Math.max(min, value)));
}

function applySplit(shell, noteWidth, persist = true) {
  const width = shell.getBoundingClientRect().width;
  const clamped = clampSplit(noteWidth, width);
  // Publish on the root so body-level overlays (materials drawer) can share the same split.
  document.documentElement.style.setProperty('--workspace-note-width', `${clamped}px`);
  shell.style.gridTemplateColumns = `${clamped}px minmax(0, 1fr)`;
  if (persist) localStorage.setItem(SPLIT_KEY, String(clamped));
  const divider = $('#workspaceDivider');
  if (divider) divider.setAttribute('aria-valuenow', String(clamped));
  return clamped;
}

/* 两栏里右侧的资料抽屉不再有自己的固定宽度：拖动它的左缘等于拖动中缝，
   所以宽度改动统一落到分栏上，正文列与抽屉始终严丝合缝。 */
export function setNoteWidth(value, persist = true) {
  const shell = $('#workspaceShell');
  if (!shell) return null;
  return applySplit(shell, value, persist);
}

function bindDivider(shell) {
  const divider = $('#workspaceDivider');
  if (!divider || divider.dataset.bound === 'true') return;
  divider.dataset.bound = 'true';
  let dragging = false;

  const move = event => {
    if (!dragging) return;
    const point = event.touches?.[0] || event;
    applySplit(shell, point.clientX);
    event.preventDefault();
  };
  const end = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('workspace-resizing');
    divider.releasePointerCapture?.(divider._pointerId);
  };

  divider.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    dragging = true;
    divider._pointerId = event.pointerId;
    divider.setPointerCapture?.(event.pointerId);
    document.body.classList.add('workspace-resizing');
    event.preventDefault();
  });
  divider.addEventListener('pointermove', move);
  divider.addEventListener('pointerup', end);
  divider.addEventListener('pointercancel', end);
  divider.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const width = shell.getBoundingClientRect().width;
    const current = shell.querySelector('.workspace-note-column')?.getBoundingClientRect().width || width * .4;
    const next = event.key === 'Home' ? MIN_NOTE : event.key === 'End' ? width - MIN_CHAT : current + (event.key === 'ArrowRight' ? 24 : -24);
    applySplit(shell, next);
    event.preventDefault();
  });
}

function syncSplit(shell) {
  if (!window.matchMedia(DESKTOP_QUERY).matches) return;
  const hasDock = activeRightDocks.size > 0;
  shell.dataset.aiHidden = aiHidden ? 'true' : 'false';
  shell.dataset.rightDock = hasDock ? 'true' : 'false';
  updateToggleAiBtn();
  if (aiHidden && !hasDock) {
    shell.style.gridTemplateColumns = '1fr';
    document.documentElement.style.setProperty('--workspace-note-width', '100%');
    document.dispatchEvent(new CustomEvent('alongside:workspace-view', { detail: 'note' }));
    return;
  }
  const saved = readSplit();
  if (saved != null) {
    applySplit(shell, saved, false);
  } else {
    /* 设计说明：空笔记先聊（对话栏宽），写进内容后笔记变宽；手动拖过就固定下来。 */
    const written = (document.querySelector('.bn-editor')?.textContent || '').trim().length > 0;
    applySplit(shell, shell.getBoundingClientRect().width * (written ? .48 : .38), false);
  }
  document.dispatchEvent(new CustomEvent('alongside:workspace-view', { detail: hasDock ? 'split' : 'chat' }));
}

export function isAiPanelHidden() { return aiHidden; }

export function toggleAiPanel(force, persist = true) {
  const next = typeof force === 'boolean' ? force : !aiHidden;
  aiHidden = next;
  if (persist) {
    try { localStorage.setItem(AI_HIDDEN_KEY, aiHidden ? '1' : '0'); } catch {}
  }
  const shell = $('#workspaceShell');
  if (shell) syncSplit(shell);
  return aiHidden;
}

export function setRightDockActive(key, active, onDeactivate = null) {
  if (!key) return;
  if (active) {
    for (const [otherKey, closeFn] of Array.from(activeRightDocks.entries())) {
      if (otherKey !== key) {
        activeRightDocks.delete(otherKey);
        if (typeof closeFn === 'function') { try { closeFn(); } catch {} }
      }
    }
    activeRightDocks.set(key, typeof onDeactivate === 'function' ? onDeactivate : null);
  } else {
    activeRightDocks.delete(key);
  }
  const shell = $('#workspaceShell');
  if (shell) syncSplit(shell);
}

function setView(view) {
  const shell = $('#workspaceShell');
  if (!shell) return;
  shell.dataset.chatView = view;
  shell.querySelectorAll('[data-workspace-view]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.workspaceView === view));
  });
  const bubble = $('#bubble');
  if (bubble && !window.matchMedia(DESKTOP_QUERY).matches) {
    bubble.style.display = view === 'chat' ? 'flex' : 'none';
  }
  document.dispatchEvent(new CustomEvent('alongside:workspace-view', { detail: view }));
}

export function bindWorkspaceLayout() {
  const shell = $('#workspaceShell');
  if (!shell) return;
  aiHidden = readAiHidden();
  $('#toggleAiBtn')?.addEventListener('click', () => toggleAiPanel());
  shell.querySelectorAll('[data-workspace-view]').forEach(button => {
    button.addEventListener('click', () => setView(button.dataset.workspaceView));
  });
  bindDivider(shell);
  const media = window.matchMedia(DESKTOP_QUERY);
  const sync = () => {
    const bubble = $('#bubble');
    const orb = $('#orb');
    if (media.matches) {
      shell.dataset.chatView = 'chat';
      if (bubble) bubble.style.removeProperty('display');
      if (orb) orb.style.setProperty('display', 'none', 'important');
      syncSplit(shell);
    } else {
      shell.style.removeProperty('grid-template-columns');
      document.documentElement.style.removeProperty('--workspace-note-width');
      setView(shell.dataset.chatView === 'chat' ? 'chat' : 'note');
    }
  };
  media.addEventListener?.('change', sync);
  window.addEventListener('resize', () => { if (media.matches) syncSplit(shell); });
  /* 文档落地后才知道这页有没有字：没有手动分栏时，按内容重新配比一次。 */
  window.addEventListener('alongside:ready', () => { if (media.matches && readSplit() == null) syncSplit(shell); });
  sync();
}

export { setView };
