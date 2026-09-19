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
    const end = view.state.doc.content.size;
    view.dispatch(view.state.tr.insert(end, view.state.schema.text("加粗文字", [view.state.schema.marks.strong.create()])));
    const html = PM.docToHTML(view.state.doc);
    // 逐步解析看 json
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    const firstP = [...tpl.content.querySelectorAll("p")].find(p => p.textContent.includes("加粗"));
    return { html, strongHTML: firstP ? firstP.innerHTML : null,
      childNodes: firstP ? [...firstP.childNodes].map(n => n.nodeType + ":" + (n.textContent||"").slice(0,10)) : [] };
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
