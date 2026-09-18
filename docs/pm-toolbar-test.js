"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(3000);
  const out = {};

  // 准备段落并选中文字
  await page.evaluate(() => {
    const ed = document.getElementById("editor");
    if (window.pmView) { window.pmView.destroy(); }
    document.getElementById("pmHost").innerHTML = "";
    window.pmView = window.__alongsidePM.createPMEditor(document.getElementById("pmHost"),
      '<p>这是一段需要变标题的文字</p><p>这段要加粗的重点内容</p>', {});
    window.__alongsidePM.ensurePMBlockIds(window.pmView);
  });

  // 1) 全选第一段 → 点标题下拉 → H2
  await page.locator("#pmHost .pm-editor > p").first().dblclick();
  await page.waitForTimeout(200);
  await page.waitForTimeout(200);
  await page.click("#hDropBtn");
  await page.waitForTimeout(200);
  await page.click('#hMenu button[data-h="h2"]');
  await page.waitForTimeout(300);
  out.标题H2 = await page.evaluate(() => {
    const n = window.pmView.state.doc.firstChild;
    return { type: n.type.name, level: n.attrs.level };
  });

  // 2) 选中第二段 → 加粗
  await page.locator("#pmHost .pm-editor > p").nth(1).dblclick();
  await page.waitForTimeout(200);
  await page.click('#fmtBar button[data-cmd="bold"]');
  await page.waitForTimeout(300);
  out.加粗 = await page.evaluate(() => {
    let hasBold = false;
    window.pmView.state.doc.descendants(node => {
      if (node.marks && node.marks.some(m => m.type.name === "strong")) hasBold = true;
    });
    return hasBold;
  });

  // 3) Markdown 快捷：键盘输入 "# " + 文字
  await page.click("#pmHost .pm-editor");
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("# 键盘输入的标题", { delay: 30 });
  await page.waitForTimeout(300);
  out.md快捷 = await page.evaluate(() => {
    const last = [...window.pmView.state.doc.content.content].at(-1);
    return { type: last.type.name, level: last.attrs.level, text: last.textContent };
  });

  console.log(JSON.stringify({ engine: "firefox", ...out, jsErrors: errors }, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
