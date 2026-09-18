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
    if (window.pmView) window.pmView.destroy();
    document.getElementById("pmHost").innerHTML = "";
    // 旧格式笔记（标题是正文里第一个 .h）→ 应提升为 title 节点
    window.pmView = PM.createPMEditor(document.getElementById("pmHost"),
      '<p class="h">惊悚短文</p><p>凌晨两点十七分。</p><p>老肖没接。</p>', {});
    const out = {};
    const doc = window.pmView.state.doc;
    // 1) 首块是 title，第二块起是正文
    out.标题节点 = { 首块类型: doc.firstChild.type.name, 文本: doc.firstChild.textContent };
    out.正文首块 = doc.content.content[1].type.name;
    // 2) getTitleText
    out.取标题 = PM.getTitleText(window.pmView);
    // 3) setTitleText 加 emoji
    PM.setTitleText(window.pmView, "## 最近想到的一些事 💭");
    out.设标题带emoji = PM.getTitleText(window.pmView);
    // 4) set_title 剥 ## 容错
    PM.setTitleText(window.pmView, "## 换个新标题");
    out.剥前缀容错 = PM.getTitleText(window.pmView);
    // 5) docToHTML 往返（title → .h）
    const html = PM.docToHTML(window.pmView.state.doc);
    out.往返 = { 首行: html.split("\n")[0], 含正文: html.includes("凌晨两点十七分") };
    // 6) 无标题 HTML → 自动补 title
    const doc2 = PM.htmlToDoc("<p>只有正文</p>");
    out.无标题自动补 = doc2.firstChild.type.name === "title";
    return out;
  });
  console.log(JSON.stringify({ engine: "firefox", ...result, jsErrors: errors }, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
