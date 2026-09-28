#!/usr/bin/env node
"use strict";
/* 性能基线（P2-11，docs/project-assessment-2026-09.md）：隔离桥接 + 真实 Chrome。
   种子：120 篇笔记（60 短 / 40 中 / 19 大 / 1 篇 200KB 超大）×5 次 CAS 保存 → 修订账本 ~600 行。
   度量（预热后采样，报 p50/p95/max，毫秒）：
     boot          桥接冷启动（有数据库）→ 首个 200
     list_notes    GET /api/notes?limit=200（含每篇页数子查询）
     search        GET /api/notes?q=（全库 LIKE）
     load_xl       POST /api/notes/get 超大笔记（content_json 解码）
     save_xl       POST /api/notes CAS 保存超大笔记（账本写入）
     save_medium   轮转 CAS 保存中型笔记
     history       GET /api/note-revisions?limit=200
     editor_ingest 浏览器 setEditorHTML 超大文档 → BN 就绪（打开大笔记的主导成本）
     editor_export 浏览器 docToMarkdown 超大文档（自动保存序列化成本）
   不是门禁：数字用于对照（docs/perf-baseline.md），回归感知靠对比历史基线。
   用法：node docs/benchmark-perf.js [--json <输出路径>] */
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync } = require("child_process");
const ROOT = path.join(__dirname, "..");
const DocumentCodec = require(path.join(ROOT, "alongside-core.js"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-perf-"));
for(const f of ["alongside-antigravity.js",'alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-skills.js','alongside-skill-worker.js',"alongside-core.js",'alongside-pages.js','alongside-page-links.js','alongside-links-store.js', "alongside-bookshelves.js", "alongside-bridge.js", "alongside-notes.html","alongside-host.js","alongside-host.css","alongside-pm.js","alongside-md.js","alongside-pm.css"])
  fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
fs.cpSync(path.join(ROOT, "vendor"), path.join(tmp, "vendor"), { recursive: true });
const TOKEN = "PERF_TOKEN";
fs.writeFileSync(path.join(tmp, ".alongside-token"), TOKEN + "\n", { mode: 0o600 });
let port = 22800 + Math.floor(Math.random() * 150);
const api = (p, options = {}, p2 = port) => fetch(`http://127.0.0.1:${p2}${p}`, { ...options, headers: { "X-Alongside-Token": TOKEN, ...(options.headers || {}) } });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let bridge = null;
function startBridge(){
  bridge = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { cwd: tmp, stdio: "ignore" });
}
async function waitBridge(deadlineMs){
  const t0 = Date.now();
  for(let i = 0; i < 400; i++){
    try{ const r = await api("/api/session"); if(r.ok) return Date.now() - t0; }catch(e){}
    await sleep(25);
  }
  throw new Error("桥接启动超时");
}
/* ---------- 种子 ---------- */
const paras = (n, tag) => Array.from({ length: n }, (_, i) =>
  `${tag}段落 ${i + 1}：写作是把这些零散的想法按住，直到它们愿意排成一队。这里混一些 English words 与数字 ${i * 7}，让 LIKE 扫描有现实感。`).join("\n\n");
const blocksOf = md => ({
  format: "alongside-blocknote", schema: 1,
  blocks: md.split(/\n\n/).slice(0, 400).map((t, i) => ({
    id: "b" + String(i).padStart(4, "0"), type: "paragraph", props: {},
    content: [{ type: "text", text: t.slice(0, 4000), styles: {} }], children: []
  }))
});
async function seed(){
  const jobs = [];
  for(let i = 0; i < 120; i++){
    const size = i === 0 ? { n: 400, tag: "超大" } : i < 60 ? { n: 4, tag: "短" } : i < 100 ? { n: 40, tag: "中" } : { n: 160, tag: "大" };
    jobs.push(size);
  }
  let xl = null;
  for(const [idx, s] of jobs.entries()){
    const md = paras(s.n, s.tag);
    const title = (idx === 0 ? "基准超大笔记" : `基准${s.tag}笔记${idx}`);
    const session = "perf-" + idx;
    let r = await api("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session, title, content_md: md, content_json: blocksOf(md) }) });
    const { note_uid, version } = await r.json();
    for(let k = 0; k < 4; k++){
      const md2 = md + `\n\n修订补充 ${k}：` + paras(1, "改");
      r = await api("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note_uid, session, title, content_md: md2, content_json: blocksOf(md2), expected_version: version + k }) });
      if(!r.ok) throw new Error("CAS 保存失败 " + r.status);
    }
    if(idx === 0) xl = { note_uid, session, title };
  }
  const { dbSize } = await api("/api/session").then(r => r.json()).catch(() => ({}));
  return { xl, count: jobs.length };
}
/* ---------- 采样 ---------- */
const stats = a => {
  const s = [...a].sort((x, y) => x - y);
  return { n: s.length, p50: Math.round(s[Math.floor(s.length / 2)]), p95: Math.round(s[Math.ceil(s.length * 0.95) - 1] ?? s[s.length - 1]), max: Math.round(s[s.length - 1]) };
};
const bench = async (name, fn, samples = 20) => {
  await fn();   // 预热
  const xs = [];
  for(let i = 0; i < samples; i++) xs.push(await fn());
  const st = stats(xs);
  console.log(`  ${name.padEnd(14)} p50=${String(st.p50).padStart(6)}ms  p95=${String(st.p95).padStart(6)}ms  max=${String(st.max).padStart(6)}ms  (n=${st.n})`);
  return st;
};
const timed = async fn => { const t0 = performance.now(); await fn(); return performance.now() - t0; };
(async () => {
  startBridge();
  await waitBridge();
  console.log("▸ 种子数据（120 篇 ×5 次保存）…");
  const t0 = Date.now();
  const { xl } = await seed();
  console.log(`  种子完成 ${((Date.now() - t0) / 1000).toFixed(1)}s，超大笔记 uid=${xl.note_uid}`);
  let child = bridge;

  const results = {};
  /* boot：带库冷启动（重启后测，库已满） */
  child.kill("SIGTERM"); await sleep(400);
  const t1 = Date.now(); startBridge();
  results.boot = { n: 1, p50: await waitBridge(), p95: "-", max: "-" };
  console.log(`  boot           p50=${results.boot.p50}ms（含进程 spawn + 库打开 + 迁移检查）`);

  const xlGet = await api("/api/notes/get", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note_uid: xl.note_uid }) }).then(r => r.json());
  const xlNote = xlGet.note;
  results.list_notes = await bench("list_notes", () => timed(() => api("/api/notes?limit=200").then(r => r.json())));
  results.search = await bench("search", () => timed(() => api("/api/notes?q=想法").then(r => r.json())));
  results.load_xl = await bench("load_xl", () => timed(() => api("/api/notes/get", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note_uid: xl.note_uid }) }).then(r => r.json())));
  let saveVersion = xlNote.version;
  results.save_xl = await bench("save_xl", async () => {
    saveVersion++;
    const md = xlNote.content_md + `\n\n基线采样 ${saveVersion}`;
    return timed(() => api("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note_uid: xl.note_uid, session: xl.session, title: xl.title, content_md: md, content_json: blocksOf(md), expected_version: saveVersion }) }));
  });
  const mediums = await api("/api/notes?limit=200").then(r => r.json());
  const midNotes = mediums.notes.filter(n => n.title.includes("中"));
  let mi = 0;
  results.save_medium = await bench("save_medium", async () => {
    const n = midNotes[mi++ % midNotes.length];
    const full = await api("/api/notes/get", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note_uid: n.note_uid }) }).then(r => r.json());
    const md = full.note.content_md + "\n\n采样补充";
    return timed(() => api("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note_uid: n.note_uid, session: full.note.session, title: full.note.title, content_md: md, content_json: full.note.content_json && blocksOf(md), expected_version: full.note.version }) }));
  });
  results.history = await bench("history", () => timed(() => api("/api/note-revisions?note_uid=" + xl.note_uid + "&limit=200").then(r => r.json())));

  /* 编辑器 ingest/export（真实 Chrome，超大文档） */
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await require("./_tb").hostHarness(page);
  await page.addInitScript(t => { try{ localStorage.clear(); localStorage.setItem("alongside_bridge_token", t); localStorage.setItem("alongside.mode", "quiet"); }catch(e){} }, TOKEN);
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "commit", timeout: 15000 });
  const errs = [];
  page.on("pageerror", e => errs.push(String(e.message || e)));
  try{
    await page.waitForFunction(() => !!(window.pmView && window.__alongsidePM && window.__alongsideBN && window.__alongsideBN.ready()), null, { timeout: 30000 });
  }catch(e){
    const diag = await page.evaluate(() => ({
      readyState: document.readyState, pmView: typeof window.pmView,
      bn: typeof window.__alongsideBN, tokModal: !!document.getElementById("tokModal"),
      bodyClass: document.body && document.body.className, hasHost: !!document.getElementById("pmHost"),
      snap: document.body ? document.body.innerText.slice(0, 300) : ""
    })).catch(x => ({ evalFail: String(x) }));
    console.error("浏览器诊断:", JSON.stringify(diag), "页面错误:", errs.slice(0, 5));
    throw e;
  }
  results.editor_ingest = await bench("editor_ingest", async () => page.evaluate(async md => {
    if(!setEditorHTML(mdToNoteHTMLSafe(md))) throw new Error("setEditorHTML false");
    const t0 = performance.now();
    let blocks = 0;
    for(let i = 0; i < 100; i++){
      await new Promise(r => setTimeout(r, 100));
      if(__alongsideBN.ready()){ blocks = __alongsideBN.getDocument().length; if(blocks) break; }
    }
    if(blocks < 300) throw new Error("超大文档未完整挂载，块数 " + blocks);
    return performance.now() - t0;
  }, xlNote.content_md), 8);
  results.editor_export = await bench("editor_export", () => timed(() => page.evaluate(() => __alongsidePM.docToMarkdown().length)), 8);
  await browser.close();

  const dbStat = fs.statSync(path.join(tmp, "alongside.db"));
  results.meta = {
    date: new Date().toISOString(), commit: execSync("git rev-parse --short HEAD", { cwd: ROOT }).toString().trim(),
    node: process.version, db_mb: +(dbStat.size / 1048576).toFixed(1),
    notes: 120, revisions: "≈640", xl_kb: Math.round(xlNote.content_md.length / 1024),
    cpu: (os.cpus()[0] || {}).model || "?"
  };
  console.log("\n▸ 环境：node " + results.meta.node + "，db " + results.meta.db_mb + "MB，commit " + results.meta.commit);
  console.log("  （隔离实例 + 单进程串行；不代表并发负载。解读与历史对照见 docs/perf-baseline.md）");
  if(process.argv.includes("--json")){
    const out = process.argv[process.argv.indexOf("--json") + 1];
    fs.writeFileSync(out, JSON.stringify(results, null, 2) + "\n");
    console.log("JSON → " + out);
  }
  child.kill("SIGTERM");
  process.exit(0);
})().catch(e => { console.error("FATAL:", e); try{ bridge && bridge.kill("SIGKILL"); }catch(_){} process.exit(2); });
