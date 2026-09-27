'use strict';
// Isolated bridge/editor with real Chrome; never modifies production notes.
const {chromium}=require('playwright'),{spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const assert=require('node:assert/strict'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
(async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-formatting-'));
 for(const f of ['alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-skills.js','alongside-skill-worker.js','alongside-core.js','alongside-pages.js','alongside-bridge.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(__dirname,'..',f),path.join(tmp,f),{recursive:true});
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
  // Legacy command bridge remains supported; the duplicate topbar controls do not.
  const toggleList=method=>page.evaluate(method=>__alongsidePM[method](window.pmView),method);
  assert.equal(await page.locator('#hDrop, #fmtBar [data-cmd="bold"], #fmtBar [data-cmd="italic"], #fmtBar [data-cmd="underline"], #fmtBar [data-cmd="insertUnorderedList"], #fmtBar [data-cmd="insertOrderedList"]').count(),0);
  assert.equal(await page.locator('#fmtBar button').count(),4);
  const original=await doc();
  await page.getByRole('button',{name:'撤销修改',exact:true}).click();
  assert.deepEqual(await doc(),original,'empty history must not undo the loaded document');
  await select(3);await page.keyboard.press('ArrowRight');await page.keyboard.type('误输入');
  assert.ok(JSON.stringify(await doc()).includes('误输入'));
  await page.getByRole('button',{name:'撤销修改',exact:true}).click();
  assert.deepEqual(await doc(),original,'undo removes accidental typing');
  await select(3);await page.keyboard.press('Backspace');
  assert.notDeepEqual(await doc(),original);
  await page.getByRole('button',{name:'撤销修改',exact:true}).click();
  assert.deepEqual(await doc(),original,'undo restores accidentally deleted text');

  for(const width of [320,390]){
    await page.setViewportSize({width,height:844});
    assert.ok(await page.locator('#undoEditBtn').isVisible());
    assert.ok(await page.locator('.writing-tools').evaluate(e=>e.scrollWidth<=e.clientWidth),'mobile toolbar does not overflow');
  }
  await page.setViewportSize({width:1440,height:960});
  await select(1);
  await page.locator('.bn-formatting-toolbar').waitFor({state:'visible'});
  const initialSurface=await page.locator('.bn-formatting-toolbar').evaluate(e=>({background:getComputedStyle(e).backgroundColor,menu:getComputedStyle(e).getPropertyValue('--bn-colors-menu-background')}));
  console.log('Initial toolbar surface: '+JSON.stringify(initialSurface));
  await toggleList('pmToggleBulletList');
  console.log('Bullet result: '+(await doc())[1].type+'; errors: '+JSON.stringify(errors));
  assert.equal((await doc())[1].type,'bulletListItem');
  assert.deepEqual((await doc())[1].content,original[1].content);assert.equal((await doc())[1].id,original[1].id);
  assert.notEqual(initialSurface.background,'rgba(0, 0, 0, 0)');
  await toggleList('pmToggleBulletList');assert.equal((await doc())[1].type,'paragraph');
  await select(1,2);await toggleList('pmToggleOrderedList');
  let after=await doc();assert.deepEqual(after.slice(1,3).map(b=>b.type),['numberedListItem','numberedListItem']);assert.deepEqual(after[3],original[3]);assert.deepEqual(after[1].content,original[1].content);
  await page.locator('#fontPlus').click();
  const fontSize=await page.locator('#fontVal').innerText();
  await page.getByRole('button',{name:'撤销修改',exact:true}).click();
  assert.deepEqual((await doc()).slice(1,3),original.slice(1,3),'toolbar undo restores the most recent edit');
  assert.equal(await page.locator('#fontVal').innerText(),fontSize,'undo must not reset font size');
  await page.keyboard.press('Control+Shift+z');assert.deepEqual((await doc()).slice(1,3).map(b=>b.type),['numberedListItem','numberedListItem']);
  await select(1,2);await toggleList('pmToggleBulletList');assert.deepEqual((await doc()).slice(1,3).map(b=>b.type),['bulletListItem','bulletListItem']);
  await toggleList('pmToggleBulletList');assert.deepEqual((await doc()).slice(1,3),original.slice(1,3));
  console.log('PASS: list command bridge, mixed range conversion, toggle-off, marks/links/IDs, single-step undo and redo');
  await select(1,2);
  await page.evaluate(()=>{__alongsideEditGuard.allowedIds=new Set([__alongsideBN.getDocument()[1].id]);__alongsideEditGuard.active=true;});
  await toggleList('pmToggleOrderedList');assert.deepEqual((await doc()).slice(1,3),original.slice(1,3),'mixed protected range must be rejected atomically');
  await select(1);await toggleList('pmToggleOrderedList');assert.equal((await doc())[1].type,'numberedListItem');
  const guarded=await doc();
  await page.getByRole('button',{name:'撤销修改',exact:true}).click();
  assert.deepEqual(await doc(),guarded,'toolbar undo must not bypass the proposal guard');

  await page.evaluate(()=>__alongsideEditGuard.active=false);
  await toggleList('pmToggleOrderedList');assert.equal((await doc())[1].type,'paragraph');
  console.log('PASS: list transactions respect the existing proposal edit guard');
  await page.evaluate(()=>{const ed=__alongsideBN._editor;ed.updateBlock(ed.document[1],{children:[{id:'nested-format',type:'bulletListItem',content:'嵌套文字'}]});});
  await select(1);await toggleList('pmToggleOrderedList');assert.equal((await doc())[1].children[0].id,'nested-format');
  await page.evaluate(()=>toolSaveNote(null,true));
  const saved=await doc();await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.deepEqual(await doc(),saved);
  console.log('PASS: nested children and formatted lists persist through save and reload');
  for(const [name,type]of [['Bullet List','bulletListItem'],['Numbered List','numberedListItem']]){
   await select(1);await page.locator('.bn-formatting-toolbar button').first().click();
   await page.locator('.bn-select').getByRole('menuitem',{name,exact:true}).click();
   assert.equal((await doc())[1].type,type);
   assert.deepEqual((await doc())[1].content,original[1].content);
  }
  console.log('PASS: native BlockNote dropdown offers working bullet and numbered lists without topbar duplicates');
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
   // Force an actual overlap with both host discussion buttons; hit-testing must
   // still reach the menu, not merely report a larger child z-index.
   await typeMenu.evaluate(menu=>{
    const target=[...menu.querySelectorAll('[role="menuitem"]')].find(n=>n.textContent==='Heading 2'),r=target.getBoundingClientRect();
    window.savedSelectionStyles=[...document.querySelectorAll('.sel-btn')].map(n=>[n,n.getAttribute('style')]);
    for(const [n]of window.savedSelectionStyles)Object.assign(n.style,{display:'flex',left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px',animation:'none'});
   });
   const headingHit=await typeMenu.evaluate(menu=>{const target=[...menu.querySelectorAll('[role="menuitem"]')].find(n=>n.textContent==='Heading 2'),r=target.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {ok:target.contains(hit),hit:hit?.outerHTML?.slice(0,250),stack:[menu,...function*(){let n=menu;while(n.parentElement){n=n.parentElement;yield n;}}()].map(n=>({tag:n.tagName,cls:n.className,z:getComputedStyle(n).zIndex,position:getComputedStyle(n).position,transform:getComputedStyle(n).transform})).slice(0,8)};});
   assert.ok(headingHit.ok,'heading option stays above discussion buttons: '+JSON.stringify(headingHit));
   await page.screenshot({path:path.join(tmp,'heading-overlap-'+theme+'.png')});
   await typeMenu.getByRole('menuitem',{name:theme==='paper'?'Paragraph':'Heading 2',exact:true}).click();
   await page.evaluate(()=>{for(const[n,s]of window.savedSelectionStyles){if(s===null)n.removeAttribute('style');else n.setAttribute('style',s);}delete window.savedSelectionStyles;});
   assert.equal((await doc())[1].type,theme==='paper'?'paragraph':'heading','dropdown selection still changes the block type');
   await typeMenu.waitFor({state:'hidden'});
   await page.evaluate(()=>{const ed=__alongsideBN._editor;ed.setTextCursorPosition(ed.document.at(-1),'end');ed.focus();});
   await page.keyboard.press('Enter');await page.keyboard.type('/');
   const menu=page.locator('.bn-suggestion-menu');await menu.waitFor({state:'visible'});
   assert.equal(await menu.evaluate(e=>getComputedStyle(e).backgroundColor),barColor,'formatting toolbar matches slash menu surface');
   await page.keyboard.press('Escape');await page.keyboard.press('Backspace');
   await page.locator('#pmHost .bn-block-content').nth(1).hover();
   await page.locator('[data-test="dragHandle"]').click();
   const handleMenu=page.locator('.bn-drag-handle-menu');await handleMenu.waitFor({state:'visible'});
   await page.waitForFunction(()=>{const e=document.querySelector('.bn-drag-handle-menu');return e&&Number(getComputedStyle(e).opacity)>.99;});
   const handleSurface=await handleMenu.evaluate(e=>({background:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color,items:[...e.querySelectorAll('button')].map(b=>({text:b.textContent,color:getComputedStyle(b).color}))}));
   assert.equal(handleSurface.background,barColor,'six-dot block menu has the same opaque surface');
   assert.ok(handleSurface.items.some(i=>i.text==='Colors'));
   await handleMenu.locator('.bn-menu-item').filter({hasText:/Colors/i}).hover();
   const colorMenu=page.locator('.bn-color-picker-dropdown');await colorMenu.waitFor({state:'visible'});
   await page.waitForFunction(()=>{const e=document.querySelector('.bn-color-picker-dropdown');return e&&Number(getComputedStyle(e).opacity)>.99;});
   const colorSurface=await colorMenu.evaluate(e=>({background:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color,option:getComputedStyle(e.querySelector('[data-test="background-color-yellow"]')).color}));
   assert.equal(colorSurface.background,barColor,'block color submenu has the same opaque surface');
   assert.equal(colorSurface.option,textColor,'block color options stay readable on the menu surface');
   await page.screenshot({path:path.join(tmp,'block-colors-'+theme+'.png')});
   await colorMenu.locator('[data-test="background-color-yellow"]').click();
   assert.equal((await doc())[1].props.backgroundColor,'yellow','choosing a block color still applies it');
   await page.evaluate(()=>{const ed=__alongsideBN._editor;ed.updateBlock(ed.document[1],{props:{backgroundColor:'default'}});});
  }
  console.log('PASS: toolbar, block-type dropdown and six-dot color menus are opaque in day/night; color selection works');
  await page.setViewportSize({width:390,height:844});await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
  if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
  await page.evaluate(()=>document.body.dataset.theme='paper');await select(1);
  const mobileBar=page.locator('.bn-formatting-toolbar');await mobileBar.waitFor({state:'visible'});
  await mobileBar.locator('button').first().click();
  const mobileMenu=page.locator('.bn-select');await mobileMenu.waitFor({state:'visible'});
  await page.waitForFunction(()=>{let e=document.querySelector('.bn-select');if(!e)return false;for(;e;e=e.parentElement)if(Number(getComputedStyle(e).opacity)<.99)return false;return true;});
  assert.equal(await mobileMenu.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(255, 255, 255)');
  await page.screenshot({path:path.join(tmp,'block-type-mobile.png')});
  await page.keyboard.press('Escape');
  await page.locator('#pmHost .bn-block-content').nth(1).hover();
  await page.locator('[data-test="dragHandle"]').click();
  const mobileHandleMenu=page.locator('.bn-drag-handle-menu');await mobileHandleMenu.waitFor({state:'visible'});
  assert.equal(await mobileHandleMenu.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(255, 255, 255)');
  await mobileHandleMenu.locator('.bn-menu-item').filter({hasText:/Colors/i}).hover();
  const mobileColors=page.locator('.bn-color-picker-dropdown');await mobileColors.waitFor({state:'visible'});
  await page.waitForFunction(()=>{const e=document.querySelector('.bn-color-picker-dropdown');return e&&Number(getComputedStyle(e).opacity)>.99;});
  assert.equal(await mobileColors.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(255, 255, 255)');
  await page.screenshot({path:path.join(tmp,'block-colors-mobile.png')});
  await mobileColors.locator('[data-test="background-color-yellow"]').click();
  assert.equal((await doc())[1].props.backgroundColor,'yellow');
  console.log('PASS: narrow-screen dropdown and six-dot color menus have opaque surfaces');
  assert.deepEqual(errors,[]);console.log('Screenshots: '+tmp);
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
