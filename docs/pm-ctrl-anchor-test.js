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
    window.pmView = PM.createPMEditor(document.getElementById("pmPlace"),
      '<p data-block-id=x1>第一段内容</p><p data-block-id=x2>第二段内容</p>', {});
    const K = PM.anchorKey;
    return {};
  });
  // 用真实鼠标 Ctrl+点击（playwright 走 Firefox 输入管线，会触发 handleClickOn）
  const p1 = await page.locator("#pmPlace .pm-editor > p").first().boundingBox();
  await page.keyboard.down("Control");
  await page.mouse.click(p1.x + 80, p1.y + p1.height / 2);
  await page.keyboard.up("Control");
  await page.waitForTimeout(300);
  const s1 = await page.evaluate(() => {
    const st = window.__alongsidePM.anchorKey.getState(window.pmView.state);
    return { a: st.a != null, b: st.b != null, badge数: document.querySelectorAll("#pmPlace .anchor-badge").length };
  });
  // Ctrl+点击第二段 → 锚点2
  const p2 = await page.locator("#pmPlace .pm-editor > p").nth(1).boundingBox();
  await page.keyboard.down("Control");
  await page.mouse.click(p2.x + 80, p2.y + p2.height / 2);
  await page.keyboard.up("Control");
  await page.waitForTimeout(300);
  const s2 = await page.evaluate(() => {
    const st = window.__alongsidePM.anchorKey.getState(window.pmView.state);
    return { a: st.a != null, b: st.b != null, badge数: document.querySelectorAll("#pmPlace .anchor-badge").length };
  });
  // Ctrl+点击锚点1段落 → 取消
  await page.keyboard.down("Control");
  await page.mouse.click(p1.x + 80, p1.y + p1.height / 2);
  await page.keyboard.up("Control");
  await page.waitForTimeout(300);
  const s3 = await page.evaluate(() => {
    const st = window.__alongsidePM.anchorKey.getState(window.pmView.state);
    return { a: st.a === null, b: st.b != null, badge数: document.querySelectorAll("#pmPlace .anchor-badge").length };
  }, result);
  console.log(JSON.stringify({ engine: "firefox", Ctrl点击下锚1: s1, Ctrl点击下锚2: s2, Ctrl点击取消: s3, jsErrors: errors }, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
