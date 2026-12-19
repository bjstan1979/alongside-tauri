/* 并肩 Tauri 2 初始化脚本（替代 electron/preload.js + context-menu.js 捕获端） */
(function () {
  'use strict';
  const BASE_ORIGIN = __ALONGSIDE_BASE_JSON__;
  const BRIDGE_TOKEN = __ALONGSIDE_TOKEN_JSON__;
  if (location.origin !== BASE_ORIGIN) return;

  try {
    if (BRIDGE_TOKEN && localStorage.getItem('alongside_bridge_token') !== BRIDGE_TOKEN) {
      localStorage.setItem('alongside_bridge_token', BRIDGE_TOKEN);
    }
  } catch (_) {}

  const invoke = (cmd, args) => {
    const t = window.__TAURI__;
    if (t && t.core && typeof t.core.invoke === 'function') {
      return t.core.invoke(cmd, args || {});
    }
    const ti = window.__TAURI_INTERNALS__;
    if (ti && typeof ti.invoke === 'function') {
      return ti.invoke(cmd, args || {});
    }
    return Promise.reject(new Error('Tauri IPC unavailable'));
  };

  window.alongsideDesktop = {
    selectionMenu: true,
    pickFolder: (title) => invoke('pick_folder', { title: typeof title === 'string' ? title : null }),
    pickImportFile: (title) => invoke('pick_import_file', { title: typeof title === 'string' ? title : null }),
    readImportFile: (filePath) => invoke('read_import_file', { filePath: String(filePath || '') }),
    readLocalImage: (basePath, imageRef) => invoke('read_local_image', { basePath: String(basePath || ''), imageRef: String(imageRef || '') }),
    openFolder: (dirPath) => invoke('open_folder', { dirPath: String(dirPath || '') }),
    relaunch: () => invoke('relaunch_app'),
  };

  window.__alongsideFetchImage = (url) => invoke('fetch_image', { url: String(url || '') });

  window.__alongsidePasteFromClipboard = async (plainOnly) => {
    try {
      const target = document.activeElement;
      if (!plainOnly && document.execCommand('paste')) return;
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text && target === document.activeElement) document.execCommand('insertText', false, text);
      }
    } catch (_) {}
  };

  window.addEventListener('contextmenu', (e) => {
    const x = e.clientX, y = e.clientY;
    const el = document.elementFromPoint(x, y);
    window.__alongsideContextTarget = el || e.target || null;
    const field = el?.closest?.('textarea,input');
    const editable = field
      ? !field.readOnly && !field.disabled && /^(textarea|text|search|password|email|url|tel|number)$/i.test(field.type)
      : !!el?.isContentEditable;
    const readerSelectAll = !!el?.closest?.('#referenceReader');
    let ticket = null, linkTicket = null, mediaTicket = null;
    try { ticket = window.__alongsideSelectionMenu?.capture(x, y) || null; } catch (_) {}
    try { linkTicket = window.__alongsidePageLinksMenu?.capture(x, y) || null; } catch (_) {}
    try { mediaTicket = window.__alongsideMediaMenu?.capture(x, y) || null; } catch (_) {}
    const hasSel = field && field.selectionStart != null
      ? field.selectionEnd > field.selectionStart
      : String(getSelection() || '').length > 0;
    const payload = {
      ticket, linkTicket, mediaTicket, readerSelectAll, editable,
      canCut: editable && hasSel, canCopy: hasSel, canPaste: editable, canSelectAll: true,
    };
    e.preventDefault();
    invoke('show_context_menu', { payload }).catch((err) => {
      try { console.warn('[alongside-tauri] show_context_menu failed, falling back to DOM menu:', err); } catch (_) {}
      try { window.__alongsideFallbackContextMenu?.(e, payload); } catch (_) {}
    });
  }, true);
})();
