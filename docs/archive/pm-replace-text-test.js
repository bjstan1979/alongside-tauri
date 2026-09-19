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
    window.pmView = PM.createPMEditor(document.getElementById("pmHost"),
      '<p class="h" data-block-id="t1">最近想到的一些事</p><p data-block-id="t2">正文内容</p>', {});
    const out = {};
    // 场景1：模型从快照抄的 find_text 带 ## 前缀 → 现在应兼容
    let r = PM.applyWorkspaceOps(window.pmView, [{ op: "replace_text", target_id: "t1",
      find_text: "## 最近想到的一些事", text: "## 最近想到的一些事 💭" }]);
    const t1 = [...window.pmView.state.doc.content.content][0];
    out.快照格式兼容 = { err: r, 标题文本: t1.textContent };
    // 场景2：emoji 已存在时再次 replace_text → 错误信息带提示
    r = PM.applyWorkspaceOps(window.pmView, [{ op: "replace_text", target_id: "t1",
      find_text: "## 最近想到的一些事 💭", text: "## 最近想到的一些事 🌙" }]);
    out.命中失败提示 = r;
    // 场景3：非唯一仍拒绝
    r = PM.applyWorkspaceOps(window.pmView, [{ op: "replace_text", target_id: "t2",
      find_text: "的", text: "X" }]);
    out.非唯一拒绝 = r && r.includes("唯一命中");
    return out;
  });
  console.log(JSON.stringify({ engine: "firefox", ...result, jsErrors: errors }, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
