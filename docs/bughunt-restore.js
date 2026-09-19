/* bughunt 4: 数据库恢复路径 + remote-meta 撤销冲突 + 程序化写入打标 */
const { firefox } = require("playwright");
const __tb = require("./_tb");
const URL = "http://localhost:8787/alongside-notes.html";
const SESS = "s-bughunt-restore-" + Date.now();

(async () => {
  const b = await firefox.launch({ headless: true });
  const ctx = await b.newContext();
  const pg = await ctx.newPage();
  await __tb(pg);   // 令牌注入
  pg.on("pageerror", e => console.log("PAGEERROR:", e.message));
  pg.on("console", m => { if (m.type() === "error") console.log("CONSOLE-ERR:", m.text().slice(0, 200)); });
  await pg.addInitScript(s => localStorage.setItem("alongside.session", s), SESS);
  await pg.goto(URL);
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await pg.evaluate(() => localStorage.clear());

  const info = () => pg.evaluate(() => ({
    doc: window.pmView.state.doc.textContent.slice(0, 60),
    title: window.__alongsidePM.getTitleText(window.pmView),
    ls: (localStorage.getItem("alongside.note") || "").slice(0, 80),
  }));

  // ---- 1. AI set_title（remote 事务）→ Ctrl+Z 是否也能撤销 ----
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">恢复测试</p><p>正文</p>'));
  await pg.evaluate(async () => window.executeToolCall({ function: { name: "set_title", arguments: JSON.stringify({ title: "AI新标题" }) } }));
  console.log("after set_title:", JSON.stringify(await info()));
  await pg.keyboard.press("Control+z");
  await new Promise(r => setTimeout(r, 250));
  console.log("after Ctrl+Z on remote set_title:", JSON.stringify(await info()));

  // ---- 2. restoreWorkspaceForSession: 本地草稿 vs 库版本 ----
  // 先把当前内容存库
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">会话笔记</p><p>库里版本V1</p>'));
  const saved = await pg.evaluate(async () => await window.toolSaveNote(null, true));
  console.log("save to db:", saved);
  // 用户在本地改了草稿（不保存到库）
  await pg.evaluate(() => window.pmView.dispatch(window.pmView.state.tr.insertText("本地草稿修改")));
  // 模拟"库更新"：直接往库里写一个不同 title 的笔记（同 session）
  const dbRes = await pg.evaluate(async () => {
    const r = await fetch(BRIDGE_URL + "/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: state.session, title: "另一篇更新的笔记", content_md: "# 另一篇\n\n库内正文", content_html: '<p class="note-title">另一篇更新的笔记</p><p>库内正文</p>' }) });
    return r.status;
  });
  console.log("wrote other note to db:", dbRes);
  // 刷新 → restoreWorkspaceForSession 会选择哪个？
  await pg.reload();
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await new Promise(r => setTimeout(r, 800));
  console.log("after reload (local draft vs db note):", JSON.stringify(await info()));
  const restoreLog = await pg.evaluate(async () => {
    const r = await fetch(BRIDGE_URL + "/api/logs?limit=20").catch(() => null);
    return r ? (await r.json()).logs?.filter(l => l.tag === "restore").slice(-3) : "n/a";
  });
  console.log("restore logs:", JSON.stringify(restoreLog).slice(0, 300));

  // ---- 3. toolLoadNote 后不开新会话的对话历史 ----
  // 造两篇笔记，各自 session
  const mk = await pg.evaluate(async () => {
    // 笔记A: session A
    const sA = "s-nA-" + Date.now(), sB = "s-nB-" + Date.now();
    await fetch(BRIDGE_URL + "/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: sA, title: "笔记甲", content_md: "# 笔记甲\n\n甲的内容", content_html: '<p class="note-title">笔记甲</p><p>甲的内容</p>' }) });
    await fetch(BRIDGE_URL + "/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: sB, title: "笔记乙", content_md: "# 笔记乙\n\n乙的内容", content_html: '<p class="note-title">笔记乙</p><p>乙的内容</p>' }) });
    // 各自 session 加一条对话
    await fetch(BRIDGE_URL + "/api/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: sA, role: "user", text: "关于甲的问题" }) });
    await fetch(BRIDGE_URL + "/api/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: sB, role: "user", text: "关于乙的问题" }) });
    return { sA, sB };
  });
  // load 笔记乙
  const loadRes = await pg.evaluate(async (t) => await window.toolLoadNote(t), "笔记乙");
  console.log("toolLoadNote:", loadRes.slice(0, 60));
  console.log("session now:", await pg.evaluate(() => state.session), "| expected:", mk.sB);
  console.log("doc now:", JSON.stringify(await info()));

  await b.close();
})().catch(e => { console.error("FATAL:", e); process.exit(1); });
