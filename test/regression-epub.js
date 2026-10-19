'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),{DatabaseSync}=require('node:sqlite');
const tb=require('./_tb'),{styledBook}=require('./epub-fixture.cjs'),{zip,epubEntries}=require('./reference-fixtures.cjs');
const harness=require('./_harness');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<200;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('EPUB fixture timed out');}
(async()=>{
  /* 夹具/桥接走 harness：google-fixture 经 nodeArgs 预载进桥接进程（两阶段）。
     oauth 等待由 startBridge 的 waitForBridge 完成，无需 until 轮询首帧。 */
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-epub-' });
  fs.copyFileSync(path.join(__dirname,'references-google-fixture.cjs'),path.join(tmp,'google-fixture.cjs'));
  const token='epub-isolated-token';
  const bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'], nodeArgs:['--require',path.join(tmp,'google-fixture.cjs')] });
  const base=bridge.base, child=bridge.child;
  const h={ dir:tmp, close:async()=>{ if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;} fs.rmSync(tmp,{recursive:true,force:true}); } };
  let browser;
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});assert.equal(r.status,200,await r.clone().text());return r.json();};
  const check=s=>console.log('PASS: '+s);
  try{
    const login=await api('antigravity/login',{}),oauthState=new URL(login.url).searchParams.get('state');await api('antigravity/complete',{callback:'http://localhost:51121/oauth-callback?state='+oauthState+'&code=reference-code'});
    browser=await harness.launchBrowser();
    const context=await browser.newContext({viewport:{width:1500,height:1000}}),page=await context.newPage(),errors=[],remote=[];
    page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')console.log('BROWSER: '+m.text().slice(0,200));});
    await context.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>{remote.push(r.request().url());r.abort();});
    await tb(page,token);await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({provider:'antigravity',model:'gemini-3.8-flash'})));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);await page.evaluate(()=>setEditorHTML('<h1>EPUB 共读验收</h1><p>书在旁边，自己的笔记仍由自己写。</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid),before=await page.evaluate(()=>noteToMarkdown());
    const upload=async(name,bytes)=>{await page.locator('#referenceFile').setInputFiles({name,mimeType:'application/epub+zip',buffer:bytes});await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'),null,{timeout:30000});return (await api('references?note_uid='+uid)).references.find(x=>x.name===name);};
    const ref=await upload('原样式.epub',styledBook());assert.equal(ref.kind,'epub');
    const doc=(await api('references/document?id='+ref.id)).document;assert.equal(doc.chapters.length,3);assert.equal(doc.chapters[0].images.length,3);assert.match(doc.chapters[2].blocks[0].text,/本章为插图/);
    assert.equal(await page.evaluate(()=>noteToMarkdown()),before);assert.ok(!fs.existsSync(path.join(tmp,'model-requests.jsonl')));
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('.reference-open').click();
    const settled=()=>page.waitForFunction(()=>document.querySelector('#readerContent').getAttribute('aria-busy')!=='true'&&document.querySelector('.reader-epub-frame'));
    await settled();const frame=()=>page.frameLocator('.reader-epub-frame');
    await frame().locator('#intro').waitFor();assert.equal(await frame().locator('#intro').evaluate(n=>getComputedStyle(n).color),'rgb(136, 72, 38)');
    assert.equal(await frame().locator('figcaption').evaluate(n=>getComputedStyle(n).color),'rgb(76, 104, 91)');
    assert.ok(await frame().locator('body').evaluate(n=>[...n.ownerDocument.fonts].some(f=>f.family==='BookFont'&&f.status==='loaded')));
    assert.equal(await frame().locator('figure img').evaluate(n=>n.complete&&n.naturalWidth>0),true);
    assert.equal(await frame().locator('script,iframe,form,input,meta[http-equiv="refresh"]').count(),0);
    assert.equal(await frame().locator('math mfrac').count(),1);assert.equal(await page.evaluate(()=>window.epubXSS),undefined);
    assert.equal(await page.locator('.reader-epub-frame').getAttribute('sandbox'),'allow-same-origin');
    await page.screenshot({path:path.join(tmp,'epub-desktop.png'),fullPage:true});
    const tool=args=>page.evaluate(args=>executeToolCall({id:'epub-test',function:{name:'read_reference',arguments:JSON.stringify(args)}}),args);
    assert.equal((await tool({id:ref.id,chapter:0,image_index:0})).ok,false);
    check('original CSS, local imports, obfuscated font, SVG illustrations and MathML; scripts and external resources inert');
    await frame().getByText('进入下一章').click();await page.waitForFunction(()=>document.querySelector('#readerLocation').textContent.startsWith('第 2 / 3 章'));await settled();
    await page.locator('#readerContent').evaluate(n=>n.scrollTop=n.scrollHeight/2);
    await until(async()=>(await api('references?note_uid='+uid)).references.find(x=>x.id===ref.id).block>10);
    const progress=(await api('references?note_uid='+uid)).references.find(x=>x.id===ref.id);
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();await page.reload({waitUntil:'commit'});await tb.waitSettled(page);await tb.openMaterials(page);await page.locator('.material-item').click();await settled();
    assert.match(await page.locator('#readerLocation').innerText(),/^第 2 \/ 3 章/);
    assert.ok(await page.locator('#readerContent').evaluate(n=>n.scrollTop>0));
    await page.getByLabel('EPUB 阅读方式').selectOption('text');await page.waitForFunction(()=>document.querySelector('#readerStatus').textContent==='全文已显示');assert.ok(await page.locator('#readerContent [data-chapter="1"][data-block="40"]').count());
    await page.locator('#readerStart').click();await page.waitForFunction(()=>document.querySelector('#readerContent').scrollTop===0);await page.getByLabel('EPUB 阅读方式').selectOption('original');await settled();
    await page.getByLabel('EPUB 章节').selectOption('2');await settled();await page.waitForFunction(()=>document.querySelector('#readerStatus').textContent.includes('固定版式'));
    assert.equal(await frame().locator('svg').count(),1);await page.screenshot({path:path.join(tmp,'epub-fixed-svg.png'),fullPage:true});
    await page.getByLabel('EPUB 章节').selectOption('0');await settled();await page.evaluate(()=>document.body.dataset.theme='night');await page.screenshot({path:path.join(tmp,'epub-night.png'),fullPage:true});
    check('chapter navigation, fixed SVG spine item, full-text alternative, source coordinates and durable reading position');
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    // The original pending card disappeared on refresh; sharing is explicit again.
    await tb.openMaterials(page);await page.getByRole('button',{name:'在下一条消息引用：原样式共读',exact:true}).click();if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    await page.locator('#bInput').fill('读取EPUB插图 '+ref.id);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value,null,{timeout:30000});
    assert.match(await page.locator('#bThread').innerText(),/已读取 EPUB 书中插图/);
    const catalog=await tool({id:ref.id,chapter:0});assert.equal(catalog.images.length,3);assert.equal(catalog.imageContent,undefined);
    const svg=await tool({id:ref.id,chapter:0,image_index:1});assert.equal(svg.ok,true);assert.match(svg.imageContent.image_url.url,/^data:image\/jpeg/);
    assert.equal((await tool({id:ref.id,chapter:0,image_index:2})).ok,false,'remote image blocked');assert.equal((await tool({id:ref.id,chapter:0,image_index:-1})).ok,false);assert.equal((await tool({id:ref.id,chapter:0,image_index:99})).ok,false);
    const bodies=fs.readFileSync(path.join(tmp,'model-requests.jsonl'),'utf8').trim().split('\n').map(JSON.parse);assert.ok(bodies.some(b=>b.request.contents.some(c=>c.parts.some(p=>p.functionResponse?.parts?.[0].inlineData.mimeType==='image/jpeg'))));
    const messages=(await api('messages?session='+encodeURIComponent(await page.evaluate(()=>state.session)))).messages;assert.ok(!JSON.stringify(messages).includes('/9j/'));
    const reply=page.locator('.b-msg.ai').filter({hasText:'已读取 EPUB 书中插图'}).last();await reply.locator('.reference-source').click();await settled();assert.equal(await frame().locator('[data-epub-image="0"]').count(),1);
    await page.locator('#readerClose').click();await page.waitForFunction(()=>document.querySelector('#referenceReader').hidden);   /* 浮窗在聊天气泡上层（z47）：先收起再操作回复按钮 */
    await reply.locator('.reply-append button').click();await page.waitForFunction(()=>noteToMarkdown().includes('&image=0'));await page.evaluate(()=>toolSaveNote(null,true));
    check('EPUB catalog is not an image dump; explicit image READ reaches Gemini and citations carry illustration identity');
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    const legacy=await upload('旧书.epub',zip(epubEntries()));
    // Simulate a real pre-feature persisted reading index without metadata.
    const db=new DatabaseSync(path.join(tmp,'alongside.db')),row=db.prepare('SELECT document FROM reference_assets WHERE id=?').get(legacy.id),legacyDoc=JSON.parse(row.document);for(const c of legacyDoc.chapters){delete c.epubPath;delete c.images;}const legacyBytes=JSON.stringify(legacyDoc);db.prepare('UPDATE reference_assets SET document=? WHERE id=?').run(legacyBytes,legacy.id);db.close();
    await page.locator('.reference-open').filter({hasText:'在字里行间一起读'}).click();await settled();assert.match(await frame().locator('h1').innerText(),/第一章/);assert.equal(JSON.stringify((await api('references/document?id='+legacy.id)).document),legacyBytes);
    await page.getByLabel('EPUB 章节').selectOption('1');await settled();assert.match(await frame().locator('h1').innerText(),/第二章/);
    check('pre-feature EPUB renders without rewriting old chapter/block indexes');
    const mobile=await context.newPage();await tb(mobile,token);await mobile.setViewportSize({width:390,height:844});await mobile.goto(base+'/#reference='+ref.id+'&chapter=0&block=0&image=0',{waitUntil:'commit'});await tb.waitSettled(mobile);await mobile.waitForSelector('.reader-epub-frame');if(await mobile.locator('#minBtn').isVisible())await mobile.locator('#minBtn').click();await harness.assertNoHorizontalOverflow(mobile,{label:'no horizontal overflow'});await mobile.screenshot({path:path.join(tmp,'epub-mobile.png'),fullPage:true});await mobile.close();
    await page.locator('#readerBack').click();if(await page.locator('#materialsReopen').isVisible())await page.locator('#materialsReopen').click();let release,started=false;const gate=new Promise(r=>release=r);await page.route('**/api/references/original?*',async route=>{const res=await route.fetch();started=true;await gate;await route.fulfill({response:res});});await page.locator('.material-item').filter({hasText:'原样式共读'}).click();await until(()=>started);await page.evaluate(()=>toolNewNote('迟到隔离'));release();await page.unroute('**/api/references/original?*');await page.waitForFunction(()=>document.querySelector('#referenceReader').hidden);assert.equal(await page.locator('.reader-epub-frame').count(),0);
    assert.deepEqual(remote.filter(url=>!url.startsWith('https://unpkg.com/@phosphor-icons/')&&!url.startsWith('https://fonts.loli.net/')),[]);assert.deepEqual(errors,[]);
    check('mobile, malicious book network isolation, and late original fetch cannot reopen another note');console.log('Evidence: '+tmp);
  }finally{await browser?.close();await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
