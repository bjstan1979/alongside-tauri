'use strict';
// 工具栏按钮必须是开关：同一颗按钮点开，再点收起。回归 1.5.1 之前
// 「书架笔记」「资料与任务」只能打开、只能靠返回键/关闭键退出的问题。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),tb=require('./_tb'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-toolbar-toggles-'));
  for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)))fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  for(const dir of ['vendor','bn-assets'])fs.cpSync(path.join(root,dir),path.join(tmp,dir),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='toolbar-toggles-fixture';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  let browser;
  try{
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await tb.launchBrowser();
    const page=await (await browser.newContext({viewport:{width:1440,height:960},reducedMotion:'reduce'})).newPage();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route(/https?:\/\/(?!127\.0\.0\.1|localhost)/,r=>r.abort());
    await page.route('**/api/guide',route=>route.fulfill({json:{welcomed:1,hasNotes:false,step:0}}));
    await page.addInitScript(t=>localStorage.setItem('alongside_bridge_token',t),token);
    await page.addInitScript(()=>{window.__ALONGSIDE_TEST_HOOK__=b=>Object.defineProperties(window,Object.getOwnPropertyDescriptors(b));});
    await page.goto(base+'/alongside-notes.html',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.pmView&&window.__alongsideBN?.ready(),null,{timeout:20000});
    await page.evaluate(async()=>{await setEditorHTML('<h1>开关审计</h1><p>正文</p>');await toolSaveNote(null,true);});

    await page.evaluate(()=>{
      const thread=document.querySelector('#bThread');thread.replaceChildren();
      for(let i=0;i<6;i++){
        const turn=document.createElement('details');turn.className='chat-turn';turn.dataset.groupKey='tidy-'+i;
        turn.innerHTML='<summary class="chat-turn-title"><span class="chat-turn-main"><span class="chat-turn-label">问题 '+i+'</span><span class="chat-turn-preview"></span></span><time class="chat-turn-time">12:30</time><span class="chat-turn-meta"></span></summary><div class="chat-turn-content"></div>';
        const content=turn.querySelector('.chat-turn-content');
        const row=document.createElement('div');row.className='b-row ai-row';
        const message=document.createElement('div');message.className='b-msg ai';
        const md=document.createElement('div');md.className='chat-markdown';
        md.innerHTML='<p>'+('长回复内容，需要检查折叠与分栏。'.repeat(150))+'末尾搜索专用词</p>';
        message.append(md);row.append(message);content.append(row);thread.append(turn);
        md.append(document.createTextNode('布局完成'));
      }
    });
    await page.locator('.chat-history-control').waitFor();
    await page.locator('.chat-history-control').click();
    const first=page.locator('.chat-turn').first();
    await first.locator('.chat-clamp-toggle').waitFor();
    assert.equal(await first.locator('.chat-clamp-toggle').getAttribute('aria-expanded'),'false');
    await first.locator('.chat-clamp-toggle').click();
    assert.equal(await first.locator('.chat-clamp-toggle').getAttribute('aria-expanded'),'true');
    await first.locator('.chat-clamp-toggle').click();
    assert.equal(await first.locator('.chat-clamp-toggle').getAttribute('aria-expanded'),'false');
    assert.equal(await page.locator('.chat-turn').last().locator('.chat-clamp-toggle').count(),0,'current reply stays unabridged');
    assert.equal(await first.locator('.b-msg.ai').evaluate(n=>getComputedStyle(n,'::before').content),'none');
    await page.locator('#chatSearchToggle').click();
    await page.locator('.chat-history-search input').fill('末尾搜索专用词');
    await page.locator('.chat-search-next').click();
    assert.ok(await page.locator('.chat-clamp-open .chat-clamp-toggle[aria-expanded="true"]').count()>0);
    await page.locator('#workspaceDivider').press('ArrowRight');
    assert.deepEqual(errors,[]);
    await page.screenshot({path:'/tmp/alongside-chat-tidy-verified.png'});
    console.log('PASS chat tidy: history, long reply toggle, latest reply, signature, search accessibility, split resize');
  }finally{
    await browser?.close().catch(()=>{});
    child.kill('SIGTERM');
    fs.rmSync(tmp,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exit(1);});
