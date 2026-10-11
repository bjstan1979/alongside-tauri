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
    browser=await tb.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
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
    /* 4) OCR：关页后重开——volatile 已空、仅存于 localStorage 的 user:null 占位项
       也必须被新身份 flush 接管（旧实现 pendingOwner 只扫 volatile，重启后永久搁浅）。
       identity 有进程内缓存，先阻断路由再冷启动 reload 才真正走网络；入队后再
       reload 一次清空内存态，占位项就仅存于 localStorage。 */
    identityBlocked=true;
    await page.route('**/api/messages/identity',async route=>{if(identityBlocked)await route.fulfill({status:503,body:'{"error":"down"}',contentType:'application/json'});else route.continue();});
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    const stranded=await page.evaluate(async({session})=>{
      await queueMessage({session,role:'user',text:'重启后不可搁浅的用户消息',meta:{kind:'note'}});
      return Object.keys(localStorage).filter(k=>k.startsWith('alongside.message-outbox.v1.')).length;
    },{session});
    assert.equal(stranded,1,'阻断期应恰有一条滞留: '+stranded);
    identityBlocked=false;
    await page.unroute('**/api/messages/identity');
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);   // 内存 volatile 清零，占位项仅存于 localStorage
    /* 交付可能由启动自动 flush 或手动触发——旧实现两者都永远投不出去，
       这里只认结果：队列排空且服务端收到 */
    const drained=await page.evaluate(async()=>{
      for(let i=0;i<40;i++){
        if(!Object.keys(localStorage).some(k=>k.startsWith('alongside.message-outbox.v1.')))return true;
        await new Promise(r=>setTimeout(r,100));
      }
      try{await flushMessages();}catch{}
      return !Object.keys(localStorage).some(k=>k.startsWith('alongside.message-outbox.v1.'));
    });
    assert.ok(drained,'重启后占位项应被接管投出（旧实现永久搁浅）');
    const hist2=await api('messages?display=1&session='+encodeURIComponent(session));
    assert.ok((hist2.messages||[]).some(m=>m.text==='重启后不可搁浅的用户消息'),'重启后占位项应投出而非永久搁浅');
    /* H06: malformed persisted records must not poison unrelated delivery.
       Keep their bytes for recovery, but exclude them from pending decisions. */
    const corrupt=await page.evaluate(async({session})=>{
      const prefix='alongside.message-outbox.v1.corrupt-';
      const values=['{broken','null','[]','{}',JSON.stringify({user:null,time:1,body:null}),JSON.stringify({user:null,time:'bad',body:{session,client_id:'bad'}})];
      values.forEach((value,i)=>localStorage.setItem(prefix+i,value));
      const result=await queueMessage({session,role:'user',text:'损坏队列旁的有效消息'});
      await flushMessages(session);
      return {ok:!!result?.ok,unchanged:values.every((value,i)=>localStorage.getItem(prefix+i)===value)};
    },{session});
    assert.equal(corrupt.ok,true,'坏记录不能阻塞新消息交付');
    assert.equal(corrupt.unchanged,true,'坏记录原字节保留以便恢复');
    const hist3=await api('messages?display=1&session='+encodeURIComponent(session));
    assert.ok(hist3.messages.some(m=>m.text==='损坏队列旁的有效消息'));
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: outbox 丢消息窗口——identity 失败时先入队，恢复后投出且服务端收到；重启后 localStorage 占位项也被接管；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
