"use strict";
const { firefox } = require("playwright");
const __tb = require("./_tb");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await __tb(page);   // 令牌注入
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  // 1. 建 B（目标笔记）
  await page.evaluate(() => {
    setEditorHTML('<p class="note-title">读书会成员名单</p><p>心心然、老肖。</p>');
    return toolSaveNote("读书会成员名单", true);
  });
  await page.waitForTimeout(300);
  // 2. 建 A（引用 B），立即同步落库
  await page.evaluate(async () => {
    setEditorHTML('<p class="note-title">读书会筹备</p><p>参考 [[读书会成员名单]] 里的分工。</p>');
    await toolSaveNote("读书会筹备", true);
    await toolSaveNote(null, true);
  });
  await page.waitForTimeout(500);
  // 3. 打开 B → 反链面板应显示 A
  await page.evaluate(() => toolLoadNote("读书会成员名单"));
  await page.waitForTimeout(1500);
  const backlinks = await page.evaluate(() => ({
    面板文本: document.getElementById("backlinks").textContent,
    反链含A: document.getElementById("backlinks").textContent.includes("读书会筹备"),
  }));
  // 4. 从 B 点反链跳回 A
  await page.evaluate(() => {
    const item = document.querySelector("#backlinks .bl-item");
    if(item) item.click();
  });
  await page.waitForTimeout(1500);
  const jumpBack = await page.evaluate(() => window.__alongsidePM.getTitleText(window.pmView));
  // 5. A 的正文里点 wikilink 跳到 B
  const wikiClick = await page.evaluate(async () => {
    const wl = window.pmView.dom.querySelector(".wikilink");
    if(!wl) return { wikilink存在: false };
    wl.click();
    await new Promise(res => setTimeout(res, 1500));
    return { wikilink存在: true, 点击后标题: window.__alongsidePM.getTitleText(window.pmView) };
  });
  console.log(JSON.stringify({ backlinks, jumpBack, wikiClick }, null, 2));
  await browser.close();
})();
