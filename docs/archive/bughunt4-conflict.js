"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  // 第一阶段：写入一篇笔记并保存到库
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  await page.evaluate(() => {
    setEditorHTML('<p class="h">冲突测试</p><p>本地草稿版本A。</p>');
    return toolSaveNote("冲突测试", true);
  });
  await page.waitForTimeout(1200);
  // 第二阶段：直接改库（模拟另一设备更新）
  const dbUpdated = await page.evaluate(async () => {
    const r = await fetch(BRIDGE_URL + "/api/notes/get", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ session: state.session }) });
    const { note } = await r.json();
    const newHtml = '<p class="note-title">冲突测试</p><p>数据库版本B（另一设备改的）。</p>';
    const r2 = await fetch(BRIDGE_URL + "/api/notes", { method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({ session: state.session, title: "冲突测试", content_md: "数据库版本B（另一设备改的）。", content_html: newHtml }) });
    return r2.ok;
  });
  // 第三阶段：改本地草稿让它与库不同，然后刷新
  await page.evaluate(() => {
    setEditorHTML('<p class="h">冲突测试</p><p>本地草稿版本A后续修改。</p>');
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(4000);   // boot + restoreHistory + 1500ms 冲突提示
  const r = await page.evaluate(() => {
    const msgs = [...document.querySelectorAll(".b-msg")];
    const conflict = msgs.find(m => m.textContent.includes("两个不同的版本"));
    const buttons = conflict ? [...conflict.parentElement.querySelectorAll("button")].map(b => b.textContent) : [];
    return { 冲突提示出现: !!conflict, 按钮: buttons, 当前正文: window.pmView.state.doc.textContent };
  });
  // 点"用数据库版本"
  const switchResult = await page.evaluate(() => {
    const conflict = [...document.querySelectorAll(".b-msg")].find(m => m.textContent.includes("两个不同的版本"));
    const btn = [...conflict.parentElement.querySelectorAll("button")].find(b => b.textContent === "用数据库版本");
    btn.click();
    return new Promise(res => setTimeout(() => res(JSON.stringify({
      切换后正文: window.pmView.state.doc.textContent,
      localStorage: (localStorage.getItem("alongside.note") || "").includes("数据库版本B"),
    })), 800));
  });
  console.log(JSON.stringify({ dbUpdated, ...r, ...JSON.parse(switchResult) }, null, 2));
  await browser.close();
  // 清理
  const { firefox: f2 } = require("playwright");
  const b2 = await f2.launch(); const p2 = await (await b2.newContext()).newPage();
  await p2.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await p2.evaluate(async () => {
    const r = await fetch(BRIDGE_URL + "/api/notes/get", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ session: state.session }) });
    const { note } = await r.json();
    if(note) await fetch(BRIDGE_URL + "/api/notes/delete", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ id: note.id }) });
  }).catch(()=>{});
  await b2.close();
})();
