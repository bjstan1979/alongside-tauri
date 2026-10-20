"use strict";
/* 浏览器回归 · 陪伴者、记忆、发酵与检索（7 个套件）
   用法：node test/browser/companion.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本；本域共享一个浏览器进程。
   套件 ← 原文件：
     companion             ← test/regression-companion.js
     semantic-index        ← test/regression-semantic-index.js
     companion-memory      ← test/regression-companion-memory.js
     insights              ← test/regression-insights.js
     inbox                 ← test/regression-inbox.js
     ferment               ← test/regression-ferment.js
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
  bridge=await harness.startBridge({ cwd:tmp, token:'companion-isolated-test', stdio:['ignore','pipe','pipe'] });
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
}},

/* ═══ semantic-index ══════════════════════════════════════════════ */
"semantic-index": { origin: "regression-semantic-index.js", run: (require, __dirname, __filename) => {
'use strict';
// Deterministic browser edge coverage. Real embedding-provider acceptance is separate.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const {spawn} = require('node:child_process');
const tb = require('./_tb');

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return {promise, resolve}; };
const within = async promise => {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out waiting for intercepted batch')), 6000);
  })]); } finally { clearTimeout(timer); }
};
const batch = remaining => ({enabled:true, indexing:{partial:remaining !== 0, remaining}});
(async () => {
  const harness = require('./_harness');
  const tmp = harness.fixtureDir({ kind:'full', prefix:'alongside-semantic-index-' });
  const token = 'semantic-index-isolated-test';
  const bridge = await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'] });
  const base = bridge.base, child = bridge.child;
  const log = fs.createWriteStream(path.join(tmp, 'bridge.log'));
  child.stdout.pipe(log); child.stderr.pipe(log);
  const api = async (url, body) => {
    const res = await fetch(base + url, {method:body === undefined ? 'GET' : 'POST',
      headers:{'X-Alongside-Token':token, 'Content-Type':'application/json'},
      ...(body === undefined ? {} : {body:JSON.stringify(body)})});
    assert.ok(res.ok, url + ': HTTP ' + res.status);
    return res.json();
  };
  let browser;
  const failures = [];
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (await fetch(base + '/alongside-notes.html').then(r => r.ok).catch(() => false)) { ready = true; break; }
      await new Promise(r => setTimeout(r, 100));
    }
    assert.ok(ready, 'isolated bridge started; logs: ' + tmp);
    browser = await harness.launchBrowser();
    // Each case gets fresh browser state, independent route queues and a hard request cap.
    const run = async (name, steps, exercise) => {
      const context = await browser.newContext({viewport:{width:1440,height:960}});
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      const errors = [], requests = [], preferences = [], gates = [];
      let unexpected = 0;
      page.on('pageerror', e => errors.push(e.message));
      try {
        await tb(page, token);
        await page.addInitScript(() => localStorage.setItem('alongside.mode', 'quiet'));
        await page.route('**/api/companion-history/semantic/preferences**', async route => {
          preferences.push({method:route.request().method(), url:route.request().url()});
          await route.fulfill({json:{enabled:true, provider_enabled:true}});
        });
        await page.route('**/api/companion-history/semantic/reindex', async route => {
          const body = route.request().postDataJSON();
          requests.push(body);
          const step = steps[requests.length - 1];
          if (!step) { unexpected++; return route.fulfill({status:500,json:{error:'unexpected extra batch'}}); }
          if (step.entered) step.entered.resolve();
          if (step.gate) { gates.push(step.gate); await step.gate.promise; }
          await route.fulfill({status:step.status || 200, json:step.data || batch(0)});
        });
        await page.goto(base + '/alongside-notes.html', {waitUntil:'domcontentloaded'});
        await tb.waitSettled(page);
        await page.evaluate(async () => {
          await toolNewNote('语义索引回归');
          await setEditorHTML('<h1>语义索引回归</h1><p>仅合成数据。</p>');
          await toolSaveNote(null, true);
        });
        const open = async () => {
          await page.locator('#settingsBtn').click();
          await page.locator('#settingsHome [data-settings-view="memory"]').click();
          await page.waitForFunction(() => !document.querySelector('#semanticReindex').disabled, null, {timeout:6000});
          assert.ok(preferences.length, 'preferences are intercepted');
        };
        const click = () => page.locator('#semanticReindex').click();
        const idle = async text => {
          await page.waitForFunction(expected => {
            const b = document.querySelector('#semanticReindex');
            return !b.disabled && document.querySelector('#semanticStatus').textContent.includes(expected);
          }, text, {timeout:6000});
          assert.equal(await page.locator('#semanticStop').isVisible(), false, 'stop is hidden when idle');
          // A bounded negative-observation window catches timer-driven accidental retries.
          const count = requests.length;
          await page.waitForTimeout(150);
          assert.equal(requests.length, count, 'paused/completed operation sends no more batches');
        };
        await exercise({page, requests, preferences, open, click, idle});
        assert.equal(unexpected, 0, 'no requests beyond the scripted batches');
        assert.deepEqual(errors, [], 'no uncaught browser errors');
        console.log('PASS: ' + name);
      } catch (e) {
        failures.push(name + ': ' + e.message + (errors.length ? '\nBrowser errors: ' + errors.join('; ') : ''));
        console.error('FAIL: ' + failures.at(-1));
      } finally {
        // Release intercepted in-flight responses even after a failed assertion.
        for (const step of steps) if (step.gate) step.gate.resolve();
        for (const gate of gates) gate.resolve();
        await context.close();
      }
    };
    await run('one click drains three batches; completed rebuild starts fresh',
      [{data:batch(4)}, {data:batch(2)}, {data:batch(0)}, {data:batch(0)}],
      async ({requests, open, click, idle}) => {
        await open(); await click(); await idle('已完成');
        assert.deepEqual(requests.map(r => r.continue), [false,true,true]);
        assert.ok(requests.every(r => r.note_uid === requests[0].note_uid));
        await click(); await idle('已完成');
        assert.deepEqual(requests.map(r => r.continue), [false,true,true,false]);
      });
    const stopped = deferred(), stopGate = deferred();
    await run('stop waits for current batch; resume preserves completed work',
      [{data:batch(4)}, {data:batch(2), entered:stopped, gate:stopGate}, {data:batch(0)}],
      async ({page, requests, open, click, idle}) => {
        await open(); await click(); await within(stopped.promise);
        assert.equal(await page.locator('#semanticReindex').isDisabled(), true);
        await page.locator('#semanticStop').click();
        assert.equal(await page.locator('#semanticStop').isDisabled(), true);
        assert.match(await page.locator('#semanticStatus').innerText(), /当前批次/);
        assert.equal(requests.length, 2, 'stop does not cancel the current batch or start another');
        stopGate.resolve(); await idle('已停止');
        assert.match(await page.locator('#semanticReindex').innerText(), /继续/);
        await click(); await idle('已完成');
        assert.deepEqual(requests.map(r => r.continue), [false,true,true]);
      });
    for (const [name, response, text] of [
      ['HTTP failure', {status:503,data:{error:'synthetic provider unavailable'}}, '操作失败'],
      ['provider failure', {data:{enabled:true,reason:'embedding_failed',indexing:{partial:true,remaining:2}}}, '嵌入失败'],
      ['malformed response', {data:{indexing:{partial:true,remaining:2}}}, '操作失败'],
      ['missing partial flag', {data:{enabled:true,indexing:{remaining:2}}}, '操作失败']
    ]) {
      await run(name + ' pauses and retries with continue', [response, {data:batch(0)}],
        async ({page, requests, open, click, idle}) => {
          await open(); await click(); await idle(text);
          assert.equal(requests.length, 1);
          assert.match(await page.locator('#semanticReindex').innerText(), /继续/);
          assert.equal(await page.locator('#semanticEnabled').isChecked(), true);
          await click(); await idle('已完成');
          assert.deepEqual(requests.map(r => r.continue), [false,true]);
        });
    }
    for (const [name, values] of [
      ['unchanged remaining', [3,3]], ['increasing remaining', [3,4]],
      ['missing remaining', [undefined]], ['string remaining', ['2']],
      ['negative remaining', [-1]], ['fractional remaining', [1.5]],
      ['unsafe remaining', [Number.MAX_SAFE_INTEGER + 1]]
    ]) {
      await run(name + ' pauses without looping', [...values.map(n => ({data:batch(n)})), {data:batch(0)}],
        async ({page, requests, open, click, idle}) => {
          await open(); await click(); await idle('未取得进展');
          assert.equal(requests.length, values.length);
          assert.match(await page.locator('#semanticReindex').innerText(), /继续/);
          await click(); await idle('已完成');
          assert.equal(requests.at(-1).continue, true);
        });
    }
    const entered = deferred(), switchGate = deferred();
    await run('bookshelf switch during response prevents next old-scope request',
      [{data:batch(3), entered, gate:switchGate}],
      async ({page, requests, preferences, open, click}) => {
        const shelf = (await api('/api/bookshelves', {title:'语义回归另一书架'})).bookshelf;
        await page.evaluate(() => document.dispatchEvent(new Event('alongside:bookshelf-changed')));
        await page.waitForFunction(uid => [...document.querySelector('#bookshelfSelect').options].some(o => o.value === uid), shelf.bookshelf_uid);
        await open(); await click(); await within(entered.promise);
        const originalNote = requests[0].note_uid;
        // Close only the settings overlay, then use the real bookshelf selector.
        await page.locator('#settingsBtn').click();
        await page.locator('#bookshelfBtn').click();
        await page.locator('#bookshelfSelect').selectOption(shelf.bookshelf_uid);
        await page.locator('#bookshelfNewNote').click();
        await page.locator('.ask-input-field').fill('另一书架中的合成笔记');
        await page.locator('.ask-confirm-yes').click();
        await page.waitForFunction(uid => state.bookshelfUid === uid && !state.switchingWorkspace, shelf.bookshelf_uid);
        switchGate.resolve();
        await page.waitForFunction(() => document.querySelector('#semanticStop').hidden, null, {timeout:6000});
        await page.waitForTimeout(150);
        assert.equal(requests.length, 1, 'late old-scope response cannot schedule another batch');
        assert.equal(requests[0].note_uid, originalNote);
        assert.ok(preferences.length >= 1);
        assert.doesNotMatch(await page.locator('#semanticStatus').textContent(), /剩余消息数： 3/);
      });
    await run('care form and prompt omit legacy next_step', [], async ({page, open}) => {
      const uid = await page.evaluate(() => state.noteUid);
      const existing = await api('/api/companion-cares?note_uid=' + encodeURIComponent(uid));
      await api('/api/companion-cares', {note_uid:uid,expected_version:existing.version,action:'upsert',
        title:'合成牵挂',description:'只保留说明',status:'active',confirmed:true});
      // Simulate an older persisted record returned by the server.
      await page.route('**/api/companion-cares?**', async route => {
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({response,json:{...data,cares:data.cares.map(c => ({...c,next_step:'LEGACY_NEXT_STEP_MUST_NOT_LEAK'}))}});
      });
      await open();
      await page.locator('#caresRows button').filter({hasText:'编辑牵挂'}).first().click();
      assert.equal(await page.locator('#careTitle').inputValue(), '合成牵挂');
      assert.equal(await page.locator('#careNextStep').count(), 0);
      assert.doesNotMatch(await page.locator('#caresForm').innerText(), /下一步/);
      const prompt = await page.evaluate(() => buildSystemPrompt());
      assert.match(prompt, /合成牵挂/);
      assert.doesNotMatch(prompt, /LEGACY_NEXT_STEP_MUST_NOT_LEAK|next_step/);
    });
    assert.deepEqual(failures, [], 'browser regression failures; isolated logs: ' + tmp);
    console.log('PASS: semantic index browser regression; isolated logs: ' + tmp);
  } finally {
    if (browser) await browser.close();
    child.kill();
    log.end();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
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
    await page.evaluate(()=>document.querySelector('#settings').classList.add('open'));
    await page.locator('.legacy-memory:not(.memory-history) summary').click();await page.locator('#legacyMemoryLoad').click();
    await page.waitForFunction(()=>document.querySelector('#legacyMemoryEditor').value.includes('旧全局'));
    await page.locator('#legacyMemoryEditor').evaluate(n=>n.setSelectionRange(4,9));
    await page.locator('#legacyMemoryCopy').click();assert.match(await page.locator('#memoryEditor').inputValue(),/喜欢安静/);
    await page.locator('#memorySave').click();await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='已保存');
    assert.match((await get('/api/memory')).content,/老周/);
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
    check('real UI selected legacy import, rename/persona continuity, same memory and source across pages');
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
    assert.ok(await page.locator('#memoryEmptyHint').isVisible());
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

/* ═══ insights ════════════════════════════════════════════════════ */
"insights": { origin: "regression-insights.js", run: (require, __dirname, __filename) => {
'use strict';
// 本页洞察回归：大纲渲染与跳块、相关段落按钮（停用提示 / mock 结果点击跳块）。
const { chromium } = require('playwright'),tb=require('./_tb');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const net = require('node:net');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
(async () => {
  const harness = require('./_harness');
  const tmp = harness.fixtureDir({ kind:'full', prefix:'alongside-insights-' });
  const token = 'insights-isolated-owner';
  const bridge = await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'] });
  const base = bridge.base, port = bridge.port, child = bridge.child;
  let browser;
  try{
    await new Promise((resolve,reject)=>{const end=Date.now()+15000;const t=setInterval(async()=>{try{if((await fetch(base+'/api/embed/status')).status===401){clearInterval(t);resolve();}}catch{}if(Date.now()>end){clearInterval(t);reject(new Error('fixture timeout'));}},50);});
    browser = await harness.launchBrowser();
    const page = await browser.newPage({ viewport:{width:1440,height:960}, reducedMotion:'reduce' });
    const errors = []; page.on('pageerror', e=>{ errors.push(e.message); console.error('PAGEERROR', e.stack); });
    page.on('console', m=>{ if(m.text().includes('[ins-dbg]')) console.log('PAGE:',m.text()); });
    await require('./_tb')(page, token);
    await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/digest-model',key:'fixture',model:'fixture'}));});
    await page.goto(base+'/alongside-notes.html',{waitUntil:'commit'});
    await require('./_tb').waitSettled(page);
    /* 绑定时机不依赖宿主脚本同步执行的巧合：等编辑器就绪再点开关（与其余回归一致） */
    await page.waitForFunction(()=>window.pmView&&window.__alongsideBN?.ready(),null,{timeout:20000});
    await tb.toggleTail(page);
    assert.equal(await page.locator('#pageInsights .ins-trigger').count(),0,'左上角不再显示大纲浮层入口');
    await page.evaluate(async()=>{ await toolNewNote('洞察测试'); await revisionChain; });
    /* 造正文：两个标题 + 一段足长正文（≥24 字符，可作相关段落查询源） */
    const paraId = await page.evaluate(()=>{
      const doc = window.__alongsideBN.getDocument();
      const ref = doc[doc.length-1];
      const made = window.__alongsideBN.insertBlocks([
        { type:'heading', props:{ level:1 }, content:[{ type:'text', text:'第一章 初见', styles:{} }] },
        { type:'paragraph', content:[{ type:'text', text:'贾宝玉初见林黛玉，说这个妹妹我曾见过的，两人都有似曾相识之感。', styles:{} }] },
        { type:'heading', props:{ level:2 }, content:[{ type:'text', text:'第二章 起社', styles:{} }] },
      ], ref, 'after');
      updateWatch(); toolSaveNote(null,true);
      return made?.[1]?.id || null;
    });
    assert.ok(paraId,'插入的正文块要能取回块 id');
    await page.waitForFunction(()=>document.querySelector('#insRelated .ins-related-btn'));
    const targetId = await page.evaluate(()=>window.__alongsideBN.getDocument().find(b=>b.type==='heading' && b.content?.[0]?.text!=='未命名笔记')?.id);
    await page.waitForFunction(()=>document.querySelectorAll('#pmHost .alongside-heading-toggle').length>=2);

    const docBeforeWidget = await page.evaluate(()=>JSON.stringify(window.__alongsideBN.getDocument()));
    const widget = page.locator('#pmHost .alongside-heading-toggle[data-heading-id="'+targetId+'"]');
    if(await widget.getAttribute('aria-expanded') === 'false') await widget.click();
    await widget.click();
    await page.waitForFunction(id=>getComputedStyle(document.querySelector('#pmHost [data-id="'+id+'"]')).display==='none', paraId);
    assert.equal(await page.evaluate(()=>JSON.stringify(window.__alongsideBN.getDocument())),docBeforeWidget,'正文箭头折叠不得改变文档');

    assert.equal(await page.evaluate(id=>{
      const store=JSON.parse(localStorage.getItem('alongside.headingCollapse.v1.'+state.noteUid));
      return store[state.pageId].includes(id);
    },targetId),true,'正文箭头保存当前页折叠偏好');
    await widget.click();
    await page.waitForFunction(id=>getComputedStyle(document.querySelector('#pmHost [data-id="'+id+'"]')).display!=='none', paraId);
    console.log('PASS: real heading arrow clicks fold/unfold, persist preferences and leave document unchanged');
    await page.waitForFunction(id=>{
      const n=document.querySelector('#pmHost [data-id="'+id+'"]');
      if(!n) return false;
      const r=n.getBoundingClientRect();
      return r.top>=0 && r.bottom<=innerHeight;
    },targetId,{polling:100,timeout:5000});
    console.log('PASS: heading arrow remains visible after folding');
    /* 布局可达性：面板必须在 .page 滚动容器内，滚到正文底部后对用户可见
       （body overflow hidden，面板在 .page 外=视口外折叠区，人类永远看不到） */
    const placement = await page.evaluate(()=>{
      const panel=document.querySelector('#pageInsights'), pageEl=document.querySelector('.page'), paper=document.querySelector('#pmHost');
      return {inPage:panel?.parentElement===pageEl, afterPaper:!!(panel&&paper&&(paper.compareDocumentPosition(panel)&Node.DOCUMENT_POSITION_FOLLOWING)), afterBacklinks:panel.previousElementSibling?.id==='backlinks'};
    });
    assert.ok(placement.inPage&&placement.afterPaper&&placement.afterBacklinks,'相关段落和回顾应位于正文及反向链接之后：'+JSON.stringify(placement));
    const blPlace = await page.evaluate(async()=>{
      const panel=document.querySelector('#backlinks'), pageEl=document.querySelector('.page');
      if(!panel) return {missing:true};
      pageEl.scrollTop=pageEl.scrollHeight;
      await new Promise(r=>setTimeout(r,120));
      const b=panel.getBoundingClientRect();
      return {inPage:panel.parentElement===pageEl,reachable:b.bottom<=innerHeight+1};
    });
    assert.ok(blPlace.missing||blPlace.inPage,'反向链接面板也应随正文滚动：'+JSON.stringify(blPlace));
    await tb.toggleTail(page);
    assert.equal(await page.locator('#pageInsights').isVisible(),false,'工具栏开关收起页尾洞察');
    assert.equal(await widget.isVisible(),true,'页尾开关不隐藏正文箭头');
    await tb.toggleTail(page);
    assert.equal(await page.locator('#pageInsights').isVisible(),true);
    console.log('PASS: page-tail controls share the backlinks toggle; heading arrows stay independent');
    /* 相关段落：夹具无 embedding.json → 服务端 enabled:false → 明确提示而非静默 */
    await page.locator('#insRelated .ins-related-btn').click();
    await page.waitForFunction(()=>document.querySelector('#insRelated').textContent.includes('语义检索未启用'));
    /* mock 相关段落：返回同笔记另一块 → 点击应滚动+flash */
    await page.route('**/api/related', async route=>{
      const req=route.request().postDataJSON();
      assert.ok(req.texts.length>=1 && req.texts.every(x=>x.id&&x.text),'related 请求须带块 id 与文本');
      await route.fulfill({ json:{ enabled:true, results:[{ note_uid: req.note_uid, page_id: req.page_id, block_id: paraId, score: 0.93, snippet: '贾宝玉初见林黛玉', note_title: '洞察测试', page: 1 }] } });
    });
    await tb.toggleTail(page);
    await tb.toggleTail(page); // 重建页尾面板
    await page.locator('#insRelated .ins-related-btn').click();
    await page.waitForFunction(()=>document.querySelector('#insRelated .ins-item'));
    assert.ok((await page.locator('#insRelated .ins-item').innerText()).includes('0.93'));
    await page.locator('#insRelated .ins-item').first().click();
    await page.waitForFunction(id=>{
      const n=document.querySelector('#pmHost [data-id="'+id+'"]');
      if(!n) return false;
      const r=n.getBoundingClientRect();
      return r.top>=0 && r.bottom<=innerHeight;
    },paraId,{polling:100,timeout:5000});
    assert.equal(await page.evaluate(()=>window.__alongsideBN.getDocument().some(b=>b.type==='heading')),true);
    assert.deepEqual(errors,[],'页面无脚本报错');
    console.log('PASS: related result click loads same-note block with flash highlight');
    /* 失败恢复：请求 500 后按钮必须复活（曾因重建发生在清忙标志前而永久灰死） */
    await page.route('**/api/related', route=>route.fulfill({status:500,json:{error:'fixture fail'}}));
    await tb.toggleTail(page);
    await tb.toggleTail(page); // 重建页尾面板
    await page.locator('#insRelated .ins-related-btn').click();
    await page.waitForFunction(()=>{const b=document.querySelector('#insRelated .ins-related-btn');return b&&b.disabled===false&&b.textContent.includes('找相关段落');},null,{polling:100,timeout:10000});
    await page.unroute('**/api/related');
    console.log('PASS: related button recovers after failure (no permanent disable)');
    /* 口语版回顾：单发模型调用（不进会话）+ TTS 播放，文本留在面板可读 */
    await page.route('**/api/chat/completions*', async route=>{
      const req=route.request().postDataJSON();
      assert.equal(req.stream,false,'回顾请求必须非流式');
      assert.ok(req.messages[0].content.includes('口语版回顾'),'须带口语回顾系统提示');
      assert.ok(!req.messages[0].content.includes('COMPANION'),'回顾不携带陪伴人格底座');
      await route.fulfill({ json:{ choices:[{ message:{ role:'assistant', content:'这是这一页的口语版回顾：宝玉初见黛玉，两人都有似曾相识之感。' } }] } });
    });
    await page.route('**/api/voice/tts', async route=>{
      await route.fulfill({ json:{ b64:'//uQxAAAAAAA=', mime:'audio/mpeg' } });
    });
    await page.locator('#pageInsights .ins-digest-btn').click();
    await page.waitForFunction(()=>document.querySelector('#pageInsights .ins-digest-text')?.textContent.includes('口语版回顾：'),null,{polling:100,timeout:15000});
    assert.ok((await page.locator('#pageInsights .ins-digest-btn').innerText()).includes('重播'),'完成后按钮变重播');
    console.log('PASS: spoken digest generates one-shot, stays readable in panel, button flips to replay');
    await tb.openMaterials(page);
    await page.locator('#materialsPanel').waitFor({state:'visible'});
    assert.equal(await page.locator('#pageInsights').isVisible(),true,'资料库打开时页尾面板仍可见');
    await page.screenshot({ path: path.join(tmp,'outline-with-library.png') });
    await page.locator('#materialsClose').click();
    await page.setViewportSize({width:390,height:844});
    /* 手机上是分页：先切到「笔记正文」再量页尾浮层。 */
    await page.locator('[data-workspace-view="note"]').click();
    await page.locator('#pageInsights').scrollIntoViewIfNeeded();
    const mobile = await page.locator('#pageInsights').boundingBox();
    assert.ok(mobile && mobile.x >= 0 && mobile.x + mobile.width <= 391,'窄屏浮层不得溢出屏幕：'+JSON.stringify(mobile));
    await page.screenshot({ path: path.join(tmp,'outline-mobile.png') });
    console.log('PASS: page-tail insights and reference library coexist; narrow-screen panel stays within viewport');
    console.log('Evidence:', tmp);
  }finally{
    try{ if(browser) await browser.close(); }catch{}
    try{ if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;} }catch{}
    try{ fs.rmSync(tmp,{recursive:true,force:true}); }catch{}
  }
  console.log('ALL PASS');
})().catch(e=>{ console.error('FAIL', e); process.exit(1); });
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

/* ═══ ferment ═════════════════════════════════════════════════════ */
"ferment": { origin: "regression-ferment.js", run: (require, __dirname, __filename) => {
'use strict';
// Isolated bridge database and real Chrome. Synthetic outcomes; no model calls.
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict'),tb=require('./_tb');
const harness=require('./_harness');
(async()=>{
  /* 夹具/桥接/清理走 harness；ferment 还要直读 db（finally 里 db?.close()），从句柄取路径。 */
  const h=await harness.create({ token:'ferment-test-only', stdio:'ignore' });
  const tmp=h.dir, base=h.base, token=h.token, child=h.child;
  let db=null;   /* 桥接就绪后才打开（测试体内重新赋值） */
  let browser;const errors=[];
  try{
    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1200,height:950}});page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());await page.goto(base);await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<p>发酵界面测试</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid);
    db=new DatabaseSync(path.join(tmp,'alongside.db'));db.exec('PRAGMA busy_timeout=5000');
    const {user}=db.prepare('SELECT user FROM notes WHERE note_uid=?').get(uid);
    const at=Date.now();
    db.prepare('INSERT INTO note_ferment_config(user,note_uid,enabled,last_cycle_at,cycles_count) VALUES(?,?,1,?,1)').run(user,uid,at);
    await tb.openMaterials(page);await page.locator('#tasksTab').click();
    const section=page.locator('details').filter({has:page.locator('summary').filter({hasText:'后台发酵（离线认知循环）'})}).first();
    await section.locator('summary').first().click();
    await section.getByText('上次结果：已运行，结果原因未记录（旧版本记录）',{exact:true}).waitFor();
    for(const [outcome,label] of [['attribution_rejected','归属核对未通过'],['session_changed','会话已变化'],['generated','生成了联想'],['no_new_evidence','暂无新证据'],['duplicate_candidate','候选重复'],['no_association','暂无联想'], ['quote_rejected','引用校验未通过'],['invalid_output','模型返回格式不完整'],['failed','本次未能完成']]){
      db.prepare('INSERT INTO note_ferment_runs(user,note_uid,started_at,finished_at,outcome) VALUES(?,?,?,?,?)').run(user,uid,at,at,outcome);
      await section.getByRole('button',{name:'刷新状态',exact:true}).click();
      await section.locator('p').filter({hasText:'上次结果：'}).filter({hasText:label}).waitFor();
    }
    assert.match(await section.innerText(),/等待配置聊天模型/);
    await section.getByText('运行记录（最近 20 次）',{exact:true}).click();
    assert.equal(await section.locator('details p').count(),9);
    for(const [i,role,label]of [[1,'human','人类消息（转述不等于认同）'],[2,'agent','agent 的表达（不代表用户认同）'],[3,'unknown','笔记正文，作者不明'],[4,'','旧记录，作者未核实']]){
      db.prepare('INSERT INTO note_ferment(id,user,note_uid,created_at,title,body,old_quote,source_role) VALUES(?,?,?,?,?,?,?,?)').run('attribution-'+i,user,uid,at,'来源示例'+i,'一次联想','原文引用'+i,role);
      await section.getByRole('button',{name:'刷新状态',exact:true}).click();
      await section.getByText('原文来源：'+label+'\n原文引用'+i,{exact:true}).waitFor();
      const card=section.locator('section.task-item').filter({hasText:'来源示例'+i});
      await card.locator('h3').waitFor({state:'visible'});
      assert.match(await card.locator('h3').innerText(),new RegExp('来源示例'+i));
      await card.getByText('一次联想',{exact:true}).waitFor({state:'visible'});
      await card.getByRole('button',{name:'引用到对话',exact:true}).waitFor({state:'visible'});
      assert.ok(await card.evaluate(e=>e.getBoundingClientRect().height>80),'发酵联想卡片不可压成边框线');
    }
    const beforeMemory=db.prepare('SELECT m.content FROM notes n LEFT JOIN bookshelf_memories m ON m.user=n.user AND m.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?').get(user,uid)?.content||'';
    assert.equal(beforeMemory,'');
    await section.locator('.task-item').filter({hasText:'来源示例1'}).getByRole('button',{name:'引用到对话'}).click();
    /* 1.5.1 资料栏打开时会隐藏右侧对话列：先收起资料栏再看引用条。 */
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    await page.locator('#bRef.show').waitFor();
    const refText=await page.locator('#bRefText').innerText();
    assert.match(refText,/后台发酵 · 来源示例1/);assert.match(refText,/ferment_id=attribution-1/);
    assert.equal(await page.locator('#bInput').inputValue(),'');
    await page.locator('#bInput').fill('我想继续讨论这条观察。');
    await page.locator('#bSend').click();
    await page.waitForFunction(()=>document.querySelector('#bInput').value==='');
    let quotedMessage,quotedMeta;
    for(let i=0;i<100;i++){
      const latest=db.prepare("SELECT meta FROM messages WHERE user=? AND role='user' ORDER BY id DESC LIMIT 1").get(user);
      if(latest){try{const meta=JSON.parse(latest.meta||'{}');if(meta.reference_kind==='ferment'){quotedMessage=latest;quotedMeta=meta;break;}}catch{}}
      await new Promise(r=>setTimeout(r,50));
    }
    assert.ok(quotedMessage,'引用后的讨论应作为普通用户消息落库');
    assert.equal(quotedMeta.reference_kind,'ferment');assert.equal(quotedMeta.ferment_id,'attribution-1');
    const afterMemory=db.prepare('SELECT m.content FROM notes n LEFT JOIN bookshelf_memories m ON m.user=n.user AND m.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?').get(user,uid)?.content||'';
    assert.equal(afterMemory,'','引用发酵候选不应写入长期记忆');
    // 重新打开资料栏继续检查发酵状态（前面为了看引用条收起了它）。
    await tb.openMaterials(page);await page.locator('#tasksTab').click();
    if(await section.getByRole('button',{name:'刷新状态',exact:true}).isHidden())await section.locator('summary').first().click();
    // API fixture only for connected scheduling display; real backend outcomes verified above.
    await page.route('**/api/ferment?*',async route=>{const response=await route.fetch(),data=await response.json();data.config.connected=true;await route.fulfill({response,json:data});});
    await section.getByRole('button',{name:'刷新状态',exact:true}).click();
    await section.getByText(/下次最早运行：/).waitFor();
    await page.screenshot({path:path.join(tmp,'ferment-paper.png'),fullPage:true});
    await page.evaluate(()=>document.body.dataset.theme='night');await page.setViewportSize({width:390,height:844});
    await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});
    await page.screenshot({path:path.join(tmp,'ferment-night-mobile.png'),fullPage:true});
    assert.deepEqual(errors,[]);console.log('PASS: legacy unknown, nine outcomes, four attribution labels, refresh, history, offline account, next time, quote-to-chat without memory write and mobile layout; '+tmp);
  }finally{db?.close();await browser?.close();await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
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
