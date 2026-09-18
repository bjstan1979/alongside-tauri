"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  const logs = [];
  page.on("console", m => logs.push(m.type() + ": " + m.text().slice(0, 200)));
  page.on("pageerror", e => logs.push("PAGEERROR: " + (e.stack || e.message).split("\n").slice(0,3).join(" | ").slice(0, 300)));
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(4000);
  console.log(JSON.stringify(logs, null, 1));
  await browser.close();
})();
