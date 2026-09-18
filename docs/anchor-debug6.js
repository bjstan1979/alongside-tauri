"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  const logs = [];
  page.on("console", m => logs.push(m.text().slice(0,150)));
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  await page.evaluate(() => {
    const view = window.pmView;
    // hook handleClick (非 On) 与 handleClickOn
    const orig = view.someProp("handleClickOn", f => f);
    console.log("handleClickOn fn:", typeof orig);
    // 尝试手动调用：模拟点击 pos
    const pos = view.posAtCoords({ left: 640, top: 128 });
    const node = view.state.doc.nodeAt(pos.inside >= 0 ? pos.inside : pos.pos);
    console.log("nodeAt:", pos.pos, node && node.type.name);
    // handleClickOn 直接调用一次看效果
    const nodePos = pos.inside;
    const res = orig(view, pos.pos, node, nodePos, { ctrlKey: true, preventDefault(){} }, true);
    console.log("direct call result:", res, "anchor:", window.__alongsidePM.anchorKey.getState(view.state).a);
  });
  console.log("logs:", JSON.stringify(logs, null, 1));
  await browser.close();
})();
