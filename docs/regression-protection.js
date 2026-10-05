'use strict';
// Fresh Chrome profile, real bridge/SQLite. Only the model response is synthetic.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn,fork}=require('node:child_process'),assert=require('node:assert/strict'),{chromium}=require('playwright');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
const until=async f=>{for(let i=0;i<200;i++){if(await f())return;await new Promise(r=>setTimeout(r,75));}throw Error('等待验证条件超时');};
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-protection-'));
  for(const f of ['alongside-bookshelves.js', 'alongside-bridge.js', 'alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js','alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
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
    assert.match(await page.locator('#welcomeDialog').innerText(),/你慢慢写，/);assert.match(await page.locator('#welcomeDialog').innerText(),/一个书架是一位陪伴者/);assert.match(await page.locator('#welcomeDialog').innerText(),/发送给你选择的模型/);
    assert.equal(requests.length,0);await page.screenshot({path:path.join(tmp,'welcome-desktop.png')});
    await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'welcome-mobile.png')});assert.ok(await page.locator('#welcomeDialog').evaluate(e=>e.getBoundingClientRect().right<=innerWidth&&e.scrollWidth<=e.clientWidth));await page.setViewportSize({width:1440,height:960});
    await page.locator('#welcomeWrite').click();await page.reload();await ready(page);assert.equal(await page.locator('#welcomeDialog').isVisible(),false);
    console.log('PASS: fresh visitor introduction, privacy boundary, no automatic model calls, durable dismissal');
    await page.locator('#settingsBtn').click();await page.locator('#guideSettings').click();await page.locator('#helpPractice').click();
    await page.locator('#practiceGuide').waitFor({state:'visible'});let g=(await api('guide')).data;const uid=g.practice_uid;assert.ok(uid);
    assert.match(await page.locator('#practiceTitle').innerText(),/1\/4 · 先认识书架/);
    await page.locator('#practiceAction').click();await page.locator('#bookshelfView').waitFor({state:'visible'});
    assert.ok((await api('bookshelves')).data.bookshelves.some(shelf=>shelf.notes.some(note=>note.note_uid===uid)));
    await page.locator('#bookshelfBack').click();await page.waitForFunction(()=>document.querySelector('#bookshelfView').hidden);
    await page.locator('#practiceNext').click();
    await page.keyboard.type('我想写自己的故事。');await page.keyboard.press('Enter');await page.keyboard.type('但开头还说不清。');
    await page.waitForFunction(()=>document.querySelector('#autosave').dataset.sync==='synced');
    const original=(await api('notes/get',{note_uid:uid})).data.note.content_md;
    assert.match(original,/但开头还说不清/);
    await page.locator('#practiceNext').click();await page.locator('#practiceAction').click();await page.locator('#settingsModel').waitFor({state:'visible'});assert.equal(await page.locator('#settingsModel').isVisible(),true);assert.equal(requests.length,0);
    await page.locator('#cfgBase').fill(base+'/fixture-model');await page.locator('#cfgKey').fill('fixture');await page.locator('#cfgModel').fill('fixture');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);await page.locator('#settingsBtn').click();
    await page.evaluate(()=>{const v=window.pmView,text='但开头还说不清。';let start;v.state.doc.descendants((n,p)=>{if(n.isText&&n.text.includes(text))start=p+n.text.indexOf(text);});v.focus();v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,start,start+text.length)).scrollIntoView());document.dispatchEvent(new Event('selectionchange'));});
    await page.locator('#selUnclearBtn').click();
    await page.locator('#bThread .reply-append button').last().waitFor();assert.ok(requests.length>0);
    assert.equal((await api('notes/get',{note_uid:uid})).data.note.content_md,original);
    const tools=requests.at(-1).tools?.map(x=>x.function.name)||[];assert.ok(!tools.some(n=>/^(edit_|insert_|new_note|load_note|save_note|remember)/.test(n)),tools.join(','));
    await page.locator('#practiceNext').click();await page.locator('#bThread .reply-append button').last().click();
    await until(async()=>((await api('notes/get',{note_uid:uid})).data.note.content_md||'').includes('保留自己的声音'));
    await page.locator('#practiceAction').click();await page.locator('#revisionDialog').waitFor({state:'visible'});assert.match(await page.locator('#revisionList').innerText(),/加入|收录|回应|用户/);await page.locator('#revisionClose').click();
    await page.locator('#practiceEnd').click();await page.locator('#practiceGuide').waitFor({state:'hidden'});
    assert.equal((await api('guide')).data.step,4);console.log('PASS: explicit practice creation, real typing, readonly discussion, collect to note, and history flow');
    await page.locator('#settingsBtn').click();await page.locator('#adminSettings').click();await page.locator('#adminOpenBackups').click();await page.locator('#backupRun').click();
    await until(async()=>{const s=(await api('backups')).data;return !s.running&&s.local&&s.nasError;});
    const backup=(await api('backups')).data;assert.ok(backup.local);assert.match(backup.nasError,/未挂载/);assert.equal(fs.existsSync(env.ALONGSIDE_BACKUP_NAS_DIR),false);
    const {verify,prepare}=require('../alongside-backup-data.js'),snapshot=path.join(backup.localDir,backup.local.name);verify(snapshot);prepare(snapshot,path.join(tmp,'restore-rehearsal'));
    await page.locator('#backupToggle').click();await until(async()=>(await api('backups')).data.enabled);await page.locator('#backupClose').click();
    await stop();await start();assert.equal((await api('backups')).data.enabled,true);assert.equal((await api('backups')).data.local.name,backup.local.name);
    console.log('PASS: real backup worker, NAS failure isolation, recovery rehearsal and settings persist across restart');

    /* Windows 形态模拟：fsync 全部 EPERM（真实 Windows 只读句柄行为）下本机快照仍成功；
       win32 平台注入下 NAS 拷贝（盘符根校验/net use 来源核对/verify+rename）端到端成功，来源不符被拒。 */
    {
      const wrapper=path.join(tmp,'backup-win32-child.js');
      fs.writeFileSync(wrapper,`
        process.on('uncaughtException',e=>{try{process.send({ok:false,error:'uncaught: '+e.stack});}catch{}process.exit(3);});
        Object.defineProperty(process,'platform',{get:()=> 'win32'});
        const fs=require('node:fs'),cp=require('node:child_process');
        fs.fsyncSync=()=>{const e=new Error('EPERM: simulated Windows read-handle fsync');e.code='EPERM';throw e;};
        const realStat=fs.statSync;
        fs.statSync=(p,...rest)=>String(p)==='Z:\\\\'?{isDirectory:()=>true}:realStat(p,...rest);
        const realExec=cp.execFileSync;
        cp.execFileSync=(file,args,...rest)=>{console.error('STUB exec:',file);return file==='net'?Buffer.from('Remote name \\\\\\\\192.168.0.203\\\\Files'):realExec(file,args,...rest);};
        process.on('message',async msg=>{
          try{
            const worker=require(${JSON.stringify(path.join(root,'alongside-backup-data.js'))});
            const local=await worker.snapshot(msg.cfg);
            const nas=worker.copyNAS({...msg.cfg,platform:'win32',nasDir:msg.nasDir,nasMount:msg.nasMount,nasSource:msg.nasSource},local);
            process.send({ok:true,local,nas});
          }catch(e){try{process.send({ok:false,error:e.message});}catch{}}
          process.exit(0);
        });`);
      const winLocal=path.join(tmp,'win-local');
      fs.mkdirSync(winLocal,{recursive:true});
      const runChild=(nasSource,nasMount)=>new Promise((resolve,reject)=>{
        const c=fork(wrapper,[],{cwd:tmp,stdio:['ignore','pipe','pipe','ipc']});
        let err='';const done=(fn,v)=>{if(!finished){finished=true;fn(v);}};
        let finished=false;
        c.stderr.on('data',d=>err+=d);
        c.on('message',m=>{c.kill();done(m.ok?resolve:reject,m.ok?m:new Error(m.error||err));});
        c.on('exit',code=>done(reject,new Error('win32 模拟子进程提前退出 code='+code+' '+err)));
        c.on('error',e=>done(reject,e));
        c.send({cfg:{localDir:winLocal,db:path.join(tmp,'alongside.db'),images:path.join(tmp,'images'),owner:'win32-sim'},
          nasDir:'Z:\\backups',nasMount:nasMount,nasSource});
        setTimeout(()=>done(reject,new Error('win32 模拟子进程 30s 无回应；stderr: '+err+'；wrapper: '+wrapper)),30000);
      });
      const zDir='Z:\\backups';
      const r1=await runChild('\\\\192.168.0.203\\\\Files','Z:\\');
      assert.ok(r1.local.name&&r1.local.counts,'EPERM 下快照必须成功');
      assert.ok(fs.existsSync(path.join(tmp,zDir,r1.nas.name,'manifest.json')),'NAS 拷贝必须落盘');
      await assert.rejects(()=>runChild('\\\\other\\\\share','Z:\\'),/NAS 未挂载或来源不符/,'来源不符必须被拒');
      await assert.rejects(()=>runChild('\\\\192.168.0.203\\\\Files','Z:\\nested\\\\mount'),/盘符根/,'挂载点必须是盘符根');
      console.log('PASS: win32 simulation — EPERM fsync local snapshot succeeds, NAS copy verified and source-checked');
    }
    await page.reload();await ready(page);await page.locator('#settingsBtn').click();await page.locator('#guideSettings').click();
    await page.locator('#helpTopics button').filter({hasText:'来路与书架会话'}).click();assert.match(await page.locator('#helpArticle').innerText(),/查看不会替换正文/);assert.match(await page.locator('#helpArticle').innerText(),/会话按书架归档/);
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
