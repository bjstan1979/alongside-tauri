/* 边界：编辑器未聚焦时 Ctrl+点击下锚 → 继续打字是否落在编辑器 */
const { firefox } = require("playwright");
const __tb = require("./_tb");
const URL = "http://localhost:8787/alongside-notes.html";
const SESS = "s-edge-" + Date.now();
(async () => {
  const b = await firefox.launch({ headless: true });
  const ctx = await b.newContext();
  const pg = await ctx.newPage();
  await __tb(pg);
  await pg.addInitScript(s => { localStorage.clear(); localStorage.setItem("alongside.session", s); localStorage.setItem("alongside.mode", "quiet"); }, SESS);
  await pg.goto(URL);
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await pg.evaluate(async s => { await fetch("/api/session", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({action:"set", session: s}) }); }, SESS);
  await pg.reload();
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await new Promise(r => setTimeout(r, 400));
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">聚焦边界</p><p>甲段落一二三四五</p><p>乙段落abcdefg</p>'));
  await new Promise(r => setTimeout(r, 300));
  // 1) 先点 body 让编辑器失焦
  await pg.mouse.click(30, 30);
  await new Promise(r => setTimeout(r, 200));
  const focused0 = await pg.evaluate(() => document.activeElement && !!document.activeElement.closest(".bn-root"));
  // 2) Ctrl+点击段1 下锚（preventDefault 了 mousedown，不聚焦）
  const pt = await pg.evaluate(() => {
    const p = window.pmView.dom.querySelectorAll("p:not(.note-title)")[0];
    const r = p.getBoundingClientRect();
    return { x: Math.round(r.x + r.width * 0.5), y: Math.round(r.y + r.height / 2) };
  });
  await pg.keyboard.down("Control");
  await pg.mouse.click(pt.x, pt.y);
  await pg.keyboard.up("Control");
  await new Promise(r => setTimeout(r, 250));
  const after = await pg.evaluate(() => {
    const pl = window.pmView.state.plugins.find(p => p.key && p.key.includes("alongsideAnchors"));
    const s = pl.getState(window.pmView.state);
    return { a: s.a && s.a.pos, badges: document.querySelectorAll(".anchor-badge").length, focused: !!(document.activeElement && document.activeElement.closest(".bn-root")) };
  });
  console.log("失焦态:", focused0, "| Ctrl+点击下锚后:", JSON.stringify(after));
  // 3) 直接打字
  await pg.keyboard.type("XYZ");
  await new Promise(r => setTimeout(r, 250));
  const typed = await pg.evaluate(() => {
    const p = window.pmView.dom.querySelectorAll("p:not(.note-title)")[0];
    return { text: p.textContent, a: (window.pmView.state.plugins.find(pl => pl.key.includes("alongsideAnchors")).getState(window.pmView.state).a || {}).pos };
  });
  console.log("打字后段1:", JSON.stringify(typed));
  const whole = await pg.evaluate(() => {
    const sel = window.pmView.state.selection;
    return { docText: window.pmView.state.doc.textContent, selFrom: sel.from, selEmpty: sel.empty, active: document.activeElement && document.activeElement.tagName };
  });
  console.log("全文档与选区:", JSON.stringify(whole));
  await b.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
