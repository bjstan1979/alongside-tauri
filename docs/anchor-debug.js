"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const r = await page.evaluate(() => {
    const view = window.pmView;
    const para = view.dom.querySelector("p");
    const rect = para.getBoundingClientRect();
    const midX = rect.left + rect.width * 0.5, midY = rect.top + rect.height / 2;
    const pos = view.posAtCoords({ left: midX, top: midY });
    return { midX, midY, pos, domRect: { w: rect.width, h: rect.height }, hostExists: !!document.getElementById("pmHost"), hostChildren: document.getElementById("pmHost")?.children.length };
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
