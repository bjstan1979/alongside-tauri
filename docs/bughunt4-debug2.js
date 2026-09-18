"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  const logs = [];
  page.on("console", m => logs.push(m.text().slice(0,110)));
  page.on("pageerror", e => logs.push("ERR:" + e.message.slice(0,110)));
  // 阶段1：保存基线
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  await page.evaluate(() => { setEditorHTML('<p class="h">冲突测试</p><p>版本A。</p>'); return toolSaveNote("冲突测试", true); });
  await page.waitForTimeout(1200);
  // 阶段2：直接改库 + 改本地
  await page.evaluate(async () => {
    const r2 = await fetch(BRIDGE_URL + "/api/notes", { method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({ session: state.session, title: "冲突测试", content_md: "数据库版本B。", content_html: '<p class="note-title">冲突测试</p><p>数据库版本B。</p>' }) });
    setEditorHTML('<p class="h">冲突测试</p><p>本地草稿版本A后续修改。</p>');
  });
  // 阶段3：刷新前挂钩探针
  await page.evaluate(() => {
    const orig = restoreWorkspaceForSession;
    window._restoreProbe = [];
    // 包装函数不可行（const），改为轮询 _conflictPending
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(4500);
  const r = await page.evaluate(() => ({
    conflictPending: !!state._conflictPending,
    local: (localStorage.getItem("alongside.note")||"").includes("本地草稿版本A后续修改"),
    msgs: [...document.querySelectorAll(".b-msg")].map(m => m.textContent.slice(0,40)).slice(-5),
  }));
  console.log(JSON.stringify({ logs: logs.slice(-4), ...r }, null, 2));
  await browser.close();
})();
