/* 全局快捷键与分区全选（避免右键/Ctrl+A 选中右侧 Agent 面板，确保全选后 Delete 可直接清空当前页） */
import * as editorAdapter from './editor-adapter.js';
import { $, bInput, bThread, bubble, el } from './dom.js';
import { t } from './i18n.js';
import { state } from './state.js';
import { toggleBubble } from './bubble.js';
import { turnNotePage } from './note-pages.js';
import { cutToScrap, isSourceMode, openFindBar, syncSourceModeIfOpen, toggleOutline, toggleSourceMode, zoomIn, zoomOut, zoomReset } from './writing-craft.js';
import { toggleAiPanel } from './workspace-layout.js';
import { toggleQuickOpen } from './quick-open.js';
import { openPublishDialog } from './publish-dialog.js';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
const MOD = IS_MAC ? '⌘' : 'Ctrl';

const SHORTCUT_GROUPS = [
  {
    title: '笔记与页面',
    items: [
      [`${MOD} + K`, '全库快速搜索与跳转'],
      [`${MOD} + S`, '保存当前页到数据库'],
      [`${MOD} + N`, '在当前笔记新开一页'],
      [`${MOD} + Alt + ← / →`, '上一页 / 下一页（亦支持 Ctrl+PageUp/Down）'],
      [`${MOD} + Shift + O`, '打开 / 关闭书架笔记'],
      [`${MOD} + Shift + M`, '导入 Markdown / ZIP'],
      [`${MOD} + Shift + E`, '导出 Markdown（ZIP）'],
      [`${MOD} + P`, '打印 / 存为 PDF'],
    ],
  },
  {
    title: '编辑与全选',
    items: [
      [`${MOD} + F / ${MOD} + H`, '当前页查找 / 查找并替换'],
      [`${MOD} + Shift + T`, '展开 / 收起文档大纲'],
      [`${MOD} + + / - / 0`, '视图放大 / 缩小 / 实际大小（不改字号）'],
      [`${MOD} + Shift + /`, '切换 Markdown 源码 / 预览模式'],
      [`${MOD} + Shift + X / Alt + X`, '剪入废稿箱（保留可随时回插）'],
      [`${MOD} + Shift + C`, '打开发布排版与一键复制'],
      [`${MOD} + A`, '分区全选（主页面仅选当前页，按 Delete 可清空）'],
      [`${MOD} + Z / ${MOD} + Shift + Z`, '撤销 / 重做'],
      [`${MOD} + B / I / U`, '加粗 / 斜体 / 下划线'],
    ],
  },
  {
    title: 'Agent 与面板',
    items: [
      [`${MOD} + L`, '聚焦 Agent 输入框（已在输入框时切回正文）'],
      [`${MOD} + \\`, '收起 / 展开右侧 Agent 面板'],
      [`${MOD} + Shift + F`, '搜索对话'],
      [`${MOD} + Shift + H`, '打开 / 关闭来路历史'],
      [`${MOD} + Shift + R`, '打开 / 关闭参考资料'],
      [`${MOD} + Shift + D`, '切换专注模式（Esc 退出）'],
      [`${MOD} + ,`, '打开 / 关闭设置'],
      [`${MOD} + /`, '打开 / 关闭快捷键速查'],
    ],
  },
];

function selectElementContents(node) {
  if (!node) return false;
  try {
    const range = document.createRange();
    range.selectNodeContents(node);
    const sel = window.getSelection();
    if (!sel) return false;
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  } catch { return false; }
}

const isAnyField = n => !!(n && /^(INPUT|TEXTAREA)$/i.test(n.tagName) && !n.disabled);

export function selectAllInScope(explicitTarget = null) {
  const target = (explicitTarget?.nodeType === 1 ? explicitTarget : null)
    || (window.__alongsideContextTarget?.nodeType === 1 ? window.__alongsideContextTarget : null)
    || document.activeElement;

  const field = target ? target.closest?.('input,textarea') : (isAnyField(document.activeElement) ? document.activeElement : null);
  if (isAnyField(field)) {
    field.focus();
    try { field.select(); return true; } catch {}
  }
  if (target?.closest?.('#referenceReader')) {
    return selectElementContents(document.querySelector('#referenceReader #readerContent'));
  }
  const openDialog = document.querySelector('dialog[open]');
  if (openDialog && (!target || openDialog.contains(target))) return selectElementContents(openDialog);
  if (target?.closest?.('#bubble, .bubble, #bThread')) {
    return selectElementContents(bThread || target.closest('#bubble, .bubble'));
  }
  const sidePanel = target?.closest?.('#settings.open, #historyDrawer.open, #materialsPanel:not([hidden]), #bookshelfView:not([hidden])');
  if (sidePanel) return selectElementContents(sidePanel);

  if (editorAdapter.selectAll()) return true;
  const pmEl = document.querySelector('#workspace .ProseMirror, .bn-editor .ProseMirror');
  if (pmEl) { pmEl.focus(); return selectElementContents(pmEl); }
  return false;
}

let helpDialog = null;
export function openShortcutsHelp() {
  if (helpDialog?.open) return;
  toggleShortcutsHelp();
}

export function toggleShortcutsHelp() {
  if (helpDialog?.open) { helpDialog.close(); return; }
  if (!helpDialog) {
    helpDialog = el('dialog', 'shortcuts-dialog');
    helpDialog.setAttribute('aria-label', t('快捷键指南'));
    Object.assign(helpDialog.style, {
      padding: '20px 24px', borderRadius: '14px', border: '1px solid var(--line, #e2e0d8)',
      background: 'var(--paper)', color: 'var(--ink, #1f1f1f)', maxWidth: '520px',
      width: 'calc(100vw - 32px)', boxShadow: '0 18px 48px rgba(0,0,0,0.18)', fontSize: '13px', lineHeight: '1.5',
    });
    const head = el('div');
    Object.assign(head.style, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' });
    const h = el('strong', '', t('快捷键指南')); h.style.fontSize = '15px';
    const closeBtn = el('button', 'icon-btn', '✕');
    closeBtn.type = 'button'; closeBtn.setAttribute('aria-label', t('关闭'));
    closeBtn.onclick = () => helpDialog.close();
    head.append(h, closeBtn); helpDialog.append(head);
    for (const group of SHORTCUT_GROUPS) {
      const gt = el('div', '', t(group.title));
      Object.assign(gt.style, { fontWeight: '600', color: 'var(--ink-2, #555)', margin: '12px 0 6px', fontSize: '12px' });
      helpDialog.append(gt);
      for (const [key, desc] of group.items) {
        const row = el('div');
        Object.assign(row.style, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', padding: '4px 0', borderBottom: '1px dashed var(--line, #eceae2)' });
        const k = el('kbd', '', key);
        Object.assign(k.style, {
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '11.5px',
          padding: '2px 7px', borderRadius: '6px', border: '1px solid var(--line, #d8d5cc)',
          background: 'var(--bg)', whiteSpace: 'nowrap', flexShrink: '0',
        });
        row.append(el('span', '', t(desc)), k);
        helpDialog.append(row);
      }
    }
    helpDialog.addEventListener('click', e => { if (e.target === helpDialog) helpDialog.close(); });
    document.body.append(helpDialog);
  }
  helpDialog.showModal();
}

function stepPage(delta) {
  const list = state.pageList || [];
  if (list.length <= 1) return;
  const idx = list.findIndex(p => p.page_id === state.pageId);
  const next = idx >= 0 ? list[idx + delta] : null;
  if (next) turnNotePage('open', next.page_id);
}

function focusAgentOrEditor() {
  if (document.activeElement === bInput) { editorAdapter.focus(); return; }
  if (state.collapsed || bubble?.classList.contains('minimized')) toggleBubble(true);
  bInput?.focus();
}

const hasBlockingDialog = () => { const d = document.querySelector('dialog[open]'); return !!(d && d !== helpDialog); };

export function bindShortcuts() {
  if (typeof window !== 'undefined') window.__alongsideSelectAll = selectAllInScope;
  const scBtn = $('#shortcutsSettings');
  if (scBtn) scBtn.addEventListener('click', () => { $('#settings')?.classList.remove('open'); openShortcutsHelp(); });
  document.addEventListener('alongside:locale', () => {
    if (helpDialog) { const wasOpen = helpDialog.open; helpDialog.remove(); helpDialog = null; if (wasOpen) openShortcutsHelp(); }
  });
  document.addEventListener('contextmenu', e => { window.__alongsideContextTarget = e.target || null; }, true);
  document.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey) return;
    const tEl = e.target instanceof Element ? e.target : null;
    if (!tEl || tEl.closest('#pmHost, button, a, input, textarea, select, [role=button], .topbar, .fmt-bar, dialog, .wc-findbar, .wc-outline-wrap, .wc-status-wrap')) return;
    editorAdapter.clearSelection();
  });
  document.addEventListener('keydown', e => {
    if (e.isComposing || (!e.ctrlKey && !e.metaKey && e.keyCode === 229)) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!isAnyField(e.target) && !hasBlockingDialog() && editorAdapter.clearIfAllSelected()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && ((e.key || '').toLowerCase() === 'x' || e.code === 'KeyX')) {
      if (isAnyField(e.target) || isSourceMode() || hasBlockingDialog()) return;
      e.preventDefault(); e.stopPropagation(); cutToScrap(); return;
    }
    const mod = IS_MAC ? (e.metaKey && !e.ctrlKey) : (e.ctrlKey && !e.metaKey);
    if (!mod) return;
    const key = (e.key || '').toLowerCase();

    if (key === 'a' && !e.shiftKey && !e.altKey) {
      if (isAnyField(e.target)) return;
      e.preventDefault(); e.stopPropagation();
      selectAllInScope(e.target);
      return;
    }
    if ((key === '/' || e.code === 'Slash') && !e.shiftKey && !e.altKey) {
      if (hasBlockingDialog()) return;
      e.preventDefault(); toggleShortcutsHelp(); return;
    }
    if (hasBlockingDialog()) return;
    if ((key === '=' || key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd') && !e.altKey) { e.preventDefault(); zoomIn(); return; }
    if ((key === '-' || key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract') && !e.altKey) { e.preventDefault(); zoomOut(); return; }
    if ((key === '0' || e.code === 'Digit0' || e.code === 'Numpad0') && !e.shiftKey && !e.altKey) { e.preventDefault(); zoomReset(); return; }
    if (key === 'f' && !e.shiftKey && !e.altKey) { e.preventDefault(); openFindBar(false); return; }
    if (key === 'h' && !e.shiftKey && !e.altKey) { e.preventDefault(); openFindBar(true); return; }
    if (key === 's' && !e.shiftKey && !e.altKey) { e.preventDefault(); if (syncSourceModeIfOpen()) editorAdapter.settle().then(() => $('#archiveNoteBtn')?.click(), () => {}); else $('#archiveNoteBtn')?.click(); return; }
    if (key === 'n' && !e.shiftKey && !e.altKey) { e.preventDefault(); $('#newNoteBtn')?.click(); return; }
    if ((e.altKey && !e.shiftKey && e.key === 'ArrowLeft') || (!e.altKey && !e.shiftKey && e.key === 'PageUp')) { e.preventDefault(); stepPage(-1); return; }
    if ((e.altKey && !e.shiftKey && e.key === 'ArrowRight') || (!e.altKey && !e.shiftKey && e.key === 'PageDown')) { e.preventDefault(); stepPage(1); return; }
    if (key === 'l' && !e.shiftKey && !e.altKey) { e.preventDefault(); focusAgentOrEditor(); return; }
    if (key === 'k' && !e.shiftKey && !e.altKey) { e.preventDefault(); toggleQuickOpen(); return; }
    if ((key === '\\' || e.code === 'Backslash') && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (window.innerWidth >= 901) toggleAiPanel();
      else toggleBubble();
      return;
    }
    if ((key === ',' || e.code === 'Comma') && !e.shiftKey && !e.altKey) { e.preventDefault(); $('#settingsBtn')?.click(); return; }
    if (e.shiftKey && !e.altKey) {
      if (key === 'o') { e.preventDefault(); $('#bookshelfBtn')?.click(); return; }
      if (key === 'h') { e.preventDefault(); $('#historyBtn')?.click(); return; }
      if (key === 'r') { e.preventDefault(); $('#referencesBtn')?.click(); return; }
      if (key === 'f') { e.preventDefault(); if (state.collapsed || bubble?.classList.contains('minimized')) toggleBubble(true); $('#chatSearchToggle')?.click(); return; }
      if (key === 'm') { e.preventDefault(); $('#loadMdBtn')?.click(); return; }
      if (key === 'e') { e.preventDefault(); $('#saveMdBtn')?.click(); return; }
      if (key === 't') { e.preventDefault(); toggleOutline(); return; }
      if (key === 'd') { e.preventDefault(); $('#focusBtn')?.click(); return; }
      if (key === '/' || key === '?' || e.code === 'Slash') { e.preventDefault(); toggleSourceMode(); return; }
      if (key === 'x' || e.code === 'KeyX') { if (isAnyField(e.target) || isSourceMode()) return; e.preventDefault(); e.stopPropagation(); cutToScrap(); return; }
      if (key === 'c' || e.code === 'KeyC') { if (isAnyField(e.target)) return; e.preventDefault(); e.stopPropagation(); openPublishDialog(); return; }
    }
  }, true);
}
