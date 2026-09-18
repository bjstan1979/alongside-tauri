"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html?pm=1", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const result = await page.evaluate(() => {
    const PM = window.__alongsidePM;
    if (window.pmView) { window.pmView.destroy(); delete window.pmView; }
    document.getElementById("pmPlace").innerHTML = "";
    window.pmView = PM.createPMEditor(document.getElementById("pmPlace"),
      '<p class="h">惊悚短文</p><p>凌晨两点十七分。</p><p>老肖没接。</p><p>对讲机又响了。</p>', {});
    PM.ensurePMBlockIds(window.pmView);
    const ids = [...window.pmView.state.doc.content.content].map(n => n.attrs.blockId);
    // 模型"删整篇"：对每个块发 delete（快照里有全部ID）
    const ops = ids.map(id => ({ op: "delete", target_id: id }));
    const r = PM.applyWorkspaceOps(window.pmView, ops);
    const remain = [...window.pmView.state.doc.content.content];
    // 镜像同步
    document.getElementById("editor").innerHTML = PM.docToHTML(window.pmView.state.doc);
    const mirrorText = document.getElementById("editor").textContent.trim();
    const pmText = window.pmView.state.doc.textContent.trim();
    return {
      删除结果: r === null ? "成功" : r,
      PM残留块数: remain.length,
      PM残留文本: pmText,
      镜像文本: mirrorText,
      PM与镜像一致: pmText === mirrorText,
      无残留: remain.every(n => !n.textContent.trim())
    };
  });
  console.log(JSON.stringify({ engine: "firefox", ...result }, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
