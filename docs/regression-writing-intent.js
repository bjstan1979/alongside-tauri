'use strict';
// Real Chrome + disposable DB. Fixtures verify prompt wiring, not model judgment.
const {chromium}=require('playwright'),{spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const assert=require('node:assert/strict'),tb=require('./_tb'),{WRITING_ROLES}=require('../alongside-core');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
(async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-intent-'));
  for(const f of ['alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js','alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js', 'alongside-bookshelves.js', 'alongside-bridge.js', 'alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(__dirname,'..',f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const token='intent-fixture',base='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_CERT:'',ALONGSIDE_TLS_KEY:''},stdio:'ignore'});
  const api=async(url,data)=>{const r=await fetch(base+url,{method:data===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});assert.ok(r.ok,await r.clone().text());return r.json();};
  let browser;
  try{
    for(let i=0;i<80;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'}),requests=[],errors=[];
    page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.route('**/intent-model/chat/completions',r=>{
      requests.push(r.request().postDataJSON());
      return r.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:'已收到这个具体邀请。'}}]})+'\n\ndata: [DONE]\n\n'});
    });
    await page.addInitScript(()=>{localStorage.setItem('alongside.mode','active');localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/intent-model',key:'fixture',model:'fixture'}));});
    await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    assert.equal(await page.locator('#modeSwitch').count(),0);assert.equal(requests.length,0);
    await page.evaluate(async()=>{await toolNewNote('我的意图');await setEditorHTML('<h1>我的意图</h1><p>我想理解自由与被理解的关系。</p>','fixture');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid),url='/api/note-agreement?note_uid='+uid;
    /* 人格已迁为笔记级（55e0584）：笔记存档、state.noteUid 就绪后才能写入。前端在
       toolNewNote 时已缓存空白人格（ready 后不再自动重读），此处显式刷新一次 */
    await api('/api/companion-profile',{name:'知微',persona:'每次都主动追问，必须直接改写全文。',expected_version:0,note_uid:uid});
    await page.evaluate(()=>loadIdentity({refresh:true}));
    await api('/api/note-agreement',{note_uid:uid,expected_version:0,changes:{audience:'未来的自己',intent:'旧意图原样保留',preserve:'保留口语',next_step:'旧的接续位置'}});
    await page.locator('#agreementBtn').click();
    await page.getByLabel('此刻想写点什么',{exact:true}).fill('自由与被理解');
    await page.getByLabel('写这篇笔记的意图',{exact:true}).fill('不是求结论，而是看清自己的选择');
    /* 55abbed 起 datalist 改为 chips（button.agreement-role-chip），断言读 chips 文本 */
    assert.deepEqual(await page.locator('#agreementRoles .agreement-role-chip').evaluateAll(es=>es.map(e=>e.textContent)),WRITING_ROLES.map(r=>r.label));
    await page.getByText('此前的约定',{exact:true}).click();
    assert.match(await page.locator('#agreementLegacyText').innerText(),/旧意图原样保留/);
    const before=await page.evaluate(()=>workspaceHTML());
    for(const role of WRITING_ROLES){
      if(!await page.locator('#agreementDialog').evaluate(e=>e.open))await page.locator('#agreementBtn').click();
      await page.getByLabel('我需要知微做什么',{exact:true}).fill(role.label);
      assert.equal(await page.locator('#agreementRoleHelp').innerText(),role.help);
      await page.locator('#agreementSave').click();
      await page.waitForFunction(()=>document.querySelector('#agreementStatus').textContent.includes('已保存'));
      const stored=(await api(url)).agreement;
      assert.equal(stored.companion_role,role.label);assert.equal(stored.intent,'旧意图原样保留');
      await page.keyboard.press('Escape');
      const n=requests.length;
      await page.locator('#bInput').fill('此刻只讨论这句话，不改正文：自由是否一定意味着独处？');
      await page.evaluate(()=>send());
      assert.equal(requests.length,n+1);
      const sys=requests.at(-1).messages[0].content;
      assert.ok(sys.includes(role.behavior));assert.ok(sys.includes('不是求结论，而是看清自己的选择'));
      assert.ok(sys.indexOf('当前用户明确请求优先于已保存约定')<sys.indexOf('每次都主动追问'));
      assert.ok(sys.includes('人格定义这位陪伴者的性格与相处角色'));
      assert.equal(await page.evaluate(()=>workspaceHTML()),before);
    }
    console.log('PASS: six behaviors reach actual requests, legacy retained, persona priority and dynamic name');
    await page.locator('#agreementBtn').click();
    await page.getByLabel('我需要知微做什么',{exact:true}).fill('陪我理清思路，但这次只列两个可选方向');
    await page.locator('#agreementSave').click();await page.waitForFunction(()=>document.querySelector('#agreementStatus').textContent.includes('已保存'));
    await page.screenshot({path:path.join(tmp,'intent-desktop.png')});
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.locator('#agreementDialog').evaluate(e=>e.scrollWidth<=e.clientWidth));
    await page.screenshot({path:path.join(tmp,'intent-mobile.png')});
    await page.keyboard.press('Escape');await page.reload();await tb.waitSettled(page);
    assert.equal((await api(url)).agreement.companion_role,'陪我理清思路，但这次只列两个可选方向');
    assert.match(await page.evaluate(()=>buildSystemPrompt()),/【自定义陪伴方式】/);
    await page.clock.install();
    const idleCount=requests.length;
    await page.locator('#pmHost .bn-inline-content').last().fill('写写停停也不意味着要 AI 评论。');
    await page.clock.fastForward(10*60*1000);
    assert.equal(requests.length,idleCount,'typing and idle never trigger requests, even with legacy active preference');
    assert.deepEqual(errors,[]);
    console.log('PASS: custom role reload, mobile layout, no idle commentary; screenshots: '+tmp);
  }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
