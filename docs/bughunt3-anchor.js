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
    setEditorHTML('<p class="h">锚点调试</p><p>甲块内容</p><p>乙块内容</p>');
    const doc = view.state.doc;
    let jia = null;
    doc.forEach((n, off) => { if(n.textContent === '甲块内容') jia = off; });
    const anchorPos = jia + 2;
    view.dispatch(view.state.tr.setMeta(PM.anchorKey, { a: anchorPos }));
    const before = PM.anchorKey.getState(view.state).a;
    const jiaNode = doc.content.content.find(n => n.textContent === '甲块内容');
    view.dispatch(view.state.tr.delete(jia, jia + jiaNode.nodeSize));
    const after = PM.anchorKey.getState(view.state).a;
    const $after = view.state.doc.resolve(after ?? 1);
    return { jia, anchorPos, before, after, parentText: $after.parent.textContent.slice(0,10), parentOffset: $after.parentOffset };
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
