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
    const out = {};
    // XSS-5 复测：alt 属性逃逸
    setEditorHTML('<p class="h">XSS复测</p>');
    const end = view.state.doc.content.size;
    PM.pmInsertImageArt(view, end, '/images/x.png', '"><img src=x onerror=alert(1)>', '测试');
    const html = PM.docToHTML(view.state.doc);
    out.alt逃逸 = html.includes('"><img');
    out.alt已转义 = html.includes('&quot;&gt;&lt;img');
    // Bug5：删除锚点宿主块 → 锚点应清除
    setEditorHTML('<p class="h">锚点</p><p id-x>甲块内容</p><p>乙块内容</p>');
    const doc = view.state.doc;
    let jia = null;
    doc.forEach((n, off) => { if(n.textContent === '甲块内容') jia = off; });
    view.dispatch(view.state.tr.setMeta(PM.anchorKey, { a: jia + 2 }));
    const aBefore = PM.anchorKey.getState(view.state).a;
    // 找到甲块 blockId 并删除
    let jiaId = null;
    doc.forEach(n => { if(n.textContent === '甲块内容') jiaId = n.attrs.blockId; });
    const err = PM.applyWorkspaceOps(view, [{ op: "delete", target_id: jiaId }]);
    const aAfter = PM.anchorKey.getState(view.state).a;
    out.锚点删除前 = aBefore; out.锚点删除后 = aAfter;
    out.宿主删除后锚点清除 = err === null && aAfter === null;
    return out;
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
