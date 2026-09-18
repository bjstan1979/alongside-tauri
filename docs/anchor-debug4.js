"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const r = await page.evaluate(() => {
    const PM = window.__alongsidePM;
    const view = window.pmView;
    // 手动下锚（模拟 anchorInteract）
    view.dispatch(view.state.tr.setMeta(PM.anchorKey, { a: 2 }));
    const st1 = PM.anchorKey.getState(view.state);
    const badge1 = !!view.dom.querySelector(".anchor-badge");
    // 然后模拟 Ctrl+click 的 handleClickOn 路径：用 someProp 检查 handler 是否注册
    let called = false;
    view.someProp("handleClickOn", f => { called = typeof f === "function"; });
    return { aAfterManual: st1.a, badgeAfterManual: badge1, handleClickOnRegistered: called };
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
