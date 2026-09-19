/* bughunt2 #1/#2/#7/#8: 撤销时间线 / setEditorHTML 与 PM history / seed+防抖一致性 / 空 markdown 容错
   用法: node docs/bughunt2-undo-deep.js */
const { firefox } = require("playwright");
const __tb = require("./_tb");
const URL = "http://localhost:8787/alongside-notes.html";
const SESS = "s-bughunt2-undo-" + Date.now();

(async () => {
  const b = await firefox.launch({ headless: true });
  const ctx = await b.newContext();
  const pg = await ctx.newPage();
  await __tb(pg);   // 令牌注入
  pg.on("pageerror", e => console.log("PAGEERROR:", e.message));
  pg.on("console", m => { if (m.type() === "error") console.log("CONSOLE-ERR:", m.text().slice(0,200)); });
  await pg.addInitScript(async s => {
    localStorage.clear();
    localStorage.setItem("alongside.session", s);
    localStorage.setItem("alongside.mode", "quiet");
  }, SESS);
  await pg.goto(URL);
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await pg.evaluate(async s => {
    await fetch("/api/session", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({action:"set", session: s}) });
  }, SESS);
  await pg.reload();
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await new Promise(r => setTimeout(r, 500));

  const docT = () => pg.evaluate(() => window.pmView.state.doc.textContent);
  const depth = () => pg.evaluate(() => {
    const st = window.pmView.state["history$"];
    if (!st) return "no-history-plugin";
    try { return st.done.eventCount; } catch(e) { return "err:" + e.message; }
  });

  // 初始文档（模拟用户已有笔记）
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">深度撤销</p><p>段落一AAAA</p><p>段落二BBBB</p><p>段落三CCCC</p>'));

  // 用户打字（2 个 history 步进）
  await pg.click("div.pm-editor p:not(.note-title)");
  await pg.keyboard.press("End");
  await pg.keyboard.type("XY");
  await pg.keyboard.type("ZW");
  await new Promise(r => setTimeout(r, 300));
  console.log("[T0] 用户打字后:", JSON.stringify(await docT()), "| undoDepth:", await depth());

  // AI edit_workspace 改 3 处（一次 tool call）
  const r1 = await pg.evaluate(async () => {
    const ids = [];
    window.pmView.state.doc.forEach((n) => { if(n.attrs?.blockId && n.type.name!=="title") ids.push(n.attrs.blockId); });
    const ops = [
      { op: "replace_text", target_id: ids[0], find_text: "AAAA", text: "甲甲甲" },
      { op: "replace_text", target_id: ids[1], find_text: "BBBB", text: "乙乙乙" },
      { op: "replace_text", target_id: ids[2], find_text: "CCCC", text: "丙丙丙" },
    ];
    return await window.executeToolCall({ function: { name: "edit_workspace", arguments: JSON.stringify({ operations: ops }) } });
  });
  console.log("[T0.5] AI改3处 ok:", r1.ok, ":", JSON.stringify(await docT()), "| undoDepth:", await depth());

  // T1: 撤销按钮（undoWorkspaceChange → setEditorHTML 全量 replaceWith）
  await pg.evaluate(() => window.undoWorkspaceChange());
  console.log("[T1] 撤销按钮后:", JSON.stringify(await docT()), "| undoDepth:", await depth());

  // T2: Ctrl+Z x4 时间线
  const tl = [];
  for (let i = 0; i < 4; i++) {
    await pg.keyboard.press("Control+z");
    await new Promise(r => setTimeout(r, 200));
    tl.push(await docT());
  }
  tl.forEach((s,i)=>console.log(`[T2 Ctrl+Z #${i+1}]`, JSON.stringify(s)));

  // T3: Ctrl+Y x3
  for (let i = 0; i < 3; i++) { await pg.keyboard.press("Control+y"); await new Promise(r => setTimeout(r, 150)); }
  console.log("[T3] 重做后:", JSON.stringify(await docT()));

  // T7: AI append → toolSaveNote(库+镜像) → 撤销按钮 → 立即刷新（不等防抖）
  await pg.evaluate(async () => {
    await window.executeToolCall({ function: { name: "edit_workspace", arguments: JSON.stringify({ operations: [{ op:"append", markdown: "AI新增尾部段" }] }) } });
  });
  const dbv = await docT();
  await pg.evaluate(() => window.toolSaveNote(null, true));
  await pg.evaluate(() => window.undoWorkspaceChange());
  const rolled = await docT();
  await pg.reload({ waitUntil: "networkidle" });
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await new Promise(r => setTimeout(r, 900));
  const after = await docT();
  console.log("[T7] AI版尾部:", JSON.stringify(dbv.slice(-12)), "| 回滚版尾部:", JSON.stringify(rolled.slice(-12)), "| 刷新恢复尾部:", JSON.stringify(after.slice(-12)));
  console.log("[T7] 恢复=回滚版?", after === rolled, "| 恢复=AI版?", after === dbv);

  // T8: 空/空白 markdown
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">空测</p><p>唯一目标段</p>'));
  const e1 = await pg.evaluate(async () => {
    let id=null; window.pmView.state.doc.forEach(n=>{ if(n.type.name==="paragraph") id=n.attrs.blockId; });
    const a = await window.executeToolCall({ function:{ name:"edit_workspace", arguments: JSON.stringify({ operations:[{ op:"replace", target_id:id, markdown:"" }] }) } });
    const d1 = window.pmView.state.doc.textContent;
    const b = await window.executeToolCall({ function:{ name:"edit_workspace", arguments: JSON.stringify({ operations:[{ op:"append", markdown:"   " }] }) } });
    return { a, d1, b, d2: window.pmView.state.doc.textContent };
  });
  console.log("[T8] replace'':", JSON.stringify(e1.a), "| doc后:", JSON.stringify(e1.d1));
  console.log("[T8] append'   ':", JSON.stringify(e1.b), "| doc后:", JSON.stringify(e1.d2));

  await b.close();
})().catch(e => { console.error("FATAL:", e); process.exit(1); });
