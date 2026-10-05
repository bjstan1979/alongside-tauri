'use strict';
// Isolated database and synthetic Google network; real browser, adapter and worker.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<250;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('Task condition timed out');}
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-tasks-'));
  for(const f of ['alongside-bookshelves.js', 'alongside-bridge.js', 'alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js','alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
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
    assert.equal(await page.locator('#readerQuote').count(),0);
    await page.locator('#readerBack').click();
    await page.locator('.material-row').filter({hasText:'读书调研'}).getByRole('button',{name:'在下一条消息引用'}).click();
    assert.equal(await page.locator('.reference-chip').filter({hasText:'读书调研'}).count(),1);
    assert.equal(await page.evaluate(()=>state.referenceQuote??null),null);
    await page.locator('.material-item').filter({hasText:'读书调研'}).click();await page.waitForSelector('#readerContent strong');
    if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
    await page.locator('#materialsResize').focus();await page.keyboard.press('ArrowLeft');const width=await page.locator('#materialsPanel').evaluate(n=>n.offsetWidth);assert.equal(width,410);
    await page.evaluate(()=>document.body.dataset.theme='night');await page.screenshot({path:path.join(tmp,'night-results.png'),fullPage:true});await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.equal(await page.locator('#materialsPanel').evaluate(n=>n.offsetWidth),width);
    const shifted=await page.locator('#bubble').evaluate(n=>parseFloat(n.style.left));await page.locator('#materialsClose').click();assert.ok(await page.locator('#bubble').evaluate((n,x)=>parseFloat(n.style.left)>x,shifted),'untouched chat returns after panel closes');await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.ok(await page.locator('#materialsPanel').isHidden());
    await page.locator('#referencesBtn').click();if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    const handle=await page.locator('#bWatch').boundingBox();await page.mouse.move(handle.x+15,handle.y+8);await page.mouse.down();await page.mouse.move(handle.x-25,handle.y+48,{steps:5});await page.mouse.up();
    const dragged=await page.locator('#bubble').evaluate(n=>n.style.left);await page.locator('#materialsClose').click();assert.equal(await page.locator('#bubble').evaluate(n=>n.style.left),dragged,'manual dragging wins over temporary avoidance');await page.locator('#minBtn').click();
    await page.setViewportSize({width:390,height:844});await page.locator('#referencesBtn').click();await page.locator('.material-item').filter({hasText:'读书调研'}).click();await page.waitForSelector('#readerContent strong');await page.screenshot({path:path.join(tmp,'mobile-results.png'),fullPage:true});assert.equal(await page.locator('.page').evaluate(n=>getComputedStyle(n).visibility),'hidden');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.locator('#materialsClose').click();assert.ok(await page.locator('.page').isVisible());
    check('result library reference, coordinated desktop layout, remembered collapse/width, day/night and narrow screens');
    await page.setViewportSize({width:1520,height:1000});await page.locator('#referencesBtn').click();await page.locator('.material-item').filter({hasText:'读书调研'}).click();await page.locator('#readerTaskActions').getByRole('button',{name:'继续研究',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('#taskForm').hidden&&!document.querySelector('#taskSave').disabled);assert.equal(await page.locator('#taskReferences input:checked').count(),2);assert.match(await page.locator('#taskParent').innerText(),/原成果保留/);
    await page.locator('#taskForm [name=title]').fill('继续研究读书问题');await page.locator('#taskForm [name=instruction]').fill('请核实原报告的结论');await page.locator('#taskSave').click();await page.waitForSelector('.task-item');
    let data=(await api('tasks?note_uid='+uid)).data,follow=data.tasks.find(t=>t.title==='继续研究读书问题');assert.equal(follow.parent_run_id,run.id);assert.ok(follow.reference_ids.includes(run.reference_id));
    const followRow=page.locator('.task-item').filter({hasText:'继续研究读书问题'});await followRow.getByRole('button',{name:'立即执行',exact:true}).click();await until(async()=>(await api('tasks?note_uid='+uid)).data.runs.some(r=>r.task_id===follow.id&&r.status==='completed'));
    await page.waitForResponse(r=>r.url().includes('/api/tasks?'));await followRow.getByRole('button',{name:'查看记录'}).click();await page.waitForSelector('.task-lineage button');assert.match(await page.locator('.task-lineage').innerText(),/研究起点.*读书调研/);
    await page.locator('.task-lineage button').click();await page.waitForFunction(()=>document.querySelector('.task-run-title')?.textContent==='读书调研');assert.match(await page.locator('.task-lineage').innerText(),/后续研究/);
    await page.locator('#tasksTab').click();await page.locator('#taskNew').click();await page.waitForFunction(()=>!document.querySelector('#taskForm').hidden&&!document.querySelector('#taskSave').disabled);
    await page.locator('#taskForm [name=title]').fill('周期研究');await page.locator('#taskForm [name=instruction]').fill('关注新增和变化');await page.locator('#taskForm [name=when]').selectOption('daily');await page.locator('#taskForm [name=timezone]').fill('Asia/Shanghai');await page.locator('#taskForm [name=time]').fill('09:30');await page.locator('#taskForm [name=missed]').selectOption('ask');await page.locator('#taskForm [name=web]').uncheck();await page.locator('#taskSave').click();await page.waitForSelector('.task-item');
    let cycleRow=page.locator('.task-item').filter({hasText:'周期研究'});await cycleRow.getByRole('button',{name:'编辑',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('#taskForm').hidden&&!document.querySelector('#taskSave').disabled);assert.equal(await page.locator('#taskForm [name=time]').inputValue(),'09:30');await page.locator('#taskForm [name=when]').selectOption('weekly');await page.locator('#taskForm [name=weekday]').selectOption('5');await page.evaluate(()=>document.body.dataset.theme='night');await page.screenshot({path:path.join(tmp,'schedule-night.png'),fullPage:true});await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'schedule-mobile.png'),fullPage:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.setViewportSize({width:1520,height:1000});await page.locator('#taskSave').click();await page.waitForSelector('.task-item');
    data=(await api('tasks?note_uid='+uid)).data;const cycle=data.tasks.find(t=>t.title==='周期研究');assert.equal(cycle.schedule.kind,'weekly');assert.equal(cycle.schedule.weekday,5);assert.equal(cycle.version,2);assert.equal(data.runs.filter(r=>r.task_id===cycle.id).length,0);
    await cycleRow.getByRole('button',{name:'暂停任务',exact:true}).click();await cycleRow.getByRole('button',{name:'恢复任务',exact:true}).click();await cycleRow.getByRole('button',{name:'立即执行',exact:true}).waitFor();
    for(let i=0;i<2;i++){const next=(await api('tasks/run',{id:cycle.id})).data;await until(async()=>(await api('tasks/run?id='+next.run_id)).data.status==='completed');}
    await page.waitForResponse(r=>r.url().includes('/api/tasks?'));await cycleRow.getByRole('button',{name:'查看记录'}).click();await page.getByText('与上次成果对照',{exact:true}).click();await page.waitForSelector('.task-diff ins');assert.ok(await page.locator('.task-diff ins').count());assert.match(await page.locator('#taskRunView').innerText(),/模型请求 2\/9/);await page.evaluate(()=>document.body.dataset.theme='night');await page.screenshot({path:path.join(tmp,'cycle-diff-night.png'),fullPage:true});await page.evaluate(()=>document.body.dataset.theme='paper');await page.screenshot({path:path.join(tmp,'cycle-diff-day.png'),fullPage:true});
    assert.equal(await page.evaluate(()=>noteToMarkdown()),before);assert.equal((await api('messages?session='+encodeURIComponent(session))).data.messages.length,originalMessages.length);
    check('editable zoned daily/weekly schedules, pause/resume, explicit inherited follow-up, immutable lineage and safe periodic diff');
    await page.close();
    const create=async(extra={})=>(await api('tasks',{note_uid:uid,title:'后台验证',instruction:'报告',reference_ids:[],model:'gemini-test',effort:'',web:false,...extra})).data;
    const scheduled=await create({due_at:Date.now()+5000});await stop();start();await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));await until(async()=>(await api('tasks/run?id='+scheduled.run_id)).data.status==='completed');
    const stopped=await create({instruction:'task-stop'});await until(async()=>(await api('tasks/run?id='+stopped.run_id)).data.report.includes('整理'));await api('tasks/cancel',{id:stopped.run_id});await until(async()=>(await api('tasks/run?id='+stopped.run_id)).data.status==='cancelled');assert.equal((await api('tasks/run?id='+stopped.run_id)).data.reference_id,null);
    const interrupted=await create({instruction:'task-stop'});await until(async()=>(await api('tasks/run?id='+interrupted.run_id)).data.report.includes('整理'));
    await stop();start();await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));const interruptedRun=(await api('tasks/run?id='+interrupted.run_id)).data;assert.equal(interruptedRun.status,'awaiting_confirmation');assert.equal(interruptedRun.recoverable,true);assert.equal(interruptedRun.tool_count,1);assert.equal((await api('tasks/resume',{id:interrupted.run_id})).status,409);
    page=await openPage();if(await page.locator('#materialsPanel').isHidden())await page.locator('#referencesBtn').click();await page.locator('#tasksTab').click();await page.waitForSelector('.task-item');const interruptedRow=page.locator('.task-item').filter({hasText:'等待确认'});await interruptedRow.getByRole('button',{name:'查看记录'}).click();await page.waitForSelector('#taskRunView .task-error');
    /* askConfirm 应用内对话框：取消=不续跑，确认=续跑 */
    await page.getByRole('button',{name:'继续执行',exact:true}).click();await page.locator('.ask-confirm-dialog').getByRole('button',{name:'取消'}).click();assert.equal((await api('tasks/run?id='+interrupted.run_id)).data.status,'awaiting_confirmation');
    fs.writeFileSync(path.join(tmp,'resume-task'),'fixture only');await page.getByRole('button',{name:'继续执行',exact:true}).click();await page.locator('.ask-confirm-dialog').getByRole('button',{name:'确认'}).click();await until(async()=>(await api('tasks/run?id='+interrupted.run_id)).data.status==='completed');const resumed=(await api('tasks/run?id='+interrupted.run_id)).data;assert.equal(resumed.tool_count,1);assert.equal(resumed.round_count,3);
    assert.equal((await api('tasks?note_uid='+uid,undefined,'wrong')).status,401);assert.equal((await fetch(base+'/alongside-tasks.js')).status,404);assert.equal((await fetch(base+'/alongside-task-schedule.js')).status,404);
    const bob=(await api('users',{name:'task-bob'})).data;assert.equal((await api('tasks/run?id='+run.id,undefined,bob.token)).status,404);
    assert.deepEqual(errors,[]);check('scheduled run survives restart, stop aborts stream, interrupted requests never auto-replay, private routes and tenant boundaries');
    await page.evaluate(()=>logExchange('user',{text:'同一会话的记忆锚点：我们关注理解而非效率',meta:{kind:'request'}}));
    const delegated=await page.evaluate(()=>executeToolCall({id:'delegate-check',function:{name:'task_manage',arguments:JSON.stringify({action:'create',options:{title:'AI委派验证',instruction:'按背景调查',due_at:null,web:false}})}}));
    assert.ok(delegated.ok,JSON.stringify(delegated));let delegatedTask=(await api('tasks?note_uid='+uid)).data.tasks.find(t=>t.id===delegated.id);assert.equal(delegatedTask.created_by,'agent');
    const denied=await page.evaluate(()=>executeToolCall({id:'denied-wake',function:{name:'task_manage',arguments:JSON.stringify({action:'create',options:{title:'未授权唤醒',instruction:'继续思考',execution_mode:'wake',due_at:null}})}}));assert.equal(denied.ok,false);
    await page.locator('#tasksTab').click();await page.locator('#taskAllowAIWake').check();await until(async()=>(await api('tasks/preferences?note_uid='+uid)).data.allow_ai_wake);
    await page.locator('#taskNew').click();await page.waitForFunction(()=>!document.querySelector('#taskSave').disabled);await page.locator('#taskForm [name=execution_mode]').selectOption('wake');assert.ok(await page.locator('#taskNotifyLabel').isHidden());
    await page.screenshot({path:path.join(tmp,'wake-form.png'),fullPage:true});await page.locator('#taskFormBack').click();
    const gate={note_uid:uid,session,client_id:'test-foreground'};await api('tasks/foreground',{...gate,action:'acquire'});
    const waking=await page.evaluate(()=>executeToolCall({id:'wake-check',function:{name:'task_manage',arguments:JSON.stringify({action:'create',options:{title:'原会话唤醒',instruction:'延续同一会话，看看任务状态',execution_mode:'wake',web:false}})}}));assert.ok(waking.ok,JSON.stringify(waking));
    assert.equal((await api('tasks/run?id='+waking.run_id)).data.status,'queued');
    await page.evaluate(()=>toolNewNote('另一本笔记'));await page.evaluate(()=>toolSaveNote(null,true));const otherUid=await page.evaluate(()=>state.noteUid);
    const wakeNote=(await api('notes/get',{note_uid:uid})).data.note;
    const renewed='s-archived-wake-session-0001';
    assert.equal((await api('session',{action:'restart',note_uid:uid,session,expected_version:wakeNote.version,next_session:renewed})).status,200);
    await api('tasks/foreground',{...gate,session:renewed,action:'release'});await page.close();
    await until(async()=>(await api('tasks/run?id='+waking.run_id)).data.status==='completed');
    const shelves=(await api('bookshelves')).data.bookshelves,wakeShelf=shelves.find(s=>s.notes.some(n=>n.note_uid===uid));
    assert.equal((await api('bookshelves/session',{bookshelf_uid:wakeShelf.bookshelf_uid,session,expected_version:wakeShelf.version})).status,200);
    page=await openPage();assert.equal(await page.evaluate(()=>state.noteUid),otherUid);assert.ok((await page.locator('#bThread').innerText()).includes('沿着同一会话'));
    await page.evaluate(uid=>toolLoadNote(uid),uid);assert.equal(await page.evaluate(()=>state.session),session);await page.waitForFunction(()=>document.querySelector('#bThread').textContent.includes('沿着同一会话'));
    const replies=(await api('tasks/replies?note_uid='+uid+'&session='+session)).data.messages;assert.equal(replies.length,1);assert.equal(await page.locator('[data-source-message="'+replies[0].id+'"]').count(),1);
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.equal(await page.locator('[data-source-message="'+replies[0].id+'"]').count(),1);assert.equal(await page.evaluate(()=>noteToMarkdown()),before);
    const saved=(await api('notes/get',{note_uid:uid})).data.note;
    assert.ok(saved.wake_page_id);assert.equal(saved.current_page_id,'page-1');assert.equal(saved.session,session);
    assert.equal(await page.evaluate(()=>state.pageList.length),2);
    const oldVersion=await page.evaluate(()=>state.noteVersion);
    const windowId=await page.evaluate(()=>sessionStorage.getItem('alongside.task-window'));
    await api('tasks/foreground',{...gate,client_id:windowId,action:'release'});
    const again=await api('tasks/run',{id:waking.id});assert.equal(again.status,200);
    await until(async()=>(await api('tasks/run?id='+again.data.run_id)).data.status==='completed');
    assert.equal(await page.evaluate(()=>state.pageId),'page-1');assert.equal(await page.evaluate(()=>noteToMarkdown()),before);
    assert.equal(await page.evaluate(()=>state.noteVersion),oldVersion);
    const saveResult=await page.evaluate(()=>toolSaveNote(null,true));assert.match(saveResult,/^已更新/);
    assert.equal(await page.evaluate(()=>state.pageList.length),2);
    const companion=(await api('note-pages?note_uid='+uid+'&page_id='+saved.wake_page_id)).data.note;
    assert.equal((companion.content_md.match(/醒来后留下的精炼想法/g)||[]).length,2);
    assert.equal((await api('notes',{note_uid:uid,page_id:saved.wake_page_id,session,expected_version:oldVersion,title:companion.title,content_md:'不应覆盖',content_json:companion.content_json})).status,409);
    await page.locator('#notePageNext').click();await page.waitForFunction(id=>state.pageId===id&&!state.turningPage,saved.wake_page_id);
    assert.match(await page.locator('#pmHost').innerText(),/醒来后留下的精炼想法/);assert.equal(await page.evaluate(()=>state.session),session);
    await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));
    await page.screenshot({path:path.join(tmp,'wake-page.png'),fullPage:true});
    await page.locator('#notePagePrevious').click();await page.waitForFunction(()=>state.pageId==='page-1');assert.equal(await page.evaluate(()=>noteToMarkdown()),before);
    assert.equal((await fetch(base+'/alongside-task-session.js')).status,404);assert.deepEqual(errors,[]);
    check('real agent task tools, explicit wake opt-in, foreground deferral, browser-closed original-memory wake, cross-note isolation and reload deduplication');
    console.log('Task regression artifacts: '+tmp);
  }catch(e){try{if(page){const dump=await page.evaluate(()=>{const ask=document.querySelector('.ask-confirm-dialog');const info=a=>{if(!a)return null;const r=a.getBoundingClientRect(),cs=getComputedStyle(a);return {open:a.open,connected:a.isConnected,rect:{x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)},display:cs.display,vis:cs.visibility,opacity:cs.opacity,backdrop:getComputedStyle(a,'::backdrop').display};};return {dialogs:[...document.querySelectorAll('dialog')].map(d=>({cls:d.className,open:d.open})),ask:info(ask),askBtns:ask?[...ask.querySelectorAll('button')].map(b=>({t:b.textContent,off:b.offsetWidth+'x'+b.offsetHeight})):[]};});console.error('DOM-DUMP:',JSON.stringify(dump));}}catch(e2){console.error('dump fail',e2.message);}
  console.error('Task regression artifacts: '+tmp);if(page&&!page.isClosed())await page.screenshot({path:path.join(tmp,'failure.png'),fullPage:true}).catch(()=>{});throw e;}
  finally{await browser?.close();await stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
