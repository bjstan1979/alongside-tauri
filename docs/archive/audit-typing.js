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
    // 模拟真实打字：聚焦末尾
    const end = view.state.doc.content.size;
    view.dispatch(view.state.tr.setSelection(PM.TextSelection.near(view.state.doc.resolve(end - 1))));
    view.focus();
    // 用 view.someProp typing 路径：直接 insertText
    const sel = view.state.selection;
    view.dispatch(view.state.tr.insertText("用户打的话", sel.from, sel.to));
    return { structure: [...view.state.doc.content.content].map(n => n.type.name),
      text: view.state.doc.textContent };
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
