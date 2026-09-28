'use strict';
const { Menu } = require('electron');

// Native roles preserve Chromium selection, rich clipboard formats and the
// editor's normal copy/cut/paste handlers; no DOM replacement or renderer IPC.
function installContextMenu(win){
  let request = 0;
  win.webContents.on('context-menu', async (_event, params) => {
    const current = ++request;
    const contents = win.webContents;
    const url = contents.getURL();
    let ticket = null,linkTicket = null;
    try{
      ticket = await contents.executeJavaScript(`window.__alongsideSelectionMenu?.capture(${JSON.stringify(params.x)},${JSON.stringify(params.y)})`);
      linkTicket = await contents.executeJavaScript(`window.__alongsidePageLinksMenu?.capture(${JSON.stringify(params.x)},${JSON.stringify(params.y)})`);
    }catch{} // Images and other child documents have no discussion controller.
    if(win.isDestroyed() || contents.isDestroyed() || current!==request || contents.getURL()!==url)return;
    const discuss = action => {
      if(contents.isDestroyed() || contents.getURL()!==url)return;
      contents.executeJavaScript(`window.__alongsideSelectionMenu?.run(${JSON.stringify(ticket)},${JSON.stringify(action)})`).catch(()=>{});
    };
    const insertLink = () => {
      if(contents.isDestroyed() || contents.getURL()!==url)return;
      contents.executeJavaScript(`window.__alongsidePageLinksMenu?.run(${JSON.stringify(linkTicket)})`).catch(()=>{});
    };
    const flags = params.editFlags;
    const editable = params.isEditable;
    const menu = Menu.buildFromTemplate([
      ...(typeof linkTicket==='string' && /^[a-f0-9]{32}$/.test(linkTicket) ? [
        {label:'插入双向链接…',click:insertLink}, {type:'separator'},
      ] : []),
      ...(typeof ticket==='string' && /^[a-f0-9]{32}$/.test(ticket) ? [
        {label:'聊聊这句', click:()=>discuss('chat')},
        {label:'说不清这里', click:()=>discuss('unclear')},
        {type:'separator'},
      ] : []),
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
