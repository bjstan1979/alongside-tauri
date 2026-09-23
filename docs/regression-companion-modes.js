"use strict";
// Real Chrome + disposable bridge/database; model responses are controlled fixtures.
const {chromium}=require("playwright"),{spawn}=require("node:child_process");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net");
const assert=require("node:assert/strict"),tb=require("./_tb");
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY="1";
(async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"alongside-modes-"));
  for(const f of ["alongside-antigravity.js", 'alongside-references.js','alongside-tasks.js','alongside-task-schedule.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js',"alongside-core.js","alongside-bridge.js","alongside-notes.html","alongside-host.js","alongside-host.css","alongside-pm.js","alongside-pm.css","alongside-md.js","bn-assets","vendor"])
    fs.cpSync(path.join(__dirname,"..",f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const token="modes-fixture",base="http://127.0.0.1:"+port;
  const child=spawn(process.execPath,[path.join(tmp,"alongside-bridge.js"),String(port)],{env:{...process.env,ALONGSIDE_HOST:"127.0.0.1",ALONGSIDE_TOKEN:token},stdio:"ignore"});
  let browser,count=0;
  const check=(name,ok)=>{assert.ok(ok,name);count++;console.log("PASS: "+name);};
  try{
    for(let i=0;i<80;i++){if(await fetch(base+"/alongside-notes.html").then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:"/usr/bin/google-chrome",headless:true});
    const page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:"reduce"}),errors=[],requests=[];
    page.on("pageerror",e=>errors.push(e.message));await tb(page,token);
    let reply={observation:"我读到那盏灯还亮着，让告别多了一点未完的意味。",quote:"窗边的那盏灯还亮着"}, extra={}, hold=null;
    await page.route("**/modes-model/chat/completions",async route=>{
      requests.push(route.request().postDataJSON());
      if(hold) await hold;
      if(route.request().postDataJSON().stream){
        await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:'这是一条对明确邀请的回应。'}}]})+'\n\ndata: [DONE]\n\n'});return;
      }
      await route.fulfill({json:{choices:[{finish_reason:"stop",message:{content:JSON.stringify(reply),...extra}}]}}).catch(()=>{});
    });
    await page.addInitScript(()=>{
      localStorage.setItem("alongside.mode","companion");
      localStorage.setItem("alongside.persona","像一位耐心的文学编辑，语气坦诚。");
      localStorage.setItem("alongside.cfg",JSON.stringify({base:location.origin+"/modes-model",key:"fixture",model:"fixture"}));
    });
    await page.goto(base+"/alongside-notes.html",{waitUntil:"commit"});await tb.waitSettled(page);
    check("opening page does not request a greeting",requests.length===0);
    const mode=async m=>page.evaluate(m=>{state.mode=m;syncModeUI();resetProactiveContext();},m);
    const fresh=async()=>page.evaluate(async()=>{
      await setEditorHTML("<h1>灯下的告别</h1><p>他走到窗边。</p>","测试初始化");
      storeProactiveRecord({});resetProactiveContext();
      const v=pmView;v.focus();v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.atEnd(v.state.doc)));
    });
    const writing="窗边的那盏灯还亮着，他想起去年冬天也是这样的夜晚，门外传来脚步声，但没有人敲门。".repeat(5);
    const type=async(text=writing)=>{await page.keyboard.insertText(text);await page.waitForFunction(()=>proactive.dirty);};
    // Age real event timestamps instead of waiting minutes for production cooldowns.
    const run=async()=>page.evaluate(async()=>{clearTimeout(proactive.timer);proactive.lastEdit=0;await runProactive();});
    await fresh();await mode("quiet");await type();await run();
    check("quiet never proactively requests",requests.length===0);
    await fresh();await mode("companion");await type("短短一句。");await run();
    check("small edits do not trigger",requests.length===0);
    await type();
    check("trusted writing schedules observation",await page.evaluate(()=>proactive.timer!==null));
    await page.evaluate(()=>runProactive());
    check("idle deadline is enforced",requests.length===0);
    const before=await page.evaluate(()=>{window.testWritingFocus=document.activeElement;return {md:noteToMarkdown()};});
    await run();
    check("companion leaves one observation",requests.length===1 && await page.locator('[data-proactive-key]').count()===1);
    check("request is tool-free and read-only",!requests[0].tools && !requests[0].tool_choice && requests[0].messages[0].content.includes("后台只读观察"));
    check("persona retained alongside mode rules",requests[0].messages[0].content.includes("耐心的文学编辑") && requests[0].messages[0].content.includes("不提问、不布置任务"));
    check("observation neither edits note nor steals focus",await page.evaluate(md=>noteToMarkdown()===md && document.activeElement===window.testWritingFocus,before.md));
    check("observation has only icon collection control",await page.locator('[data-proactive-key] .reply-append button').innerText()==="");
    await type();await run();check("unanswered observation prevents another request",requests.length===1);
    await page.evaluate(()=>logExchange("assistant",{text:"测试历史保存屏障",meta:{kind:"response"}}));
    await page.reload({waitUntil:"commit"});await tb.waitSettled(page);
    check("pending observation persists after reload",await page.evaluate(()=>proactiveRecord().pending===true));
    check("restored observation can still be collected",await page.locator('[data-proactive-key] .reply-append button').count()===1);
    await page.locator('[data-proactive-key] .reply-append button').click();
    await page.waitForFunction(()=>!proactiveRecord().pending);
    check("explicit collection acknowledges observation",(await page.evaluate(()=>noteToMarkdown())).includes(reply.observation));
    await fresh();await mode("active");await type();
    await page.evaluate(()=>{
      for(let i=0;i<12;i++)addAIMsg({body:"用于检验滚动位置的旧回复。".repeat(8),skipLog:true});
      bThread.scrollTop=30;
    });
    const scroll=await page.locator('#bThread').evaluate(e=>e.scrollTop);
    await run();
    check("active invites a perspective not compulsory questions",requests.at(-1).messages[0].content.includes("可不回答的小问题"));
    check("background observation preserves chat scroll",Math.abs(await page.locator('#bThread').evaluate(e=>e.scrollTop)-scroll)<1);
    await page.screenshot({path:path.join(tmp,"modes-desktop.png")});
    await fresh();await type();await page.locator('#minBtn').click();await run();
    check("collapsed chat stays collapsed",await page.locator('#orb').isVisible() && !await page.locator('#bubble').isVisible());
    await page.locator('#orb').press('Enter');
    await fresh();await type();
    const n=requests.length;
    await page.evaluate(()=>storeProactiveRecord({lastAttempt:Date.now()}));await run();
    check("cooldown blocks repeated attempts",requests.length===n);
    await fresh();await type();await page.locator('#bInput').fill('我还没发出的问题');await run();
    check("chat draft suppresses proactive output",requests.length===n);
    await page.locator('#bInput').fill('');
    await fresh();await type();
    await page.evaluate(()=>document.querySelector('#settings').classList.add('open'));await run();
    check("open settings suppress observation",requests.length===n);
    await page.evaluate(()=>document.querySelector('#settings').classList.remove('open'));
    await fresh();await type();
    await page.evaluate(()=>{const v=pmView;v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,3,5)));});await run();
    check("selected text suppresses observation",requests.length===n);
    await fresh();await type();
    await page.evaluate(()=>{proactive.composing=true;});await run();
    check("IME composition suppresses observation",requests.length===n);
    await page.evaluate(()=>{proactive.composing=false;});
    await fresh();await type();
    await page.evaluate(()=>{proactive.baseline=proactiveText()+'删除了这些文字'.repeat(60);});await run();
    check("deletion alone is not an invitation",requests.length===n);
    for(const [label,bad,tool] of [
      ["abstention",{observation:"",quote:"窗边的那盏灯还亮着"},{}],
      ["fabricated quote",{observation:"不该显示",quote:"原文没有的细节"},{}],
      ["tool calls",reply,{tool_calls:[{id:"bad",type:"function",function:{name:"edit_workspace",arguments:"{}"}}]}],
    ]){
      await fresh();await type();const old=await page.locator('[data-proactive-key]').count();
      const valid=reply;reply=bad;extra=tool;await run();reply=valid;extra={};
      check(label+" safely discarded",await page.locator('[data-proactive-key]').count()===old && !await page.evaluate(()=>proactiveRecord().pending));
    }
    for(const change of ['quiet','note','typing','draft','persona','foreground']){
      await fresh();await mode('active');await type();
      let release;hold=new Promise(r=>release=r);const old=await page.locator('[data-proactive-key]').count(),sent=requests.length;
      await page.evaluate(()=>{clearTimeout(proactive.timer);proactive.lastEdit=0;window.pendingObservation=runProactive();});
      await page.waitForFunction(()=>!!proactive.controller);
      for(let i=0;i<200 && requests.length===sent;i++)await new Promise(r=>setTimeout(r,10));
      assert.ok(requests.length>sent,'background request started before race test');
      if(change==='quiet')await mode('quiet');
      if(change==='note')await page.evaluate(()=>toolNewNote('另一篇笔记'));
      if(change==='typing')await type('补上一句话。');
      if(change==='draft')await page.locator('#bInput').fill('准备继续聊');
      if(change==='persona')await page.evaluate(()=>localStorage.setItem('alongside.persona','像一位耐心的文学编辑，新语气。'));
      if(change==='foreground')await page.evaluate(()=>beginGenerating());
      const now=await page.locator('[data-proactive-key]').count();release();hold=null;
      await page.evaluate(()=>window.pendingObservation);
      check(change+" cancels stale observation",await page.locator('[data-proactive-key]').count()===now && (change==='note'||old===now));
      await page.locator('#bInput').fill('');
      if(change==='foreground'){
        check("background completion does not finish foreground turn",await page.evaluate(()=>state.generating));
        await page.evaluate(()=>finishGenerating());
      }
    }
    for(const m of ['quiet','companion','active']){
      await mode(m);
      check(m+" does not overwrite persona or write permissions",await page.evaluate(()=>localStorage.getItem('alongside.persona').includes('耐心的文学编辑') && buildSystemPrompt().includes('用户本轮明确要求') && buildSystemPrompt().includes('必须实际调用工具完成')));
    }
    await fresh();await mode('active');await type();
    await page.route('**/api/messages',route=>route.request().method()==='POST' ? route.fulfill({status:401,json:{error:'fixture'}}) : route.continue());
    const unauthorized=page.waitForResponse(r=>r.url().endsWith('/api/messages') && r.status()===401);
    await run();await unauthorized;
    check("background persistence failure never opens login prompt",await page.locator('#tokModal').count()===0);
    await page.unroute('**/api/messages');
    await mode('quiet');
    await page.locator('#bInput').fill('请详细分析这一段，不要向我提问。');
    const explicit=requests.length;
    await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating);
    check("quiet still answers explicit chat",requests.length===explicit+1 && (await page.locator('#bThread').innerText()).includes('对明确邀请的回应'));
    check("explicit instruction reaches model unchanged",requests.at(-1).messages.at(-1).content.includes('请详细分析这一段，不要向我提问。'));
    await page.locator('#refreshBtn').click();await page.waitForFunction(()=>!state.generating);
    check("quiet answers explicit reread invitation",requests.length===explicit+2 && (await page.locator('#bThread').innerText()).includes('对明确邀请的回应'));
    await page.setViewportSize({width:390,height:844});await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    await page.screenshot({path:path.join(tmp,"modes-mobile.png")});
    check("mobile mode controls fit",await page.locator('#modeSwitch').evaluate(e=>e.getBoundingClientRect().right<=innerWidth));
    check("no browser runtime errors",errors.length===0);
    console.log(`PASS: ${count} mode checks; screenshots: ${tmp}`);
  }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
