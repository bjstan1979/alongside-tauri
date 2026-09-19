"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  // 阶段1：正常页面保存基线
  const ctx1 = await browser.newContext();
  const page1 = await ctx1.newPage();
  await page1.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page1.waitForTimeout(2500);
  await page1.evaluate(() => { setEditorHTML('<p class="h">冲突测试</p><p>版本A。</p>'); return toolSaveNote("冲突测试", true); });
  await page1.waitForTimeout(1200);
  const session = await page1.evaluate(() => state.session);
  await ctx1.close();   // 关闭（beacon 会落库=版本A，无所谓）
  // 阶段2：直接改库（模拟另一设备），并在"该会话"下写 localStorage（模拟本地草稿）
  const ctx2 = await browser.newContext();
  const page2 = await ctx2.newPage();
  await page2.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page2.waitForTimeout(2000);
  await page2.evaluate(async (sess) => {
    localStorage.setItem("alongside.session", sess);
    localStorage.setItem("alongside.note", '<p class="note-title">冲突测试</p><p>本地草稿版本A后续修改。</p>');
    await fetch(BRIDGE_URL + "/api/notes", { method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({ session: sess, title: "冲突测试", content_md: "数据库版本B。", content_html: '<p class="note-title">冲突测试</p><p>数据库版本B。</p>' }) });
  }, session);
  await ctx2.close();
  // 阶段3：新 context 打开（localStorage 已含本地草稿+session，库=版本B）→ 应出冲突提示
  const ctx3 = await browser.newContext();
  const page3 = await ctx3.newPage();
  await page3.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page3.waitForTimeout(4500);
  const r = await page3.evaluate(() => {
    const msgs = [...document.querySelectorAll(".b-msg")];
    const conflict = msgs.find(m => m.textContent.includes("两个不同的版本"));
    return {
      冲突提示: !!conflict,
      按钮: conflict ? [...conflict.parentElement.querySelectorAll("button")].map(b => b.textContent) : [],
      当前正文: window.pmView.state.doc.textContent.slice(0, 30),
    };
  });
  // 点"用数据库版本"
  const after = await page3.evaluate(() => {
    const conflict = [...document.querySelectorAll(".b-msg")].find(m => m.textContent.includes("两个不同的版本"));
    if(!conflict) return { 有冲突提示: false };
    const btn = [...conflict.parentElement.querySelectorAll("button")].find(b => b.textContent === "用数据库版本");
    btn.click();
    return new Promise(res => setTimeout(() => res({
      切换后正文: window.pmView.state.doc.textContent.slice(0, 30),
      localStorage更新: (localStorage.getItem("alongside.note") || "").includes("数据库版本B"),
    }), 800));
  });
  console.log(JSON.stringify({ session, ...r, ...after }, null, 2));
  await browser.close();
  // 清理测试笔记
  const b4 = await browser.constructor ? null : null;
})();
