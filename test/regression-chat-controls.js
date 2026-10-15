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
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"alongside-controls-"));
  for(const f of require('./_server-files.js').ALL)
    fs.cpSync(path.join(__dirname,"..",f),path.join(tmp,f),{recursive:true});
  const probe=http.createServer();const port=await listen(probe);await new Promise(r=>probe.close(r));
  const token="controls-isolated-test", base="http://127.0.0.1:"+port;
  const child=spawn(process.execPath,[path.join(tmp,"alongside-bridge.js"),String(port)],{
    env:{...process.env,ALONGSIDE_HOST:"127.0.0.1",ALONGSIDE_TOKEN:token},stdio:"ignore"
  });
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
        /* 锁定场景专用：两帧后自动收尾（流自然完成），不依赖外部 endStream 时机 */
        chunk({content:"\n\n第二帧。"});
        setTimeout(()=>res.end("data: [DONE]\n\n"),500);
        return;
      }
      if(mode!=="stream")res.end("data: [DONE]\n\n");
    });
  });
  const mockPort=await listen(mock);
  const check=(name,ok)=>{assert.ok(ok,name);console.log("PASS: "+name);};
  try{
    await until(()=>fetch(base+"/alongside-notes.html").then(r=>r.ok).catch(()=>false));
    browser=await tb.launchBrowser();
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
    // Place the floating companion outside the taller file menu before testing
    // an outside click on its input (a covered control is not an outside target).
    const handle=await page.locator('#dragHandle').boundingBox();
    await page.mouse.move(handle.x+50,handle.y+15);await page.mouse.down();
    await page.mouse.move(handle.x-300,handle.y+15,{steps:8});await page.mouse.up();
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
    mode="lock";n=calls.length;c=closed;await ask();
    await page.waitForFunction(()=>document.querySelector("#bThread").textContent.includes("这一句已经写出来。"));
    await page.evaluate(()=>window.__alongsidePM.pmFocusTrailing(window.pmView));
    await page.keyboard.type("用户流中编辑");
    const lockState=await page.evaluate(()=>({locked:window.__alongsidePM.isWorkspaceLocked(),editable:window.__alongsidePM.editor.isEditable,hint:!!document.querySelector('.workspace-lock-hint:not([hidden])'),hintDump:[...document.querySelectorAll('.workspace-lock-hint')].map(h=>({hidden:h.hidden,text:!!h.textContent,inHost:!!h.closest('#pmHost')}))}));
    await idle();   // mock 500ms 后自动 [DONE]：流自然完成（锁定策略下键入不落盘、无中断）
    const streamDoc=await page.evaluate(()=>workspaceHTML());
    const lastBubble=await page.locator("#bThread .b-msg.ai").last().innerText();
    console.log('LOCKCHECK:',JSON.stringify({locked:lockState.locked,editable:lockState.editable,hint:lockState.hint,editLanded:streamDoc.includes("用户流中编辑"),has2f:lastBubble.includes("第二帧。"),stopped:lastBubble.includes("已停止"),last:lastBubble.slice(0,60)}));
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
    mode="normal";await ask();await idle();
    check("normal request succeeds after failure",(await page.locator("#bThread .b-msg.ai").last().innerText()).includes("下一次回复正常。"));
    await page.evaluate(()=>{
      clearBubbleThread('');
      addAIMsg({body:'只有助手的历史记录',skipLog:true,time:'2026-10-10T02:30:00.000Z',meta:{sent_at:'2026-10-10T02:30:00.000Z'},turnId:'assistant-only'});
    });
    assert.match(await page.locator('.chat-turn-title').innerText(),/只有助手的历史记录.*2026\/10\/10.*10:30.*UTC\+8/s);
    await page.evaluate(()=>{
      clearBubbleThread('');
      for(let i=0;i<6;i++){
        addUserMsg('历史问题 '+i,null,true,{sent_at:'2026-10-10T02:30:00.000Z'}, {turnId:'fold-test-'+i});
        addAIMsg({body:'完整回复 '+i,skipLog:true,turnId:'fold-test-'+i});
      }
    });
    assert.equal(await page.locator('#bThread > .chat-turn').count(),6);
    assert.match(await page.locator('.chat-turn-time').first().innerText(),/2026\/10\/10.*10:30.*UTC\+8/,'原始 UTC 发送时间转为东八区');
    assert.equal(await page.locator('#bThread > .chat-turn[open]').count(),3);
    await page.locator('.chat-history-control').click();
    assert.equal(await page.locator('#bThread > .chat-turn[open]').count(),6);
    await page.locator('.chat-history-control').click();
    assert.equal(await page.locator('#bThread > .chat-turn[open]').count(),3);
    await page.locator('.chat-turn-title').first().click();
    assert.equal(await page.locator('#bThread > .chat-turn[open]').count(),4);
    await page.evaluate(()=>addAIMsg({body:'最新回合补充',skipLog:true,turnId:'fold-test-5'}));
    assert.equal(await page.locator('#bThread > .chat-turn[open]').count(),4,'手动展开的历史不会被新回复收拢');
    assert.equal(await page.locator('#bThread .b-msg').count(),13,'折叠保留全部消息节点');
    console.log('PASS: six turns grouped, recent three visible, history toggle and manual expansion preserved');
    await page.evaluate(()=>{
      clearBubbleThread('');
      for(let i=0;i<6;i++){
        addUserMsg('日期问题 '+i,null,true,{sent_at:i<3?'2026-10-09T15:30:00Z':'2026-10-09T16:30:00Z',page_id:'page-1',page_number:1},{turnId:'enhanced-'+i});
        addAIMsg({body:i===0?'我已经修改了笔记。 [原始链接](https://example.com/hidden-url-needle)':'回复 '+i,skipLog:true,turnId:'enhanced-'+i,meta:{kind:i===1?'stopped':'response',ok:i===2?false:true,reasoning:i===0?'hidden-reasoning-needle':''}});
      }
    });
    assert.equal(await page.locator('.chat-date-label').count(),2,'UTC+8 midnight creates two date sections');
    assert.match(await page.locator('.chat-turn-meta').first().innerText(),/页 1 · 已回复/,'page metadata and factual response status, not prose modification inference');
    assert.match(await page.locator('.chat-turn-meta').nth(1).innerText(),/已停止/);
    assert.match(await page.locator('.chat-turn-meta').nth(2).innerText(),/操作失败/);
    assert.ok(await page.locator('.chat-turn').nth(2).evaluate(n=>n.open),'error history stays open');
    assert.equal(await page.locator('.chat-history-search').count(),0,'搜索按需挂载，不占日常对话空间');
    await page.locator('#chatSearchToggle').click();
    const search=page.getByRole('searchbox',{name:'搜索已加载的对话'});
    assert.equal(await page.evaluate(()=>document.querySelector('.b-head').nextElementSibling?.classList.contains('chat-history-search')),true,'搜索栏紧贴顶栏并独立于消息滚动区');
    const bodiesBefore=await page.locator('.chat-markdown').evaluateAll(nodes=>nodes.map(n=>n.innerHTML));
    await search.fill('hidden-url-needle');
    assert.equal(await page.locator('.chat-search-match').count(),1,'raw Markdown URL is searchable');
    assert.ok(await page.locator('.chat-turn').first().evaluate(n=>n.open),'search expands older match');
    assert.match(await page.locator('.chat-search-results').innerText(),/仅搜索已加载历史.*匹配轮次 1 \/ 6/);
    await search.fill('hidden-reasoning-needle');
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
    assert.equal(await page.locator('.chat-turn').first().evaluate(n=>n.open),false,'clearing search restores default folding');
    await page.locator('.chat-turn-title').first().click();
    const pref=await page.evaluate(()=>({scope:[String(state.noteUid),String(state.session)],saved:JSON.parse(localStorage.getItem('alongside.chat-turn-open.v1'))}));
    assert.ok(pref.saved.some(([key,value])=>key===JSON.stringify([...pref.scope,'enhanced-0']) && value===true),'manual open persisted by note/session/turn');
    await page.evaluate(()=>{
      state.session+='-other';clearBubbleThread('');
      for(let i=0;i<6;i++)addUserMsg('隔离 '+i,null,true,{},{turnId:'enhanced-'+i});
    });
    assert.equal(await page.locator('.chat-turn').first().evaluate(n=>n.open),false,'manual preference isolated from another session');
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(scope=>{
      state.noteUid=scope[0];state.session=scope[1];
      clearBubbleThread('');
      for(let i=0;i<6;i++)addUserMsg('重放 '+i,null,true,{},{turnId:'enhanced-'+i});
    },pref.scope);
    assert.ok(await page.locator('.chat-turn').first().evaluate(n=>n.open),'manual open survives page reload');
    await page.locator('.chat-turn-title').first().click();
    await page.evaluate(()=>{
      clearBubbleThread('');
      for(let i=0;i<6;i++)addUserMsg('重放 '+i,null,true,{},{turnId:'enhanced-'+i});
    });
    assert.equal(await page.locator('.chat-turn').first().evaluate(n=>n.open),false,'manual close survives replay');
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
    assert.match(await page.locator('.chat-turn-meta').first().innerText(),/操作完成/,'loaded factual tool status');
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
