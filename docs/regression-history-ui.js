"use strict";
// Real Chrome + isolated bridge/database. No model calls or production data.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const net = require("node:net");
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";
(async () => {
  const root = path.resolve(__dirname, "..");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-history-ui-"));
  for(const f of ["alongside-antigravity.js", 'alongside-references.js','alongside-tasks.js','alongside-task-schedule.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js',"alongside-core.js","alongside-bridge.js", "alongside-notes.html","alongside-host.js","alongside-host.css", "alongside-pm.js", "alongside-pm.css", "alongside-md.js", "bn-assets", "vendor"])
    fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive:true });
  const port = await new Promise(resolve => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const token = "isolated-history-ui-test";
  const child = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { env:{ ...process.env, ALONGSIDE_HOST:"127.0.0.1", ALONGSIDE_TOKEN:token }, stdio:"ignore" });
  let browser;
  const base = "http://127.0.0.1:" + port;
  try{
    for(let i=0;i<80;i++){
      if(await fetch(base + "/alongside-notes.html").then(r=>r.ok).catch(()=>false)) break;
      await new Promise(r=>setTimeout(r,100));
    }
    browser = await chromium.launch({ executablePath:"/usr/bin/google-chrome", headless:true });
    const page = await browser.newPage({ viewport:{width:1440,height:960} });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", e=>errors.push(e.message));
    await require("./_tb")(page, token);
    await page.addInitScript(()=>localStorage.setItem("alongside.mode","quiet"));
    await page.goto(base + "/alongside-notes.html",{waitUntil:"commit"});
    await require("./_tb").waitSettled(page);
    await page.evaluate(async () => { await toolNewNote("写作的来路"); await revisionChain; });
    const original = await page.evaluate(()=>workspaceHTML());
    const uid = await page.evaluate(()=>state.noteUid);
    const post = async (url, data) => {
      const res = await fetch(base + url, { method:"POST", headers:{"X-Alongside-Token":token,"Content-Type":"application/json"}, body:JSON.stringify(data) });
      const body=await res.json();assert.equal(res.ok,true,JSON.stringify(body));return body;
    };
    const get=async(url,auth=token)=>{const res=await fetch(base+url,{headers:{"X-Alongside-Token":auth}});return {status:res.status,data:await res.json()};};
    await post("/api/messages", {session:"history-test",role:"user",text:"之前我们讨论过读书会的形式。",turn_id:"earlier-turn"});
    await post("/api/messages", {session:"history-test",role:"user",text:"把读书会的想法整理成行动。",turn_id:"history-turn"});
    const longReply="先把卡片交换，再从彼此的阅读里找到线索。".repeat(85)+"完整消息的末尾";
    const sourceMessage=await post("/api/messages", {session:"history-test",role:"assistant",text:longReply,turn_id:"history-turn"});
    await post("/api/messages", {session:"history-test",role:"user",text:"之后我们再确认场地。",turn_id:"later-turn"});
    const shared="每个人先写下自己的想法，我们再一起讨论。".repeat(45);
    const before="# 写作的来路\n\n读书会定在周四晚上，每人准备三张卡片。\n\n会上逐个汇报，不留讨论时间。\n\n"+shared+"\n最后请小林确认场地。";
    const after="# 写作的来路\n\n读书会定在周五晚上，每人准备两张卡片。\n\n先用十分钟交换卡片，再一起讨论。\n\n"+shared+'\n最后请小陈确认场地。\n<img src=x onerror="window.historyXss=1">';
    for(let i=0;i<32;i++) await post("/api/note-revisions", {note_uid:uid,origin:i===31?"agent":"user",content_md:i===31?after:i===30?before:"# 写作的来路\n版本 "+i,summary:i===31?"整理读书会计划":"草稿 "+i,turn_id:i===31?"history-turn":null,blocks:{changed:[{id:"block-1",type:"paragraph",before:"只有400字的摘要",after:"摘要无法覆盖完整的改动"}]}});
    await page.getByRole("button",{name:"来路",exact:true}).click();
    await page.locator(".revision-row").first().click();
    await page.waitForFunction(()=>document.querySelector("#revisionDetail").textContent.includes("把读书会的想法整理成行动。"));
    assert.equal(await page.locator('.revision-preview').isVisible(),true);
    assert.equal(await page.locator('.revision-preview h1').innerText(),'写作的来路');
    assert.equal(await page.locator('.revision-preview [contenteditable]').count(),0);
    assert.equal(await page.locator('.revision-diff').count(),0);
    await page.getByRole('button',{name:'展开完整消息',exact:true}).click();
    assert.ok((await page.locator('.revision-conversation').innerText()).includes('完整消息的末尾'));
    let surroundingRequests=0;
    page.on('request',req=>{if(/\/api\/note-revisions\/conversation\?.*&direction=(before|after)&/.test(req.url()))surroundingRequests++;});
    await page.getByRole('button',{name:'查看前后讨论',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.revision-conversation').textContent.includes('之后我们再确认场地。'));
    const displayed=await page.locator('.revision-message').evaluateAll(nodes=>nodes.map(n=>n.dataset.messageId));
    assert.equal(new Set(displayed).size,displayed.length);
    const loadedRequests=surroundingRequests;
    const collapse=page.getByRole('button',{name:'收起前后讨论',exact:true});
    assert.equal(await collapse.getAttribute('aria-expanded'),'true');
    await collapse.click();
    const conversation=page.locator('.revision-conversation');
    assert.ok(!(await conversation.innerText()).includes('之前我们讨论过读书会的形式。'));
    assert.ok(!(await conversation.innerText()).includes('之后我们再确认场地。'));
    assert.ok((await conversation.innerText()).includes('完整消息的末尾'));
    assert.equal(await page.getByRole('button',{name:'查看前后讨论',exact:true}).getAttribute('aria-expanded'),'false');
    await page.getByRole('button',{name:'查看前后讨论',exact:true}).press('Enter');
    assert.ok((await conversation.innerText()).includes('之前我们讨论过读书会的形式。'));
    assert.ok((await conversation.innerText()).includes('之后我们再确认场地。'));
    assert.equal(surroundingRequests,loadedRequests,'reopening reuses loaded discussion');
    assert.deepEqual(await page.locator('.revision-message').evaluateAll(nodes=>nodes.map(n=>n.dataset.messageId)),displayed,'toggle preserves message DOM and order');
    console.log('PASS: surrounding discussion toggles with keyboard, preserves full message and reuses loaded content');
    await page.locator('.revision-conversation').evaluate(e=>e.scrollTop=0);
    await page.screenshot({path:path.join(tmp,'history-version-desktop.png')});
    console.log('PASS: default formatted read-only version; full conversation and nonduplicated surrounding discussion');
    await page.getByRole('button',{name:'修改对比',exact:true}).click();
    assert.equal(await page.locator("#revisionDetail img").count(),0);
    assert.equal(await page.evaluate(()=>window.historyXss),undefined);
    assert.equal(await page.evaluate(()=>workspaceHTML()),original);
    const detailText=await page.locator("#revisionDetail").innerText();
    for(const redundant of ["这次改了什么","− 删去的文字","+ 新增的文字","其余文字未改动","对比来自完整笔记"])
      assert.ok(!detailText.includes(redundant),"no repeated diff explanation: "+redundant);
    const textDiff=await page.locator(".revision-diff").evaluate(e=>{
      const parts=Array.from(e.querySelectorAll("[data-diff-kind]"),n=>({kind:n.dataset.diffKind,text:n.textContent}));
      return {before:parts.filter(p=>p.kind!=="insert").map(p=>p.text).join(""),after:parts.filter(p=>p.kind!=="delete").map(p=>p.text).join(""),
        deleted:e.querySelector("del")?.textContent,inserted:e.querySelector("ins")?.textContent,
        strike:getComputedStyle(e.querySelector("del")).textDecorationLine,underline:getComputedStyle(e.querySelector("ins")).textDecorationLine};
    });
    assert.equal(textDiff.before,before);assert.equal(textDiff.after,after);
    assert.equal(textDiff.deleted,"四");assert.equal(textDiff.inserted,"五");
    assert.equal(textDiff.strike,"line-through");assert.equal(textDiff.underline,"underline");
    assert.ok(await page.locator(".revision-unchanged:not([open])").count());
    await page.locator(".revision-unchanged summary").first().click();
    assert.ok(await page.locator(".revision-unchanged[open]").count());
    await page.locator(".revision-unchanged summary").first().click();
    await page.screenshot({path:path.join(tmp,"history-desktop.png")});
    console.log("PASS: full-snapshot inline Chinese diff, deletion strike, addition underline, unchanged context folding, linked conversation, XSS safety, read-only document");
    const edgeCases=await page.evaluate(()=>{
      const render=(before,after)=>{const box=document.createElement("div");renderRevisionDiff(box,before,after);return box;};
      const baseline=render(null,"首个版本"),same=render("相同内容","相同内容"),large=render("甲".repeat(30000),"乙".repeat(30000));
      return {baseline:baseline.textContent.includes("首个留存版本") && !baseline.querySelector("del,ins"),
        same:same.textContent.includes("文字相同") && !same.querySelector("del,ins"),
        large:large.textContent.includes("按整段标记") && large.querySelector(".revision-diff del").textContent.length===30000 && large.querySelector(".revision-diff ins").textContent.length===30000};
    });
    assert.deepEqual(edgeCases,{baseline:true,same:true,large:true});
    console.log("PASS: first snapshot, unchanged snapshot and bounded large rewrites have honest lossless displays");
    await page.getByRole("button",{name:"查看更早的修改"}).click();
    assert.ok(await page.locator(".revision-row").count()>30);
    console.log("PASS: older revisions pagination");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(()=>document.activeElement.id),"historyBtn");
    // Deliberately reverse detail response order; late selection must not win.
    let release, started;
    const pending = new Promise(r=>started=r);
    const gate = new Promise(r=>release=r);
    let intercepted = false;
    await page.route("**/api/note-revisions/get?**", async route=>{
      if(!intercepted){ intercepted=true; started(); await gate; }
      await route.continue();
    });
    await page.locator("#historyBtn").click();
    await page.locator(".revision-row").first().click();
    await pending;
    await page.locator(".revision-row").nth(1).click();
    await page.waitForFunction(()=>document.querySelector(".revision-preview")?.textContent.includes("周四晚上"));
    assert.equal(await page.locator('.revision-conversation').isVisible(),false);
    assert.equal(await page.locator('.revision-mobile-tab').isVisible(),false);
    release();
    await page.unrouteAll({behavior:"wait"});
    assert.ok((await page.locator(".revision-preview").innerText()).includes("周四晚上"));
    console.log("PASS: stale detail response cannot overwrite newer selection; Escape restores focus");
    await page.locator(".revision-row").first().click();
    await page.waitForFunction(()=>document.querySelector(".revision-preview")?.textContent.includes("周五晚上"));
    await page.waitForFunction(()=>document.querySelector('#revisionDetail').classList.contains('has-conversation'));
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:path.join(tmp,"history-mobile.png")});
    assert.ok(await page.locator("#revisionDialog").evaluate(e=>e.scrollWidth<=e.clientWidth));
    assert.ok(await page.locator("#revisionDetail").evaluate(e=>e.scrollWidth<=e.clientWidth));
    await page.getByRole('button',{name:'当时对话',exact:true}).click();
    assert.equal(await page.locator('.revision-conversation').isVisible(),true);
    assert.equal(await page.locator('.revision-body').isVisible(),false);
    await page.getByRole('button',{name:'查看前后讨论',exact:true}).click();
    await page.getByRole('button',{name:'收起前后讨论',exact:true}).click();
    assert.ok(!(await page.locator('.revision-conversation').innerText()).includes('之后我们再确认场地。'));
    assert.ok((await page.locator('.revision-conversation').innerText()).includes('把读书会的想法整理成行动。'));
    console.log('PASS: mobile discussion collapses back to the original turn');
    await page.screenshot({path:path.join(tmp,'history-mobile-conversation.png')});
    await page.getByRole('button',{name:'修改对比',exact:true}).click();
    await page.setViewportSize({width:1440,height:960});
    await page.evaluate(()=>document.body.dataset.theme="night");
    await page.screenshot({path:path.join(tmp,"history-night.png")});
    const colors=await page.locator(".revision-diff").evaluate(e=>({deleted:getComputedStyle(e.querySelector("del")).color,inserted:getComputedStyle(e.querySelector("ins")).color}));
    assert.equal(colors.deleted,"rgb(243, 164, 155)");assert.equal(colors.inserted,"rgb(133, 217, 177)");
    // Restore is explicit, preserves the current saved content, and appends a revision.
    const revisions=(await get('/api/note-revisions?note_uid='+uid+'&limit=100')).data.revisions;
    const target=revisions.find(r=>r.summary==='整理读书会计划');
    const noteBefore=(await post('/api/notes/get',{note_uid:uid})).note;
    const requestRestore=async(payload,auth=token)=>{const res=await fetch(base+'/api/note-revisions/restore',{method:'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:JSON.stringify(payload)});return {status:res.status,data:await res.json()};};
    assert.equal((await requestRestore({id:target.id,note_uid:uid,expected_version:noteBefore.version-1})).status,409);
    const another=await post('/api/users',{name:'history-other'});
    assert.equal((await requestRestore({id:target.id,note_uid:uid,expected_version:noteBefore.version},another.token)).status,404);
    assert.equal((await get('/api/note-revisions/conversation?id='+target.id+'&note_uid='+uid,another.token)).status,404);
    await page.getByRole('button',{name:'恢复此版本',exact:true}).click();
    await page.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await page.evaluate(()=>workspaceHTML()),original);
    await page.route('**/api/notes',route=>route.request().method()==='POST'?route.fulfill({status:409,json:{error:'fixture conflict'}}):route.continue());
    await page.getByRole('button',{name:'恢复此版本',exact:true}).click();
    await page.getByRole('button',{name:'确认恢复',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.revision-restore-confirm')?.textContent.includes('保存冲突'));
    assert.equal(await page.evaluate(()=>workspaceHTML()),original);
    await page.unroute('**/api/notes');
    await page.getByRole('button',{name:'取消',exact:true}).click();
    await page.getByRole('button',{name:'恢复此版本',exact:true}).click();
    await page.getByRole('button',{name:'确认恢复',exact:true}).click();
    await page.waitForFunction(()=>!revisionDialog.open && !state.restoringRevision);
    assert.ok((await page.evaluate(()=>noteToMarkdown())).includes('周五晚上'));
    const restored=(await post('/api/notes/get',{note_uid:uid})).note;
    assert.equal(restored.content_md,after);
    const ledger=(await get('/api/note-revisions?note_uid='+uid+'&limit=100')).data.revisions;
    assert.equal(ledger[0].restored_from,target.id);assert.equal(ledger[0].origin,'user');
    assert.ok(ledger.length>revisions.length);
    const backup=(await get('/api/note-revisions/get?id='+ledger[1].id+'&note_uid='+uid)).data.revision;
    assert.equal(backup.content_md,noteBefore.content_md);
    assert.equal((await get('/api/note-revisions/get?id='+target.id+'&note_uid='+uid)).data.revision.content_md,after);
    console.log('PASS: restore cancellation, CAS and tenant isolation; explicit restore preserves original and appends user revision');
    // Collection keeps user authorship while linking the exact original assistant message.
    await page.evaluate(async()=>{
      await toolNewNote('收录的来路');
      window.historySource=addAIMsg({body:'值得收录的一段回应。',meta:{kind:'response'}});
      window.historySourceId=(await window.historySource._sourcePromise).id;
    });
    assert.equal(await page.locator('.reply-append').count(),0);
    // Preserve compatibility with source-linked revisions created before the
    // whole-response collection UI was retired.
    await page.evaluate(async()=>{
      const ed=__alongsideBN._editor,s=ed.document.find(b=>b.props.section==='thoughts');
      state.toolExecuting=true;
      try{ed.updateBlock(s,{children:[{type:'paragraph',content:'值得留下的一句理解。'}]});}finally{state.toolExecuting=false;}
      await writeRevision({origin:'user',summary:'兼容旧收录来源',source_message_id:window.historySourceId});
      await toolSaveNote(null,true);
    });
    const collectedUid=await page.evaluate(()=>state.noteUid),sourceId=await page.evaluate(()=>window.historySourceId);
    await page.evaluate(()=>revisionChain);
    const collected=(await get('/api/note-revisions?note_uid='+collectedUid)).data.revisions;
    assert.equal(collected[0].source_message_id,sourceId);assert.equal(collected[0].origin,'user');
    await page.locator('#historyBtn').click();await page.locator('.revision-row').first().click();
    await page.waitForFunction(()=>document.querySelector('.revision-message.is-source'));
    assert.equal(await page.locator('.revision-message.is-source').getAttribute('data-message-id'),String(sourceId));
    assert.ok((await page.locator('.revision-message.is-source').innerText()).includes('值得收录的一段回应。'));
    console.log('PASS: collected reply remains user revision and links exact assistant message');
    await page.evaluate(()=>document.body.dataset.theme="paper");
    await page.setViewportSize({width:390,height:844});
    await page.keyboard.press("Escape");
    assert.ok(await page.locator(".topbar").evaluate(e=>e.scrollWidth<=e.clientWidth));
    await page.locator(".document-actions summary").click();
    assert.equal(await page.locator("#saveMdBtn").isVisible(),true);
    await page.locator(".document-actions summary").click();
    await page.screenshot({path:path.join(tmp,"workspace-mobile.png")});
    await page.setViewportSize({width:1440,height:960});
    await page.evaluate(()=>document.body.dataset.theme="night");
    await page.screenshot({path:path.join(tmp,"workspace-night.png")});
    assert.deepEqual(errors,[]);
    console.log("PASS: mobile layout, export access, night theme, no browser errors");
    console.log("Screenshots: " + tmp);
  }finally{ if(browser) await browser.close(); child.kill(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
