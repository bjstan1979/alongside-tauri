"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  const logs = [];
  page.on("console", m => logs.push(m.type() + ": " + m.text().slice(0, 150)));
  page.on("pageerror", e => logs.push("PAGEERROR: " + e.message.slice(0, 150)));
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(3500);
  const state = await page.evaluate(() => ({
    pmView: !!window.pmView,
    pmHost: !!document.getElementById("pmHost"),
    editorDisplay: document.getElementById("editor")?.style.display,
    editorContent: document.getElementById("editor").innerHTML.slice(0, 80),
  }));
  console.log(JSON.stringify({ state, logs: logs.slice(-5) }, null, 2));
  await browser.close();
})();
