"use strict";
/* regression-2026-09.js — 2026-09 修复项综合回归（完全隔离：自带临时桥接实例 + 临时数据库）
   用法：node docs/regression-2026-09.js
   架构：在系统临时目录复制桥接与页面资产，随机端口起独立桥接（全新库 + 自动生成令牌），
   全部测试打在隔离实例上，结束后销毁进程与目录——对真实 8787 服务与数据库零接触。
   覆盖：
   T1 token 门禁：无令牌 401、带令牌 200
   T1d 笔记删除链路（HTTP 层）：删除成功、404、兼容路由、跨用户隔离
   T2 esc/escT 引号转义（XSS 修复）
   T3 表格 \| 转义往返 + 无尾竖线导入 + 孤立 | 行保留
   T4 blockquote 多段落往返不压扁
   T5 fetchHistory 协议重组：残缺工具回合被丢弃
   T6 loadNote 不再静默换 SEED
   T7 HH:MM 结尾正文不被时间戳剥离截断
   T8 真实模型（读 env 配置，见 _tb.js 头注释；未配置则跳过）：流式 + <think> 跨 chunk 剥离 */
const { firefox } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const __tb = require("./_tb");
const ROOT = path.join(__dirname, "..");
let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if(ok){ pass++; console.log("  ✓ " + name); }
  else { fail++; console.log("  ✗ " + name + (extra ? " —— " + extra : "")); }
};
const waitPort = async (port, tries = 50) => {
  for(let i = 0; i < tries; i++){
    const ok = await fetch("http://localhost:" + port + "/alongside-notes.html").then(r => r.ok).catch(() => false);
    if(ok) return true;
    await new Promise(r => setTimeout(r, 150));
  }
  return false;
};
(async () => {
  /* ---- 隔离桥接：临时目录 + 随机端口 + 全新库 ---- */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-regtest-"));
  for(const f of ["alongside-antigravity.js", 'alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js',"alongside-core.js",'alongside-pages.js','alongside-page-links.js','alongside-links-store.js', "alongside-bookshelves.js", "alongside-bridge.js",  "alongside-notes.html","alongside-host.js","alongside-host.css", "alongside-pm.js", "alongside-md.js", "alongside-pm.css"])
    fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
  /* BN 构建产物字体等资源 */
  fs.cpSync(path.join(ROOT, "bn-assets"), path.join(tmp, "bn-assets"), { recursive: true });
  /* vendored 本地依赖（mermaid） */
  fs.cpSync(path.join(ROOT, "vendor"), path.join(tmp, "vendor"), { recursive: true });
  let port = 8900 + Math.floor(Math.random() * 90);
  let child = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { cwd: tmp, stdio: "ignore" });
  let BASE = "http://localhost:" + port + "/alongside-notes.html";
  if(!await waitPort(port)){ console.error("隔离桥接启动失败"); process.exit(2); }
  /* token 文件与 HTTP 就绪不同步（偶发 ENOENT）：就绪后轮询等待 */
  let TOKEN = "";
  for(let i = 0; i < 50; i++){
    try{ TOKEN = fs.readFileSync(path.join(tmp, ".alongside-token"), "utf8").trim(); if(TOKEN) break; }catch(e){}
    await new Promise(r => setTimeout(r, 100));
  }
  if(!TOKEN){ console.error("令牌文件未生成"); process.exit(2); }
  /* 防残留实例串台：waitPort 可能探到历史测试中断遗留的僵尸桥接（曾占满本端口池，
     令牌不匹配 → 全程 401）。用 TOKEN 实探一次 API，401/异常说明活着的不是本实例，换端口重启 */
  for(let attempt = 0; attempt < 3; attempt++){
    const probe = await fetch("http://localhost:" + port + "/api/notes?limit=1", { headers: { "X-Alongside-Token": TOKEN } }).catch(() => null);
    if(probe && probe.ok) break;
    console.log("[实例自检] " + (probe ? "HTTP " + probe.status : "网络失败") + "——疑似残留旧实例，换端口重启");
    try{ child.kill("SIGKILL"); }catch(e){}
    port = 8900 + Math.floor(Math.random() * 90);
    child = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { cwd: tmp, stdio: "ignore" });
    BASE = "http://localhost:" + port + "/alongside-notes.html";
    if(!await waitPort(port)){ console.error("隔离桥接重启失败"); process.exit(2); }
    TOKEN = "";
    for(let i = 0; i < 50; i++){
      try{ TOKEN = fs.readFileSync(path.join(tmp, ".alongside-token"), "utf8").trim(); if(TOKEN) break; }catch(e){}
      await new Promise(r => setTimeout(r, 100));
    }
    if(!TOKEN){ console.error("令牌文件未生成"); process.exit(2); }
  }
  console.log("[隔离桥接] 端口 " + port + "，令牌 " + TOKEN.slice(0, 8) + "…，目录 " + tmp);

  const browser = await firefox.launch({ headless: true });

  /* ---- T1a 无令牌 ---- */
  {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    const noTok = await p.evaluate(async () => (await fetch("/api/session")).status);
    check("T1a 无令牌 fetch /api/session → 401", noTok === 401, "实际 " + noTok);
    await ctx.close();
  }

  const page = await (await browser.newContext()).newPage();
  await __tb(page, TOKEN);
  let cfg = null;
  try{ cfg = __tb.modelCfg(); await __tb.applyCfg(page); }catch(e){ console.log("  ⚠ 真实模型配置缺失，T8 跳过"); }
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.pmView, null, { timeout: 15000 });
  await page.waitForTimeout(600);

  const authed = await page.evaluate(() => !!window.pmView && !document.getElementById("tokModal"));
  check("T1b 注入令牌后编辑器启动且无登录框", authed);
  const apiStatus = await page.evaluate(async () => (await apiFetch("/api/session")).status);
  check("T1c apiFetch 带令牌 → 200", apiStatus === 200, "实际 " + apiStatus);

  /* ---- T1d 笔记删除链路（纯 HTTP，隔离库） ---- */
  {
    const api = (p, opts) => fetch("http://localhost:" + port + p, opts);
    const h = { "Content-Type": "application/json", "X-Alongside-Token": TOKEN };
    const postJson = async (p, body, token) => api(p, { method: "POST", headers: token ? { ...h, "X-Alongside-Token": token } : h, body: JSON.stringify(body) });
    const mkA = await (await postJson("/api/notes", { title: "删除回归A", content_md: "bodyA" })).json();
    const mkB = await (await postJson("/api/notes", { title: "删除回归B", content_md: "bodyB" })).json();
    const mkC = await (await postJson("/api/notes", { title: "删除回归C-跨用户", content_md: "bodyC" })).json();
    check("T1d-0 前置：创建笔记返回 uid+version", !!(mkA.note_uid && mkA.version === 1), JSON.stringify(mkA));
    const del = await (await api("/api/notes", { method: "DELETE", headers: h, body: JSON.stringify({ note_uid: mkA.note_uid }) })).json();
    check("T1d-1 DELETE /api/notes 删除成功（曾经整链 500）", del.ok === true, JSON.stringify(del));
    const gone = await postJson("/api/notes/get", { note_uid: mkA.note_uid });
    check("T1d-2 删除后查询 → 404", gone.status === 404, "实际 " + gone.status);
    const del404 = await api("/api/notes", { method: "DELETE", headers: h, body: JSON.stringify({ note_uid: "n-20990101-000000-00000000" }) });
    check("T1d-3 删除不存在的笔记 → 404（非 500）", del404.status === 404, "实际 " + del404.status);
    const delCompat = await (await postJson("/api/notes/delete", { note_uid: mkB.note_uid })).json();
    check("T1d-4 兼容路由 POST /api/notes/delete 可用", delCompat.ok === true, JSON.stringify(delCompat));
    const sub = await (await postJson("/api/users", { name: "regdel" })).json();
    const delForeign = await api("/api/notes", { method: "DELETE", headers: { ...h, "X-Alongside-Token": sub.token }, body: JSON.stringify({ note_uid: mkC.note_uid }) });
    check("T1d-5 子用户令牌不能删 owner 笔记 → 404", delForeign.status === 404, "实际 " + delForeign.status);
    const stillThere = await postJson("/api/notes/get", { note_uid: mkC.note_uid });
    check("T1d-6 越权删除未生效，笔记仍在", stillThere.status === 200, "实际 " + stillThere.status);
  }

  /* ---- T1e 本地 vendored mermaid 可用（本地优先：无 CDN 依赖） ---- */
  {
    const mm = await page.evaluate(() => ({
      obj: typeof window.mermaid === "object" && window.mermaid !== null,
      init: typeof (window.mermaid || {}).initialize === "function",
      render: typeof (window.mermaid || {}).render === "function",
    }));
    check("T1e 页面加载后 window.mermaid 就绪（本地 vendor，initialize/render 可用）", mm.obj && mm.init && mm.render, JSON.stringify(mm));
  }

  /* ---- T2 转义 ---- */
  {
    const r = await page.evaluate(() => ({
      esc: esc('x" onmouseover="alert(1)'),
      escT: escT("a'b\"c"),
    }));
    check("T2a esc 转义双引号", r.esc === "x&quot; onmouseover=&quot;alert(1)", r.esc);
    check("T2b escT 转义单/双引号", r.escT === "a&#39;b&quot;c", r.escT);
  }

  /* ---- T3 表格往返 ---- */
  {
    const r = await page.evaluate(async () => {
      const out = {};
      const d = document.createElement("div");
      d.innerHTML = mdToNoteHTMLSafe("| A | B\\|C |\n| --- | --- |\n| 1 | 2");
      out.importHeads = [...d.querySelectorAll("th")].map(x => x.textContent);
      out.lastCell = d.querySelector("td:last-child")?.textContent;
      const d2 = document.createElement("div");
      d2.innerHTML = mdToNoteHTMLSafe("| 孤行没有表格");
      out.lonelyKept = d2.textContent.includes("| 孤行没有表格");
      await window.__alongsidePM.applyWorkspaceOps(window.pmView, [{ op: "replace_all", markdown: "| H1 | H2 |\n| --- | --- |\n| 含\\|竖线 | 尾 |" }]);
      const md = window.__alongsidePM.docToMarkdown(window.pmView.state.doc);
      out.exportEscape = md.includes("\\|");
      await window.__alongsidePM.applyWorkspaceOps(window.pmView, [{ op: "replace_all", markdown: md }]);
      await new Promise(r => setTimeout(r, 150));   /* BN 块操作异步：等 DOM 提交 */
      const d3 = document.createElement("div");
      d3.innerHTML = workspaceHTML();
      out.reimportCell = [...d3.querySelectorAll("th,td")].map(x => x.textContent);
      return out;
    });
    check("T3a 转义竖线导入为字面 |", r.importHeads.join(",") === "A,B|C", JSON.stringify(r.importHeads));
    check("T3b 无尾竖线行最后一格保留", r.lastCell === "2", String(r.lastCell));
    check("T3c 孤立 | 行保留", r.lonelyKept);
    check("T3d 导出含 \\| 转义", r.exportEscape);
    check("T3e 往返内容保真（含|竖线 还原为字面）", r.reimportCell.join(",") === "H1,H2,含|竖线,尾", JSON.stringify(r.reimportCell));
  }

  /* ---- T4 blockquote 多段落 ---- */
  {
    const n = await page.evaluate(async () => {
      setEditorHTML("<blockquote><p>第一段</p><p>第二段</p></blockquote>");
      await new Promise(r => setTimeout(r, 400));   /* BN 替换异步落地 */
      const html = workspaceHTML();
      const md = window.__alongsidePM.docToMarkdown();
      setEditorHTML("<p></p>");
      /* BN 内核语义：引用内多段合并为一个 quote 块（行内 <br> 分行，md 往返 > 行不丢文本） */
      const bq = (html.match(/<blockquote[^>]*>[\s\S]*?<\/blockquote>/) || [""])[0];
      return { twoLines: bq.includes("第一段") && bq.includes("第二段"), mdKept: (md.match(/> /g) || []).length >= 2 };
    });
    check("T4 blockquote 两段往返不丢文本（BN 单块语义）", n.twoLines && n.mdKept, JSON.stringify(n));
  }

  /* ---- T5 fetchHistory 协议重组（隔离库，无残留顾虑） ---- */
  {
    const S = "regtest-" + Date.now();
    const post = async (body) => page.evaluate(async ({ body, token }) => {
      const r = await fetch(BRIDGE_URL + "/api/messages", { method: "POST", headers: { "Content-Type": "application/json", "X-Alongside-Token": token }, body: JSON.stringify(body) });
      return r.status;
    }, { body, token: TOKEN });
    await post({ session: S, role: "assistant", text: "", tool_calls: [{ id: "callX", type: "function", function: { name: "search_notes", arguments: "{}" } }] });
    await post({ session: S, role: "user", text: "用户插队消息" });
    await post({ session: S, role: "assistant", text: "正常回复", meta: { kind: "request" } });
    const seq = await page.evaluate(async (s) => {
      const hist = await fetchHistory(8, s);
      return hist.map(m => m.role + (m.tool_calls ? "(tool_calls)" : ""));
    }, S);
    check("T5 残缺回合被丢弃、序列合法（无悬空 tool_calls）", seq.join(",") === "user,assistant", JSON.stringify(seq));
  }

  /* ---- T6 loadNote 不吞存档 ---- */
  {
    await page.evaluate(() => {
      window.removeEventListener("beforeunload", flushBeforeUnload); // 防止当前新版在 reload 前又补回 v2 信封
      localStorage.removeItem("alongside.current_note.v2"); // 模拟真正的旧版：只有 HTML，没有身份信封
      localStorage.setItem("alongside.note", "<p>纯文本存档标记XYZQ</p>");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    /* BN 内核：PM shell 同步可用，但文档挂载在 React effect 里完成——等 BN ready 再读 */
    await page.waitForFunction(() => window.__alongsideBN && window.__alongsideBN.ready(), null, { timeout: 15000 });
    const kept = await page.evaluate(() => window.pmView.state.doc.textContent.includes("纯文本存档标记XYZQ"));
    check("T6 存档内容保留（不被静默换成 SEED）", kept);
  }

  /* ---- T7 HH:MM 截尾 ---- */
  {
    const ok = await page.evaluate(() => {
      const m = el("div", "b-msg ai", "会议定在 15:45");
      m.appendChild(el("div", "b-time", timeStr()));
      const full = m.cloneNode(true);
      full.querySelectorAll(".b-time").forEach(t => t.remove());
      return full.textContent.trim() === "会议定在 15:45";
    });
    check("T7 正文恰以 HH:MM 结尾不被截", ok);
  }

  /* ---- T8 真实模型流式 + think 剥离；T9 真 provider 工具切换链路 ----
     P2-10 配额解耦：429/限流/额度类失败记 SKIP，不计失败、不中断 npm test 的 && 链——
     真实用例保留日常档，配额耗尽自动降级为跳过；回放 mock 无法验证真实模型行为，
     故选择诚实跳过而非回放。ALONGSIDE_STRICT_REAL=1（手动验收档）时跳过也判失败。
     T8 通过后 T9 失败仍先按真回归报；若失败详情呈配额特征（聊天区 429/限流文案）再兜底跳过。 */
  const strictReal = process.env.ALONGSIDE_STRICT_REAL === "1";
  const isQuotaError = s => /429|限流|太频繁|rate.?limit|too many requests|quota|额度/i.test(String(s));
  let realSkipped = 0;
  const quotaSkip = name => {
    realSkipped++;
    if(strictReal) check(name, false, "模型配额不可用（ALONGSIDE_STRICT_REAL=1：跳过也判失败）");
    else console.log("  ⚠ " + name + " —— 跳过（模型配额不可用，未计入失败）");
  };
  if(cfg){
    try{
      const r = await page.evaluate(() => new Promise((resolve) => {
        const m = addStreamingMsg();
        let leaked = false;
        callRealAPI("用一句话问我一个好奇的问题（今天心情怎么样这类，与笔记无关，不要调用任何工具）。", null, t => {
          if(t.includes("<think")) leaked = true;
          m.textContent = t;
        }).then(rep => { m.remove(); resolve({ body: rep.body, leaked }); })
          .catch(e => resolve({ err: String(e && e.message || e).slice(0, 120) }));
      }));
      if(r.err){
        if(isQuotaError(r.err)) quotaSkip("T8 真实模型流式（" + cfg.model + "）");
        else check("T8 真实模型流式（" + cfg.model + "）", false, r.err);
      } else {
        check("T8a 流式回复无 <think> 泄漏", !r.leaked && !r.body.includes("<think"), r.body.slice(0, 60));
        check("T8b 回复非空", r.body && r.body.length > 4, JSON.stringify(r.body || "").slice(0, 60));
      }
      if(!r.err || !isQuotaError(r.err)){
        const marker = "真实链路-" + Date.now();
        const e2e = await page.evaluate(async marker => {
          if(!state.bookshelfUid){
            const session='t9-'+Date.now();
            const created=await (await apiFetch('/api/notes',{method:'POST',body:JSON.stringify({title:'T9书架基线',session,content_md:'# T9书架基线'})})).json();
            await commitWorkspace({...created,session:created.session,title:'T9书架基线',content_md:'# T9书架基线'},mdToNoteHTMLSafe('# T9书架基线'));
            await toolSaveNote(null,true);
          }
          const beforeUid = state.noteUid;
          const beforeShelf = state.bookshelfUid;
          state.generating = false;
          state.activeTurn = newId("turn"); state.activeRequest = newId("req");
          await aiRespond("请新开一篇标题为“" + marker + "”的空白笔记；必须实际调用 new_note 工具完成。", null);
          for(let attempt=0;attempt<2&&__alongsidePM.getTitleText(pmView)!==marker;attempt++){
            state.generating = false; state.activeTurn = newId("turn"); state.activeRequest = newId("req");
            await aiRespond("请现在调用 new_note，标题必须是“" + marker + "”；不要只口头确认。", null);
          }
          const title = __alongsidePM.getTitleText(pmView), uid = state.noteUid;
          const res = await apiFetch("/api/notes/get", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({note_uid:uid})});
          const data = await res.json().catch(() => ({}));
          return {beforeUid,beforeShelf,title,uid,storedUid:data.note?.note_uid,storedShelf:data.note?.bookshelf_uid,storedTitle:data.note?.title,thread:(document.querySelector('#bThread')?.innerText||'').slice(-700),prompt:buildSystemPrompt()};
        }, marker);
        const t9cond = e2e.uid !== e2e.beforeUid && e2e.beforeShelf && e2e.storedShelf === e2e.beforeShelf && e2e.title === marker && e2e.storedTitle === marker && e2e.storedUid === e2e.uid && e2e.prompt.includes(e2e.uid) && e2e.prompt.includes(marker);
        if(t9cond) check("T9 真模型 new_note 后屏幕/提示/数据库 UID 与书架角色一致", true);
        else{
          const threadText = await page.evaluate(() => { try{ return (document.querySelector("#bThread") || {}).textContent || ""; }catch(e){ return ""; } });
          if(isQuotaError(threadText)) quotaSkip("T9 真模型 new_note 后屏幕/提示/数据库 UID 与书架角色一致");
          else check("T9 真模型 new_note 后屏幕/提示/数据库 UID 与书架角色一致", false, JSON.stringify({beforeUid:e2e.beforeUid,beforeShelf:e2e.beforeShelf,title:e2e.title,uid:e2e.uid,storedUid:e2e.storedUid,storedShelf:e2e.storedShelf,storedTitle:e2e.storedTitle,thread:e2e.thread}).slice(0,700));
        }
      }
    }catch(e){ check("T8/T9 真实模型链路", false, String(e).slice(0, 160)); }
  }

  await browser.close();
  child.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("[隔离桥接] 已销毁");
  console.log(`\n结果: ${pass} 通过, ${fail} 失败${realSkipped ? ", " + realSkipped + " 项因模型配额跳过（未计入失败）" : ""}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("脚本失败:", e); process.exit(2); });
