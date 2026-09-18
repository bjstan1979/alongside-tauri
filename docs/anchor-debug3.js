"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  const logs = [];
  page.on("console", m => logs.push(m.text().slice(0,100)));
  page.on("pageerror", e => logs.push("ERR:" + e.message.slice(0,100)));
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  // 在页面里注入 handleClickOn 探针
  await page.evaluate(() => {
    const orig = window.__alongsidePM.anchorPlugin;
    console.log("plugin:", !!orig);
    const p = window.pmView.dom.querySelector("p");
    console.log("editable:", window.pmView.editable, "focused:", document.activeElement === window.pmView.dom);
  });
  const p = await page.locator("#pmHost .pm-editor > p").first().boundingBox();
  await page.keyboard.down("Control");
  await page.mouse.click(p.x + p.width * 0.5, p.y + p.height / 2);
  await page.keyboard.up("Control");
  await page.waitForTimeout(400);
  console.log("logs:", JSON.stringify(logs));
  await browser.close();
})();
