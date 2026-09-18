"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  await page.evaluate(() => { setEditorHTML('<p class="h">冲突测试</p><p>版本A。</p>'); return toolSaveNote("冲突测试", true); });
  await page.waitForTimeout(1200);
  const stage2 = await page.evaluate(async () => {
    const r2 = await fetch(BRIDGE_URL + "/api/notes", { method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({ session: state.session, title: "冲突测试", content_md: "数据库版本B。", content_html: '<p class="note-title">冲突测试</p><p>数据库版本B。</p>' }) });
    // 直接调 restoreWorkspaceForSession（改库后、未改本地前本地=版本A，库=版本B → 应冲突）
    localStorage.setItem("alongside.note", '<p class="note-title">冲突测试</p><p>本地草稿版本A后续修改。</p>');
    const ok = await restoreWorkspaceForSession();
    return { 改库ok: r2.ok, restore返回: ok, pending: !!state._conflictPending,
      docAfter: window.pmView ? window.pmView.state.doc.textContent.slice(0,30) : (localStorage.getItem("alongside.note")||"").slice(0,50) };
  });
  console.log(JSON.stringify(stage2, null, 2));
  await browser.close();
})();
