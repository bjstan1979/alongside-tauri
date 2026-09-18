"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  const logs = [];
  page.on("console", m => logs.push(m.text().slice(0,120)));
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  await page.evaluate(() => {
    const view = window.pmView;
    view.dom.addEventListener("mousedown", e => console.log("MOUSEDOWN ctrl=" + e.ctrlKey + " button=" + e.button), true);
    view.dom.addEventListener("click", e => console.log("CLICK ctrl=" + e.ctrlKey), true);
    // 直接注入 PM 的 handleClick 事务探针
    const pmView = view;
    const origDispatch = pmView.dispatch.bind(pmView);
    pmView.dispatch = tr => { if (tr.getMeta(PM_anchorKey())) console.log("ANCHOR-META dispatched"); origDispatch(tr); };
    function PM_anchorKey(){ return window.__alongsidePM.anchorKey; }
  });
  const p = await page.locator("#pmHost .pm-editor > p").first().boundingBox();
  await page.keyboard.down("Control");
  await page.mouse.click(p.x + p.width * 0.5, p.y + p.height / 2);
  await page.keyboard.up("Control");
  await page.waitForTimeout(400);
  console.log("logs:", JSON.stringify(logs));
  await browser.close();
})();
