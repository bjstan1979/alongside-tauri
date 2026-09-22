/* 锚点取消回归：徽章取消（mousedown 版）全路径——纯点击/Ctrl+点击/编辑后点击/双锚独立取消/取消后重下
   用法: node docs/repro-anchor-cancel.js */
const { firefox } = require("playwright");
const __tb = require("./_tb");
const URL = "http://localhost:8787/alongside-notes.html";
const SESS = "s-repro-anc-" + Date.now();
let pass = 0, fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? "  ✓ " : "  ✗ ") + name + (ok ? "" : "  ← " + detail)); };

(async () => {
  const b = await firefox.launch({ headless: true });
  const ctx = await b.newContext();
  const pg = await ctx.newPage();
  await __tb(pg);
  pg.on("pageerror", e => console.log("PAGEERROR:", e.message));
  pg.on("console", m => { if (m.text().includes("[锚点]")) console.log("CONSOLE:", m.text().slice(0, 300)); });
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

  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">锚点取消复现</p><p>第一段落文字甲甲甲甲甲</p><p>第二段落文字乙乙乙乙乙</p>'));
  await new Promise(r => setTimeout(r, 300));

  const state = () => pg.evaluate(() => {
    const pl = window.pmView.state.plugins.find(p => p.key && p.key.includes("alongsideAnchors"));
    const st = pl ? pl.getState(window.pmView.state) : null;
    return { a: st && st.a ? st.a.pos : null, b: st && st.b ? st.b.pos : null, badges: document.querySelectorAll(".anchor-badge").length };
  });
  const badgeBox = (which) => pg.evaluate(w => {
    const el = document.querySelector('.anchor-badge[data-anchor-which="' + w + '"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  }, which);
  const ctrlClick = async (x, y) => {
    await pg.keyboard.down("Control");
    await pg.mouse.click(x, y);
    await pg.keyboard.up("Control");
    await new Promise(r => setTimeout(r, 220));
  };
  const plainClick = async (x, y) => {
    await pg.mouse.click(x, y);
    await new Promise(r => setTimeout(r, 220));
  };
  const paraPt = (i, frac) => pg.evaluate(([idx, f]) => {
    const p = window.pmView.dom.querySelectorAll("p:not(.note-title)")[idx];
    const r = p.getBoundingClientRect();
    return { x: Math.round(r.x + r.width * f), y: Math.round(r.y + r.height / 2) };
  }, [i, frac]);

  console.log("== 基础：下锚 ==");
  const p1 = await paraPt(0, 0.5);
  await ctrlClick(p1.x, p1.y);
  let s = await state();
  check("Ctrl+点击文本下锚 a", s.a != null && s.badges === 1, JSON.stringify(s));

  console.log("== 纯点击徽章取消（无 Ctrl）==");
  let bb = await badgeBox("a");
  await plainClick(bb.x, bb.y);
  s = await state();
  check("纯点击徽章 → 取消 a", s.a == null && s.badges === 0, JSON.stringify(s));

  console.log("== Ctrl+点击徽章取消（未编辑）==");
  await ctrlClick((await paraPt(0, 0.5)).x, (await paraPt(0, 0.5)).y);
  bb = await badgeBox("a");
  check("重下锚 a", bb != null, "徽章未出现");
  await ctrlClick(bb.x, bb.y);
  s = await state();
  check("Ctrl+点击徽章 → 取消 a", s.a == null && s.badges === 0, JSON.stringify(s));

  console.log("== 编辑后取消（Firefox click 缺失场景）==");
  await ctrlClick((await paraPt(0, 0.5)).x, (await paraPt(0, 0.5)).y);
  const tail = await paraPt(0, 0.92);
  await plainClick(tail.x, tail.y);
  await pg.keyboard.type("新增字");
  await new Promise(r => setTimeout(r, 300));
  s = await state();
  check("打字后锚 a 仍在（映射保位）", s.a != null && s.badges >= 1, JSON.stringify(s));
  bb = await badgeBox("a");
  await ctrlClick(bb.x, bb.y);
  s = await state();
  check("打字后 Ctrl+点击徽章 → 取消 a", s.a == null, JSON.stringify(s));

  console.log("== 编辑后纯点击徽章取消 ==");
  await ctrlClick((await paraPt(0, 0.5)).x, (await paraPt(0, 0.5)).y);
  await pg.keyboard.type("再打");
  await new Promise(r => setTimeout(r, 300));
  bb = await badgeBox("a");
  await plainClick(bb.x, bb.y);
  s = await state();
  check("打字后纯点击徽章 → 取消 a", s.a == null, JSON.stringify(s));

  console.log("== 双锚独立取消 ==");
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">双锚</p><p>甲段落一二三四五</p><p>乙段落abcdefg</p>'));
  await new Promise(r => setTimeout(r, 300));
  await ctrlClick((await paraPt(0, 0.5)).x, (await paraPt(0, 0.5)).y);
  await ctrlClick((await paraPt(1, 0.5)).x, (await paraPt(1, 0.5)).y);
  s = await state();
  check("双锚已下（a+b）", s.a != null && s.b != null && s.badges === 2, JSON.stringify(s));
  bb = await badgeBox("a");
  await plainClick(bb.x, bb.y);
  s = await state();
  check("取消锚1 保留锚2", s.a == null && s.b != null && s.badges === 1, JSON.stringify(s));
  bb = await badgeBox("b");
  await ctrlClick(bb.x, bb.y);
  s = await state();
  check("取消锚2 全清", s.a == null && s.b == null && s.badges === 0, JSON.stringify(s));

  console.log("== 同位 Ctrl+点击取消（位置级语义）==");
  await ctrlClick((await paraPt(0, 0.5)).x, (await paraPt(0, 0.5)).y);   // 剩余锚已在上一步清空，重新下锚
  s = await state();
  check("同位先下锚", s.a != null || s.b != null, JSON.stringify(s));
  await ctrlClick((await paraPt(0, 0.5)).x, (await paraPt(0, 0.5)).y);   // 同位再点 → 取消
  s = await state();
  check("同位再点 → 取消", s.a == null && s.b == null, JSON.stringify(s));

  console.log("== 取消后立即在别处下锚（守卫不过度吞 click）==");
  await ctrlClick((await paraPt(0, 0.5)).x, (await paraPt(0, 0.5)).y);   // 下锚 a
  bb = await badgeBox("a");
  check("已下锚 a 徽章在", bb != null, "无徽章");
  if (bb) {
    await ctrlClick(bb.x, bb.y);                 // Ctrl+点徽章取消
    s = await state();
    check("Ctrl+点徽章已取消", s.a == null && s.b == null, JSON.stringify(s));
    await ctrlClick((await paraPt(1, 0.5)).x, (await paraPt(1, 0.5)).y);  // 立刻异块下锚
    s = await state();
    check("取消后异块立即可下锚", s.a != null || s.b != null, JSON.stringify(s));
  }

  console.log("\\n结果: " + pass + " 通过, " + fail + " 失败");
  await b.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
