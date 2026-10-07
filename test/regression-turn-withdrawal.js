'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite'),{chromium}=require('playwright'),tb=require('./_tb');
const {groups}=require('../alongside-context.js');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-withdraw-'));
 for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(js|css|html)$/.test(f)).concat(['vendor','bn-assets']))fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
 const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='withdraw-fixture';
 let child,browser;const requests=[];
 async function start(){child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))return;await delay(100);}throw Error('bridge failed');}
 async function api(route,body,expected=200,auth=token){const r=await fetch(base+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const d=await r.json();assert.equal(r.status,expected,JSON.stringify(d));return d;}
 async function stop(){const stopped=new Promise(r=>child.once('exit',r));child.kill();await stopped;}
 try{
  await start();browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
  async function open(){const p=await browser.newPage({viewport:{width:1280,height:900}});await tb(p,token);await p.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));await p.route('**/withdraw-model/chat/completions',async route=>{const b=route.request().postDataJSON();groups(b.messages);requests.push(b);await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:'下一轮正常回复'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'});});await p.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(p);return p;}
  const p=await open();await p.evaluate(async()=>{await toolNewNote('撤回测试');await setEditorHTML('<h1>撤回测试</h1><p>已经完成的正文修改必须保留。</p>');await toolSaveNote(null,true);await saveModelConfig({base:location.origin+'/withdraw-model',key:'synthetic',model:'fixture'});});
  const scope=await p.evaluate(()=>({note_uid:state.noteUid,session:state.session}));
  const before=await p.evaluate(()=>workspaceHTML());
  const messages=[
   {role:'user',text:'WITHDRAW_USER_SECRET',turn_id:'target'},
   {role:'assistant',text:'',turn_id:'target',tool_calls:[{id:'call-secret',type:'function',function:{name:'read_note',arguments:'{}'}}]},
   {role:'tool',text:'WITHDRAW_TOOL_SECRET',turn_id:'target',tool_call_id:'call-secret',tool_name:'read_note'},
   {role:'assistant',text:'WITHDRAW_ASSISTANT_SECRET',turn_id:'target'},
   {role:'user',text:'KEEP_OTHER_TURN',turn_id:'keep'},
   {role:'assistant',text:'KEEP_OTHER_ANSWER',turn_id:'keep'},
  ];
  for(const m of messages)await api('messages',{session:scope.session,...m,meta:{kind:m.role==='user'?'request':'response',epoch:0}});
  const archive=await api('context/archive',{...scope,messages:[{role:'user',content:'WITHDRAW_USER_SECRET'},{role:'assistant',content:'WITHDRAW_ASSISTANT_SECRET'}]});
  const snapshot=await api('context?'+new URLSearchParams(scope));
  await api('context/view',{...scope,version:snapshot.version,last_id:snapshot.last_id,messages:[{role:'assistant',content:'SUMMARY_WITHDRAW_SECRET',_context:archive.id,_contextVersion:3}]});
  await api('note-revisions',{...scope,origin:'agent',turn_id:'target',summary:'已完成的正文修改',content_md:'# 撤回测试\n\n已经完成的正文修改必须保留。'});
  await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);const q=await open();
  if(await p.locator('#orb').isVisible())await p.locator('#orb').click();
  const target=p.locator('[data-turn-id="target"]');
  for(const [label,width,theme] of [['desktop',1280,'light'],['mobile-night',390,'night']]){
   await p.setViewportSize({width,height:900});await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);
   if(await p.locator('#orb').isVisible())await p.locator('#orb').click();
   await p.evaluate(t=>document.body.dataset.theme=t,theme);
   const userRow=p.locator('.user-row[data-turn-id="target"]');await userRow.scrollIntoViewIfNeeded();
   const layout=await userRow.evaluate(row=>{const msg=row.querySelector('.b-msg.user'),button=row.querySelector('.turn-actions button'),m=msg.getBoundingClientRect(),b=button.getBoundingClientRect();return {outside:!msg.contains(button),gap:b.top-m.bottom,right:Math.abs(b.right-m.right),height:b.height};});
   assert.equal(layout.outside,true);assert.ok(layout.gap>=0&&layout.gap<=5,JSON.stringify(layout));assert.ok(layout.right<2);assert.ok(layout.height>=24);
   await p.screenshot({path:path.join(tmp,'withdraw-button-'+label+'.png')});
  }
  await p.setViewportSize({width:1280,height:900});await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);
  if(await p.locator('#orb').isVisible())await p.locator('#orb').click();await p.evaluate(()=>delete document.body.dataset.theme);
  await target.getByRole('button',{name:'撤回本轮',exact:true}).click();
  // Failure must not optimistically erase the conversation.
  await p.route('**/api/context/turn',r=>r.fulfill({status:503,json:{error:'保存失败测试'}}));
  await p.locator('.ask-confirm-yes').click();await p.waitForFunction(()=>!state.contextActionBusy);
  assert.ok((await p.locator('#bThread').innerText()).includes('WITHDRAW_USER_SECRET'));
  await p.unroute('**/api/context/turn');
  await target.getByRole('button',{name:'撤回本轮',exact:true}).click();await p.locator('.ask-confirm-yes').click();
  await p.getByRole('button',{name:'恢复本轮',exact:true}).waitFor();
  assert.ok(!(await p.locator('#bThread').innerText()).includes('WITHDRAW_'));
  await q.waitForFunction(()=>document.querySelector('.withdrawn-turn'),null,{timeout:10000});
  assert.ok(!(await q.locator('#bThread').innerText()).includes('WITHDRAW_'));
  await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);assert.equal(await p.locator('.withdrawn-turn').count(),1);
  const visible=await api('messages?display=1&session='+scope.session);assert.equal(visible.messages.filter(m=>m.withdrawn).length,1);assert.ok(!JSON.stringify(visible).includes('WITHDRAW_'));
  const ctx=await api('context?'+new URLSearchParams(scope));assert.deepEqual(ctx.history,[]);assert.ok(!JSON.stringify(ctx).includes('WITHDRAW_'));
  await api('context/read?'+new URLSearchParams({...scope,id:archive.id}),undefined,404);
  await api('context/archive',{...scope,expected_epoch:0,messages:[{role:'user',content:'stale'}]},409);
  await api('context/turn',{...scope,turn_id:'target',withdrawn:false,expected_version:0},409);
  assert.ok(!JSON.stringify(await api('companion-history?note_uid='+scope.note_uid+'&q=WITHDRAW')).includes('WITHDRAW_'));
  const revs=await api('note-revisions?note_uid='+scope.note_uid);const rev=revs.revisions.find(r=>r.turn_id==='target');assert.ok(rev);
  assert.ok(!JSON.stringify(await api('note-revisions/get?id='+rev.id+'&note_uid='+scope.note_uid)).includes('WITHDRAW_'));
  assert.ok(!JSON.stringify(await api('note-revisions/conversation?id='+rev.id+'&note_uid='+scope.note_uid)).includes('WITHDRAW_'));
  // Archived records persist but cannot be retrieved by tools, even after restart.
  await stop();await start();await api('context/read?'+new URLSearchParams({...scope,id:archive.id}),undefined,404);
  await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);assert.equal(await p.locator('.withdrawn-turn').count(),1);
  if(await p.locator('#orb').isVisible())await p.locator('#orb').click();
  await p.locator('#bInput').fill('继续当前讨论');await p.locator('#bSend').click();
  await p.waitForFunction(()=>!state.generating&&document.querySelector('#bThread').textContent.includes('下一轮正常回复'));
  assert.ok(requests.length);assert.ok(!JSON.stringify(requests).includes('WITHDRAW_'));assert.ok(JSON.stringify(requests).includes('KEEP_OTHER_TURN'));
  assert.equal(await p.evaluate(()=>workspaceHTML()),before);
  await delay(300);await p.getByRole('button',{name:'恢复本轮',exact:true}).click();
  await p.waitForFunction(()=>document.querySelector('#bThread').textContent.includes('WITHDRAW_USER_SECRET'));
  await p.locator('#bInput').fill('恢复后再继续');await p.locator('#bSend').click();await p.waitForFunction(()=>!state.generating);
  assert.ok(JSON.stringify(requests.at(-1)).includes('WITHDRAW_USER_SECRET'));assert.ok(JSON.stringify(requests.at(-1)).includes('WITHDRAW_TOOL_SECRET'));assert.ok(JSON.stringify(requests.at(-1)).includes('WITHDRAW_ASSISTANT_SECRET'));
  assert.ok(!JSON.stringify(requests.at(-1)).includes('SUMMARY_WITHDRAW_SECRET'));
  const db=new DatabaseSync(path.join(tmp,'alongside.db'));assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE turn_id='target'").get().n,4);db.close();
  // Another device's generating lease blocks withdrawal until it is released.
  await delay(500);
  await api('tasks/foreground',{...scope,client_id:'other-device',action:'acquire'});
  await api('context/turn',{...scope,turn_id:'target',withdrawn:true,expected_version:2},409);
  await api('tasks/foreground',{...scope,client_id:'other-device',action:'release'});
  await api('context/turn',{...scope,turn_id:'target',withdrawn:true,expected_version:2});
  await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);if(await p.locator('#orb').isVisible())await p.locator('#orb').click();await p.locator('.withdrawn-turn').scrollIntoViewIfNeeded();await p.screenshot({path:path.join(tmp,'withdrawn.png')});
  await p.setViewportSize({width:390,height:844});await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);if(await p.locator('#orb').isVisible())await p.locator('#orb').click();await p.locator('.withdrawn-turn').scrollIntoViewIfNeeded();await p.screenshot({path:path.join(tmp,'withdrawn-mobile.png')});assert.ok(await p.getByRole('button',{name:'恢复本轮',exact:true}).isVisible());
  console.log('PASS: whole-turn UI, failed-save recovery, cross-device refresh, summary/archive invalidation, recall filtering, restart, actual outgoing payload, reversible tools and busy guard; '+tmp);
 }finally{await browser?.close();if(child?.exitCode===null)await stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
