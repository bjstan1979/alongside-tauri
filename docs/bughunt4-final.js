"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const r = await page.evaluate(async () => {
    await toolLoadNote('读书会成员名单');
    await new Promise(res => setTimeout(res, 1500));
    const curTitle = (NOTE_NAME || '').replace(/ · 草$/, '');
    const needle = '[[' + curTitle + ']]';
    const back = await fetch(BRIDGE_URL + '/api/notes?q=' + encodeURIComponent(needle));
    const data = await back.json();
    const inbounds = data.notes.filter(n => n.title !== curTitle && n.content_md && n.content_md.includes(needle));
    const panel = document.getElementById('backlinks');
    return { curTitle, needle, 搜索数: data.notes.length, inbounds数: inbounds.length, 面板: panel.textContent.slice(0, 40) };
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
