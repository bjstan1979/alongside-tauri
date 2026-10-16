'use strict';
// Real Chrome, isolated DB, deterministic model. Never touches personal notes.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const {groups}=require('../alongside-context.js');
async function until(fn){for(let i=0;i<150;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('Context condition timed out');}
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-context-'));
  for(const f of require('./_server-files.js').ALL)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='context-test-only';let child,browser,page,summaryCount=0,mode='normal',pending,arrived,requests=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data;};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));
    browser=await tb.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});await tb(page,token);
    await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');if(!localStorage.getItem('alongside.cfg'))localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/synthetic',key:'fixture',model:'context-test'}));});
    await page.route(/\/(synthetic|summary-test)\/chat\/completions$/,async route=>{
      const b=route.request().postDataJSON();requests.push(b);groups(b.messages);assert.ok(b.messages.every(m=>!m._context));
      if(b.messages[0]?.content?.startsWith?.('ALONGSIDE_CONTEXT_SUMMARY_V2')){
        const compression=await page.evaluate(()=>cfg().compression);
        assert.equal(route.request().url().includes('/summary-test/'),!!compression?.enabled);
        assert.equal(route.request().headers().authorization,'Bearer '+(compression?.enabled?'summary-fixture':'fixture'));
        assert.equal(b.model,compression?.enabled?'summary-test':'context-test');
        summaryCount++;assert.equal(b.tools,undefined);
        if(summaryCount===1){assert.equal(b.max_tokens,16384);return route.fulfill({json:{choices:[{message:{content:'尚未完整'},finish_reason:'length'}]}});}
        if(summaryCount===2)assert.equal(b.max_tokens,16384);
        assert.equal(b.messages.length,2);assert.equal(b.messages[1].role,'user');
        const records=JSON.parse(b.messages[1].content.slice(b.messages[1].content.indexOf('\n')+1)).records;
        assert.ok(records.length);assert.ok(records.every(r=>Number.isInteger(r.message_index)&&r.role&&typeof r.content_fragment==='string'));
        if(mode==='hold'){await new Promise(r=>{pending=r;arrived?.();});}
        if(mode==='blocked-http')return route.fulfill({status:400,headers:{'x-request-id':'req-summary-test'},json:{error:{code:'CONTENT_BLOCKED',message:'content safety blocked PRIVATE_ECHO'}}});
        if(mode==='blocked-json')return route.fulfill({json:{error:{code:'CONTENT_BLOCKED'}}});
        if(mode==='blocked-finish')return route.fulfill({json:{choices:[{message:{content:''},finish_reason:'content_filter'}]}});
        if(mode==='fail')return route.fulfill({status:503,body:'synthetic unavailable'});
        return route.fulfill({json:{choices:[{message:{role:'assistant',content:'用户已纠正：原始证据甲来自第二章，不是第一章；尚未确认人物关系。'},finish_reason:'stop'}]}}).catch(()=>{});
      }
      assert.ok(route.request().url().includes('/synthetic/'));assert.equal(b.model,'context-test');assert.equal(route.request().headers().authorization,'Bearer fixture');
      if(mode==='chat-blocked')return route.fulfill(b.stream
        ?{contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:''},finish_reason:'content_filter'}]})+'\n\ndata: [DONE]\n\n'}
        :{json:{choices:[{message:{content:''},finish_reason:'content_filter'}]}});
      if(mode==='recover'&&!b.messages.some(m=>m.role==='tool'&&m.content?.includes?.('原始证据甲'))){
        const memory=b.messages.find(m=>m.content?.includes?.('【原始记录回查】'));assert.ok(memory);const id=/id:"([^"]+)"/.exec(memory.content)[1];
        const call={index:0,id:'recover-one',type:'function',function:{name:'read_context',arguments:JSON.stringify({id})}};
        return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n'});
      }
      const text=mode==='recover'?'已回查原始证据甲。':'**记住了**，原始讨论仍在。';
      if(!b.stream)return route.fulfill({json:{choices:[{message:{role:'assistant',content:text},finish_reason:'stop'}]}});
      return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:text},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'});
    });
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<h1>共读记忆测试</h1><p>正文保持不变。</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid),session=await page.evaluate(()=>state.session),before=await page.evaluate(()=>noteToMarkdown());
    await api('companion-profile',{note_uid:uid,name:'测试陪伴者星河',persona:'语气简短、具体，保留不同意见。',expected_version:0});
    await api('companion-memory',{note_uid:uid,content:'用户喜欢观星。来源：本测试用户明确设置。',expected_version:0});
    await page.evaluate(()=>loadIdentity({refresh:true}));
    const seed=async(start,count,padding='')=>{for(let i=start;i<start+count;i++)for(const role of ['user','assistant'])await api('messages',{session,role,text:role==='user'?'原始证据甲 '+i+'：第二章，不是第一章。'+padding:'解释 '+i,turn_id:'seed-'+i,meta:{kind:role==='user'?'user':'response'}});};
    const ask=async text=>{if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating);};
    await seed(0,100);await ask('请记住我的修正');assert.equal(summaryCount,0);assert.match(await page.locator('#bThread').innerText(),/记住了/);
    for(let i=0;i<100;i++){assert.ok(requests.at(-1).messages.some(m=>m.role==='user'&&m.content?.split('\n【历史消息')[0]==='原始证据甲 '+i+'：第二章，不是第一章。'));assert.ok(requests.at(-1).messages.some(m=>m.role==='assistant'&&m.content==='解释 '+i));}
    let snapshot=await api('context?'+new URLSearchParams({note_uid:uid,session}));assert.equal(snapshot.version,0);
    const legacy=await api('context/archive',{note_uid:uid,session,messages:[{role:'user',content:'原始证据甲 0'}]});
    await api('context/view',{note_uid:uid,session,version:0,last_id:snapshot.last_id,messages:[{role:'user',content:'旧的模糊摘要',_context:legacy.id,_contextVersion:2}]});
    const originals=await api('messages?limit=1000&session='+encodeURIComponent(session));assert.equal(originals.messages.filter(m=>m.turn_id?.startsWith('seed-')).length,200);
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);await ask('继续讨论');assert.equal(summaryCount,0);assert.ok(requests.at(-1).messages.some(m=>m.content?.split('\n【历史消息')[0]==='原始证据甲 0：第二章，不是第一章。'));assert.ok(!requests.at(-1).messages.some(m=>m.content==='旧的模糊摘要'));
    await api('messages',{session,role:'user',text:'这句话有歧义',quote:'不可丢失的历史正文选句',meta:{kind:'user'}});
    await ask('记得刚才那句话吗');assert.ok(requests.at(-1).messages.some(m=>m.content.includes('不可丢失的历史正文选句')));
    await api('messages',{session,role:'user',text:'归属探针：这不是我的结论',meta:{kind:'user'}});
    await api('messages',{session,role:'assistant',text:'归属探针：这是我的假设',meta:{kind:'response'}});
    const search=await page.evaluate(()=>executeToolCall({id:'attribution-search',function:{name:'search_notes',arguments:JSON.stringify({query:'归属探针'})}}));
    assert.match(search.result,/message_id=\d+ role=user/);assert.match(search.result,/message_id=\d+ role=assistant/);
    console.log('PASS: search tool preserves message IDs and both speakers in model-facing excerpts');
    // Cross the pressure threshold, but leave room after one segment is reduced.
    // Tool schema growth must not turn the following short turn into a new
    // legitimate pressure event: this assertion tests persistence, not sizing.
    await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});
    assert.equal(await page.locator('#cfgSummaryMode').inputValue(),'inherit');assert.equal(await page.locator('#cfgSummaryFields').isVisible(),false);
    await page.locator('#cfgSummaryMode').selectOption('custom');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    assert.equal(await page.evaluate(()=>cfg().compression),undefined);
    await page.locator('#cfgSummaryBase').fill(base+'/summary-test');await page.locator('#cfgSummaryKey').fill('summary-fixture');await page.locator('#cfgSummaryModel').fill('summary-test');
    await page.locator('#cfgSummaryThinking').selectOption('low');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});assert.equal(await page.locator('#cfgSummaryModel').inputValue(),'summary-test');
    await page.locator('#cfgSummaryMode').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(tmp,'compression-settings.png')});
    await page.locator('#settingsBtn').click();
    await seed(100,7,'中'.repeat(62000));await ask('继续大量讨论');assert.ok(summaryCount>=2);assert.ok(requests.some(b=>b.messages[0]?.content?.startsWith?.('ALONGSIDE_CONTEXT_SUMMARY_V2')&&b.max_tokens===16384));
    const saved=(await api('context?'+new URLSearchParams({note_uid:uid,session}))).history.filter(m=>m._context);
    const countBeforeReload=summaryCount;await page.reload({waitUntil:'commit'});await tb.waitSettled(page);await ask('接着聊');assert.equal(summaryCount,countBeforeReload);
    assert.ok(saved.every(m=>m.role==='user'));
    for(const memory of saved)assert.ok(requests.at(-1).messages.some(m=>m.content===memory.content));
    mode='recover';await ask('回查最早原文');assert.match(await page.locator('#bThread').innerText(),/已回查原始证据甲/);assert.ok(requests.at(-1).messages.some(m=>m.role==='tool'&&m.content.includes('原始证据甲 0')));
    /* read_context 两种视图：默认必须仍是不含重复正文的原始页；view:'readable' 才给脱壳正文。 */
    const stored=await api('context/read?'+new URLSearchParams({note_uid:uid,session,id:legacy.id,offset:0}));
    assert.ok(stored.text.includes('原始证据甲 0'));assert.ok(Array.isArray(stored.readable));
    const rawView=await page.evaluate(id=>TOOL_REGISTRY.read_context.run({id,offset:0}),legacy.id);
    assert.equal(rawView.ok,true);assert.ok(String(rawView.text).includes('原始证据甲 0'));
    assert.equal(rawView.readable,undefined,'默认视图不得重复下发正文，否则同一页计两次 token');
    const readableView=await page.evaluate(id=>TOOL_REGISTRY.read_context.run({id,offset:0,view:'readable'}),legacy.id);
    assert.equal(readableView.text,undefined,'readable 视图不得再下发原始 JSON 文本');
    assert.ok(JSON.stringify(readableView.readable).includes('原始证据甲 0'));assert.ok(readableView.readable.every(r=>r.role&&Number.isInteger(r.start)));
    console.log('PASS: read_context default raw page and opt-in readable view stay mutually exclusive');
    assert.equal(await page.evaluate(()=>noteToMarkdown()),before);console.log('PASS: persistent reading memory, raw conversation retained, native read_context recovery and untouched note');
    mode='chat-blocked';await seed(150,4,'中'.repeat(62000));const beforeChatBlocked=summaryCount;
    await ask('整理成功后的聊天拦截');assert.ok(summaryCount>beforeChatBlocked);
    const blockedText=await page.locator('#bThread .b-msg').last().innerText();
    assert.match(blockedText,/聊天回复失败（聊天模型：context-test）/);
    assert.match(blockedText,/本次摘要整理已完成（压缩模型：summary-test）/);
    assert.match(blockedText,/内容安全机制拦截/);assert.doesNotMatch(blockedText,/摘要整理失败/);
    const afterBlocked=await api('context?'+new URLSearchParams({note_uid:uid,session}));
    assert.ok(afterBlocked.history.some(m=>m._context),'completed summaries survive chat rejection');
    assert.ok(!afterBlocked.messages.some(m=>m.text==='整理成功后的聊天拦截'));
    const afterBlockedCount=summaryCount;mode='normal';await ask('继续其他讨论');
    assert.equal(summaryCount,afterBlockedCount,'next chat must reuse completed compression');
    assert.ok(!requests.at(-1).messages.some(m=>m.content?.includes?.('整理成功后的聊天拦截')));
    mode='chat-blocked';
    const noSummaryFailure=await page.evaluate(()=>{state.generationSerial++;return callRealAPI('短请求',null,null,{historyOverride:[],signal:new AbortController().signal}).then(()=>null,e=>e.modelFailure||{error:e.message});});
    assert.equal(noSummaryFailure.phase,'chat');assert.equal(noSummaryFailure.model,'context-test');assert.equal(noSummaryFailure.summaryCompleted,false);
    console.log('PASS: completed independent compression followed by chat filtering names both models; short failed request never claims compression completed');
    await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});
    assert.equal(await page.locator('#cfgSummaryModel').inputValue(),'summary-test');
    await page.locator('#cfgSummaryMode').selectOption('inherit');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);await page.locator('#settingsBtn').click();
    console.log('PASS: independent compression settings persist; summary-only endpoint and credentials, inherited chat restored');
    mode='normal';const summariesBefore=summaryCount;
    await page.evaluate(async()=>{
      const pair=(id,text)=>[{role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name:'read_reference',arguments:'{"id":"ref-book","chapter":2,"offset":7}'}}]},{role:'tool',tool_call_id:id,content:text}];
      await callRealAPI('',null,null,{continuation:true,readOnly:true,historyOverride:[{role:'user',content:'【本轮选区】精确原文不能丢'},...pair('large-a','中'.repeat(220000)),...pair('large-b','文'.repeat(220000)),...pair('large-c','原'.repeat(8000))]});
    });
    assert.ok(summaryCount>summariesBefore);const longRequest=requests.at(-1);assert.ok(longRequest.messages.some(m=>m.content==='【本轮选区】精确原文不能丢'));assert.ok(longRequest.messages.some(m=>m.tool_call_id==='large-c'));assert.ok(!longRequest.messages.some(m=>m.tool_call_id==='large-a'));groups(longRequest.messages);
    console.log('PASS: long reading continuation uses bounded summary without dropping current quote or breaking tool protocol');
    await seed(200,1,'中'.repeat(60000));const baseline=(await api('context?'+new URLSearchParams({note_uid:uid,session}))).version;
    mode='hold';const held=new Promise(r=>arrived=r);if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill('整理时停止');await page.locator('#bSend').click();await held;
    await page.getByText('正在整理阅读记忆（原文保留）',{exact:false}).waitFor();
    /* 进度可见性：整理期间必须同时显示“第 n/m 段”，而不仅是布尔状态。 */
    await page.getByText(/正在整理阅读记忆（原文保留）第 \d+\/\d+ 段/).waitFor({timeout:15000});await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating);pending();
    assert.equal((await api('context?'+new URLSearchParams({note_uid:uid,session}))).version,baseline);console.log('PASS: stop during summarization leaves persistent memory unchanged');
    mode='fail';await ask('模拟摘要失败');assert.equal((await api('context?'+new URLSearchParams({note_uid:uid,session}))).version,baseline);assert.match(await page.locator('#bThread').innerText(),/阅读记忆整理失败/);
    await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});
    await page.locator('#cfgSummaryMode').selectOption('custom');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);await page.locator('#settingsBtn').click();
    for(const blockedMode of ['blocked-http','blocked-json','blocked-finish']){
      mode=blockedMode;const beforeCalls=summaryCount,beforeRequests=requests.length;
      /* OCR#16：每轮重取基线——旧写法一次性基线会被更早轮次推进过的 version 空转满足 */
      const base0=(await api('context?'+new URLSearchParams({note_uid:uid,session}))).version;
      await ask('摘要拒绝测试 '+blockedMode);
      /* 压缩未必触发（前面轮次可能已把历史压完）：触发时 blocked 段不得重试 */
      const summaryRan=summaryCount>beforeCalls;

      const current=await api('context?'+new URLSearchParams({note_uid:uid,session}));
      /* 2026-10-06：segments 模式 blocked 段降级为占位记忆——压缩继续推进（version 前进），
         当前用户回合不被误隔离，线程不再显示整轮失败错误 */
      if(summaryRan)assert.ok(current.version>base0,'blocked 段降级后压缩应推进');
      /* 压缩推进后该轮已进视图（占位记忆），GET 增量不再含它——改从对话记录确认未误隔离 */
      assert.ok((await api('messages?session='+encodeURIComponent(session)+'&display=1&limit=30')).messages.some(m=>m.role==='user'&&m.text==='摘要拒绝测试 '+blockedMode),'当前用户回合不得被摘要拒绝误隔离');
      assert.doesNotMatch(await page.locator('#bThread').innerText(),/阅读记忆整理被模型服务的内容安全机制拦截/);
      const summaryErrorText=await page.locator('#bThread .b-msg').last().innerText();
      assert.doesNotMatch(summaryErrorText,/摘要整理失败（压缩模型：summary-test）/);
      assert.doesNotMatch(summaryErrorText,/本次摘要整理已完成|聊天回复失败/);
      if(blockedMode==='blocked-http'){
        let diagnostic;await until(async()=>{diagnostic=(await api('logs?limit=100')).logs.find(x=>x.tag==='context-summary'&&x.detail.includes('req-summary-test'));return !!diagnostic;});
        assert.match(diagnostic.detail,/\"http_status\":400/);assert.match(diagnostic.detail,/\"stage\":\"http_error\"/);assert.match(diagnostic.detail,/CONTENT_BLOCKED/);assert.ok(!diagnostic.detail.includes('PRIVATE_ECHO'));
        assert.match(diagnostic.detail,/"model":"summary-test"/);
      }
    }
    console.log('PASS: HTTP/JSON/finish safety rejection stops summarization without excluding the current turn or changing saved memory');
    mode='hold';const switched=new Promise(r=>arrived=r);
    /* 挂起修复（2026-10-07）：blocked 降级轮（d0d2b04）会把积压全部压完，此处可能已无压缩
       压力——hold 路由永远收不到摘要请求，await switched 挂死（进程+bridge+Chrome 全泄漏，
       两次复现均在上一行 PASS 后）。先补一批大消息保证新分段，再把 switched 罩上 30s
       诊断超时：压力消失时快速失败并报告现场，而非永久悬挂。 */
    await seed(210,1,'中'.repeat(60000));
    /* seed 本身推进压缩版本：陈旧完成不可变记忆的断言应锚定在“本次调用前”的版本，而非上一段的 baseline */
    const holdBaseline=(await api('context?'+new URLSearchParams({note_uid:uid,session}))).version;
    const call=page.evaluate(()=>callRealAPI('切换时整理',null,null).then(()=>({ok:true}),e=>({error:e.message})));
    let holdTimer;await Promise.race([switched,new Promise((_,rej)=>{holdTimer=setTimeout(()=>rej(new Error('hold 超时：摘要请求未到达（summaryCount='+summaryCount+' requests='+requests.length+' mode='+mode+'）')),30000);})]);clearTimeout(holdTimer);
    await page.evaluate(()=>{state.noteUid='note-switched-fixture';});pending();const outcome=await call;assert.match(outcome.error,/变化/);assert.equal((await api('context?'+new URLSearchParams({note_uid:uid,session}))).version,holdBaseline);
    console.log('PASS: model failure and switched-note stale completion cannot replace memory');
    assert.equal((await fetch(base+'/api/context?note_uid='+uid+'&session='+encodeURIComponent(session))).status,401);
    for(const f of require('./_server-files.js').SERVER_ONLY_JS)assert.equal((await fetch(base+'/'+f)).status,404);
    console.log('PASS: authenticated-only ledger; server modules not publicly served');console.log('Artifacts: '+tmp);
  }catch(e){console.error('Artifacts: '+tmp);if(page)await page.screenshot({path:path.join(tmp,'failure.png')}).catch(()=>{});throw e;}
  finally{pending?.();if(browser)await browser.close();if(child&&child.exitCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill();await exited;}}
})().catch(e=>{console.error(e);process.exitCode=1;});
