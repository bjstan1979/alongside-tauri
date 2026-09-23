'use strict';
// Fresh Chrome profile, real bridge/SQLite. Only the model response is synthetic.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),{chromium}=require('playwright');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
const until=async f=>{for(let i=0;i<200;i++){if(await f())return;await new Promise(r=>setTimeout(r,75));}throw Error('等待验证条件超时');};
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-protection-'));
  for(const f of ['alongside-bridge.js','alongside-core.js','alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-schedule.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='protection-isolated-fixture',env={...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_BACKUP_DIR:path.join(tmp,'snapshots'),ALONGSIDE_BACKUP_NAS_DIR:path.join(tmp,'not-mounted','automatic'),ALONGSIDE_BACKUP_NAS_MOUNT:path.join(tmp,'not-mounted'),ALONGSIDE_BACKUP_NAS_SOURCE:'//fixture/missing'};
  let child,browser,page,requests=[];const errors=[];
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const stop=async()=>{if(child&&child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}};
  const start=async()=>{child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env,stdio:'ignore'});await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));};
  const ready=async p=>p.waitForFunction(()=>window.__alongsideBN?.ready()&&!document.querySelector('#tokModal'));
  try{
    await start();browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
    page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(t=>{localStorage.setItem('alongside_bridge_token',t);localStorage.setItem('alongside.mode','quiet');},token);
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.route('**/fixture-model/chat/completions',async r=>{requests.push(r.request().postDataJSON());await r.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:'**保留自己的声音**，先把最想说的一件事写清楚。'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'});});
    await page.goto(base);await ready(page);await page.locator('#welcomeDialog').waitFor({state:'visible'});
    assert.match(await page.locator('#welcomeDialog').innerText(),/你慢慢写，/);assert.match(await page.locator('#welcomeDialog').innerText(),/发送给你选择的模型/);
    assert.equal(requests.length,0);await page.screenshot({path:path.join(tmp,'welcome-desktop.png')});
    await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'welcome-mobile.png')});assert.ok(await page.locator('#welcomeDialog').evaluate(e=>e.getBoundingClientRect().right<=innerWidth&&e.scrollWidth<=e.clientWidth));await page.setViewportSize({width:1440,height:960});
    await page.locator('#welcomeWrite').click();await page.reload();await ready(page);assert.equal(await page.locator('#welcomeDialog').isVisible(),false);
    console.log('PASS: fresh visitor introduction, privacy boundary, no automatic model calls, durable dismissal');
    await page.locator('#settingsBtn').click();await page.locator('#guideSettings').click();await page.locator('#helpPractice').click();
    await page.locator('#practiceGuide').waitFor({state:'visible'});let g=(await api('guide')).data;const uid=g.practice_uid;assert.ok(uid);
    await page.keyboard.type('我想写自己的故事。');await page.keyboard.press('Enter');await page.keyboard.type('但开头还说不清。');
    await page.waitForFunction(()=>document.querySelector('#autosave').dataset.sync==='synced');
    const original=(await api('notes/get',{note_uid:uid})).data.note.content_md;
    assert.match(original,/但开头还说不清/);
    await page.locator('#practiceNext').click();await page.locator('#practiceAction').click();assert.equal(await page.locator('#settingsModel').isVisible(),true);assert.equal(requests.length,0);
    await page.locator('#cfgBase').fill(base+'/fixture-model');await page.locator('#cfgKey').fill('fixture');await page.locator('#cfgModel').fill('fixture');await page.locator('#cfgSave').click();await page.locator('#settingsBtn').click();
    await page.evaluate(()=>{const v=window.pmView,text='但开头还说不清。';let start;v.state.doc.descendants((n,p)=>{if(n.isText&&n.text.includes(text))start=p+n.text.indexOf(text);});v.focus();v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,start,start+text.length)).scrollIntoView());document.dispatchEvent(new Event('selectionchange'));});
    await page.locator('#selUnclearBtn').click();
    await page.locator('#bThread .b-msg.ai strong').last().waitFor();assert.ok(requests.length>0);
    assert.equal((await api('notes/get',{note_uid:uid})).data.note.content_md,original);
    const tools=requests.at(-1).tools?.map(x=>x.function.name)||[];assert.ok(!tools.some(n=>/^(edit_|insert_|new_note|load_note|save_note|remember)/.test(n)),tools.join(','));
    await page.locator('#practiceNext').click();assert.equal(await page.locator('.reply-append').count(),0);
    await page.evaluate(()=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section==='thoughts');e.setTextCursorPosition(s.children[0],'end');e.focus();});
    await page.keyboard.type('保留自己的声音，先写最想说的那件事。');
    await until(async()=>((await api('notes/get',{note_uid:uid})).data.note.content_md||'').includes('保留自己的声音'));
    await page.locator('#practiceNext').click();await page.locator('#practiceAction').click();await page.locator('#revisionDialog').waitFor({state:'visible'});assert.match(await page.locator('#revisionList').innerText(),/手动编辑/);await page.locator('#revisionClose').click();
    await page.locator('#practiceEnd').click();await page.locator('#practiceGuide').waitFor({state:'hidden'});
    assert.equal((await api('guide')).data.step,4);console.log('PASS: explicit practice creation, real typing, readonly discussion, collect to note, and history flow');
    await page.locator('#settingsBtn').click();await page.locator('#adminSettings').click();await page.locator('#adminOpenBackups').click();await page.locator('#backupRun').click();
    await until(async()=>{const s=(await api('backups')).data;return !s.running&&s.local&&s.nasError;});
    const backup=(await api('backups')).data;assert.ok(backup.local);assert.match(backup.nasError,/未挂载/);assert.equal(fs.existsSync(env.ALONGSIDE_BACKUP_NAS_DIR),false);
    const {verify,prepare}=require('../alongside-backup-data.js'),snapshot=path.join(backup.localDir,backup.local.name);verify(snapshot);prepare(snapshot,path.join(tmp,'restore-rehearsal'));
    await page.locator('#backupToggle').click();await until(async()=>(await api('backups')).data.enabled);await page.locator('#backupClose').click();
    await stop();await start();assert.equal((await api('backups')).data.enabled,true);assert.equal((await api('backups')).data.local.name,backup.local.name);
    console.log('PASS: real backup worker, NAS failure isolation, recovery rehearsal and settings persist across restart');
    await page.reload();await ready(page);await page.locator('#settingsBtn').click();await page.locator('#guideSettings').click();
    await page.locator('#helpTopics button').filter({hasText:'看见作品的来路'}).click();assert.match(await page.locator('#helpArticle').innerText(),/查看不会替换正文/);
    await page.evaluate(()=>document.body.dataset.theme='night');await page.screenshot({path:path.join(tmp,'guide-night.png')});
    await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'guide-mobile.png')});assert.ok(await page.locator('#helpDialog').evaluate(e=>e.getBoundingClientRect().right<=innerWidth&&e.scrollWidth<=e.clientWidth));
    await page.keyboard.press('Escape');assert.equal(await page.locator('#helpDialog').isVisible(),false);
    // Existing account in an entirely new browser must not get the welcome page.
    const existing=await browser.newPage();await existing.addInitScript(t=>{localStorage.setItem('alongside_bridge_token',t);localStorage.setItem('alongside.mode','quiet');},token);await existing.goto(base,{waitUntil:'domcontentloaded'});await ready(existing);await existing.waitForFunction(()=>!document.querySelector('#adminSettings').hidden);assert.equal(await existing.locator('#welcomeDialog').isVisible(),false);await existing.close();
    const member=(await api('users',{name:'guide-member'})).data.token;assert.equal((await api('backups',undefined,member)).status,403);assert.equal((await api('guide',undefined,member)).data.admin,false);
    // Login validates before saving and distinguishes authentication failures.
    const login=await browser.newPage();await login.goto(base,{waitUntil:'domcontentloaded'});await login.locator('#tokInput').fill('wrong');await login.locator('#tokSave').click();await login.getByText('令牌不正确，请核对后重试。笔记未被改动。',{exact:true}).waitFor();assert.equal(await login.evaluate(()=>localStorage.getItem('alongside_bridge_token')),null);await login.close();
    assert.deepEqual(errors,[]);console.log('PASS: responsive local guide, keyboard dismissal, returning user, member permissions, bad-token feedback');console.log('Artifacts: '+tmp);
  }catch(e){console.error('Artifacts: '+tmp);if(page)await page.screenshot({path:path.join(tmp,'failure.png')}).catch(()=>{});throw e;}
  finally{if(browser)await browser.close();await stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
