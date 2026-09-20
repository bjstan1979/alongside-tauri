#!/usr/bin/env node
"use strict";
/* 回归：编辑行动清单（遮罩 textarea）按 Enter 不丢块、不丢字、不污染文档 */
const { firefox } = require("playwright");
const path = require("path");
const ROOT = path.join(__dirname, "..");
let fail = 0;
const check = (name, ok, detail = "") => {
  if(ok) console.log("  ✓ " + name);
  else { fail++; console.error("  ✗ " + name + (detail ? " —— " + detail : "")); }
};
(async () => {
  const browser = await firefox.launch();
  const page = await browser.newPage();
  page.on("pageerror", e => console.log("[pageerror]", String(e).slice(0, 300)));
  await page.goto("file://" + path.join(ROOT, "alongside-notes.html"), { waitUntil:"domcontentloaded" });
  await page.waitForFunction(() => window.pmView && window.__alongsidePM);
  await page.evaluate(() => {
    setEditorHTML('<p class="note-title">复现</p><p>引子段</p>' +
      '<div class="art todo" data-block-id="t1"><div class="art-tag">行动清单 · 并肩生成</div>' +
      '<div class="todo-row"><span class="todo-box"></span><span class="todo-txt">买牛奶</span></div>' +
      '<div class="todo-row done"><span class="todo-box"></span><span class="todo-txt">交稿</span></div></div><p>结尾段</p>');
  });
  const docBlocks = () => page.evaluate(() => {
    const blocks = [];
    window.pmView.state.doc.forEach(n => blocks.push(n.type.name + (n.attrs?.kind ? ":" + n.attrs.kind : "")));
    let todo = null;
    window.pmView.state.doc.forEach(n => { if(n.type.name === "art" && n.attrs.kind === "todo") todo = n.attrs.payload?.text || ""; });
    return { blocks, todo };
  });
  await page.dblclick('.art.todo[data-block-id="t1"]', { timeout: 8000 });
  const overlay = await page.$("#todoEditOverlay");
  check("双击弹出遮罩编辑器", !!overlay);
  if(!overlay){ await browser.close(); process.exit(1); }
  check("遮罩挂在 body（PM DOM 之外）", await page.evaluate(() => !!document.body.querySelector("#todoEditOverlay") && !document.querySelector("#pmHost #todoEditOverlay, .editor #todoEditOverlay")));
  check("原文带 ☐/☑ 前缀", (await overlay.inputValue()) === "☐ 买牛奶\n☑ 交稿");
  await page.fill("#todoEditOverlay", "买牛奶\n交稿\n新条目");
  await page.keyboard.press("Enter");          // 普通 Enter = 换行，不该有任何 PM 干扰
  await page.keyboard.type("第二行", { delay: 30 });
  const mid = await docBlocks();
  check("编辑期间按 Enter 块仍在且文档无新增块", mid.blocks.join() === "title,paragraph,art:todo,paragraph" && mid.todo === "☐ 买牛奶\n☑ 交稿", JSON.stringify(mid));
  check("遮罩仍在编辑", await page.$("#todoEditOverlay") !== null);
  await page.keyboard.press("Control+Enter");  // 提交
  await page.waitForTimeout(400);
  const committed = await docBlocks();
  check("Ctrl+Enter 提交后内容完整落盘", committed.todo === "☐ 买牛奶\n☐ 交稿\n☐ 新条目\n☐ 第二行", JSON.stringify(committed));
  check("提交后遮罩关闭、块渲染 4 行", await page.$("#todoEditOverlay") === null
    && await page.evaluate(() => document.querySelectorAll('.art.todo[data-block-id="t1"] .todo-row').length) === 4);
  // Esc 取消：改动不落盘
  await page.dblclick('.art.todo[data-block-id="t1"]');
  await page.fill("#todoEditOverlay", "应被取消的修改");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  const canceled = await docBlocks();
  check("Esc 取消不落盘且遮罩关闭", canceled.todo === "☐ 买牛奶\n☐ 交稿\n☐ 新条目\n☐ 第二行" && await page.$("#todoEditOverlay") === null, JSON.stringify(canceled));
  await browser.close();
  console.log(fail ? "存在失败" : "全部通过");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("ERR", e); process.exit(1); });

