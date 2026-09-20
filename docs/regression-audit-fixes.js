#!/usr/bin/env node
"use strict";
/* 审计修复隔离回归：临时桥接/数据库 + 真实 Firefox + 假 SSE 服务，不接触工作区数据。 */
const { firefox } = require("playwright");
const { spawn } = require("child_process");
const { DatabaseSync } = require("node:sqlite");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-audit-fixes-"));
for(const f of ["alongside-bridge.js","alongside-notes.html","alongside-pm.js","alongside-pm.css"])
  fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
const TOKEN = "AUDIT_FIX_TOKEN";
fs.writeFileSync(path.join(tmp, ".alongside-token"), TOKEN + "\n", { mode:0o600 });
const bridgePort = 22300 + Math.floor(Math.random() * 200);
const modelPort = 22600 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${bridgePort}`;
let bridge = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(bridgePort)], { cwd:tmp, stdio:"ignore" });
let pass = 0, fail = 0;
function check(name, ok, detail=""){
  if(ok){ pass++; console.log("  ✓ " + name); }
  else { fail++; console.error("  ✗ " + name + (detail ? " —— " + detail : "")); }
}
const api = (p, token=TOKEN, options={}) => fetch(BASE + p, { ...options, headers:{ "X-Alongside-Token":token, ...(options.headers || {}) } });
const waitBridge = async () => {
  for(let i=0;i<80;i++){ try{ if((await fetch(BASE + "/")).ok) return; }catch(e){} await new Promise(r=>setTimeout(r,100)); }
  throw new Error("隔离桥接启动超时");
};
const modelRequests = [];
const model = http.createServer((req, res) => {
  const origin = req.headers.origin || "*";
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  if(req.method === "OPTIONS"){ res.writeHead(204); return res.end(); }
  let raw = "";
  req.on("data", c => { raw += c; }); req.on("end", () => {
    try{ modelRequests.push(JSON.parse(raw || "{}")); }catch(e){}
    res.writeHead(200, { "Content-Type":"text/event-stream" });
    if(req.url.includes("hang")) res.write('data: {"choices":[{"delta":{"content":"开"}}]}\n\n');
    else if(req.url.includes("len")) res.end('data: {"choices":[{"delta":{"content":"<think>推理到一半"},"finish_reason":"length"}]}\n\n');
    else res.end('data: {"choices":[{"delta":{"content":"尾包"},"finish_reason":"stop"}]}');
  });
});
(async () => {
  await new Promise((resolve, reject) => model.once("error", reject).listen(modelPort, "127.0.0.1", resolve));
  await waitBridge();

  // 后端安全边界与租户隔离
  check("敏感令牌不再作为静态文件暴露", (await fetch(BASE + "/.alongside-token")).status === 404);
  check("数据库不再作为静态文件暴露", (await fetch(BASE + "/alongside.db")).status === 404);
  const crossStatic = await fetch(BASE + "/alongside-notes.html", { headers:{ Origin:"https://evil.example" } });
  check("任意 Origin 不再获得 CORS", crossStatic.headers.get("access-control-allow-origin") === null);
  check("跨源 API 被拒绝", (await api("/api/session", TOKEN, { headers:{ Origin:"https://evil.example" } })).status === 403);
  let r = await api("/api/users", TOKEN, { method:"POST", headers:{"Content-Type":"application/json"}, body:'{"name":"owner"}' });
  check("owner 保留名被拒绝", r.status === 400, String(r.status));
  r = await api("/api/users", TOKEN, { method:"POST", headers:{"Content-Type":"application/json"}, body:'{"name":"alice"}' });
  const alice = await r.json();
  await api("/api/logs", TOKEN, { method:"POST", headers:{"Content-Type":"application/json"}, body:'{"level":"ERR","tag":"owner-only","detail":"secret"}' });
  const aliceLogs = await (await api("/api/logs?limit=-1", alice.token)).json();
  check("日志按用户隔离且负 limit 不绕过", aliceLogs.logs.length === 0, JSON.stringify(aliceLogs));
  const sameNote = (token, content) => api("/api/notes", token, { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({session:"same",title:"同名",content_md:content}) });
  await sameNote(TOKEN, "owner-content"); await sameNote(alice.token, "alice-content");
  bridge.kill("SIGTERM"); await new Promise(resolve => bridge.once("exit", resolve));
  bridge = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(bridgePort)], { cwd:tmp, stdio:"ignore" });
  await waitBridge();
  const getSame = token => api("/api/notes/get", token, { method:"POST", headers:{"Content-Type":"application/json"}, body:'{"title":"同名"}' }).then(x => x.json());
  const [ownerSame, aliceSame] = await Promise.all([getSame(TOKEN), getSame(alice.token)]);
  check("重启迁移不会跨租户删除同名笔记", ownerSame.note?.content_md === "owner-content" && aliceSame.note?.content_md === "alice-content");
  r = await api("/api/notes", TOKEN, { method:"POST", headers:{"Content-Type":"application/json"}, body:"{" });
  check("非法 JSON 返回 400", r.status === 400, String(r.status));

  // CAS 与重命名
  const save = body => api("/api/notes", TOKEN, { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body) });
  const n1 = await (await save({session:"cas",title:"旧标题",content_md:"v1"})).json();
  const n2 = await (await save({id:n1.id,expected_version:n1.version,session:"cas",title:"新标题",content_md:"v2"})).json();
  const stale = await save({id:n1.id,expected_version:n1.version,session:"cas",title:"新标题",content_md:"stale"});
  const blind = await save({note_uid:n1.note_uid,session:"cas",title:"新标题",content_md:"blind"});
  const oldLookup = await api("/api/notes/get", TOKEN, { method:"POST", headers:{"Content-Type":"application/json"}, body:'{"title":"旧标题"}' });
  check("笔记 CAS 拒绝陈旧和无版本写入", n1.version === 1 && n2.version === 2 && stale.status === 409 && blind.status === 409);
  check("标题修改是重命名而非复制", oldLookup.status === 404, String(oldLookup.status));

  // 不可变 UID：同标题同内容也必须是两篇，标题查询不得偷偷选一篇
  const dupA = await (await save({session:"dup-a",title:"完全同名",content_md:"完全相同"})).json();
  const dupB = await (await save({session:"dup-a",title:"完全同名",content_md:"完全相同"})).json();
  const ambiguous = await api("/api/notes/get", TOKEN, { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({title:"完全同名"}) });
  const exactA = await (await api("/api/notes/get", TOKEN, { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({note_uid:dupA.note_uid}) })).json();
  check("同标题同内容笔记拥有不同 UID 且都保留", dupA.note_uid && dupB.note_uid && dupA.note_uid !== dupB.note_uid && exactA.note?.content_md === "完全相同", JSON.stringify({dupA,dupB,exactA}));
  check("同名标题查询拒绝擅自选最近一篇", ambiguous.status === 409, String(ambiguous.status));

  // 复现原始错位：bridge 当前是《alongside需求》，旧本地草稿可见《今天》；启动不得把两者身份绑在一起。
  const serverMismatch = await (await save({session:"mismatch-session",title:"alongside需求",content_md:"# alongside需求\n服务端正文"})).json();
  await api("/api/session", TOKEN, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"set",session:"mismatch-session",note_uid:serverMismatch.note_uid})});
  const browser = await firefox.launch({ headless:true });
  const mismatchPage = await browser.newPage();
  await mismatchPage.addInitScript(({token}) => {
    localStorage.clear(); localStorage.setItem("alongside_bridge_token", token); localStorage.setItem("alongside.mode", "quiet");
    localStorage.setItem("alongside.session", "mismatch-session");
    localStorage.setItem("alongside.note", '<p class="note-title">今天</p><p>本地正文</p>');
  }, {token:TOKEN});
  await mismatchPage.goto(BASE + "/", {waitUntil:"commit", timeout:15000});
  await mismatchPage.waitForFunction(() => !!window.pmView);
  const mismatch = await mismatchPage.evaluate(() => ({title:__alongsidePM.getTitleText(pmView),uid:state.noteUid,id:state.noteId,session:state.session,prompt:buildSystemPrompt()}));
  const oldStill = await (await api("/api/notes/get", TOKEN, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({note_uid:serverMismatch.note_uid})})).json();
  check("旧本地《今天》不再错绑服务端《alongside需求》", mismatch.title === "今天" && mismatch.uid !== serverMismatch.note_uid && mismatch.session !== "mismatch-session" && mismatch.prompt.includes("今天") && !mismatch.prompt.includes("服务端正文") && oldStill.note?.content_md.includes("服务端正文"), JSON.stringify(mismatch));

  // 复用同一页面进入其余编辑器回归，避免关闭时同步卸载请求与新导航竞速。
  const page = mismatchPage;
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(String(e.message || e)));
  await page.evaluate(token => {
    window.removeEventListener("beforeunload", flushBeforeUnload);
    localStorage.clear(); localStorage.setItem("alongside_bridge_token", token); localStorage.setItem("alongside.mode", "quiet");
  }, TOKEN);
  await page.reload({ waitUntil:"commit", timeout:15000 });
  await page.waitForFunction(() => !!(window.pmView && window.__alongsidePM));
  const ui = await page.evaluate(async () => {
    const PM = window.__alongsidePM, view = window.pmView, out = {};
    out.css = [...document.styleSheets].some(s => (s.href || "").includes("alongside-pm.css"));
    const source = PM.htmlToDoc('<p class="note-title"><strong>往返</strong></p><div class="art tbl"><div class="art-tag">表格</div><table><tr><td>A</td></tr></table></div><p>组件后的正文</p>');
    const md = PM.docToMarkdown(source);
    const round = PM.htmlToDoc(mdToNoteHTMLSafe(md));
    out.roundtrip = { md, blocks:[...round.content.content].map(n => ({type:n.type.name,text:n.textContent})) };
    const componentCases = {
      todo:'<div class="art todo"><div class="art-tag">清单</div><div class="todo-row"><span class="todo-txt">甲</span></div><div class="todo-row done"><span class="todo-txt">乙</span></div></div>',
      mm:'<div class="art mm"><div class="art-tag">导图</div><ul><li>父<ul><li>子</li></ul></li><li>二</li></ul></div>',
      story:'<div class="art story"><div class="art-tag">故事</div><div><p>第一行</p><p>第二行</p></div></div>',
      img:'<div class="art img"><div class="art-tag">图片</div><img src="/images/x.png" alt="说明"></div>',
    };
    out.components = {};
    for(const [kind, html] of Object.entries(componentCases)){
      const d1 = PM.htmlToDoc('<p class="note-title">T</p>' + html + '<p>' + kind + '-after</p>');
      const md = PM.docToMarkdown(d1);
      const d2 = PM.htmlToDoc(mdToNoteHTMLSafe(md));
      const find = name => [...d2.content.content].filter(n => n.type.name === name);
      const checks = find("checklist"), lists = find("bullet_list"), imgs = find("image");
      out.components[kind] = {
        md,
        after:d2.textContent.includes(kind + "-after"),
        todoItems: checks[0]?.childCount || 0,
        todoChecked: checks[0] ? checks[0].child(1).attrs.checked : null,
        mmKind: lists[0]?.attrs?.kind || null,
        mmText: lists[0]?.textContent || "",
        imgSrc: imgs[0]?.attrs?.src || "",
        storyKept: d2.textContent.includes("第一行") && d2.textContent.includes("第二行"),
      };
    }

    setEditorHTML('<p class="note-title">原标题</p><p>删除目标XYZ</p>');
    PM.ensurePMBlockIds(view);
    out.prependError = PM.applyWorkspaceOps(view, [{op:"prepend",markdown:"## 前置标题\n前置正文"}]);
    out.prepend = [...view.state.doc.content.content].map(n => ({type:n.type.name,text:n.textContent.trim()}));
    const target = [...view.state.doc.content.content].find(n => n.textContent === "删除目标XYZ");
    out.deleteError = PM.applyWorkspaceOps(view, [{op:"replace_text",target_id:target.attrs.blockId,find_text:"删除目标XYZ",text:""}]);
    out.deleted = view.state.doc.textContent.includes("删除目标XYZ");

    setEditorHTML('<p class="note-title">高亮</p><p>abcdef</p>');
    const start = view.state.doc.firstChild.nodeSize + 1;
    view.dispatch(view.state.tr.setSelection(PM.TextSelection.create(view.state.doc, start, start + 3)));
    try{ PM.pmToggleMark(view, "highlight", "green"); out.highlight = true; }catch(e){ out.highlight = e.message; }

    window.__xss = 0;
    const host = document.createElement("div"); document.body.appendChild(host);
    PM.createPMEditor(host, '<p class="note-title">X</p><div class="art tbl"><div class="art-tag">表</div><table><tr><td onclick="window.__xss=1">A</td></tr></table></div>', {});
    host.querySelector("td")?.click();
    out.xss = { ran:window.__xss, attr:host.querySelector("td")?.getAttribute("onclick") || null, leakedGlobal:!!window.innerBox };

    setEditorHTML('<p class="note-title">文档A</p><p>内容A</p>'); PM.resetHistory(view);
    view.dispatch(view.state.tr.insertText("X", view.state.doc.firstChild.nodeSize + 1));
    setEditorHTML('<p class="note-title">文档B</p><p>内容B</p>'); PM.undo(view.state, view.dispatch);
    out.undo = { title:PM.getTitleText(view), text:view.state.doc.textContent };

    setEditorHTML('<p class="note-title">复制</p><div class="art todo"><div class="art-tag">清单</div><div class="todo-row"><span class="todo-box"></span><span class="todo-txt">任务</span></div></div>');
    document.querySelector(".pm-editor .art-copy")?.click();
    await new Promise(r => setTimeout(r, 80));
    return out;
  });
  check("PM CSS 已加载", ui.css);
  check("组件后正文往返保留", ui.roundtrip.blocks.some(x => x.text === "组件后的正文"), JSON.stringify(ui.roundtrip));
  const uc = ui.components;
  check("待办/导图/故事/图片多行往返保真（标准节点）",
    uc.todo.after && uc.todo.todoItems === 2 && uc.todo.todoChecked === true
    && uc.mm.after && uc.mm.mmKind === "mm" && uc.mm.mmText.includes("父") && uc.mm.mmText.includes("子")
    && uc.story.after && uc.story.storyKept
    && uc.img.after && uc.img.imgSrc === "/images/x.png"
    && uc.story.storyKept && uc.story.after, JSON.stringify(uc));
  check("标题行内格式导出保留", ui.roundtrip.md.includes("# **往返**"), ui.roundtrip.md);
  check("prepend 保持唯一原标题", ui.prependError === null && ui.prepend[0].type === "title" && ui.prepend[0].text === "原标题" && ui.prepend.filter(x => x.type === "title").length === 1, JSON.stringify(ui.prepend));
  check("replace_text 空串可删除", ui.deleteError === null && !ui.deleted);
  check("彩色高亮不再抛错", ui.highlight === true, String(ui.highlight));
  check("旧表格 HTML 属性被净化", ui.xss.ran === 0 && ui.xss.attr === null && !ui.xss.leakedGlobal, JSON.stringify(ui.xss));
  check("跨文档撤销不穿越", ui.undo.title === "文档B" && ui.undo.text.includes("内容B"), JSON.stringify(ui.undo));
  check("组件复制不产生页面异常", !pageErrors.some(e => /Invalid content for node doc/.test(e)), JSON.stringify(pageErrors));
  const queuedSave = await page.evaluate(async () => {
    clearTimeout(dbSaveTimer);
    state.noteUid = createNoteUid(); state.noteId = null; state.noteVersion = null; state.session = "save-queue-" + Date.now();
    setEditorHTML('<p class="note-title">队列</p><p>版本A</p>');
    const first = toolSaveNote(null, true);
    await new Promise(r => setTimeout(r, 20));
    setEditorHTML('<p class="note-title">队列</p><p>版本B</p>');
    const second = toolSaveNote(null, true);
    const results = await Promise.all([first, second]);
    clearTimeout(dbSaveTimer);
    const res = await apiFetch("/api/notes/get", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({id:state.noteId}) });
    const data = await res.json();
    return { results, content:data.note?.content_md || "" };
  });
  check("同标签页保存串行且最新版落库", queuedSave.results.every(x => !/^保存冲突/.test(x)) && queuedSave.content.includes("版本B"), JSON.stringify(queuedSave));

  // 动态 new/load 后的 continuation 必须重建为屏幕当前 UID/标题，不能沿用来源 session。
  const switchedNew = await page.evaluate(async modelPort => {
    localStorage.setItem("alongside.cfg", JSON.stringify({base:`http://127.0.0.1:${modelPort}/eof`,key:"k",model:"m"}));
    const oldSession = state.session;
    await handleToolCalls([{id:"new-sync",type:"function",function:{name:"new_note",arguments:JSON.stringify({title:"同步新页"})}}], 0,
      {session:oldSession,noteUid:state.noteUid,turn_id:"turn-new",request_id:"req-new",userText:"新建同步新页",quote:null,toolHistory:[]});
    const active = await (await apiFetch("/api/session")).json();
    return {uid:state.noteUid,session:state.session,title:__alongsidePM.getTitleText(pmView),prompt:buildSystemPrompt(),serverUid:active.note_uid};
  }, modelPort);
  const newReq = modelRequests.at(-1) || {};
  const newSys = newReq.messages?.[0]?.content || "";
  check("new_note 后续提示与可见工作区即时一致", switchedNew.title === "同步新页" && switchedNew.serverUid === switchedNew.uid && newSys.includes(switchedNew.uid) && newSys.includes("同步新页") && newSys.includes(switchedNew.session), JSON.stringify(switchedNew));

  const switchedLoad = await page.evaluate(async () => {
    await toolNewNote("精确目标"); const targetUid = state.noteUid;
    await toolNewNote("临时来源"); const sourceUid = state.noteUid, sourceSession = state.session;
    await handleToolCalls([{id:"load-sync",type:"function",function:{name:"load_note",arguments:JSON.stringify({note_uid:targetUid})}}], 0,
      {session:sourceSession,noteUid:sourceUid,turn_id:"turn-load",request_id:"req-load",userText:"打开精确目标",quote:null,toolHistory:[]});
    return {targetUid,sourceUid,uid:state.noteUid,session:state.session,title:__alongsidePM.getTitleText(pmView),prompt:buildSystemPrompt()};
  });
  const loadReq = modelRequests.at(-1) || {};
  const loadSys = loadReq.messages?.[0]?.content || "";
  check("load_note 按 UID 精确切换并刷新 continuation", switchedLoad.uid === switchedLoad.targetUid && switchedLoad.uid !== switchedLoad.sourceUid && switchedLoad.title === "精确目标" && loadSys.includes(switchedLoad.targetUid) && loadSys.includes("精确目标"), JSON.stringify(switchedLoad));

  const failedSwitch = await page.evaluate(async targetUid => {
    const before = {uid:state.noteUid,session:state.session,title:__alongsidePM.getTitleText(pmView),html:workspaceHTML()};
    const original = __alongsidePM.htmlToDoc;
    __alongsidePM.htmlToDoc = () => { throw new Error("forced parse failure"); };
    const result = await toolLoadNote(targetUid);
    __alongsidePM.htmlToDoc = original;
    return {before,after:{uid:state.noteUid,session:state.session,title:__alongsidePM.getTitleText(pmView),html:workspaceHTML()},result};
  }, switchedLoad.sourceUid);
  check("load 解析失败时屏幕与身份原子保持原状", failedSwitch.before.uid === failedSwitch.after.uid && failedSwitch.before.session === failedSwitch.after.session && failedSwitch.before.title === failedSwitch.after.title && failedSwitch.before.html === failedSwitch.after.html && failedSwitch.result.includes("均未切换"), JSON.stringify(failedSwitch));

  const visibleSave = await page.evaluate(async () => {
    const visible = __alongsidePM.getTitleText(pmView);
    await toolSaveNote("模型伪造标题", true);
    const res = await apiFetch("/api/notes/get", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({note_uid:state.noteUid})});
    const data = await res.json(); return {visible,stored:data.note?.title,uid:state.noteUid};
  });
  check("save_note 不能用模型参数改写可见标题", visibleSave.stored === visibleSave.visible && visibleSave.stored !== "模型伪造标题", JSON.stringify(visibleSave));

  const conflictTool = await page.evaluate(async () => {
    const realVersion = state.noteVersion;
    state.noteVersion = 1; // 制造陈旧 CAS，不改数据库
    const result = await executeToolCall({id:"stale-save",type:"function",function:{name:"save_note",arguments:"{}"}});
    const latest = await (await apiFetch("/api/notes/get", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({note_uid:state.noteUid})})).json();
    state.noteVersion = latest.note?.version || realVersion; persistCurrentWorkspace();
    return result;
  });
  check("save_note CAS 冲突作为工具失败返回", conflictTool.ok === false && /保存冲突/.test(conflictTool.summary || ""), JSON.stringify(conflictTool));

  const unloadRace = await page.evaluate(() => {
    const original = navigator.sendBeacon; let sent = 0;
    try{ Object.defineProperty(navigator, "sendBeacon", {configurable:true,value:()=>{sent++;return true;}}); }catch(e){}
    setEditorHTML('<p class="note-title">卸载最新版</p><p>必须留在本地</p>');
    savePending = 1;
    const flushed = flushBeforeUnload();
    const envelope = JSON.parse(localStorage.getItem(CURRENT_NOTE_KEY));
    savePending = 0;
    try{ Object.defineProperty(navigator, "sendBeacon", {configurable:true,value:original}); }catch(e){}
    return {flushed,sent,html:envelope.html};
  });
  check("在途保存时卸载不发同版本竞速 beacon 且保留最新本地稿", unloadRace.flushed === false && unloadRace.sent === 0 && unloadRace.html.includes("必须留在本地"), JSON.stringify(unloadRace));

  // 专注模式：设置面板 stopPropagation 曾吞掉 document 委托点击，导致开关无效
  const focusMode = await page.evaluate(() => {
    setEditorHTML('<p class="note-title">专注回归</p><p>甲段</p><p>乙段</p><p>丙段</p>');
    document.querySelector("#focusBtn").click();
    const on = {btn:document.querySelector("#focusToggle").textContent, stored:localStorage.getItem("alongside.focus")};
    const doc = window.pmView.state.doc;
    let offMid = 0;
    doc.forEach((n, off) => { if(n.textContent === "乙段") offMid = off; });
    window.pmView.dispatch(window.pmView.state.tr.setSelection(__alongsidePM.TextSelection.near(doc.resolve(offMid + 1))));
    const dimsOn = [...document.querySelectorAll(".editor .focus-dim")].map(el => el.textContent);
    document.querySelector("#focusToggle").click();
    const dimsOff = document.querySelectorAll(".editor .focus-dim").length;
    return {on, dimsOn, dimsOff, storedOff:localStorage.getItem("alongside.focus")};
  });
  check("专注模式开关生效且光标外段落调暗", focusMode.on.btn === "开" && focusMode.on.stored === "1" && focusMode.dimsOn.length >= 3 && !focusMode.dimsOn.includes("乙段") && focusMode.dimsOff === 0 && focusMode.storedOff === "0", JSON.stringify(focusMode));

  // 锚点：同段不同位置第二次 Ctrl+点击应下锚点2，而非误取消锚点1；只有点中锚点本身才取消
  const anchorPos = await page.evaluate(() => {
    setEditorHTML('<p class="note-title">锚点回归</p><p>甲段落一二三四五六七八九十</p><p>乙段落abcdefghij</p>');
    const v = window.pmView;
    v.dispatch(v.state.tr.setMeta(__alongsidePM.anchorKey, { a:null, b:null }));
    let p1 = 0, p2 = 0;
    v.state.doc.forEach((n, off) => {
      if(n.textContent.startsWith("甲段落")) p1 = off;
      if(n.textContent.startsWith("乙段落")) p2 = off;
    });
    return { mid1: p1 + 4, mid2: p1 + 10, other: p2 + 3 };
  });
  const coordAt = pos => page.evaluate(p => { const r = window.pmView.coordsAtPos(p); return { x:r.left, y:(r.top + r.bottom) / 2 }; }, pos);
  /* Playwright+Firefox 的 mouse.click modifiers 不生效，修饰键必须用键盘按住 */
  await page.keyboard.down("Control");
  let cc = await coordAt(anchorPos.mid1);
  await page.mouse.click(cc.x, cc.y);
  cc = await coordAt(anchorPos.mid2);
  await page.mouse.click(cc.x, cc.y);
  await page.keyboard.up("Control");
  const twoAnchors = await page.evaluate(() => {
    const st = __alongsidePM.anchorKey.getState(window.pmView.state);
    return { a: st.a, b: st.b };
  });
  check("同段不同位置第二次下锚得到锚点2而非取消", twoAnchors.a != null && twoAnchors.b != null, JSON.stringify(twoAnchors));
  const badge = await page.$(".anchor-badge");
  const bbox = badge ? await badge.boundingBox() : null;
  if(bbox){
    await page.keyboard.down("Control");
    await page.mouse.click(bbox.x + bbox.width / 2, bbox.y + bbox.height / 2);
    await page.keyboard.up("Control");
  }
  const afterCancel = await page.evaluate(() => __alongsidePM.anchorKey.getState(window.pmView.state));
  check("点中锚点1徽章仅取消锚点1", bbox && afterCancel.a == null && afterCancel.b != null, JSON.stringify(afterCancel));
  await page.evaluate(() => window.pmView.dispatch(window.pmView.state.tr.setMeta(__alongsidePM.anchorKey, { a:null, b:null })));

  // 行动清单就地编辑：双击进入、失焦提交（无前缀行补 ☐）、Esc 取消
  const todoSel = '.art.todo[data-block-id="todo-edit-1"]';
  await page.evaluate(() => {
    setEditorHTML('<p class="note-title">清单回归</p><p>引子段</p>' +
      '<div class="art todo" data-block-id="todo-edit-1"><div class="art-tag">行动清单 · 并肩生成</div>' +
      '<div class="todo-row"><span class="todo-box"></span><span class="todo-txt">买牛奶</span></div>' +
      '<div class="todo-row done"><span class="todo-box"></span><span class="todo-txt">交稿</span></div></div><p>结尾段</p>');
  });
  await page.dblclick(todoSel + " > .art-tag");
  const editOpen = await page.evaluate(() => {
    const box = document.getElementById("todoEditOverlay");
    return !!box && box.tagName === "TEXTAREA"
      && box.value === "☐ 买牛奶\n☑ 交稿"                       /* 双击首击的 toggle 已还原 */
      && !document.querySelector(".editor #todoEditOverlay, #pmHost #todoEditOverlay");  /* 遮罩在 PM DOM 之外 */
  });
  check("双击行动清单弹出 PM 外遮罩编辑器（☐/☑ 原文）", editOpen);
  const todoCommit = await page.evaluate(() => {
    const box = document.getElementById("todoEditOverlay");
    box.value = "买牛奶\n交稿\n新任务无前缀";
    box.blur();
    let node = null;
    window.pmView.state.doc.forEach(n => { if(n.type.name === "checklist") node = n; });
    const items = node ? [...node.children].map(it => (it.attrs.checked ? "☑ " : "☐ ") + it.textContent) : [];
    return { text: items.join("\n"), rows: document.querySelectorAll('.art.todo[data-block-id="todo-edit-1"] .todo-row').length, editLeft: document.querySelectorAll("#todoEditOverlay").length };
  });
  check("失焦提交清单编辑（无前缀行补 ☐）", todoCommit.text === "☐ 买牛奶\n☐ 交稿\n☐ 新任务无前缀" && todoCommit.rows === 3 && todoCommit.editLeft === 0, JSON.stringify(todoCommit));
  await page.dblclick(todoSel + " > .art-tag");
  await page.evaluate(() => { document.getElementById("todoEditOverlay").value = "应被取消的修改"; }, todoSel);
  await page.keyboard.press("Escape");
  const todoCancel = await page.evaluate(() => {
    let node = null;
    window.pmView.state.doc.forEach(n => { if(n.type.name === "checklist") node = n; });
    const items = node ? [...node.children].map(it => (it.attrs.checked ? "☑ " : "☐ ") + it.textContent) : [];
    return { text: items.join("\n"), editLeft: document.querySelectorAll("#todoEditOverlay").length };
  });
  check("Esc 取消清单编辑不落盘", todoCancel.text === "☐ 买牛奶\n☐ 交稿\n☐ 新任务无前缀" && todoCancel.editLeft === 0, JSON.stringify(todoCancel));

  // 编辑中按普通 Enter：块不消失、文档不被 PM 重解析污染（旧就地编辑会丢块丢字）
  await page.dblclick(todoSel + " > .art-tag");
  await page.fill("#todoEditOverlay", "又一条\n再一条");
  await page.keyboard.press("Enter");
  await page.keyboard.type("行尾续写", { delay: 20 });
  const enterMid = await page.evaluate(() => {
    const blocks = [];
    window.pmView.state.doc.forEach(n => blocks.push(n.type.name + (n.attrs?.kind ? ":" + n.attrs.kind : "")));
    let todo = null;
    window.pmView.state.doc.forEach(n => { if(n.type.name === "checklist") todo = [...n.children].map(it => (it.attrs.checked ? "☑ " : "☐ ") + it.textContent).join("\n"); });
    return { blocks: blocks.join(), todo, overlay: document.querySelectorAll("#todoEditOverlay").length };
  });
  check("编辑中按 Enter 块仍在且文档无新增块", enterMid.blocks === "title,paragraph,checklist,paragraph" && enterMid.todo === "☐ 买牛奶\n☐ 交稿\n☐ 新任务无前缀" && enterMid.overlay === 1, JSON.stringify(enterMid));
  await page.keyboard.press("Control+Enter");
  const enterCommitted = await page.evaluate(() => {
    let todo = null;
    window.pmView.state.doc.forEach(n => { if(n.type.name === "checklist") todo = [...n.children].map(it => (it.attrs.checked ? "☑ " : "☐ ") + it.textContent).join("\n"); });
    return todo;
  });
  check("Ctrl+Enter 提交含换行的编辑", enterCommitted === "☐ 又一条\n☐ 再一条\n☐ 行尾续写", JSON.stringify(enterCommitted));

  // 工具实现抛异常不再卡死回合：转失败 tool result，后续请求照发
  const toolCrash = await page.evaluate(async () => {
    const orig = executeToolCall;
    const threw = [];
    let boomed = false;
    executeToolCall = async () => { boomed = true; throw new Error("boom"); };
    try{
      await handleToolCalls([{ id:"crash-1", function:{ name:"edit_workspace", arguments:"{}" } }], 0,
        { session: state.session, noteUid: state.noteUid, toolHistory: [] });
    }catch(e){ threw.push(e.message); }
    executeToolCall = orig;
    return { boomed, threw };
  });
  check("工具抛异常不打断回合（转失败结果）", toolCrash.boomed && toolCrash.threw.length === 0, JSON.stringify(toolCrash));

  // agent 视图与用户视图一致：插入清单后笔记与快照各恰好一份；工具回显含真实内容与新块 id
  await page.evaluate(() => setEditorHTML('<p class="note-title">一致性回归</p><p>定位段落独有的句子。</p>'));
  const consistency = await page.evaluate(async () => {
    let tid = null;
    window.pmView.state.doc.forEach(n => { if(n.textContent.includes("定位段落")) tid = n.attrs.blockId; });
    const res = await executeToolCall({ id:"ins-todo", type:"function", function:{ name:"edit_workspace", arguments: JSON.stringify({ operations:[{ op:"insert_after", target_id:tid, markdown:"- [ ] 买牛奶\n- [x] 交稿" }], reply:"已插入" }) } });
    return { ok: res.ok, summary: res.summary || "", snapshot: buildSystemPrompt() };
  });
  const noteCopies = await page.evaluate(() => {
    let count = 0;
    window.pmView.state.doc.forEach(n => {
      if(n.type.name === "checklist" && n.textContent.includes("买牛奶")) count++;
    });
    return count;
  });
  check("插入后笔记中清单恰好一份", consistency.ok && noteCopies === 1, "copies=" + noteCopies);
  check("系统提示快照中清单恰好一份", (consistency.snapshot.match(/- \[ \] 买牛奶/g) || []).length === 1, "");
  check("工具回显含新块真实内容（art 组件展开）与唯一性声明", /\[[^\]]+\] - \[ \] 买牛奶 ⏎ - \[x\] 交稿/.test(consistency.summary) && consistency.summary.includes("与用户屏幕一致"), JSON.stringify(consistency.summary).slice(0, 220));

  // 标准节点直接编辑：条目 Enter 拆分 / 空条目退出清单 / 表格 Tab 导航 / agent replace 整块
  await page.evaluate(() => {
    setEditorHTML('<p class="note-title">交互回归</p><p>前段</p>' +
      '<div class="art todo" data-block-id="ix-1"><div class="art-tag">行动清单</div>' +
      '<div class="todo-row"><span class="todo-box"></span><span class="todo-txt">第一条目标句子</span></div>' +
      '<div class="todo-row"><span class="todo-box"></span><span class="todo-txt">第二条</span></div></div>');
  });
  await page.click('.art.todo[data-block-id="ix-1"] .todo-txt');
  await page.evaluate(() => {   // 光标落“第一条目标句子”中间
    const sel = window.getSelection();
    const node = sel.anchorNode;
    window.pmView.dispatch(window.pmView.state.tr.setSelection(
      window.__alongsidePM.TextSelection.create(window.pmView.state.doc, window.pmView.posAtDOM(node, 4))));
  });
  await page.keyboard.press("Enter");
  const split = await page.evaluate(() => {
    let cl = null;
    window.pmView.state.doc.forEach(n => { if(n.type.name === "checklist") cl = n; });
    return { items: cl?.childCount, texts: cl ? [...cl.children].map(i => i.textContent) : [],
      focusIn: window.pmView.state.selection.$from.node(window.pmView.state.selection.$from.depth)?.type.name };
  });
  check("条目内 Enter 拆出新条目", split.items === 3 && split.texts[0] === "第一条目" && split.texts[1] === "标句子" && split.focusIn === "check_item", JSON.stringify(split));
  await page.keyboard.press("Backspace");   // 新条目开头退格 → 默认 joinBackward 并回上一条
  const joined = await page.evaluate(() => {
    let cl = null;
    window.pmView.state.doc.forEach(n => { if(n.type.name === "checklist") cl = n; });
    return { items: cl?.childCount, text: cl?.child(0)?.textContent };
  });
  check("退格合并条目回原文", joined.items === 2 && joined.text === "第一条目标句子", JSON.stringify(joined));
  // 表格 Tab：末格自动补行
  await page.evaluate(() => window.__alongsidePM.applyWorkspaceOps(window.pmView, [{ op:"append", markdown:"| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |" }]));
  await page.click(".art.tbl td >> nth=1");
  await page.keyboard.press("Tab");
  const tabbed = await page.evaluate(() => {
    let tbl = null;
    window.pmView.state.doc.forEach(n => { if(n.type.name === "table") tbl = n; });
    const sel = window.pmView.state.selection;
    return { rows: tbl?.childCount, selIn: sel.$from.node(sel.$from.depth)?.type.name };
  });
  check("表格末格 Tab 自动补行并进入新行", tabbed.rows === 3 && tabbed.selIn === "table_cell", JSON.stringify(tabbed));
  // agent replace 整个清单块（blockId 定位不变）
  const replaced = await page.evaluate(async () => {
    let tid = null;
    window.pmView.state.doc.forEach(n => { if(n.type.name === "checklist" && n.textContent.includes("第一条目标句子")) tid = n.attrs.blockId; });
    const res = await executeToolCall({ id:"rep-1", type:"function", function:{ name:"edit_workspace", arguments: JSON.stringify({
      operations:[{ op:"replace", target_id:tid, markdown:"- [x] 已完成A\n- [ ] 待办B" }], reply:"ok" }) } });
    let after = null;
    window.pmView.state.doc.forEach(n => { if(n.type.name === "checklist" && n.textContent.includes("已完成A")) after = n; });
    return { ok: res.ok, bidKept: after?.attrs?.blockId === tid, items: after?.childCount, checked: after?.child(0)?.attrs?.checked };
  });
  check("agent replace 清单块（blockId 身份保持）", replaced.ok && replaced.bidKept && replaced.items === 2 && replaced.checked === true, JSON.stringify(replaced));

  // 导图列表 Tab 缩进/升级：内容无损（曾因 list_item 不允许嵌套 bullet_list 而丢整段内容）
  await page.evaluate(() => setEditorHTML('<p class="note-title">导图键位</p><p>x</p>' +
    '<div class="art mm"><div class="art-tag">导图</div><ul><li>中心主题</li><li>分支一<ul><li>子项甲</li></ul></li><li>分支二</li></ul></div>'));
  await page.click("ul.note-list.mm > li:nth-child(2) p");
  await page.keyboard.press("Tab");
  const tabSink = await page.evaluate(() => {
    let mm = null;
    window.pmView.state.doc.forEach(n => { if(n.type.name === "bullet_list" && n.attrs.kind === "mm") mm = n; });
    return { items: mm.childCount, first: mm.child(0).firstChild.textContent,
      firstNested: mm.child(0).childCount > 1 ? mm.child(0).lastChild.child(0).firstChild.textContent : null, all: mm.textContent };
  });
  check("导图 Tab 缩进：分支一并入上一项且内容无损", tabSink.items === 2 && tabSink.first === "中心主题" && tabSink.firstNested === "分支一" && tabSink.all.includes("子项甲") && tabSink.all.includes("分支二"), JSON.stringify(tabSink));
  await page.click("ul.note-list.mm li ul li p");
  await page.keyboard.press("Shift+Tab");
  const tabLift = await page.evaluate(() => {
    let mm = null;
    window.pmView.state.doc.forEach(n => { if(n.type.name === "bullet_list" && n.attrs.kind === "mm") mm = n; });
    return { items: mm.childCount, texts: [...mm.children].map(i => i.firstChild.textContent), all: mm.textContent };
  });
  check("导图 Shift+Tab 升级：分支一回顶层且无空壳", tabLift.items === 3 && tabLift.texts.join() === "中心主题,分支一,分支二" && tabLift.all.includes("子项甲"), JSON.stringify(tabLift));

  // 文末续写：清单收尾时点击其下方空白，光标应落尾段而非挤进清单条目
  await page.evaluate(() => {
    setEditorHTML('<p class="note-title">续写回归</p><p>前段</p>' +
      '<div class="art todo" data-block-id="trail-1"><div class="art-tag">行动清单</div>' +
      '<div class="todo-row"><span class="todo-box"></span><span class="todo-txt">唯一条目</span></div></div>');
  });
  await page.waitForTimeout(150);   // 等尾段插件 appendTransaction
  const cardBox = await (await page.$(".art.todo")).boundingBox();
  await page.mouse.click(cardBox.x + 40, cardBox.y + cardBox.height + 30);
  await page.keyboard.type("续写内容");
  const trail = await page.evaluate(() => {
    const blocks = [];
    let lastBlock = null;
    window.pmView.state.doc.forEach(n => { blocks.push(n.type.name); lastBlock = n; });
    const cl = [...window.pmView.state.doc.content.content].find(n => n.type.name === "checklist");
    return { blocks: blocks.join(), lastText: lastBlock.textContent, lastItem: cl.lastChild.textContent };
  });
  check("清单收尾时点击下方空白续写成段（不挤进条目）", trail.blocks === "title,paragraph,checklist,paragraph" && trail.lastText === "续写内容" && trail.lastItem === "唯一条目", JSON.stringify(trail));

  // 表格容错与人类友好：行间空行不拆表；空表头自动起名；只剩表头补占位行；全空数据行丢弃
  const tblTolerance = await page.evaluate(() => {
    const cases = {
      blankSep: "|   |   |   |\n\n|---|---|---|\n\n|   |   |   |\n\n|   |   |   |",
      withData: "| 任务 | 工时 |\n\n| --- | --- |\n\n| 写文档 | 2天 |\n\n| 测试 | 1天 |",
      wrapped: "> [!ALONGSIDE] 表格\n> | A | B |\n> | --- | --- |\n> | 1 | 2 |",
      headerOnly: "| 名称 | 状态 |\n| --- | --- |",
    };
    const r = {};
    for(const [k, md] of Object.entries(cases)){
      const doc = window.__alongsidePM.htmlToDoc(mdToNoteHTMLSafe(md));
      let tbl = null;
      doc.forEach(n => { if(n.type.name === "table" && !tbl) tbl = n; });
      r[k] = tbl ? { rows: tbl.childCount, head: tbl.child(0).child(0).textContent, text: tbl.textContent.slice(0, 20) } : null;
    }
    return r;
  });
  check("空行分隔的空表格：不崩溃、表头自动起名、空数据行保留待用户填", tblTolerance.blankSep && tblTolerance.blankSep.rows === 3 && tblTolerance.blankSep.head === "列1" && !tblTolerance.blankSep.text.includes("—"), JSON.stringify(tblTolerance.blankSep));
  check("空行分隔的有数据表格：表头数据完整", tblTolerance.withData && tblTolerance.withData.rows === 3 && tblTolerance.withData.head === "任务" && tblTolerance.withData.text.includes("写文档"), JSON.stringify(tblTolerance.withData));
  check("[!ALONGSIDE] 包装表格：表头起名与数据保留", tblTolerance.wrapped && tblTolerance.wrapped.rows === 2 && tblTolerance.wrapped.head === "A", JSON.stringify(tblTolerance.wrapped));
  check("只剩表头的表格：补占位行不空洞", tblTolerance.headerOnly && tblTolerance.headerOnly.rows === 2 && tblTolerance.headerOnly.head === "名称" && tblTolerance.headerOnly.text.includes("—"), JSON.stringify(tblTolerance.headerOnly));

  // 无末尾换行的 SSE 与半开流空闲超时；finish=length 必须报“截断”而不是“空回复”
  const stream = await page.evaluate(async modelPort => {
    const set = route => localStorage.setItem("alongside.cfg", JSON.stringify({base:`http://127.0.0.1:${modelPort}/${route}`,key:"k",model:"m"}));
    set("eof"); const eof = await callRealAPI("x", null, () => {}, { streamIdleMs:1000 });
    set("len"); const len = await callRealAPI("x", null, () => {}, { streamIdleMs:1000 });
    set("hang"); const started = Date.now(); let error = "";
    try{ await callRealAPI("x", null, () => {}, { streamIdleMs:1000 }); }catch(e){ error = e.message; }
    return { eof, len, error, elapsed:Date.now() - started };
  }, modelPort);
  const maxTokens = modelRequests.filter(req => req?.max_tokens != null).at(-1)?.max_tokens;
  check("SSE EOF 尾包不丢失", stream.eof.body === "尾包", JSON.stringify(stream));
  check("finish=length 提示截断而非空回复", /长度上限|截断/.test(stream.len.body) && !stream.len.body.includes("模型返回为空"), JSON.stringify(stream.len));
  check("请求默认携带更大 max_tokens", maxTokens >= 8000, String(maxTokens));
  check("半开 SSE 会空闲超时", /stream timeout/.test(stream.error) && stream.elapsed < 3000, JSON.stringify(stream));
  // 纯 file:// 模式仍能加载 PM 编辑器
  const filePage = await browser.newPage();
  await filePage.goto("file://" + path.join(ROOT, "alongside-notes.html"), { waitUntil:"domcontentloaded" });
  await filePage.waitForFunction(() => !!window.pmView, null, { timeout:15000 });
  check("直接双击 HTML 模式可启动", await filePage.evaluate(() => !!window.pmView));
  // 导出精美 HTML：docToHTML 已把 title 节点导出为 .note-title，曾因手动再拼一个而双标题
  const exportOnce = () => filePage.evaluate(async () => {
    let captured = "";
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => { blob.text().then(t => captured = t); return orig(new Blob([""])); };
    document.querySelector("#exportHtmlBtn").click();
    for(let i=0;i<50 && !captured;i++) await new Promise(r=>setTimeout(r,20));
    URL.createObjectURL = orig;
    return captured;
  });
  const countTitles = html => (html.match(/class="note-title"/g) || []).length;
  await filePage.evaluate(() => setEditorHTML('<p class="note-title">加<strong>粗体</strong>导出标题</p><p>导出正文一段。</p>'));
  const exported = await exportOnce();
  check("导出精美 HTML 恰好一个标题且保留行内格式", countTitles(exported) === 1 && /note-title[^>]*>加<strong>粗体<\/strong>导出标题/.test(exported) && exported.includes("导出正文一段。"), "count=" + countTitles(exported));
  await filePage.evaluate(() => setEditorHTML('<p class="note-title"></p><p>无标题正文。</p>'));
  const exportedNoTitle = await exportOnce();
  check("空标题导出用兑底且不双标题", countTitles(exportedNoTitle) === 1 && exportedNoTitle.includes("无标题正文。"), "count=" + countTitles(exportedNoTitle));
  await browser.close();

  // 真实旧 schema 迁移：重复非空 UID 与缺失 UID 都只能重新编号，任何笔记行都不能被删除。
  const migDir = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-uid-migration-"));
  for(const f of ["alongside-bridge.js","alongside-notes.html","alongside-pm.js","alongside-pm.css"])
    fs.copyFileSync(path.join(ROOT, f), path.join(migDir, f));
  const legacy = new DatabaseSync(path.join(migDir, "alongside.db"));
  legacy.exec(`CREATE TABLE notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, note_uid TEXT, session TEXT NOT NULL, title TEXT NOT NULL,
    content_md TEXT NOT NULL, content_html TEXT, words INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime')), updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  const legacyInsert = legacy.prepare("INSERT INTO notes(note_uid,session,title,content_md) VALUES(?,?,?,?)");
  const duplicateUid = "n-20200101-010101-deadbeef";
  legacyInsert.run(duplicateUid,"old","旧一","一"); legacyInsert.run(duplicateUid,"old","旧二","二"); legacyInsert.run(null,"old","旧三","三");
  legacy.close();
  fs.writeFileSync(path.join(migDir, ".alongside-token"), TOKEN + "\n", {mode:0o600});
  const migPort = 22900 + Math.floor(Math.random()*200);
  const migBridge = spawn(process.execPath, [path.join(migDir,"alongside-bridge.js"), String(migPort)], {cwd:migDir,stdio:"ignore"});
  let migReady = false;
  for(let i=0;i<80;i++){ try{ if((await fetch(`http://127.0.0.1:${migPort}/`)).ok){migReady=true;break;} }catch(e){} await new Promise(r=>setTimeout(r,100)); }
  let migrated = {count:0,uniqueCount:0};
  if(migReady){
    const migratedDb = new DatabaseSync(path.join(migDir,"alongside.db"));
    migrated = migratedDb.prepare("SELECT count(*) count, count(DISTINCT note_uid) uniqueCount FROM notes").get(); migratedDb.close();
  }
  check("旧库重复/缺失 UID 迁移不删行且全部唯一", migReady && migrated.count === 3 && migrated.uniqueCount === 3, JSON.stringify(migrated));
  migBridge.kill("SIGTERM"); fs.rmSync(migDir,{recursive:true,force:true});

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  if(fail) process.exitCode = 1;
})().catch(err => { console.error("FATAL:", err); process.exitCode = 1; })
  .finally(() => { bridge.kill("SIGTERM"); model.close(); setTimeout(() => fs.rmSync(tmp, {recursive:true,force:true}), 100); });
