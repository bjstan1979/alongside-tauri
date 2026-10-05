"use strict";
// Isolated Chrome/SQLite acceptance; optional real-model scenarios only use synthetic notes.
const {chromium} = require("playwright");
const {spawn} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const assert = require("node:assert/strict");
const tb = require("./_tb");
// Remote fonts may be unavailable; screenshot the actual fallback instead of timing out.
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-companion-"));
  for(const f of ["alongside-antigravity.js", 'alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js',"alongside-core.js",'alongside-pages.js','alongside-page-links.js','alongside-links-store.js', "alongside-bookshelves.js", "alongside-bridge.js", "alongside-notes.html","alongside-host.js","alongside-host.css","alongside-pm.js","alongside-pm.css","alongside-md.js","bn-assets","vendor"])
    fs.cpSync(path.join(__dirname,"..",f),path.join(tmp,f),{recursive:true});
  const port = await new Promise(resolve=>{const s=net.createServer();s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const token = "companion-isolated-test";
  const child = spawn(process.execPath,[path.join(tmp,"alongside-bridge.js"),String(port)],{env:{...process.env,ALONGSIDE_HOST:"127.0.0.1",ALONGSIDE_TOKEN:token},stdio:"ignore"});
  const base = "http://127.0.0.1:"+port;
  let browser;
  const api = async (url, body, auth=token) => {
    const res=await fetch(base+url,{method:body===undefined?"GET":"POST",headers:{"X-Alongside-Token":auth,"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:res.status,data:await res.json()};
  };
  const check = (label, ok) => {assert.ok(ok,label);console.log("PASS: "+label);};
  try{
    for(let i=0;i<80;i++){if(await fetch(base+"/alongside-notes.html").then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:"/usr/bin/google-chrome",headless:true});
    const page=await browser.newPage({viewport:{width:1440,height:960}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await tb(page,token);
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.addInitScript(()=>localStorage.setItem("alongside.mode","quiet"));
    await page.addInitScript(()=>{
      if(!localStorage.getItem("alongside.current_note.v2")) localStorage.setItem("alongside.current_note.v2",JSON.stringify({
        schema:2,noteUid:"n-20260922-120000-abcdef01",session:"s-title-fixture",id:null,version:null,
        html:"<h1>红楼梦的那些事</h1><p>测试恢复笔记的标题。</p>"
      }));
    });
    await page.goto(base+"/alongside-notes.html",{waitUntil:'domcontentloaded'});
    await tb.waitSettled(page);
    const titleSynced = expected => page.evaluate(title=>document.querySelector("#noteName").textContent===title && NOTE_NAME===title && document.querySelector("#bWatch").textContent.includes(title),expected);
    check("startup restored title matches workspace without editing",await titleSynced("红楼梦的那些事"));
    await page.evaluate(async()=>{
      await toolNewNote("那次告别");
      await setEditorHTML('<h1>那次告别</h1><p>临走前，他把那盏灯留在桌上。我没有开灯，也没有收起来。</p>',"测试笔记");
      await toolSaveNote(null,true);
    });
    const uid=await page.evaluate(()=>state.noteUid);
    const query="/api/note-agreement?note_uid="+encodeURIComponent(uid);
    check("agreement authentication",(await api(query,undefined,"wrong")).status===401);
    check("new agreement starts empty",(await api(query)).data.agreement.version===0);
    await page.locator("#agreementBtn").click();
    await page.getByLabel("写这篇笔记的意图",{exact:true}).fill("记下那次告别，不急着解释");
    await page.getByLabel("我需要你做什么",{exact:true}).fill("保留口语感，不替我总结情绪");
    await page.getByLabel("此刻想写点什么",{exact:true}).fill("从那盏没有打开的灯继续");
    const before=await page.evaluate(()=>workspaceHTML());
    await page.getByRole("button",{name:"保存约定",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#agreementStatus").textContent.includes("已保存"));
    const first=(await api(query)).data.agreement;
    check("agreement persisted without editing document",first.version===1 && await page.evaluate(()=>workspaceHTML())===before);
    check("agreement separate from personal memory",(await api("/api/memory")).data.content==="");
    await page.screenshot({path:path.join(tmp,"agreement-desktop.png")});
    // A stale form must not overwrite a newer write from another window.
    check("independent writer saved",(await api("/api/note-agreement",{note_uid:uid,expected_version:1,changes:{writing_intent:"先写动作和物件"}})).status===200);
    await page.getByLabel("此刻想写点什么",{exact:true}).fill("我的未保存输入");
    await page.getByRole("button",{name:"保存约定",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#agreementStatus").textContent.includes("本次未覆盖"));
    check("CAS preserves remote and unsaved local input",(await api(query)).data.agreement.writing_now==="从那盏没有打开的灯继续" && await page.getByLabel("此刻想写点什么",{exact:true}).inputValue()==="我的未保存输入");
    await page.getByRole("button",{name:"重新读取",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('[name="writing_intent"]').value==="先写动作和物件");
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:path.join(tmp,"agreement-mobile.png")});
    check("mobile form fits viewport",await page.locator("#agreementDialog").evaluate(e=>e.scrollWidth<=e.clientWidth));
    await page.keyboard.press("Escape");
    await page.setViewportSize({width:1440,height:960});
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    check("reload keeps header and companion title in sync",await titleSynced("那次告别"));
    await page.waitForFunction(()=>document.querySelector("#agreementPreview").textContent.includes("保留口语感"));
    check("agreement resumes after reload",true);
    const invalid=await api("/api/note-agreement",{note_uid:uid,expected_version:2,changes:{writing_intent:"x".repeat(601)}});
    check("oversized input rejected",invalid.status===400);
    check("unknown field rejected",(await api("/api/note-agreement",{note_uid:uid,expected_version:2,changes:{other:"x"}})).status===400);
    const user=await api("/api/users",{name:"companion-reader"});
    const otherToken=user.data.token;
    assert.ok(otherToken,"test user created");
    check("agreement tenant isolation",(await api(query,undefined,otherToken)).status===404 && (await api("/api/note-agreement",{note_uid:uid,expected_version:2,changes:{writing_intent:"cross-user"}},otherToken)).status===404);
    // Note B never inherits A's agreement, and late A responses cannot replace B.
    await page.evaluate(async()=>{await toolNewNote("另一篇草稿");await readNoteAgreement(state.noteUid);});
    const secondUid=await page.evaluate(()=>state.noteUid);
    check("new note updates displayed title",await titleSynced("另一篇草稿"));
    check("note switching isolates agreement",await page.evaluate(()=>!buildSystemPrompt().includes("那盏没有打开的灯")));
    let release, started;
    const gate=new Promise(r=>release=r), waiting=new Promise(r=>started=r);
    await page.route("**/api/note-agreement?**",async route=>{
      if(new URL(route.request().url()).searchParams.get("note_uid")===uid){started();await gate;}
      await route.continue();
    });
    const oldRead=page.evaluate(id=>readNoteAgreement(id),uid);
    await waiting;
    await page.evaluate(()=>readNoteAgreement(state.noteUid));
    release();await oldRead;await page.unrouteAll({behavior:"wait"});
    check("late old-note agreement cannot poison current context",await page.evaluate(()=>state.agreement.note_uid===state.noteUid && !buildSystemPrompt().includes("那盏没有打开的灯")));
    await page.evaluate(async id=>{await toolLoadNote(id);await readNoteAgreement(id);},uid);
    check("loading saved note updates displayed title",await titleSynced("那次告别"));
    // Drive the actual selection action with a model that tries an unauthorized edit.
    const requests=[];
    await page.route("**/companion-model/chat/completions",async route=>{
      const body=route.request().postDataJSON();requests.push(body);
      if(requests.length===1){
        const calls=[{index:0,id:"forbidden-edit",type:"function",function:{name:"edit_workspace",arguments:JSON.stringify({operations:[{op:"append",markdown:"不该出现的修改"}]})}}];
        await route.fulfill({contentType:"text/event-stream",body:'data: '+JSON.stringify({choices:[{delta:{tool_calls:calls},finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{delta:{},finish_reason:"tool_calls"}]})+'\n\ndata: [DONE]\n\n'});
      }else await route.fulfill({json:{choices:[{message:{role:"assistant",content:"我读到的是：那盏灯既没有被使用，也没有被收走。像是你想先把这个画面留在这里。"},finish_reason:"stop"}]}});
    });
    await page.evaluate(async ()=>await saveModelConfig({base:location.origin+"/companion-model",key:"mock",model:"fixture"}));
    const quote=await page.evaluate(()=>{
      const v=window.pmView;let range;
      v.state.doc.descendants((node,pos)=>{if(!range && node.isText && node.text.includes("临走前"))range={from:pos,to:pos+node.text.length};});
      v.focus();v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,range.from,range.to)));
      document.dispatchEvent(new Event("selectionchange"));return __alongsidePM.pmSelectionText(v);
    });
    await page.locator("#selUnclearBtn").waitFor({state:"visible"});
    await page.screenshot({path:path.join(tmp,"selection-entry.png")});
    const selectionBefore=await page.evaluate(()=>workspaceHTML());
    await page.getByRole("button",{name:"说不清这里",exact:true}).click();
    await page.waitForFunction(()=>!state.generating && document.querySelector("#bThread").textContent.includes("像是你想先把这个画面"));
    check("selection action passes actual quotation",requests[0].messages.at(-1).content.includes(quote));
    check("discussion exposes only read tools across continuation",requests.length===2 && requests.every(r=>r.tools.every(t=>["get_current_time","list_command_tools","command_status","recall_command_runs","list_skills","read_skill","check_skill","skill_command_status","recall_skill_runs","recall_companion","read_workspace","note_history","read_note","search_notes","read_reference","search_references","read_context","read_page","task_status"].includes(t.function.name))));
    check("execution layer refuses hallucinated write",requests[1].messages.some(m=>m.role==="tool" && JSON.parse(m.content).ok===false) && await page.evaluate(()=>workspaceHTML())===selectionBefore);
    check("model receives current agreement and reader guidance",requests.every(r=>r.messages[0].content.includes("那盏没有打开的灯") && r.messages[0].content.includes("读者感受")));
    await page.unrouteAll({behavior:"wait"});
    // Genuine model smoke test, never a deterministic quality score.
    if(process.env.ALONGSIDE_REAL_COMPANION==="1"){
      const cfg=tb.modelCfg();assert.ok(cfg,"real model configuration required");
      await page.evaluate(async c=>{await saveModelConfig(c);state.selection=null;__alongsidePM.pmMoveCursorToEnd();},cfg);
      const say=async text=>{await page.locator("#bInput").fill(text);await page.evaluate(()=>send());return page.locator("#bThread .b-msg.ai").last().innerText();};
      const readReply=await say("这里我说不清。只聊聊你读到‘没有开灯，也没有收起来’时的感受，先不要改正文。");
      check("real reader reply without document mutation",readReply.length>5 && !readReply.includes("调用模型失败") && await page.evaluate(()=>workspaceHTML())===selectionBefore);
      console.log("REAL reader: "+readReply);
      const saveReply=await say("帮我记到这篇的约定：我需要你做什么改为‘保留口语感和短句’，其他约定不变，不改正文。");
      console.log("REAL agreement: "+saveReply);
      check("real model writes note agreement only",(await api(query)).data.agreement.companion_role.includes("短句") && (await api(query)).data.agreement.writing_intent==="先写动作和物件" && (await api("/api/memory")).data.content==="" && await page.evaluate(()=>workspaceHTML())===selectionBefore);
      await page.reload();await tb.waitSettled(page);
      const resumeReply=await say("我回来写了，上次留的接续位置是什么？先不用改正文。");
      check("real model resumes from persisted agreement",resumeReply.includes("灯") && await page.evaluate(()=>workspaceHTML())===selectionBefore);
      console.log("REAL resume: "+resumeReply);
      const current=(await api(query)).data.agreement;
      await api('/api/note-agreement',{note_uid:uid,expected_version:current.version,changes:{companion_role:'先听我说'}});
      const listenReply=await say("你先听我讲，我还没说完：那天其实下雨了，我站在门口。");
      check("real listening reply without document mutation",listenReply.length>0 && !listenReply.includes("调用模型失败") && await page.evaluate(()=>workspaceHTML())===selectionBefore);
      console.log("REAL listen: "+listenReply);
      check('real listening sample does not end with an unsolicited question',!/[？?]/.test(listenReply));
    }
    const latest=(await api(query)).data.agreement;
    check("clear field retains others",(await api("/api/note-agreement",{note_uid:uid,expected_version:latest.version,changes:{writing_now:""}})).data.agreement.writing_intent==="先写动作和物件" && (await api(query)).data.agreement.writing_now==="");
    await api("/api/notes/delete",{note_uid:secondUid});
    check("deleted note agreement inaccessible",(await api("/api/note-agreement?note_uid="+secondUid)).status===404);
    await page.locator('#pmHost [data-content-type="heading"] .bn-inline-content').first().fill("手动修改标题");
    check("manual title edit updates header and companion",await titleSynced("手动修改标题"));
    await page.evaluate(()=>executeToolCall({function:{name:"set_title",arguments:JSON.stringify({title:"模型工具修改标题"})}}));
    check("set_title tool updates header and companion",await titleSynced("模型工具修改标题"));
    await page.evaluate(()=>setEditorHTML("<p>这是一篇没有标题的笔记。</p>","无标题测试"));
    check("untitled replacement never uses demo title",await titleSynced("未命名笔记"));
    await page.evaluate(()=>setEditorHTML("<h1>红楼梦的那些事</h1><p>全量替换后的标题也需要同步。</p>","标题恢复测试"));
    check("full replacement synchronizes title without saving",await titleSynced("红楼梦的那些事"));
    await page.screenshot({path:path.join(tmp,"title-synced.png")});
    assert.deepEqual(errors,[]);
    console.log("PASS: no browser errors; screenshots: "+tmp);
  }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
