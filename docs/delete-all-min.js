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
    const ids = [...view.state.doc.content.content].map(n => n.attrs.blockId);
    const out = { ids };
    // 逐个删除，每步后记录
    for (let i = 0; i < ids.length; i++) {
      try {
        const err = PM.applyWorkspaceOps(view, [{ op: "delete", target_id: ids[i] }]);
        out["step" + i] = { err, blocks: view.state.doc.childCount };
        if (err) break;
      } catch (e) { out["step" + i] = "EXC:" + e.message; break; }
    }
    return out;
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
