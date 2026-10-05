'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-web-'));
  for(const f of ['alongside-bookshelves.js', 'alongside-bridge.js', 'alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js','alongside-antigravity.js','alongside-web.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const fixture=path.join(tmp,'tvly');fs.copyFileSync(path.join(__dirname,'tvly-fixture.cjs'),fixture);fs.chmodSync(fixture,0o700);
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='web-fixture';
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body?'POST':'GET',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};};
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_TOKEN:token,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TVLY_BIN:fixture,TVLY_FIXTURE_CALLS:path.join(tmp,'argv.jsonl')},stdio:'ignore'});let browser,page;
  try{
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    const s=await api('search',{query:'--literal query',max_results:8,search_depth:'advanced',topic:'news',include_raw_content:'markdown',include_domains:['example.com']});assert.equal(s.status,200);assert.equal(s.data.result.results.length,8);assert.ok(s.data.result.results[0].content.length>250);assert.ok(s.data.result.results[0].raw_content.includes('--topic'));
    assert.equal((await api('search',{query:'q',output:'/tmp/unwanted'})).status,400);
    const denied=await api('search',{query:'fixture-search-denied'});assert.equal(denied.status,422);assert.equal(denied.data.code,'CONTENT_BLOCKED');assert.ok(!JSON.stringify(denied.data).includes('private upstream'));
    const e=await api('extract',{urls:['https://example.com/a','https://example.com/b'],query:'topic',chunks_per_source:5,extract_depth:'advanced'});assert.equal(e.status,200);assert.ok(e.data.result.results[0].raw_content.length>24000);assert.equal(e.data.result.truncated,true);
    console.log('PASS: actual CLI argv path, safe parameter validation, expanded content and neutral search refusal');
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage();await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/mock',key:'fixture',model:'fixture'})));
    let mode='tools',requests=0;
    await page.route('**/mock/chat/completions',async route=>{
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
    console.log('PASS: tool-result rejection and stream filter isolate only failed turns, retain originals, survive reload and allow next chat without retry');console.log('Artifacts: '+tmp);
  }finally{await browser?.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
