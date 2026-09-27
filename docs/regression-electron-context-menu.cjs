'use strict';
// Run with Electron (not Node). Uses only a disposable window and fixture page.
const { app, BrowserWindow, Menu, clipboard, ClipboardItem } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-menu-')));
const { installContextMenu } = require(app.commandLine.getSwitchValue('context-menu-module') || '../electron/context-menu.js');
app.on('browser-window-created', (_event, win) => installContextMenu(win));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let shown;
const popup = Menu.prototype.popup;
Menu.prototype.popup = function(options){ shown = this; return popup.call(this, options); };
async function openMenu(win, selector, select = false){
  shown = null;
  const point = await win.webContents.executeJavaScript(`(() => {
    const e = document.querySelector(${JSON.stringify(selector)});e.focus();
    if(${select}){if(e.select)e.select();else{const r=document.createRange();r.selectNodeContents(e);const s=getSelection();s.removeAllRanges();s.addRange(r);}}
    const r=e.getBoundingClientRect();return {x:Math.round(r.left+8),y:Math.round(r.top+8)};
  })()`);
  await delay(80);
  win.webContents.sendInputEvent({type:'mouseDown',button:'right',clickCount:1,...point});
  win.webContents.sendInputEvent({type:'mouseUp',button:'right',clickCount:1,...point});
  for(let i=0;i<40&&!shown;i++)await delay(50);
  assert.ok(shown, 'right click must create a native menu');
  return shown;
}
async function invoke(menu, role, win){
  const item = menu.items.find(item => item.role?.toLowerCase() === role.toLowerCase());
  assert.ok(item?.enabled, role + ' must be enabled');
  menu.closePopup(win);win.focus();win.webContents.focus();
  item.click({}, win, win.webContents);
  await delay(100);
}
(async()=>{
  await app.whenReady();
  const win = new BrowserWindow({width:650,height:500,show:true});
  // Preserve the user's clipboard, including rich formats, while checking native roles.
  const saved = await Promise.all((await clipboard.read()).map(async item =>
    new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type => [type, await item.getType(type)]))))));
  try{
    await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<textarea id="chat">chat text</textarea><input id="setting" value="setting text"><div id="note" contenteditable="true" style="margin:20px;padding:10px">note text</div><p id="reply" tabindex="0">assistant reply</p><input id="password" type="password" value="secret"><div id="blank" style="height:50px"></div>'));
    win.focus();
    for(const [selector,expected] of [['#chat','chat text'],['#setting','setting text'],['#note','note text'],['#reply','assistant reply']]){
      const menu=await openMenu(win,selector,true);
      await invoke(menu,'copy',win);assert.equal(await clipboard.readText(),expected);
      if(selector==='#reply')assert.equal(menu.items.find(x=>x.role==='paste').enabled,false);
    }
    for(const selector of ['#chat','#setting','#note']){
      const menu=await openMenu(win,selector,true);
      await invoke(menu,'cut',win);
      assert.equal(await win.webContents.executeJavaScript(`document.querySelector('${selector}').value ?? document.querySelector('${selector}').textContent`),'');
      await clipboard.writeText('pasted text');
      await invoke(await openMenu(win,selector),'paste',win);
      assert.equal(await win.webContents.executeJavaScript(`document.querySelector('${selector}').value ?? document.querySelector('${selector}').textContent`),'pasted text');
    }
    await clipboard.write([new ClipboardItem({'text/plain':'plain text','text/html':'<b>plain text</b>'})]);
    await invoke(await openMenu(win,'#note',true),'pasteAndMatchStyle',win);
    assert.equal(await win.webContents.executeJavaScript("document.querySelector('#note').textContent"),'plain text');
    assert.equal(await win.webContents.executeJavaScript("!!document.querySelector('#note b')"),false);
    await invoke(await openMenu(win,'#chat'),'selectAll',win);
    assert.equal(await win.webContents.executeJavaScript("document.querySelector('#chat').selectionEnd-document.querySelector('#chat').selectionStart"),11);
    const password=await openMenu(win,'#password',true);
    assert.equal(password.items.find(x=>x.role==='copy').enabled,false);password.closePopup(win);
    const blank=await openMenu(win,'#blank');assert.equal(blank.items.find(x=>x.role==='paste').enabled,false);blank.closePopup(win);
    const child=new BrowserWindow({parent:win,width:300,height:200});
    await child.loadURL('data:text/html,<p id="reply" tabindex="0">child text</p>');
    await invoke(await openMenu(child,'#reply',true),'copy',child);assert.equal(await clipboard.readText(),'child text');child.destroy();
    await win.webContents.executeJavaScript(`window.__alongsideSelectionMenu={
      capture:(x,y)=>document.elementFromPoint(x,y)?.closest('#note') && getSelection().toString() ? 'a'.repeat(32) : null,
      run:(ticket,action)=>{window.lastDiscussion={ticket,action};}
    };void 0`);
    for(const [label,action] of [['聊聊这句','chat'],['说不清这里','unclear']]){
      const menu=await openMenu(win,'#note',true),item=menu.items.find(item=>item.label===label);
      assert.ok(item, 'editor selection must offer '+label);menu.closePopup(win);item.click({},win,win.webContents);await delay(100);
      assert.deepEqual(await win.webContents.executeJavaScript('window.lastDiscussion'),{ticket:'a'.repeat(32),action});
    }
    const noDiscussion=await openMenu(win,'#chat',true);
    assert.equal(noDiscussion.items.some(item=>item.label==='聊聊这句'),false);noDiscussion.closePopup(win);
    console.log('PASS: native right-click menus, editable cut/copy/paste/plain paste/select-all, read-only/password/blank restrictions, child window');
  }finally{
    if(saved.length)await clipboard.write(saved);else clipboard.clear();
    win.destroy();
  }
  app.quit();
})().catch(e=>{console.error(e);app.exit(1);});
