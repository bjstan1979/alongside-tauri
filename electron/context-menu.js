'use strict';
const { Menu } = require('electron');

// Native roles preserve Chromium selection, rich clipboard formats and the
// editor's normal copy/cut/paste handlers; no DOM replacement or renderer IPC.
function installContextMenu(win){
  win.webContents.on('context-menu', (_event, params) => {
    const flags = params.editFlags;
    const editable = params.isEditable;
    const menu = Menu.buildFromTemplate([
      { role:'cut', label:'剪切', enabled:editable && flags.canCut },
      { role:'copy', label:'复制', enabled:flags.canCopy },
      { role:'paste', label:'粘贴', enabled:editable && flags.canPaste },
      { role:'pasteAndMatchStyle', label:'粘贴为纯文本', enabled:editable && flags.canPaste },
      { type:'separator' },
      { role:'selectAll', label:'全选', enabled:flags.canSelectAll },
    ]);
    menu.popup({ window:win });
  });
}
module.exports = { installContextMenu };
