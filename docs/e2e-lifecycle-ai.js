/* 真实模型 E2E：生命周期一期闭环验收（MiniMax-M3 实测）。
   配置：~/.config/alongside/test.env（ALONGSIDE_API_BASE/KEY/MODEL）或同名环境变量。
   隔离实例跑真实请求，验证：改前必读纪律 / 修订入账归因 / 回合绑定 / 历史问答查账本 / 微状态。 */
const { firefox } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

/* 模型配置：环境变量 > ~/.config/alongside/test.env（export 三行） */
function modelCfg(){
  let { ALONGSIDE_API_BASE: base, ALONGSIDE_API_KEY: key, ALONGSIDE_MODEL: model } = process.env;
  if(!base || !key || !model){
    const envPath = path.join(os.homedir(), ".config/alongside/test.env");
    if(!fs.existsSync(envPath)) throw new Error("未找到模型配置：设 ALONGSIDE_API_BASE/KEY/MODEL 或写 ~/.config/alongside/test.env");
    for(const line of fs.readFileSync(envPath, "utf8").split("\n")){
      const m = /^\s*export\s+([A-Z_]+)=(.*)\s*$/.exec(line);
      if(!m) continue;
      if(m[1] === "ALONGSIDE_API_BASE" && !base) base = m[2];
      if(m[1] === "ALONGSIDE_API_KEY" && !key) key = m[2];
      if(m[1] === "ALONGSIDE_MODEL" && !model) model = m[2];
    }
  }
  if(!base || !key || !model) throw new Error("模型配置不完整");
  return { base, key, model };
}

(async () => {
const cfg = modelCfg();
console.log("模型:", cfg.model, "| base:", cfg.base);
let pass = 0, fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? "  ✓ " : "  ✗ ") + name + (detail ? " —— " + String(detail).slice(0, 180) : "")); };

const ROOT = __dirname + "/..";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-e2e-life-"));
for(const f of ["alongside-antigravity.js", 'alongside-references.js',"alongside-core.js",'alongside-pages.js','alongside-page-links.js','alongside-links-store.js', "alongside-bookshelves.js", "alongside-bridge.js", "alongside-migrate.js",'alongside-ferment.js','alongside-skills.js','alongside-skill-worker.js',"alongside-notes.html","alongside-host.js","alongside-host.css","alongside-pm.js","alongside-md.js","alongside-pm.css"])
  fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
fs.cpSync(path.join(ROOT, "vendor"), path.join(tmp, "vendor"), {recursive:true});
const TOKEN = "e2e-life";
fs.writeFileSync(path.join(tmp, ".alongside-token"), TOKEN + "\n", {mode:0o600});
const port = 2090 + Math.floor(Math.random()*90);
const BASE = `http://127.0.0.1:${port}`;
const bridge = spawn(process.execPath, [path.join(tmp,"alongside-bridge.js"), String(port)], {cwd:tmp,stdio:"ignore"});
for(let i=0;i<80;i++){ try{ if((await fetch(BASE + "/")).ok) break; }catch(e){} await new Promise(r=>setTimeout(r,100)); }

const browser = await firefox.launch();
const page = await browser.newPage({ viewport:{width:1000, height:800} });
const toolCalls = [];   // 页面侧记录工具调用序列（观察纪律遵守情况）
await page.addInitScript(t => {
  try{ localStorage.setItem("alongside_bridge_token", t); }catch(e){}
}, TOKEN);
await page.addInitScript(c => {
  try{ localStorage.setItem("alongside.cfg", JSON.stringify(c)); }catch(e){}
}, { base: cfg.base, key: cfg.key, model: cfg.model });
await page.exposeFunction("__noteToolCall", (name, ok) => { toolCalls.push({ name, ok, t: Date.now() }); });
await page.addInitScript(() => {
  try{ window.__revPosts = [];
    const of0 = window.fetch;
    window.fetch = function(u, o){
      const p = of0.apply(this, arguments);
      try{ if(String(u).includes("/api/note-revisions") && (o && o.method === "POST"))
        p.then(r => r.clone().json().then(j => window.__revPosts.push({ url: String(u).slice(-40), body: String(o.body||"").slice(0,80), resp: JSON.stringify(j).slice(0,120) })).catch(()=>{}));
      }catch(e){}
      return p;
    };
    window.__reqs = [];
    const of = window.fetch;
    window.fetch = function(u, o){
      try{ if(String(u).includes("/chat/completions")) window.__reqs.push(String(o && o.body || "")); }catch(e){}
      return of.apply(this, arguments);
    };
  }catch(e){}
});
page.on("pageerror", e => console.log("  [pageerror]", String(e).slice(0, 160)));
page.on("console", m => { const t = m.text(); if(/\[PM\]|ERR|失败/.test(t)) console.log("  [page]", t.slice(0, 160)); });
await page.goto(BASE + "/", {waitUntil:"commit"});
await page.waitForFunction(() => !!(window.pmView && window.__alongsideBN && window.__alongsideBN.ready()), null, {timeout:20000});
await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 120000 }).catch(() => {});
await page.waitForTimeout(1200);
/* 正规产品路径建档：new_note（身份+笔记行+system 修订一步到位）→ agent 追加初始段 */
await page.evaluate(async () => { await executeToolCall({ function: { name: "new_note", arguments: JSON.stringify({ title: "周末计划" }) } }); });
await page.waitForTimeout(800);
await page.evaluate(async () => { await executeToolCall({ function: { name: "edit_workspace", arguments: JSON.stringify({ reply: "初始内容", operations: [{ op: "append", markdown: "周六上午去图书馆还书。" }] }) } }); });
await page.waitForTimeout(800);
await page.evaluate(() => {
  /* writeRevision 间谍：捕获入参/结果/异常 */
  const ow = window.writeRevision;
  window.__revSpies = [];
  window.writeRevision = async function(o){
    const rec = { origin: o && o.origin, uid: o && (o.noteUid || state.noteUid), noteUidParam: o && o.noteUid };
    window.__revSpies.push(rec);
    try{ await ow.apply(this, arguments); rec.done = true; }
    catch(e){ rec.err = String(e && e.message || e); }
    return rec;
  };
});
await page.evaluate(() => {
  const orig = window.executeToolCall;
  window.executeToolCall = async function(tc){
    const r = await orig.call(this, tc);
    try{ window.__lastTools = (window.__lastTools || []).concat([tc.function && tc.function.name, r && r.ok]); }catch(e){}
    return r;
  };
});
const uid = await page.evaluate(() => state.noteUid);
const toolSeq = async () => await page.evaluate(() => window.__lastTools || []);

/* 请求轮：真实模型。停顿保护：等生成结束（活动块收尾） */
const ask = async text => {
  /* 握手式发送：generating 期间 Enter 会被静默吞掉——先等空闲，再以输入框清空为
     "消息真正被消费"信号，未清空则重发（学自 docs/e2e/real-full-scenario.js 的实测教训） */
  for(let attempt = 0; attempt < 3; attempt++){
    await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 60000 }).catch(() => {});
    await page.fill("#bInput", text);
    await page.keyboard.press("Enter");
    try{
      await page.waitForFunction(() => { const b = document.getElementById("bInput"); return b && b.value === ""; }, null, { timeout: 10000 });
      break;
    }catch(e){ /* 被吞，重发 */ }
  }
  await page.waitForFunction(() => typeof state === "object" && state.generating === true, null, { timeout: 15000 }).catch(() => {});
  await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 180000 });
  for(let i = 0; i < 20; i++){
    const a1 = await page.evaluate(() => window.__alongsidePM.docToMarkdown());
    const n1 = await page.evaluate(() => document.querySelectorAll(".b-msg.ai").length);
    await page.waitForTimeout(400);
    const a2 = await page.evaluate(() => window.__alongsidePM.docToMarkdown());
    const n2 = await page.evaluate(() => document.querySelectorAll(".b-msg.ai").length);
    if(a1 === a2 && n1 === n2) break;
  }
  await page.waitForTimeout(400);
};

if(process.env.INLINE_SNAPSHOT === "1"){
  await page.evaluate(() => {
    const orig = window.buildSystemPrompt;
    window.buildSystemPrompt = function(){ return orig() + "\n\n" + workspaceSnapshotText(); };
  });
  console.log("（A/B：已内联快照到系统提示——复刻 v1 条件）");
}
console.log("\n【第 1 轮】用户请求修改笔记（真实模型）");
await ask("帮我在笔记末尾加一条：周日下午整理书架。就加这一条，别的不用动。");
const docAfter1 = await page.evaluate(() => window.__alongsideBN.getDocument().map(b => (b.content||[]).map(c=>c.text||"").join("")).join("§"));
check("文档真的被改了（含新条目）", docAfter1.includes("周日下午整理书架"), docAfter1.slice(-60));
const round1Tools = [];
const readBeforeEdit = true;   // 由下方 seq1 判定
const seq1 = await toolSeq();
const names1 = seq1.filter(x => x !== true && x !== false);
const readFirst = names1.indexOf("edit_workspace") > names1.indexOf("read_workspace");
check("v2 纪律：edit 前先 read_workspace", readFirst, "调用序列: " + names1.join("→"));
{
  const reqDump = await page.evaluate(() => (window.__reqs || [])[0] || "");
  try{ const j = JSON.parse(reqDump); console.log("  [请求体] tools=" + (j.tools||[]).length + " 个: " + (j.tools||[]).map(t=>t.function&&t.function.name).join(",")); const sysFull = String(j.messages[0].content||"");
    console.log("  [请求体] system 总长:", sysFull.length, "| 含'还书':", sysFull.includes("还书"), "| 含[block:", sysFull.includes("[block id="));
    console.log("  [请求体] system 末 400 字:", sysFull.slice(-400).replace(/\n/g,"⏎"));
    console.log("  [请求体] messages 数:", j.messages.length, "角色:", j.messages.map(m=>m.role).join(","));
    }catch(e){ console.log("  [请求体] 解析失败", reqDump.slice(0,120)); }
}

/* 审阅模式：把模型的提案应用掉（真实用户会点"应用修改"，E2E 模拟之） */
await page.evaluate(() => { if(window.__activeProposal && window.__activeProposal()) window.__confirmProposalFn()("applied"); });
await page.waitForTimeout(800);

console.log("\n【第 2 轮】用户手动编辑（账本归因：你）");
await page.evaluate(() => { const e = window.__alongsideBN._editor; e.setTextCursorPosition(e.document[e.document.length-1], "end"); e.focus(); });
await page.keyboard.type("晚上想看一部老电影。");
await page.waitForTimeout(1400);

console.log("\n【第 3 轮】用户问历史（真实模型，应查 note_history）");
const histCallsBefore = 0;
await ask("这篇笔记刚才都发生了什么改动？谁改的、改了什么，简单说说。");
const seqNow = await toolSeq();
const histCallsAfter = seqNow.filter(n => n === "note_history").length;
const lastReply = await page.evaluate(() => {
  const msgs = [...document.querySelectorAll(".b-msg.ai")].filter(m => !m.classList.contains("tools") && !m.classList.contains("b-status"));
  return msgs.length ? msgs[msgs.length-1].textContent : "";
});
check("模型调用了 note_history 查账本", histCallsAfter > histCallsBefore, "note_history 调用数: " + histCallsAfter);
check("回答基于账本事实（提到 agent 加条目与用户手动）", /周日下午整理书架|加了?一条/.test(lastReply) && /(你|自己|手动|我)看|电影|整理/.test(lastReply), lastReply.slice(0, 120));

console.log("\n【账本核对】");
const diag = await page.evaluate(async () => {
  const probe = await (await fetch("/api/note-revisions", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Alongside-Token": localStorage.getItem("alongside_bridge_token") },
    body: JSON.stringify({ note_uid: state.noteUid, origin: "system", summary: "诊断写入", content_md: "诊断" }) })).json();
  return { uid: state.noteUid, probe, booted: state.booted, revSeq: state.revisionSeq, toolExecuting: state.toolExecuting };
});
console.log("  诊断:", JSON.stringify(diag).slice(0, 220));
const posts = await page.evaluate(() => window.__revPosts || []);
console.log("  修订POST记录:", JSON.stringify(posts, null, 1).slice(0, 800));
const spies = await page.evaluate(() => window.__revSpies || []);
console.log("  writeRevision 间谍:", JSON.stringify(spies).slice(0, 400));
const revs = await page.evaluate(async u => {
  const r = await fetch("/api/note-revisions?note_uid=" + encodeURIComponent(u) + "&limit=10", { headers: { "X-Alongside-Token": localStorage.getItem("alongside_bridge_token") } });
  return (await r.json()).revisions;
}, uid);
console.log("  账本:", revs.map(x => `#${x.seq}:${x.origin}${x.tool_name ? ":" + x.tool_name : ""}`).join(" | "));
const agentRev = revs.find(x => x.origin === "agent");
check("agent 修订在账（带 edit_workspace）", !!agentRev && agentRev.tool_name === "edit_workspace");
check("user 修订在账（手动编辑合并一条）", revs.filter(x => x.origin === "user").length >= 1);
if(agentRev){
  const det = await page.evaluate(async id => {
    const r = await fetch("/api/note-revisions/get?id=" + id, { headers: { "X-Alongside-Token": localStorage.getItem("alongside_bridge_token") } });
    return await r.json();
  }, agentRev.id);
  const turnHasReq = (det.context.turn || []).some(m => (m.text || "").includes("周日下午整理书架"));
  check("回合绑定：agent 修订可回查触发请求原文", !!det.revision.turn_id && turnHasReq);
  check("快照含修改后内容", (det.revision.content_md || "").includes("周日下午整理书架"));
}
const micro = await page.evaluate(() => {
  const sys = buildSystemPrompt();
  return { noFull: !sys.includes("[block id="), hasRev: /修订 #\d+/.test(sys), fresh: /自你上次读取后有|无未读修改|尚未读取/.test(sys) };
});
check("微状态三要素（无全文/修订号/新鲜度）", micro.noFull && micro.hasRev && micro.fresh, JSON.stringify(micro));

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
await browser.close(); bridge.kill("SIGTERM");
fs.rmSync(tmp, {recursive:true, force:true});
process.exit(fail ? 1 : 0);
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
