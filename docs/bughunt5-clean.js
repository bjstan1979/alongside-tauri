"use strict";
const { firefox } = require("playwright");
const __tb = require("./_tb");
const T = "双向链接目标" + Date.now();
const S = "双向链接源" + Date.now();
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await __tb(page);   // 令牌注入
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await __tb.waitSettled(page);   // 等 boot 恢复流程结束，避免竞态
  await page.waitForTimeout(2500);
  // 建 T
  await page.evaluate((t) => { setEditorHTML('<p class="note-title">' + t + '</p><p>目标内容。</p>'); }, T);
  await page.evaluate((t) => toolSaveNote(t, true), T);
  await page.waitForTimeout(500);
  // 建 S 引用 T
  await page.evaluate(({ s, t }) => {
    setEditorHTML('<p class="note-title">' + s + '</p><p>参考 [[' + t + ']] 的内容。</p>');
  }, { s: S, t: T });
  await page.evaluate((s) => toolSaveNote(s, true), S);
  await page.waitForTimeout(300);
  await page.evaluate(() => toolSaveNote(null, true));   // 确保落库
  await page.waitForTimeout(500);
  // 打开 T → 反链面板应显示 S
  await page.evaluate((t) => toolLoadNote(t), T);
  await page.waitForTimeout(1500);
  const backlinks = await page.evaluate((s) => ({
    当前标题: window.__alongsidePM.getTitleText(window.pmView),
    面板HTML: document.getElementById("backlinks").innerHTML.slice(0, 200),
    面板文本: document.getElementById("backlinks").textContent,
  }), S);
  // 点反链跳到 S
  await page.evaluate(() => { const i = document.querySelector("#backlinks .bl-item"); if(i) i.click(); });
  await page.waitForTimeout(1500);
  const jumpedTo = await page.evaluate(() => window.__alongsidePM.getTitleText(window.pmView));
  // 在 S 正文点 wikilink 跳到 T
  const wiki = await page.evaluate(async (t) => {
    const wl = window.pmView.dom.querySelector(".wikilink");
    if(!wl) return { wikilink存在: false };
    wl.click();
    await new Promise(res => setTimeout(res, 1500));
    return { wikilink存在: true, 点击后标题: window.__alongsidePM.getTitleText(window.pmView), 到达目标: window.__alongsidePM.getTitleText(window.pmView) === t };
  }, T);
  console.log(JSON.stringify({ 反链: backlinks, 点反链跳到: jumpedTo, 正文链接: wiki }, null, 2));
  // 清理
  await page.evaluate(async ({ s, t }) => {
    for(const title of [s, t]){
      const r = await fetch(BRIDGE_URL + "/api/notes/get", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ title }) });
      const { note } = await r.json().catch(()=>({}));
      if(note && note.title === title) await fetch(BRIDGE_URL + "/api/notes/delete", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ id: note.id }) });
    }
  }, { s: S, t: T });
  await browser.close();
})();
