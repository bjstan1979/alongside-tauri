'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),http=require('node:http'),vm=require('node:vm'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-current-page-'));
const port=()=>new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
async function until(fn,ms=15000){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('Current-page fixture timed out');}
(async()=>{
  const appPort=await port(),sitePort=await port(),token='current-page-isolated-token';
  for(const f of ['alongside-bridge.js','alongside-core.js','alongside-pages.js','alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const extensionSource=fs.readFileSync(path.join(root,'browser-companion/background.js'),'utf8');
  const extractor=vm.runInNewContext(extensionSource+'\ncaptureVisiblePage;', {chrome:{runtime:{onMessage:{addListener(){}}},windows:{onFocusChanged:{addListener(){}}},storage:{session:{async get(){return {};},async set(){}}}}});
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(appPort)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  const site=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><title>登录后读到的研究材料</title><main><h1>内部研究材料</h1><p>这段需要登录后才能看见，应该进入笔记资料。</p><form><input type="password" value="secret-never-save"></form><nav><p>导航文字不应收录。</p></nav><h2>证据</h2><p>第二段有清晰的来源位置。</p></main>');});
  await new Promise(resolve=>site.listen(sitePort,'127.0.0.1',resolve));
  let context;
  try{
    await until(()=>fetch(`http://127.0.0.1:${appPort}`).then(r=>r.ok).catch(()=>false));
    context=await chromium.launchPersistentContext(path.join(tmp,'chrome-profile'),{executablePath:'/usr/bin/google-chrome',headless:Boolean(process.env.CI)||!process.env.DISPLAY,viewport:{width:1440,height:960}});
    const app=context.pages()[0]||await context.newPage(),errors=[];app.on('pageerror',e=>errors.push(e.message));
    await tb(app,token);await app.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    await app.goto(`http://127.0.0.1:${appPort}/`,{waitUntil:'domcontentloaded'});await tb.waitSettled(app);
    await app.evaluate(()=>toolSaveNote(null,true));const uid=await app.evaluate(()=>state.noteUid);
    await app.locator('#pipBtn').click();
    await until(()=>context.pages().some(p=>p!==app&&p.url().startsWith('about:blank')));
    const pip=context.pages().find(p=>p!==app&&p.url().startsWith('about:blank'));
    await pip.setViewportSize({width:420,height:600});
    await pip.locator('#currentPageBtn').waitFor({state:'visible'});
    try{await pip.waitForFunction(()=>getComputedStyle(document.querySelector('#bThread')).display==='flex',null,{timeout:10000});}
    catch(error){console.error('PiP styles:',await pip.evaluate(()=>({links:[...document.querySelectorAll('link')].map(l=>({href:l.href,sheet:!!l.sheet})),body:document.body.className,style:getComputedStyle(document.querySelector('#bThread')).cssText,display:getComputedStyle(document.querySelector('#bThread')).display,origin:location.origin})));throw error;}
    await pip.screenshot({path:path.join(tmp,'pip-chat.png')});
    const sitePage=await context.newPage();await sitePage.goto(`http://127.0.0.1:${sitePort}/protected`,{waitUntil:'domcontentloaded'});await sitePage.bringToFront();
    const captured=await sitePage.evaluate(extractor);
    assert.doesNotMatch(JSON.stringify(captured),/secret-never-save|导航文字/);
    await app.evaluate(snapshot=>window.addEventListener('message',event=>{
      if(event.source!==window||event.data?.channel!=='alongside-current-page-v1'||event.data.type!=='capture')return;
      window.postMessage({channel:'alongside-current-page-v1',type:'result',id:event.data.id,reply:{ok:true,page:snapshot}},location.origin);
    }),captured);
    await pip.locator('#currentPageBtn').click();
    await pip.locator('.current-page-preview').waitFor({timeout:15000});
    assert.equal(await pip.locator('.current-page-actions .primary').innerText(),'发送到资料库');
    await pip.screenshot({path:path.join(tmp,'current-page-preview.png')});
    assert.match(await pip.locator('.current-page-preview').innerText(),/登录后读到的研究材料/);
    assert.doesNotMatch(await pip.locator('.current-page-preview').innerText(),/secret-never-save|导航文字/);
    await pip.locator('.current-page-actions button').first().click();
    const headers={'X-Alongside-Token':token};
    const refs=()=>fetch(`http://127.0.0.1:${appPort}/api/references?note_uid=${uid}`,{headers}).then(r=>r.json()).then(r=>r.references);
    assert.equal((await refs()).length,0);
    await pip.locator('#currentPageBtn').click();await pip.locator('.current-page-actions .primary').click();
    await until(async()=>((await refs()).length===1));
    const [ref]=await refs();assert.equal(ref.kind,'webpage');assert.equal(ref.shared,false);assert.equal(ref.source_url,`http://127.0.0.1:${sitePort}/protected`);
    assert.equal(await pip.locator('.reference-chip').count(),0);
    const read=await fetch(`http://127.0.0.1:${appPort}/api/references/read?id=${ref.id}`,{headers}).then(r=>r.json());
    assert.match(JSON.stringify(read.blocks),/这段需要登录后才能看见/);assert.doesNotMatch(JSON.stringify(read.blocks),/secret-never-save|导航文字/);
    assert.equal((await fetch(`http://127.0.0.1:${appPort}/api/references/read?id=${ref.id}&note_uid=${uid}&shared=1`,{headers})).status,404);
    const invalid=await fetch(`http://127.0.0.1:${appPort}/api/references/upload`,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({note_uid:uid,name:'伪造网页',kind:'webpage',source_url:'javascript:alert(1)',data:Buffer.from('正文').toString('base64'),document:{title:'伪造网页',chapters:[{title:'伪造网页',blocks:[{type:'p',text:'正文'}]}]}})});
    assert.equal(invalid.status,400);assert.equal((await refs()).length,1);
    const call={function:{name:'save_current_page',arguments:'{}'}};
    const blocked=await app.evaluate(tc=>executeToolCall(tc,{readOnly:true}),call);assert.equal(blocked.ok,false);
    const pending=app.evaluate(tc=>executeToolCall(tc),call);
    await pip.locator('.current-page-preview').waitFor();await pip.locator('.current-page-actions button').first().click();
    assert.equal((await pending).cancelled,true);assert.equal((await refs()).length,1);
    await pip.locator('#bInput').fill('继续陪我看这页');await pip.locator('#bSend').click();
    await pip.waitForFunction(()=>document.querySelector('#bThread').textContent.includes('还没有接入真实模型'));
    await app.locator('#referencesBtn').click();await app.locator('.material-item').filter({hasText:'登录后读到的研究材料'}).click();await app.locator('#referenceReader').waitFor({state:'visible'});
    assert.equal(await app.locator('#readerMeta a').getAttribute('href'),ref.source_url);
    await app.locator('#readerBack').click();assert.equal(await app.locator('.material-item').filter({hasText:'登录后读到的研究材料'}).isVisible(),true);
    await app.locator('.material-row').filter({hasText:'登录后读到的研究材料'}).getByRole('button',{name:'在下一条消息引用'}).click();
    await pip.locator('.reference-chip').filter({hasText:'登录后读到的研究材料'}).locator('.reference-remove').click();
    assert.equal((await refs()).length,1);
    assert.equal((await refs())[0].shared,false);
    await pip.close();await app.locator('#bubble').waitFor({state:'attached'});
    assert.equal(await app.locator('#bInput').count(),1);
    assert.deepEqual(errors,[]);
    console.log('PASS: real Chrome extracts page text and exercises PiP preview, private upload, and bubble restoration with simulated extension relay');
    console.log('Evidence: '+tmp);
  }finally{await context?.close();child.kill('SIGTERM');await new Promise(resolve=>site.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
