"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto("http://localhost:8787/alongside-notes.html?pm=1", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const result = await page.evaluate(() => {
    const PM = window.__alongsidePM;
    if (window.pmView) { window.pmView.destroy(); delete window.pmView; }
    document.getElementById("pmPlace").innerHTML = "";
    // 故意构造重复ID（用户遇到的形态）
    window.pmView = PM.createPMEditor(document.getElementById("pmPlace"),
      '<p data-block-id="dup">文字A</p><p data-block-id="dup">文字B</p><p data-block-id="dup"></p><p data-block-id="dup">文字C</p>', {});
    const idsBefore = [...window.pmView.state.doc.content.content].map(n => n.attrs.blockId);
    PM.ensurePMBlockIds(window.pmView);
    const idsAfter = [...window.pmView.state.doc.content.content].map(n => n.attrs.blockId);
    const unique = new Set(idsAfter).size === idsAfter.length;
    // 重复ID场景下按ID删除第一个块：现在ID唯一，delete 精确命中
    const firstId = idsAfter[0];
    const r = PM.applyWorkspaceOps(window.pmView, [{ op: "delete", target_id: firstId }]);
    const texts = [...window.pmView.state.doc.content.content].map(n => n.textContent.trim());
    return {
      去重前ID: idsBefore,
      去重后ID: idsAfter,
      全部唯一: unique,
      按ID删除: { err: r, 剩余文本: texts, 恰好删了文字A: !texts.includes("文字A") && texts.includes("文字B") },
    };
  });
  console.log(JSON.stringify({ engine: "firefox", ...result, jsErrors: errors }, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
