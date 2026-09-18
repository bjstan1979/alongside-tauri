"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const p = await page.locator("#pmHost .pm-editor > p").first().boundingBox();
  await page.keyboard.down("Control");
  await page.mouse.click(p.x + p.width * 0.5, p.y + p.height / 2);
  await page.keyboard.up("Control");
  await page.waitForTimeout(400);
  const r = await page.evaluate(() => {
    const st = window.__alongsidePM.anchorKey.getState(window.pmView.state);
    return { a: st.a, badge: !!document.querySelector("#pmHost .anchor-badge"), toast: document.getElementById("toast")?.textContent };
  });
  console.log(JSON.stringify(r));
  await browser.close();
})();
