#!/usr/bin/env node
/* 真实 Firefox 下测试标题下拉 + Markdown 快捷转换（用户实测报障场景） */
"use strict";
const { firefox } = require("playwright");

(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push("pageerror: " + e.message));
  page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });

  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);

  // 展开气泡
  const orbVisible = await page.evaluate(() => {
    const o = document.getElementById("orb");
    return o && getComputedStyle(o).display !== "none";
  });
  if (orbVisible) await page.click("#orb");
  await page.waitForTimeout(500);

  // 写入测试段落
  await page.evaluate(() => {
    const ed = document.getElementById("editor");
    ed.innerHTML = "<p>这是要变标题的一行</p>";
    ensureBlockIds();
  });

  // —— 用户真实路径：点击段落文字（真实鼠标事件，Firefox 渲染引擎）——
  const pBox = await page.locator("#editor > p").first().boundingBox();
  await page.mouse.click(pBox.x + 100, pBox.y + pBox.height / 2);
  await page.waitForTimeout(300);

  const afterClickPara = await page.evaluate(() => ({
    selectionNode: getSelection().anchorNode ? getSelection().anchorNode.nodeName : "null",
    inEditor: getSelection().anchorNode ? editor.contains(getSelection().anchorNode) : false,
    cache: lastCaretBlock ? lastCaretBlock.textContent.slice(0, 12) : null,
  }));

  // —— 点 hDropBtn ——
  await page.click("#hDropBtn");
  await page.waitForTimeout(300);
  const afterBtn = await page.evaluate(() => ({
    menuOpen: document.getElementById("hDrop").classList.contains("open"),
    selectionNode: getSelection().anchorNode ? getSelection().anchorNode.nodeName : "null",
    inEditor: getSelection().anchorNode ? editor.contains(getSelection().anchorNode) : false,
    cache: lastCaretBlock ? lastCaretBlock.textContent.slice(0, 12) : null,
  }));

  // —— 点菜单项"二级标题" ——
  await page.click('#hMenu button[data-h="h2"]');
  await page.waitForTimeout(300);
  const afterMenu = await page.evaluate(() => {
    const p = document.querySelector("#editor > p");
    return {
      paraClass: p.className,
      isH2: p.classList.contains("h2"),
      toast: [...document.querySelectorAll(".toast")].map(t => t.textContent),
    };
  });

  // —— Markdown 快捷转换测试（Firefox 输入路径）——
  const mdResult = await page.evaluate(() => new Promise(resolve => {
    const ed = document.getElementById("editor");
    ed.innerHTML = "<p></p>";
    ensureBlockIds();
    const p = ed.querySelector("p");
    p.focus();
    const sel = getSelection();
    const range = document.createRange();
    range.selectNodeContents(p);
    range.collapse(false);
    sel.removeAllRanges(); sel.addRange(range);
    // 用 execCommand insertText 模拟真实键入（触发 input 事件，走 Firefox 输入管线）
    document.execCommand("insertText", false, "## 快捷标题测试");
    setTimeout(() => {
      resolve({ className: p.className, text: p.textContent, isH2: p.classList.contains("h2") });
    }, 200);
  }));

  console.log(JSON.stringify({
    engine: "firefox (playwright)",
    点段落: afterClickPara,
    点按钮: afterBtn,
    点菜单结果: afterMenu,
    markdown快捷: mdResult,
    jsErrors: errors,
  }, null, 2));

  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
