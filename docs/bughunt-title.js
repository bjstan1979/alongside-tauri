/* bughunt 2: title 边界（删空/Enter/多行粘贴）+ 极限删除块 + 合并进 title */
const { firefox } = require("playwright");
const __tb = require("./_tb");
const URL = "http://localhost:8787/alongside-notes.html";
const SESS = "s-bughunt-title-" + Date.now();

(async () => {
  const b = await firefox.launch({ headless: true });
  const ctx = await b.newContext();
  const pg = await ctx.newPage();
  await __tb(pg);   // 令牌注入
  pg.on("pageerror", e => console.log("PAGEERROR:", e.message));
  pg.on("console", m => { if (m.type() === "error") console.log("CONSOLE-ERR:", m.text().slice(0, 300)); });
  await pg.addInitScript(s => localStorage.setItem("alongside.session", s), SESS);
  await pg.goto(URL);
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await pg.evaluate(() => localStorage.clear());

  const info = () => pg.evaluate(() => {
    const types = []; window.pmView.state.doc.forEach(n => types.push(n.type.name));
    return {
      text: window.pmView.state.doc.textContent.slice(0, 80),
      types: types.join(","),
      title: window.__alongsidePM.getTitleText(window.pmView),
      noteName: document.querySelector("#noteName").textContent,
      saved: (localStorage.getItem("alongside.note") || "").slice(0, 120),
    };
  });

  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">标题测试</p><p>正文一</p><p>正文二</p>'));

  // --- 1. 手动删空 title ---
  await pg.click("p.note-title");
  await pg.keyboard.press("Control+a"); // select all within? PM: Ctrl+A selects whole doc!
  const allSel = await pg.evaluate(() => {
    const s = window.pmView.state.selection; return { from: s.from, to: s.to, size: window.pmView.state.doc.content.size };
  });
  console.log("Ctrl+A selection:", JSON.stringify(allSel)); // 检查 Ctrl+A 是否全文档选择
  await pg.keyboard.press("Backspace"); // 若全选，这会删光整个 doc！
  await new Promise(r => setTimeout(r, 300));
  console.log("after Ctrl+A+Backspace:", JSON.stringify(await info()));

  // 重建
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">标题测试</p><p>正文一</p><p>正文二</p>'));
  await pg.click("p.note-title");
  await pg.keyboard.press("Home");
  await pg.keyboard.press("Shift+End");
  await pg.keyboard.type("X"); // 覆盖标题
  await new Promise(r => setTimeout(r, 100));
  // 逐字退格删空 title
  for (let i = 0; i < 5; i++) { await pg.keyboard.press("Backspace"); await new Promise(r => setTimeout(r, 60)); }
  console.log("title emptied:", JSON.stringify(await info()));

  // --- 2. title 里按 Enter ---
  await pg.keyboard.type("新标题");
  await pg.keyboard.press("Enter");
  await new Promise(r => setTimeout(r, 200));
  console.log("after Enter in title:", JSON.stringify(await info()));
  // 此时光标在哪？打字测试
  await pg.keyboard.type("光标落点检查");
  console.log("typed after Enter:", JSON.stringify(await info()));

  // --- 3. title 粘贴多行 ---
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">T</p><p>正文</p>'));
  await pg.click("p.note-title");
  await pg.evaluate(() => {
    const view = window.pmView;
    const dt = new DataTransfer();
    dt.setData("text/html", "<div>行A<p>行B</p></div><p>行C</p>");
    dt.setData("text/plain", "行A\n行B\n行C");
    const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
    view.dom.dispatchEvent(ev);
  });
  await new Promise(r => setTimeout(r, 300));
  console.log("after multiline paste into title:", JSON.stringify(await info()));

  // --- 4. 第一个正文块前 Backspace（合并进 title？）---
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">T</p><p>正文一</p>'));
  await pg.click("p.pm-editor p, div.pm-editor p:not(.note-title)").catch(()=>{});
  await pg.evaluate(() => {
    // 光标放到第一个正文块开头
    const doc = window.pmView.state.doc;
    const $p = doc.resolve(2); // title nodeSize=2? 找第一个 paragraph 开头
  });
  // 用键盘：Home 后 Backspace
  await pg.evaluate(() => {
    const view = window.pmView;
    // 定位第一个非 title 块
    let pos = 0, first = null;
    view.state.doc.forEach((n, off) => { if (!first && n.type.name !== "title") first = { off, size: n.nodeSize }; });
    const start = first.off + 1;
    view.dispatch(view.state.tr.setSelection(window.__alongsidePM.TextSelection.create(view.state.doc, start)));
    view.focus();
  });
  await pg.keyboard.press("Backspace");
  await new Promise(r => setTimeout(r, 200));
  console.log("after Backspace at start of first body block:", JSON.stringify(await info()));

  // --- 5. 连续删光所有正文块，只剩 title，再 Backspace ---
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">T</p><p>甲</p><p>乙</p><p>丙</p>'));
  for (let i = 0; i < 6; i++) {
    // 光标移到文档末尾，连按 Backspace
    await pg.evaluate(() => {
      const view = window.pmView;
      view.dispatch(view.state.tr.setSelection(window.__alongsidePM.TextSelection.create(view.state.doc, view.state.doc.content.size - 1)));
      view.focus();
    });
    await pg.keyboard.press("Backspace");
    await pg.keyboard.press("Backspace");
    await pg.keyboard.press("Backspace");
    await new Promise(r => setTimeout(r, 120));
    const st = await pg.evaluate(() => {
      const types = []; window.pmView.state.doc.forEach(n => types.push(n.type.name));
      return types.join(",") + " | err? none";
    });
    console.log(`del-all round ${i}:`, st);
  }
  console.log("final doc:", JSON.stringify(await info()));

  await b.close();
})().catch(e => { console.error("FATAL:", e); process.exit(1); });
