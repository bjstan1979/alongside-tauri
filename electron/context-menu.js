'use strict';
const { Menu } = require('electron');

/* 媒体块（image/audio/video/file）：PM NodeSelection 不受 Chromium editFlags 管辖，
   role cut/copy 对它恒灰。capture 探到媒体块时改出块操作菜单——动作回传页面侧
   __alongsideMediaMenu.run 执行（复制/剪切写剪贴板+删块、上移/下移/删除）。 */
const isTicket = v => typeof v==='string' && /^[a-f0-9]{32}$/.test(v);   /* 令牌判据单一事实源（OCR#3：三处重复） */

function mediaTemplate(tickets, win, url){
  const media = isTicket(tickets.media);
  if(!media) return null;
  const run = action => {
    const contents = win.webContents;
    if(contents.isDestroyed() || contents.getURL()!==url) return;
    contents.executeJavaScript(`window.__alongsideMediaMenu?.run(${JSON.stringify(tickets.media)},${JSON.stringify(action)})`).catch(()=>{});
  };
  return Menu.buildFromTemplate([
    {label:'复制', click:()=>run('copy')},
    {label:'剪切', click:()=>run('cut')},
    {type:'separator'},
    {label:'上移', click:()=>run('up')},
    {label:'下移', click:()=>run('down')},
    {type:'separator'},
    {label:'删除', click:()=>run('delete')},
  ]);
}

// Native roles preserve Chromium selection, rich clipboard formats and the
// editor's normal copy/cut/paste handlers; no DOM replacement or renderer IPC.
function installContextMenu(win){
  let request = 0;
  win.webContents.on('context-menu', async (_event, params) => {
    const current = ++request;
    const contents = win.webContents;
    const url = contents.getURL();
    /* 三个令牌都必须逐事件局部（OCR#2）：capture 链中途被拒时，跨事件残留的
       旧媒体令牌会给非媒体目标弹出块操作菜单，点击「删除」作用于上一次右键
       的块——菜单作用到错误目标。 */
    let ticket = null,linkTicket = null,mediaTicket = null;
    try{
      ticket = await contents.executeJavaScript(`window.__alongsideSelectionMenu?.capture(${JSON.stringify(params.x)},${JSON.stringify(params.y)})`);
      linkTicket = await contents.executeJavaScript(`window.__alongsidePageLinksMenu?.capture(${JSON.stringify(params.x)},${JSON.stringify(params.y)})`);
      mediaTicket = await contents.executeJavaScript(`window.__alongsideMediaMenu?.capture(${JSON.stringify(params.x)},${JSON.stringify(params.y)})`);
    }catch{} // Images and other child documents have no discussion controller.
    if(win.isDestroyed() || contents.isDestroyed() || current!==request || contents.getURL()!==url)return;
    /* menu 必须先于媒体分支赋值：此前媒体分支引用尚未初始化的 const menu
       → TDZ ReferenceError → async 处理器静默拒绝 → 右键媒体任何菜单都不弹。 */
    let menu = mediaTemplate({media:mediaTicket}, win, url);
    if(menu){ menu.popup({ window:win }); return; }
    const discuss = action => {
      if(contents.isDestroyed() || contents.getURL()!==url)return;
      contents.executeJavaScript(`window.__alongsideSelectionMenu?.run(${JSON.stringify(ticket)},${JSON.stringify(action)})`).catch(()=>{});
    };
    const paragraphAction = action => {
      if(contents.isDestroyed() || contents.getURL()!==url)return;
      contents.executeJavaScript(`window.__alongsidePageLinksMenu?.run(${JSON.stringify(linkTicket)},${JSON.stringify(action)})`).catch(()=>{});
    };
    const flags = params.editFlags;
    const editable = params.isEditable;
    /* 资料阅读器浮窗（2026-10-06 用户报告）：role:'selectAll' 是 webContents 全页选中，
       会把 reader 之外的编辑器/聊天一并选进去。右键落在 reader 内时改执行
       #readerContent 范围的 Range 全选——PDF(canvas 无文本)与 EPUB 原样式帧(sandbox iframe)
       的内容不越界选入，但选区也绝不波及正文编辑器与聊天。 */
    let readerSelectAll = null;
    try{
      readerSelectAll = await contents.executeJavaScript(`(() => {
        const el = document.elementFromPoint(${JSON.stringify(params.x)}, ${JSON.stringify(params.y)});
        return !!(el && el.closest && el.closest('#referenceReader'));
      })()`);
    }catch{}
    if(win.isDestroyed() || contents.isDestroyed() || current!==request || contents.getURL()!==url)return;
    const selectAllItem = readerSelectAll
      ? { label:'全选', click:()=>{
          if(contents.isDestroyed() || contents.getURL()!==url)return;
          contents.executeJavaScript(`(() => {
            const root = document.querySelector('#readerContent');
            if(!root) return;
            const range = document.createRange();
            range.selectNodeContents(root);
            const sel = getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
          })()`).catch(()=>{});
        } }
      : { role:'selectAll', label:'全选', enabled:flags.canSelectAll };
    menu = Menu.buildFromTemplate([
      ...(isTicket(linkTicket) ? [
        {label:'查看这段的来路',click:()=>paragraphAction('history')},
        {label:'插入双向链接…',click:()=>paragraphAction('link')}, {type:'separator'},
      ] : []),
      ...(isTicket(ticket) ? [
        {label:'聊聊这句', click:()=>discuss('chat')},
        {label:'说不清这里', click:()=>discuss('unclear')},
        {type:'separator'},
      ] : []),
      { role:'cut', label:'剪切', enabled:editable && flags.canCut },
      { role:'copy', label:'复制', enabled:flags.canCopy },
      { role:'paste', label:'粘贴', enabled:editable && flags.canPaste },
      { role:'pasteAndMatchStyle', label:'粘贴为纯文本', enabled:editable && flags.canPaste },
      { type:'separator' },
      selectAllItem,
    ]);
    menu.popup({ window:win });
  });
}
module.exports = { installContextMenu };
