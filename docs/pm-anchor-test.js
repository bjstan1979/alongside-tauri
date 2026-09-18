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
    if (window.pmView) { window.pmView.destroy(); delete window.pmView; }   // 清掉 boot 自动实例，避免双实例污染
    document.getElementById("pmPlace").innerHTML = "";
    const view = PM.createPMEditor(
      document.getElementById("pmPlace"),
      '<p data-block-id="x1">第一段内容</p><p data-block-id="x2">第二段内容</p><p data-block-id="x3">第三段内容</p>',
      {}
    );
    const anchors = () => PM.anchorKey.getState(view.state);
    const out = {};
    // 用 PM 事务 API 模拟双击（handleDoubleClickOn 需要真实事件坐标，这里直接驱动同一状态路径）
    const doc = view.state.doc;
    // 用 PM 官方 API 算段落位置（避免手工算错）
    const paraPos = i => { let pos = 0, found = null; doc.forEach((n, off) => { if (off === i) found = off; }); return found; };
    const positions = [];
    doc.forEach((n, off) => positions.push(off));
    const p1pos = positions[0], p2pos = positions[1], p3pos = positions[2];
    const size1 = doc.content.content[0].nodeSize, size3 = doc.content.content[2].nodeSize;
    // 下锚点1（第一段末尾内部）
    view.dispatch(view.state.tr.setMeta(PM.anchorKey, { a: p1pos + size1 - 1 }));
    out.锚点1 = { a: anchors().a != null };
    // 下锚点2（第三段末尾内部）
    view.dispatch(view.state.tr.setMeta(PM.anchorKey, { b: p3pos + size3 - 1 }));
    out.锚点2 = { b: anchors().b != null };
    // 关键验证：文档变化时锚点跟随映射（插入文本在锚点1之前的段落）
    view.dispatch(view.state.tr.insertText("前置新增", 1));
    out.编辑后锚点跟随 = { a: anchors().a != null, b: anchors().b != null };
    // 删除锚点1所在段落前的内容不影响
    // 取消锚点1
    view.dispatch(view.state.tr.setMeta(PM.anchorKey, { a: null }));
    out.取消后 = { a: anchors().a === null, b: anchors().b != null };
    // Decoration 是否渲染
    const badges = view.dom.querySelectorAll(".anchor-badge").length;
    out.badge渲染数 = badges;   // 此时 a=null b!=null → 应为1
    // 快照带锚点信息（供系统提示）
    const snap = PM.buildBlockSnapshot(view.state.doc);
    out.快照可用 = snap.includes("[block");
    return out;
  });
  console.log(JSON.stringify({ engine: "firefox", ...result, jsErrors: errors }, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
