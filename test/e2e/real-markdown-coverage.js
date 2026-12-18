"use strict";
/* real-markdown-coverage.js — 真实模型创建全格式笔记的渲染覆盖 E2E（手动运行，需真实 API）
   用法：ALONGSIDE_API_BASE=… ALONGSIDE_API_KEY=… ALONGSIDE_MODEL=… node docs/e2e/real-markdown-coverage.js
   场景：让真实模型（MiniMax-M3）新开一篇笔记，并把一份覆盖全部 markdown 词汇的内容
   逐字落进工作区（模拟"用户贴现成 markdown 让 AI 排版"）。随后在 BN 块级断言每种格式的
   渲染结果（块类型 + 行内样式 + 内容），并检查协议标记是否字面泄漏。
   判定基准：块级 getDocument() 是唯一权威视图（与系统提示一致）。 */
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const __tb = require("../_tb");

for(const k of ["ALONGSIDE_API_BASE", "ALONGSIDE_API_KEY", "ALONGSIDE_MODEL", "ALONGSIDE_TEST_MODEL"])
  if(process.env[k]) process.env[k] = process.env[k].trim();

const ROOT = path.join(__dirname, "..", "..");
let pass = 0, fail = 0;
const failures = [];
const check = (name, ok, extra) => {
  if(ok){ pass++; console.log("  ✓ " + name); }
  else { fail++; failures.push(name + (extra ? " —— " + String(extra).slice(0, 200) : "")); console.log("  ✗ " + name + (extra ? " —— " + String(extra).slice(0, 200) : "")); }
};

/* 逐字交给模型落库的全格式 markdown（每种格式带唯一标记文本） */
const FULL_MD = [
  "# MD 全格式测试",
  "",
  "## 二级标题",
  "",
  "普通段落，包含**粗体文字**、*斜体文字*、~~删除线文字~~、`行内代码`、[示例链接](https://example.com/md)、==荧光笔高亮==、==绿色高亮=={green}。",
  "",
  "### 三级标题",
  "",
  "- 无序列表甲",
  "- 无序列表乙",
  "  - 嵌套子项",
  "",
  "1. 有序列表一",
  "2. 有序列表二",
  "",
  "- [ ] 未完成待办",
  "- [x] 已完成待办",
  "",
  "> 这是一段引用内容。",
  "",
  "> [!tip] 提示标题",
  "> 提示内容第一行。",
  "",
  "---",
  "",
  "| 项目 | 状态 |",
  "| --- | --- |",
  "| 表格写入 | 成功 |",
  "",
  "```mermaid",
  "graph TD",
  "  A[开始] --> B[结束]",
  "```",
  "",
  "【思维导图（缩进即层级）】",
  "中心主题",
  "  分支一",
  "  分支二",
].join("\n");

(async () => {
  const cfg = __tb.modelCfg();
  if(!cfg){ console.error("缺少真实模型配置：设置 ALONGSIDE_API_BASE/ALONGSIDE_API_KEY/ALONGSIDE_MODEL"); process.exit(2); }
  console.log("[真实E2E] 模型: " + cfg.model + " @ " + (cfg.provider || cfg.base));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-mdcov-"));
  for(const f of ["alongside-bookshelves.js", "alongside-bridge.js",  "alongside-notes.html", "alongside-pm.js", "alongside-md.js", "alongside-pm.css"])
    fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
  fs.cpSync(path.join(ROOT, "bn-assets"), path.join(tmp, "bn-assets"), { recursive: true });
  fs.cpSync(path.join(ROOT, "vendor"), path.join(tmp, "vendor"), { recursive: true });
  const port = 9500 + Math.floor(Math.random() * 300);
  const child = spawn(process.execPath, [...__tb.realBridgeArgs(cfg), path.join(tmp, "alongside-bridge.js"), String(port)], { cwd: tmp, env:{...process.env,ALONGSIDE_HOST:"127.0.0.1",ALONGSIDE_DATA_DIR:tmp}, stdio: "ignore" });
  process.on("exit", () => { try{ child.kill(); }catch(e){} });
  const BASE = "http://127.0.0.1:" + port;
  for(let i = 0; i < 60; i++){
    if(await fetch(BASE + "/alongside-notes.html").then(r => r.ok).catch(() => false)) break;
    await new Promise(r => setTimeout(r, 150));
  }
  const TOKEN = fs.readFileSync(path.join(tmp, ".alongside-token"), "utf8").trim();
  const browser = await require("../_harness").launchBrowser();
  const page = await (await browser.newContext()).newPage();
  await __tb(page, TOKEN);
  await __tb.applyCfg(page);
  await page.goto(BASE + "/alongside-notes.html", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.pmView && window.__alongsideBN && window.__alongsideBN.ready(), null, { timeout: 30000 });
  await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 120000 }).catch(() => {});
  await page.waitForTimeout(1500);

  const aiCount = () => page.evaluate(() => document.querySelectorAll(".b-msg.ai").length);
  const askAndWait = async (text) => {
    for(let attempt = 0; attempt < 3; attempt++){
      await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 30000 }).catch(() => {});
      await page.fill("#bInput", text);
      await page.keyboard.press("Enter");
      try{
        await page.waitForFunction(() => { const b = document.getElementById("bInput"); return b && b.value === ""; }, null, { timeout: 10000 });
        break;
      }catch(e){ /* 被吞，重发 */ }
    }
    await page.waitForFunction(() => typeof state === "object" && state.generating === true, null, { timeout: 15000 }).catch(() => {});
    await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 180000 });
    for(let i = 0; i < 20; i++){
      const a = await page.evaluate(() => window.__alongsidePM.docToMarkdown());
      await page.waitForTimeout(400);
      const b = await page.evaluate(() => window.__alongsidePM.docToMarkdown());
      if(a === b) return;
    }
  };

  console.log("== T1 新开笔记 ==");
  await askAndWait("新开一篇笔记，标题是《MD 全格式测试》。");
  const gotTitle = (await page.evaluate(() => window.__alongsidePM.getTitleText())).replace(/[《》]/g, "");
  check("T1 笔记已创建（标题 MD 全格式测试，容错书名号）", gotTitle === "MD 全格式测试", gotTitle);

  console.log("== T2 让模型把全格式内容逐字落库 ==");
  await askAndWait("把这篇笔记的正文整体重写为下面这段内容，一字不差地保留全部格式语法：\n\n" + FULL_MD);
  await page.waitForTimeout(800);

  /* ---- 块级收集：扁平化所有块（含子块），记录类型/文本/样式 ---- */
  const scan = await page.evaluate(() => {
    const flat = [];
    const walk = (blocks, depth) => {
      for(const b of blocks || []){
        const items = Array.isArray(b.content) ? b.content.filter(x => typeof x !== "string" && (x.text || x.type === "link")) : [];
        flat.push({
          type: b.type, depth,
          text: Array.isArray(b.content) ? b.content.map(x => typeof x === "string" ? x : x.text || (Array.isArray(x.content) ? x.content.map(c => c.text || "").join("") : "")).join("") : JSON.stringify(b.content || ""),
          props: b.props || {},
          childCount: Array.isArray(b.children) ? b.children.length : 0,
          items,
        });
        walk(Array.isArray(b.children) ? b.children : [], depth + 1);
      }
    };
    walk(window.__alongsideBN.getDocument(), 0);
    const allText = flat.map(f => f.text).join("\n");
    return { flat, allText };
  });
  /* hasItem 在 Node 侧实现：page.evaluate 返回值经 JSON 序列化，函数无法存活 */
  const hasItem = (needle, pred) => {
    for(const f of scan.flat){
      for(const it of f.items){
        if((it.text || "").includes(needle) && (!pred || pred(it.styles || {}, f))) return { block: f, styles: it.styles || {} };
      }
    }
    return null;
  };
  scan.hasItem = hasItem;
  fs.writeFileSync(path.join(os.tmpdir(), "mdcov-doc.json"), JSON.stringify(scan.flat, null, 1));
  console.log("  [文档快照] 已存 /tmp/mdcov-doc.json，块数:", scan.flat.length);

  /* ---- 逐格式断言 ---- */
  console.log("\n== 逐格式渲染断言（BN 块级） ==");
  const byType = t => scan.flat.filter(f => f.type === t);
  check("F01 标题节点 = MD 全格式测试", (await page.evaluate(() => window.__alongsidePM.getTitleText())).replace(/[《》]/g, "") === "MD 全格式测试", "实际标题: " + (await page.evaluate(() => window.__alongsidePM.getTitleText())));
  const h2 = scan.flat.find(f => f.type === "heading" && f.props.level === 2 && f.text === "二级标题");
  check("F02 ## → heading(level 2)", !!h2, JSON.stringify(scan.flat.filter(f => f.type === "heading").map(f => f.props.level + ":" + f.text)));
  const h3 = scan.flat.find(f => f.type === "heading" && f.props.level === 3 && f.text === "三级标题");
  check("F03 ### → heading(level 3)", !!h3);
  const bold = scan.hasItem("粗体文字", s => s.bold);
  check("F04 **粗体** → bold 样式", !!bold);
  const italic = scan.hasItem("斜体文字", s => s.italic);
  check("F05 *斜体* → italic 样式", !!italic);
  const strike = scan.hasItem("删除线文字", s => s.strike);
  check("F06 ~~删除线~~ → strike 样式", !!strike, strike ? "" : "实际样式: " + JSON.stringify((scan.hasItem("删除线文字") || {}).styles));
  const code = scan.hasItem("行内代码", s => s.code);
  check("F07 `行内代码` → code 样式", !!code);
  const link = scan.hasItem("示例链接", s => true) || scan.flat.find(f => JSON.stringify(f.items).includes("示例链接")) ? scan.flat.flatMap(f => f.items).find(x => x.type === "link") : null;
  check("F08 [链接] → link 节点且 href 正确", !!link && link.href === "https://example.com/md" && JSON.stringify(link).includes("示例链接"), JSON.stringify(link || scan.flat.find(f => f.text.includes("普通段落"))).slice(0, 200));
  const hy = scan.hasItem("荧光笔高亮", s => s.backgroundColor === "yellow");
  check("F09 ==高亮== → 荧光黄背景", !!hy, JSON.stringify((scan.hasItem("荧光笔高亮") || {}).styles));
  const hg = scan.hasItem("绿色高亮", s => s.backgroundColor === "green");
  check("F10 ==高亮=={green} → 绿色背景", !!hg, JSON.stringify((scan.hasItem("绿色高亮") || {}).styles));
  const bullets = byType("bulletListItem");
  check("F11 无序列表 → bulletListItem ×2", bullets.filter(b => b.text === "无序列表甲" || b.text === "无序列表乙").length === 2, JSON.stringify(bullets.map(b => b.text)));
  const nested = scan.flat.find(b => b.type === "bulletListItem" && b.text === "嵌套子项" && b.depth >= 1);
  check("F12 嵌套列表 → 子层级块", !!nested, JSON.stringify(scan.flat.filter(b => b.type === "bulletListItem").map(b => b.text + ":d" + b.depth)));
  const numbered = byType("numberedListItem");
  check("F13 有序列表 → numberedListItem ×2", numbered.filter(b => b.text === "有序列表一" || b.text === "有序列表二").length === 2, JSON.stringify(numbered.map(b => b.text)));
  const todoOpen = scan.flat.find(f => f.type === "checkListItem" && f.props.checked === false && f.text === "未完成待办");
  const todoDone = scan.flat.find(f => f.type === "checkListItem" && f.props.checked === true && f.text === "已完成待办");
  check("F14 - [ ] 未完成待办 → checkListItem(未勾选)", !!todoOpen, JSON.stringify(scan.flat.filter(f => f.type === "checkListItem").map(f => f.text + ":" + f.props.checked)));
  check("F15 - [x] 已完成待办 → checkListItem(已勾选)", !!todoDone);
  const quote = scan.flat.find(f => f.type === "quote" && f.text.includes("这是一段引用内容"));
  check("F16 > 引用 → quote 块", !!quote);
  const callout = scan.flat.find(f => f.type === "quote" && f.text.includes("提示内容第一行"));
  check("F17 > [!tip] → 提示块语义（quote 含内容）", !!callout, JSON.stringify(scan.flat.filter(f => f.text.includes("提示")).map(f => f.type + ":" + f.text.slice(0, 40))));
  check("F17b [!tip] 标记不字面泄漏", !scan.allText.includes("[!tip]"), scan.allText.slice(0, 120));
  const table = scan.flat.find(f => f.type === "table");
  check("F18 表格 → table 块且单元格保真", !!table && JSON.stringify(table).includes("表格写入") && JSON.stringify(table).includes("成功"), table ? "" : "无 table 块");
  const diagram = scan.flat.find(f => f.type === "diagram");
  check("F19 ```mermaid → diagram 块", !!diagram && JSON.stringify(diagram).includes("graph TD"), diagram ? JSON.stringify(diagram).slice(0, 160) : "无 diagram 块; 全部类型: " + JSON.stringify([...new Set(scan.flat.map(f => f.type))]));
  const mindmap = scan.flat.find(f => f.type === "mindmap");
  check("F20 【思维导图】 → mindmap 块", !!mindmap && JSON.stringify(mindmap).includes("中心主题"), mindmap ? "" : "无 mindmap 块");
  const divider = scan.flat.find(f => f.type === "divider");
  check("F22 --- → divider 分割线块", !!divider, "全部类型: " + JSON.stringify([...new Set(scan.flat.map(f => f.type))]));
  check("F21 协议标记不泄漏（==、[ ]、---）", !/==|(^|\n)- \[ \]|---/.test(scan.allText), scan.allText.slice(0, 160));

  await browser.close();
  child.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("\n[隔离桥接] 已销毁");
  console.log("\n========== Markdown 全格式渲染覆盖结果 ==========");
  console.log("通过 " + pass + "，失败 " + fail);
  if(failures.length) console.log("未通过项：\n - " + failures.join("\n - "));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("脚本失败:", e); process.exit(2); });
