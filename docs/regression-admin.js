'use strict';
// Real isolated bridge + legacy database + Chrome. Never creates production members.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite'),{chromium}=require('playwright');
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
  const openMembers=async()=>{await page.locator('#settingsBtn').click();await page.locator('#adminSettings').click();await page.locator('#adminOpenMembers').click();await page.locator('#memberRefresh').waitFor();await until(()=>page.locator('#memberRefresh').isEnabled());};
  try{
    await start();let users=(await api('users')).data.users;const old=users.find(x=>x.name==='legacy');assert.ok(old.member_id);assert.equal(old.disabled,0);assert.equal(users.length,1);assert.ok(users.every(x=>!('token'in x)));
    assert.equal((await api('guide',undefined,'legacy-member-token')).status,200);assert.equal((await api('guide',undefined,'forbidden-owner-token')).status,401);
    await stop();await start();assert.equal((await api('users')).data.users[0].member_id,old.member_id);
    assert.equal((await api('users',{name:'LEGACY'})).status,409);assert.equal((await api('users',{name:'owner'})).status,400);assert.equal((await api('users',{name:'<bad>'})).status,400);
    for(const p of ['users','users/token','users/manage'])assert.equal((await api(p,null)).status,400);
    const member=(await api('users',{name:'reader'})).data;assert.ok(member.token);let m=(await api('users')).data.users.find(x=>x.name==='reader');
    for(const [p,b] of [['users',undefined],['users',{name:'bad'}],['users/token',{member_id:m.member_id,version:m.version}],['users/manage',{member_id:m.member_id,version:m.version,action:'disable'}],['backups',undefined]])assert.equal((await api(p,b,member.token)).status,403);
    assert.equal((await api('users/token',{member_id:m.member_id,version:m.version})).data.token,member.token);
    const note=(await api('notes',{title:'成员原稿',session:'fixture',content_md:'不可丢失的内容'},member.token));assert.equal(note.status,200);
    const rotated=await api('users/manage',{member_id:m.member_id,version:m.version,action:'rotate'});assert.equal(rotated.status,200);assert.notEqual(rotated.data.token,member.token);
    assert.equal((await api('guide',undefined,member.token)).status,401);assert.equal((await api('guide',undefined,rotated.data.token)).status,200);
    assert.equal((await api('users/manage',{member_id:m.member_id,version:m.version,action:'disable'})).status,409);
    m=(await api('users')).data.users.find(x=>x.name==='reader');assert.equal((await api('users/manage',{...m,action:'disable'})).status,200);assert.equal((await api('guide',undefined,rotated.data.token)).status,401);
    m=(await api('users')).data.users.find(x=>x.name==='reader');assert.equal((await api('users/token',m)).status,409);const enabled=(await api('users/manage',{...m,action:'enable'})).data.token;assert.ok(enabled&&enabled!==rotated.data.token);assert.equal((await api('guide',undefined,enabled)).status,200);assert.equal((await api('guide',undefined,rotated.data.token)).status,401);
    const db=new DatabaseSync(path.join(tmp,'alongside.db'),{readOnly:true});assert.equal(db.prepare("SELECT content_md FROM notes WHERE user='reader'").get().content_md,'不可丢失的内容');const reserved=db.prepare("SELECT member_id FROM users WHERE name='OWNER'").get();assert.equal((await api('users/manage',{...reserved,version:1,action:'enable'})).status,404);db.close();
    console.log('PASS: legacy migration, stable identity, owner-only operations, metadata-only list, reserved names, CAS, rotation, revocation and retained data');
    await api('guide',{welcomed:true});browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(t=>{localStorage.setItem('alongside_bridge_token',t);localStorage.setItem('alongside.mode','quiet');},token);await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.goto(base,{waitUntil:'domcontentloaded'});await ready(page);await page.waitForFunction(()=>!document.querySelector('#adminSettings').hidden);
    await page.evaluate(()=>window.__alongsidePM.pmFocusTrailing());await page.keyboard.type('管理员原有笔记');await page.waitForFunction(()=>document.querySelector('#autosave').dataset.sync==='synced');
    await page.locator('#settingsBtn').click();await page.locator('#adminSettings').click();await page.screenshot({path:path.join(tmp,'admin-desktop.png')});
    await page.locator('#adminOpenBackups').click();await page.locator('#backupDialog').waitFor({state:'visible'});await page.locator('#backupAdminBack').click();await page.locator('#adminOpenMembers').click();await until(()=>page.locator('#memberRefresh').isEnabled());
    assert.equal(await page.locator('#memberToken').inputValue(),'');await page.locator('#memberName').fill('ui_reader');await page.locator('#memberCreate button').click();await page.locator('#memberSecret').waitFor({state:'visible'});const uiToken=await page.locator('#memberToken').inputValue();assert.ok(uiToken);assert.equal(await page.locator('#memberToken').getAttribute('type'),'password');
    await page.context().grantPermissions(['clipboard-read','clipboard-write']);await page.locator('#memberCopy').click();await page.getByText('令牌已复制，请私下交付。',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),uiToken);await page.evaluate(()=>navigator.clipboard.writeText(''));
    await page.locator('#memberShow').click();assert.equal(await page.locator('#memberToken').getAttribute('type'),'text');await page.locator('#memberSecretClose').click();assert.equal(await page.locator('#memberToken').inputValue(),'');
    const row=page.locator('#memberList li').filter({hasText:'ui_reader'});await row.getByRole('button',{name:'停用',exact:true}).click();await page.locator('#memberCancel').click();assert.equal((await api('guide',undefined,uiToken)).status,200);
    await row.getByRole('button',{name:'停用',exact:true}).click();await page.locator('#memberConfirmRun').click();await row.getByText('已停用',{exact:true}).waitFor();assert.equal((await api('guide',undefined,uiToken)).status,401);
    await row.getByRole('button',{name:'重新启用'}).click();await page.locator('#memberConfirmRun').click();await page.locator('#memberSecret').waitFor({state:'visible'});assert.notEqual(await page.locator('#memberToken').inputValue(),uiToken);await page.locator('#adminBack').click();assert.equal(await page.locator('#memberToken').inputValue(),'');
    await page.locator('#adminOpenMembers').click();await until(()=>page.locator('#memberRefresh').isEnabled());
    // Token-loss race: manage already applied server-side (old token invalidated); the list
    // refresh failing with a non-JSON 502 must not swallow the fresh token (old code only
    // revealed it after a successful refresh, losing it forever on failure).
    await page.route('**/api/users',r=>r.request().method()==='GET'?r.fulfill({status:502,contentType:'text/html',body:'<html>502</html>'}):r.continue());
    await row.getByRole('button',{name:'重置令牌',exact:true}).click();await page.locator('#memberConfirmRun').click();
    await page.locator('#memberSecret').waitFor({state:'visible'});
    const rotatedUiToken=await page.locator('#memberToken').inputValue();assert.ok(rotatedUiToken&&rotatedUiToken!==uiToken);
    await page.getByText('新令牌已生成，请交给成员。',{exact:true}).waitFor();
    await page.unroute('**/api/users');
    await page.locator('#memberRefresh').click();await until(()=>page.locator('#memberRefresh').isEnabled());
    // A response arriving after navigation must not redisplay a secret.
    let release,intercepted=false;await page.route('**/api/users/token',async r=>{intercepted=true;await new Promise(resolve=>release=resolve);await r.fulfill({contentType:'application/json',body:JSON.stringify({token:'late-fixture-secret'})});});
    await page.locator('#memberList li').filter({hasText:'legacy'}).getByRole('button',{name:'查看 / 复制令牌'}).click();await until(()=>intercepted);await page.locator('#adminBack').click();release();await page.unroute('**/api/users/token');await page.waitForTimeout(150);assert.equal(await page.locator('#memberToken').inputValue(),'');assert.equal(await page.locator('#memberSecret').isVisible(),false);
    await page.locator('#adminOpenMembers').click();await until(()=>page.locator('#memberRefresh').isEnabled());await page.evaluate(()=>document.body.dataset.theme='night');await page.screenshot({path:path.join(tmp,'members-night.png')});await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'members-mobile.png')});assert.ok(await page.locator('#adminDialog').evaluate(e=>e.getBoundingClientRect().right<=innerWidth&&e.scrollWidth<=e.clientWidth));await page.keyboard.press('Escape');await page.locator('#adminDialog').waitFor({state:'hidden'});await page.setViewportSize({width:1440,height:960});
    console.log('PASS: admin navigation, creation, masking, confirmation/cancel, enable, close/back secret clearing, late-response fence, night/mobile and Escape');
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
    const ordinary=await browser.newPage();await ordinary.addInitScript(t=>{localStorage.setItem('alongside_bridge_token',t);localStorage.setItem('alongside.mode','quiet');},enabled);await ordinary.goto(base,{waitUntil:'domcontentloaded'});await ready(ordinary);await ordinary.locator('#settingsBtn').click();assert.equal(await ordinary.locator('#adminSettings').isVisible(),false);await ordinary.close();
    assert.deepEqual(errors,[]);console.log('PASS: finish at first step, failure/retry, durable dismissal, unchanged note, paused/deleted practice, hidden admin entry for members');console.log('Artifacts: '+tmp);
  }catch(e){console.error('Artifacts: '+tmp);if(page)await page.screenshot({path:path.join(tmp,'failure.png')}).catch(()=>{});throw e;}
  finally{if(browser)await browser.close();await stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
