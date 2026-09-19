"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  // 单元级：同一 session 下，本地≠库 → 调 restoreWorkspaceForSession → 应出冲突提示
  const r = await page.evaluate(async () => {
    setEditorHTML('<p class="h">冲突测试</p><p>版本A。</p>');
    await toolSaveNote("冲突测试", true);
    await fetch(BRIDGE_URL + "/api/notes", { method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({ session: state.session, title: "冲突测试", content_md: "数据库版本B。", content_html: '<p class="note-title">冲突测试</p><p>数据库版本B。</p>' }) });
    // 本地改为不同内容（模拟本机未同步的草稿）
    localStorage.setItem("alongside.note", '<p class="note-title">冲突测试</p><p>本地草稿版本A后续修改。</p>');
    const ok = await restoreWorkspaceForSession();
    const pending = !!state._conflictPending;
    // 手动触发 boot 的冲突询问逻辑（模拟 restoreHistory 完成后的分支）
    if(pending){
      const c = state._conflictPending; state._conflictPending = null;
      addAIMsg({ body: "这篇笔记有两个不同的版本（测试注入）", actions: [
        { label: "用数据库版本", onClick: () => { setEditorHTML(c.dbHtml); saveAll(); updateWatch(); } },
      ], skipLog: true });
    }
    await new Promise(res => setTimeout(res, 300));
    const conflictMsg = [...document.querySelectorAll(".b-msg")].find(m => m.textContent.includes("两个不同的版本"));
    const btn = conflictMsg ? [...conflictMsg.parentElement.querySelectorAll("button")].find(b => b.textContent === "用数据库版本") : null;
    if(btn) btn.click();
    await new Promise(res => setTimeout(res, 600));
    return {
      pending, 冲突消息出现: !!conflictMsg,
      点击切换后正文: window.pmView.state.doc.textContent.slice(0, 30),
      localStorage更新: (localStorage.getItem("alongside.note") || "").includes("数据库版本B"),
    };
  });
  console.log(JSON.stringify(r, null, 2));
  // 清理
  await page.evaluate(async () => {
    const r = await fetch(BRIDGE_URL + "/api/notes/get", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ session: state.session }) });
    const { note } = await r.json();
    if(note && note.title === "冲突测试") await fetch(BRIDGE_URL + "/api/notes/delete", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ id: note.id }) });
  }).catch(()=>{});
  await browser.close();
})();
