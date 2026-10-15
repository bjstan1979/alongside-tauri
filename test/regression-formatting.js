'use strict';
// Isolated bridge/editor with real Chrome; never modifies production notes.
const {chromium}=require('playwright'),{spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const assert=require('node:assert/strict'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
(async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-formatting-'));
 for(const f of require('./_server-files.js').ALL)fs.cpSync(path.join(__dirname,'..',f),path.join(tmp,f),{recursive:true});
 require('esbuild').buildSync({entryPoints:[path.join(__dirname,'../src/entry-host.js')],bundle:true,format:'iife',outfile:path.join(tmp,'alongside-host.js'),loader:{'.woff2':'file'},assetNames:'bn-assets/[name]-[hash]'});
 require('esbuild').buildSync({entryPoints:[path.join(__dirname,'../src/entry-pm.js')],bundle:true,minify:true,format:'iife',outfile:path.join(tmp,'alongside-pm.js'),jsx:'automatic',loader:{'.jsx':'jsx','.woff':'file','.woff2':'file'},assetNames:'bn-assets/[name]-[hash]',alias:{'@blocknote/react/style.css':path.join(__dirname,'../src/bn/empty.css')}});
 const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
 const base='http://127.0.0.1:'+port,token='formatting-isolated';
 const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
 let browser;
 try{
  for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  browser=await tb.launchBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000);
  await tb(page,token);await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
  // Isolated real-browser geometry/lifecycle control using the actual module.
  const boundary=await browser.newPage({viewport:{width:1440,height:960}});
  await boundary.setContent('<style>.bn-drag-handle-menu,.bn-color-picker-dropdown{position:fixed;width:180px;height:150px;translate:var(--bn-bubble-avoid,0px) 0}</style><div id="bubble" style="position:fixed;left:100px;top:100px;width:300px;height:300px"></div><div class="bn-drag-handle-menu" style="left:200px;top:120px"></div><div class="bn-color-picker-dropdown" style="left:1240px;top:120px"></div>');
  const sense=require('esbuild').buildSync({entryPoints:[path.join(__dirname,'../src/bn/drag-menu-boundary.js')],bundle:true,format:'iife',globalName:'Boundary',write:false}).outputFiles[0].text;
  await boundary.addScriptTag({content:sense});
  await boundary.evaluate(()=>window.dispose=Boundary.installDragMenuBoundarySense());
  await boundary.waitForFunction(()=>document.querySelector('.bn-drag-handle-menu').getBoundingClientRect().left===410);
  assert.equal(await boundary.locator('.bn-color-picker-dropdown').evaluate(n=>n.getBoundingClientRect().right),1420,'right submenu is not shifted offscreen by main menu');
  await boundary.evaluate(()=>{dispose();document.querySelector('#bubble').style.left='150px';window.dispose=Boundary.installDragMenuBoundarySense();});
  await boundary.waitForFunction(()=>document.querySelector('.bn-drag-handle-menu').getBoundingClientRect().left===460);
  await boundary.evaluate(()=>document.querySelector('#bubble').style.left='180px');
  await boundary.waitForFunction(()=>document.querySelector('.bn-drag-handle-menu').getBoundingClientRect().left===490);
  await boundary.evaluate(()=>{window.styleMutations=0;new MutationObserver(ms=>styleMutations+=ms.length).observe(document.querySelector('.bn-drag-handle-menu'),{attributes:true,attributeFilter:['style']});});
  await boundary.waitForTimeout(200);assert.equal(await boundary.evaluate(()=>styleMutations),0,'avoidance does not mutate observed menu style');
  await boundary.evaluate(()=>{document.querySelector('#bubble').style.left='200px';dispose();});
  await boundary.waitForTimeout(100);
  assert.equal(await boundary.locator('.bn-drag-handle-menu').evaluate(n=>n.getBoundingClientRect().left),200,'dispose cancels pending rAF and clears shift');
  await boundary.close();console.log('PASS: independent menu shifts, same-element reinstall observation, no style loop, dispose control');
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
  assert.equal(await page.locator('#fmtBar button[data-cmd]').count(),4);   /* 格式命令按钮计数；非命令按钮（如尾部面板开关）不计 */
  // Self-drawn discussion entry: a scroll inside grace must move with the
  // selection, and a fully clipped selection must hide it.
  await page.evaluate(()=>setEditorHTML('<h1>滚动选区</h1>'+Array.from({length:50},(_,i)=>'<p>滚动回归第'+i+'段内容</p>').join('')));
  await page.evaluate(()=>{document.querySelector('.page').scrollTop=0;});
  await select(8);await page.locator('#selBtn').waitFor({state:'visible'});
  const grace=await page.evaluate(()=>{
    const entry=document.querySelector('#selBtn'),scroller=document.querySelector('.page');
    const before=parseFloat(entry.style.top);scroller.scrollTop+=30;scroller.dispatchEvent(new Event('scroll'));
    const after=parseFloat(entry.style.top);scroller.scrollTop+=800;scroller.dispatchEvent(new Event('scroll'));
    return {before,after,hidden:entry.style.display==='none'};
  });
  assert.ok(Math.abs((grace.before-grace.after)-30)<2,'grace scroll repositions entry with selection: '+JSON.stringify(grace));
  assert.equal(grace.hidden,true,'clipped selection hides entry during grace');
  console.log('PASS: real-browser self-drawn selection grace reposition and clipping');
  await page.evaluate(()=>{document.querySelector('.page').scrollTop=0;setEditorHTML('<h1>列表与工具栏</h1><p>第一段 <strong>保留重点</strong> 和 <a href="https://example.com">参考链接</a></p><p>第二段也变成列表</p><p>第三段保持原样</p>');});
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

  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:844});
    assert.ok(await page.locator('#undoEditBtn').isVisible());
    assert.ok(await page.locator('.writing-tools').evaluate(e=>e.scrollWidth<=e.clientWidth),'toolbar does not overflow');
    await select(1);
    const range=await page.evaluate(()=>({from:pmView.state.selection.from,to:pmView.state.selection.to}));
    const beforeHighlight=await doc();
    await page.locator('#fmtBar > [data-cmd="hl-green"]').click();
    assert.deepEqual(await page.evaluate(()=>({from:pmView.state.selection.from,to:pmView.state.selection.to})),range,'direct highlight preserves selected range');
    assert.equal(await page.evaluate(()=>pmView.hasFocus()),true,'direct highlight preserves editor focus');
    assert.notDeepEqual(await doc(),beforeHighlight,'direct highlight formats selected text');
    await page.locator('#fmtBar > [data-cmd="hl-green"]').click();
    assert.deepEqual(await doc(),beforeHighlight,'second click removes highlight without reselecting');
    assert.equal(await page.locator('#fontPlus').isVisible(),true,'font control needs no disclosure');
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
   const expectedText=theme==='paper'?'rgb(45, 38, 32)':'rgb(236, 234, 228)';
   assert.equal(textColor,expectedText,'portal controls keep theme-readable text on the menu surface');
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
   /* 六点菜单避让聊天气泡（2026-10-10 用户反馈被气泡压住）：重叠时菜单左缘让出气泡右缘+10px，
      气泡移开后还原到自然位置（floating-ui 翻转稳定后的左缘） */
   {
    await page.waitForTimeout(400);   /* floating-ui 开菜单后可能翻转重定位，等稳定 */
    const natural=await handleMenu.evaluate(e=>e.getBoundingClientRect().left);
    await page.evaluate(()=>{const b=document.getElementById('bubble');b.dataset.testBackup=b.getAttribute('style')||'';b.style.display='flex';b.style.left='0px';b.style.top='180px';b.style.height='320px';});
    await page.waitForFunction(()=>{const m=document.querySelector('.bn-drag-handle-menu');const b=document.getElementById('bubble');return m&&b&&m.getBoundingClientRect().left>=b.getBoundingClientRect().right-1;},null,{timeout:5000});
    await page.screenshot({path:path.join(tmp,'drag-menu-bubble-avoid-'+theme+'.png')});
    await page.evaluate(()=>{document.getElementById('bubble').style.display='none';});
    await page.waitForFunction(x=>{const m=document.querySelector('.bn-drag-handle-menu');return m&&Math.abs(m.getBoundingClientRect().left-x)<=2;},natural,{timeout:5000});
    /* 气泡停在屏幕中部、菜单在气泡左侧并不重叠：不得把菜单推过气泡（水平相交守卫） */
    await page.evaluate(()=>{const b=document.getElementById('bubble');b.style.display='flex';b.style.left='620px';b.style.top='180px';b.style.height='320px';});
    await page.waitForTimeout(500);
    /* floating-ui 自身可能因固定浮层重摆菜单（对照实验证实与本功能无关）；
       本功能的契约是：不真正重叠时模块零位移（变量为空、translate 为 0） */
    const idle=await handleMenu.evaluate(e=>({shift:getComputedStyle(e).getPropertyValue('--bn-bubble-avoid'),translate:getComputedStyle(e).translate}));
    assert.equal(parseFloat(idle.shift),0,'不重叠时菜单独立位移必须为零');
    assert.equal(idle.translate,'0px','不重叠时菜单不得被本功能平移');
    await page.evaluate(()=>{const b=document.getElementById('bubble');const backup=b.dataset.testBackup;if(backup)b.setAttribute('style',backup);else b.removeAttribute('style');delete b.dataset.testBackup;});
   }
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
  assert.equal(await page.locator('.bn-formatting-toolbar').count(),0,'mobile selection uses the system menu');
  assert.equal(await page.locator('#selBtn').isVisible(),false);
  await page.screenshot({path:path.join(tmp,'native-selection-mobile.png')});
  await page.keyboard.press('Escape');
  await page.locator('#pmHost .bn-block-content').nth(1).hover();
  await page.locator('[data-test="dragHandle"]').click();
  const mobileHandleMenu=page.locator('.bn-drag-handle-menu');await mobileHandleMenu.waitFor({state:'visible'});
  assert.equal(await mobileHandleMenu.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(249, 242, 231)');
  await mobileHandleMenu.locator('.bn-menu-item').filter({hasText:/Colors/i}).hover();
  const mobileColors=page.locator('.bn-color-picker-dropdown');await mobileColors.waitFor({state:'visible'});
  await page.waitForFunction(()=>{const e=document.querySelector('.bn-color-picker-dropdown');return e&&Number(getComputedStyle(e).opacity)>.99;});
  assert.equal(await mobileColors.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(249, 242, 231)');
  await page.screenshot({path:path.join(tmp,'block-colors-mobile.png')});
  await mobileColors.locator('[data-test="background-color-yellow"]').click();
  assert.equal((await doc())[1].props.backgroundColor,'yellow');
  console.log('PASS: narrow-screen selection has no formatting popup; six-dot color menu remains usable');
  assert.deepEqual(errors,[]);console.log('Screenshots: '+tmp);
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
