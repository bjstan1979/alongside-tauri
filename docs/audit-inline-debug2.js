"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  page.on("pageerror", e => console.log("PAGEERR:", e.message.slice(0,120)));
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const r = await page.evaluate(() => {
    const PM = window.__alongsidePM;
    const view = window.pmView;
    setEditorHTML('<p class="h">标题</p><p>占位。</p>');
    const end = view.state.doc.content.size;
    view.dispatch(view.state.tr.insert(end, view.state.schema.text("加粗文字", [view.state.schema.marks.strong.create()])));
    const html = PM.docToHTML(view.state.doc);
    // 逐 p 测试 htmlToDoc，定位哪个 p 引发错误
    const out = {};
    const parts = html.split("\n");
    for (let i = 0; i < parts.length; i++) {
      try { PM.htmlToDoc(parts[i]); out["part" + i] = "OK"; }
      catch (e) { out["part" + i] = "FAIL:" + e.message.slice(0, 60) + " | html=" + parts[i].slice(0, 80); }
    }
    return out;
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
