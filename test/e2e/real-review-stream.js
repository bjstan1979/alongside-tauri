#!/usr/bin/env node
'use strict';
// Opt-in real-provider smoke, isolated DB: send via UI, stop, reload, then complete.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),tb=require('../_tb');
(async()=>{
 const cfg=tb.modelCfg();assert.ok(cfg,'real model configuration required');
 const root=path.resolve(__dirname,'../..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-review-real-'));
 for(const f of require('../_server-files').ALL)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
 const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
 const token='isolated-review-token',base='http://127.0.0.1:'+port;
 const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_CERT:'',ALONGSIDE_TLS_KEY:''},stdio:'ignore'});
 let browser;
 try{
  for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  const response=await fetch(base+'/api/model-config',{method:'POST',headers:{'Content-Type':'application/json','X-Alongside-Token':token},body:JSON.stringify({expected_version:0,config:{...cfg,max_tokens:2048}})});assert.ok(response.ok);
  browser=await tb.launchBrowser();const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await tb(page,token);await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);
  await page.locator('#bInput').fill('只讨论，不修改笔记。请认真分析日常整理笔记的三个取舍，并逐项解释原因。');await page.locator('#bSend').click();
  await page.waitForFunction(()=>document.querySelector('#bThread .reasoning-text')?.textContent.length>0,null,{timeout:120000});
  await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating,null,{timeout:30000});
  const snapshot=await page.locator('#bThread .b-msg.ai').last().evaluate(e=>({reasoning:e._reasoning,body:e.dataset.messageBody}));assert.ok(snapshot.reasoning);assert.match(snapshot.body,/已停止/);
  await page.waitForTimeout(300);assert.equal(await page.locator('#bThread .b-msg.ai').last().evaluate(e=>e._reasoning),snapshot.reasoning,'no post-stop reasoning update');
  await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);assert.equal(await page.locator('#bThread .b-msg.ai').last().locator('.reasoning-text').textContent(),snapshot.reasoning);
  await page.locator('#bInput').fill('只讨论，不修改笔记。请用一句中文回答：整理笔记的目的是什么？');await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating,null,{timeout:120000});
  const answer=await page.locator('#bThread .b-msg.ai').last().getAttribute('data-message-body');assert.ok(answer&&!/失败|错误|返回为空/.test(answer));assert.deepEqual(errors,[]);
  const evidence={provider:cfg.base,model:cfg.model,stoppedReasoningChars:snapshot.reasoning.length,completedAnswer:answer,pageErrors:errors};fs.writeFileSync(path.join(tmp,'evidence.json'),JSON.stringify(evidence,null,2));await page.screenshot({path:path.join(tmp,'completed.png')});console.log('PASS real provider stop/reload/complete: '+tmp);
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
