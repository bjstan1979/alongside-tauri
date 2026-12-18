"use strict";
/* 浏览器回归 · 陪伴者、记忆、折叠与检索（5 个套件）
   用法：node test/browser/companion.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本；本域共享一个浏览器进程。
   套件 ← 原文件：
     companion             ← test/regression-companion.js
     companion-memory      ← test/regression-companion-memory.js
     heading-fold          ← test/regression-insights.js
     inbox                 ← test/regression-inbox.js
     search-load-chain     ← test/regression-search-load-chain.js */
const { defineDomain } = require("../_domain");

defineDomain(module, { browser: true }, {

/* ═══ companion ═══════════════════════════════════════════════════ */
"companion": { origin: "regression-companion.js", run: (require, __dirname, __filename) => {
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
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-harness-' });
  token="companion-isolated-test";
  bridge=await harness.startBridge({ cwd:tmp, token:'companion-isolated-test', nodeArgs:process.env.ALONGSIDE_REAL_COMPANION==='1'?tb.realBridgeArgs(tb.modelCfg()):[], stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  let browser;
  const api = async (url, body, auth=token) => {
    const res=await fetch(base+url,{method:body===undefined?"GET":"POST",headers:{"X-Alongside-Token":auth,"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:res.status,data:await res.json()};
  };
  const check = (label, ok) => {assert.ok(ok,label);console.log("PASS: "+label);};
  try{
    for(let i=0;i<80;i++){if(await fetch(base+"/alongside-notes.html").then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await harness.launchBrowser();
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
    const titleSynced = expected => page.evaluate(title=>document.querySelector("#noteName").textContent===title && (state.bookTitle||NOTE_NAME)===title && document.querySelector("#bWatch").textContent.includes(title),expected);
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
    const otherToken="not-a-valid-token";
    check("agreement rejects wrong token",(await api(query,undefined,otherToken)).status===401 && (await api("/api/note-agreement",{note_uid:uid,expected_version:2,changes:{writing_intent:"cross-user"}},otherToken)).status===401);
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
    await page.route("**/api/chat/completions*",async route=>{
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
    check("discussion exposes only read tools across continuation",requests.length===2 && requests.every(r=>r.tools.every(t=>["get_current_time","list_command_tools","command_status","recall_command_runs","list_skills","read_skill","check_skill","skill_command_status","recall_skill_runs","recall_companion","recall_semantic_companion","read_workspace","note_history","read_note","search_notes","read_reference","search_references","read_context","read_page","task_status"].includes(t.function.name))));
    check("execution layer refuses hallucinated write",requests[1].messages.some(m=>m.role==="tool" && JSON.parse(m.content).ok===false) && await page.evaluate(()=>workspaceHTML())===selectionBefore);
    check("model receives current agreement and reader guidance",requests.every(r=>r.messages[0].content.includes("那盏没有打开的灯") && r.messages[0].content.includes("读者感受")));
    // Return to a draft. Two explicit snapshots make selection and provenance unambiguous.
    const saved=await api(query);
    await page.locator('#agreementBtn').click();
    await page.locator('[name=next_step]').fill('为什么我没有开灯？');
    await page.locator('#agreementSave').click();
    await page.waitForFunction(()=>document.querySelector('#agreementStatus').textContent.includes('已保存'));
    await page.keyboard.press('Escape');
    check("return point is an explicit agreement", (await api(query)).data.agreement.next_step==='为什么我没有开灯？');
    for(const after of ['我没有开灯。','我也没有收起来。']){
      const result=await api('/api/note-revisions',{note_uid:uid,origin:'user',content_md:after,blocks:{增:[{type:'paragraph',id:'fixture',after}]}});
      check('saved return source',result.status===200);
    }
    const count=requests.length;
    await page.locator('#resumeThink').click();
    await page.locator('.resume-choice').nth(1).click();
    check('local preview without model',requests.length===count && (await page.locator('#resumePanel').innerText()).includes('为什么我没有开灯？'));
    const selected=await page.locator('.resume-choice[aria-pressed=true] small').innerText();
    await page.locator('#bubble').screenshot({path:path.join(tmp,'return.png')});
    await page.locator('#bInput').fill('还没发的话');
    await page.locator('.resume-actions button').first().click();
    check('draft kept',await page.locator('#bInput').inputValue()==='还没发的话' && requests.length===count);
    await page.locator('#bInput').fill('');
    await page.locator('.resume-actions button').nth(1).click();
    await page.waitForFunction(()=>!state.generating && document.querySelector('#bThread .resume-source'));
    check('selected revision and voice safeguards in actual read-only request',requests.length===count+1 &&
      requests.at(-1).messages.findLast(m=>m.role==='user').content.includes(selected.split(' ')[0]) &&
      requests.at(-1).messages.findLast(m=>m.role==='user').content.includes('区分措辞变化与观点变化') &&
      requests.at(-1).messages.slice(-2).every(m=>m.role==='tool' && JSON.parse(m.content).ok) &&
      requests.at(-1).messages.at(-1).content.includes('我没有开灯。') &&
      requests.at(-1).tools.every(tool=>!['edit_workspace','update_note_agreement','write_memory'].includes(tool.function.name)));
    await page.reload({waitUntil:'domcontentloaded'});
    await tb.waitSettled(page);
    await page.locator('#bThread .resume-source').click({timeout:5000});
    await page.waitForFunction(()=>document.querySelector('#revisionDetail .revision-preview')?.innerText.includes('我没有开灯。'));
    await page.keyboard.press('Escape');
    check('resume preserves text and agreement',await page.evaluate(()=>workspaceHTML())===selectionBefore && (await api(query)).data.agreement.version===saved.data.agreement.version+1);
    await page.setViewportSize({width:390,height:844});
    await page.locator('[data-workspace-view=chat]').click();
    await page.locator('#resumeThink').click();
    await page.locator('.resume-actions').waitFor();
    await page.screenshot({path:path.join(tmp,'return-mobile.png')});
    check('mobile return panel fits',await page.locator('#resumePanel').evaluate(e=>e.scrollWidth<=e.clientWidth));
    await page.locator('#resumeThink').click();
    await page.setViewportSize({width:1440,height:960});
    for(const [index,focus] of [[0,'尚未解决的分歧'],[2,'不给润色稿']]){
      const n=requests.length;
      await page.locator('#resumeThink').click();
      await page.locator('.resume-actions button').nth(index).click();
      await page.waitForFunction(()=>!state.generating);
      check('read-only reflection '+index,requests.length===n+1 &&
        requests.at(-1).messages.findLast(m=>m.role==='user').content.includes(focus) &&
        await page.evaluate(()=>workspaceHTML())===selectionBefore);
    }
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
    const pageTitleSynced = expected => page.evaluate(title => NOTE_NAME === title && document.querySelector("#noteName").textContent === "那次告别", expected);
    await page.locator('#pmHost [data-content-type="heading"] .bn-inline-content').first().fill("手动修改标题");
    check("manual title edit updates page title without clobbering note title",await pageTitleSynced("手动修改标题"));
    await page.evaluate(()=>executeToolCall({function:{name:"set_title",arguments:JSON.stringify({title:"模型工具修改标题"})}}));
    check("set_title tool updates page title without clobbering note title",await pageTitleSynced("模型工具修改标题"));
    await page.evaluate(()=>setEditorHTML("<p>这是一篇没有标题的笔记。</p>","无标题测试"));
    check("untitled replacement never uses demo title",await pageTitleSynced("未命名笔记"));
    await page.evaluate(()=>setEditorHTML("<h1>红楼梦的那些事</h1><p>全量替换后的标题也需要同步。</p>","标题恢复测试"));
    check("full replacement synchronizes page title without saving",await pageTitleSynced("红楼梦的那些事"));
    await page.screenshot({path:path.join(tmp,"title-synced.png")});
    assert.deepEqual(errors,[]);
    console.log("PASS: no browser errors; screenshots: "+tmp);
  }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ companion-memory ════════════════════════════════════════════ */
"companion-memory": { origin: "regression-companion-memory.js", run: (require, __dirname, __filename) => {
'use strict';
// Real isolated bridge + Chrome; no production records or paid model calls.
const path=require('node:path');
const assert=require('node:assert/strict');
const tb=require('./_tb');
const harness=require('./_harness');
const check=s=>console.log('PASS: '+s);
async function until(fn){const end=Date.now()+20000;while(!await fn()){assert.ok(Date.now()<end,'fixture timeout');await new Promise(r=>setTimeout(r,50));}}
(async()=>{
  /* 夹具/桥接/清理走 harness；token/TLS/数据目录语义与旧手写引导一致。 */
  const h=await harness.create({ token:'memory-fixture-owner', stdio:'ignore' });
  const tmp=h.dir, base=h.base, token=h.token, child=h.child;
  const api=(url,data,auth=token)=>fetch(base+url,{method:data===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  const get=async url=>{const r=await api(url);assert.equal(r.status,200,url);return r.json();};
  let browser;
  /* showSettingsView 只切换内部视图，不打开设置模态；直接调用前先确保面板已打开。 */
  const ensureSettings=async p=>{ if(!await p.evaluate(()=>document.getElementById('settings').classList.contains('open'))) await p.locator('#settingsBtn').click(); };
  try{
    const create=async(title,session)=>{const d=await (await api('/api/notes',{title,session,content_md:'# '+title})).json();return {uid:d.note_uid,session:d.session,shelf:d.bookshelf_uid};};
    const a=await create('小雨的陪伴','memory-a');
    const b=await create('老周的陪伴','memory-b');
    const retention=await create('记忆保留策略','memory-retention');
    await api('/api/memory',{content:'旧全局：喜欢安静。旧约定：老周直接指出问题。'});
    const url=uid=>'/api/companion-memory?note_uid='+uid;
    assert.equal((await get(url(a.uid))).content,'');assert.equal((await get(url(b.uid))).content,'');
    assert.equal((await api('/api/companion-memory',{note_uid:a.uid,content:'与小雨约定：先听我说。下周面试还想聊聊。',expected_version:0})).status,200);
    assert.equal((await api('/api/companion-memory',{note_uid:a.uid,content:'bad'})).status,400);
    let current=await get(url(a.uid));
    assert.equal(current.current_length,current.content.length);assert.equal(current.limit,16000);
    const over=await (await api('/api/companion-memory',{note_uid:a.uid,content:'x'.repeat(16001),expected_version:current.version})).json();
    assert.equal(over.current_length,current.content.length);assert.equal(over.limit,16000);
    const conflict=await (await api('/api/companion-memory',{note_uid:a.uid,content:'stale',expected_version:0})).json();
    assert.equal(conflict.content,current.content);assert.equal(conflict.current_length,current.content.length);assert.equal(conflict.limit,16000);
    let history=await get('/api/companion-memory/revisions?note_uid='+a.uid);
    assert.equal(history.current_version,1);assert.equal(history.revisions.length,1);
    assert.equal(history.revisions[0].origin,'user');assert.equal(history.revisions[0].actor,'你');
    assert.equal((await api('/api/companion-memory/restore',null)).status,400);
    assert.equal((await api('/api/companion-memory/restore',[a.uid,1,1])).status,400);
    const other='not-a-valid-token';
    assert.equal((await api(url(a.uid),undefined,other)).status,401);
    assert.equal((await api('/api/companion-memory',{note_uid:a.uid,content:'leak',expected_version:1},other)).status,401);
    assert.equal((await get(url(b.uid))).content,'');
    check('per-notebook/user memory, mandatory CAS, legacy archive never auto-copied');
    const msg=async(session,text,role='user',meta={})=>(await (await api('/api/messages',{session,role,text,meta,turn_id:'t-'+session})).json()).id;
    const source=await msg(a.session,'今天面试有些紧张。请先听我说。');
    await msg(a.session,'我在，慢慢说。','assistant',{companion_name:'小雨'});
    const secret=await msg(b.session,'面试秘密只告诉老周。');
    const long=await msg(a.session,'开头'.repeat(7000)+'结尾关键词');
    for(let i=0;i<25;i++)await msg(a.session,'共同散步 '+i);
    const hist=uid=>'/api/companion-history?note_uid='+uid;
    let h=await get(hist(a.uid)+'&q=面试');
    assert.ok(h.messages.some(m=>m.id===source));assert.ok(!h.messages.some(m=>m.id===secret));
    assert.equal((await get(hist(a.uid)+'&id='+secret)).messages.length,0);
    assert.equal((await api(hist(a.uid),undefined,other)).status,401);
    h=await get(hist(a.uid));assert.equal(h.more,true);assert.equal(h.messages.length,20);
    const next=await get(hist(a.uid)+'&before='+h.next_cursor);assert.ok(next.messages.every(m=>m.id<h.next_cursor));
    let whole='',offset=0;
    do{const m=(await get(hist(a.uid)+'&id='+long+'&offset='+offset)).messages[0];whole+=m.text;offset=m.next;}while(offset!=null);
    assert.equal(whole,'开头'.repeat(7000)+'结尾关键词');
    const hit=(await get(hist(a.uid)+'&q=结尾关键词')).messages[0];assert.ok(hit.text.includes('结尾关键词'));
    const search=await (await api('/api/notes/search',{q:'面试',note_uid:a.uid})).json();
    assert.ok(search.messages.some(m=>m.id===source));assert.ok(!search.messages.some(m=>m.id===secret));
    assert.equal((await (await api('/api/notes/search',{q:'面试'})).json()).messages.length,0);
    check('pure conversation archive, literal search, source ownership, pagination and complete long-message reads');
    await api('/api/session',{action:'set',session:a.session,note_uid:a.uid});
    browser=await harness.launchBrowser();
    const context=await browser.newContext({viewport:{width:1280,height:900},reducedMotion:'reduce'}),page=await context.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    await page.evaluate(uid=>toolLoadNote(uid),a.uid);
    await ensureSettings(page);await page.evaluate(()=>showSettingsView('memory'));
    await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='已读取');
    assert.match(await page.locator('#memoryEditor').inputValue(),/先听我说/);
    assert.match(await page.evaluate(()=>buildSystemPrompt()),/先听我说/);
    assert.match(await page.evaluate(()=>buildSystemPrompt()),/当前用量 \d+\/16000 字/);
    assert.ok(!(await page.evaluate(()=>buildSystemPrompt())).includes('旧全局'));
    // A delayed read must not undo a successfully saved newer memory.
    let readArrived=false;const park=[];const releaseRead=()=>park.shift()?.();
    const memoryPattern='**/api/companion-memory?note_uid='+a.uid;
    await page.route(memoryPattern,async route=>{const response=await route.fetch();readArrived=true;await new Promise(r=>park.push(r));await route.fulfill({response});});
    await ensureSettings(page);await page.evaluate(()=>showSettingsView('memory'));await until(()=>readArrived);
    const beforeWrite=await get(url(a.uid));
    const written=await page.evaluate(m=>TOOL_REGISTRY.update_memory.run({content:m.content+'\n一起约好下次再聊面试。',expected_version:m.version,summary:'更新约定'}),beforeWrite);
    assert.equal(written.ok,true,JSON.stringify(written));releaseRead();
    await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='已读取');
    assert.match(await page.locator('#memoryEditor').inputValue(),/下次再聊/);
    await page.unroute(memoryPattern);
    check('memory tool persists changes; a late GET cannot roll back the saved version');
    await page.evaluate(()=>document.querySelector('#settings').classList.add('open'));
    const draftBeforeHistory=await page.locator('#memoryEditor').inputValue();
    await page.locator('#memoryEditor').fill(draftBeforeHistory+'\n尚未保存的草稿');
    await page.locator('#memoryHistory').click();
    await page.locator('#memoryHistoryRows .memory-history-version').nth(1).waitFor();
    assert.equal(await page.locator('#memoryEditor').isVisible(),false);
    await page.locator('#memoryHistoryBack').click();
    assert.equal(await page.locator('#memoryEditor').inputValue(),draftBeforeHistory+'\n尚未保存的草稿');
    await page.locator('#memoryHistory').click();
    await page.locator('#memoryHistoryRows .memory-history-version').nth(1).waitFor();
    const historyText=await page.locator('#memoryHistoryRows').innerText();
    assert.match(historyText,/并肩/);assert.match(historyText,/update_memory/);
    await page.locator('#memoryHistoryRows button').filter({hasText:'版本 1'}).first().click();
    assert.equal(await page.locator('#memoryHistoryPreview .memory-revision').count(),1);
    const historyViewport=page.viewportSize();await page.setViewportSize({width:390,height:844});
    assert.equal(await page.locator('#settingsMemoryHistory').evaluate(n=>n.scrollWidth<=n.clientWidth),true);
    await page.setViewportSize(historyViewport);
    await page.locator('#memoryHistoryPreview').getByRole('button',{name:'恢复此版本'}).click();
    await page.locator('.ask-confirm-dialog').getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await page.locator('#memoryEditor').inputValue(),draftBeforeHistory+'\n尚未保存的草稿');
    assert.equal((await get('/api/companion-memory/revisions?note_uid='+a.uid)).current_version,2);
    await page.locator('#memoryHistoryPreview').getByRole('button',{name:'恢复此版本'}).click();
    await page.locator('.ask-confirm-yes').click();
    await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='已恢复');
    assert.doesNotMatch(await page.locator('#memoryEditor').inputValue(),/下次再聊/);
    history=await get('/api/companion-memory/revisions?note_uid='+a.uid);
    assert.equal(history.current_version,3);assert.equal(history.revisions[0].summary,'恢复记忆版本 1');
    check('memory history separates browsing, preserves unsaved draft and user restore appends provenance');
    await page.locator('#memoryHistoryBack').click();
    await ensureSettings(page);await page.evaluate(()=>showSettingsView('persona'));await page.waitForFunction(()=>document.querySelector('#personaStatus').textContent==='已读取');
    await page.locator('#companionName').fill('小晴');await page.locator('#personaEditor').fill('活泼直接，温柔关心生活。');await page.locator('#personaSave').click();
    await page.waitForFunction(()=>document.querySelector('#personaStatus').textContent==='已同步');
    assert.match((await get(url(a.uid))).content,/先听我说/);
    await page.evaluate(()=>document.querySelector('#settings').classList.remove('open'));
    const newPage=await page.evaluate(()=>TOOL_REGISTRY.new_page.run({title:'第二页'}));
    assert.equal(newPage.ok,true,JSON.stringify(newPage));
    assert.equal(await page.evaluate(()=>state.noteUid),a.uid);
    assert.match(await page.evaluate(()=>buildSystemPrompt()),/先听我说/);
    const recalled=await page.evaluate(()=>TOOL_REGISTRY.recall_companion.run({q:'面试'}));
    assert.ok(recalled.messages.some(m=>m.id===source));
    check('rename/persona continuity, same memory and source across pages');
    await page.locator('.document-actions > summary').click();await page.locator('.document-actions-menu #historyBtn').click();await page.locator('#historyConversations').click();
    await page.locator('#companionHistoryQuery').fill('面试');await page.locator('#companionHistorySearch button').click();
    await page.waitForFunction(()=>document.querySelector('#companionHistoryRows').textContent.includes('先听我说'));
    assert.ok(!(await page.locator('#companionHistoryRows').innerText()).includes('秘密'));
    await page.screenshot({path:path.join(tmp,'history-desktop.png')});
    await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'history-mobile.png')});
    await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});
    await page.locator('#revisionClose').click();await page.setViewportSize({width:1280,height:900});
    await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="persona"]').click();
    const previousOwner=await page.evaluate(()=>({uid:state.noteUid,shelf:state.bookshelfUid}));
    await page.locator('#createCompanionBtn').click();await page.locator('.ask-input-field').fill('新的伙伴');
    const createdShelf=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/bookshelves' && r.request().method()==='POST');
    await page.locator('.ask-confirm-yes').click();
    const shelfResponse=await createdShelf;
    assert.equal(shelfResponse.status(),200);
    const newShelf=(await shelfResponse.json()).bookshelf.bookshelf_uid;
    assert.ok(newShelf && newShelf!==previousOwner.shelf,'independent companion creates a new shelf');
    /* Wait for this creation, not string !== object (already true), nor the old shelf.
       Creation persists the new note and reopens persona before enabling its button. */
    await page.waitForFunction(({previousOwner,newShelf})=>state.noteUid!==previousOwner.uid && state.bookshelfUid===newShelf && !!state.noteId && !state.switchingWorkspace && !document.querySelector('#bookshelfCreate').disabled,{previousOwner,newShelf});
    /* Creation opens persona; switch explicitly to memory after completion. */
    await ensureSettings(page);
    await page.evaluate(()=>showSettingsView('memory'));
    await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='暂无记忆');
    assert.equal(await page.locator('#memoryEditor').inputValue(),'');
    assert.match(await page.locator('#memoryEditor').getAttribute('placeholder'),/还没有保存长期记忆/);
    assert.equal(await page.locator('#memoryEditor').getAttribute('aria-busy'),'false');assert.equal(await page.locator('#memoryEditor').isDisabled(),false);
    /* 异步 loadCares/loadSemanticRecall 完成可能把视图切回 home；恢复模态 + memory 视图
       （preserveDraft 保持当前空记忆状态，不重新拉取）。 */
    await page.evaluate(()=>{document.querySelector('#settings').classList.add('open');showSettingsView('memory',{preserveDraft:true});});
    await page.screenshot({path:path.join(tmp,'memory-empty.png')});
    await page.route('**/api/companion-memory?*',r=>r.fulfill({status:503,json:{error:'fixture failure'}}));
    await page.locator('#memoryReload').click();await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='读取失败');
    assert.match(await page.locator('#memoryEditor').getAttribute('placeholder'),/读取失败/);assert.equal(await page.locator('#memoryEditor').getAttribute('aria-busy'),'false');assert.ok(await page.locator('#memorySave').isDisabled());
    await page.unroute('**/api/companion-memory?*');await page.locator('#memoryReload').click();await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='暂无记忆');
    await page.evaluate(()=>document.querySelector('#settings').classList.remove('open'));
    check('empty memory is not loading; failed read clears busy and retry recovers');
    assert.ok(!(await page.evaluate(()=>buildSystemPrompt())).includes('先听我说'));
    assert.match((await get(url(a.uid))).content,/先听我说/);
    await page.evaluate(uid=>toolLoadNote(uid),a.uid);await ensureSettings(page);await page.evaluate(()=>showSettingsView('memory'));await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='已读取');
    assert.match(await page.locator('#memoryEditor').inputValue(),/先听我说/);
    // Verify the actual request, not just the prompt builder.
    let sent;
    await page.route('**/api/chat/completions*',async r=>{sent=r.request().postDataJSON();await r.fulfill({json:{choices:[{message:{role:'assistant',content:'我在。'},finish_reason:'stop'}]}});});
    await page.evaluate(async base=>await saveModelConfig({base:base+'/v1',key:'fixture',model:'fixture-model'}),base);
    await page.evaluate(()=>callRealAPI('你好','',null));
    assert.match(sent.messages[0].content,/先听我说/);assert.ok(!sent.messages[0].content.includes('旧全局'));
    assert.ok(sent.tools.some(t=>t.function.name==='recall_companion'));
    const prompted=await get(url(a.uid));
    const external=prompted.content+'\n其他窗口的新约定。';
    assert.equal((await api('/api/companion-memory',{note_uid:a.uid,content:external,expected_version:prompted.version})).status,200);
    const stale=await page.evaluate(m=>TOOL_REGISTRY.update_memory.run({content:m.content+'过时模型输出',expected_version:m.version,summary:'stale'}),prompted);
    assert.equal(stale.ok,false);assert.match(stale.error,/当前用量/);assert.match(stale.error,/其他窗口的新约定/);assert.equal((await get(url(a.uid))).content,external);
    const latest=await get(url(a.uid));
    const overTool=await page.evaluate(m=>TOOL_REGISTRY.update_memory.run({content:'x'.repeat(16001),expected_version:m.version,summary:'over'}),latest);
    // Direct API already verified the structured 400 payload; this checks the model-facing wrapper preserves usage.
    assert.equal(overTool.ok,false);assert.match(overTool.error,/16000/);assert.match(overTool.error,/当前用量/);
    // Delayed reads from a previous companion cannot populate the new form.
    readArrived=false;
    await page.route(memoryPattern,async route=>{const response=await route.fetch();readArrived=true;await new Promise(r=>park.push(r));await route.fulfill({response});});
    await ensureSettings(page);await page.evaluate(()=>showSettingsView('memory'));await until(()=>readArrived);
    await page.evaluate(uid=>toolLoadNote(uid),b.uid);
    await page.waitForFunction(shelf=>state.bookshelfUid===shelf,b.shelf);
    await ensureSettings(page);await page.evaluate(()=>showSettingsView('memory'));await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='暂无记忆');
    releaseRead();await page.unroute(memoryPattern);
    assert.equal(await page.locator('#memoryEditor').inputValue(),'');
    check('stale model writes conflict; delayed previous-companion reads cannot populate a new companion');
    await page.evaluate(uid=>toolLoadNote(uid),b.uid);sent=null;await page.evaluate(()=>callRealAPI('你好','',null));
    assert.ok(!sent.messages[0].content.includes('先听我说'));
    check('new companion preserves original; source UI desktop/mobile; actual model requests reload scoped memory');
    sent=null;
    await page.evaluate(()=>handleToolCalls([
      {id:'new-companion-call',type:'function',function:{name:'new_note',arguments:JSON.stringify({title:'工具创建的新陪伴者'})}},
      {id:'stale-memory-call',type:'function',function:{name:'update_memory',arguments:JSON.stringify({content:'旧角色秘密不应转移',expected_version:0,summary:'不该执行'})}}
    ],{session:state.session,noteUid:state.noteUid,turn_id:'navigation-fixture',request_id:'navigation-request',userText:'创建一位新陪伴者',quote:null,toolHistory:[{role:'user',content:'旧角色秘密不应转移'}]}));
    assert.ok(sent);
    assert.ok(!JSON.stringify(sent.messages).includes('旧角色秘密不应转移'));
    assert.ok(JSON.stringify(sent.messages).includes('创建一位新陪伴者'));
    const created=await page.evaluate(()=>state.noteUid);
    assert.notEqual(created,b.uid);assert.equal((await get(url(created))).content,'');
    check('model-created companion receives only current request; old history and queued memory writes cannot cross');
    let version=0;
    for(let i=1;i<=105;i++){
      const r=await api('/api/companion-memory',{note_uid:retention.uid,content:'记忆版本 '+i,expected_version:version,origin:'user',summary:'保留策略 '+i});
      assert.equal(r.status,200,'retention write '+i);version=i;
    }
    history=await get('/api/companion-memory/revisions?note_uid='+retention.uid+'&limit=100');
    assert.equal(history.revisions.length,100);assert.equal(history.revisions[0].version,105);assert.equal(history.revisions.at(-1).version,6);
    check('memory ledger keeps the latest 100 versions with versioned retention');
    assert.deepEqual(errors,[]);
    console.log('Artifacts: '+tmp);
  }finally{await browser?.close();await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ heading-fold ════════════════════════════════════════════════ */
"heading-fold": { origin: "regression-insights.js", run: (require) => {
'use strict';
// 标题箭头折叠回归：真点击折叠/展开、不改文档、无脚本报错。
const assert = require('node:assert/strict');
const harness = require('./_harness');
const tb = require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
(async () => {
  const h = await harness.create({ token: 'heading-fold-isolated-owner' });
  let browser;
  try {
    browser = await harness.launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', e => { errors.push(e.message); console.error('PAGEERROR', e.stack); });
    await tb(page, h.token);
    await page.addInitScript(() => { localStorage.setItem('alongside.mode', 'quiet'); });
    await page.goto(h.base + '/alongside-notes.html', { waitUntil: 'commit' });
    await tb.waitSettled(page);
    await page.waitForFunction(() => window.pmView && window.__alongsideBN?.ready(), null, { timeout: 20000 });
    await page.evaluate(async () => { await toolNewNote('标题折叠测试'); await revisionChain; });
    const paraId = await page.evaluate(() => {
      const doc = window.__alongsideBN.getDocument();
      const ref = doc[doc.length - 1];
      const made = window.__alongsideBN.insertBlocks([
        { type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: '第一章 初见', styles: {} }] },
        { type: 'paragraph', content: [{ type: 'text', text: '贾宝玉初见林黛玉，说这个妹妹我曾见过的，两人都有似曾相识之感。', styles: {} }] },
        { type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '第二章 起社', styles: {} }] },
      ], ref, 'after');
      updateWatch(); toolSaveNote(null, true);
      return made?.[1]?.id || null;
    });
    assert.ok(paraId, '插入的正文块要能取回块 id');
    const targetId = await page.evaluate(() => window.__alongsideBN.getDocument().find((b, i) => i > 0 && b.type === 'heading')?.id);
    await page.waitForFunction(() => document.querySelectorAll('#pmHost .alongside-heading-toggle').length >= 2);
    const docBeforeWidget = await page.evaluate(() => JSON.stringify(window.__alongsideBN.getDocument()));
    const widget = page.locator('#pmHost .alongside-heading-toggle[data-heading-id="' + targetId + '"]');
    if (await widget.getAttribute('aria-expanded') === 'false') await widget.click();
    await widget.click();
    await page.waitForFunction(id => getComputedStyle(document.querySelector('#pmHost [data-id="' + id + '"]')).display === 'none', paraId);
    assert.equal(await widget.getAttribute('aria-expanded'), 'false', '折叠后 aria-expanded 应为 false');
    assert.equal(await page.evaluate(() => JSON.stringify(window.__alongsideBN.getDocument())), docBeforeWidget, '正文箭头折叠不得改变文档');
    await widget.click();
    await page.waitForFunction(id => getComputedStyle(document.querySelector('#pmHost [data-id="' + id + '"]')).display !== 'none', paraId);
    assert.equal(await widget.getAttribute('aria-expanded'), 'true', '展开后 aria-expanded 应恢复为 true');
    assert.deepEqual(errors, [], '页面无脚本报错');
    console.log('PASS: real heading arrow clicks fold/unfold and leave document unchanged');
  } finally {
    await browser?.close();
    await h.close();
  }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
}},

/* ═══ inbox ═══════════════════════════════════════════════════════ */
"inbox": { origin: "regression-inbox.js", run: (require, __dirname, __filename) => {
'use strict';
// 随手记收件箱回归：捕捉/清单/归档 API 与用户隔离 + 资料面板新 tab 的 UI 冒烟。
const assert = require('node:assert/strict');
const path = require('node:path');
const harness = require('./_harness');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
(async () => {
  /* 共享夹具：符号链接静态资源 + bind 探测端口 + token 校验就绪 + 自动清理。 */
  const h = await harness.create({ token: 'inbox-isolated-owner' });
  const tmp = h.artifacts('alongside-inbox-');
  try{
    assert.equal((await h.raw('inbox', undefined, { token: null })).status, 401, '无令牌必须 401');
    const cap = async (text, auth) => (await h.raw('inbox', { text }, auth === undefined ? {} : { token: auth })).json();
    const a1 = await cap('想到：宝玉出门要带手炉');
    assert.ok(a1.id > 0);
    await cap('第二个念头');
    assert.equal((await h.raw('inbox', { text: '' })).status, 400, '空内容拒绝');
    assert.equal((await h.raw('inbox', { text: 'x'.repeat(2001) })).status, 400, '超长拒绝');
    let list = (await (await h.raw('inbox')).json()).items;
    assert.equal(list.length, 2);
    assert.ok(list[0].text.includes('第二个念头'), '新条目在前');
    assert.equal((await h.raw('inbox', undefined, { token: 'not-a-valid-token' })).status, 401, '错误令牌不可读');
    assert.equal((await h.raw('inbox/archive', { id: a1.id }, { token: 'not-a-valid-token' })).status, 401, '错误令牌不可归档');
    assert.deepEqual(await (await h.raw('inbox/archive', { id: a1.id })).json(), { ok: true });
    assert.equal((await h.raw('inbox/archive', { id: a1.id })).status, 404, '重复归档 404');
    list = (await (await h.raw('inbox')).json()).items;
    assert.equal(list.length, 1);
    const archived = (await (await h.raw('inbox?status=archived')).json()).items;
    assert.equal(archived.length, 1, '归档清单可查');
    console.log('PASS: capture/list/archive API with per-user isolation');
    const page = await h.openPage();
    const errors = page.errors;
    assert.ok(await page.evaluate(()=>!!TOOL_REGISTRY.read_inbox),'read_inbox 工具应已注册');
    await page.locator('#materialsReopen').click();
    await page.locator('#inboxTab').click();
    await page.waitForFunction(()=>!document.querySelector('#inboxListView').hidden);
    await page.locator('#inboxBody .inbox-input').fill('面板里随手记的一条');
    await page.locator('#inboxBody .inbox-send').click();
    await page.waitForFunction(()=>document.querySelector('#inboxBody')?.textContent.includes('面板里随手记的一条'),null,{polling:100,timeout:8000});
    while(await page.locator('#inboxBody .inbox-item').count()){   // 逐条归档至清空
      await page.locator('#inboxBody .inbox-item button').last().click();
      await page.waitForFunction(n=>document.querySelectorAll('#inboxBody .inbox-item').length<n,await page.locator('#inboxBody .inbox-item').count(),{polling:100,timeout:8000});
    }
    await page.waitForFunction(()=>document.querySelector('#inboxBody')?.textContent.includes('收件箱是空的'),null,{polling:100,timeout:10000});
    assert.deepEqual(errors,[],'页面无脚本报错');
    console.log('PASS: inbox tab capture and archive from the materials panel');
    await page.screenshot({ path: path.join(tmp,'inbox.png') });
  }finally{
    await h.close();
  }
  console.log('ALL PASS');
})().catch(e=>{ console.error('FAIL', e); process.exit(1); });
}},

/* ═══ search-load-chain ═══════════════════════════════════════════ */
"search-load-chain": { origin: "regression-search-load-chain.js", run: (require, __dirname, __filename) => {
'use strict';
/* Offline model-only mock: real bridge search/load, real dispatcher and continuation.
   The mock learns the load UID only from the model's incoming tool-result history. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const harness = require('./_harness');
const tb = require('./_tb');
const { installTrace, returnedUids, requireSearch, requireSearchLoadChain } = require('./_search-load-trace');

(async () => {
  const tmp = harness.fixtureDir({kind:'full',prefix:'alongside-search-load-'});
  let bridge, browser;
  try {
    bridge = await harness.startBridge({cwd:tmp,token:'search-load-fixture'});
    const api = harness.apiClient(bridge.base, bridge.token);
    const seeded = await api('notes', {title:'旅行清单',content_md:'# 旅行清单\n\n停靠点：镰仓的海边小城。\n\n要带相机。'});
    const seededUid = seeded.note?.note_uid || seeded.note_uid;
    assert.ok(seededUid);
    browser = await harness.launchBrowser();
    const page = await browser.newPage({viewport:{width:1440,height:960}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await tb(page, bridge.token);
    await page.addInitScript(() => localStorage.setItem('alongside.cfg', JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.goto(bridge.base, {waitUntil:'commit'});
    await tb.waitSettled(page);
    await page.evaluate(async () => {
      await savePreference('review', false);
      await setEditorHTML('<h1>当前手记</h1><p>当前内容保持不变。</p>');
      await toolSaveNote(null, true);
    });
    const originalUid = await page.evaluate(() => state.noteUid);
    assert.notEqual(originalUid, seededUid);
    await installTrace(page);
    let requests = 0, learnedUid;
    const routeErrors = [];
    await page.route('**/api/chat/completions*', async route => {
      try {
        const body = route.request().postDataJSON();
        requests++;
        let step;
        if (requests === 1) {
          step = ['search_notes', {query:'旅行清单'}];
        } else if (requests === 2) {
          const toolMessages = body.messages.filter(m => m.role === 'tool');
          assert.ok(toolMessages.length, 'search result must reach the model continuation');
          const result = JSON.parse(toolMessages[toolMessages.length - 1].content);
          const uids = returnedUids(result);
          assert.equal(uids.length, 1, 'fixture search returns exactly one UID');
          learnedUid = uids[0];
          step = ['load_note', {note_uid:learnedUid}];
        } else {
          assert.equal(requests, 3, 'load must reach final continuation');
          const toolMessages = body.messages.filter(m => m.role === 'tool');
          assert.equal(JSON.parse(toolMessages[toolMessages.length - 1].content).ok, true);
        }
        const delta = step
          ? {tool_calls:[{index:0,id:'chain-'+requests,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}
          : {content:'已搜索并打开旅行清单。'};
        if (requests === 1) assert.equal(body.stream, true, 'initial model response uses SSE');
        if (body.stream) {
          await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta,finish_reason:step?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});
        } else {
          await route.fulfill({json:{choices:[{message:{role:'assistant',...delta},finish_reason:step?'tool_calls':'stop'}]}});
        }
      } catch (error) {
        routeErrors.push(error.message);
        await route.fulfill({status:400,json:{error:{message:error.message}}});
      }
    });
    if (await page.locator('#orb').isVisible()) await page.locator('#orb').click();
    await page.locator('#bInput').fill('请先搜索历史笔记，找到《旅行清单》，再打开这篇笔记到工作区。');
    await page.locator('#bSend').click();
    await page.waitForFunction(() => !state.generating && !document.querySelector('#bInput').value, null, {timeout:30000});
    assert.deepEqual(routeErrors, []);
    assert.equal(requests, 3);
    assert.equal(learnedUid, seededUid);
    const trace = await page.evaluate(() => window.__searchLoadTrace);
    requireSearch(trace, seededUid);
    requireSearchLoadChain(trace, seededUid);
    assert.deepEqual(trace.map(e => e.name), ['search_notes','load_note']);
    assert.equal(await page.evaluate(() => state.noteUid), seededUid);
    assert.equal(await page.evaluate(() => window.__alongsidePM.getTitleText()), '旅行清单');
    assert.match(await page.evaluate(() => window.__alongsidePM.docToMarkdown()), /镰仓的海边小城/);
    const chat = await page.locator('.b-msg.ai').allTextContents();
    assert.ok(chat.some(text => text.includes('已搜索并打开旅行清单。')), 'final continuation displayed');
    assert.ok(!chat.some(text => text.includes('已停止')), 'load did not abort its turn');
    assert.deepEqual(errors, []);
    // Mutate real captured evidence to guard against false-positive validators.
    const reversed = structuredClone(trace).reverse();
    assert.throws(() => requireSearchLoadChain(reversed, seededUid));
    const failed = structuredClone(trace); failed[0].result.ok = false;
    assert.throws(() => requireSearchLoadChain(failed, seededUid));
    const keywords = structuredClone(trace); keywords[0].result.result = '旅行 镰仓 海边';
    assert.throws(() => requireSearch(keywords, seededUid));
    const wrong = structuredClone(trace); wrong[1].args.note_uid = 'wrong';
    assert.throws(() => requireSearchLoadChain(wrong, seededUid));
    console.log('PASS: offline model search → returned UID → load → final continuation; negative traces rejected');
  } finally {
    await browser?.close();
    await bridge?.stop();
    fs.rmSync(tmp, {recursive:true,force:true});
  }
})().catch(error => { console.error('FAIL:', error.stack); process.exitCode = 1; });
}},
});
