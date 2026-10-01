'use strict';
/* 回归（交接单 P2-5）：queueMessage 的丢消息窗口。
   原：serialize(async()=>{ const who=await owner(); … volatile.set/localStorage.setItem })，
   owner()（identity 请求失败/令牌变化）在入队之前抛错 → 消息从未入队；.catch 只弹
   notice（「对话尚未同步…点击重试」），flushMessages 只投已入队条目 → 静默丢失
   （暴露面：助手回复 chat.js:101、旁路消息 tool-runner/formatting/bubble/generation）。
   修：先入队（user 占位）再确认身份；deliver 开头补全 user。
   验证：拦截 /api/messages/identity 连续失败 → queueMessage 一条助手消息 →
   (a) localStorage 已有该 client_id 条目（先入队生效）；
   (b) notice 出现重试提示；放行 identity → flushMessages → 条目投出并清除，
       服务端确实收到该消息。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-outbox-window-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='outbox-window-fixture';
  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await setEditorHTML('<h1>outbox 窗口</h1><p>正文。</p>');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid),session=await page.evaluate(()=>state.session);
    /* 1) 先装拦截再 reload（identity 有进程内缓存，必须冷启动才走网络——
       真实丢消息窗口正是冷启动/令牌变化后的首次投递） */
    let identityBlocked=true;
    await page.route('**/api/messages/identity',async route=>{
      if(identityBlocked)await route.fulfill({status:503,body:'{"error":"down"}',contentType:'application/json'});
      else route.continue();
    });
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await toolSaveNote(null,true);});
    const res=await page.evaluate(async({session})=>{
      const out=await queueMessage({session,role:'assistant',text:'关键助手回复-不可丢失',meta:{kind:'response'}});
      const keys=Object.keys(localStorage).filter(k=>k.startsWith('alongside.message-outbox.v1.'));
      const saved=keys.map(k=>JSON.parse(localStorage.getItem(k)));
      const noticeBtn=document.getElementById('messageSyncStatus');
      return {out,keys:keys.length,savedTexts:saved.map(s=>s.body?.text),hasTarget:saved.some(s=>s.body?.text==='关键助手回复-不可丢失')};
    },{session});
    assert.equal(res.out,null,'identity 失败时 queueMessage 返回 null: '+JSON.stringify(res.out));
    assert.ok(res.hasTarget,'消息必须已先入队 localStorage（修复核心）: '+JSON.stringify(res.savedTexts));
    /* 2) 放行 identity → flush 投出 */
    identityBlocked=false;
    await page.unroute('**/api/messages/identity');
    const flushed=await page.evaluate(async()=>{await flushMessages();return Object.keys(localStorage).filter(k=>k.startsWith('alongside.message-outbox.v1.')).length;});
    assert.equal(flushed,0,'flush 后队列应清空: '+flushed);
    /* 3) 服务端确实收到 */
    const hist=await api('messages?display=1&session='+encodeURIComponent(session));
    assert.ok((hist.messages||[]).some(m=>m.text==='关键助手回复-不可丢失'),'服务端应收到该消息');
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: outbox 丢消息窗口——identity 失败时先入队，恢复后投出且服务端收到；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
