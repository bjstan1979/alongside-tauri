'use strict';
// Real isolated bridge + legacy multi-user database + Chrome.
// 1.5.6 起单用户：旧成员令牌不得登录、/api/users* 已移除、设置里的「数据与备份」直接打开备份对话框。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite'),{chromium}=require('playwright'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
const until=async f=>{for(let i=0;i<200;i++){if(await f())return;await new Promise(r=>setTimeout(r,75));}throw Error('等待条件超时');};
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-admin-'));
  for(const f of require('./_server-files.js').ALL)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const legacy=new DatabaseSync(path.join(tmp,'alongside.db'));legacy.exec("CREATE TABLE users(token TEXT PRIMARY KEY,name TEXT NOT NULL,created_at TEXT DEFAULT(datetime('now','localtime')));INSERT INTO users(token,name) VALUES('legacy-member-token','legacy'),('forbidden-owner-token','OWNER')");legacy.close();
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='admin-isolated-fixture',env={...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_BACKUP_DIR:path.join(tmp,'snapshots'),ALONGSIDE_BACKUP_NAS_DIR:'',ALONGSIDE_HTTPS_PORT:''};
  let child,browser,page;const errors=[];
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const stop=async()=>{if(child&&child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}};
  const start=async()=>{child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env,stdio:'ignore'});await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));};
  const ready=async p=>{await p.waitForFunction(()=>window.__alongsideBN?.ready()&&!document.querySelector('#tokModal'));};
  try{
    await start();
    assert.equal((await api('guide',undefined,'legacy-member-token')).status,401,'旧库成员令牌不得登录');
    assert.equal((await api('guide',undefined,'forbidden-owner-token')).status,401);
    assert.equal((await api('guide')).status,200);
    assert.equal((await fetch(base+'/api/users',{headers:{'X-Alongside-Token':token}})).status,404,'成员列表接口已移除');
    for(const p of ['users','users/token','users/manage'])assert.equal((await api(p,{})).status,405,p);
    await stop();await start();
    assert.equal((await api('guide',undefined,'legacy-member-token')).status,401,'重启（令牌迁移为哈希）后仍不得登录');
    const legacyDb=new DatabaseSync(path.join(tmp,'alongside.db'),{readOnly:true});
    assert.equal(legacyDb.prepare("SELECT count(*) n FROM users WHERE name='legacy'").get().n,1,'旧成员行原样保留，不删除');legacyDb.close();
    console.log('PASS: single-user auth — legacy member tokens rejected, /api/users removed, legacy rows retained');
    await api('guide',{welcomed:true});browser=await tb.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(t=>{localStorage.setItem('alongside_bridge_token',t);localStorage.setItem('alongside.mode','quiet');},token);await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.goto(base,{waitUntil:'domcontentloaded'});await ready(page);await page.waitForFunction(()=>!document.querySelector('#adminSettings').hidden);
    await page.evaluate(()=>window.__alongsidePM.pmFocusTrailing());await page.keyboard.type('管理员原有笔记');await page.waitForFunction(()=>document.querySelector('#autosave').dataset.sync==='synced');
    await page.locator('#settingsBtn').click();
    assert.equal((await page.locator('#adminSettings').innerText()).trim(),'数据与备份');
    await page.locator('#adminSettings').click();await page.locator('#backupDialog').waitFor({state:'visible'});
    assert.equal(await page.locator('#adminDialog').count(),0,'成员管理对话框已移除');
    assert.equal(await page.locator('#backupAdminBack').count(),0,'备份对话框不再有“返回管理员入口”');
    await page.screenshot({path:path.join(tmp,'backup-desktop.png')});
    await page.locator('#backupClose').click();await page.locator('#backupDialog').waitFor({state:'hidden'});
    console.log('PASS: settings entry opens 数据与备份 directly; no member UI');
    // Early exit saves only the guide preference, not the note or chat.
    await page.locator('#settingsBtn').click();await page.locator('#guideSettings').click();await page.locator('#helpPractice').click();await page.locator('#practiceGuide').waitFor({state:'visible'});await page.keyboard.type('结束练习也要保留我写的字。');await page.waitForFunction(()=>document.querySelector('#autosave').dataset.sync==='synced');
    const practice=(await api('guide')).data;const before=(await api('notes/get',{note_uid:practice.practice_uid})).data.note;
    await page.route('**/api/guide',r=>r.request().method()==='POST'?r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture offline'})}):r.continue());await page.locator('#practiceEnd').click();await until(()=>page.locator('#practiceEnd').isEnabled());assert.equal(await page.locator('#practiceGuide').isVisible(),true);assert.equal((await api('guide')).data.step,0);await page.unroute('**/api/guide');
    await page.locator('#practiceEnd').click();await page.locator('#practiceGuide').waitFor({state:'hidden'});const ended=(await api('guide')).data;assert.equal(ended.step,4);assert.equal(ended.practice_uid,null);assert.deepEqual((await api('notes/get',{note_uid:practice.practice_uid})).data.note,before);
    await page.reload({waitUntil:'domcontentloaded'});await ready(page);await page.waitForFunction(()=>!document.querySelector('#adminSettings').hidden);assert.equal(await page.locator('#practiceGuide').isVisible(),false);
    // Also exit when the practice is paused in another note or was deleted.
    const other=(await api('notes',{title:'另一篇练习',session:'other',content_md:'保留'})).data;assert.ok(other.note_uid);
    await api('guide',{practice_uid:other.note_uid,step:1});await page.reload({waitUntil:'domcontentloaded'});await ready(page);await page.locator('#practiceReturn').waitFor({state:'visible'});await page.locator('#practiceEnd').click();await page.locator('#practiceGuide').waitFor({state:'hidden'});
    await api('guide',{practice_uid:other.note_uid,step:2});await page.reload({waitUntil:'domcontentloaded'});await ready(page);await page.locator('#practiceEnd').waitFor({state:'visible'});const editDb=new DatabaseSync(path.join(tmp,'alongside.db'));editDb.prepare('DELETE FROM notes WHERE note_uid=?').run(other.note_uid);editDb.close();await page.locator('#practiceEnd').click();await page.locator('#practiceGuide').waitFor({state:'hidden'});
    assert.deepEqual(errors,[]);console.log('PASS: finish at first step, failure/retry, durable dismissal, unchanged note, paused/deleted practice');console.log('Artifacts: '+tmp);
  }catch(e){console.error('Artifacts: '+tmp);if(page)await page.screenshot({path:path.join(tmp,'failure.png')}).catch(()=>{});throw e;}
  finally{if(browser)await browser.close();await stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
