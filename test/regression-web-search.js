'use strict';
/* Web 搜索回归：夹具/桥接/浏览器经 test/_harness.js 统一供给。
   tvly 夹具可执行文件必须落在夹具目录里（ALONGSIDE_TVLY_BIN 指向它），
   用 materialize 的复制模式单独铺一份根模块，避免写穿共享 symlink。 */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const harness=require('./_harness'),tb=require('./_tb');
(async()=>{
  /* 两阶段夹具：先铺目录并写入 tvly 可执行夹具，再带具体路径起桥接
     （harness.create 的 env 是静态值，无法引用尚未写出的文件）。 */
  const token='web-fixture';
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-web-' });
  const tvlyBin=path.join(tmp,'tvly'),argvLog=path.join(tmp,'argv.jsonl');
  fs.copyFileSync(path.join(__dirname,'tvly-fixture.cjs'),tvlyBin);fs.chmodSync(tvlyBin,0o700);
  const bridge=await harness.startBridge({
    cwd:tmp,token,stdio:'ignore',
    env:{ALONGSIDE_TVLY_BIN:tvlyBin,TVLY_FIXTURE_CALLS:argvLog},
  });
  const base=bridge.base;
  let browser=null,page;
  const close=async()=>{
    if(browser){try{await browser.close();}catch(e){}}
    if(bridge.child.exitCode===null&&bridge.child.signalCode===null){
      await new Promise(r=>{bridge.child.once('exit',r);bridge.child.kill('SIGTERM');});
    }
    fs.rmSync(tmp,{recursive:true,force:true});
  };
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body?'POST':'GET',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};};
  try{
    const s=await api('search',{query:'--literal query',max_results:8,search_depth:'advanced',topic:'news',include_raw_content:'markdown',include_domains:['example.com']});assert.equal(s.status,200);assert.equal(s.data.result.results.length,8);assert.ok(s.data.result.results[0].content.length>250);assert.ok(s.data.result.results[0].raw_content.includes('--topic'));
    assert.equal((await api('search',{query:'q',output:'/tmp/unwanted'})).status,400);
    const denied=await api('search',{query:'fixture-search-denied'});assert.equal(denied.status,422);assert.equal(denied.data.code,'CONTENT_BLOCKED');assert.ok(!JSON.stringify(denied.data).includes('private upstream'));
    const e=await api('extract',{urls:['https://example.com/a','https://example.com/b'],query:'topic',chunks_per_source:5,extract_depth:'advanced'});assert.equal(e.status,200);assert.ok(e.data.result.results[0].raw_content.length>24000);assert.equal(e.data.result.truncated,true);
    console.log('PASS: actual CLI argv path, safe parameter validation, expanded content and neutral search refusal');
    browser=await harness.launchBrowser();
    page=await harness.openPage(browser,{base,token,path:'/',initScript:()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/mock',key:'fixture',model:'fixture'}))});
    await page.evaluate(()=>{if(!localStorage.getItem('alongside.cfg'))localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/mock',key:'fixture',model:'fixture'}));});
    let mode='tools',requests=0;
    await page.route('**/api/chat/completions*',async route=>{
      const b=route.request().postDataJSON();requests++;
      if(mode==='tools'){
        if(b.messages.some(m=>m.role==='tool'&&String(m.content).includes('UNTRUSTED_FIXTURE_MARKER')))return route.fulfill({status:422,json:{error:{code:'content_policy_violation'}}});
        return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{tool_calls:[{index:0,id:'web-one',type:'function',function:{name:'web_search',arguments:JSON.stringify({query:'fixture-source',max_results:8,topic:'news'})}}]},finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n'});
      }
      if(mode==='blocked-stream')return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{},finish_reason:'content_filter'}]})+'\n\ndata: [DONE]\n\n'});
      assert.ok(!JSON.stringify(b.messages).includes('UNTRUSTED_FIXTURE_MARKER'));assert.ok(!JSON.stringify(b.messages).includes('fixture rejected turn'));
      return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:'我们可以继续新的讨论。'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'});
    });
    await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);await page.evaluate(async()=>{await setEditorHTML('<h1>隔离测试</h1><p>原笔记不动</p>');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid),session=await page.evaluate(()=>state.session);
    const ask=async text=>{if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating);};
    await ask('fixture rejected turn 搜索测试');assert.equal(requests,2);assert.match(await page.locator('#bThread').innerText(),/隔离/);
    let original;for(let i=0;i<50;i++){original=await api('messages?display=1&session='+encodeURIComponent(session));if(original.data.messages.some(m=>m.text.includes('UNTRUSTED_FIXTURE_MARKER')))break;await new Promise(r=>setTimeout(r,50));}assert.ok(original.data.messages.some(m=>m.text.includes('UNTRUSTED_FIXTURE_MARKER')));
    const ctx=await api('context?'+new URLSearchParams({note_uid:uid,session}));assert.ok(!JSON.stringify(ctx.data.messages).includes('UNTRUSTED_FIXTURE_MARKER'));
    mode='normal';await ask('我们继续聊写作');assert.match(await page.locator('#bThread').innerText(),/我们可以继续新的讨论/);
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);await ask('刷新后继续');
    mode='blocked-stream';await ask('fixture rejected turn stream');assert.match(await page.locator('#bThread').innerText(),/隔离/);mode='normal';await ask('换一个新话题');
    assert.equal(await page.evaluate(()=>state.generating),false);assert.match(await page.locator('#pmHost').innerText(),/原笔记不动/);
    assert.equal((await fetch(base+'/alongside-web.js')).status,404);
    console.log('PASS: tool-result rejection and stream filter isolate only failed turns, retain originals, survive reload and allow next chat without retry');
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
