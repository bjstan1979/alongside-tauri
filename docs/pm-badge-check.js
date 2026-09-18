"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(3000);
  await page.evaluate(() => {
    if (window.pmView) window.pmView.destroy();
    document.getElementById("pmHost").innerHTML = "";
    window.pmView = window.__alongsidePM.createPMEditor(document.getElementById("pmHost"),
      '<p data-block-id=x1>第一段内容</p>', {});
  });
  const p = await page.locator("#pmHost .pm-editor > p").first().boundingBox();
  await page.keyboard.down("Control");
  await page.mouse.click(p.x + 60, p.y + p.height / 2);
  await page.keyboard.up("Control");
  await page.waitForTimeout(400);
  const r = await page.evaluate(() => {
    const badges = document.querySelectorAll(".anchor-badge");
    const badge = badges[0];
    return {
      badge总数: badges.length,
      badge在pmHost内: badge ? !!badge.closest("#pmHost") : false,
      badge文本: badge ? badge.textContent : null,
      badge可见: badge ? badge.getBoundingClientRect().width > 0 : false,
    };
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
