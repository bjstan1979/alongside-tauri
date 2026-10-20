'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/manual/ 前的目录 */
const { _electron: electron } = require('playwright');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
(async()=>{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'ocr-electron-'));
  const app = await electron.launch({args:['--no-sandbox',path.resolve(HERE,'../electron/main.js')],env:{...process.env,ALONGSIDE_DATA_DIR:dir},timeout:30000});
  try{
    const page=await app.firstWindow();
    await page.waitForURL(/alongside-notes\.html/);
    await app.evaluate(({shell})=>{global.__ocrExternal=[];shell.openExternal=async url=>{global.__ocrExternal.push(url);};});
    const origin=new URL(page.url()).origin;
    await page.evaluate(url=>window.open(url,'ocr-child'),origin+'/alongside-notes.html');
    const child=await app.waitForEvent('window');
    await child.waitForLoadState('domcontentloaded');
    await child.evaluate(()=>window.open('https://example.invalid/ocr','ocr-external'));
    await page.waitForTimeout(500);
    const state=await app.evaluate(({BrowserWindow})=>({windows:BrowserWindow.getAllWindows().length,urls:global.__ocrExternal}));
    assert.equal(state.windows,2);
    assert.deepEqual(state.urls,['https://example.invalid/ocr']);
    console.log('PASS: actual Electron main -> same-origin child -> external open denied and routed to shell');
  }finally{await app.evaluate(({app})=>app.exit(0)).catch(()=>{});await app.close().catch(()=>{});fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
