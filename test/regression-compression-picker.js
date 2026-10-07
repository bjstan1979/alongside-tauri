'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
 const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-compression-picker-'));
 for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(js|css|html)$/.test(f)).concat(['vendor','bn-assets']))fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
 const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='picker-fixture';let child,browser;
 try{
 child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
 for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});const p=await browser.newPage({viewport:{width:1280,height:900}});await tb(p,token);
 let connected=true,fail=false,models=[{id:'gemini-fixture-low',name:'Gemini Fixture (Low)',thinking_efforts:['low','high']},{id:'gemini-fixture-high',name:'Gemini Fixture (High)',thinking_efforts:['low','high']}],forced=0;
 await p.route('**/api/antigravity/status',r=>r.fulfill({json:{connected,needsLogin:!connected}}));
 await p.route('**/api/antigravity/models*',r=>{if(r.request().url().includes('refresh=1'))forced++;return r.fulfill(fail?{status:503,json:{error:'暂时不可用'}}:{json:{models}});});
 await p.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(p);
 await p.evaluate(()=>saveModelConfig({provider:'openai',base:'https://example.invalid/v1',key:'synthetic',model:'chat-only',compression:{enabled:true,provider:'antigravity',model:'gemini-fixture',reasoning_effort:''}}));
 const open=async()=>{await p.locator('#settingsBtn').click();await p.locator('[data-settings-view="model"]').click();await p.locator('#cfgSummaryGoogleModel').waitFor({state:'visible'});};
 await open();await p.waitForFunction(()=>document.querySelector('#cfgSummaryGoogleStatus').textContent.includes('原压缩模型不在'));
 assert.equal(await p.locator('#cfgSummaryModel').isVisible(),false);assert.equal(await p.locator('#cfgModel').inputValue(),'chat-only');
 await p.locator('#cfgSave').click();assert.equal(await p.evaluate(()=>cfg().compression.model),'gemini-fixture');assert.ok(await p.locator('#settingsModel').isVisible());
 await p.locator('#cfgSummaryGoogleModel').selectOption('gemini-fixture-low');assert.equal(await p.locator('#cfgSummaryThinking option[value=medium]').isDisabled(),true);
 await p.locator('#cfgSummaryThinking').selectOption('low');await p.locator('#cfgSave').click();await p.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
 assert.equal(await p.evaluate(()=>cfg().compression.model),'gemini-fixture-low');assert.equal(await p.evaluate(()=>cfg().model),'chat-only');
 await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);await open();await p.waitForFunction(()=>document.querySelector('#cfgSummaryGoogleModel').value==='gemini-fixture-low');
 // Catalog drift: no silent replacement with the first model.
 models=models.slice(1);await p.locator('#cfgSummaryRefresh').click();await p.waitForFunction(()=>!document.querySelector('#cfgSummaryRefresh').disabled);assert.ok(forced>0);
 assert.ok(await p.locator('#cfgSummaryGoogleModel option:checked').isDisabled());await p.locator('#cfgSave').click();assert.equal(await p.evaluate(()=>cfg().compression.model),'gemini-fixture-low');
 await p.locator('#cfgSummaryGoogleModel').selectOption('gemini-fixture-high');
 fail=true;await p.locator('#cfgSummaryRefresh').click();await p.waitForFunction(()=>!document.querySelector('#cfgSummaryRefresh').disabled);await p.locator('#cfgSave').click();assert.equal(await p.evaluate(()=>cfg().compression.model),'gemini-fixture-low');
 fail=false;await p.locator('#cfgSummaryRefresh').click();await p.waitForFunction(()=>!document.querySelector('#cfgSummaryRefresh').disabled);
 await p.setViewportSize({width:390,height:844});await p.evaluate(()=>document.body.dataset.theme='night');await p.locator('#cfgSummaryGoogleModel').scrollIntoViewIfNeeded();await p.waitForFunction(()=>!document.querySelector('#toast').classList.contains('show'));await p.screenshot({path:path.join(tmp,'google-compression-mobile-night.png')});
 connected=false;await p.locator('#cfgSummaryRefresh').click();await p.waitForFunction(()=>!document.querySelector('#cfgSummaryRefresh').disabled);await p.locator('#cfgSave').click();assert.equal(await p.evaluate(()=>cfg().compression.model),'gemini-fixture-low');
 // API providers keep their manual model/credentials fields and remain independent.
 await p.locator('#cfgSummaryProvider').selectOption('openai');await p.locator('#cfgSummaryBase').fill('https://summary.invalid/v1');await p.locator('#cfgSummaryKey').fill('summary-synthetic');await p.locator('#cfgSummaryModel').fill('manual-summary');await p.locator('#cfgSave').click();await p.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);assert.equal(await p.evaluate(()=>cfg().compression.model),'manual-summary');assert.equal(await p.evaluate(()=>cfg().model),'chat-only');
 console.log('PASS OpenAI chat with OAuth compression catalog, invalid-ID guard, exact selection/persistence, effort choices, refresh/removal, network/login failure, API manual fallback; '+tmp);
 }finally{await browser?.close();if(child?.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}}
})().catch(e=>{console.error(e);process.exitCode=1;});
