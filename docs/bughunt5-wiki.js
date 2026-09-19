"use strict";
const { firefox } = require("playwright");
const __tb = require("./_tb");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await __tb(page);   // 令牌注入
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const r = await page.evaluate(async () => {
    const out = {};
    // 建目标笔记 B
    setEditorHTML('<p class="note-title">读书会成员名单</p><p>心心然、老肖。</p>');
    await toolSaveNote("读书会成员名单", true);
    // 建源笔记 A 带 wikilink
    setEditorHTML('<p class="note-title">读书会筹备</p><p>参考 [[读书会成员名单]] 里的分工。</p>');
    await toolSaveNote("读书会筹备", true);
    await new Promise(res => setTimeout(res, 800));
    // 1) 渲染层：wikilink span 存在
    out.wikilink渲染 = !!window.pmView.dom.querySelector(".wikilink");
    out.wiki文本 = window.pmView.dom.querySelector(".wikilink")?.textContent;
    // 2) 反链面板（当前是 读书会筹备，无反链；先切到 B 看反链）
    await toolLoadNote("读书会成员名单");
    await new Promise(res => setTimeout(res, 1000));
    out.反链面板 = document.getElementById("backlinks").textContent;
    out.反链指向B的笔记 = document.getElementById("backlinks").textContent.includes("读书会筹备");
    // 3) 点击反链项 → 跳回 A
    const blItem = document.querySelector("#backlinks .bl-item");
    if(blItem) blItem.click();
    await new Promise(res => setTimeout(res, 1500));
    out.点击反链后标题 = window.__alongsidePM.getTitleText(window.pmView);
    return out;
  });
  console.log(JSON.stringify(r, null, 2));
  // 点击正文里的 wikilink 跳转到 B
  const r2 = await page.evaluate(async () => {
    // 当前应是 读书会筹备（A），点击其正文里的 wikilink
    const wl = window.pmView.dom.querySelector(".wikilink");
    if(!wl) return { 正文wikilink: false };
    wl.click();
    await new Promise(res => setTimeout(res, 1500));
    return { 正文wikilink: true, 点击后标题: window.__alongsidePM.getTitleText(window.pmView) };
  });
  console.log(JSON.stringify(r2, null, 2));
  await browser.close();
  // 清理
  const b2 = await browser.constructor ? null : null;
  const { firefox: f2 } = require("playwright");
  const b3 = await f2.launch(); const p3 = await (await b3.newContext()).newPage();
  await p3.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await p3.waitForTimeout(1500);
  await p3.evaluate(async () => {
    for(const title of ["读书会成员名单","读书会筹备"]){
      const r = await fetch(BRIDGE_URL + "/api/notes/get", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ title }) });
      const { note } = await r.json().catch(()=>({}));
      if(note && note.title === title && (note.content_md||"").length < 100)
        await fetch(BRIDGE_URL + "/api/notes/delete", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ id: note.id }) });
    }
  }).catch(()=>{});
  await b3.close();
})();
