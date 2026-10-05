"use strict";
// Isolated bridge/database and real Chrome. Model replies are deterministic fixtures.
const {chromium}=require("playwright");
const {spawn}=require("node:child_process");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net");
const assert=require("node:assert/strict"),tb=require("./_tb");
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY="1";
(async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"alongside-replies-"));
  for(const f of ["alongside-antigravity.js", 'alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js',"alongside-core.js",'alongside-pages.js','alongside-page-links.js','alongside-links-store.js', "alongside-bookshelves.js", "alongside-bridge.js", "alongside-notes.html","alongside-host.js","alongside-host.css","alongside-pm.js","alongside-pm.css","alongside-md.js","bn-assets","vendor"])
    fs.cpSync(path.join(__dirname,"..",f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const token="layout-isolated-test",base="http://127.0.0.1:"+port;
  const child=spawn(process.execPath,[path.join(tmp,"alongside-bridge.js"),String(port)],{env:{...process.env,ALONGSIDE_HOST:"127.0.0.1",ALONGSIDE_TOKEN:token},stdio:"ignore"});
  let browser,count=0;
  const check=(name,ok)=>{assert.ok(ok,name);count++;console.log("PASS: "+name);};
  try{
    for(let i=0;i<80;i++){if(await fetch(base+"/alongside-notes.html").then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:"/usr/bin/google-chrome",headless:true});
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
    const handle=await page.locator("#bWatch").boundingBox(),beforeDrag=await page.locator("#bubble").boundingBox();
    await page.mouse.move(handle.x+5,handle.y+5);await page.mouse.down();await page.mouse.move(handle.x-155,handle.y+45,{steps:5});await page.mouse.up();
    check("floating header still drags",(await page.locator("#bubble").boundingBox()).x<beforeDrag.x-100);
    const floating=await page.locator("#bubble").boundingBox();
    await page.reload({waitUntil:"commit"});await tb.waitSettled(page);
    await page.locator("#bubble").evaluate(e=>Promise.all(e.getAnimations().map(a=>a.finished)));
    check("floating position and size survive reload",Math.abs((await page.locator("#bubble").boundingBox()).width-floating.width)<1 && Math.abs((await page.locator("#bubble").boundingBox()).x-floating.x)<1);
    await page.locator("#minBtn").click();
    check("collapse still works",await page.locator("#orb").isVisible());
    await page.locator("#orb").press("Enter");
    check("keyboard reopen restores floating chat",await page.locator("#bubble").isVisible());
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
    await page.route("**/layout-model/chat/completions",async route=>{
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
    await page.evaluate(()=>document.querySelector(".page").scrollTop=0);
    await page.locator("#bRefText").click();
    check("duplicate text jumps to original selected block",await page.evaluate(()=>{
      const matches=quoteBlocks().filter(n=>n.textContent.includes("同一句话"));return getComputedStyle(matches.at(-1)).outlineStyle==="solid" && getComputedStyle(matches[0]).outlineStyle!=="solid";
    }));
    await page.waitForFunction(()=>{
      const target=quoteBlocks().filter(n=>n.textContent.includes("同一句话")).at(-1).getBoundingClientRect();
      return document.querySelector(".page").scrollTop>0 && target.top>=112 && target.bottom<=innerHeight;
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
