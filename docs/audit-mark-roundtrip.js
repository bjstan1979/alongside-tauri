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
    const docHasMark = JSON.stringify(view.state.doc.toJSON()).includes('"strong"');
    const html = PM.docToHTML(view.state.doc);
    const htmlHasMark = html.includes("<strong>");
    const redoc = PM.htmlToDoc(html);
    const redocJSON = JSON.stringify(redoc.toJSON());
    return { docHasMark, htmlHasMark, html片段: html, 往返后还有mark: redocJSON.includes('"strong"') };
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
