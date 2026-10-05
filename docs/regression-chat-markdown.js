'use strict';
// Real browser, isolated database, deterministic SSE; no personal data/model calls.
const {chromium}=require('playwright');
const {spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const assert=require('node:assert/strict'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r(s.address().port)));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const markdown='# 一起读这一段\n\n**留住重点**，也给*疑问*一点空间。~~旧想法~~\n下一行仍然保留。读**《书》**后，这是**“重点”**。\n\n> 阅读不是赶路。\n\n1. 看见细节\n   - 回到原文\n2. 留下自己的理解\n\n- [x] 已读\n- [ ] 待讨论\n\n| 线索 | 理解 |\n| --- | --- |\n| 人物 | 细微的转变 |\n\n```js\nconst title = "<红楼梦>";\n'+ 'const long = "'+ '中文 long '.repeat(25)+'";\n```\n\n[资料](https://example.com/book)';
(async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-chat-markdown-'));
  for(const f of ['alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js','alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js', 'alongside-bookshelves.js', 'alongside-bridge.js', 'alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])
    fs.cpSync(path.join(__dirname,'..',f),path.join(tmp,f),{recursive:true});
  const probe=http.createServer(),port=await listen(probe);await new Promise(r=>probe.close(r));
  const token='markdown-isolated-test',base='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
  let browser,pending,mode='complete',requests=[];
  const chunk=(res,text)=>res.write('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\n');
  const mock=http.createServer((req,res)=>{
    const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'POST, OPTIONS'};
    if(req.method==='OPTIONS'){res.writeHead(204,cors);res.end();return;}
    req.setEncoding('utf8'); // Preserve Chinese characters split across TCP chunks.
    let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{
      requests.push(JSON.parse(raw));res.writeHead(200,{...cors,'Content-Type':'text/event-stream'});
      if(mode==='complete'){chunk(res,markdown);res.end('data: [DONE]\n\n');}
      else {pending=res;chunk(res,'## 流式标题\n\n**正在读**\n\n```js\nconst unfinished = 1;');}
    });
  });
  const mockPort=await listen(mock);
  const check=(name,ok)=>{assert.ok(ok,name);console.log('PASS: '+name);};
  try{
    for(let i=0;i<100;i++){if(await fetch(base+'/alongside-notes.html').then(r=>r.ok).catch(()=>false))break;await delay(100);}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[],remoteImages=[];
    page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000);
    await page.route('https://tracking.invalid/**',r=>{remoteImages.push(r.request().url());return r.abort();});
    await tb(page,token);
    await page.addInitScript(c=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify(c));},{base:'http://127.0.0.1:'+mockPort,key:'fixture',model:'markdown'});
    await page.goto(base+'/alongside-notes.html',{waitUntil:'commit'});await tb.waitSettled(page);
    const ask=async text=>{await page.locator('#bInput').fill(text);await page.locator('#bSend').click();};
    const idle=()=>page.waitForFunction(()=>!state.generating);
    const last=()=>page.locator('#bThread .b-msg.ai').last();
    await ask('**一起读**这本书');await idle();
    check('user and assistant Markdown render through normal send',await page.locator('.b-msg.user strong').last().innerText()==='一起读' && await last().locator('h1').innerText()==='一起读这一段');
    check('CJK punctuation beside emphasis still renders bold',await last().locator('strong').filter({hasText:'《书》'}).count()===1 && await last().locator('strong').filter({hasText:'“重点”'}).count()===1 && !(await last().innerText()).includes('**'));
    check('lists, tables, read-only tasks, quotes and literal code',await last().locator('ol li').count()===3 && await last().locator('table td').count()===2 && await last().locator('input:disabled').count()===2 && await last().locator('blockquote').count()===1 && (await last().locator('pre').innerText()).includes('<红楼梦>'));
    check('raw Markdown remains independent of displayed text',await last().getAttribute('data-message-body')===markdown && !(await last().innerText()).includes('**留住重点**'));
    await last().getByRole('button',{name:'加入笔记',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#pmHost').textContent.includes('留住重点'));
    check('collecting a rendered reply preserves formatted editor blocks',await page.locator('#pmHost strong').filter({hasText:'留住重点'}).count()>0 && await page.locator('#pmHost table').count()>0);
    await page.waitForFunction(()=>document.querySelector('.reply-append button[aria-label="已加入，查看原文"]'));
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    check('history restores Markdown and collection button',await last().locator('h1').innerText()==='一起读这一段' && await last().locator('.reply-append button').count()===1 && await last().getAttribute('data-message-body')===markdown);
    mode='stream';await ask('流式继续');
    await last().locator('h2').waitFor();
    check('partial streamed response renders before completion',await last().locator('strong').innerText()==='正在读' && await last().locator('.reply-append').count()===0);
    chunk(pending,'\n```\n\n**完成了**');pending.end('data: [DONE]\n\n');await idle();
    check('final flush preserves complete text and action once',await last().locator('strong').last().innerText()==='完成了' && await last().locator('.reply-append').count()===1);
    const beforeStop=await page.locator('#bThread .b-msg.ai').count();
    await ask('中途停止');
    await page.waitForFunction(n=>document.querySelectorAll('#bThread .b-msg.ai').length>n,beforeStop);
    await last().locator('h2').waitFor();await page.locator('#bSend').click();await idle();
    check('stop retains formatted partial and notice outside unfinished fence',await last().locator('.chat-stopped').innerText()==='已停止' && !(await last().locator('pre').innerText()).includes('已停止'));
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    check('stopped reply also restores correctly',await last().locator('.chat-stopped').innerText()==='已停止' && await last().locator('h2').count()===1);
    mode='complete';await ask('再读一次');await idle();
    check('model context still uses raw Markdown',requests.at(-1).messages.some(m=>m.role==='assistant' && m.content===markdown));
    await page.evaluate(()=>addAIMsg({body:'<img src=x onerror="window.chatXSS=1">\n\n<script>window.chatXSS=1</script>\n\n[坏链接](javascript:alert(1))\n\n![不自动加载](https://tracking.invalid/pixel)',skipLog:true}));
    check('HTML inert and remote images never fetched',await last().locator('img,script,a[href^="javascript:"]').count()===0 && await page.evaluate(()=>!window.chatXSS) && remoteImages.length===0);
    await page.evaluate(body=>addAIMsg({body,skipLog:true,meta:{kind:'response',sources:[{id:'ref-00000000-0000-4000-8000-000000000001',title:'一本书',chapter:0,block:1,text:'书中一段'}]}}),markdown);
    check('source citations and collection remain outside rich text',await last().locator('.reference-source').count()===1 && await last().locator('.chat-markdown .reference-source,.chat-markdown .reply-append').count()===0);
    await last().evaluate(e=>Promise.all(e.getAnimations().map(a=>a.finished)));
    // Increase height through the existing keyboard resize control, not CSS overrides.
    for(let i=0;i<20;i++)await page.locator('#resizeH').press('ArrowDown');
    for(const theme of ['paper','night']){
      await page.evaluate(t=>document.body.dataset.theme=t,theme);
      await last().evaluate(e=>{const t=document.querySelector('#bThread');t.scrollTop+=e.getBoundingClientRect().top-t.getBoundingClientRect().top-14;});
      await page.screenshot({path:path.join(tmp,'markdown-'+theme+'.png')});
    }
    await page.setViewportSize({width:390,height:844});
    // Floating position is clamped on startup, as on an actual mobile visit.
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(()=>document.body.dataset.theme='night');
    await page.locator('#bubble').evaluate(e=>Promise.all(e.getAnimations().map(a=>a.finished)));
    await last().evaluate(e=>{const t=document.querySelector('#bThread');t.scrollTop+=e.getBoundingClientRect().top-t.getBoundingClientRect().top-14;});
    check('code scrolls inside visible mobile bubble, no thread overflow',await last().locator('pre').evaluate(e=>e.scrollWidth>e.clientWidth) && await page.locator('#bThread').evaluate(e=>e.scrollWidth<=e.clientWidth+1) && await page.locator('#bubble').evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth;}));
    await page.screenshot({path:path.join(tmp,'markdown-mobile.png')});
    check('no browser errors',errors.length===0);console.log('Screenshots: '+tmp);
  }catch(e){
    console.error('Regression artifacts: '+tmp);fs.writeFileSync(path.join(tmp,'synthetic-requests.json'),JSON.stringify(requests,null,2));throw e;
  }finally{
    if(browser)await browser.close();child.kill();mock.closeAllConnections();await new Promise(r=>mock.close(r));
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
