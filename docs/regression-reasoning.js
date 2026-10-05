'use strict';
// Isolated real Chrome/SQLite and controlled model wire data. No personal notes.
const {chromium}=require('playwright'),{spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const assert=require('node:assert/strict'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r(s.address().port)));
(async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-reasoning-'));
 for(const f of ['alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js','alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js', 'alongside-bookshelves.js', 'alongside-bridge.js', 'alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(__dirname,'..',f),path.join(tmp,f),{recursive:true});
 const probe=http.createServer(),port=await listen(probe);await new Promise(r=>probe.close(r));
 const token='reasoning-fixture',base='http://127.0.0.1:'+port;
 const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_CERT:'',ALONGSIDE_TLS_KEY:''},stdio:'ignore'});
 let browser,pending,mode='live',requests=[];
 const chunk=(res,delta)=>res.write('data: '+JSON.stringify({choices:[{delta}]})+'\n\n');
 const end=res=>res.end('data: [DONE]\n\n');
 const mock=http.createServer((req,res)=>{
  const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'POST, OPTIONS'};
  if(req.method==='OPTIONS'){res.writeHead(204,cors);res.end();return;}
  req.setEncoding('utf8');
  let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{
   const body=JSON.parse(raw);requests.push(body);
   if(!body.stream){res.writeHead(200,{...cors,'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:'工具后的正式回复',reasoning_content:'续轮思考片段'},finish_reason:'stop'}]}));return;}
   res.writeHead(200,{...cors,'Content-Type':'text/event-stream'});
   if(mode==='live'){pending=res;chunk(res,{reasoning_content:'先看这个具体问题。\n<img src=x onerror=alert(1)>'});}
   else if(mode==='tags'){for(const content of ['<thi','nk>分段思','考</th','ink>正式','回复'])chunk(res,{content});end(res);}
   else if(mode==='tool'){chunk(res,{reasoning_content:'先读取正文。'});chunk(res,{tool_calls:[{index:0,id:'call-reason',type:'function',function:{name:'read_workspace',arguments:'{}'},extra_content:{google:{thought_signature:'OPAQUE-NOT-FOR-DISPLAY'}}}]});end(res);}
   else if(mode==='cap'){chunk(res,{reasoning:'长'.repeat(65000)});chunk(res,{content:'长度保护'});end(res);}
   else {chunk(res,{content:'没有思考片段的正式回复'});end(res);}
  });
 });
 const modelPort=await listen(mock);
 try{
  for(let i=0;i<80;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await tb(page,token);await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
  await page.addInitScript(c=>localStorage.setItem('alongside.cfg',JSON.stringify(c)),{base:'http://127.0.0.1:'+modelPort,key:'fixture',model:'fixture'});
  await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);
  const ask=async()=>{await page.locator('#bInput').fill('讨论一个合成问题');await page.locator('#bSend').click();};
  const idle=()=>page.waitForFunction(()=>!state.generating),last=()=>page.locator('#bThread .b-msg.ai').last();
  await ask();await last().locator('.chat-reasoning').waitFor();
  assert.equal(await last().locator('details').getAttribute('open'),null);
  await last().locator('summary').click();assert.equal(await last().locator('details').evaluate(e=>e.open),true);
  assert.equal(await last().locator('img,script').count(),0);
  chunk(pending,{reasoning_content:'\n再看另一个关联。'});
  await page.waitForFunction(()=>document.querySelector('.reasoning-text')?.textContent.includes('另一个关联'));
  assert.equal(await last().locator('details').evaluate(e=>e.open),true,'live updates preserve expansion');
  await last().locator('summary').click();assert.equal(await last().locator('details').evaluate(e=>e.open),false);
  chunk(pending,{content:'**正式回答**，可加入笔记。'});end(pending);pending=null;await idle();
  assert.equal(await last().locator('.chat-markdown strong').innerText(),'正式回答');
  await last().locator('summary').click();await page.screenshot({path:path.join(tmp,'reasoning-desktop.png')});
  await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="theme"]').click();await page.locator('#themeGrid [data-theme-set="night"]').click();await page.locator('#settingsBtn').click();
  await page.screenshot({path:path.join(tmp,'reasoning-night.png')});
  await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="theme"]').click();await page.locator('#themeGrid [data-theme-set="paper"]').click();await page.locator('#settingsBtn').click();
  await last().getByRole('button',{name:'加入笔记',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.reply-append button[aria-label="已加入，查看原文"]'));
  assert.ok(!(await page.evaluate(()=>noteToMarkdown())).includes('具体问题'));
  await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
  assert.equal(await last().locator('details').evaluate(e=>e.open),false);
  assert.ok((await last().locator('.reasoning-text').textContent()).includes('另一个关联'));
  await page.setViewportSize({width:390,height:844});await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
  await last().locator('summary').click();await page.screenshot({path:path.join(tmp,'reasoning-mobile.png')});
  assert.ok(await page.locator('#bubble').evaluate(e=>e.getBoundingClientRect().right<=innerWidth));
  assert.ok(await last().evaluate(e=>e.scrollWidth<=e.clientWidth));
  await page.setViewportSize({width:1440,height:960});await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
  const history=await page.evaluate(async()=>JSON.stringify(await fetchHistory()));assert.ok(!history.includes('具体问题'));
  console.log('PASS: live toggle, inert text, desktop/mobile, persistence and answer-only collection/context');
  mode='tags';await ask();await idle();assert.equal(await last().locator('.reasoning-text').textContent(),'分段思考');assert.equal(await last().getAttribute('data-message-body'),'正式回复');
  mode='plain';await ask();await idle();assert.equal(await last().locator('details').count(),0);
  mode='tool';await ask();await idle();assert.equal(await last().locator('.reasoning-text').textContent(),'续轮思考片段');assert.ok(!(await page.locator('#bThread').innerText()).includes('OPAQUE-NOT-FOR-DISPLAY'));
  await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
  assert.equal(await page.locator('.reasoning-text').filter({hasText:'先读取正文。'}).count(),1);assert.equal(await last().locator('.reasoning-text').textContent(),'续轮思考片段');
  mode='cap';await ask();await idle();assert.equal(await last().evaluate(e=>e._reasoning.length),64000);
  mode='live';await ask();await last().locator('.reasoning-text').filter({hasText:'具体问题'}).waitFor({state:'attached'});await page.locator('#bSend').click();await idle();pending?.end();pending=null;
  assert.match(await last().locator('.chat-markdown').innerText(),/已停止/);assert.ok((await last().locator('.reasoning-text').textContent()).includes('具体问题'));
  await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);assert.ok((await last().locator('.reasoning-text').textContent()).includes('具体问题'));
  mode='tags';await page.locator('#refreshBtn').click();await idle();
  assert.equal(await last().locator('.reasoning-text').textContent(),'分段思考');assert.equal(await last().getAttribute('data-message-body'),'正式回复');
  await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);assert.equal(await last().locator('.reasoning-text').textContent(),'分段思考');
  assert.deepEqual(errors,[]);console.log('PASS: split tags, no-thought model, signed tool continuation, size cap, stop/reload; '+tmp);
 }finally{pending?.end();if(browser)await browser.close();child.kill();await new Promise(r=>mock.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
