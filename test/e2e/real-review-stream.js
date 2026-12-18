#!/usr/bin/env node
'use strict';
// Opt-in real-provider smoke: private disposable runtime, sanitized retained evidence.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),tb=require('../_tb');
const {reasoningCapability,parseSseJson}=require('./real-review-capability');
(async()=>{
 const cfg=tb.modelCfg();assert.ok(cfg,'real model configuration required');
 assert.equal(cfg.model,'gpt-6.1-sol','this acceptance smoke requires GPT');
 const previousUmask=process.umask(0o077);
 const root=path.resolve(__dirname,'../..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-review-runtime-'));
 const evidenceDir=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-review-evidence-'));
 fs.chmodSync(tmp,0o700);fs.chmodSync(evidenceDir,0o700);
 let browser,child;
 const evidence={provider:cfg.provider||cfg.base,model:cfg.model,reproducer:'npm run test:real-provider-smoke',runtimeRemoved:false};
 try{
  for(const f of require('../_server-files').ALL)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
  const token='isolated-review-token',base='http://127.0.0.1:'+port;
  child=spawn(process.execPath,[...tb.realBridgeArgs(cfg),path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_DATA_DIR:tmp,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_CERT:'',ALONGSIDE_TLS_KEY:''},stdio:'ignore'});
  for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  const response=await fetch(base+'/api/model-config',{method:'POST',headers:{'Content-Type':'application/json','X-Alongside-Token':token},body:JSON.stringify({expected_version:0,config:{...cfg,max_tokens:2048}})});assert.ok(response.ok);
  browser=await tb.launchBrowser();const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[],httpErrors=[],modelRequests=[],modelResponses=[],bodyReads=[];
  let bootstrap=true,bootstrapUid,bootstrapSession;
  const requests=new WeakMap();
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',req=>{
   const url=new URL(req.url());
   let body={};try{body=JSON.parse(req.postData()||'{}');}catch{}
   requests.set(req,{bootstrap,path:url.pathname,query:url.search,method:req.method(),noteUid:body.note_uid,session:body.session});
   if(url.pathname.endsWith('/chat/completions')) modelRequests.push({model:body.model,method:req.method()});
  });
  page.on('response',response=>{
   const request=requests.get(response.request());
   if(response.status()>=400) httpErrors.push({status:response.status(),...request});
   if(!new URL(response.url()).pathname.endsWith('/chat/completions'))return;
   // Headers are available now; the SSE body is not. Never block Stop on text().
   const record={status:response.status(),contentType:response.headers()['content-type']||'',body:'',bodyState:'pending'};
   modelResponses.push(record);
   bodyReads.push(response.text().then(body=>{record.body=body;record.bodyState='available';},()=>{record.bodyState='unavailable';}));
  });
  await tb(page,token);await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);
  ({noteUid:bootstrapUid,session:bootstrapSession}=await page.evaluate(()=>({noteUid:state.noteUid,session:state.session})));
  bootstrap=false;
  // A fresh draft is not in SQLite yet. Save it before any runtime/model action.
  const saved=await page.evaluate(()=>toolSaveNote(null,true));assert.match(saved,/已保存|已更新/,'initialize persisted workspace draft');
  const snapshot=()=>page.locator('#bThread .b-msg.ai').evaluateAll(nodes=>nodes.map(e=>({
   turnId:e.closest('[data-turn-id]')?.dataset.turnId||null,
   sourceId:e.dataset.sourceMessage||null,
   body:e.dataset.messageBody||'',reasoning:e._reasoning||'',
   panel:e.querySelector('.reasoning-text')?.textContent||'',panelCount:e.querySelectorAll('.reasoning-text').length
  })));
  await page.locator('#bInput').fill('只讨论，不修改笔记。请详细分析日常整理笔记的十个取舍，每个取舍解释原因并举例。');await page.locator('#bSend').click();
  // Poll and click in the same browser task: no transport/body wait can let the turn finish.
  await page.waitForFunction(()=>{
   const answer=[...document.querySelectorAll('#bThread .b-msg.ai')].at(-1);
   if(!answer?.dataset.messageBody?.length)return false;
   if(!state.generating)throw new Error('first visible answer already completed before Stop');
   if(!answer.querySelector('.chat-markdown')?.innerText.trim())return false;
   window.__realStopObservation={generating:state.generating,reasoning:answer._reasoning||''};
   document.querySelector('#bSend').click();return true;
  },null,{timeout:120000,polling:'raf'});
  evidence.stopObservation=await page.evaluate(()=>window.__realStopObservation);
  await page.waitForFunction(()=>!state.generating,null,{timeout:30000});
  await page.locator('#bThread .b-msg.ai').last().evaluate(async e=>{await e._sourcePromise;});
  const stopped=await snapshot();assert.match(stopped.at(-1).body,/已停止/);
  assert.ok(stopped.at(-1).turnId,'stopped assistant has a stable turn id');
  await page.waitForTimeout(500);assert.deepEqual(await snapshot(),stopped,'no post-stop body or reasoning updates');
  await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
  const reloaded=await snapshot();
  // Live nodes acquire source IDs on reload; compare turn identity and all content.
  assert.deepEqual(reloaded.map(({sourceId,...rest})=>rest),stopped.map(({sourceId,...rest})=>rest),'same stopped assistants persist across reload');
  assert.ok(reloaded.at(-1).sourceId,'persisted assistant has a source message id');
  await page.waitForTimeout(500);assert.deepEqual(await snapshot(),reloaded,'no post-reload body or reasoning updates');
  await page.locator('#bInput').fill('只讨论，不修改笔记。请用一句中文回答：整理笔记的目的是什么？');await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating,null,{timeout:120000});
  const answer=await page.locator('#bThread .b-msg.ai').last().getAttribute('data-message-body');assert.ok(answer&&!/失败|错误|返回为空/.test(answer));assert.deepEqual(errors,[]);
  await Promise.all(bodyReads);
  const firstCapability=reasoningCapability({model:cfg.model,reasoningText:stopped.at(-1).reasoning||evidence.stopObservation.reasoning,responseText:modelResponses[0]?.body||''});
  const completedReasoning=await page.locator('#bThread .b-msg.ai').last().evaluate(e=>e._reasoning||'');
  const completedCapability=reasoningCapability({model:cfg.model,reasoningText:completedReasoning,responseText:modelResponses.at(-1)?.body||''});
  if(firstCapability==='streamed')assert.ok(stopped.at(-1).reasoning,'streamed reasoning persists');
  else assert.equal(stopped.at(-1).panelCount,0,'hidden/absent reasoning must not claim a panel');
  const isExpectedBootstrapError=error=>{
   if(!error.bootstrap)return false;
   if(error.path==='/api/notes/get')return error.method==='POST'&&error.status===404&&error.query===''&&(error.noteUid===bootstrapUid||(error.noteUid===undefined&&error.session===bootstrapSession&&typeof error.session==='string'&&error.session.length>0));
   if(error.method!=='GET')return false;
   if(error.path==='/api/companion-profile'&&error.status===400)return error.query==='?note_uid=';
   return error.status===404&&['/api/companion-profile','/api/companion-memory','/api/companion-cares','/api/note-agreement'].includes(error.path)&&error.query==='?note_uid='+encodeURIComponent(bootstrapUid);
  };
  const unexpectedHttpErrors=httpErrors.filter(error=>!isExpectedBootstrapError(error));
  Object.assign(evidence,{httpErrors,unexpectedHttpErrors,firstCapability,completedCapability,stopped,reloaded,completedAnswer:answer,pageErrors:errors,firstRequest:modelRequests[0],responseMetadata:modelResponses.map(({body,...metadata})=>metadata),reasoningTokens:modelResponses.flatMap(r=>parseSseJson(r.body)).map(p=>p.usage?.completion_tokens_details?.reasoning_tokens).find(Number.isSafeInteger)??null});
  assert.deepEqual(unexpectedHttpErrors,[],'unexpected browser HTTP errors: '+JSON.stringify(unexpectedHttpErrors));
  assert.equal(modelRequests[0]?.model,cfg.model);assert.equal(modelResponses[0]?.status,200);
  await page.screenshot({path:path.join(evidenceDir,'completed.png')});
  evidence.pass=true;
 }catch(e){evidence.pass=false;evidence.failure=e.message;throw e;}
 finally{
  try{if(browser)await browser.close();}
  finally{
   if(child&&child.exitCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill();await exited;}
   fs.rmSync(tmp,{recursive:true,force:true});evidence.runtimeRemoved=!fs.existsSync(tmp);
   process.umask(previousUmask);
   fs.writeFileSync(path.join(evidenceDir,'evidence.json'),JSON.stringify(evidence,null,2),{mode:0o600});
   console.log((evidence.pass?'PASS':'FAIL')+' real provider stop/reload/complete: '+evidenceDir+'; credential runtime removed='+evidence.runtimeRemoved);
  }
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
