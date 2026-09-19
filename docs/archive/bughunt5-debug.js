"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const r = await page.evaluate(async () => {
    const T = "双向链接目标1789752765561";
    await toolLoadNote(T);
    await new Promise(res => setTimeout(res, 1200));
    const curTitle = (NOTE_NAME || "").replace(/ · 草$/, "");
    const curMd = window.pmView.state.doc.textContent;
    const targets = wikiTargets(curMd);
    const needle = "[[" + curTitle + "]]";
    const back = await fetch(BRIDGE_URL + "/api/notes?q=" + encodeURIComponent(needle));
    const data = await back.json();
    const inbounds = data.notes.filter(n => n.title !== curTitle && n.content_md && n.content_md.includes(needle));
    return { NOTE_NAME, curTitle, curMd前30: curMd.slice(0,30), targets, needle, 搜索数: data.notes.length,
      inbounds: inbounds.map(n=>n.title), 面板: document.getElementById("backlinks").textContent };
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
  // 清理测试数据
  const b2 = await firefox.launch(); const p2 = await (await b2.newContext()).newPage();
  await p2.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await p2.waitForTimeout(1500);
  await p2.evaluate(async () => {
    const list = await (await fetch(BRIDGE_URL + "/api/notes")).json();
    for(const n of (list.notes||[])){
      if(n.title.startsWith("双向链接")) await fetch(BRIDGE_URL + "/api/notes/delete", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ id: n.id }) });
    }
  }).catch(()=>{});
  await b2.close();
})();
