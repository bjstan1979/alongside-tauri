'use strict';
const {chromium}=require('playwright'),{spawn}=require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<150;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('test condition timed out');}
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-antigravity-browser-'));
  for(const f of ['alongside-antigravity.js', 'alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js','alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js', 'alongside-bookshelves.js', 'alongside-bridge.js', 'alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  fs.copyFileSync(path.join(__dirname,'antigravity-fixture.cjs'),path.join(tmp,'fixture.cjs'));
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='google-isolated-bridge';
  const child=spawn(process.execPath,['--require',path.join(tmp,'fixture.cjs'),path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  let logs='',browser;child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
  const api=async(name,body,auth=token)=>{const r=await fetch(base+'/api/'+name,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  try{
    await until(()=>fetch(base+'/alongside-notes.html').then(r=>r.ok).catch(()=>false));
    assert.equal((await api('antigravity/status',undefined,'wrong')).status,401);
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    await page.goto(base+'/alongside-notes.html',{waitUntil:'commit'});await tb.waitSettled(page);
    const settings=async()=>{await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});};
    await settings();await page.locator('#cfgBase').fill('https://api.example.test/v1');await page.locator('#cfgKey').fill('old-api-key');await page.locator('#cfgModel').fill('old-model');
    await page.locator('#cfgProvider').selectOption('antigravity');await page.locator('#agLogin').click();
    await page.waitForFunction(()=>document.querySelector('#agAuthLink').hasAttribute('href'));
    const link=new URL(await page.locator('#agAuthLink').getAttribute('href'));
    assert.equal(link.hostname,'accounts.google.com');assert.equal(link.searchParams.get('code_challenge_method'),'S256');
    const other=(await api('users',{name:'google-other'})).data.token;
    const callback='http://localhost:51121/oauth-callback?state='+link.searchParams.get('state')+'&code=fixture-code';
    assert.equal((await api('antigravity/complete',{callback},other)).status,400);
    await page.locator('#agCallback').fill(callback);await page.locator('#agComplete').click();
    await page.waitForFunction(()=>document.querySelector('#agModel').options.length===2);
    assert.ok((await page.locator('#agStatus').innerText()).includes('已连接 Google'));
    assert.equal(await page.locator('#agCallback').inputValue(),'');
    await page.locator('#agModel').selectOption('gemini-test');assert.equal(await page.locator('#cfgThinking').inputValue(),'');
    await page.locator('#cfgThinking').selectOption('high');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    const config=await page.evaluate(()=>cfg());assert.equal(config.provider,'antigravity');assert.equal(config.openaiModel,'old-model');assert.equal(config.key,'old-api-key');
    await page.evaluate(()=>{
      const original=document.createElement;
      document.createElement=function(...args){document.createElement=original;throw new Error('fixture beautify UI failure');};
      document.querySelector('#beautifyBtn').click();
    });
    await page.waitForFunction(()=>!state.generating&&!bSend.disabled&&state.activeTurn===null&&state.activeRequest===null);
    assert.equal(await page.locator('#bSend').getAttribute('aria-label'),'发送','beautify exception always releases generation state');
    // 设置面板保存后按设计保持打开（见 regression-protection.js 的同款处理）；它是右上角同宽的 z-index 更高面板，
    // 会几何覆盖聊天气泡输入区，必须显式关闭后才能点到 #bInput。
    await page.locator('#settingsBtn').click();
    await page.locator('#bInput').click();
    const idle=()=>page.waitForFunction(()=>!state.generating&&!bSend.disabled);
    const ask=async text=>{await page.locator('#bInput').fill(text);await page.locator('#bSend').click();};
    await ask('读取笔记并回复');await idle();
    assert.ok((await page.locator('#bThread').innerText()).includes('Gemini 工具续接成功'));
    assert.equal(await page.locator('.reasoning-text').filter({hasText:'Google 返回的思考摘要'}).count(),1);
    assert.equal(await page.locator('.reasoning-text').filter({hasText:'Google 返回的续轮思考摘要'}).count(),1);
    assert.ok(await page.locator('.chat-reasoning').evaluateAll(es=>es.every(e=>!e.open)));
    const hist=await page.evaluate(()=>fetchHistory());assert.ok(JSON.stringify(hist).includes('fixture-thought-signature'));
    assert.ok(!JSON.stringify(hist).includes('思考摘要'));
    const nativeRequests=fs.readFileSync(path.join(tmp,'fixture-requests.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(nativeRequests.length>=2);assert.ok(nativeRequests.every(r=>r.request.generationConfig.thinkingConfig.thinkingBudget===-1));
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.equal(await page.evaluate(()=>cfg().provider),'antigravity');
    assert.equal(await page.evaluate(()=>cfg().reasoning_effort),'high');
    await ask('再次回复');await idle();assert.ok((await page.locator('#bThread .b-msg.ai').last().innerText()).includes('Gemini 工具续接成功'));
    await ask('quota-test');await idle();assert.ok((await page.locator('#bThread').innerText()).includes('额度不足'));assert.equal(await page.locator('#tokModal').count(),0);
    await ask('truncated-test');await idle();assert.ok((await page.locator('#bThread').innerText()).includes('提前结束'));
    await ask('safety-test');await idle();assert.ok((await page.locator('#bThread').innerText()).includes('隔离'));
    await ask('继续普通讨论');await idle();assert.ok((await page.locator('#bThread .b-msg.ai').last().innerText()).includes('Gemini 工具续接成功'));
    const afterSafety=JSON.parse(fs.readFileSync(path.join(tmp,'fixture-requests.jsonl'),'utf8').trim().split('\n').at(-1));assert.ok(!JSON.stringify(afterSafety.request.contents).includes('safety-test'));
    await ask('stop-test');await page.waitForFunction(()=>document.querySelector('#bThread').textContent.includes('等待停止测试'));
    await page.locator('#bSend').click();await idle();await until(()=>fs.existsSync(path.join(tmp,'fixture-aborted')));
    // Actual image bridge, OAuth adapter, filesystem and editor; no CLI involved.
    assert.equal((await api('image',{prompt:'x'},other)).status,409);
    assert.equal((await api('image',{prompt:'x',aspect_ratio:'bad'})).status,400);
    assert.equal((await api('image',{prompt:'quota-test'})).status,429);
    await page.evaluate(async()=>{await setEditorHTML('<h1>图片测试</h1><p>图片锚点</p>','image fixture');await toolSaveNote(null,true);});
    const callImage=prompt=>page.evaluate(async prompt=>executeToolCall({id:'image-call',function:{name:'insert_image',arguments:JSON.stringify({anchor_text:'图片锚点',prompt,aspect_ratio:'16:9'})}}),prompt);
    const imagePrompt='生成一张插画：暖白色背景，低饱和色彩，细腻的光影和安静的阅读氛围。此段仅作为生图输入，不应出现在笔记正文或图片说明中。';
    const result=await callImage(imagePrompt);assert.equal(result.ok,true);
    const imageUrl=await page.evaluate(()=>window.__alongsideBN.getDocument().find(b=>b.type==='image').props.url);
    assert.match(imageUrl,/^\/images\/img-.*\.png$/);assert.equal((await fetch(base+imageUrl)).status,401);
    await page.waitForFunction(()=>[...document.querySelectorAll('#pmHost img')].some(i=>i.complete&&i.naturalWidth>0));
    const assertNoPrompt=async()=>{
      const image=await page.evaluate(url=>window.__alongsideBN.getDocument().find(b=>b.type==='image'&&b.props.url===url),imageUrl);
      assert.equal(image.props.caption,'');
      assert.ok(!(await page.locator('#pmHost').innerText()).includes(imagePrompt));
      assert.ok(!(await page.evaluate(()=>noteToMarkdown())).includes(imagePrompt));
      assert.ok(!(await page.evaluate(()=>buildPrettyExportHTML().html)).includes(imagePrompt));
    };
    await assertNoPrompt();
    await page.screenshot({path:path.join(tmp,'image-without-prompt.png'),fullPage:true});
    await page.evaluate(()=>toolSaveNote(null,true));await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    assert.ok(await page.evaluate(url=>window.__alongsideBN.getDocument().some(b=>b.type==='image'&&b.props.url===url),imageUrl));
    await assertNoPrompt();
    // Captions deliberately added by the writer still survive saving/reloading.
    await page.evaluate(url=>{
      const editor=window.__alongsideBN._editor;
      editor.updateBlock(editor.document.find(b=>b.type==='image'&&b.props.url===url),{props:{caption:'读者自己填写的简短图注'}});
    },imageUrl);
    await page.evaluate(()=>toolSaveNote(null,true));await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    assert.equal(await page.evaluate(url=>window.__alongsideBN.getDocument().find(b=>b.type==='image'&&b.props.url===url).props.caption,imageUrl),'读者自己填写的简短图注');
    const countImages=()=>page.evaluate(()=>window.__alongsideBN.getDocument().filter(b=>b.type==='image').length);
    const beforeCount=await countImages();
    await page.evaluate(()=>{beginGenerating();window.pendingImage=TOOL_REGISTRY.insert_image.run({anchor_text:'图片锚点',prompt:'image-wait-stop'});});
    await until(()=>fs.readFileSync(path.join(tmp,'fixture-requests.jsonl'),'utf8').includes('image-wait-stop'));
    await page.locator('#bSend').click();const stopped=await page.evaluate(async()=>{const r=await pendingImage;finishGenerating();return r;});
    assert.equal(stopped.ok,false);assert.equal(await countImages(),beforeCount);await until(()=>fs.existsSync(path.join(tmp,'fixture-image-aborted')));
    await page.evaluate(()=>{window.lateImage=TOOL_REGISTRY.insert_image.run({anchor_text:'图片锚点',prompt:'image-wait-switch'});});
    await until(()=>fs.readFileSync(path.join(tmp,'fixture-requests.jsonl'),'utf8').includes('image-wait-switch'));
    await page.evaluate(()=>state.workspaceGeneration++);
    const stale=await page.evaluate(()=>lateImage);assert.equal(stale.ok,false);assert.ok(stale.error.includes('工作区已切换'));assert.equal(await countImages(),beforeCount);
    const imageBodies=fs.readFileSync(path.join(tmp,'fixture-requests.jsonl'),'utf8').trim().split('\n').map(JSON.parse).filter(r=>r.model.includes('image'));
    assert.ok(imageBodies.length>=3);assert.ok(imageBodies.every(r=>r.model==='gemini-3.1-flash-image'));
    assert.ok(imageBodies.some(r=>r.request.contents.some(c=>c.parts.some(p=>p.text===imagePrompt))),'full prompt still reaches the image model');
    console.log('PASS: image prompt is model input only, absent from captions/exports/reload; writer captions remain supported');
    console.log('PASS: Gemini image generation, exact model/ratio, OAuth isolation, disk-backed insertion/reload, stop and stale-workspace fence');
    const compatibleRequests=[];
    await page.route('https://api.example.test/v1/chat/completions',async route=>{
      compatibleRequests.push(JSON.parse(route.request().postData()));
      await route.fulfill({status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify({choices:[{message:{content:'effort fixture'},finish_reason:'stop'}]})});
    });
    await page.evaluate(async()=>{
      const original=cfg();
      try{for(const reasoning_effort of ['', 'low','medium','high']){
        await saveModelConfig({...original,provider:'openai',model:'old-model',reasoning_effort});
        await callRealAPI('思考参数测试',null,null,{noTools:true});
      }}finally{await saveModelConfig(original);}
    });
    assert.equal(compatibleRequests.length,4);assert.ok(!('reasoning_effort' in compatibleRequests[0]));
    assert.deepEqual(compatibleRequests.slice(1).map(r=>r.reasoning_effort),['low','medium','high']);
    await settings();assert.equal(await page.locator('#cfgThinking').inputValue(),'high');
    await page.locator('#cfgProvider').selectOption('openai');assert.equal(await page.locator('#cfgModel').inputValue(),'old-model');
    await page.locator('#cfgProvider').selectOption('antigravity');await page.waitForFunction(()=>document.querySelector('#agStatus').textContent.includes('已连接'));
    await page.screenshot({path:path.join(tmp,'google-settings-desktop.png')});
    await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'google-settings-mobile.png')});
    assert.ok(await page.locator('#agLogin').isVisible());
    await page.locator('#cfgThinking').selectOption('');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    assert.deepEqual(await page.evaluate(()=>modelThinkingParams(cfg())),{});
    await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});
    await page.waitForFunction(()=>document.querySelector('#agStatus').textContent.includes('已连接'));
    console.log('PASS: thinking effort UI persistence, native tool continuation budgets, compatible request parameters and default omission');
    assert.equal((await api('antigravity/status',undefined,other)).data.connected,false);
    for(const url of ['/.alongside-antigravity.json','/alongside-antigravity.js'])assert.equal((await fetch(base+url)).status,404);
    assert.ok(!JSON.stringify(await page.evaluate(()=>({...localStorage}))).includes('DO-NOT-LEAK'));
    assert.ok(!logs.includes('DO-NOT-LEAK'));
    await page.locator('#agLogout').click();await page.waitForFunction(()=>document.querySelector('#agStatus').textContent==='尚未连接 Google。');
    assert.equal((await api('antigravity/chat/completions',{model:'gemini-test',messages:[{role:'user',content:'hi'}]})).status,409);
    assert.equal((await api('image',{prompt:'after logout'})).status,409);
    assert.deepEqual(errors,[]);
    console.log('PASS: Google OAuth UI, account isolation, native tool continuation/history, quota/error/stop, provider switching, credentials boundary');
    console.log('Artifacts: '+tmp);
  }catch(err){console.error(logs);throw err;}
  finally{await browser?.close();child.kill('SIGTERM');await new Promise(r=>child.exitCode!==null?r():child.once('exit',r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
