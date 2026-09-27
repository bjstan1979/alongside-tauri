const fs=require('fs'),os=require('os'),path=require('path'),net=require('net'),assert=require('assert/strict');
const {spawn}=require('child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
 const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-session-audit-')),token='isolated-session-audit';
 for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
 const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port;
 const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});let browser;
 const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body?'POST':'GET',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,...await r.json()};};
 try{
  for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});const page=await browser.newPage({viewport:{width:1440,height:960}});await tb(page,token);
  await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'fixture'})));
  const requests=[];await page.route('**/model/chat/completions',async route=>{const b=route.request().postDataJSON();requests.push(b);const message={role:'assistant',content:'AUDIT-ANSWER-ORIGINAL-'+requests.length};await route.fulfill(b.stream?{contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:message.content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'}:{json:{choices:[{message,finish_reason:'stop'}]}});});
  await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);await page.evaluate(async()=>{await setEditorHTML('<h1>隔离审阅</h1><p>本次只测试会话。</p>');await toolSaveNote(null,true);});
  const ask=async text=>{if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};
  const session=await page.evaluate(()=>state.session);await ask('AUDIT-ANCHOR-KEEP-ME');await page.click('#beautifyBtn');await page.waitForFunction(()=>!state.generating);assert.equal(await page.evaluate(()=>state.session),session);assert.ok(JSON.stringify(requests.at(-1)).includes('AUDIT-ANCHOR-KEEP-ME'));await ask('after-beautify');assert.ok(JSON.stringify(requests.at(-1)).includes('AUDIT-ANCHOR-KEEP-ME'));console.log('PASS beautify preserves session and prior model context');
  await page.route('**/api/messages',route=>route.request().method()==='POST'?route.fulfill({status:503,json:{error:'isolated write failure'}}):route.continue());
  const countBefore=requests.length;await ask('AUDIT-LOST-TURN-UNIQUE');assert.equal(requests.length,countBefore);assert.ok(await page.locator('#messageSyncStatus').isVisible());await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.ok(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('alongside.message-outbox.v1.'))));await page.unroute('**/api/messages');await ask('after-log-failure');assert.ok(JSON.stringify(requests.at(-1)).includes('AUDIT-LOST-TURN-UNIQUE'));assert.equal(await page.evaluate(()=>state.session),session);console.log('PASS failed message delivery retries before next model request');
  await page.route('**/api/messages',route=>route.request().method()==='POST'&&route.request().postDataJSON().role==='assistant'?route.fulfill({status:503,json:{error:'assistant write failure'}}):route.continue());
  await ask('assistant-delivery-check');const answer='AUDIT-ANSWER-ORIGINAL-'+requests.length;await page.locator('#messageSyncStatus').waitFor({state:'visible'});await page.unroute('**/api/messages');await page.reload({waitUntil:'commit'});await tb.waitSettled(page);await ask('after-assistant-recovery');assert.ok(JSON.stringify(requests.at(-1)).includes(answer));console.log('PASS assistant reply survives failed persistence and reload');
  let lostAck=false;await page.route('**/api/messages',async route=>{if(route.request().method()==='POST'&&!lostAck){lostAck=true;await route.fetch();await route.fulfill({status:503,json:{error:'lost acknowledgement'}});}else await route.continue();});await ask('AUDIT-ACK-LOST');await page.unroute('**/api/messages');const ackRows=await api('messages?session='+encodeURIComponent(session));assert.equal(ackRows.messages.filter(m=>m.text==='AUDIT-ACK-LOST').length,1);console.log('PASS lost acknowledgement retry inserts only once');
  await page.click('#refreshBtn');await page.waitForFunction(()=>!state.generating);const reset=await page.evaluate(()=>state.session);assert.equal(reset,session);assert.ok(JSON.stringify(requests.at(-1)).includes('AUDIT-ANCHOR-KEEP-ME'));console.log('PASS reread retains original session and history');
  await page.evaluate(()=>toolSaveNote(null,true));await page.evaluate(()=>turnNotePage('create'));const multiSession=await page.evaluate(()=>state.session),uid=await page.evaluate(()=>state.noteUid);await page.click('#refreshBtn');await page.waitForFunction(()=>!state.generating);const changed=await page.evaluate(()=>state.session);assert.equal(changed,multiSession);const save=await page.evaluate(()=>toolSaveNote(null,true));assert.match(save,/已保存|已更新/);assert.equal((await api('notes/get',{note_uid:uid})).note.session,multiSession);console.log('PASS multi-page reread stays consistent and save succeeds');

  const body={client_id:'msg-dedup-fixture-123456',session:multiSession,role:'user',text:'delivery ack lost'};
  const first=await api('messages',body),second=await api('messages',body);assert.equal(first.id,second.id);
  await page.locator('.document-actions > summary').click();
  assert.deepEqual(await page.locator('.document-action-group h3').allTextContents(),['导出整本笔记','导出当前页','导入到当前页','其他']);
  for(const selector of ['#saveMdBtn','#exportDocxBtn','[data-exp="html"]','[data-exp="png"]','#printBtn','#loadMdBtn','#loadDocxBtn','#logBtn']) assert.ok(await page.locator(selector).isVisible());
  await page.screenshot({path:path.join(tmp,'export-menu.png')});
  const download=page.waitForEvent('download');await page.locator('[data-exp="html"]').click();await download;assert.equal(await page.locator('.document-actions').evaluate(e=>e.open),false);
  await page.locator('.document-actions > summary').click();await page.locator('#pmHost').click();assert.equal(await page.locator('.document-actions').evaluate(e=>e.open),false);
  await page.setViewportSize({width:390,height:844});await page.locator('.document-actions > summary').click();await page.screenshot({path:path.join(tmp,'export-mobile.png')});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.keyboard.press('Escape');assert.equal(await page.locator('.document-actions').evaluate(e=>e.open),false);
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
