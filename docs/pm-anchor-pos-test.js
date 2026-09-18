"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html?pm=1", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  // 长段落，点击正中间
  await page.evaluate(() => {
    const PM = window.__alongsidePM;
    if (window.pmView) { window.pmView.destroy(); delete window.pmView; }
    document.getElementById("pmPlace").innerHTML = "";
    window.pmView = PM.createPMEditor(document.getElementById("pmPlace"),
      '<p>这是一段很长很长的内容，用来测试在行中间下锚点时徽章是否出现在点击的确切位置而不是段落末尾或下一行。</p>', {});
  });
  const p = await page.locator("#pmPlace .pm-editor > p").first().boundingBox();
  const midX = p.x + p.width * 0.5, midY = p.y + p.height / 2;
  await page.keyboard.down("Control");
  await page.mouse.click(midX, midY);
  await page.keyboard.up("Control");
  await page.waitForTimeout(300);
  const r = await page.evaluate((clickX) => {
    const badge = document.querySelector("#pmPlace .anchor-badge");
    const bRect = badge ? badge.getBoundingClientRect() : null;
    // 锚点 pos
    const st = window.__alongsidePM.anchorKey.getState(window.pmView.state);
    const $pos = window.pmView.state.doc.resolve(st.a);
    return {
      badgeX: bRect ? Math.round(bRect.left) : null,
      点击X: Math.round(clickX),
      距离: bRect ? Math.abs(bRect.left - clickX) : null,
      徽章前文本: JSON.stringify(window.pmView.state.doc.textBetween(1, st.a, "\n")),
      锚点在段内: st.a > 0 && st.a < window.pmView.state.doc.content.size,
    };
  }, midX);
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
