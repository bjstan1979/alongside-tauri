/* bughunt 1: 撤销/重做 + AI写入竞争 + lastSnapshot 死按钮 */
const { firefox } = require("playwright");
const __tb = require("./_tb");
const URL = "http://localhost:8787/alongside-notes.html";
const SESS = "s-bughunt-undo-" + Date.now();
const SEEDHTML = '<p class="note-title">撤销测试</p><p id-a>第一段AAA</p><p>第二段BBB</p>';

(async () => {
  const b = await firefox.launch({ headless: true });
  const ctx = await b.newContext();
  const pg = await ctx.newPage();
  await __tb(pg);   // 令牌注入
  pg.on("pageerror", e => console.log("PAGEERROR:", e.message));
  pg.on("console", m => { if (m.type() === "error") console.log("CONSOLE-ERR:", m.text()); });
  await pg.addInitScript(s => localStorage.setItem("alongside.session", s), SESS);
  await pg.goto(URL);
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await pg.evaluate(() => localStorage.clear());

  const docText = () => pg.evaluate(() => window.pmView.state.doc.textContent);
  const ls = () => pg.evaluate(() => localStorage.getItem("alongside.note") || "");

  // 初始化文档
  await pg.evaluate(h => window.setEditorHTML(h), SEEDHTML);
  console.log("init doc:", await docText());

  // 用户打字两步
  await pg.click("div.pm-editor p:not(.note-title)"); // 进第一段
  await pg.keyboard.press("End");
  await pg.keyboard.type("XY");
  await pg.keyboard.type("ZW");
  await new Promise(r => setTimeout(r, 300));
  console.log("after typing:", await docText());
  console.log("localStorage has ZW?", (await ls()).includes("ZW"));

  // Ctrl+Z 一次：应回退掉 ZW
  await pg.keyboard.press("Control+z");
  await new Promise(r => setTimeout(r, 200));
  const afterZ1 = await docText();
  console.log("after Ctrl+Z #1:", afterZ1, "| ls still has ZW?", (await ls()).includes("ZW"));

  // 再 Z 一次：应回退 XY
  await pg.keyboard.press("Control+z");
  await new Promise(r => setTimeout(r, 200));
  const afterZ2 = await docText();
  console.log("after Ctrl+Z #2:", afterZ2, "| ls has XY?", (await ls()).includes("XY"));

  // 重做
  await pg.keyboard.press("Control+y");
  await pg.keyboard.press("Control+y");
  await new Promise(r => setTimeout(r, 200));
  console.log("after redo x2:", await docText());

  // 连续撤销到底（10 次）
  for (let i = 0; i < 10; i++) { await pg.keyboard.press("Control+z"); await new Promise(r => setTimeout(r, 80)); }
  const drained = await docText();
  const structure = await pg.evaluate(() => {
    const types = []; window.pmView.state.doc.forEach(n => types.push(n.type.name));
    return types.join(",");
  });
  console.log("after undo-to-bottom:", JSON.stringify(drained), "| node types:", structure);

  // --- AI 写入竞争：edit_workspace append ---
  const toolRes = await pg.evaluate(async () => {
    const ops = { operations: [{ op: "append", markdown: "AI追加的一段" }] };
    return await window.executeToolCall({ function: { name: "edit_workspace", arguments: JSON.stringify(ops) } });
  });
  console.log("edit_workspace ok:", toolRes.ok, "| doc:", await docText());
  console.log("ls has AI text?", (await ls()).includes("AI追加"));

  // 用户 Ctrl+Z 撤掉 AI 修改
  await pg.keyboard.press("Control+z");
  await new Promise(r => setTimeout(r, 200));
  console.log("after user Ctrl+Z on AI write:", await docText(), "| ls has AI text?", (await ls()).includes("AI追加"));

  // 气泡"撤销修改"按钮依赖的 lastSnapshot 是否被赋值
  const snap = await pg.evaluate(() => {
    try { return { type: typeof lastSnapshot, val: typeof lastSnapshot === "undefined" ? null : lastSnapshot }; }
    catch (e) { return { type: " inaccessible", err: e.message }; }
  });
  console.log("lastSnapshot right after successful edit_workspace:", JSON.stringify(snap));
  const undoBtnRes = await pg.evaluate(() => { window.undoWorkspaceChange(); return window.document.querySelector("#toast").textContent; });
  console.log("undoWorkspaceChange() toast:", JSON.stringify(undoBtnRes));

  // set_title 也走 PM 事务，检查是否可被 Ctrl+Z
  await pg.evaluate(async () => window.executeToolCall({ function: { name: "set_title", arguments: JSON.stringify({ title: "AI改的标题" }) } }));
  await pg.keyboard.press("Control+z");
  await new Promise(r => setTimeout(r, 200));
  console.log("title after set_title + Ctrl+Z:", await pg.evaluate(() => window.__alongsidePM.getTitleText(window.pmView)));

  await b.close();
})().catch(e => { console.error("FATAL:", e); process.exit(1); });
