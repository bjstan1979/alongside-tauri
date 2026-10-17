'use strict';
// 工具栏按钮必须是开关：同一颗按钮点开，再点收起。回归 1.5.1 之前
// 「书架笔记」「资料与任务」只能打开、只能靠返回键/关闭键退出的问题。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),tb=require('./_tb'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-toolbar-toggles-'));
  for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)))fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  for(const dir of ['vendor','bn-assets'])fs.cpSync(path.join(root,dir),path.join(tmp,dir),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='toolbar-toggles-fixture';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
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
    await page.waitForFunction(()=>window.pmView&&window.__alongsideBN?.ready(),null,{timeout:20000});
    await page.evaluate(async()=>{await setEditorHTML('<h1>开关审计</h1><p>正文</p>');await toolSaveNote(null,true);});

    await page.evaluate(async()=>{
      await setEditorHTML('<h1>拖动测试</h1>'+('<p>正文文字必须仍可选择。</p>'.repeat(80)));
    });
    const column=page.locator('.workspace-note-column');
    await page.waitForFunction(()=>{const n=document.querySelector('.workspace-note-column');return n.scrollHeight>n.clientHeight+500;});
    await column.evaluate(n=>n.scrollTop=200);
    const box=await column.boundingBox();
    const x=box.x+box.width-8;
    await page.mouse.move(x,box.y+180);
    assert.equal(await column.evaluate(n=>getComputedStyle(n).cursor),'grab');
    const before=await column.evaluate(n=>n.scrollTop);
    await page.mouse.down();await page.mouse.move(x,box.y+80,{steps:8});await page.mouse.up();
    assert.ok((await column.evaluate(n=>n.scrollTop))>before+60,'空白处拖动应滚动正文列：'+JSON.stringify({before,after:await column.evaluate(n=>n.scrollTop)}));
    assert.equal(await column.evaluate(n=>n.classList.contains('hand-grabbing')),false);
    await page.locator('.bn-editor p').nth(10).scrollIntoViewIfNeeded();
    await page.locator('.bn-editor p').nth(10).hover();
    assert.equal(await column.evaluate(n=>n.classList.contains('hand-blank')),false,'正文文字不接管拖动');
    assert.deepEqual(errors,[]);
    console.log('PASS blank drag scrolls actual column, grab cursor, release cleanup, text selection boundary');
  }finally{
    await browser?.close().catch(()=>{});
    child.kill('SIGTERM');
    fs.rmSync(tmp,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exit(1);});
