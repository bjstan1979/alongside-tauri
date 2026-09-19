/* bughunt2 #6+#7b: 锚点 vs AI 删除竞争 + 锚点越界容错 + toolNewNote 后 editorSeed/NOTE_NAME 一致性
   用法: node docs/bughunt2-anchor-race.js */
const { firefox } = require("playwright");
const __tb = require("./_tb");
const URL = "http://localhost:8787/alongside-notes.html";
const SESS = "s-bughunt2-anc-" + Date.now();

(async () => {
  const b = await firefox.launch({ headless: true });
  const ctx = await b.newContext();
  const pg = await ctx.newPage();
  await __tb(pg);   // 令牌注入
  pg.on("pageerror", e => console.log("PAGEERROR:", e.message));
  pg.on("console", m => { if (m.type() === "error") console.log("CONSOLE-ERR:", m.text().slice(0,160)); });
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
  await new Promise(r => setTimeout(r, 400));

  const snap = () => pg.evaluate(() => {
    const PM = window.__alongsidePM, doc = window.pmView.state.doc;
    const a = PM.anchorKey.getState(window.pmView.state);
    const blocks = [];
    doc.forEach((n, off) => { if (n.type.name !== "title") blocks.push({ id: n.attrs?.blockId, text: n.textContent.slice(0,14) }); });
    // buildSystemPrompt 里的锚点标记逻辑
    const marks = [];
    doc.forEach((n, off) => {
      if (n.type.name === "title") return;
      const s = off, e = off + n.nodeSize;
      const m = [];
      if (a.a != null && a.a >= s && a.a < e) m.push("anchor1");
      if (a.b != null && a.b >= s && a.b < e) m.push("anchor2");
      if (m.length) marks.push({ block: n.textContent.slice(0,10), m });
    });
    return { anchorA: a.a, anchorB: a.b, docSize: doc.content.size, blocks, marks };
  });

  // ---- 6. 下锚点1 → AI 删除该块 ----
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">锚点竞争</p><p>块甲TARGET</p><p>块乙KEEP</p><p>块丙TAIL</p>'));
  await new Promise(r => setTimeout(r, 200));
  // Ctrl+点击 下锚点1：直接调 anchorInteract 等价路径——用 Ctrl+click 事件
  const okAnchor = await pg.evaluate(() => {
    const pm = window.pmView.dom.querySelector("p:not(.note-title)");
    const r = pm.getBoundingClientRect();
    window.pmView.dom.dispatchEvent(new MouseEvent("mousedown", { clientX: r.x+5, clientY: r.y+5, ctrlKey: true, bubbles: true, cancelable: true }));
    window.pmView.dom.dispatchEvent(new MouseEvent("mouseup", { clientX: r.x+5, clientY: r.y+5, ctrlKey: true, bubbles: true, cancelable: true }));
    window.pmView.dom.dispatchEvent(new MouseEvent("click", { clientX: r.x+5, clientY: r.y+5, ctrlKey: true, bubbles: true, cancelable: true }));
    return window.__alongsidePM.anchorKey.getState(window.pmView.state).a;
  });
  await new Promise(r => setTimeout(r, 200));
  console.log("[A1] Ctrl+click 后锚点1 pos:", okAnchor, "| 快照标记:", JSON.stringify(await snap()));

  // AI 删除锚点所在块
  await pg.evaluate(async () => {
    let tid = null;
    window.pmView.state.doc.forEach(n => { if (n.textContent.includes("TARGET")) tid = n.attrs.blockId; });
    await window.executeToolCall({ function:{ name:"edit_workspace", arguments: JSON.stringify({ operations:[{ op:"delete", target_id: tid }] }) } });
  });
  await new Promise(r => setTimeout(r, 200));
  console.log("[A2] AI删锚点块后:", JSON.stringify(await snap()));

  // 锚点2 pos 疯狂越界 → decorations/快照容错
  await pg.evaluate(() => {
    window.pmView.dispatch(window.pmView.state.tr.setMeta("__alongsidePM.anchorKey", { a: 999999 }));
  });
  await new Promise(r => setTimeout(r, 200));
  const oob = await pg.evaluate(() => {
    // buildSystemPrompt 等价标记逻辑会不会把越界锚点标到某个块？
    const PM = window.__alongsidePM;
    const a = PM.anchorKey.getState(window.pmView.state);
    const doc = window.pmView.state.doc;
    let marked = null;
    doc.forEach((n, off) => {
      if (n.type.name === "title") return;
      if (a.a != null && a.a >= off && a.a < off + n.nodeSize) marked = n.textContent.slice(0,10);
    });
    // decoration 侧：读取渲染 DOM 中锚点 badge 数量
    const badges = window.pmView.dom.querySelectorAll(".anchor-badge").length;
    return { pos: a.a, docSize: doc.content.size, marked, badges, noThrow: true };
  });
  console.log("[A3] 锚点越界(999999):", JSON.stringify(oob));
  // 疯狂负值
  await pg.evaluate(() => {
    window.pmView.dispatch(window.pmView.state.tr.setMeta("__alongsidePM.anchorKey", { a: -5 }));
  });
  await new Promise(r => setTimeout(r, 150));
  const neg = await pg.evaluate(() => {
    const a = window.__alongsidePM.anchorKey.getState(window.pmView.state);
    const badges = window.pmView.dom.querySelectorAll(".anchor-badge").length;
    return { pos: a.a, badges };
  });
  console.log("[A4] 锚点负值(-5):", JSON.stringify(neg));
  // buildSystemPrompt 在锚点越界时不炸
  const bsp = await pg.evaluate(() => { try { return { ok: true, len: buildSystemPrompt().length, hasAnc1: buildSystemPrompt().includes("anchor1") }; } catch(e) { return { ok:false, err:e.message }; } });
  console.log("[A5] 锚点越界时 buildSystemPrompt:", JSON.stringify(bsp));

  // ---- 7b. toolNewNote 后 editorSeed / NOTE_NAME 一致性 ----
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">旧笔记标题XYZ</p><p>旧内容</p>'));
  await pg.evaluate(() => window.updateWatch());
  const before = await pg.evaluate(() => ({ NOTE_NAME, seedHead: editorSeed.slice(0, 60) }));
  await pg.evaluate(() => window.toolNewNote("bughunt2新笔记"));
  await new Promise(r => setTimeout(r, 400));
  const afterN = await pg.evaluate(() => ({
    NOTE_NAME,
    title: window.__alongsidePM.getTitleText(window.pmView),
    seedHead: editorSeed.slice(0, 60),
    docText: window.pmView.state.doc.textContent,
    undoDepth: window.pmView.state["history$"]?.done?.eventCount,
  }));
  console.log("[N1] newNote前 NOTE_NAME:", JSON.stringify(before.NOTE_NAME), "| seed:", JSON.stringify(before.seedHead));
  console.log("[N1] newNote后 NOTE_NAME:", JSON.stringify(afterN.NOTE_NAME), "| title:", JSON.stringify(afterN.title), "| seed:", JSON.stringify(afterN.seedHead), "| undoDepth:", afterN.undoDepth);
  // 旧笔记能否被 AI 找回（search_notes）
  const find = await pg.evaluate(async () => await window.executeToolCall({ function:{ name:"search_notes", arguments: JSON.stringify({ query: "XYZ" }) } }));
  console.log("[N2] search_notes 找旧笔记:", JSON.stringify(find).slice(0, 240));

  await b.close();
})().catch(e => { console.error("FATAL:", e); process.exit(1); });
