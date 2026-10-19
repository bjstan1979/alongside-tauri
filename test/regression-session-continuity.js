const fs=require('fs'),os=require('os'),path=require('path'),net=require('net'),assert=require('assert/strict');
const {spawn}=require('child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const harness=require('./_harness');
(async()=>{
 const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-session-audit-')),token='isolated-session-audit';
 for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
 const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port;
 const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});let browser;
 const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body?'POST':'GET',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,...await r.json()};};
 try{
  for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  browser=await tb.launchBrowser();const page=await browser.newPage({viewport:{width:1440,height:960}});await tb(page,token);
  await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'fixture'})));
  const requests=[];await page.route('**/api/chat/completions*',async route=>{const b=route.request().postDataJSON();requests.push(b);const message={role:'assistant',content:'AUDIT-ANSWER-ORIGINAL-'+requests.length};await route.fulfill(b.stream?{contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:message.content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'}:{json:{choices:[{message,finish_reason:'stop'}]}});});
  await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);await page.evaluate(async()=>{await setEditorHTML('<h1>隔离审阅</h1><p>本次只测试会话。</p>');await toolSaveNote(null,true);});
  const ask=async text=>{if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};
  const session=await page.evaluate(()=>state.session);await ask('AUDIT-ANCHOR-KEEP-ME');if(!(await page.locator('.document-actions').evaluate(d=>d.open)))await page.locator('.document-actions > summary').click();await page.click('#beautifyBtn');await page.waitForFunction(()=>!state.generating);assert.equal(await page.evaluate(()=>state.session),session);assert.ok(JSON.stringify(requests.at(-1)).includes('AUDIT-ANCHOR-KEEP-ME'));await ask('after-beautify');assert.ok(JSON.stringify(requests.at(-1)).includes('AUDIT-ANCHOR-KEEP-ME'));console.log('PASS beautify preserves session and prior model context');
  await page.route('**/api/messages',route=>route.request().method()==='POST'?route.fulfill({status:503,json:{error:'isolated write failure'}}):route.continue());
  const countBefore=requests.length;await ask('AUDIT-LOST-TURN-UNIQUE');assert.equal(requests.length,countBefore);assert.ok(await page.locator('#messageSyncStatus').isVisible());await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.ok(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('alongside.message-outbox.v1.'))));await page.unroute('**/api/messages');await ask('after-log-failure');assert.ok(JSON.stringify(requests.at(-1)).includes('AUDIT-LOST-TURN-UNIQUE'));assert.equal(await page.evaluate(()=>state.session),session);console.log('PASS failed message delivery retries before next model request');
  await page.route('**/api/messages',route=>route.request().method()==='POST'&&route.request().postDataJSON().role==='assistant'?route.fulfill({status:503,json:{error:'assistant write failure'}}):route.continue());
  await ask('assistant-delivery-check');const answer='AUDIT-ANSWER-ORIGINAL-'+requests.length;await page.locator('#messageSyncStatus').waitFor({state:'visible'});await page.unroute('**/api/messages');await page.reload({waitUntil:'commit'});await tb.waitSettled(page);await ask('after-assistant-recovery');assert.ok(JSON.stringify(requests.at(-1)).includes(answer));console.log('PASS assistant reply survives failed persistence and reload');
  let lostAck=false;await page.route('**/api/messages',async route=>{if(route.request().method()==='POST'&&!lostAck){lostAck=true;await route.fetch();await route.fulfill({status:503,json:{error:'lost acknowledgement'}});}else await route.continue();});await ask('AUDIT-ACK-LOST');await page.unroute('**/api/messages');const ackRows=await api('messages?session='+encodeURIComponent(session));assert.equal(ackRows.messages.filter(m=>m.text==='AUDIT-ACK-LOST').length,1);console.log('PASS lost acknowledgement retry inserts only once');
  const companionUid=await page.evaluate(()=>state.noteUid);await api('companion-memory',{note_uid:companionUid,content:'LONG-TERM-FRIDAY-STATION',expected_version:0});
  await page.click('#refreshBtn');await page.waitForFunction(()=>!state.generating);const reset=await page.evaluate(()=>state.session);assert.notEqual(reset,session);assert.ok(!JSON.stringify(requests.at(-1)).includes('AUDIT-ANCHOR-KEEP-ME'));assert.ok((await api('messages?session='+session)).messages.some(m=>m.text==='AUDIT-ANCHOR-KEEP-ME'));assert.ok(JSON.stringify(requests.at(-1)).includes('LONG-TERM-FRIDAY-STATION'));assert.equal(await page.evaluate(()=>state.noteUid),companionUid);const past=await api('companion-history?note_uid='+companionUid+'&q=AUDIT-ANCHOR-KEEP-ME');assert.ok(past.messages.some(m=>m.text==='AUDIT-ANCHOR-KEEP-ME'));console.log('PASS new-session reread excludes old context and preserves archived messages');
  await page.evaluate(()=>toolSaveNote(null,true));await page.evaluate(()=>turnNotePage('create'));const multiSession=await page.evaluate(()=>state.session),uid=await page.evaluate(()=>state.noteUid);await page.click('#refreshBtn');await page.waitForFunction(()=>!state.generating);const changed=await page.evaluate(()=>state.session);assert.notEqual(changed,multiSession);const save=await page.evaluate(()=>toolSaveNote(null,true));assert.match(save,/已保存|已更新/);assert.equal((await api('notes/get',{note_uid:uid})).note.session,changed);console.log('PASS multi-page new session persists and save succeeds');

  const stalePost=await api('messages',{client_id:'msg-stale-write-fixture-001',session:multiSession,role:'user',text:'陈旧客户端直接写入'});
  assert.equal(stalePost.status,409);assert.equal(stalePost.session,changed);
  assert.equal((await api('messages?session='+encodeURIComponent(multiSession))).status,200);
  const identity=await api('messages/identity');
  await page.route('**/api/messages',async route=>{
    const request=route.request();
    if(request.method()==='POST'&&request.postDataJSON()?.session===multiSession)
      return route.fulfill({status:409,json:{error:'会话已切换，请刷新后继续。',session:changed}});
    return route.continue();
  });
  const outboxText='陈旧客户端经outbox重键';
  const outboxDelivery=await page.evaluate(async({multiSession,changed,user,text})=>{
    state.session=multiSession;
    const key='alongside.message-outbox.v1.msg-outbox-stale-fixture';
    localStorage.setItem(key,JSON.stringify({user,time:Date.now(),body:{client_id:'msg-outbox-stale-fixture',session:multiSession,role:'user',text}}));
    await flushMessages(multiSession);
    return {finalSession:state.session,pending:localStorage.getItem(key)};
  },{multiSession,changed,user:identity.user,text:outboxText});
  await page.waitForFunction(session=>state.session===session,changed);
  await page.unroute('**/api/messages');
  const finalSession=await page.evaluate(()=>state.session);
  assert.deepEqual({...outboxDelivery,finalSession},{finalSession:changed,pending:null});
  assert.equal((await api('messages?session='+encodeURIComponent(changed))).messages.some(m=>m.text===outboxText),true);
  console.log('PASS stale message writes adopt the canonical shelf session');

  await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.equal(await page.evaluate(()=>state.session),changed);
  const beforeFailure=await page.evaluate(()=>({session:state.session,html:document.querySelector('#bThread').innerHTML}));await page.route('**/api/session',r=>r.request().method()==='POST'&&r.request().postDataJSON().action==='restart'?r.fulfill({status:503,json:{error:'fixture restart failure'}}):r.continue());await page.click('#refreshBtn');await page.waitForFunction(()=>!state.generating);assert.deepEqual(await page.evaluate(()=>({session:state.session,html:document.querySelector('#bThread').innerHTML})),beforeFailure);await page.unroute('**/api/session');console.log('PASS reload uses new session; failed restart retains previous conversation');
  const currentNote=(await api('notes/get',{note_uid:uid})).note;
  const nextSession='s-regression-idempotent-123456';
  const switchBody={action:'restart',note_uid:uid,session:changed,expected_version:currentNote.version,next_session:nextSession};
  const [one,two]=await Promise.all([api('session',switchBody),api('session',switchBody)]);assert.equal(one.status,200);assert.equal(two.status,200);assert.equal(one.version,two.version);
  assert.equal((await api('session',{...switchBody,next_session:'s-regression-stale-123456'})).status,409);
  const other=await api('notes',{title:'Other companion',session:'other-session-fixture',content_md:''});assert.equal((await api('session',{...switchBody,note_uid:other.note_uid,expected_version:1})).status,409);
  assert.equal((await api('companion-memory?note_uid='+uid)).content,'LONG-TERM-FRIDAY-STATION');console.log('PASS restart idempotency, CAS and companion memory preserved');
  const body={client_id:'msg-dedup-fixture-123456',session:nextSession,role:'user',text:'delivery ack lost'};
  const first=await api('messages',body),second=await api('messages',body);assert.equal(first.id,second.id);
  await page.locator('.document-actions > summary').click();
  assert.deepEqual(await page.locator('.document-action-group h3').allTextContents(),['笔记与写作','导出整本笔记','导出当前页','导入到当前页','其他']);
  for(const selector of ['#saveMdBtn','#exportDocxBtn','[data-exp="html"]','[data-exp="png"]','#printBtn','#loadMdBtn','#loadDocxBtn','#logBtn']) assert.ok(await page.locator(selector).isVisible());
  await page.screenshot({path:path.join(tmp,'export-menu.png')});
  const download=page.waitForEvent('download');await page.locator('[data-exp="html"]').click();await download;assert.equal(await page.locator('.document-actions').evaluate(e=>e.open),false);
  await page.locator('.document-actions > summary').click();await page.locator('#pmHost').click();assert.equal(await page.locator('.document-actions').evaluate(e=>e.open),false);
  await page.setViewportSize({width:390,height:844});await page.locator('.document-actions > summary').click();await page.screenshot({path:path.join(tmp,'export-mobile.png')});await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});await page.keyboard.press('Escape');assert.equal(await page.locator('.document-actions').evaluate(e=>e.open),false);
  // Narrow screens keep the trigger uncovered and the entire menu reachable.
  for(const [width,height] of [[320,568],[844,390]]){
    await page.setViewportSize({width,height});
    await page.locator('.document-actions > summary').click();
    const bounds=await page.locator('.document-actions-menu').boundingBox();
    assert.ok(bounds.x>=0 && bounds.x+bounds.width<=width && bounds.y+bounds.height<=height);
    await page.locator('#logBtn').scrollIntoViewIfNeeded();assert.ok(await page.locator('#logBtn').isVisible());
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({width:1440,height:960});
  await page.evaluate(()=>document.body.dataset.theme='night');
  await page.locator('.document-actions > summary').click();
  await page.screenshot({path:path.join(tmp,'export-night.png')});
  await page.keyboard.press('Escape');
  console.log('PASS idempotent delivery; grouped export/download/outside/Escape/mobile');
  console.log('Evidence',tmp);
 }finally{await browser?.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
