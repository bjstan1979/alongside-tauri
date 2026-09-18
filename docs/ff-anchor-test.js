"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);
  // 准备三段
  await page.evaluate(() => {
    const ed = document.getElementById("editor");
    ed.innerHTML = "<p>第一段：锚点1下这里</p><p>第二段：普通文字</p><p>第三段：锚点2下这里</p>";
    ensureBlockIds();
  });
  const pBox = async i => await page.locator(`#editor > p:nth-of-type(${i})`).boundingBox();

  // 1) Ctrl+点击第一段 → 锚点1
  let b = await pBox(1);
  await page.keyboard.down("Control");
  await page.mouse.click(b.x + 100, b.y + b.height/2);
  await page.keyboard.up("Control");
  await page.waitForTimeout(300);
  const s1 = await page.evaluate(() => ({
    锚点1: state.anchors[0]?.textContent || null,
    锚点2: state.anchors[1]?.textContent || null,
    caretRangeFromPoint存在: !!document.caretRangeFromPoint,
  }));

  // 2) 普通点击第二段
  b = await pBox(2);
  await page.mouse.click(b.x + 100, b.y + b.height/2);
  await page.waitForTimeout(200);

  // 3) Ctrl+点击第三段 → 应为锚点2
  b = await pBox(3);
  await page.keyboard.down("Control");
  await page.mouse.click(b.x + 100, b.y + b.height/2);
  await page.keyboard.up("Control");
  await page.waitForTimeout(300);
  const s2 = await page.evaluate(() => ({
    锚点1: state.anchors[0]?.textContent || null,
    锚点2: state.anchors[1]?.textContent || null,
    badges: [...document.querySelectorAll(".anchor-badge")].map(x => x.textContent),
  }));

  console.log(JSON.stringify({ engine: "firefox", 下锚点1后: s1, 下锚点2后: s2, jsErrors: errors }, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
