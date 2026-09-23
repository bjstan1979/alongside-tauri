'use strict';
// Isolated bridge/editor with real Chrome; never modifies production notes.
const {chromium}=require('playwright'),{spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const assert=require('node:assert/strict'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
(async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-formatting-'));
 for(const f of ['alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-schedule.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-core.js','alongside-bridge.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(__dirname,'..',f),path.join(tmp,f),{recursive:true});
 const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
 const base='http://127.0.0.1:'+port,token='formatting-isolated';
 const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
 let browser;
 try{
  for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000);
  await tb(page,token);await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
  await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
  if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
  await page.evaluate(async()=>{
   await toolNewNote('列表与工具栏');
   await setEditorHTML('<h1>列表与工具栏</h1><p>第一段 <strong>保留重点</strong> 和 <a href="https://example.com">参考链接</a></p><p>第二段也变成列表</p><p>第三段保持原样</p>');
  });
  const select=async(first,last=first)=>page.evaluate(({first,last})=>{
   const ed=window.__alongsideBN._editor,v=ed._tiptapEditor.view,blocks=ed.document;
   let from,to;v.state.doc.descendants((n,pos)=>{if(n.type.name==='blockContainer'){if(n.attrs.id===blocks[first].id)from=pos+2;if(n.attrs.id===blocks[last].id)to=pos+2+n.firstChild.content.size;}});
   v.focus();v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,from,to)));document.dispatchEvent(new Event('selectionchange'));
  },{first,last});
  const doc=()=>page.evaluate(()=>__alongsideBN.getDocument());
  const original=await doc();
  await select(1);
  await page.locator('.bn-formatting-toolbar').waitFor({state:'visible'});
  const initialSurface=await page.locator('.bn-formatting-toolbar').evaluate(e=>({background:getComputedStyle(e).backgroundColor,menu:getComputedStyle(e).getPropertyValue('--bn-colors-menu-background')}));
  console.log('Initial toolbar surface: '+JSON.stringify(initialSurface));
  await page.getByTitle('无序列表',{exact:true}).click();
  console.log('Bullet result: '+(await doc())[1].type+'; errors: '+JSON.stringify(errors));
  assert.equal((await doc())[1].type,'bulletListItem');
  assert.deepEqual((await doc())[1].content,original[1].content);assert.equal((await doc())[1].id,original[1].id);
  assert.notEqual(initialSurface.background,'rgba(0, 0, 0, 0)');
  await page.getByTitle('无序列表',{exact:true}).click();assert.equal((await doc())[1].type,'paragraph');
  await select(1,2);await page.getByTitle('有序列表',{exact:true}).click();
  let after=await doc();assert.deepEqual(after.slice(1,3).map(b=>b.type),['numberedListItem','numberedListItem']);assert.deepEqual(after[3],original[3]);assert.deepEqual(after[1].content,original[1].content);
  await page.keyboard.press('Control+z');assert.deepEqual((await doc()).slice(1,3),original.slice(1,3),'one undo restores all selected blocks');
  await page.keyboard.press('Control+Shift+z');assert.deepEqual((await doc()).slice(1,3).map(b=>b.type),['numberedListItem','numberedListItem']);
  await select(1,2);await page.getByTitle('无序列表',{exact:true}).click();assert.deepEqual((await doc()).slice(1,3).map(b=>b.type),['bulletListItem','bulletListItem']);
  await page.getByTitle('无序列表',{exact:true}).click();assert.deepEqual((await doc()).slice(1,3),original.slice(1,3));
  console.log('PASS: both list buttons, mixed range conversion, toggle-off, marks/links/IDs, single-step undo and redo');
  await select(1,2);
  await page.evaluate(()=>{__alongsideEditGuard.allowedIds=new Set([__alongsideBN.getDocument()[1].id]);__alongsideEditGuard.active=true;});
  await page.getByTitle('有序列表',{exact:true}).click();assert.deepEqual((await doc()).slice(1,3),original.slice(1,3),'mixed protected range must be rejected atomically');
  await select(1);await page.getByTitle('有序列表',{exact:true}).click();assert.equal((await doc())[1].type,'numberedListItem');
  await page.evaluate(()=>__alongsideEditGuard.active=false);
  await page.getByTitle('有序列表',{exact:true}).click();assert.equal((await doc())[1].type,'paragraph');
  console.log('PASS: list transactions respect the existing proposal edit guard');
  await page.evaluate(()=>{const ed=__alongsideBN._editor;ed.updateBlock(ed.document[1],{children:[{id:'nested-format',type:'bulletListItem',content:'嵌套文字'}]});});
  await select(1);await page.getByTitle('有序列表',{exact:true}).click();assert.equal((await doc())[1].children[0].id,'nested-format');
  await page.evaluate(()=>toolSaveNote(null,true));
  const saved=await doc();await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.deepEqual(await doc(),saved);
  console.log('PASS: nested children and formatted lists persist through save and reload');
  for(const theme of ['paper','night']){
   await page.evaluate(t=>document.body.dataset.theme=t,theme);await select(1);
   const bar=page.locator('.bn-formatting-toolbar');await bar.waitFor({state:'visible'});
   await page.waitForFunction(()=>{let e=document.querySelector('.bn-formatting-toolbar');if(!e)return false;for(;e;e=e.parentElement)if(Number(getComputedStyle(e).opacity)<.99)return false;return true;});
   const barColor=await bar.evaluate(e=>getComputedStyle(e).backgroundColor);assert.notEqual(barColor,'rgba(0, 0, 0, 0)');
   const textColor=await bar.locator('button').first().evaluate(e=>getComputedStyle(e).color);
   assert.equal(textColor,'rgb(63, 63, 63)','portal controls keep readable dark text on the menu surface');
   await page.screenshot({path:path.join(tmp,'formatting-'+theme+'.png')});
   // The block-type dropdown has its own surface; the opaque bar cannot cover it.
   await bar.locator('button').first().click();
   const typeMenu=page.locator('.bn-select');await typeMenu.waitFor({state:'visible'});
   await page.waitForFunction(()=>{let e=document.querySelector('.bn-select');if(!e)return false;for(;e;e=e.parentElement)if(Number(getComputedStyle(e).opacity)<.99)return false;return true;});
   const menuSurface=await typeMenu.evaluate(e=>({background:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color,classes:e.className,items:[...e.querySelectorAll('[role="menuitem"]')].map(i=>({text:i.textContent,color:getComputedStyle(i).color}))}));
   console.log('Block-type menu '+theme+': '+JSON.stringify(menuSurface));
   await page.screenshot({path:path.join(tmp,'block-type-'+theme+'.png')});
   assert.equal(menuSurface.background,barColor,'block-type dropdown matches the opaque toolbar surface');
   assert.equal(menuSurface.color,textColor,'block-type dropdown text stays readable');
   assert.ok(menuSurface.items.length>2);assert.ok(menuSurface.items.every(i=>i.color===textColor));
   await typeMenu.getByRole('menuitem',{name:theme==='paper'?'Paragraph':'Heading 2',exact:true}).click();
   assert.equal((await doc())[1].type,theme==='paper'?'paragraph':'heading','dropdown selection still changes the block type');
   await typeMenu.waitFor({state:'hidden'});
   await page.evaluate(()=>{const ed=__alongsideBN._editor;ed.setTextCursorPosition(ed.document.at(-1),'end');ed.focus();});
   await page.keyboard.press('Enter');await page.keyboard.type('/');
   const menu=page.locator('.bn-suggestion-menu');await menu.waitFor({state:'visible'});
   assert.equal(await menu.evaluate(e=>getComputedStyle(e).backgroundColor),barColor,'formatting toolbar matches slash menu surface');
   await page.keyboard.press('Escape');await page.keyboard.press('Backspace');
  }
  console.log('PASS: toolbar and block-type dropdown match the opaque slash menu in day/night; type selection works');
  await page.setViewportSize({width:390,height:844});await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
  if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
  await page.evaluate(()=>document.body.dataset.theme='paper');await select(1);
  const mobileBar=page.locator('.bn-formatting-toolbar');await mobileBar.waitFor({state:'visible'});
  await mobileBar.locator('button').first().click();
  const mobileMenu=page.locator('.bn-select');await mobileMenu.waitFor({state:'visible'});
  await page.waitForFunction(()=>{let e=document.querySelector('.bn-select');if(!e)return false;for(;e;e=e.parentElement)if(Number(getComputedStyle(e).opacity)<.99)return false;return true;});
  assert.equal(await mobileMenu.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(255, 255, 255)');
  await page.screenshot({path:path.join(tmp,'block-type-mobile.png')});
  console.log('PASS: narrow-screen dropdown has the same opaque surface');
  assert.deepEqual(errors,[]);console.log('Screenshots: '+tmp);
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
