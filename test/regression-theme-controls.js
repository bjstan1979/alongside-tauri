'use strict';
// Real isolated Chrome: native controls, app popovers, and portal menus follow night theme.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-theme-controls-'));
  for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)))fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  for(const dir of ['vendor','bn-assets'])fs.cpSync(path.join(root,dir),path.join(tmp,dir),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='theme-controls-fixture';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  const api=async(route,body)=>{const r=await fetch(base+'/api/'+route,{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw new Error(JSON.stringify(d));return d;};
  let browser;
  try{
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await tb.launchBrowser();
    const page=await (await browser.newContext({viewport:{width:1440,height:960},reducedMotion:'reduce'})).newPage();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route(/https?:\/\/(?!127\.0\.0\.1|localhost)/,r=>r.abort());
    await page.route('**/api/guide',route=>route.fulfill({json:{welcomed:1,hasNotes:false,step:0}}));
    await page.addInitScript(t=>localStorage.setItem('alongside_bridge_token',t),token);
    await page.addInitScript(()=>{window.__ALONGSIDE_TEST_HOOK__=b=>Object.defineProperties(window,Object.getOwnPropertyDescriptors(b));});
    await page.goto(base+'/alongside-notes.html',{waitUntil:'domcontentloaded'});
    await page.locator('.document-actions > summary').click();
    await tb.toggleTail(page);
    await page.waitForFunction(()=>window.pmView&&window.__alongsideBN?.ready(),null,{timeout:20000});
    await page.evaluate(async()=>{await setEditorHTML('<h1>夜读控件审计</h1><p>正文</p>');await toolSaveNote(null,true);});
    const shelf=(await api('bookshelves',{title:'第二书架'})).bookshelf;
    await api('notes',{title:'目标笔记',session:'target-session',content_md:'# 目标笔记',bookshelf_uid:shelf.bookshelf_uid});
    await page.evaluate(()=>document.body.dataset.theme='night');
    assert.equal(await page.evaluate(()=>getComputedStyle(document.body).colorScheme),'dark');
    /* 夜读基础三色是全局主题契约，集中在这里断言；其它套件只切主题截图，不重复校验色值。 */
    const palette=await page.evaluate(()=>({
      bg:getComputedStyle(document.body).backgroundColor,
      ink:getComputedStyle(document.body).color,
      paper:getComputedStyle(document.querySelector('#pmHost')).backgroundColor,
      accent:getComputedStyle(document.querySelector('.brand-mark')).backgroundColor,
    }));
    assert.match(palette.bg,/23, 24, 27/,'夜读底色');
    assert.match(palette.ink,/236, 234, 228/,'夜读正文色');
    assert.match(palette.paper,/34, 37, 41/,'夜读纸面');
    assert.match(palette.accent,/228, 118, 95/,'夜读主色');
    const controls=await page.evaluate(()=>[...document.querySelectorAll('select,input,textarea,dialog')].map(e=>({tag:e.tagName,scheme:getComputedStyle(e).colorScheme})));
    assert.ok(controls.length>20);assert.ok(controls.every(x=>x.scheme==='dark'),controls.filter(x=>x.scheme!=='dark').map(x=>x.tag).join(','));
    const nativeOptions=await page.evaluate(()=>[...document.querySelectorAll('select option')].map(e=>getComputedStyle(e).backgroundColor));
    assert.ok(nativeOptions.length);assert.ok(nativeOptions.every(x=>x==='rgb(34, 37, 41)'),JSON.stringify([...new Set(nativeOptions)]));

    await page.locator('#bookshelfBtn').click();
    await page.locator('.book-note-menu > summary').first().click();
    await page.locator('.book-card .book-move-select').first().waitFor();
    const shelves=await page.evaluate(()=>[...document.querySelectorAll('#bookshelfSelect,.book-move-select')].map(e=>({scheme:getComputedStyle(e).colorScheme,option:getComputedStyle(e.querySelector('option')).backgroundColor})));
    assert.ok(shelves.length>=2);assert.ok(shelves.every(x=>x.scheme==='dark'&&x.option==='rgb(34, 37, 41)'),JSON.stringify(shelves));
    await page.screenshot({path:path.join(tmp,'bookshelf-night.png'),fullPage:true});await page.locator('#bookshelfBack').click();

    await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="model"]').click();
    const setting=await page.locator('#cfgProvider').evaluate(e=>({scheme:getComputedStyle(e).colorScheme,background:getComputedStyle(e).backgroundColor,option:getComputedStyle(e.querySelector('option')).backgroundColor}));
  assert.deepEqual(setting,{scheme:'dark',background:'rgb(23, 24, 27)',option:'rgb(34, 37, 41)'});await page.locator('#settingsBtn').click();

    await page.locator('.document-actions > summary').click();
    await page.locator('#historyBtn').click();await page.locator('#revisionDialog').waitFor();
    assert.deepEqual(await page.locator('#revisionDialog').evaluate(e=>({background:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color,scheme:getComputedStyle(e).colorScheme})),{background:'rgb(34, 37, 41)',color:'rgb(236, 234, 228)',scheme:'dark'});
    await page.locator('#revisionClose').click();

    await page.locator('#agreementBtn').click();await page.locator('#agreementDialog').waitFor();
    assert.deepEqual(await page.locator('#agreementForm input').first().evaluate(e=>({background:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color,scheme:getComputedStyle(e).colorScheme})),{background:'rgb(23, 24, 27)',color:'rgb(236, 234, 228)',scheme:'dark'});
    await page.locator('#agreementClose').click();

    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));
    await page.locator('#tasksTab').click();await page.locator('#taskNew').click();await page.locator('#taskForm').waitFor();
    const tasks=await page.locator('#taskForm select').evaluateAll(xs=>xs.map(e=>({scheme:getComputedStyle(e).colorScheme,option:getComputedStyle(e.querySelector('option')).backgroundColor})));
    assert.ok(tasks.length);assert.ok(tasks.every(x=>x.scheme==='dark'&&x.option==='rgb(34, 37, 41)'),JSON.stringify(tasks));
    await page.screenshot({path:path.join(tmp,'task-form-night.png'),fullPage:true});if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();

    await page.evaluate(()=>window.__alongsidePM.pmMoveCursorToEnd());
    await page.locator('#backlinks .bl-add').click();await page.locator('.page-link-dialog').waitFor();
    assert.deepEqual(await page.locator('.page-link-dialog').evaluate(e=>({background:getComputedStyle(e).backgroundColor,input:getComputedStyle(document.querySelector('#pageLinkSearch')).backgroundColor,scheme:getComputedStyle(e).colorScheme})),{background:'rgb(34, 37, 41)',input:'rgb(23, 24, 27)',scheme:'dark'});
    await page.getByRole('button',{name:'取消',exact:true}).click();

    await page.evaluate(async()=>{localStorage.removeItem('alongside_bridge_token');try{await apiFetch('/api/session')}catch(e){}});
    await page.locator('#tokModal').waitFor();
    assert.deepEqual(await page.locator('#tokModal [role=dialog]').evaluate(e=>({background:getComputedStyle(e).backgroundColor,input:getComputedStyle(e.querySelector('#tokInput')).backgroundColor,cancel:getComputedStyle(e.querySelector('#tokCancel')).backgroundColor,scheme:getComputedStyle(e).colorScheme})),{background:'rgb(34, 37, 41)',input:'rgb(23, 24, 27)',cancel:'rgb(34, 37, 41)',scheme:'dark'});
    await page.screenshot({path:path.join(tmp,'token-modal-night.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('PASS night theme controls: shelf/settings/history/agreement/task/link/token surfaces and native option popups; '+tmp);
  }finally{
    await browser?.close();
    if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
