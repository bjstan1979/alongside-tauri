#!/usr/bin/env node
/* PM 编辑器 edit_workspace 11 op 事务映射回归（真实 Firefox） */
"use strict";
const { firefox } = require("playwright");
const __tb = require("./_tb");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await __tb(page);   // 令牌注入
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto("http://localhost:8787/alongside-notes.html?pm=1", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);

  const result = await page.evaluate(() => {
    const PM = window.__alongsidePM;
    // 初始文档：三段带 blockId
    const view = PM.createPMEditor(
      document.getElementById("pmHost"),
      '<p data-block-id="a1">第一段内容</p><p data-block-id="a2">第二段内容</p><p data-block-id="a3">第三段内容</p>',
      {}
    );
    PM.ensurePMBlockIds(view);
    const blocks = () => [...view.state.doc.content.content].map(n => n.textContent.trim());
    const out = {};

    // 1 replace_text：唯一命中
    let r = PM.applyWorkspaceOps(view, [{ op: "replace_text", target_id: "a2", find_text: "第二段", text: "改过的第二段" }]);
    out.replace_text = { err: r, 文本: blocks()[1] };

    // 2 replace_text 非唯一 → 应拒绝
    r = PM.applyWorkspaceOps(view, [{ op: "replace_text", target_id: "a2", find_text: "的", text: "X" }]);
    out.replace_text非唯一拒绝 = r && r.includes("唯一命中");

    // 3 insert_after
    r = PM.applyWorkspaceOps(view, [{ op: "insert_after", target_id: "a3", markdown: "新插入的段落" }]);
    out.insert_after = { err: r, 块数: blocks().length, 末尾: blocks()[3] };

    // 4 insert_before
    r = PM.applyWorkspaceOps(view, [{ op: "insert_before", target_id: "a1", markdown: "## 插入的标题" }]);
    out.insert_before = { err: r, 首块是标题: view.state.doc.firstChild.type.name === "heading" };

    // 5 replace（单块替换，块ID继承）
    const before = view.state.doc;
    r = PM.applyWorkspaceOps(view, [{ op: "replace", target_id: "a2", markdown: "整体替换后的段落" }]);
    out.replace = { err: r, 文本: blocks().find(t => t.includes("整体替换")) };

    // 6 move_before：把最后一段移到最前
    const lastId = [...view.state.doc.content.content].at(-1).attrs.blockId;
    const firstId = view.state.doc.firstChild.attrs.blockId;
    r = PM.applyWorkspaceOps(view, [{ op: "move_before", target_id: lastId, destination_id: firstId }]);
    out.move_before = { err: r, 首块: blocks()[0] };

    // 7 delete
    r = PM.applyWorkspaceOps(view, [{ op: "delete", target_id: firstId }]);
    out.delete = { err: r, 块数: blocks().length };

    // 8 replace_range（跨块整节替换）
    const ids = [...view.state.doc.content.content].map(n => n.attrs.blockId);
    if (ids.length >= 2) {
      r = PM.applyWorkspaceOps(view, [{ op: "replace_range", target_id: ids[0], end_id: ids[1], markdown: "## 区间替换标题\n区间替换的正文" }]);
      out.replace_range = { err: r, 首块是标题: view.state.doc.firstChild.type.name === "heading", 文本: blocks().slice(0,2) };
    }

    // 9 append / prepend
    r = PM.applyWorkspaceOps(view, [{ op: "append", markdown: "追加在文末" }]);
    const after = blocks();
    out.append = { err: r, 末尾: after[after.length-1] };

    // 10 未知 op → 拒绝且工作区不变
    const beforeSnapshot = blocks().join("|");
    r = PM.applyWorkspaceOps(view, [{ op: "find_text", target_id: "a1" }]);
    out.未知op拒绝 = { rejected: !!r, 工作区不变: blocks().join("|") === beforeSnapshot };

    // 11 撤销：一步撤销整批
    const { undo } = PM;
    const beforeUndo = blocks().join("|");
    undo(view.state, view.dispatch);
    out.撤销 = { 内容变化: blocks().join("|") !== beforeUndo };

    // 12 buildBlockSnapshot 带位置
    out.blockSnapshot = PM.buildBlockSnapshot(view.state.doc).slice(0, 150);

    // 13 未知块ID → 拒绝
    r = PM.applyWorkspaceOps(view, [{ op: "delete", target_id: "不存在" }]);
    out.未知块ID拒绝 = r && r.includes("找不到目标块");

    return out;
  });

  console.log(JSON.stringify({ engine: "firefox", ...result, jsErrors: errors }, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
