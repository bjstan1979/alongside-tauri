'use strict';
// Isolated database and synthetic Google network; real browser, adapter and worker.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<250;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('Task condition timed out');}
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-tasks-'));
  for(const f of ['alongside-bridge.js','alongside-core.js','alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  fs.copyFileSync(path.join(__dirname,'antigravity-fixture.cjs'),path.join(tmp,'fixture.cjs'));
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='tasks-test-only-token',errors=[];
  let child,browser,page;
  function start(){child=spawn(process.execPath,['--require',path.join(tmp,'fixture.cjs'),path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});const log=fs.createWriteStream(path.join(tmp,'bridge.log'),{flags:'a'});child.stdout.pipe(log);child.stderr.pipe(log);}
  async function stop(){if(child&&child.exitCode===null){const exit=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await exit;}}
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const check=s=>console.log('PASS: '+s);
  try{
    start();await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));
    const login=await api('antigravity/login',{}),state=new URL(login.data.url).searchParams.get('state');
    assert.equal((await api('antigravity/complete',{callback:'http://localhost:51121/oauth-callback?state='+state+'&code=task-code'})).status,200);
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});const context=await browser.newContext({viewport:{width:1520,height:1000}});
    const openPage=async()=>{const p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));await tb(p,token);await p.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({provider:'antigravity',model:'gemini-test'}));});await p.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());await p.goto(base,{waitUntil:'commit'});await tb.waitSettled(p);return p;};
    page=await openPage();await page.evaluate(()=>setEditorHTML('<h1>共读研究</h1><p>我继续写我的笔记。</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid),before=await page.evaluate(()=>noteToMarkdown()),session=await page.evaluate(()=>state.session);
    const originalMessages=(await api('messages?session='+encodeURIComponent(session))).data.messages;
    await page.locator('#referenceFile').setInputFiles({name:'共读材料.md',mimeType:'text/markdown',buffer:Buffer.from('# 共读材料\n\n阅读使我们获得新的理解。')});await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'));
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    await page.locator('#agreementBtn').click();await page.locator('#agreementTasks').click();if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();await page.locator('#taskNew').click();
    await page.locator('#taskForm [name=model]').selectOption('gemini-test');await page.locator('#taskForm [name=title]').fill('读书调研');await page.locator('#taskForm [name=instruction]').fill('task-wait 阅读材料，整理一份报告');
    assert.equal(await page.locator('#taskReferences input:checked').count(),0);await page.locator('#taskReferences input').first().check();await page.locator('#taskForm [name=web]').uncheck();
    await page.locator('#taskSave').click();await page.waitForSelector('.task-item');assert.equal((await api('tasks?note_uid='+uid)).data.runs.length,0);
    const row=page.locator('.task-item').filter({hasText:'读书调研'});await row.getByRole('button',{name:'定时执行',exact:true}).click();await row.locator('input').fill('2099-01-01T12:00');
    // A real polling response must not erase the inline scheduling form.
    await page.waitForResponse(r=>r.url().includes('/api/tasks?'));assert.equal(await row.locator('input').inputValue(),'2099-01-01T12:00');await row.getByRole('button',{name:'取消',exact:true}).click();
    await row.getByRole('button',{name:'立即执行',exact:true}).click();await until(async()=>(await api('tasks?note_uid='+uid)).data.runs[0]?.status==='running');
    await page.close();await until(async()=>(await api('tasks?note_uid='+uid)).data.runs[0]?.status==='completed');
    let run=(await api('tasks?note_uid='+uid)).data.runs[0];assert.equal((await api('messages?session='+encodeURIComponent(session))).data.messages.length,originalMessages.length);
    page=await openPage();assert.equal(await page.evaluate(()=>noteToMarkdown()),before);await page.locator('#referencesBtn').click();await page.waitForSelector('.material-item');
    await page.locator('.material-item').filter({hasText:'读书调研'}).click();await page.waitForSelector('#readerTaskActions .reply-append button');await page.waitForSelector('#readerContent strong');assert.equal(await page.evaluate(()=>window.taskXSS),undefined);
    assert.equal(await page.locator('#readerTaskActions .reply-append svg').count(),1,'collection icon works without CDN fonts');await page.screenshot({path:path.join(tmp,'desktop-results.png'),fullPage:true});
    const bounds=await page.evaluate(()=>({note:document.querySelector('#pmHost').getBoundingClientRect().right,panel:document.querySelector('#materialsPanel').getBoundingClientRect().left,overflow:document.documentElement.scrollWidth>innerWidth}));assert.ok(bounds.note<=bounds.panel);assert.equal(bounds.overflow,false);
    await page.locator('#readerTaskActions .reply-append button').click();await page.waitForFunction(()=>noteToMarkdown().includes('独立调研成果'));assert.match(await page.evaluate(()=>noteToMarkdown()),new RegExp(run.reference_id));
    await page.evaluate(()=>window.pmView.focus());await page.keyboard.press('Control+z');await page.waitForFunction(text=>noteToMarkdown()===text,before);
    check('saved tasks, stable scheduling form, browser-closed execution, rich report, explicit append and undo without chat pollution');
    await page.locator('#readerContent').focus();await page.evaluate(()=>{const n=document.querySelector('#readerContent strong'),r=document.createRange();r.selectNodeContents(n);const s=getSelection();s.removeAllRanges();s.addRange(r);});await page.waitForFunction(()=>!document.querySelector('#readerQuote').disabled);await page.locator('#readerQuote').click();assert.equal(await page.evaluate(()=>state.referenceQuote.id),run.reference_id);
    await page.locator('#bRefX').click();if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
    await page.locator('#materialsResize').focus();await page.keyboard.press('ArrowLeft');const width=await page.locator('#materialsPanel').evaluate(n=>n.offsetWidth);assert.equal(width,410);
    await page.evaluate(()=>document.body.dataset.theme='night');await page.screenshot({path:path.join(tmp,'night-results.png'),fullPage:true});await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.equal(await page.locator('#materialsPanel').evaluate(n=>n.offsetWidth),width);
    const shifted=await page.locator('#bubble').evaluate(n=>parseFloat(n.style.left));await page.locator('#materialsClose').click();assert.ok(await page.locator('#bubble').evaluate((n,x)=>parseFloat(n.style.left)>x,shifted),'untouched chat returns after panel closes');await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.ok(await page.locator('#materialsPanel').isHidden());
    await page.locator('#referencesBtn').click();if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    const handle=await page.locator('#bWatch').boundingBox();await page.mouse.move(handle.x+15,handle.y+8);await page.mouse.down();await page.mouse.move(handle.x-25,handle.y+48,{steps:5});await page.mouse.up();
    const dragged=await page.locator('#bubble').evaluate(n=>n.style.left);await page.locator('#materialsClose').click();assert.equal(await page.locator('#bubble').evaluate(n=>n.style.left),dragged,'manual dragging wins over temporary avoidance');await page.locator('#minBtn').click();
    await page.setViewportSize({width:390,height:844});await page.locator('#referencesBtn').click();await page.locator('.material-item').filter({hasText:'读书调研'}).click();await page.waitForSelector('#readerContent strong');await page.screenshot({path:path.join(tmp,'mobile-results.png'),fullPage:true});assert.equal(await page.locator('.page').evaluate(n=>getComputedStyle(n).visibility),'hidden');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.locator('#materialsClose').click();assert.ok(await page.locator('.page').isVisible());
    check('result quotation, coordinated desktop layout, remembered collapse/width, day/night and narrow screens');
    await page.close();
    const create=async(extra={})=>(await api('tasks',{note_uid:uid,title:'后台验证',instruction:'报告',reference_ids:[],model:'gemini-test',effort:'',web:false,...extra})).data;
    const scheduled=await create({due_at:Date.now()+5000});await stop();start();await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));await until(async()=>(await api('tasks/run?id='+scheduled.run_id)).data.status==='completed');
    const stopped=await create({instruction:'task-stop'});await until(async()=>(await api('tasks/run?id='+stopped.run_id)).data.report.includes('整理'));await api('tasks/cancel',{id:stopped.run_id});await until(async()=>(await api('tasks/run?id='+stopped.run_id)).data.status==='cancelled');assert.equal((await api('tasks/run?id='+stopped.run_id)).data.reference_id,null);
    const interrupted=await create({instruction:'task-stop'});await until(async()=>(await api('tasks/run?id='+interrupted.run_id)).data.report.includes('整理'));
    await stop();start();await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));assert.equal((await api('tasks/run?id='+interrupted.run_id)).data.status,'interrupted');
    assert.equal((await api('tasks?note_uid='+uid,undefined,'wrong')).status,401);assert.equal((await fetch(base+'/alongside-tasks.js')).status,404);
    const bob=(await api('users',{name:'task-bob'})).data;assert.equal((await api('tasks/run?id='+run.id,undefined,bob.token)).status,404);
    assert.deepEqual(errors,[]);check('scheduled run survives restart, stop aborts stream, interrupted requests never auto-replay, private routes and tenant boundaries');
    console.log('Task regression artifacts: '+tmp);
  }catch(e){console.error('Task regression artifacts: '+tmp);if(page&&!page.isClosed())await page.screenshot({path:path.join(tmp,'failure.png'),fullPage:true}).catch(()=>{});throw e;}
  finally{await browser?.close();await stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
