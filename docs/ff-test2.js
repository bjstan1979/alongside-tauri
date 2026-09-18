"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push("pageerror: " + e.message));
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);
  const orbVisible = await page.evaluate(() => {
    const o = document.getElementById("orb");
    return o && getComputedStyle(o).display !== "none";
  });
  if (orbVisible) await page.click("#orb");
  await page.waitForTimeout(500);

  // 模拟用户真实笔记：多段 + data-block-id（旧会话恢复形态）
  await page.evaluate(() => {
    const ed = document.getElementById("editor");
    ed.innerHTML = '<p class="h" data-block-id="bmu-1">读书会的一些事</p>' +
      '<p data-block-id="bmu-2">心心然三次没来。</p>' +
      '<p data-block-id="bmu-3">参考信息整理如下</p>';
    ensureBlockIds();
  });

  // 用户场景：光标点在第三段"参考信息整理如下"上
  const p3 = await page.locator('#editor > p[data-block-id="bmu-3"]').boundingBox();
  await page.mouse.click(p3.x + 80, p3.y + p3.height / 2);
  await page.waitForTimeout(300);

  // 点下拉按钮 → 等 1 秒（用户真实停顿） → 点菜单
  await page.click("#hDropBtn");
  await page.waitForTimeout(1000);
  const menuState = await page.evaluate(() => ({
    menuOpen: document.getElementById("hDrop").classList.contains("open"),
    cache: lastCaretBlock ? lastCaretBlock.textContent.slice(0, 14) : null,
    selNode: getSelection().anchorNode ? getSelection().anchorNode.nodeName : "null",
  }));
  await page.click('#hMenu button[data-h="h2"]');
  await page.waitForTimeout(300);
  const result = await page.evaluate(() => {
    const p = document.querySelector('#editor > p[data-block-id="bmu-3"]');
    return { paraClass: p.className, isH2: p.classList.contains("h2") };
  });

  // 版本指纹确认（用户页面是否新代码）
  const version = await page.evaluate(() => typeof cacheCaretBlock === "function" ? "新代码✓" : "旧代码✗");

  console.log(JSON.stringify({ 多段真实笔记: { 菜单状态: menuState, 应用结果: result, 页面版本: version, jsErrors: errors } }, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
