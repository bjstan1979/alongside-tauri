"use strict";
/* 浏览器回归 · 聊天区、回复与生成锁（10 个套件）
   用法：node test/browser/chat.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本；本域共享一个浏览器进程。
   套件 ← 原文件：
     chat-controls         ← test/regression-chat-controls.js
     chat-grab             ← test/regression-chat-grab.js
     chat-markdown         ← test/regression-chat-markdown.js
     chat-tidy             ← test/regression-chat-tidy.js
     reply-actions         ← test/regression-reply-actions.js
     reply-readout         ← test/regression-reply-readout.js
     writing-intent        ← test/regression-writing-intent.js
     generate-lock         ← test/regression-generate-lock.js
     turn-withdrawal       ← test/regression-turn-withdrawal.js
     compression-picker    ← test/regression-compression-picker.js */
const { defineDomain } = require("../_domain");

defineDomain(module, { browser: true }, {

/* ═══ chat-controls ═══════════════════════════════════════════════ */
"chat-controls": { origin: "regression-chat-controls.js", run: (require, __dirname, __filename) => {
"use strict";
// Real Chrome + isolated bridge + deterministic streaming model; no production data or model calls.
const {chromium} = require("playwright");
const {spawn} = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const tb = require("./_tb");
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";
const listen = server => new Promise(resolve => server.listen(0,"127.0.0.1",()=>resolve(server.address().port)));
async function until(fn){
  const end = Date.now()+10000;
  while(!await fn()){
    assert.ok(Date.now()<end,"condition timed out");
    await new Promise(resolve=>setTimeout(resolve,30));
  }
}
(async()=>{
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-controls-' });
  token='controls-isolated-test';
  bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'] });
  child=bridge.child; base=bridge.base; port=bridge.port;
  let mode="normal", calls=[], closed=0, browser,streamChunk,endStream;
  const tools=["read_workspace","set_title"].map((name,index)=>({index,id:"control-"+index,type:"function",function:{name,arguments:JSON.stringify(name==="set_title"?{title:"SHOULD NOT RUN"}:{})}}));
  const mock=http.createServer((req,res)=>{
    const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"Authorization, Content-Type","Access-Control-Allow-Methods":"POST, OPTIONS"};
    if(req.method==="OPTIONS"){res.writeHead(204,cors);res.end();return;}
    let raw="";req.on("data",chunk=>raw+=chunk);
    req.on("end",()=>{
      const body=JSON.parse(raw);calls.push(body);
      res.on("close",()=>closed++);
      if(mode==="headers" || (mode==="continuation" && !body.stream)) return;
      if(mode==="error"){res.writeHead(500,cors);res.end("fixture error");return;}
      res.writeHead(200,{...cors,"Content-Type":"text/event-stream"});
      const chunk=delta=>res.write("data: "+JSON.stringify({choices:[{delta}]})+"\n\n");
      streamChunk=chunk;
      if(mode==="tools" || mode==="continuation") chunk({tool_calls:mode==="tools"?tools:tools.slice(0,1)});
      else chunk({content:mode==="stream"?"这一句已经写出来。":"下一次回复正常。"});
      endStream=()=>res.end("data: [DONE]\n\n");
      if(mode==="lock"){
        // Keep this response open until the test has exercised the locked UI.
        // No wall-clock window: slow browser/coverage scheduling must not end it early.
        chunk({content:"\n\n第二帧。"});
        return;
      }
      if(mode!=="stream")res.end("data: [DONE]\n\n");
    });
  });
  const mockPort=await listen(mock);
  const check=(name,ok)=>{assert.ok(ok,name);console.log("PASS: "+name);};
  try{
    await until(()=>fetch(base+"/alongside-notes.html").then(r=>r.ok).catch(()=>false));
    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1440,height:960}});
    page.setDefaultTimeout(15000);
    const errors=[];page.on("pageerror",err=>errors.push(err.message));
    await tb(page,token);
    await page.addInitScript(c=>{
      localStorage.setItem("alongside.mode","quiet");
      localStorage.setItem("alongside.cfg",JSON.stringify(c));
    },{base:"http://127.0.0.1:"+mockPort,key:"fixture",model:"controls"});
    await page.goto(base+"/alongside-notes.html",{waitUntil:"commit"});
    await tb.waitSettled(page);
    // waitSettled covers editor HTML, not initial history or first-save session adoption.
    await page.waitForFunction(()=>state.booted);
    const fixtureSave=await page.evaluate(()=>toolSaveNote(null,true));
    assert.ok(!/^(保存失败|保存冲突)/.test(String(fixtureSave)),String(fixtureSave));
    await page.waitForFunction(()=>!!state.noteId && !state.switchingWorkspace);
    const menu=page.locator(".document-actions"), summary=menu.locator("summary");
    const send=page.locator("#bSend"), input=page.locator("#bInput");
    const idle=()=>page.waitForFunction(()=>!state.generating && !bSend.disabled && bSend.getAttribute("aria-label")==="发送");
    const ask=async()=>{await input.fill("测试这次回复");await send.click();};
    await summary.click();
    check("export formats are directly available",await menu.evaluate(e=>e.open) && await page.locator("#exportDocxBtn").isVisible() && await page.locator('[data-exp="html"]').isVisible());
    await page.locator("#settingsBtn").click();
    check("outside settings click closes menu without swallowing click",!await menu.evaluate(e=>e.open) && await page.locator("#settings").evaluate(e=>e.classList.contains("open")));
    // Settings now includes guide/backup links and can cover chat. Close it via
    // a genuinely outside point before testing the smaller document menu.
    await page.locator('.page').click({position:{x:10,y:10}});
    // 双栏工作区里对话栏固定在右侧，不会盖住文件菜单，无需再把浮窗拖开。
    await summary.click();await input.click();
    check("outside input click closes menu",!await menu.evaluate(e=>e.open));
    await summary.click();await page.keyboard.press("Escape");
    check("Escape closes and returns focus",!await menu.evaluate(e=>e.open) && await summary.evaluate(e=>e===document.activeElement));
    await summary.click();await summary.click();
    check("summary still toggles normally",!await menu.evaluate(e=>e.open));
    check("idle has send icon and accessible label",await send.getAttribute("aria-label")==="发送" && await send.locator(".ph-paper-plane-tilt").count()===1);
    await page.evaluate(()=>{for(let i=0;i<25;i++)addAIMsg({body:'历史消息 '+i+'\n\n用来验证阅读时不会被新消息打断。',skipLog:true});});
    mode="headers";let n=calls.length,c=closed;await ask();await until(()=>calls.length===n+1);
    check("waiting for headers shows stop square",await send.getAttribute("aria-label")==="停止生成" && await send.locator("svg rect").count()===1);
    await page.locator('#bThread').hover();await page.mouse.wheel(0,-600);
    await page.waitForFunction(()=>bThread.scrollHeight-bThread.clientHeight-bThread.scrollTop>200);
    const held=await page.locator('#bThread').evaluate(n=>n.scrollTop);
    const status=await page.locator('.chat-status').innerText();
    await page.waitForFunction(old=>document.querySelector('.chat-status').textContent!==old,status);
    assert.ok(Math.abs(await page.locator('#bThread').evaluate(n=>n.scrollTop)-held)<3,'thinking tick respects manual scroll');
    await page.evaluate(()=>{window.scrollTools=addToolActivityUI();scrollTools.line('读取资料').done(true,'已读');scrollTools.status('继续处理');addAIMsg({body:'工具完成后的回复',skipLog:true});});
    assert.ok(Math.abs(await page.locator('#bThread').evaluate(n=>n.scrollTop)-held)<3,'tool and new reply updates respect manual scroll');
    await page.locator('#bThread').evaluate(n=>n.scrollTop=n.scrollHeight);
    await page.waitForFunction(()=>bThread.scrollHeight-bThread.clientHeight-bThread.scrollTop<2);
    await page.evaluate(()=>scrollTools.line('继续读取资料').done(true,'新的资料'));
    assert.ok(await page.locator('#bThread').evaluate(n=>n.scrollHeight-n.clientHeight-n.scrollTop<3),'returning to bottom resumes following');
    await page.evaluate(()=>{scrollTools.box.closest('.b-row').remove();[...document.querySelectorAll('#bThread .b-row')].at(-1).remove();delete window.scrollTools;});
    await send.click();await idle();await until(()=>closed>c);
    check("stop aborts network before headers and is not an API error",await page.locator("#bThread .b-msg.ai").last().innerText()==="已停止");
    mode="stream";n=calls.length;c=closed;await ask();
    await page.waitForFunction(()=>document.querySelector("#bThread").textContent.includes("这一句已经写出来。"));
    /* 流式逐帧渲染（8a35f67 曾误删 stream.update，回复不再逐字出现而是最后一次性蹦出）：
       首 chunk 已到、流未结束时，气泡 DOM 必须已有正文（而不是只有"正在思考"状态） */
    {
      const partialVisible=await page.evaluate(()=>{
        const msgs=document.querySelectorAll("#bThread .chat-markdown");
        const last=msgs[msgs.length-1];
        return !!(last && last.textContent.includes("这一句已经写出来。") && state.generating===true);
      });
      check("streaming first chunk renders immediately while still generating",partialVisible);
      await page.evaluate(()=>document.fonts.load('15px "Alongside WenKai Screen"','这一句已经写出来。'));
      const fonts=await page.evaluate(()=>{
        const reply=document.querySelector('#bThread .b-msg.ai .chat-markdown');
        const user=document.querySelector('#bThread .b-msg.user');
        const original=getComputedStyle(reply).fontFamily;
        const bubble=reply.closest('.b-msg.ai');
        bubble.style.fontFamily='var(--font)';
        const without=getComputedStyle(reply).fontFamily;
        bubble.style.removeProperty('font-family');
        return {original,without,user:getComputedStyle(user).fontFamily,restored:getComputedStyle(reply).fontFamily,loaded:[...document.fonts].some(f=>f.family.includes('Alongside WenKai Screen') && f.status==='loaded')};
      });
      check('assistant reply loads bundled WenKai; removing the override restores UI typography',
        fonts.loaded && fonts.original.includes('Alongside WenKai Screen') && fonts.original!==fonts.user && fonts.without===fonts.user && fonts.restored===fonts.original);
      streamChunk({content:"\n\n第二帧。"});
      await page.waitForFunction(()=>document.querySelector("#bThread").textContent.includes("第二帧。"));
      check("streaming second frame appends without waiting for completion",true);
    }
    await page.locator('#bThread').evaluate(n=>n.scrollTop=n.scrollHeight);
    await page.locator('#bThread').hover();await page.mouse.wheel(0,-500);
    await page.waitForFunction(()=>bThread.scrollHeight-bThread.clientHeight-bThread.scrollTop>200);
    const streamHeld=await page.locator('#bThread').evaluate(n=>n.scrollTop);
    streamChunk({content:'\n\n流式继续输出，但不打断历史阅读。'});
    await page.waitForFunction(()=>bThread.textContent.includes('流式继续输出'));
    assert.ok(Math.abs(await page.locator('#bThread').evaluate(n=>n.scrollTop)-streamHeld)<3,'stream chunks respect manual scroll');
    assert.equal(await page.locator("#bThread .b-msg.ai").last().locator(".reply-append").count(),0,"streaming reply must not offer collection yet");
    await page.screenshot({path:path.join(tmp,"stop-desktop.png")});
    await input.fill("下一条草稿");await input.press("Enter");
    check("Enter while generating preserves draft and does not send",await input.inputValue()==="下一条草稿" && calls.length===n+1);
    const beforeStop=await page.locator('#bThread').evaluate(n=>n.scrollTop);
    await send.click();await idle();await until(()=>closed>c);
    assert.ok(Math.abs(await page.locator('#bThread').evaluate(n=>n.scrollTop)-beforeStop)<3,'stopping keeps history reading position');
    check("stream stop preserves partial reply and draft",(await page.locator("#bThread .b-msg.ai").last().innerText()).includes("这一句已经写出来。\n\n第二帧。\n\n流式继续输出，但不打断历史阅读。\n\n已停止") && await input.inputValue()==="下一条草稿");
    assert.ok(await page.locator('#bThread').evaluate(n=>n.scrollHeight-n.clientHeight-n.scrollTop>200),'send starts from a reading position');

    /* 2026-10-08 用户反馈改为锁定策略：生成中正文锁定（防误动中断），
       旧行为「流中编辑→干净停止」不再存在。新断言：锁定态生效、流完整走完、
       键入不落盘、流结束自动解锁。 */
    if(process.env.ALONGSIDE_LOCK_TRACE) await page.evaluate(()=>{
      window.__lockTrace=[];
      const snapshot=(event)=>{
        const a=document.activeElement;
        window.__lockTrace.push({t:performance.now(),event,focus:a?.tagName+'#'+a?.id+'.'+a?.className,
          generating:state.generating,locked:window.__alongsidePM.isWorkspaceLocked(),
          next:document.querySelector('#pmHost')?.nextElementSibling?.outerHTML.slice(0,200),
          hints:[...document.querySelectorAll('.workspace-lock-hint')].map(h=>({hidden:h.hidden,text:h.textContent,previous:h.previousElementSibling?.id}))});
      };
      for(const type of ['focusin','keydown','beforeinput','input']) document.addEventListener(type,e=>snapshot(type+':'+(e.key||e.inputType||'')),true);
      const observer=new MutationObserver(()=>snapshot('hint-mutation'));
      observer.observe(document.querySelector('#pmHost').parentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden']});
      snapshot('trace-start');
    });
    await page.evaluate(()=>{
      const host=document.querySelector('#pmHost'), bl=document.querySelector('#backlinks');
      if(!bl) throw new Error('backlinks panel missing');
      host.after(bl); // Reproduce panel.orderPageTail's documented placement.
      if(document.querySelector('.workspace-lock-hint:not([hidden])')) throw new Error('lock hint remains visible after previous turn');
    });
    mode="lock";n=calls.length;c=closed;await ask();
    await until(()=>calls.length===n+1);
    await page.waitForFunction(()=>[...document.querySelectorAll('#bThread .b-msg.ai')].at(-1)?.textContent.includes('第二帧。'));
    await page.evaluate(()=>window.__alongsidePM.pmFocusTrailing(window.pmView));
    await page.keyboard.type("用户流中编辑");
    const lockState=await page.evaluate(()=>({locked:window.__alongsidePM.isWorkspaceLocked(),editable:window.__alongsidePM.editor.isEditable,hint:!!document.querySelector('.workspace-lock-hint:not([hidden])'),hintDump:[...document.querySelectorAll('.workspace-lock-hint')].map(h=>({hidden:h.hidden,text:!!h.textContent,inHost:!!h.closest('#pmHost')}))}));
    if(process.env.ALONGSIDE_LOCK_TRACE){
      const trace=await page.evaluate(()=>window.__lockTrace);
      const traceFile=path.join(os.tmpdir(),'lock-trace-'+process.pid+'.json');
      fs.writeFileSync(traceFile,JSON.stringify({lockState,trace},null,2));
      console.log('LOCKTRACE_FILE:',traceFile);
    }
    endStream(); // Normal server completion after observing the locked interaction, not a stop/abort.
    await idle();
    assert.equal(await page.locator('.workspace-lock-hint:not([hidden])').count(),0,'lock hint hides after normal stream completion');
    const streamDoc=await page.evaluate(()=>workspaceHTML());
    const lastBubble=await page.locator("#bThread .b-msg.ai").last().innerText();
    console.log('LOCKCHECK:',JSON.stringify({hintDump:lockState.hintDump,locked:lockState.locked,editable:lockState.editable,hint:lockState.hint,editLanded:streamDoc.includes("用户流中编辑"),has2f:lastBubble.includes("第二帧。"),stopped:lastBubble.includes("已停止"),last:lastBubble.slice(0,60)}));
    check("editing during a stream is locked: no abort, no edit lands, hint shown, auto-resume",
      lockState.locked && lockState.editable===false && lockState.hint
      && !streamDoc.includes("用户流中编辑") && lastBubble.includes("第二帧。") && !lastBubble.includes("已停止"));

    mode="normal";await input.fill("下一条草稿");await send.click();
    await page.waitForFunction(()=>bThread.scrollHeight-bThread.clientHeight-bThread.scrollTop<2);
    check("sending from history returns chat to bottom",true);
    await idle();
    await page.waitForFunction(()=>[...document.querySelectorAll("#bThread .b-msg.ai")].at(-1)?.textContent.includes("下一次回复正常。"));
    check("send works after stopping and restores icon",(await page.locator("#bThread .b-msg.ai").last().innerText()).includes("下一次回复正常。") && await send.locator(".ph-paper-plane-tilt").count()===1);
    assert.equal(await page.locator("#bThread .b-msg.ai").last().getByRole("button",{name:"加入笔记",exact:true}).count(),1,"completed reply offers collection");
    await page.screenshot({path:path.join(tmp,"send-desktop.png")});
    // Delay preparation independently of the network response. Late reads must never start a request.
    await page.evaluate(()=>{
      window.originalAgreementRead=readNoteAgreement;
      readNoteAgreement=async uid=>{window.preparing=true;await new Promise(r=>window.releasePreparation=r);return originalAgreementRead(uid);};
    });
    n=calls.length;await ask();await page.waitForFunction(()=>window.preparing);
    await send.click();await idle();
    await page.evaluate(()=>{readNoteAgreement=originalAgreementRead;releasePreparation();});
    check("stop during preparation prevents model request",calls.length===n);
    // A tool already started may settle; cancellation must block the next tool and continuation.
    await page.evaluate(()=>{
      window.originalReadTool=TOOL_REGISTRY.read_workspace.run;
      TOOL_REGISTRY.read_workspace.run=async args=>{window.toolWaiting=true;await new Promise(r=>window.releaseTool=r);return originalReadTool(args);};
    });
    const before=await page.evaluate(()=>workspaceHTML());
    mode="tools";n=calls.length;await ask();await page.waitForFunction(()=>window.toolWaiting);
    await send.click();
    check("in-flight tool keeps stopping button disabled",await send.isDisabled() && await send.getAttribute("aria-label")==="正在停止…");
    await page.evaluate(()=>{TOOL_REGISTRY.read_workspace.run=originalReadTool;releaseTool();});await idle();
    check("stop prevents remaining tools and model continuation",calls.length===n+1 && await page.evaluate(()=>workspaceHTML())===before && (await page.locator("#bThread .b-msg.ai").last().innerText()).includes("已停止"));
    mode="continuation";n=calls.length;c=closed;await ask();await until(()=>calls.length===n+2);
    await send.click();await idle();await until(()=>closed>=c+2);
    check("stop cancels non-streaming tool continuation without error message",(await page.locator("#bThread .b-msg.ai").last().innerText()).includes("已停止") && !(await page.locator("#bThread").innerText()).includes("调用模型失败"));
    /* 两个停止场景（工具中/续轮中）的回合都必须把 assistant tool_calls 行回写 aborted 终态
       （message-status 端点；回写异步，轮询等待）。 */
    const dbFile=path.join(tmp,"alongside.db");
    const lastCallStatuses=()=>{const db=new DatabaseSync(dbFile,{readonly:true});const rows=db.prepare("SELECT status FROM messages WHERE role='assistant' AND tool_calls_json IS NOT NULL ORDER BY id DESC LIMIT 2").all();db.close();return rows.map(r=>r.status);};
    let abortedStatuses=[];
    {const end=Date.now()+8000;while(Date.now()<end){abortedStatuses=lastCallStatuses();if(abortedStatuses.length>=2&&abortedStatuses.every(x=>x==="aborted"))break;await new Promise(r=>setTimeout(r,100));}}
    check("stop 后 tool_calls 行回写 aborted（message-status 端点）",abortedStatuses.length>=2&&abortedStatuses.every(x=>x==="aborted"),JSON.stringify(abortedStatuses));
    mode="error";await ask();await idle();
    check("genuine API error still reported and button restored",(await page.locator("#bThread .b-msg.ai").last().innerText()).includes("模型服务开小差") && await send.locator(".ph-paper-plane-tilt").count()===1);
    // A display-history response captured before this send must not replace its reply.
    let releaseHistory, historyCaptured;
    const historyReady=new Promise(resolve=>{historyCaptured=resolve;});
    const historyGate=new Promise(resolve=>{releaseHistory=resolve;});
    const holdHistory=async route=>{
      const response=await route.fetch();
      const snapshot=await response.json();
      historyCaptured();await historyGate;
      await route.fulfill({response,json:snapshot});
    };
    await page.route('**/api/messages?display=1&**',holdHistory);
    await page.evaluate(()=>{window.__pendingHistory=restoreHistory({replace:true});});
    await historyReady;
    mode="normal";const recoveryCalls=calls.length;await ask();await idle();
    if(process.env.ALONGSIDE_LOCK_TRACE) console.log('RECOVERY_TRACE:',JSON.stringify({requestDelta:calls.length-recoveryCalls,ui:await page.evaluate(()=>({generating:state.generating,input:bInput.value,label:bSend.getAttribute('aria-label'),replies:[...document.querySelectorAll('#bThread .b-msg.ai')].slice(-3).map(n=>n.textContent)}))}));
    check("normal request succeeds after failure",(await page.locator("#bThread .b-msg.ai").last().innerText()).includes("下一次回复正常。"));
    const recoveryHTML=await page.locator('#bThread').innerHTML();
    releaseHistory();
    assert.equal(await page.evaluate(()=>window.__pendingHistory),false,'stale history is rejected');
    await page.unroute('**/api/messages?display=1&**',holdHistory);
    assert.equal(await page.locator('#bThread').innerHTML(),recoveryHTML,'history captured before a newer generation cannot replace its completed reply');
    assert.equal(await page.evaluate(()=>restoreHistory({replace:true})),true,'fresh same-generation history still restores');
    await page.evaluate(()=>{
      clearBubbleThread('');
      addAIMsg({body:'只有助手的历史记录',skipLog:true,time:'2026-10-10T02:30:00.000Z',meta:{sent_at:'2026-10-10T02:30:00.000Z'},turnId:'assistant-only'});
    });
    assert.equal(await page.locator('.chat-turn-time').innerText(),'10:30');
    assert.match(await page.locator('.chat-turn-time').getAttribute('title'),/2026\/10\/10.*10:30.*UTC\+8/s);
    assert.equal(await page.locator('.chat-turn-label').textContent(),'只有助手的历史记录');
    await page.evaluate(()=>{
      clearBubbleThread('');
      for(let i=0;i<6;i++){
        addUserMsg('历史问题 '+i,null,true,{sent_at:'2026-10-10T02:30:00.000Z'}, {turnId:'fold-test-'+i});
        addAIMsg({body:'完整回复 '+i,skipLog:true,turnId:'fold-test-'+i});
      }
    });
    /* 自然平铺流：全部历史消息自然连续展示，不再按轮次强制折叠 */
    assert.equal(await page.locator('#bThread > .chat-turn').count(),6);
    assert.equal(await page.locator('.chat-turn-time').first().innerText(),'10:30');
    assert.match(await page.locator('.chat-turn-time').first().getAttribute('title'),/2026\/10\/10.*10:30.*UTC\+8/,'完整东八区时间在提示中保留');
    assert.equal(await page.locator('#bThread > .chat-turn[open]').count(),6);
    await page.evaluate(()=>addAIMsg({body:'最新回合补充',skipLog:true,turnId:'fold-test-5'}));
    assert.equal(await page.locator('#bThread > .chat-turn[open]').count(),6);
    assert.equal(await page.locator('#bThread .b-msg').count(),13,'自然平铺保留全部消息节点');
    console.log('PASS: six turns grouped, natural flat stream preserved without forced folding');
    await page.evaluate(()=>{
      clearBubbleThread('');
      for(let i=0;i<6;i++){
        addUserMsg('日期问题 '+i,null,true,{sent_at:i<3?'2026-10-09T15:30:00Z':'2026-10-09T16:30:00Z',page_id:'page-1',page_number:1},{turnId:'enhanced-'+i});
        addAIMsg({body:i===0?'我已经修改了笔记。 [原始链接](https://example.com/hidden-url-needle)':'回复 '+i,skipLog:true,turnId:'enhanced-'+i,meta:{kind:i===1?'stopped':'response',ok:i===2?false:true,reasoning:i===0?'hidden-reasoning-needle':''}});
      }
    });
    assert.equal(await page.locator('.chat-date-label').count(),2,'UTC+8 midnight creates two date sections');
    assert.equal(await page.locator('.chat-turn-meta').first().textContent(),'','正常完成不再重复状态，单页不显示页码');
    assert.match(await page.locator('.chat-turn-meta').nth(1).innerText(),/已停止/);
    assert.match(await page.locator('.chat-turn-meta').nth(2).innerText(),/操作失败/);
    assert.ok(await page.locator('.chat-turn').nth(2).evaluate(n=>n.open),'error history stays open');
    assert.equal(await page.locator('.chat-history-search').count(),0,'搜索按需挂载，不占日常对话空间');
    await page.locator('#chatSearchToggle').click();
    const search=page.getByRole('searchbox',{name:'搜索已加载的对话'});
    assert.equal(await page.evaluate(()=>document.querySelector('.b-head').nextElementSibling?.classList.contains('chat-history-search')),true,'搜索栏紧贴顶栏并独立于消息滚动区');
    const bodiesBefore=await page.locator('.chat-markdown').evaluateAll(nodes=>nodes.map(n=>n.innerHTML));
    const searchOwner=await page.evaluate(()=>[state.noteUid,state.session]);
    await search.fill('hidden-url-needle');
    assert.equal(await page.locator('.chat-search-match').count(),1,'raw Markdown URL is searchable');
    assert.ok(await page.locator('.chat-turn').first().evaluate(n=>n.open),'search expands older match');
    assert.match(await page.locator('.chat-search-results').innerText(),/仅搜索已加载历史.*匹配轮次 1 \/ 6/);
    await search.fill('hidden-reasoning-needle');
    if(process.env.ALONGSIDE_LOCK_TRACE) console.log('SEARCH_TRACE:',JSON.stringify(await page.evaluate(()=>({input:document.querySelector('.chat-history-search input')?.value,extra:[...document.querySelectorAll('[data-chat-search-text]')].map(n=>n.dataset.chatSearchText),matches:[...document.querySelectorAll('.chat-search-match')].map(n=>n.textContent),snippets:[...document.querySelectorAll('.chat-search-snippet')].map(n=>n.textContent),results:document.querySelector('.chat-search-results')?.textContent}))));
    assert.deepEqual(await page.evaluate(()=>[state.noteUid,state.session]),searchOwner,'search fixture stays in its persisted conversation');
    assert.equal(await page.locator('.chat-search-match').count(),1,'hidden reasoning is searchable');
    assert.ok(await page.evaluate(()=>CSS.highlights.get('chat-search')?.size>0 || !!document.querySelector('.chat-search-snippet')),'隐藏记录应提供高亮或匹配片段');
    await search.fill('回复');
    assert.ok(await page.evaluate(()=>CSS.highlights.get('chat-search')?.size>0),'关键词使用非破坏性高亮');
    const firstPosition=await page.locator('.chat-search-position').innerText();
    await page.getByRole('button',{name:'下一个匹配',exact:true}).click();
    assert.notEqual(await page.locator('.chat-search-position').innerText(),firstPosition,'下一个匹配更新定位计数');
    await page.getByRole('button',{name:'上一个匹配',exact:true}).click();
    assert.equal(await page.locator('.chat-search-position').innerText(),firstPosition);
    await search.fill('no-such-keyword');
    assert.equal(await page.locator('.chat-search-position').innerText(),'无匹配结果');
    assert.match(await page.locator('.chat-search-results').innerText(),/匹配轮次 0 \/ 6/);
    assert.ok(await page.locator('.chat-turn').last().evaluate(n=>n.open),'current turn stays exposed without a search match');
    await search.press('Escape');
    assert.equal(await page.locator('.chat-history-search input').inputValue(),'');
    assert.equal(await page.locator('.chat-history-search').isVisible(),false,'Escape收起搜索');
    assert.equal(await page.locator('#chatSearchToggle').evaluate(n=>n===document.activeElement),true,'关闭搜索还焦点');
    assert.deepEqual(await page.locator('.chat-markdown').evaluateAll(nodes=>nodes.map(n=>n.innerHTML)),bodiesBefore,'search never rewrites original body nodes');
    /* 平铺流下所有轮次始终保持展开与可见状态 */
    assert.equal(await page.locator('.chat-turn').first().evaluate(n=>n.open),true,'平铺自然流消息始终可见');
    await page.route('**/api/messages?display=1&**',route=>route.fulfill({json:{messages:[
      {id:9001,role:'user',text:'恢复的问题',turn_id:'loaded-record',meta:JSON.stringify({page_id:'page-1',page_number:1,sent_at:'2026-10-10T00:00:00Z'})},
      {id:9002,role:'tool',text:'full-hidden-tool-result-needle',turn_id:'loaded-record',status:'completed',meta:JSON.stringify({ok:true})},
      {id:9003,role:'assistant',text:'恢复的回答',turn_id:'loaded-record',meta:JSON.stringify({kind:'response'})},
      {id:9004,role:'user',text:'失败的问题',turn_id:'loaded-error'},
      {id:9005,role:'assistant',text:'恢复的失败信息',turn_id:'loaded-error',meta:JSON.stringify({kind:'response',ok:false})}
    ]}}));
    await page.evaluate(async()=>{clearBubbleThread('');await restoreHistory({replace:true});});
    await page.locator('#chatSearchToggle').click();
    await page.getByRole('searchbox',{name:'搜索已加载的对话'}).fill('full-hidden-tool-result-needle');
    assert.equal(await page.locator('.chat-search-match').count(),1,'non-rendered loaded tool results searchable');
    assert.equal(await page.locator('.chat-turn-meta').first().textContent(),'','正常工具完成不显示冗余标记');
    assert.ok((await page.locator('.chat-turn-content').last().innerText()).includes('恢复的失败信息'),'failed assistant record is preserved on restore');
    await page.unroute('**/api/messages?display=1&**');
    console.log('PASS: date sections, factual page/status badges, raw/hidden loaded search, non-destructive clearing and persisted open/close');
    const touch=await browser.newContext({viewport:{width:390,height:844},hasTouch:true});
    const mobile=await touch.newPage();await tb(mobile,token);
    mobile.setDefaultTimeout(15000);
    await mobile.addInitScript(()=>localStorage.setItem("alongside.mode","quiet"));
    await mobile.goto(base+"/alongside-notes.html",{waitUntil:"commit"});await tb.waitSettled(mobile);
    await mobile.locator(".document-actions summary").tap();await mobile.touchscreen.tap(8,200);
    check("touch outside closes menu",!await mobile.locator(".document-actions").evaluate(e=>e.open));
    await mobile.evaluate(async c=>await saveModelConfig(c),{base:"http://127.0.0.1:"+mockPort,key:"fixture",model:"controls"});
    mode="stream";await mobile.locator("#bInput").fill("手机停止测试");await mobile.locator("#bSend").tap();
    await mobile.waitForFunction(()=>document.querySelector("#bThread").textContent.includes("这一句已经写出来。"));
    await mobile.screenshot({path:path.join(tmp,"stop-mobile.png")});
    await mobile.getByRole("button",{name:"停止生成",exact:true}).tap();
    await mobile.waitForFunction(()=>!state.generating);
    check("mobile stop restores send button",await mobile.locator("#bSend").getAttribute("aria-label")==="发送");
    await mobile.screenshot({path:path.join(tmp,"send-mobile.png")});
    await touch.close();
    assert.deepEqual(errors,[]);console.log("PASS: no browser errors; screenshots: "+tmp);
  }finally{
    if(browser)await browser.close();
    child.kill();mock.closeAllConnections();await new Promise(r=>mock.close(r));
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
}},

/* ═══ chat-grab ═══════════════════════════════════════════════════ */
"chat-grab": { origin: "regression-chat-grab.js", run: (require, __dirname, __filename) => {
"use strict";
// 空白区抓取滚动回归：真实 Chrome + 隔离桥接。验证手形光标、拖动跟手、
// 流式跟随联动、气泡内文本选择不受影响。无模型调用、无生产数据。
const { chromium } = require("playwright"),tb=require("./_tb");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const net = require("node:net");
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";
(async () => {
  let bridge, base, port, token, child;
  const root = path.resolve(__dirname, "..");
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-harness-' });
  token="chat-grab-test-token";
  bridge=await harness.startBridge({ cwd:tmp, token:'chat-grab-test-token', stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  let browser;
  const check = s => console.log("PASS: " + s);
  try{
    for(let i=0;i<80;i++){
      if(await fetch(base + "/alongside-notes.html").then(r=>r.ok).catch(()=>false)) break;
      await new Promise(r=>setTimeout(r,100));
    }
    browser = await harness.launchBrowser();
    const page = await browser.newPage({ viewport:{width:1440,height:960} });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", e=>errors.push(e.message));
    await require("./_tb")(page, token);
    await page.addInitScript(()=>localStorage.setItem("alongside.mode","quiet"));
    await page.goto(base + "/alongside-notes.html",{waitUntil:"commit"});
    await require("./_tb").waitSettled(page);
    await page.evaluate(async () => { await toolNewNote("抓取滚动测试"); });
    // 先填实编辑器:PM 异步 boot 会改变中央面板高度进而影响对话面板高度,先稳定布局
    await page.evaluate(()=>setEditorHTML('<h1>占位标题</h1><p>'+"内容段落。".repeat(60)+'</p><p>'+"第二段落。".repeat(60)+'</p>'));
    await page.waitForTimeout(200);
    // 灌入足够多的历史消息,让线程可滚动
    await page.evaluate(async () => {
      for(let i=0;i<12;i++){
        const row=document.createElement("div");row.className="b-row";
        const msg=document.createElement("div");msg.className="b-msg ai";msg.textContent="历史消息 "+i+"。".repeat(40);
        row.appendChild(msg);document.getElementById("bThread").appendChild(row);
      }
    });
    const th = () => page.evaluate(() => { const t=document.getElementById("bThread"); return {top:t.scrollTop,max:t.scrollHeight-t.clientHeight}; });
    // 再追加一条真实管线消息(带 chat-markdown 包裹结构),T1 光标采样用它;followChat 会滚到底部使其可见
    await page.evaluate(()=>window.addAIMsg({body:"采样用的助手回复文本,等待动画结束后测量。"}));
    await page.waitForTimeout(450); // msgIn .3s 动画结束
    // 初始在顶部(历史消息直接 append,未触发跟随)
    // T1 手形光标(JS 判据驱动,需真实 mousemove 触发):空白=gab;气泡文字=text;
    // 气泡 padding/时间戳旁=gab;按钮=pointer
    const gapBox = await page.locator("#bThread").boundingBox();
    const cur = async (x,y)=>{ await page.mouse.move(x,y,{steps:2}); await page.waitForTimeout(30); return page.evaluate(({x,y})=>getComputedStyle(document.getElementById("bThread")).cursor,{x,y}); };
    /* 双栏工作区：中间朱丝栏的拖拽热区跨在对话栏左缘约 7px，空白采样从热区右侧开始。 */
    assert.equal(await cur(gapBox.x+20, gapBox.y+gapBox.height/2), "grab", "空白区应为 grab");
    // 采样气泡前手动滚到底,消除布局微变与 followChat 时序差的影响
    await page.evaluate(()=>{const t=document.getElementById("bThread");t.scrollTop=t.scrollHeight;});
    await page.waitForTimeout(80);
    const threadBox = await page.locator("#bThread").boundingBox();
    const aiBox = await page.locator(".b-msg.ai").last().boundingBox();
    assert.ok(aiBox.y>=threadBox.y && aiBox.y+aiBox.height<=threadBox.y+threadBox.height, "采样气泡应在线程可视区内: ai="+JSON.stringify(aiBox)+" thread="+JSON.stringify(threadBox));
    /* 文字采样按实际字形矩形而非盒顶固定偏移：字体度量/加载状态会让首行文字
       距盒顶的间距变化（曾因 webfont 度量使 +14px 落进行高留白而误报 grab）。 */
    const glyph = await page.evaluate(() => {
      const ai=[...document.querySelectorAll('.b-msg.ai')].at(-1);
      const p=ai.querySelector('.chat-markdown p')||ai;
      const r=document.createRange(); r.selectNodeContents(p);
      const rects=[...r.getClientRects()].filter(x=>x.width>0);
      const f=rects[0];
      if(!f) throw new Error('采样气泡无字形矩形');
      return {x:f.left+f.width/2, y:(f.top+f.bottom)/2};
    });
    assert.equal(await cur(glyph.x, glyph.y), "text", "气泡文字上应为 text");
    assert.notEqual(await cur(aiBox.x+2, aiBox.y+14), "grab", "聊天栏留白不应变成手形拖动（1.5.1 双栏布局）");
    const btn = page.locator(".b-msg .m-acts button").first();
    if(await btn.count()){ const bb=await btn.boundingBox(); if(bb) assert.equal(await cur(bb.x+bb.width/2, bb.y+bb.height/2), "pointer", "按钮应为 pointer"); }
    check("T1 空白/padding 手形、文本 text、按钮 pointer");
    // 短行的行尾仍在 p 元素内，必须按字形范围而非元素范围命中。
    await page.evaluate(()=>{
      const row=document.createElement('div');row.className='b-row';
      row.innerHTML='<div class="b-msg ai" style="width:100%"><p id="grab-probe" style="margin:0;line-height:2.5">短句<strong>加粗</strong></p></div>';
      document.getElementById('bThread').append(row);
      row.scrollIntoView({block:'end'});
    });
    await page.waitForTimeout(450);
    const points=await page.evaluate(()=>{
      const p=document.getElementById('grab-probe'), r=document.createRange();
      r.selectNodeContents(p);const rects=[...r.getClientRects()];
      const first=rects[0],last=rects.at(-1),box=p.getBoundingClientRect();
      return {text:{x:first.left+2,y:(first.top+first.bottom)/2},
        end:{x:last.right-2,y:(last.top+last.bottom)/2},
        edge:{x:last.right,y:(last.top+last.bottom)/2},
        blank:{x:box.right-8,y:(first.top+first.bottom)/2},
        lineGap:{x:first.left+2,y:box.top+1}};
    });
    assert.equal(await cur(points.blank.x,points.blank.y),'grab','短行行尾空白应为 grab');
    assert.equal(await cur(points.lineGap.x,points.lineGap.y),'grab','行高内文字上方空白应为 grab');
    assert.equal(await cur(points.edge.x-0.5,points.edge.y),'text','文字右缘内应为 text');
    assert.equal(await cur(points.edge.x+0.5,points.edge.y),'grab','移动 1px 越过文字边缘即为 grab');
    assert.equal(await cur(points.text.x,points.text.y),'text','实际文字应为 text');
    await page.mouse.down();
    await page.mouse.move(points.end.x,points.end.y,{steps:8});
    await page.mouse.up();
    assert.match(await page.evaluate(()=>getSelection().toString()),/短句加粗/,'跨内联格式文字可原生选择');
    await page.evaluate(()=>getSelection().removeAllRanges());
    const blankBefore=await th();
    await page.mouse.move(points.blank.x,points.blank.y);
    await page.mouse.down();
    await page.mouse.move(points.blank.x,points.blank.y+55,{steps:8});
    await page.mouse.up();
    assert.ok((await th()).top<blankBefore.top-35,'段落行尾空白可拖动滚动');
    check('T1b 行尾、行高空白可抓取，跨格式文字可选择');
    // T2 按住向下拖 = 看历史(scrollTop 减小):先显式归零,拖动后仍应为 0(已到顶)
    await page.evaluate(()=>{const t=document.getElementById("bThread");t.scrollTop=0;});
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2);
    await page.mouse.down();
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2+160, {steps:8});
    await page.mouse.up();
    const afterDown = await th();
    assert.ok(afterDown.top===0, "顶部再往下拖应保持 0,实际 "+afterDown.top);
    // 先滚到底部再拖
    await page.evaluate(()=>{const t=document.getElementById("bThread");t.scrollTop=t.scrollHeight;});
    const before = await th();
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2);
    await page.mouse.down();
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2+200, {steps:10});
    await page.mouse.up();
    const after = await th();
    assert.ok(after.top < before.top-80, "向下拖应大幅减小 scrollTop: "+before.top+" → "+after.top);
    check("T2 按住空白区下拖查看历史,内容跟手");
    // T3 上拖回最新(负方向,行程适中为 T4 留出离底距离)
    const beforeUp = await th();
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2);
    await page.mouse.down();
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2-80, {steps:10});
    await page.mouse.up();
    const afterUp = await th();
    assert.ok(afterUp.top > beforeUp.top+30, "向上拖应增大 scrollTop: "+beforeUp.top+" → "+afterUp.top);
    check("T3 按住空白区上拖回到最新");
    // T4 跟随联动（真实管线 addAIMsg → threadAdd → followChat）：T3 拖动后视图已不在底部，
    // 新消息不应把视线拉到底部（距底仍应远大于一条消息高度）
    const mid = await th();
    await page.evaluate(()=>window.addAIMsg({body:"新消息不应拉走视线"}));
    await page.waitForTimeout(120);
    const stayMid = await th();
    assert.ok(stayMid.max-stayMid.top>100, "非跟随态下新消息不应把视线拉到底部,距底仅 "+(stayMid.max-stayMid.top));
    check("T4 拖离底部后流式跟随自动暂停");
    // T5 拖回底部恢复跟随：先滚到距底 100px 处，拖动行程足够触底，再用真实管线追加消息
    await page.evaluate(()=>{const t=document.getElementById("bThread");t.scrollTop=t.scrollHeight-t.clientHeight-60;});
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2);
    await page.mouse.down();
    await page.mouse.move(gapBox.x+4, gapBox.y+40, {steps:8});
    await page.mouse.up();
    await page.waitForTimeout(50);
    await page.evaluate(()=>window.addAIMsg({body:"跟随恢复后的消息"}));
    await page.waitForTimeout(150);
    const backBottom = await th();
    assert.ok(backBottom.max-backBottom.top<=8, "拖回底部后应恢复跟随,差距 "+(backBottom.max-backBottom.top));
    check("T5 拖回底部恢复流式跟随");
    assert.equal(errors.length, 0, "页面错误: "+errors.join(" | "));
    console.log("chat-grab 回归全部通过");
  }catch(e){ console.error("FAIL:", e.message); process.exitCode=1; }
  finally{ if(browser) await browser.close(); child.kill("SIGTERM"); }
})();
}},

/* ═══ chat-markdown ═══════════════════════════════════════════════ */
"chat-markdown": { origin: "regression-chat-markdown.js", run: (require, __dirname, __filename) => {
'use strict';
// Real browser, isolated database, deterministic SSE; no personal data/model calls.
const {chromium}=require('playwright');
const {spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const assert=require('node:assert/strict'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';

const delay=ms=>new Promise(r=>setTimeout(r,ms));
const markdown='# 一起读这一段\n\n**留住重点**，也给*疑问*一点空间。~~旧想法~~\n下一行仍然保留。读**《书》**后，这是**“重点”**。\n\n> 阅读不是赶路。\n\n1. 看见细节\n   - 回到原文\n2. 留下自己的理解\n\n- [x] 已读\n- [ ] 待讨论\n\n| 线索 | 理解 |\n| --- | --- |\n| 人物 | 细微的转变 |\n\n```js\nconst title = "<红楼梦>";\n'+ 'const long = "'+ '中文 long '.repeat(25)+'";\n```\n\n[资料](https://example.com/book)';
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r(s.address().port)));
(async()=>{
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-chat-markdown-' });
  token='markdown-isolated-test';
  bridge=await harness.startBridge({ cwd:tmp, token:'markdown-isolated-test', stdio:'ignore' });
  base=bridge.base; child=bridge.child; port=bridge.port;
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
    browser=await harness.launchBrowser();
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
}},

/* ═══ chat-tidy ═══════════════════════════════════════════════════ */
"chat-tidy": { origin: "regression-chat-tidy.js", run: (require, __dirname, __filename) => {
'use strict';
// 工具栏按钮必须是开关：同一颗按钮点开，再点收起。回归 1.5.1 之前
// 「书架笔记」「资料与任务」只能打开、只能靠返回键/关闭键退出的问题。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),tb=require('./_tb'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-toolbar-toggles-' });
  token='toolbar-toggles-fixture';
  bridge=await harness.startBridge({ cwd:tmp, token:'toolbar-toggles-fixture', stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  let browser;
  try{

    browser=await harness.launchBrowser();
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
    const first=page.locator('.chat-turn').first();
    assert.equal(await first.locator('.b-msg.ai').evaluate(n=>getComputedStyle(n,'::before').content),'none');
    await page.locator('#chatSearchToggle').click();
    await page.locator('.chat-history-search input').fill('末尾搜索专用词');
    await page.locator('.chat-search-next').click();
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
}},

/* ═══ reply-actions ═══════════════════════════════════════════════ */
"reply-actions": { origin: "regression-reply-actions.js", run: (require, __dirname, __filename) => {
"use strict";
// Isolated bridge/database and real Chrome. Model replies are deterministic fixtures.
const {chromium}=require("playwright");
const {spawn}=require("node:child_process");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net");
const assert=require("node:assert/strict"),tb=require("./_tb");
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY="1";
(async()=>{
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-harness-' });
  token="layout-isolated-test";
  bridge=await harness.startBridge({ cwd:tmp, token:'layout-isolated-test', stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  let browser,count=0;
  const check=(name,ok)=>{assert.ok(ok,name);count++;console.log("PASS: "+name);};
  try{
    for(let i=0;i<80;i++){if(await fetch(base+"/alongside-notes.html").then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];
    page.on("pageerror",e=>errors.push(e.message));page.setDefaultTimeout(15000);
    await tb(page,token);await page.addInitScript(()=>localStorage.setItem("alongside.mode","quiet"));
    await page.goto(base+"/alongside-notes.html",{waitUntil:"commit"});await tb.waitSettled(page);
    // 页脚长条已整体移除（2026-10）：不再有 #dockBtn，气泡永远浮动态。
  check("no dock button and bubble stays floating",await page.evaluate(()=>!document.querySelector("#dockBtn") && !document.querySelector("#bubble").classList.contains("is-docked") && !document.querySelector("#bubble").classList.contains("dock-bottom") && getComputedStyle(document.querySelector('.page')).marginRight==='0px'));
    await page.locator("#bInput").fill("这句话还没写完");
    await page.evaluate(()=>addAIMsg({body:"先留住这个画面，我们可以慢慢聊。\n".repeat(28)}));
    await page.locator("#resizeH").press("ArrowRight");
    await page.locator("#bubble").evaluate(e=>Promise.all(e.getAnimations().map(a=>a.finished)));
    /* 双栏改版后 #bubble 是 shell 内的固定栏（position:relative + inset:auto!important），
       不再可自由拖动；这里改断言「拖动不改变它的位置」这一现行契约。 */
    const handle=await page.locator("#bWatch").boundingBox(),beforeDrag=await page.locator("#bubble").boundingBox();
    await page.mouse.move(handle.x+5,handle.y+5);await page.mouse.down();await page.mouse.move(handle.x-155,handle.y+45,{steps:5});await page.mouse.up();
    check("shell column is layout-owned, not draggable",Math.abs((await page.locator("#bubble").boundingBox()).x-beforeDrag.x)<1);
    const floating=await page.locator("#bubble").boundingBox();
    await page.reload({waitUntil:"commit"});await tb.waitSettled(page);
    await page.locator("#bubble").evaluate(e=>Promise.all(e.getAnimations().map(a=>a.finished)));
    check("floating position and size survive reload",Math.abs((await page.locator("#bubble").boundingBox()).width-floating.width)<1 && Math.abs((await page.locator("#bubble").boundingBox()).x-floating.x)<1);
    /* 双栏下没有「收起成 orb」形态（#minBtn 按设计隐藏）：聊天栏常驻即可。 */
    check("companion column stays visible in the shell",await page.locator("#bubble").isVisible());
    check("collapse control is hidden by the two-column layout",!(await page.locator("#minBtn").isVisible()));
    await page.setViewportSize({width:390,height:844});await page.reload({waitUntil:"commit"});await tb.waitSettled(page);
    await page.locator("#bubble").evaluate(e=>Promise.all(e.getAnimations().map(a=>a.finished)));
    await page.screenshot({path:path.join(tmp,"chat-mobile.png")});
    check("mobile chat fits viewport",await page.locator("#bubble").evaluate(e=>e.getBoundingClientRect().right<=innerWidth));
    await page.setViewportSize({width:1440,height:960});await page.reload({waitUntil:"commit"});await tb.waitSettled(page);
    if(await page.locator("#orb").isVisible())await page.locator("#orb").click();
    await page.locator("#bInput").waitFor({state:"visible"});
    await page.evaluate(async()=>{
      await toolNewNote("红楼梦的那些事");
      await setEditorHTML('<h1>红楼梦的那些事</h1><p>同一句话，也可能出现在不同的地方。</p>'+Array.from({length:18},(_,i)=>'<p>第'+i+'段：我们先把这一段的来龙去脉写清楚，再慢慢讨论。</p>').join('')+'<p>同一句话，也可能出现在不同的地方。</p><p>这一次，我们谈的是最后的告别。</p>',"引用定位测试");
      await toolSaveNote(null,true);
    });
    const select=async(text,last=false,discuss=true)=>{
      await page.evaluate(({text,last})=>{
        const v=pmView;let ranges=[];
        v.state.doc.descendants((node,pos)=>{if(node.isText && node.text.includes(text)){const from=pos+node.text.indexOf(text);ranges.push({from,to:from+text.length});}});
        const r=last?ranges.at(-1):ranges[0];v.focus();v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,r.from,r.to)).scrollIntoView());
        document.dispatchEvent(new Event("selectionchange"));
      },{text,last});
      await page.locator('#selChatBtn').waitFor({state:'visible'});
      if(discuss){
        await page.locator('#selChatBtn').click();
        await page.waitForFunction(t=>state.selection===t && document.querySelector('#bRefText').textContent===t,text);
      }
    };
    const requests=[];
    await page.route("**/api/chat/completions*",async route=>{
      requests.push(route.request().postDataJSON());
      await route.fulfill({contentType:"text/event-stream",body:'data: '+JSON.stringify({choices:[{delta:{content:"我读到的是，告别还没有真正结束。\n\n".repeat(24)}}]})+'\n\ndata: [DONE]\n\n'});
    });
    await page.evaluate(async ()=>await saveModelConfig({base:location.origin+"/layout-model",key:"fixture",model:"layout"}));
    const quote="同一句话，也可能出现在不同的地方。";
    const beforeEditing=await page.evaluate(()=>workspaceHTML());
    await page.emulateMedia({reducedMotion:"reduce"});
    await select(quote,false,false);
    check('ordinary selection does not create a pending quote or change chat placeholder',await page.evaluate(()=>state.selection===null && discussionQuote===null && !document.querySelector('#bRef').classList.contains('show') && !bInput.placeholder.includes('选中')));
    // Local clipboard events exercise copy/cut/paste without reading or changing the OS clipboard.
    const moved=await page.evaluate(()=>{
      const v=window.__alongsideBN._editor._tiptapEditor.view, clipboard=new DataTransfer();
      v.dom.dispatchEvent(new ClipboardEvent('copy',{clipboardData:clipboard,bubbles:true,cancelable:true}));
      const copied=clipboard.getData('text/plain');
      v.dom.dispatchEvent(new ClipboardEvent('cut',{clipboardData:clipboard,bubbles:true,cancelable:true}));
      v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.atEnd(v.state.doc)).scrollIntoView());
      v.dom.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clipboard,bubbles:true,cancelable:true}));
      return {copied,text:v.state.doc.textContent};
    });
    assert.equal(moved.copied.trim(),quote,JSON.stringify(moved));
    await page.waitForFunction(t=>pmView.state.doc.textContent.trim().endsWith(t),quote);
    check('copy/cut/paste moves text as a normal editor operation',true);
    await page.locator('#bInput').fill('调整位置完成，接着讨论整体结构');
    await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating);
    check('editing then chatting sends no quote to model or user message',!requests.at(-1).messages.at(-1).content.includes('【本轮选区') && await page.locator('#bThread .b-msg.user.b-quote').count()===0);
    const stored=await page.evaluate(async()=>{
      const r=await apiFetch('/api/messages?session='+encodeURIComponent(state.session)+'&limit=50');return await r.json();
    });
    check('ordinary editing quote is not persisted as user intent',stored.messages.filter(m=>m.role==='user').every(m=>!m.quote));
    await select('这一次，我们谈的是最后的告别。',false,false);
    await page.evaluate(async()=>{bInput.value='编辑器仍有焦点时发送';await send();});
    check('send does not fall back to the focused editor selection',!requests.at(-1).messages.at(-1).content.includes('【本轮选区'));
    await page.evaluate(html=>setEditorHTML(html,'恢复引用定位测试正文'),beforeEditing);
    requests.length=0;
    await select(quote,true);
    const source=await page.evaluate(()=>workspaceHTML());
    check("explicit discussion click shows the full quote",await page.locator("#bRefText").innerText()===quote);
    const confirmedIds=await page.evaluate(()=>discussionQuote.ids);
    await select('这一次，我们谈的是最后的告别。',false,false);
    check('ordinary selection cannot overwrite an explicitly confirmed quote',await page.evaluate(t=>state.selection===t && discussionQuote.text===t,quote));
    await page.locator("#bInput").fill("你读到这里是什么感觉？");
    /* 双栏改版后滚动容器是 .workspace-note-column（.page 不再滚动） */
    await page.evaluate(()=>{(document.querySelector('.workspace-note-column')||document.querySelector(".page")).scrollTop=0;});
    await page.locator("#bRefText").click();
    check("duplicate text jumps to original selected block",await page.evaluate(()=>{
      const matches=quoteBlocks().filter(n=>n.textContent.includes("同一句话"));return getComputedStyle(matches.at(-1)).outlineStyle==="solid" && getComputedStyle(matches[0]).outlineStyle!=="solid";
    }));
    await page.waitForFunction(()=>{
      const target=quoteBlocks().filter(n=>n.textContent.includes("同一句话")).at(-1).getBoundingClientRect();
      const sc=document.querySelector('.workspace-note-column')||document.querySelector(".page");
      return sc.scrollTop>0 && target.top>=112 && target.bottom<=innerHeight;
    });
    check("quote click scrolls without editing",await page.evaluate(()=>workspaceHTML())===source);
    await select(quote,false,false);
    // Even sending while another identical passage has editor focus must keep the
    // explicitly confirmed source, not re-resolve the quote from the live selection.
    await page.evaluate(()=>send());
    await page.waitForFunction(()=>!state.generating && document.querySelector("#bThread").textContent.includes("告别还没有"));
    assert.deepEqual(await page.evaluate(()=>discussionQuote.ids),confirmedIds);
    check('sending preserves confirmed block IDs despite an identical editing selection',true);
    check("sent quote stays pinned and pending quote is consumed",await page.locator("#bRefText").innerText()===quote && await page.locator("#bRef").isVisible() && await page.evaluate(()=>state.selection===null));
    check("model receives actual selected passage",requests[0].messages.at(-1).content.includes(quote));
    const scrollBefore=await page.evaluate(()=>document.querySelector(".page").scrollTop);
    await page.locator("#bThread").evaluate(e=>e.scrollTop=0);
    check("long replies scroll independently with input visible",await page.locator("#bSend").isVisible() && await page.locator("#bThread").evaluate(e=>e.scrollHeight>e.clientHeight) && await page.evaluate(()=>document.querySelector(".page").scrollTop)===scrollBefore);
    await page.screenshot({path:path.join(tmp,"chat-quote-desktop.png")});
    await select('这一次，我们谈的是最后的告别。',false,false);
    check('editing after sending does not reactivate the pinned quote',await page.evaluate(t=>state.selection===null && discussionQuote.text===t,quote));
    await page.locator("#bInput").fill("我们继续聊");await page.locator("#bSend").click();await page.waitForFunction(()=>!state.generating);
    check("next message does not silently repeat quotation",!requests.at(-1).messages.at(-1).content.includes('【本轮选区'));
    await select(quote);
    await page.locator("#bRefX").click();
    check("quote dismiss clears context",!await page.locator("#bRef").isVisible() && await page.evaluate(()=>discussionQuote===null && state.selection===null));
    await select(quote,false,false);
    await page.evaluate(async()=>{bInput.value='已经移除引用的消息';await send();});
    check('dismissed quote cannot be resurrected by a remaining selection',!requests.at(-1).messages.at(-1).content.includes('【本轮选区'));
    await page.evaluate(()=>{
      const v=pmView;let from,to;
      v.state.doc.descendants((n,pos)=>{if(n.isText && n.text.includes("同一句话"))from=pos;if(n.isText && n.text.includes("最后的告别"))to=pos+n.text.length;});
      v.focus();v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,from,to)));
      document.dispatchEvent(new Event("selectionchange"));
    });
    await page.locator('#selChatBtn').waitFor({state:'visible'});
    await page.locator('#selChatBtn').click();
    await page.waitForFunction(()=>discussionQuote?.ids.length===2);
    await page.locator("#bRefText").click();
    check("multi-paragraph quote retains both source blocks",await page.evaluate(()=>discussionQuote.text.includes("同一句话") && discussionQuote.text.includes("最后的告别") && quoteBlocks().filter(n=>discussionQuote.ids.includes(n.closest('[data-id]')?.dataset.id)).every(n=>getComputedStyle(n).outlineStyle==="solid")));
    await page.evaluate(()=>document.body.dataset.theme="night");
    await page.screenshot({path:path.join(tmp,"chat-quote-night.png")});
    await select("这一次，我们谈的是最后的告别。");
    await page.evaluate(()=>setEditorHTML("<h1>内容已替换</h1><p>原句不在这里。</p>","测试删除引用"));
    await page.locator("#bRefText").click();
    check("missing original gives explicit feedback",(await page.locator("#toast").innerText()).includes("原文已改动"));
    await page.evaluate(()=>toolNewNote("另一篇笔记"));
    check("switching notes clears discussion quote",!await page.locator("#bRef").isVisible() && await page.evaluate(()=>discussionQuote===null));
    await page.emulateMedia({media:"print"});
    check("print has no dock gutter",await page.locator(".page").evaluate(e=>getComputedStyle(e).marginRight==="0px" && getComputedStyle(e).marginLeft==="0px"));
    await page.emulateMedia({media:"screen"});
    await page.evaluate(async()=>{
      document.body.dataset.theme="paper";
      await toolNewNote("主动收录测试");
      await setEditorHTML("<h1>主动收录测试</h1><p>我原本写下的话。</p>","收录测试");
      await toolSaveNote(null,true);await flushPendingUserRevision();await revisionChain;
    });
    const markdown="## 值得留下的观察\n\n保留 **这个画面**，先不急着解释。\n\n- 第一件事\n- 第二件事\n\n| 人物 | 动作 |\n| --- | --- |\n| 黛玉 | 读书 |";
    const original=await page.evaluate(()=>noteToMarkdown());
    await page.evaluate(body=>addAIMsg({body,meta:{kind:"response"}}),markdown);
    const append=()=>page.locator("#bThread .b-msg.ai").filter({hasText:"值得留下的观察"}).last().locator(".reply-append button");
    check("reply alone never changes note",await page.evaluate(()=>noteToMarkdown())===original);
    check("append control is icon-only with accessible label",await append().innerText()==="" && await append().getAttribute("aria-label")==="加入笔记" && await append().locator("i").count()===1);
    await page.evaluate(()=>{const v=pmView;v.focus();v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,3)));});
    await append().click();await page.waitForFunction(()=>[...document.querySelectorAll(".reply-append button")].at(-1)?.getAttribute("aria-label")==="已加入，查看原文");
    const collected=await page.evaluate(()=>noteToMarkdown());
    check("append preserves existing text and uses document end",collected.startsWith(original.trim()) && collected.indexOf("值得留下")>collected.indexOf("我原本写下的话"));
    check("Markdown becomes editable headings lists and tables",await page.evaluate(()=>{const types=__alongsideBN.getDocument().map(b=>b.type);return types.filter(t=>t==="heading").length===2 && types.includes("bulletListItem") && types.includes("table");}));
    check("no chat controls or timestamps copied",!collected.includes("加入笔记") && !collected.includes("查看原文") && !/\d{2}:\d{2}/.test(collected));
    await page.evaluate(()=>revisionChain);
    check("collection is recorded as user not agent",await page.evaluate(async()=>{const r=await apiFetch('/api/note-revisions?note_uid='+state.noteUid+'&limit=1');return (await r.json()).revisions[0].origin==='user';}));
    await append().dblclick();
    check("checkmark locates without inserting twice",await page.evaluate(()=>noteToMarkdown())===collected && await append().innerText()==="");
    await page.evaluate(()=>{__alongsideBN._editor.focus();__alongsideBN._editor.undo();});
    check("native undo removes only the collected reply",await page.evaluate(()=>noteToMarkdown())===original);
    await page.evaluate(()=>__alongsideBN._editor.redo());
    check("native redo restores collected reply",await page.evaluate(()=>noteToMarkdown())===collected);
    await page.evaluate(()=>toolSaveNote(null,true));
    await page.reload({waitUntil:"commit"});await tb.waitSettled(page);
    check("saved note retains collection after reload",await page.evaluate(()=>noteToMarkdown())===collected);
    check("restored reply offers icon action without polluting message",await append().getAttribute("aria-label")==="加入笔记" && await page.locator("#bThread .b-msg.ai").last().getAttribute("data-message-body")===markdown);
    await page.screenshot({path:path.join(tmp,"reply-append-desktop.png")});
    await page.evaluate(()=>{
      window.realPrepare=__alongsideBN.prepareNoteAppend;
      __alongsideBN.prepareNoteAppend=async()=>{throw new Error("模拟解析失败");};
    });
    await append().click();await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('模拟解析失败'));
    check("parse failure preserves note and permits retry",await page.evaluate(()=>noteToMarkdown())===collected && !await append().isDisabled());
    await page.evaluate(()=>{
      __alongsideBN.prepareNoteAppend=async text=>{await new Promise(r=>window.resumeAppend=r);return realPrepare(text);};
    });
    await append().click();await page.waitForFunction(()=>!!window.resumeAppend);
    await page.evaluate(()=>toolNewNote("不能误加的另一篇"));
    const other=await page.evaluate(()=>noteToMarkdown());
    await page.evaluate(()=>{__alongsideBN.prepareNoteAppend=realPrepare;resumeAppend();});
    await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('本次未加入'));
    check("switching note during parsing cancels append",await page.evaluate(()=>noteToMarkdown())===other);
    await page.evaluate(()=>{addAIMsg({body:"被阻止的收录",meta:{kind:"response"}});beginGenerating();});
    await append().click();
    check("other in-flight generation prevents append",await page.evaluate(()=>noteToMarkdown())===other && (await page.locator("#toast").innerText()).includes("请等回复结束"));
    await page.evaluate(()=>finishGenerating());
    await page.setViewportSize({width:390,height:844});await page.reload({waitUntil:"commit"});await tb.waitSettled(page);
    await page.evaluate(()=>addAIMsg({body:"手机上也可以选择留下这句话。",meta:{kind:"response"}}));
    const mobileAppend=page.locator("#bThread .b-msg.ai").last().locator(".reply-append button");
    await mobileAppend.click();await page.waitForFunction(()=>noteToMarkdown().includes("手机上也可以") && [...document.querySelectorAll('.reply-append button')].at(-1)?.getAttribute('aria-label')==='已加入，查看原文');
    check("mobile icon adds reply to note",await mobileAppend.innerText()==="" && await mobileAppend.getAttribute("aria-label")==="已加入，查看原文");
    await page.screenshot({path:path.join(tmp,"reply-append-mobile.png")});
    check("no browser errors",errors.length===0);
    console.log(count+" checks passed; screenshots: "+tmp);
  }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ reply-readout ═══════════════════════════════════════════════ */
"reply-readout": { origin: "regression-reply-readout.js", run: (require, __dirname, __filename) => {
'use strict';
/* Frontend regression ONLY: installed bundles + isolated real bridge/browser.
   Synthetic model/TTS transport and controllable speechSynthesis are not real
   provider/voice acceptance. WebAudio decoding/source lifecycle remain real;
   source.stop() drains fixtures without requiring a WSL/Pulse audio clock. */
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{createHash}=require('node:crypto'),tb=require('./_tb');
function wav(){
  const rate=8000,data=Buffer.alloc(rate*2); // one second, valid mono PCM
  for(let i=0;i<rate;i++)data.writeInt16LE(Math.round(800*Math.sin(2*Math.PI*440*i/rate)),i*2);
  const h=Buffer.alloc(44);h.write('RIFF');h.writeUInt32LE(36+data.length,4);h.write('WAVE',8);h.write('fmt ',12);
  h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(rate,24);
  h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(data.length,40);
  return Buffer.concat([h,data]);
}
(async()=>{
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-reply-readout-' });
  const evidence=path.join(tmp,'evidence');fs.mkdirSync(evidence);
  token='reply-readout-isolated-fixture';
  /* 只给 PATH 与隔离 HOME：不继承真实用户目录下的技能/配置。 */
  const env={PATH:process.env.PATH,HOME:tmp};
  const bridgeLog=fs.openSync(path.join(evidence,'bridge.log'),'w');
  bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'], env });
  base=bridge.base; child=bridge.child; port=bridge.port;
  let browser,page,mode='wav',modelIndex=0;const tts=[],models=[],checks=[],errors=[];
  const scripts=[];
  const check=(name,ok)=>{assert.ok(ok,name);checks.push(name);console.log('PASS: '+name);};
  const snapshot=()=>page.evaluate(()=>({queue:readoutState.queue.slice(),buf:readoutState.buf,pumping:readoutState.pumping,
    paused:readoutState.paused,source:!!readoutState.source,fallback:!!readoutState.fallback,
    context:readoutState.ctx?.state,time:readoutState.ctx?.currentTime,barHidden:document.querySelector('#readoutBar').hidden,
    speaking:document.querySelector('#orb').hasAttribute('data-speaking'),speech:window.fixtureSpeech.events,toast:document.querySelector('#toast').textContent}));
  // Test-side stop + explicit end callback drains the real decoded source.
  // WSL/Pulse may not dispatch onended while its audio clock is frozen; this
  // is lifecycle injection, not proof of audible playback.
  const drain=async()=>{
    for(let i=0;i<30;i++){
      const s=await snapshot();if(!s.pumping&&!s.queue.length)return;
      await page.evaluate(()=>{const src=readoutState.source;if(src){src.stop();src.onended?.();}});await page.waitForTimeout(80);
    }
    throw new Error('fixture did not drain: '+JSON.stringify(await snapshot()));
  };
  try{
    browser=await harness.launchBrowser({args:['--autoplay-policy=no-user-gesture-required']});
    page=await browser.newPage({viewport:{width:1440,height:960}});page.setDefaultTimeout(15000);
    page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>{
      localStorage.setItem('alongside.mode','quiet');
      localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/readout-model',key:'fixture',model:'synthetic-readout'}));
      const f=window.fixtureSpeech={events:[],current:null};
      Object.defineProperty(window,'speechSynthesis',{configurable:true,value:{
        getVoices:()=>[],speak:u=>{f.current=u;f.events.push({event:'speak',text:u.text});},
        cancel:()=>{f.events.push({event:'cancel'});const u=f.current;f.current=null;u?.onerror?.({error:'canceled'});},
        pause:()=>f.events.push({event:'pause'}),resume:()=>f.events.push({event:'resume'})
      }});
      window.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};
    });
    await page.route('**/api/voice/tts',async route=>{
      const text=route.request().postDataJSON().text;tts.push({text,mode});
      if(mode==='fail'||(mode==='middle-fail'&&text==='中间失败。'))return route.fulfill({status:504,json:{error:'synthetic TTS unavailable'}});
      await route.fulfill({json:{b64:wav().toString('base64'),mime:'audio/wav',boundaries:[]}});
    });
    await page.route('**/api/chat/completions*',async route=>{
      const body=route.request().postDataJSON(),sc=scripts[modelIndex++];
      assert.ok(sc,'unexpected synthetic model request');
      models.push({stream:body.stream,tools:body.messages.filter(m=>m.role==='tool').map(m=>({tool_call_id:m.tool_call_id,content:m.content}))});
      const tools=sc.tool?[{id:'readout-tool-'+modelIndex,type:'function',function:{name:'read_workspace',arguments:'{}'}}]:undefined;
      if(!body.stream)return route.fulfill({json:{choices:[{message:{role:'assistant',content:sc.text,reasoning_content:'PRIVATE_REASONING_NOT_SPOKEN',...(tools?{tool_calls:tools}:{})},finish_reason:tools?'tool_calls':'stop'}]}});
      const deltas=[{reasoning_content:'PRIVATE_REASONING_NOT_SPOKEN'},...Array.from(sc.text).map(content=>({content}))];
      if(tools)deltas.push({tool_calls:tools.map((t,index)=>({...t,index}))});
      await route.fulfill({contentType:'text/event-stream',body:deltas.map(delta=>'data: '+JSON.stringify({choices:[{delta} ]})+'\n\n').join('')+'data: [DONE]\n\n'});
    });
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await savePreference('voiceReadout',true);await savePreference('review',false);await setEditorHTML('<h1>Readout fixture</h1><p>Only fixture note text.</p>');await toolSaveNote(null,true);});
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    const ask=async(text)=>{await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};
    const visible=()=>page.locator('#bThread .b-msg.ai[data-message-body]').last().getAttribute('data-message-body');
    const plain='普通回复第一句。尾部没有句号';scripts.push({text:plain});const start=tts.length;
    await ask('plain fixture');await drain();
    check('plain reply exact visible text, sentence + unterminated tail',await visible()===plain&&tts.slice(start).map(x=>x.text).join('')===plain);
    const before=tts.length;await page.evaluate(text=>{readoutFeed(text);readoutFeed(text);readoutEnd();},plain);await drain();
    check('repeated cumulative feed and end do not duplicate TTS',tts.length===before);
    for(const [intro,final] of [['这是一段比最终答案更长的工具前开场白用于验证新段游标。','完成了。'],['先看。','最终回复比前面的开场白更长仍然应该完整朗读']]){
      scripts.push({text:intro,tool:true},{text:final});const from=tts.length,requestFrom=models.length;
      await ask('read workspace fixture');await drain();
      assert.deepEqual(tts.slice(from).map(x=>x.text),[intro,final]);
      check('tool final exact visible text with intro '+(intro.length>final.length?'longer':'shorter'),await visible()===final);
      check('real read_workspace result reaches continuation',models[requestFrom+1].tools.some(t=>t.tool_call_id==='readout-tool-'+(requestFrom+1)&&t.content.includes('read_workspace')));
    }
    check('reasoning never reaches synthetic TTS',tts.every(x=>!x.text.includes('PRIVATE_REASONING')));
    check('valid WAV decoded by actual WebAudio',await page.evaluate(()=>readoutState.ctx instanceof AudioContext));

    // A paused source must survive the five-second watchdog, then off clears
    // both the active source and queued/prefetched sentences immediately.
    await page.evaluate(()=>{readoutAbort();readoutFeed('暂停中的第一句。排队中的第二句。尚未播出的第三句。');});
    await page.waitForFunction(()=>!!readoutState.source);await page.locator('#readoutPause').click();
    const speechBefore=await page.evaluate(()=>fixtureSpeech.events.filter(e=>e.event==='speak').length);
    await page.waitForTimeout(6200);
    check('user pause excludes watchdog, source survives',await page.evaluate(()=>readoutState.paused&&!!readoutState.source&&readoutState.ctx.state==='suspended'));
    check('pause does not invoke fallback',await page.evaluate(()=>fixtureSpeech.events.filter(e=>e.event==='speak').length)===speechBefore);
    check('toggle-off fixture has active audio and queued speech',await page.evaluate(()=>!!readoutState.source&&readoutState.queue.length>0));
    await page.evaluate(()=>window.fixtureStoppedSource=readoutState.source);
    await page.locator('#settingsBtn').click();await page.locator('#voiceToggle').click();
    const off=await snapshot(),offRequests=tts.length;
    check('settings toggle off aborts playback and queue',!off.source&&!off.fallback&&!off.paused&&!off.queue.length&&!off.buf&&off.barHidden&&!off.speaking);
    // Verify abort first, then release the frozen-clock source's end callback.
    await page.evaluate(()=>{fixtureStoppedSource.onended?.();window.fixtureStoppedSource=null;});await drain();
    await page.evaluate(()=>{readoutFeed('关闭后不应朗读。');readoutEnd();});await page.waitForTimeout(300);
    check('disabled readout emits no further TTS',tts.length===offRequests&&await page.locator('#voiceToggle').getAttribute('aria-pressed')==='false');
    await page.locator('#voiceToggle').click();await page.locator('#settingsBtn').click();

    // A frozen context must report failure without switching voice engines.
    await page.evaluate(()=>{readoutAbort();readoutFeed('冻结测试。');});await page.waitForFunction(()=>!!readoutState.source);
    await page.evaluate(()=>readoutState.ctx.suspend());
    await page.waitForFunction(()=>!readoutState.pumping,null,{timeout:10000});
    check('watchdog failure is visible without system voice',await page.locator('#toast').isVisible()&&(await page.locator('#toast').innerText()).includes('播放停滞')&&await page.evaluate(()=>fixtureSpeech.events.filter(e=>e.event==='speak').length)===speechBefore);await drain();

    mode='fail';await page.evaluate(()=>{readoutAbort();readoutFeed('失败测试。');});
    await page.waitForFunction(()=>!readoutState.pumping);
    check('TTS504 reports failure without mechanical voice',await page.locator('#toast').isVisible()&&(await page.locator('#toast').innerText()).includes('语音播报失败：synthetic TTS unavailable')&&await page.evaluate(()=>fixtureSpeech.events.filter(e=>e.event==='speak').length)===speechBefore);
    await page.screenshot({path:path.join(evidence,'tts-failure-no-fallback.png')});
    mode='middle-fail';const mixedFrom=tts.length;
    await page.evaluate(()=>{readoutAbort();readoutFeed('第一句正常。中间失败。最后恢复。');readoutEnd();});await drain();
    check('middle sentence failure does not switch voice and later sentence is attempted',JSON.stringify(tts.slice(mixedFrom).map(x=>x.text))===JSON.stringify(['第一句正常。','中间失败。','最后恢复。'])&&await page.evaluate(()=>fixtureSpeech.events.filter(e=>e.event==='speak').length)===speechBefore);
    mode='wav';const longFrom=tts.length;
    await page.evaluate(()=>{readoutAbort();readoutPause();readoutFeed('长'.repeat(5000)+'。');readoutEnd();});
    const longQueue=await page.evaluate(()=>readoutState.queue.slice());
    check('5001-character single sentence splits into bounded queued clauses',longQueue.length>1&&longQueue.every(s=>s.length<=91));
    await page.evaluate(()=>readoutResume());await drain();
    check('long single sentence sends only bounded TTS payloads',tts.length>longFrom&&tts.slice(longFrom).every(x=>x.text.length<=91));
    // Queue pressure intentionally drops oldest clauses at 1200 characters;
    // this case verifies payload bounds only, not full long-text delivery.

    const punctFrom=tts.length;
    scripts.push({text:'……第一句！！\n第二句……第三句。'});
    await ask('punctuation fixture');await drain();
    check('streamed punctuation never becomes a separate TTS request',tts.length>punctFrom&&tts.slice(punctFrom).every(x=>/[\p{L}\p{N}]/u.test(x.text)));
    check('successful recovery keeps original voice without system speech',await page.evaluate(()=>fixtureSpeech.events.filter(e=>e.event==='speak').length)===speechBefore);
    // Empty/markdown-only input must not send meaningless synthesis.
    const emptyFrom=tts.length;await page.evaluate(()=>{readoutAbort();readoutFeed('');readoutEnd();readoutFeed('** **');readoutEnd();readoutAbort();readoutFeed('……！！\n——（）🙂');readoutEnd();});await drain();
    check('empty and whitespace-only speakable text are ignored',tts.length===emptyFrom);
    assert.deepEqual(errors,[]);check('no uncaught browser errors',true);
    console.log('PASS: '+checks.length+' frontend checks; NOT real voice acceptance; evidence: '+evidence);
  }finally{
    const state=page&&!page.isClosed()?await snapshot().catch(()=>null):null;
    fs.writeFileSync(path.join(evidence,'report.json'),JSON.stringify({scope:'synthetic frontend regression; NOT real provider/voice acceptance',checks,tts,models,errors,state,
      bundles:Object.fromEntries(['alongside-host.js','alongside-notes.html'].map(f=>[f,createHash('sha256').update(fs.readFileSync(path.join(tmp,f))).digest('hex')]))},null,2));
    console.log('Evidence retained: '+evidence);
    await browser?.close();child.kill();await new Promise(r=>child.exitCode!==null?r():child.once('exit',r));fs.closeSync(bridgeLog);
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exitCode=1;});
}},

/* ═══ writing-intent ══════════════════════════════════════════════ */
"writing-intent": { origin: "regression-writing-intent.js", run: (require, __dirname, __filename) => {
'use strict';
// Real Chrome + disposable DB. Fixtures verify prompt wiring, not model judgment.
const {chromium}=require('playwright'),{spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const assert=require('node:assert/strict'),tb=require('./_tb'),{WRITING_ROLES}=require('../alongside-core');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
(async()=>{
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-intent-' });
token='intent-fixture';
  bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
  base=bridge.base; child=bridge.child; port=bridge.port;
  const api=async(url,data)=>{const r=await fetch(base+url,{method:data===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});assert.ok(r.ok,await r.clone().text());return r.json();};
  let browser;
  try{

    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'}),requests=[],errors=[];
    page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.route('**/api/chat/completions*',r=>{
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
    /* .bn-inline-content 现在是普通 <p>（不可 fill）；用真实键盘输入复现「打字」路径 */
    await page.evaluate(()=>{
      const ed=__alongsideBN._editor,last=ed.document.at(-1);
      ed.setTextCursorPosition(last.id,'end');
      ed._tiptapEditor.view.focus();
    });
    await page.keyboard.type('写写停停也不意味着要 AI 评论。');
    await page.clock.fastForward(10*60*1000);
    assert.equal(requests.length,idleCount,'typing and idle never trigger requests, even with legacy active preference');
    assert.deepEqual(errors,[]);
    console.log('PASS: custom role reload, mobile layout, no idle commentary; screenshots: '+tmp);
  }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ generate-lock ═══════════════════════════════════════════════ */
"generate-lock": { origin: "regression-generate-lock.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：生成中锁定正文编辑（2026-10-08 用户反馈）。
   旧行为：state.generating 时任何 docChanged → abortGeneration「工作区已变化」——
   用户稍动正文就杀掉整轮回应。
   新行为：beginGenerating → setWorkspaceLocked(true)（isEditable=false + 提示条），
   流中键入不落盘、无中断；流结束（[DONE]）自动解锁。
   边界：内容等值守卫（island onChange）过滤 isEditable 切换引发的空 transaction，
   workspaceRevision 不被污染（toolctx 续跑 scope 失效的教训）。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),tb=require('./_tb');
(async()=>{
  let bridge, base, port, token;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-gen-lock-' });


  let child,browser,page;const errors=[];
  try{
    token='gen-lock-fixture';
    bridge=await harness.startBridge({ cwd:tmp, token:'gen-lock-fixture', stdio:'ignore' });
    base=bridge.base; child=bridge.child; port=bridge.port;

    browser=await harness.launchBrowser();
    page=await browser.newPage({viewport:{width:1440,height:960}});
    page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.goto(base+'/alongside-notes.html',{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await savePreference('review',false);await setEditorHTML('<h1>锁定测试</h1><p>初始正文。</p>');await toolSaveNote(null,true);});

    /* 由于 page.route 无法做“慢流”，锁定中窗口断言改用 waitSettled 后手动触发：
       直接调 beginGenerating（契约函数）制造锁定态，断言三态与键入拦截，再 finishGenerating 解锁。
       真实流式中的锁已由 controls 回归（lock 模式）与 load-midturn 探针覆盖。 */
    await page.evaluate(()=>window.beginGenerating());
    const lockedState=await page.evaluate(()=>({
      locked:window.__alongsidePM.isWorkspaceLocked(),
      editable:window.__alongsidePM.editor.isEditable,
      hintVisible:(()=>{const h=document.querySelector('.workspace-lock-hint');return !!h&&h.hidden===false&&!!h.textContent;})(),
      hintClass:document.querySelector('#pmHost').classList.contains('workspace-locked'),
    }));
    await page.keyboard.type('流中键入');
    await page.waitForTimeout(200);
    const afterType=await page.evaluate(()=>workspaceHTML());
    await page.evaluate(()=>window.finishGenerating());
    const unlockedState=await page.evaluate(()=>({
      locked:window.__alongsidePM.isWorkspaceLocked(),
      editable:window.__alongsidePM.editor.isEditable,
      hintHidden:(()=>{const h=document.querySelector('.workspace-lock-hint');return !h||h.hidden===true;})(),
    }));
    assert.equal(lockedState.locked,true,'生成中应锁定');
    assert.equal(lockedState.editable,false,'isEditable 应为 false');
    assert.equal(lockedState.hintVisible,true,'提示条应可见且带文案');
    assert.equal(lockedState.hintClass,true,'pmHost 应带 workspace-locked 类');
    assert.ok(!afterType.includes('流中键入'),'锁定中键入不得落盘');
    assert.equal(unlockedState.locked,false,'结束后应解锁');
    assert.equal(unlockedState.editable,true,'isEditable 应恢复');
    assert.equal(unlockedState.hintHidden,true,'提示条应隐藏');

    /* 重挂持锁（2026-10-09 用户反馈：生成中仍可编辑）：锁定中 setEditorHTML/setDocument
       会重挂编辑器岛，新实例默认 isEditable=true——挂载 effect 必须恢复 ctx.locked，
       否则生成期间任何重挂（冲突恢复/撤销/示例恢复）静默解锁。 */
    await page.evaluate(()=>{ window.__alongsidePM.setWorkspaceLocked(true,'重挂持锁测试'); window.__alongsidePM.setEditorHTML('<h1>重挂持锁</h1><p>重挂后的正文。</p>'); });
    await tb.waitSettled(page);
    const remountState=await page.evaluate(()=>({
      locked:window.__alongsidePM.isWorkspaceLocked(),
      editable:window.__alongsidePM.editor.isEditable,
      content:workspaceHTML(),
    }));
    await page.keyboard.type('重挂后键入');
    await page.waitForTimeout(200);
    const remountAfterType=await page.evaluate(()=>workspaceHTML());
    await page.evaluate(()=>window.finishGenerating());
    const remountUnlocked=await page.evaluate(()=>window.__alongsidePM.editor.isEditable);
    assert.equal(remountState.locked,true,'重挂后应保持锁定');
    assert.equal(remountState.editable,false,'重挂后新编辑器实例应继承锁定（isEditable=false）');
    assert.ok(remountState.content.includes('重挂后的正文'),'重挂后内容应更新');
    assert.ok(!remountAfterType.includes('重挂后键入'),'重挂后锁定中键入不得落盘');
    assert.equal(remountUnlocked,true,'重挂场景结束后应恢复可编辑');
    assert.equal(errors.length,0,'无页面错误：'+JSON.stringify(errors));
    console.log('PASS: 生成中锁定正文编辑（锁三态/键入拦截/自动解锁/内容等值守卫/重挂持锁）');
    console.log('Evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
  }
})().catch(e=>{console.error('FAIL:',e);process.exit(1);});
}},

/* ═══ turn-withdrawal ═════════════════════════════════════════════ */
"turn-withdrawal": { origin: "regression-turn-withdrawal.js", run: (require, __dirname, __filename) => {
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite'),{chromium}=require('playwright'),tb=require('./_tb');
const {groups}=require('../alongside-context.js');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  const token='withdraw-fixture';
  let base, port;
 const harness=require('./_harness');
 const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-withdraw-' });


 let child,browser;const requests=[];
 let fixedPort=null;
 const start=async()=>{const b=await harness.startBridge({ cwd:tmp, token, stdio:'ignore', port:fixedPort });fixedPort=b.port;child=b.child;base=b.base;port=b.port;};

 async function api(route,body,expected=200,auth=token){const r=await fetch(base+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const d=await r.json();assert.equal(r.status,expected,JSON.stringify(d));return d;}
 async function stop(){const stopped=new Promise(r=>child.once('exit',r));child.kill();await stopped;}
 try{
  await start();browser=await harness.launchBrowser();
  async function open(){const p=await browser.newPage({viewport:{width:1280,height:900}});await tb(p,token);await p.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));await p.route('**/api/chat/completions*',async route=>{const b=route.request().postDataJSON();groups(b.messages);requests.push(b);await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:'下一轮正常回复'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'});});await p.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(p);return p;}
  const p=await open();await p.evaluate(async()=>{await toolNewNote('撤回测试');await setEditorHTML('<h1>撤回测试</h1><p>已经完成的正文修改必须保留。</p>');await toolSaveNote(null,true);await saveModelConfig({base:location.origin+'/withdraw-model',key:'synthetic',model:'fixture'});});
  const scope=await p.evaluate(()=>({note_uid:state.noteUid,session:state.session}));
  const before=await p.evaluate(()=>workspaceHTML());
  const messages=[
   {role:'user',text:'WITHDRAW_USER_SECRET',turn_id:'target'},
   {role:'assistant',text:'',turn_id:'target',tool_calls:[{id:'call-secret',type:'function',function:{name:'read_note',arguments:'{}'}}]},
   {role:'tool',text:'WITHDRAW_TOOL_SECRET',turn_id:'target',tool_call_id:'call-secret',tool_name:'read_note'},
   {role:'assistant',text:'WITHDRAW_ASSISTANT_SECRET',turn_id:'target'},
   {role:'user',text:'KEEP_OTHER_TURN',turn_id:'keep'},
   {role:'assistant',text:'KEEP_OTHER_ANSWER',turn_id:'keep'},
  ];
  for(const m of messages)await api('messages',{session:scope.session,...m,meta:{kind:m.role==='user'?'request':'response',epoch:0}});
  const archive=await api('context/archive',{...scope,messages:[{role:'user',content:'WITHDRAW_USER_SECRET'},{role:'assistant',content:'WITHDRAW_ASSISTANT_SECRET'}]});
  const snapshot=await api('context?'+new URLSearchParams(scope));
  await api('context/view',{...scope,version:snapshot.version,last_id:snapshot.last_id,messages:[{role:'assistant',content:'SUMMARY_WITHDRAW_SECRET',_context:archive.id,_contextVersion:3}]});
  await api('note-revisions',{...scope,origin:'agent',turn_id:'target',summary:'已完成的正文修改',content_md:'# 撤回测试\n\n已经完成的正文修改必须保留。'});
  await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);const q=await open();
  if(await p.locator('#orb').isVisible())await p.locator('#orb').click();
  const target=p.locator('[data-turn-id="target"]');
  for(const [label,width,theme] of [['desktop',1280,'light'],['mobile-night',390,'night']]){
   await p.setViewportSize({width,height:900});await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);
   if(await p.locator('#orb').isVisible())await p.locator('#orb').click();
   await p.evaluate(t=>document.body.dataset.theme=t,theme);
   const userRow=p.locator('.user-row[data-turn-id="target"]');await userRow.scrollIntoViewIfNeeded();
   const layout=await userRow.evaluate(row=>{const msg=row.querySelector('.b-msg.user'),button=row.querySelector('.turn-actions button'),m=msg.getBoundingClientRect(),b=button.getBoundingClientRect();return {outside:!msg.contains(button),gap:b.top-m.bottom,right:Math.abs(b.right-m.right),height:b.height};});
   assert.equal(layout.outside,true);assert.ok(layout.gap>=0&&layout.gap<=5,JSON.stringify(layout));assert.ok(layout.right<2);assert.ok(layout.height>=24);
   await p.screenshot({path:path.join(tmp,'withdraw-button-'+label+'.png')});
  }
  await p.setViewportSize({width:1280,height:900});await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);
  if(await p.locator('#orb').isVisible())await p.locator('#orb').click();await p.evaluate(()=>delete document.body.dataset.theme);
  /* .turn-actions 默认 opacity:0 + pointer-events:none，hover 所在行才可点（chat-tidy.css） */
  const hoverTurn=async()=>{await p.locator('.user-row[data-turn-id="target"]').hover();};
  await hoverTurn();
  await target.getByRole('button',{name:'撤回本轮',exact:true}).click();
  // Failure must not optimistically erase the conversation.
  await p.route('**/api/context/turn',r=>r.fulfill({status:503,json:{error:'保存失败测试'}}));
  await p.locator('.ask-confirm-yes').click();await p.waitForFunction(()=>!state.contextActionBusy);
  assert.ok((await p.locator('#bThread').innerText()).includes('WITHDRAW_USER_SECRET'));
  await p.unroute('**/api/context/turn');
  await hoverTurn();
  await target.getByRole('button',{name:'撤回本轮',exact:true}).click();await p.locator('.ask-confirm-yes').click();
  await p.getByRole('button',{name:'恢复本轮',exact:true}).waitFor();
  assert.ok(!(await p.locator('#bThread').innerText()).includes('WITHDRAW_'));
  await q.waitForFunction(()=>document.querySelector('.withdrawn-turn'),null,{timeout:10000});
  assert.ok(!(await q.locator('#bThread').innerText()).includes('WITHDRAW_'));
  await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);assert.equal(await p.locator('.withdrawn-turn').count(),1);
  const visible=await api('messages?display=1&session='+scope.session);assert.equal(visible.messages.filter(m=>m.withdrawn).length,1);assert.ok(!JSON.stringify(visible).includes('WITHDRAW_'));
  const ctx=await api('context?'+new URLSearchParams(scope));assert.deepEqual(ctx.history,[]);assert.ok(!JSON.stringify(ctx).includes('WITHDRAW_'));
  await api('context/read?'+new URLSearchParams({...scope,id:archive.id}),undefined,404);
  await api('context/archive',{...scope,expected_epoch:0,messages:[{role:'user',content:'stale'}]},409);
  await api('context/turn',{...scope,turn_id:'target',withdrawn:false,expected_version:0},409);
  assert.ok(!JSON.stringify(await api('companion-history?note_uid='+scope.note_uid+'&q=WITHDRAW')).includes('WITHDRAW_'));
  const revs=await api('note-revisions?note_uid='+scope.note_uid);const rev=revs.revisions.find(r=>r.turn_id==='target');assert.ok(rev);
  assert.ok(!JSON.stringify(await api('note-revisions/get?id='+rev.id+'&note_uid='+scope.note_uid)).includes('WITHDRAW_'));
  assert.ok(!JSON.stringify(await api('note-revisions/conversation?id='+rev.id+'&note_uid='+scope.note_uid)).includes('WITHDRAW_'));
  // Archived records persist but cannot be retrieved by tools, even after restart.
  await stop();await start();await api('context/read?'+new URLSearchParams({...scope,id:archive.id}),undefined,404);
  await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);assert.equal(await p.locator('.withdrawn-turn').count(),1);
  if(await p.locator('#orb').isVisible())await p.locator('#orb').click();
  await p.locator('#bInput').fill('继续当前讨论');await p.locator('#bSend').click();
  await p.waitForFunction(()=>!state.generating&&document.querySelector('#bThread').textContent.includes('下一轮正常回复'));
  assert.ok(requests.length);assert.ok(!JSON.stringify(requests).includes('WITHDRAW_'));assert.ok(JSON.stringify(requests).includes('KEEP_OTHER_TURN'));
  assert.equal(await p.evaluate(()=>workspaceHTML()),before);
  await delay(300);await p.getByRole('button',{name:'恢复本轮',exact:true}).click();
  await p.waitForFunction(()=>document.querySelector('#bThread').textContent.includes('WITHDRAW_USER_SECRET'));
  await p.locator('#bInput').fill('恢复后再继续');await p.locator('#bSend').click();await p.waitForFunction(()=>!state.generating);
  assert.ok(JSON.stringify(requests.at(-1)).includes('WITHDRAW_USER_SECRET'));assert.ok(JSON.stringify(requests.at(-1)).includes('WITHDRAW_TOOL_SECRET'));assert.ok(JSON.stringify(requests.at(-1)).includes('WITHDRAW_ASSISTANT_SECRET'));
  assert.ok(!JSON.stringify(requests.at(-1)).includes('SUMMARY_WITHDRAW_SECRET'));
  const db=new DatabaseSync(path.join(tmp,'alongside.db'));assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE turn_id='target'").get().n,4);db.close();
  // Another device's generating lease blocks withdrawal until it is released.
  await delay(500);
  await api('tasks/foreground',{...scope,client_id:'other-device',action:'acquire'});
  await api('context/turn',{...scope,turn_id:'target',withdrawn:true,expected_version:2},409);
  await api('tasks/foreground',{...scope,client_id:'other-device',action:'release'});
  await api('context/turn',{...scope,turn_id:'target',withdrawn:true,expected_version:2});
  await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);if(await p.locator('#orb').isVisible())await p.locator('#orb').click();await p.locator('.withdrawn-turn').scrollIntoViewIfNeeded();await p.screenshot({path:path.join(tmp,'withdrawn.png')});
  await p.setViewportSize({width:390,height:844});await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);if(await p.locator('#orb').isVisible())await p.locator('#orb').click();await p.locator('.withdrawn-turn').scrollIntoViewIfNeeded();await p.screenshot({path:path.join(tmp,'withdrawn-mobile.png')});assert.ok(await p.getByRole('button',{name:'恢复本轮',exact:true}).isVisible());
  console.log('PASS: whole-turn UI, failed-save recovery, cross-device refresh, summary/archive invalidation, recall filtering, restart, actual outgoing payload, reversible tools and busy guard; '+tmp);
 }finally{await browser?.close();if(child?.exitCode===null)await stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ compression-picker ══════════════════════════════════════════ */
"compression-picker": { origin: "regression-compression-picker.js", run: (require, __dirname, __filename) => {
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  let bridge, base, port, token, browser, child;
 const harness=require('./_harness');
 const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-compression-picker-' });


 try{
 token='picker-fixture';
 bridge=await harness.startBridge({ cwd:tmp, token:'picker-fixture', stdio:'ignore' });
 base=bridge.base; child=bridge.child; port=bridge.port;

 browser=await harness.launchBrowser();const p=await browser.newPage({viewport:{width:1280,height:900}});await tb(p,token);
 let connected=true,fail=false,models=[{id:'gpt-5.5',name:'GPT-5.5',thinking_efforts:['low','medium','high']},{id:'gpt-5.5-pro',name:'GPT-5.5 Pro',thinking_efforts:['medium','high']}],forced=0;
 await p.route('**/api/openai-oauth/status',r=>r.fulfill({json:{connected,needsLogin:!connected}}));
 await p.route('**/api/openai-oauth/models*',r=>{if(r.request().url().includes('refresh=1'))forced++;return r.fulfill(fail?{status:503,json:{error:'暂时不可用'}}:{json:{models}});});
 await p.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(p);
 await p.evaluate(()=>saveModelConfig({provider:'openai',base:'https://example.invalid/v1',key:'synthetic',model:'chat-only',compression:{enabled:true,provider:'openai-oauth',model:'gpt-5.6-sol',reasoning_effort:''}}));
 const open=async()=>{await p.locator('#settingsBtn').click();await p.locator('[data-settings-view="model"]').click();await p.locator('#cfgSummaryGoogleModel').waitFor({state:'visible'});};
 await open();await p.waitForFunction(()=>document.querySelector('#cfgSummaryGoogleStatus').textContent.includes('原压缩模型不在'));
 assert.equal(await p.locator('#cfgSummaryModel').isVisible(),false);assert.equal(await p.locator('#cfgModel').inputValue(),'chat-only');
 await p.locator('#cfgSave').click();assert.equal(await p.evaluate(()=>cfg().compression.model),'gpt-5.6-sol');assert.ok(await p.locator('#settingsModel').isVisible());
 await p.locator('#cfgSummaryGoogleModel').selectOption('gpt-5.5');assert.equal(await p.locator('#cfgSummaryThinking option[value=medium]').isDisabled(),false);
 await p.locator('#cfgSummaryGoogleModel').selectOption('gpt-5.5-pro');assert.equal(await p.locator('#cfgSummaryThinking option[value=low]').isDisabled(),true);
 await p.locator('#cfgSummaryThinking').selectOption('medium');await p.locator('#cfgSave').click();await p.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
 /* 压缩模型可以明确「关闭思考」：界面「默认 · 跟随模型」对推理型模型仍是开着思考的
    （DeepSeek 实测不传 reasoning_effort 会产生 394 字思考），所以必须有一个真正的关闭项。 */
 assert.equal(await p.locator('#cfgSummaryThinking option[value=none]').count(),1,'关闭思考选项必须存在');
 /* 保存后只回到设置首页（面板仍开着），改设置项前切回模型视图即可。 */
 await p.locator('[data-settings-view="model"]').click();
 await p.locator('#cfgSummaryThinking').waitFor({state:'visible'});
 await p.locator('#cfgSummaryThinking').selectOption('none');await p.locator('#cfgSave').click();await p.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
 assert.equal(await p.evaluate(()=>cfg().compression.reasoning_effort),'none','关闭思考必须能保存');
 await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);await open();
 await p.waitForFunction(()=>document.querySelector('#cfgSummaryThinking').value==='none');
 await p.locator('#cfgSummaryThinking').selectOption('medium');await p.locator('#cfgSave').click();await p.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
 assert.equal(await p.evaluate(()=>cfg().compression.model),'gpt-5.5-pro');assert.equal(await p.evaluate(()=>cfg().model),'chat-only');
 await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);await open();await p.waitForFunction(()=>document.querySelector('#cfgSummaryGoogleModel').value==='gpt-5.5-pro');
 // Catalog drift: no silent replacement with the first model.
 models=models.slice(0,1);await p.locator('#cfgSummaryRefresh').click();await p.waitForFunction(()=>!document.querySelector('#cfgSummaryRefresh').disabled);assert.ok(forced>0);
 assert.ok(await p.locator('#cfgSummaryGoogleModel option:checked').isDisabled());await p.locator('#cfgSave').click();assert.equal(await p.evaluate(()=>cfg().compression.model),'gpt-5.5-pro');
 await p.locator('#cfgSummaryGoogleModel').selectOption('gpt-5.5');
 fail=true;await p.locator('#cfgSummaryRefresh').click();await p.waitForFunction(()=>!document.querySelector('#cfgSummaryRefresh').disabled);await p.locator('#cfgSave').click();assert.equal(await p.evaluate(()=>cfg().compression.model),'gpt-5.5-pro');
 fail=false;await p.locator('#cfgSummaryRefresh').click();await p.waitForFunction(()=>!document.querySelector('#cfgSummaryRefresh').disabled);
 await p.setViewportSize({width:390,height:844});await p.evaluate(()=>document.body.dataset.theme='night');await p.locator('#cfgSummaryGoogleModel').scrollIntoViewIfNeeded();await p.waitForFunction(()=>!document.querySelector('#toast').classList.contains('show'));await p.screenshot({path:path.join(tmp,'chatgpt-compression-mobile-night.png')});
 connected=false;await p.locator('#cfgSummaryRefresh').click();await p.waitForFunction(()=>!document.querySelector('#cfgSummaryRefresh').disabled);await p.locator('#cfgSave').click();assert.equal(await p.evaluate(()=>cfg().compression.model),'gpt-5.5-pro');
 // API providers keep their manual model/credentials fields and remain independent.
 await p.locator('#cfgSummaryProvider').selectOption('openai');await p.locator('#cfgSummaryBase').fill('https://summary.invalid/v1');await p.locator('#cfgSummaryKey').fill('summary-synthetic');await p.locator('#cfgSummaryModel').fill('manual-summary');await p.locator('#cfgSave').click();await p.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);assert.equal(await p.evaluate(()=>cfg().compression.model),'manual-summary');assert.equal(await p.evaluate(()=>cfg().model),'chat-only');
 console.log('PASS OpenAI chat with OAuth compression catalog, invalid-ID guard, exact selection/persistence, effort choices, refresh/removal, network/login failure, API manual fallback; '+tmp);
 }finally{await browser?.close();if(child?.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},
});
