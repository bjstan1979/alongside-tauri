"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const r = await page.evaluate(() => {
    const PM = window.__alongsidePM;
    const view = window.pmView;
    setEditorHTML('<p class="h">标题</p><p>占位。</p>');
    const structure1 = [...view.state.doc.content.content].map(n => n.type.name);
    const end = view.state.doc.content.size;
    view.dispatch(view.state.tr.insert(end, view.state.schema.text("加粗文字", [view.state.schema.marks.strong.create()])));
    const structure2 = [...view.state.doc.content.content].map(n => n.type.name + (n.marks && n.marks.length ? "(marks)" : ""));
    return { structure1, structure2, size: view.state.doc.content.size };
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
