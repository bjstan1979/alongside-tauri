"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto("http://localhost:8787/alongside-notes.html?pm=1", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const result = await page.evaluate(() => {
    const PM = window.__alongsidePM;
    if (window.pmView) { window.pmView.destroy(); delete window.pmView; }
    document.getElementById("pmPlace").innerHTML = "";
    const view = PM.createPMEditor(document.getElementById("pmPlace"),
      '<p class="h">测试笔记</p><p>正文一段。</p>', {});
    PM.ensurePMBlockIds(view);
    const out = {};
    // 1) 通过 edit_workspace 插入表格 art 块（AI 路径：模型 markdown 不会生成 art，
    //    真实路径是旧协议的 artWrap —— PM 里 art 来自 htmlToDoc 解析现有 HTML。
    //    v1 决策：AI 新建结构化内容先用 markdown 表格 → paragraph 序列，
    //    art Node 主要承接历史数据渲染。验证 art 解析与渲染：
    const doc2 = PM.htmlToDoc('<p>前文</p><div class="art tbl" data-block-id="art1"><div class="art-tag">表格 · 并肩生成</div><table contenteditable="true"><tr><th>水果</th><th>颜色</th></tr><tr><td>苹果</td><td>红</td></tr></table></div><p>后文</p>');
    out.art解析 = doc2.childCount === 3 && doc2.content.content[1].type.name === "art";
    // 2) 图片 art 渲染
    const doc3 = PM.htmlToDoc('<div class="art img" data-block-id="img1"><div class="art-tag">图片 · 并肩生成</div><img src="/images/test.png" alt="测试图"></div>');
    out.图片解析 = doc3.firstChild.type.name === "art" && doc3.firstChild.attrs.payload.src === "/images/test.png";
    // 3) docToHTML 往返（保存链路）
    const view2 = PM.createPMEditor(document.getElementById("pmPlace"),
      '<p class="h">标题</p><p data-block-id="k1">正文</p>', {});
    const html = PM.docToHTML(view2.state.doc);
    out.往返 = { 含标题: html.includes('class="h"'), 含正文: html.includes("正文"), 含blockId: html.includes("data-block-id") };
    // 4) replace_all 清空笔记（回归上次用户场景）
    let r = PM.applyWorkspaceOps(view, [{ op: "replace_all", markdown: "" }]);
    out.清空 = { err: r, 块数: view.state.doc.childCount, 无井号: !view.state.doc.textContent.includes("#") };
    return out;
  });
  console.log(JSON.stringify({ engine: "firefox", ...result, jsErrors: errors }, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
