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
for(const f of require('./_server-files.js').FILES)
  fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
fs.cpSync(path.join(ROOT, "vendor"), path.join(tmp, "vendor"), { recursive: true });
require('esbuild').buildSync({entryPoints:[path.join(ROOT,'src/entry-host.js')],bundle:true,format:'iife',outfile:path.join(tmp,'alongside-host.js'),loader:{'.woff2':'file'},assetNames:'bn-assets/[name]-[hash]'});
const TOKEN = "AUDIT_FIX_TOKEN";
fs.writeFileSync(path.join(tmp, ".alongside-token"), TOKEN + "\n", { mode:0o600 });
fs.chmodSync(path.join(tmp, ".alongside-token"), 0o644);   // 模拟旧版/手工留下的过宽权限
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
let browserRef = null;   /* IIFE 内 launch 后回填；FATAL 时 finally 仍能关掉浏览器 */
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
    if(req.url.includes("heartbeat")){
      res.write(': PROCESSING\n\n');
      const timer=setInterval(()=>res.write(': PROCESSING\n\n'),100);
      req.on('close',()=>clearInterval(timer));
    }else if(req.url.includes("hang")) res.write('data: {"choices":[{"delta":{"content":"开"}}]}\n\n');
    else if(req.url.includes("stream429")) res.end('data: '+JSON.stringify({error:"fixture rate limited",status:429,retrySafe:true})+'\n\n');
    else if(req.url.includes("len")) res.end('data: {"choices":[{"delta":{"content":"<think>推理到一半"},"finish_reason":"length"}]}\n\n');
    else res.end('data: {"choices":[{"delta":{"content":"尾包"},"finish_reason":"stop"}]}');
  });
});
(async () => {
  await new Promise((resolve, reject) => model.once("error", reject).listen(modelPort, "127.0.0.1", resolve));
  await waitBridge();

  // 后端安全边界与租户隔离
  check("启动会收紧已有令牌文件权限", (fs.statSync(path.join(tmp, ".alongside-token")).mode & 0o777) === 0o600);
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
  browserRef = browser;   /* 供 finally 兜底关闭（FATAL 路径不吊死事件循环） */
  const mismatchPage = await browser.newPage();
  await require('./_tb').hostHarness(mismatchPage);
  await mismatchPage.addInitScript(({token}) => {
    localStorage.clear(); localStorage.setItem("alongside_bridge_token", token); localStorage.setItem("alongside.mode", "quiet");
    localStorage.setItem("alongside.session", "mismatch-session");
    localStorage.setItem("alongside.note", '<p class="note-title">今天</p><p>本地正文</p>');
  }, {token:TOKEN});
  await mismatchPage.goto(BASE + "/", {waitUntil:"commit", timeout:15000});
  await mismatchPage.waitForFunction(() => !!(window.pmView && window.__alongsideBN && window.__alongsideBN.ready()), null, { timeout: 20000 });   /* BN：文档在 React effect 挂载，等 ready */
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
  await page.waitForFunction(() => !!(window.pmView && window.__alongsidePM && window.__alongsideBN && window.__alongsideBN.ready()), null, { timeout: 20000 });
  /* BN 内核语义的编辑器专项：全量替换用 setEditorHTML（硬重挂，新撤销栈）+ 落地等待 */
  const ui = await page.evaluate(async () => {
    const PM = window.__alongsidePM, BN = window.__alongsideBN, view = window.pmView, out = {};
    out.css = [...document.styleSheets].some(s => (s.href || "").includes("alongside-pm.css"));
    const setDoc = async html => {
      if(!setEditorHTML(html)) throw new Error("setEditorHTML 返回 false");
      await new Promise(r => setTimeout(r, 450));
      if(!BN.ready()) throw new Error("替换后编辑器未就绪");
    };
    const bnTypes = () => BN.getDocument().map(b => b.type);
    const bnText = () => BN.getDocument().map(b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "").join("\n");

    /* 往返：legacy HTML → BN → md → mdToNoteHTMLSafe → BN（真实链路，不再离屏解析） */
    await setDoc('<p class="note-title"><strong>往返</strong></p><div class="art tbl"><div class="art-tag">表格</div><table><tr><td>A</td></tr></table></div><p>组件后的正文</p>');
    const md = PM.docToMarkdown();
    await setDoc(mdToNoteHTMLSafe(md));
    out.roundtrip = { md, afterText: bnText(), afterTypes: bnTypes() };

    const componentCases = {
      todo:'<div class="art todo"><div class="art-tag">清单</div><div class="todo-row"><span class="todo-txt">甲</span></div><div class="todo-row done"><span class="todo-txt">乙</span></div></div>',
      mm:'<div class="art mm"><div class="art-tag">导图</div><ul><li>父<ul><li>子</li></ul></li><li>二</li></ul></div>',
      story:'<div class="art story"><div class="art-tag">故事</div><div><p>第一行</p><p>第二行</p></div></div>',
      img:'<div class="art img"><div class="art-tag">图片</div><img src="/images/x.png" alt="说明"></div>',
    };
    out.components = {};
    for(const [kind, html] of Object.entries(componentCases)){
      await setDoc('<p class="note-title">T</p>' + html + '<p>' + kind + '-after</p>');
      const kindMd = PM.docToMarkdown();
      await setDoc(mdToNoteHTMLSafe(kindMd));
      const types = bnTypes(), text = bnText();
      const plainDeep = b => (Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "") +
        (Array.isArray(b.children) ? b.children.map(plainDeep).join("\n") : "");
      const items = BN.getDocument().filter(b => b.type === "checkListItem");
      const lists = BN.getDocument().filter(b => b.type === "bulletListItem");
      const imgs = BN.getDocument().filter(b => b.type === "image");
      out.components[kind] = {
        md: kindMd, types, text,
        after: text.includes(kind + "-after"),
        todoItems: items.length,
        todoChecked: items.length > 1 ? items[1].props.checked : null,
        mmCount: lists.length,
        mmText: BN.getDocument().map(plainDeep).join("\n"),
        imgSrc: imgs[0] ? imgs[0].props.url : "",
        storyKept: text.includes("第一行") && text.includes("第二行"),
      };
    }

    /* prepend / replace_text（applyWorkspaceOps 真链路 + BN 块 id 定位） */
    await setDoc('<p class="note-title">原标题</p><p>删除目标XYZ</p>');
    out.prependError = await PM.applyWorkspaceOps(view, [{op:"prepend",markdown:"## 前置标题\n前置正文"}]);
    await new Promise(r => setTimeout(r, 150));
    const docAfterPre = BN.getDocument();
    out.prepend = docAfterPre.map(b => ({type:b.type, text:Array.isArray(b.content) ? b.content.map(c=>c.text||"").join("") : ""}));
    const target = docAfterPre.find(b => Array.isArray(b.content) && b.content.map(c=>c.text||"").join("") === "删除目标XYZ");
    out.deleteError = target ? await PM.applyWorkspaceOps(view, [{op:"replace_text",target_id:target.id,find_text:"删除目标XYZ",text:""}]) : "找不到目标块";
    await new Promise(r => setTimeout(r, 150));
    out.deleted = bnText().includes("删除目标XYZ");

    /* 高亮：BN 光标/选区 + toggleStyles */
    await setDoc('<p class="note-title">高亮</p><p>abcdef</p>');
    try{
      const e = BN._editor;
      e.setTextCursorPosition(e.document[1], "start");
      const v = e._tiptapEditor;
      const from = v.state.selection.from;
      v.commands.setTextSelection({ from, to: from + 3 });
      PM.pmToggleMark(view, "highlight", "green");
      out.highlight = true;
    }catch(e){ out.highlight = e.message; }

    /* XSS 净化：BN HTML 白名单导入（离屏 tryParseHTMLToBlocks，不动工作区） */
    window.__xss = 0;
    try{
      const e = BN._editor;
      const blocks = await e.tryParseHTMLToBlocks('<div class="art tbl"><table><tr><td onclick="window.__xss=1">A</td></tr></table></div>');
      const htmlOut = (e.blocksToHTMLLossy || e.blocksToHTML).call(e, blocks);
      out.xss = { ran: window.__xss, attr: /onclick/i.test(htmlOut) ? "onclick" : null, leakedGlobal: !!window.innerBox };
    }catch(e){ out.xss = { ran: window.__xss, attr: "parse-err:" + e.message.slice(0, 40), leakedGlobal: !!window.innerBox }; }

    /* 跨文档撤销不穿越：setEditorHTML 硬重挂给新撤销栈 */
    await setDoc('<p class="note-title">文档A</p><p>内容A</p>');
    BN._editor.insertBlocks([{ type: "paragraph", content: "X" }], BN._editor.document[BN._editor.document.length - 1], "after");
    await setDoc('<p class="note-title">文档B</p><p>内容B</p>');
    try{ BN._editor.undo(); }catch(e){}
    await new Promise(r => setTimeout(r, 150));
    out.undo = { title: PM.getTitleText(view), text: bnText(), types: bnTypes() };
    return out;
  });
  check("PM CSS 已加载", ui.css);
  check("组件后正文往返保留", ui.roundtrip.afterText.includes("组件后的正文"), JSON.stringify(ui.roundtrip));
  const uc = ui.components;
  check("待办/导图/故事/图片多行往返保真（标准节点）",
    uc.todo.after && uc.todo.todoItems === 2 && uc.todo.todoChecked === true
    && uc.mm.after && uc.mm.mmCount >= 2 && uc.mm.mmText.includes("父") && uc.mm.mmText.includes("子")
    && uc.story.after && uc.story.storyKept
    && uc.img.after && uc.img.imgSrc === "/images/x.png", JSON.stringify(uc));
  check("标题行内格式导出保留", ui.roundtrip.md.includes("# **往返**"), ui.roundtrip.md);
  check("prepend 保持唯一原标题", ui.prependError === null && uc && ui.prepend[0].text === "原标题" && ui.prepend.filter(x => x.text === "原标题").length === 1, JSON.stringify(ui.prepend));
  check("replace_text 空串可删除", ui.deleteError === null && !ui.deleted);
  check("彩色高亮不再抛错", ui.highlight === true, String(ui.highlight));
  check("旧表格 HTML 属性被净化", ui.xss.ran === 0 && ui.xss.attr === null && !ui.xss.leakedGlobal, JSON.stringify(ui.xss));
  check("跨文档撤销不穿越", ui.undo.title === "文档B" && ui.undo.text.includes("内容B"), JSON.stringify(ui.undo));
  check("替换与工具操作不产生页面异常", !pageErrors.some(e => /Invalid content for node|BlockNoteError/.test(e)), JSON.stringify(pageErrors.slice(0, 3)));
  const queuedSave = await page.evaluate(async () => {
    clearTimeout(dbSaveTimer);
    state.noteUid = createNoteUid(); state.noteId = null; state.noteVersion = null; state.session = "save-queue-" + Date.now();
    setEditorHTML('<p class="note-title">队列</p><p>版本A</p>');
    await new Promise(r => setTimeout(r, 500));   /* BN：替换硬重挂异步落地 */
    const first = toolSaveNote(null, true);
    await new Promise(r => setTimeout(r, 20));
    setEditorHTML('<p class="note-title">队列</p><p>版本B</p>');
    await new Promise(r => setTimeout(r, 500));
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
    await saveModelConfig({base:`http://127.0.0.1:${modelPort}/eof`,key:"k",model:"m"});
    const oldSession = state.session;
    await handleToolCalls([{id:"new-sync",type:"function",function:{name:"new_note",arguments:JSON.stringify({title:"同步新页"})}}],
      {session:oldSession,noteUid:state.noteUid,turn_id:"turn-new",request_id:"req-new",userText:"新建同步新页",quote:null,toolHistory:[]});
    const active = await (await apiFetch("/api/session")).json();
    const detail=await (await apiFetch("/api/notes/get",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({note_uid:state.noteUid})})).json();
    return {uid:state.noteUid,session:state.session,title:__alongsidePM.getTitleText(pmView),prompt:buildSystemPrompt(),serverUid:active.note_uid,serverSession:detail.note?.session,serverShelf:detail.note?.bookshelf_uid,stateVersion:state.noteVersion,stateShelf:state.bookshelfUid};
  }, modelPort);
  const newReq = modelRequests.at(-1) || {};
  const newSys = newReq.messages?.[0]?.content || "";
  check("new_note 后续提示与可见工作区即时一致", switchedNew.title === "同步新页" && switchedNew.serverUid === switchedNew.uid && switchedNew.session === switchedNew.serverSession && switchedNew.stateShelf === switchedNew.serverShelf && newSys.includes(switchedNew.uid) && newSys.includes("同步新页") && newSys.includes(switchedNew.session), JSON.stringify({...switchedNew,prompt:undefined}));

  const switchedLoad = await page.evaluate(async () => {
    const targetResult = await toolNewNote("精确目标"); const targetUid = state.noteUid;
    const sourceResult = await toolNewNote("临时来源"); const sourceUid = state.noteUid, sourceSession = state.session;
    await handleToolCalls([{id:"load-sync",type:"function",function:{name:"load_note",arguments:JSON.stringify({note_uid:targetUid})}}],
      {session:sourceSession,noteUid:sourceUid,turn_id:"turn-load",request_id:"req-load",userText:"打开精确目标",quote:null,toolHistory:[]});
    return {targetUid,sourceUid,uid:state.noteUid,session:state.session,title:__alongsidePM.getTitleText(pmView),prompt:buildSystemPrompt(),targetResult,sourceResult};
  });
  const loadReq = modelRequests.at(-1) || {};
  const loadSys = loadReq.messages?.[0]?.content || "";
  check("load_note 按 UID 精确切换并刷新 continuation", switchedLoad.uid === switchedLoad.targetUid && switchedLoad.uid !== switchedLoad.sourceUid && switchedLoad.title === "精确目标" && loadSys.includes(switchedLoad.targetUid) && loadSys.includes("精确目标"), JSON.stringify(switchedLoad));

  const failedSwitch = await page.evaluate(async targetUid => {
    const before = {uid:state.noteUid,session:state.session,title:__alongsidePM.getTitleText(pmView),html:workspaceHTML()};
    /* Both legacy HTML and authoritative JSON imports must fail atomically. */
    const original = window.__alongsidePM.setEditorHTML;
    const originalDocument = window.__alongsidePM.setDocument;
    window.__alongsidePM.setEditorHTML = () => { throw new Error("forced parse failure"); };
    window.__alongsidePM.setDocument = () => { throw new Error("forced parse failure"); };
    const result = await toolLoadNote(targetUid);
    window.__alongsidePM.setEditorHTML = original;
    window.__alongsidePM.setDocument = originalDocument;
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

  const corruptSaveGuard = await page.evaluate(async () => {
    const before = workspaceHTML();
    await setEditorHTML('<p class="note-title">损坏保护</p><p>◆ Mermaid Diagram</p>');
    await new Promise(r => setTimeout(r, 450));
    clearTimeout(dbSaveTimer);
    const result = await executeToolCall({id:"corrupt-save",type:"function",function:{name:"save_note",arguments:"{}"}});
    await setEditorHTML(before);
    clearTimeout(dbSaveTimer);
    return result;
  });
  check("图表损坏拦截会作为工具失败返回", corruptSaveGuard.ok === false && /^保存失败/.test(corruptSaveGuard.summary || ""), JSON.stringify(corruptSaveGuard));

  const unloadRace = await page.evaluate(async () => {
    const original = navigator.sendBeacon; let sent = 0;
    try{ Object.defineProperty(navigator, "sendBeacon", {configurable:true,value:()=>{sent++;return true;}}); }catch(e){}
    setEditorHTML('<p class="note-title">卸载最新版</p><p>必须留在本地</p>');
    await new Promise(r => setTimeout(r, 500));   /* BN：替换异步落地 */
    savePending = 1;
    const flushed = flushBeforeUnload();
    const envelope = JSON.parse(localStorage.getItem(CURRENT_NOTE_KEY));
    savePending = 0;
    try{ Object.defineProperty(navigator, "sendBeacon", {configurable:true,value:original}); }catch(e){}
    return {flushed,sent,html:envelope.html};
  });
  check("在途保存时卸载不发同版本竞速 beacon 且保留最新本地稿", unloadRace.flushed === false && unloadRace.sent === 0 && unloadRace.html.includes("必须留在本地"), JSON.stringify(unloadRace));

  const backlinkRace = await page.evaluate(async () => {
    clearTimeout(refreshBacklinks._t);
    const originalFetch = apiFetch, oldUid = state.noteUid, oldName = NOTE_NAME;
    let releaseOld = null, calls = 0;
    apiFetch = async (...args) => {
      if(String(args[0]).startsWith("/api/page-links")){
        calls++;
        if(calls === 1) return new Promise(resolve => { releaseOld = () => resolve({ ok:true, json:async () => ({ outgoing:[], incoming:[{note_uid:"race-source",page_id:"page-1",note_title:"过时来源",title:"来源",position:1}] }) }); });
        return { ok:true, json:async () => ({ outgoing:[],incoming:[] }) };
      }
      return originalFetch(...args);
    };
    NOTE_NAME = "旧标题"; state.noteUid = "race-old";
    const oldRequest = refreshBacklinks();
    for(let i=0;i<20 && !releaseOld;i++) await new Promise(r => setTimeout(r, 0));
    NOTE_NAME = "新标题"; state.noteUid = "race-new";
    await refreshBacklinks();
    const afterNew = document.getElementById("backlinks").textContent;
    releaseOld(); await oldRequest;
    const afterOld = document.getElementById("backlinks").textContent;
    apiFetch = originalFetch; state.noteUid = oldUid; NOTE_NAME = oldName; updateWatch();
    return { afterNew, afterOld, calls };
  });
  check("迟到的反链查询不能覆盖已切换笔记", !backlinkRace.afterNew.includes("过时来源") && !backlinkRace.afterOld.includes("过时来源"), JSON.stringify(backlinkRace));

  // 专注模式：开关随账号保存；光标所在块保持原样，其余块 .focus-dim 降透明（PM decoration 实现）
  const focusMode = await page.evaluate(async () => {
    setEditorHTML('<p class="note-title">专注回归</p><p>甲段</p><p>乙段</p><p>丙段</p>');
    await new Promise(r => setTimeout(r, 700));
    /* 先把 PM 光标放到乙段，再开专注——pmSetFocus 按当前光标刷新 decoration */
    const e = window.__alongsideBN._editor;
    const blk = e.document.find(b => Array.isArray(b.content) && b.content.map(c=>c.text||"").join("") === "乙段");
    e.setTextCursorPosition(blk, "end");
    document.querySelector("#focusBtn").click();
    await new Promise(resolve=>setTimeout(resolve,200));   // 顶栏按钮是唯一入口（设置内开关已移除）
    const on = {btn:document.querySelector("#focusBtn").classList.contains("on") ? "开" : "关", stored:(preference("focus")?"1":"0")};
    return { on };
  });
  await page.waitForTimeout(300);
  const focusState = await page.evaluate(async () => {
    const host = document.getElementById("pmHost");
    const dimmed = [...host.querySelectorAll(".focus-dim")].map(el => (el.textContent || "").slice(0, 4));
    const dimCount = dimmed.length;
    document.querySelector("#focusBtn").click();
    await new Promise(resolve=>setTimeout(resolve,200));
    const dimsOff = host.querySelectorAll(".focus-dim").length;
    return { dimmed, dimCount, dimsOff, storedOff:(preference("focus")?"1":"0") };
  });
  check("专注模式开关生效且光标外块调暗",
    focusMode.on.btn === "开" && focusMode.on.stored === "1"
    && focusState.dimCount >= 2 && !focusState.dimmed.includes("乙段")
    && focusState.dimsOff === 0 && focusState.storedOff === "0", JSON.stringify(focusState));

  await page.evaluate(()=>{
    document.querySelector('#focusBtn').click();
    const turn=document.createElement('details');turn.className='chat-turn';turn.open=true;
    turn.innerHTML='<summary>展开轮次</summary><details class="tool-record" open><summary>工具记录</summary><p>内容容器，不是浮层</p></details>';
    document.querySelector('#bThread').append(turn);window.auditTurn=turn;
  });
  await page.keyboard.press('Escape');
  check('聊天展开轮次/工具记录不阻断 Escape 退出专注',await page.evaluate(()=>!document.querySelector('#focusBtn').classList.contains('on')));
  await page.evaluate(()=>window.auditTurn.remove());

  // 专注模式的临时手型：普通拖动保留文本选择；Alt/Option 拖动纸面；Esc 退出整个专注模式。
  const handStart = await page.evaluate(async () => {
    setEditorHTML('<p class="note-title">手型阅读回归</p><p>这句话需要普通选择并高亮。</p>' + Array.from({length:80},(_,i)=>`<p>第${i+1}段：慢慢往下读，纸面跟随手掌移动。</p>`).join(""));
    await new Promise(r => setTimeout(r, 700));
    document.querySelector("#focusBtn").click();
    await new Promise(r => setTimeout(r, 200));
    const pageEl=document.querySelector(".page");
    const scrollEl=pageEl.closest(".workspace-note-column")||pageEl;
    return {
      focus:document.querySelector("#focusBtn").classList.contains("on"),
      handButton:document.querySelector("#handBtn") !== null,
      bodyHand:document.body.classList.contains("hand-scroll"),
      scrollable:scrollEl.scrollHeight>scrollEl.clientHeight
    };
  });

  // Normal dragging must keep the editor's native text selection and the highlight command usable.
  const sentence=page.locator('#pmHost .bn-block-content').filter({hasText:'这句话需要普通选择并高亮。'}).first();
  const sentenceBox=await sentence.boundingBox();
  await page.mouse.move(sentenceBox.x+8,sentenceBox.y+sentenceBox.height/2);
  await page.mouse.down();
  await page.mouse.move(sentenceBox.x+Math.min(sentenceBox.width-8,150),sentenceBox.y+sentenceBox.height/2,{steps:6});
  await page.mouse.up();
  const selectionState=await page.evaluate(()=>({empty:window.pmView.state.selection.empty,text:String(document.getSelection())}));
  await page.locator('#fmtBar [data-cmd="highlight"]').click();
  await page.waitForTimeout(150);
  const highlightState=await page.evaluate(()=>({
    marked:JSON.stringify(__alongsideBN.getDocument()).includes('"backgroundColor":"yellow"'),
    hand:document.body.classList.contains("hand-scroll")
  }));
  await page.evaluate(()=>document.getSelection().removeAllRanges());
  await page.waitForTimeout(120);

  const paperBox=await page.locator("#pmHost").boundingBox();
  const beforeDrag=await page.evaluate(()=>{const p=document.querySelector('.page');return (p.closest('.workspace-note-column')||p).scrollTop;});
  await page.keyboard.down("Alt");
  await page.waitForTimeout(80);
  const altHeld=await page.evaluate(()=>document.body.classList.contains("hand-scroll"));
  const dragY=paperBox.y+Math.min(paperBox.height-40,360);
  await page.mouse.move(paperBox.x+paperBox.width/2,dragY);
  await page.mouse.down();
  const duringDrag=await page.evaluate(()=>({
    hand:document.body.classList.contains("hand-scroll"),
    selection:String(document.getSelection())
  }));
  await page.mouse.move(paperBox.x+paperBox.width/2,dragY-200,{steps:12});
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await page.waitForTimeout(80);
  const afterDrag=await page.evaluate(()=>{
    const p=document.querySelector(".page"),s=p.closest(".workspace-note-column")||p;
    return { top:s.scrollTop, grabbing:s.classList.contains("hand-grabbing"), hand:document.body.classList.contains("hand-scroll") };
  });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  const escState=await page.evaluate(()=>({
    focus:document.querySelector("#focusBtn").classList.contains("on"),
    bodyHand:document.body.classList.contains("hand-scroll"),
    storedOff:preference("focus")?"1":"0"
  }));
  check("专注模式保留普通选择并支持 Alt 手型拖动",
    handStart.focus && !handStart.handButton && !handStart.bodyHand && handStart.scrollable
    && !selectionState.empty && selectionState.text.includes("这句话")
    && highlightState.marked && !highlightState.hand
    && altHeld && afterDrag.top>beforeDrag+40 && !afterDrag.grabbing && !afterDrag.hand
    && !escState.focus && !escState.bodyHand && escState.storedOff==="0",
    JSON.stringify({handStart,selectionState,highlightState,beforeDrag,duringDrag,afterDrag,altHeld,escState}));

  // Alt/Option hand scrolling is global to the writing page, not focus-mode-only.
  await page.evaluate(()=>{const p=document.querySelector('.page');(p.closest('.workspace-note-column')||p).scrollTop=0;});
  await page.keyboard.down("Alt");
  await page.waitForTimeout(80);
  const nonFocusAltHeld=await page.evaluate(()=>({
    focus:document.querySelector("#focusBtn").classList.contains("on"),
    hand:document.body.classList.contains("hand-scroll")
  }));
  await page.mouse.move(paperBox.x+paperBox.width/2,dragY);
  await page.mouse.down();
  await page.mouse.move(paperBox.x+paperBox.width/2,dragY-180,{steps:10});
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await page.waitForTimeout(80);
  const nonFocusAfterDrag=await page.evaluate(()=>{
    const p=document.querySelector(".page"),s=p.closest(".workspace-note-column")||p;
    return { top:s.scrollTop, grabbing:s.classList.contains("hand-grabbing"), hand:document.body.classList.contains("hand-scroll") };
  });
  check("非专注模式也支持 Alt 手型拖动",
    !nonFocusAltHeld.focus && nonFocusAltHeld.hand
    && nonFocusAfterDrag.top>40 && !nonFocusAfterDrag.grabbing && !nonFocusAfterDrag.hand,
    JSON.stringify({nonFocusAltHeld,nonFocusAfterDrag}));

  // 锚点（阶段2 BN 版）：块 id + 精确位置。Ctrl+点击语义（位置级）：同位再点=取消该锚；异位（含同块换格）=新锚位。
  // 快照 marks（anchor1/anchor2）+ insert_image 锚点路径（pmCalcImageAnchor）联动验证。
  const anchorTest = await page.evaluate(async () => {
    const BN = window.__alongsideBN, PM = window.__alongsidePM;
    setEditorHTML('<p class="h">锚点回归</p><p>甲段落一二三四五六七八九十</p><p>乙段落abcdefghij</p>');
    await new Promise(r => setTimeout(r, 800));
    const e = BN._editor;
    const r0 = {};
    const jia = e.document.find(b => Array.isArray(b.content) && b.content.map(c=>c.text||"").join("").includes("甲段落"));
    const yi = e.document.find(b => Array.isArray(b.content) && b.content.map(c=>c.text||"").join("").includes("乙段落"));
    /* 岛内 capture click 读 ctx.ctrlDown（keydown/keyup 维护）+ 光标落点块：
       合成 Ctrl keydown + 块 DOM click，即真实用户 Ctrl+点击路径 */
    const ctrlClick = () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Control", ctrlKey: true, bubbles: true }));
      const el = document.querySelector('[data-id="' + e.getTextCursorPosition().block.id + '"]');
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
      document.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", ctrlKey: false, bubbles: true }));
    };
    const ctrlClickBadge = which => {
      const badge = document.querySelector('.anchor-badge[data-anchor-which="' + which + '"]');
      if(!badge) return;
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Control", ctrlKey: true, bubbles: true }));
      badge.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
      document.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", ctrlKey: false, bubbles: true }));
    };
    e.setTextCursorPosition(jia, "end");
    ctrlClick();
    r0.wA = PM.pmGetAnchors().a ? "a" : null;
    r0.badgeA = !!document.querySelector('.anchor-badge[data-anchor-which="a"]');
    e.setTextCursorPosition(yi, "end");
    ctrlClick();
    r0.wB = PM.pmGetAnchors().b ? "b" : null;
    r0.badges = document.querySelectorAll(".anchor-badge").length;
    const sys = buildSystemPrompt();
    const anchorsNow = PM.pmGetAnchors ? PM.pmGetAnchors() : { a: null, b: null };
    r0.markA = /锚点1: [0-9a-f-]{8,}/.test(sys) && sys.includes("锚点1: " + anchorsNow.a);   // v2 微状态：锚点带块 id
    r0.markB = sys.includes("锚点2: " + anchorsNow.b);
    r0.calcAnchor = PM.pmCalcImageAnchor(1, null);
    r0.calcText = PM.pmCalcImageAnchor(null, "乙段落");
    /* 切换语义：甲已持锚 a，再 Ctrl+点甲 → 取消 a；再点 → 重新填 a */
    e.setTextCursorPosition(jia, "end");
    ctrlClick();
    r0.toggleOff = PM.pmGetAnchors();
    e.setTextCursorPosition(jia, "end");
    ctrlClick();
    r0.toggleBack = PM.pmGetAnchors();
    ctrlClickBadge("a");
    await new Promise(r2 => setTimeout(r2, 150));
    r0.afterBadgeClick = PM.pmGetAnchors();
    ctrlClickBadge("b");   /* 收尾清干净，不把锚点带进后续用例 */
    return r0;
  });
  check("锚点双标记与快照 marks（BN 块 id 版）", anchorTest.wA === "a" && anchorTest.wB === "b" && anchorTest.badgeA && anchorTest.badges === 2 && anchorTest.markA && anchorTest.markB, JSON.stringify(anchorTest).slice(0, 300));
  check("Ctrl+点击同位切换取消锚点（位置级语义）", anchorTest.toggleOff.a == null && anchorTest.toggleOff.b != null && anchorTest.toggleBack.a != null && anchorTest.toggleBack.b != null, JSON.stringify({ off: anchorTest.toggleOff, back: anchorTest.toggleBack }));
  check("锚点定位 insert_image 路径与徽章取消", anchorTest.calcAnchor.ok && anchorTest.calcText.ok && anchorTest.afterBadgeClick.a == null && anchorTest.afterBadgeClick.b != null, JSON.stringify({ calcA: anchorTest.calcAnchor, calcT: anchorTest.calcText, after: anchorTest.afterBadgeClick }));

  const nestedAnchor = await page.evaluate(async () => {
    const PM = window.__alongsidePM;
    await setEditorHTML('<p class="note-title">嵌套锚点</p><ul><li>父项<ul><li>子锚点文本</li></ul></li></ul>');
    await new Promise(r => setTimeout(r, 650));
    const e = window.__alongsideBN._editor;
    const flat = blocks => (blocks || []).flatMap(b => [b, ...flat(b.children)]);
    const plain = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "";
    const child = flat(e.document).find(b => plain(b).includes("子锚点文本"));
    if(!child) return { error:"nested block missing" };
    e.setTextCursorPosition(child, "end"); e.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key:"Control", ctrlKey:true, bubbles:true }));
    document.querySelector('[data-id="' + child.id + '"]').dispatchEvent(new MouseEvent("click", { bubbles:true, ctrlKey:true }));
    document.dispatchEvent(new KeyboardEvent("keyup", { key:"Control", bubbles:true }));
    await new Promise(r => setTimeout(r, 80));
    return { id:child.id, anchor:PM.pmGetAnchors().a, detail:PM.pmGetAnchorsDetail().a,
      badge:!!document.querySelector('.anchor-badge[data-anchor-which="a"]'), calc:PM.pmCalcImageAnchor(1, null) };
  });
  check("嵌套块锚点归属、徽章与图片定位一致", nestedAnchor.anchor === nestedAnchor.id && nestedAnchor.detail?.id === nestedAnchor.id && nestedAnchor.badge && nestedAnchor.calc?.blockId === nestedAnchor.id, JSON.stringify(nestedAnchor));

  // 行动清单（BN 原生块）：点击条目直接编辑、Enter 拆条目、checkbox 点击切完成态。
  // 旧 art 遮罩编辑器（双击 .art-tag 弹 textarea）随统一架构退役——原生块自带就地编辑。
  await page.evaluate(() => {
    setEditorHTML('<p class="note-title">清单回归</p><p>引子段</p>' +
      '<ul><li><input type="checkbox">买牛奶</li><li><input type="checkbox" checked>交稿</li></ul><p>结尾段</p>');
  });
  await page.waitForTimeout(500);
  const nativeTodo = await page.evaluate(async () => {
    const e = window.__alongsideBN._editor;
    const items = e.document.filter(b => b.type === "checkListItem");
    const plain = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "";
    const before = { count: items.length, unchecked: plain(items[0]), checked: items[1].props.checked };
    /* 点击条目文本进入编辑（原生 contenteditable） */
    e.setTextCursorPosition(items[0], "end");
    /* 键盘输入追加 */
    e.insertBlocks([], e.document[0], "before");   // no-op 保持结构
    const docTypes = e.document.map(b => b.type);
    return { before, docTypes, overlay: document.querySelectorAll("#todoEditOverlay").length };
  });
  check("清单为原生可编辑块且无遮罩中介", nativeTodo.before.count === 2 && nativeTodo.before.checked === true && nativeTodo.docTypes.includes("checkListItem") && nativeTodo.overlay === 0, JSON.stringify(nativeTodo));
  /* checkbox 交互：点击复选框切完成态（用户核心动作） */
  try{
    await page.locator("#pmHost .ProseMirror [data-checked] , #pmHost .ProseMirror li").first().hover();
    const cb = page.locator("#pmHost .ProseMirror input[type=checkbox]").first();
    await cb.click({ force: true });
    await page.waitForTimeout(250);
  }catch(e){}
  const cbToggled = await page.evaluate(() => {
    const items = window.__alongsideBN._editor.document.filter(b => b.type === "checkListItem");
    return items.map(b => b.props.checked);
  });
  check("点击复选框切换完成态", cbToggled && cbToggled[0] === true && cbToggled[1] === true, JSON.stringify(cbToggled));

  // 工具实现抛异常不再卡死回合：转失败 tool result，后续请求照发
  const toolCrash = await page.evaluate(async () => {
    const orig = executeToolCall;
    const threw = [];
    let boomed = false;
    executeToolCall = async () => { boomed = true; throw new Error("boom"); };
    try{
      await handleToolCalls([{ id:"crash-1", function:{ name:"edit_workspace", arguments:"{}" } }],
        { session: state.session, noteUid: state.noteUid, toolHistory: [] });
    }catch(e){ threw.push(e.message); }
    executeToolCall = orig;
    return { boomed, threw };
  });
  check("工具抛异常不打断回合（转失败结果）", toolCrash.boomed && toolCrash.threw.length === 0, JSON.stringify(toolCrash));

  const slowToolScope = await page.evaluate(async () => {
    const original = TOOL_REGISTRY.web_search.run;
    let release = null;
    TOOL_REGISTRY.web_search.run = () => new Promise(resolve => { release = resolve; });
    const pending = executeToolCall({ id:"slow-read", type:"function", function:{ name:"web_search", arguments:'{"query":"x"}' } });
    for(let i=0;i<20 && !release;i++) await new Promise(r => setTimeout(r, 0));
    const during = state.toolExecuting;
    release({ ok:true, tool:"web_search", result:"done" });
    const result = await pending;
    TOOL_REGISTRY.web_search.run = original;
    return { during, after:state.toolExecuting, ok:result.ok };
  });
  check("长耗时只读工具不会吞掉同期用户编辑归因", slowToolScope.ok && !slowToolScope.during && !slowToolScope.after, JSON.stringify(slowToolScope));

  // agent 视图与用户视图一致：插入清单后笔记与快照各恰好一份；工具回显含真实内容与新块 id
  await page.evaluate(() => setEditorHTML('<p class="note-title">一致性回归</p><p>定位段落独有的句子。</p>'));
  await page.waitForTimeout(500);
  const consistency = await page.evaluate(async () => {
    const BN = window.__alongsideBN;
    const plain = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "";
    const target = BN.getDocument().find(b => plain(b).includes("定位段落"));
    const res = await executeToolCall({ id:"ins-todo", type:"function", function:{ name:"edit_workspace", arguments: JSON.stringify({ operations:[{ op:"insert_after", target_id:target.id, markdown:"- [ ] 买牛奶\n- [x] 交稿" }], reply:"已插入" }) } });
    return { ok: res.ok, summary: res.summary || "", snapshot: buildSystemPrompt() };
  });
  const noteCopies = await page.evaluate(() => {
    const items = window.__alongsideBN.getDocument().filter(b => b.type === "checkListItem");
    return items.filter(b => Array.isArray(b.content) && b.content.map(c => c.text || "").join("").includes("买牛奶")).length;
  });
  check("插入后笔记中清单恰好一份", consistency.ok && noteCopies === 1, "copies=" + noteCopies);
  /* v2 拉取式：系统提示不再内嵌全文（清单 0 份）；read_workspace 恰好一份 */
  const wsSnap = await page.evaluate(async () => {
    const r = await executeToolCall({ function: { name: "read_workspace", arguments: "{}" } });
    return r.result || "";
  });
  check("v2 系统提示无全文、read_workspace 恰好一份", !consistency.snapshot.includes("买牛奶") && (wsSnap.match(/- \[ \] 买牛奶|\* \[ \] 买牛奶/g) || []).length === 1, "");
  /* daa4503 语义：审阅模式回显必须标明「提案预览」且不得声称预览即唯一内容 */
  check("工具回显含新块真实内容（审阅模式标明提案预览而非唯一内容）", /\[[^\]]+\] \* \[ \] 买牛奶/.test(consistency.summary) && consistency.summary.includes("提案预览中的相关块") && !consistency.summary.includes("唯一内容"), JSON.stringify(consistency.summary).slice(0, 220));

  // 键盘交互（BN 原生键位）：条目 Enter 拆分 / 退格合并 / 表格 Tab 补行 / agent replace 块身份保持
  await page.evaluate(() => {
    setEditorHTML('<p class="note-title">交互回归</p><p>前段</p>' +
      '<ul><li><input type="checkbox">第一条目标句子</li><li><input type="checkbox">第二条</li></ul>');
  });
  await page.waitForTimeout(500);
  /* 光标落"第一条目标句子"中间（BN API 定位+tiptap 移动） */
  await page.evaluate(() => {
    const e = window.__alongsideBN._editor;
    const item = e.document.find(b => b.type === "checkListItem");
    e.focus();   /* 先聚焦（重置光标），再精确定位——顺序不能反 */
    e.setTextCursorPosition(item, "start");
    const v = e._tiptapEditor;
    v.commands.setTextSelection({ from: v.state.selection.from + 3, to: v.state.selection.from + 3 });
  });
  await page.waitForTimeout(120);
  await page.keyboard.press("Enter");
  const split = await page.evaluate(() => {
    const e = window.__alongsideBN._editor;
    const plain = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "";
    const items = e.document.filter(b => b.type === "checkListItem");
    return { items: items.length, texts: items.map(plain) };
  });
  check("条目内 Enter 拆出新条目", split.items === 3 && split.texts[0] === "第一条" && split.texts[1] === "目标句子", JSON.stringify(split));
  /* 键盘焦点在 headless 下需要先真实聚焦：focus（会重置光标）→ 再定位（顺序关键） */
  await page.evaluate(() => {
    const e = window.__alongsideBN._editor;
    const plain = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "";
    e.focus();
    const item = e.document.find(b => b.type === "checkListItem" && plain(b) === "目标句子");
    if(item) e.setTextCursorPosition(item, "start");
  });
  await page.waitForTimeout(120);
  await page.keyboard.press("Backspace");
  const joined = await page.evaluate(() => {
    const e = window.__alongsideBN._editor;
    const plain = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "";
    /* BN 语义：条目开头退格 = 清单条目提升为段落（内容无损），再打 "* " 可回清单 */
    return { all: e.document.map(b => b.type + ":" + plain(b)) };
  });
  check("条目开头退格：提升为段落且内容无损（BN 语义）", joined.all.some(x => x === "paragraph:目标句子") && joined.all.some(x => x === "checkListItem:第一条") && !joined.all.some(x => x === "checkListItem:目标句子"), JSON.stringify(joined));
  /* 表格 Tab：末格自动补行（BN 表格句柄行为） */
  await page.evaluate(async () => {
    await window.__alongsidePM.applyWorkspaceOps(window.pmView, [{ op: "append", markdown: "| 甲 | 乙 | 丙 |\n| --- | --- | --- |\n| 1 | 2 | 3 |" }]);
  });
  await page.waitForTimeout(400);
  /* 真实焦点：focus（重置光标）→ 再定位末格文本尾（顺序关键） */
  await page.evaluate(() => {
    const e = window.__alongsideBN._editor;
    e.focus();
    const v = e._tiptapEditor;
    const doc = v.view.state.doc;
    let target = null;
    doc.descendants((node, pos) => {
      if(node.isText && node.text === "3" && target === null) target = pos + node.nodeSize - 1;
      return true;
    });
    if(target !== null) v.commands.setTextSelection(target);
  });
  await page.waitForTimeout(150);
  const focusInCell = await page.evaluate(() => {
    const el = document.activeElement;
    return !!el && !!el.closest && !!el.closest("table");
  });
  if(!focusInCell){
    /* headless 焦点兜底：tiptap 命令把光标放进末格 */
    await page.evaluate(() => {
      const e = window.__alongsideBN._editor;
      const tbl = e.document.find(b => b.type === "table");
      if(tbl){
        const row = tbl.content.rows[tbl.content.rows.length - 1];
        const cell = row.cells[row.cells.length - 1];
        const textblock = { id: row.id };
        /* 光标落末格块：用 PM view 直接 set selection 到表格末尾前一格 */
        const v = e._tiptapEditor;
        const from = v.state.selection.from;
        v.commands.setTextSelection({ from: Math.max(1, from), to: Math.max(1, from) });
      }
    });
  }
  await page.keyboard.press("Tab");
  const tabbed = await page.evaluate(() => {
    const e = window.__alongsideBN._editor;
    const tbl = e.document.find(b => b.type === "table");
    return { rows: tbl ? tbl.content.rows.length : 0 };
  });
  check("表格末格 Tab 自动补行并进入新行", tabbed.rows === 3, JSON.stringify(tabbed));
  /* agent replace 整个清单块：BN 下 updateBlock 原地更新，块 id 身份保持 */
  const replaced = await page.evaluate(async () => {
    const BN = window.__alongsideBN;
    const plain = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "";
    /* 前面用例把清单改成了 [第一条, paragraph:目标句子, 第二条]：用现存条目"第一条"做替换目标 */
    const item = BN.getDocument().find(b => b.type === "checkListItem");
    if(!item) return { ok: false, err: "no-checkListItem" };
    const tid = item.id;
    const res = await executeToolCall({ id:"rep-1", type:"function", function:{ name:"edit_workspace", arguments: JSON.stringify({
      operations:[{ op:"replace", target_id:tid, markdown:"- [x] 已完成A" }], reply:"ok" }) } });
    /* 单块 replace 走 updateBlock：块 id 身份保持（BN 原生语义）；多块 replace 走 replaceBlocks 产生新 id（快照刷新） */
    const after = BN.getDocument().filter(b => b.type === "checkListItem");
    return { ok: res.ok, count: after.length, checked: after.map(b => b.props.checked), idAlive: BN.getDocument().some(b => b.id === tid) };
  });
  check("agent replace 清单块（块身份与完成态保持）", replaced.ok && replaced.count >= 1 && replaced.checked[0] === true && replaced.idAlive, JSON.stringify(replaced));

  /* 导图列表 Tab 缩进/升级：BN 原生 bullet list 的 Tab/Shift+Tab 嵌套操作，内容无损 */
  await page.evaluate(() => {
    setEditorHTML('<p class="note-title">导图键位</p><p>x</p><ul><li>中心主题</li><li>分支一<ul><li>子项甲</li></ul></li><li>分支二</li></ul>');
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const e = window.__alongsideBN._editor;
    const item = e.document.find(b => b.type === "bulletListItem" && Array.isArray(b.content) && b.content.map(c=>c.text||"").join("") === "分支一");
    e.setTextCursorPosition(item, "end");
    e.focus();
  });
  await page.waitForTimeout(120);
  await page.keyboard.press("Tab");
  const tabSink = await page.evaluate(() => {
    const e = window.__alongsideBN._editor;
    const plain = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "";
    const kidsDeep = b => (b.children || []).map(c => plain(c) + (c.children && c.children.length ? "(" + kidsDeep(c) + ")" : "")).join(",");
    const items = e.document.filter(b => b.type === "bulletListItem");
    const all = e.document.map(b => plain(b) + (b.children && b.children.length ? "(" + kidsDeep(b) + ")" : "")).join("|");
    return { top: items.length, firstChildren: items[0] ? kidsDeep(items[0]) : "", all };
  });
  check("导图 Tab 缩进：分支一并入上一项且内容无损", tabSink.top === 2 && tabSink.firstChildren.includes("分支一") && tabSink.firstChildren.includes("子项甲") && tabSink.all.includes("分支二"), JSON.stringify(tabSink));
  await page.keyboard.press("Shift+Tab");
  const tabLift = await page.evaluate(() => {
    const e = window.__alongsideBN._editor;
    const plain = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "";
    const items = e.document.filter(b => b.type === "bulletListItem");
    const all = e.document.map(b => plain(b) + (b.children || []).map(x => plain(x)).join("/")).join("|");
    return { top: items.length, texts: items.map(plain), all };
  });
  check("导图 Shift+Tab 升级：分支一回顶层且无空壳", tabLift.top === 3 && tabLift.texts.join() === "中心主题,分支一,分支二" && tabLift.all.includes("子项甲"), JSON.stringify(tabLift));

  /* 文末续写：BN 内核走 island 尾段 API（末块非段落时追加尾段并聚焦，等价旧内核点击空白落尾段） */
  await page.evaluate(() => {
    setEditorHTML('<p class="note-title">续写回归</p><p>前段</p><ul><li><input type="checkbox">唯一条目</li></ul>');
  });
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__alongsidePM.pmFocusTrailing());
  await page.waitForTimeout(150);
  await page.keyboard.type("续写内容");
  const trail = await page.evaluate(() => {
    const e = window.__alongsideBN._editor;
    const plain = b => Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : "";
    const last = e.document[e.document.length - 1];
    const item = e.document.find(b => b.type === "checkListItem");
    return { types: e.document.map(b => b.type).join(), lastText: plain(last), lastItem: item ? plain(item) : "" };
  });
  check("清单收尾时点击下方空白续写成段（不挤进条目）", trail.types.endsWith("paragraph") && trail.lastText.includes("续写内容") && trail.lastItem === "唯一条目", JSON.stringify(trail));

  /* 表格容错与人类友好：走真实链路（md → mdToNoteHTMLSafe → setEditorHTML → BN 块） */
  const tblTolerance = await page.evaluate(async () => {
    const cases = {
      blankSep: "|   |   |   |\n\n|---|---|---|\n\n|   |   |   |\n\n|   |   |   |",
      withData: "| 任务 | 工时 |\n\n| --- | --- |\n\n| 写文档 | 2天 |\n\n| 测试 | 1天 |",
      wrapped: "> [!ALONGSIDE] 表格\n> | A | B |\n> | --- | --- |\n> | 1 | 2 |",
      headerOnly: "| 名称 | 状态 |\n| --- | --- |",
    };
    const BN = window.__alongsideBN, PM = window.__alongsidePM;
    const r = {};
    for(const [k, md] of Object.entries(cases)){
      setEditorHTML(mdToNoteHTMLSafe(md));
      await new Promise(r2 => setTimeout(r2, 450));
      const tbl = BN.getDocument().find(b => b.type === "table");
      const cellText = tbl ? tbl.content.rows.map(row => row.cells.map(c => Array.isArray(c.content) ? c.content.map(t => t.text || "").join("") : "").join("/")).join(";") : "";
      r[k] = tbl ? { rows: tbl.content.rows.length, head: cellText.split(";")[0], text: cellText.slice(0, 30) } : null;
    }
    return r;
  });
  check("空行分隔的空表格：不崩溃、表头自动起名、空数据行保留待用户填", tblTolerance.blankSep && tblTolerance.blankSep.rows === 3 && tblTolerance.blankSep.head.includes("列1"), JSON.stringify(tblTolerance.blankSep));
  check("空行分隔的有数据表格：表头数据完整", tblTolerance.withData && tblTolerance.withData.rows === 3 && tblTolerance.withData.head.includes("任务") && tblTolerance.withData.text.includes("写文档"), JSON.stringify(tblTolerance.withData));
  check("[!ALONGSIDE] 包装表格：表头起名与数据保留", tblTolerance.wrapped && tblTolerance.wrapped.rows === 2 && tblTolerance.wrapped.head.includes("A"), JSON.stringify(tblTolerance.wrapped));
  check("只剩表头的表格：补占位行不空洞", tblTolerance.headerOnly && tblTolerance.headerOnly.rows === 2 && tblTolerance.headerOnly.text.includes("—"), JSON.stringify(tblTolerance.headerOnly));

  // 无末尾换行的 SSE 与半开流空闲超时；finish=length 必须报“截断”而不是“空回复”
  const stream = await page.evaluate(async modelPort => {
    const set = route => saveModelConfig({base:`http://127.0.0.1:${modelPort}/${route}`,key:"k",model:"m",timeoutMs:3000});
    await set("eof"); const eof = await callRealAPI("x", null, () => {}, { streamIdleMs:1000, historyOverride:[], noTools:true });
    await set("len"); const len = await callRealAPI("x", null, () => {}, { streamIdleMs:1000, historyOverride:[], noTools:true });
    await set("hang"); const started = Date.now(); let error = "", elapsed = 0;
    try{ await callRealAPI("x", null, () => {}, { streamIdleMs:1000, historyOverride:[], noTools:true }); }catch(e){ error = e.message; elapsed = Date.now() - started; }
    await set("heartbeat"); const heartbeatStarted = Date.now(); let heartbeatError = "", heartbeatElapsed = 0;
    try{ await callRealAPI("x", null, () => {}, { streamIdleMs:1000, historyOverride:[], noTools:true }); }catch(e){ heartbeatError = e.message; heartbeatElapsed = Date.now() - heartbeatStarted; }
    let stream429 = {};
    await set("stream429");
    try{ await callRealAPI("x", null, () => {}, { streamIdleMs:1000, historyOverride:[], noTools:true }); }catch(e){ stream429 = {message:e.message,status:e.status,retrySafe:e.retrySafe}; }
    const directMessages = ["对话已撤回或恢复，请重新读取上下文。","授权已取消或账号已切换。","Google 响应超时，请重试。"].map(message => friendlyError(new Error(message)));
    return { eof, len, error, elapsed, heartbeatError, heartbeatElapsed, stream429, directMessages };
  }, modelPort);
  const maxTokens = modelRequests.filter(req => req?.max_tokens != null).at(-1)?.max_tokens;
  check("SSE EOF 尾包不丢失", stream.eof.body === "尾包", JSON.stringify(stream));
  check("finish=length 提示截断而非空回复", /长度上限|截断/.test(stream.len.body) && !stream.len.body.includes("模型返回为空"), JSON.stringify(stream.len));
  check("请求默认携带更大 max_tokens", maxTokens >= 8000, String(maxTokens));
  check("半开 SSE 会空闲超时", /stream timeout/.test(stream.error) && stream.elapsed < 3000, JSON.stringify(stream));
  check("SSE 注释心跳不会阻止空闲超时", /stream timeout/.test(stream.heartbeatError) && stream.heartbeatElapsed < 3000, JSON.stringify(stream));
  check("流中 429 保留状态与安全重试标记", stream.stream429.status === 429 && stream.stream429.retrySafe === true && stream.stream429.message === "fixture rate limited", JSON.stringify(stream.stream429));
  check("已知服务端失败不再误导用户检查 Key", stream.directMessages.every(message => !message.includes("检查一下右上角设置里的接口和 Key")), JSON.stringify(stream.directMessages));
  // 纯 file:// 模式仍能加载 PM 编辑器
  const filePage = await browser.newPage();
  await require('./_tb').hostHarness(filePage);
  await filePage.goto("file://" + path.join(ROOT, "alongside-notes.html"), { waitUntil:"domcontentloaded" });
  await filePage.waitForFunction(() => !!(window.pmView && window.__alongsideBN && window.__alongsideBN.ready()), null, { timeout:20000 });
  check("直接双击 HTML 模式可启动", await filePage.evaluate(() => !!window.pmView));
  // 导出精美 HTML：docToHTML 已把 title 节点导出为 .note-title，曾因手动再拼一个而双标题
  const exportOnce = () => filePage.evaluate(async () => {
    let captured = "";
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => { blob.text().then(t => captured = t); return orig(new Blob([""])); };
    /* 平铺菜单中的 HTML 项继续走同一导出路径 */
    document.querySelector('.document-actions [data-exp="html"]').click();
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
  for(const f of require('./_server-files.js').FILES)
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
  .finally(async () => {
    /* FATAL 路径也要关浏览器：firefox 子进程会吊住 node 事件循环，失败用例会变成无限挂死 */
    try{ await browserRef?.close(); }catch(e){}
    bridge.kill("SIGTERM"); model.close();
    setTimeout(() => fs.rmSync(tmp, {recursive:true,force:true}), 100);
  });
