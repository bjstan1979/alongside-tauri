"use strict";
/* 浏览器回归 · 笔记操作工具、工具循环与上下文（7 个套件）
   用法：node test/browser/tools.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本；本域共享一个浏览器进程。
   套件 ← 原文件：
     ops-coverage          ← test/regression-ops-coverage.js
     tool-continuation     ← test/regression-tool-continuation.js
     tool-loop-smoke       ← test/smoke-tool-loop-fixes.js
     tool-auth             ← test/regression-tool-auth.js
     web-search            ← test/regression-web-search.js
     time-context          ← test/regression-time-context.js
     context               ← test/regression-context.js */
const { defineDomain } = require("../_domain");

defineDomain(module, { browser: true }, {

/* ═══ ops-coverage ════════════════════════════════════════════════ */
"ops-coverage": { origin: "regression-ops-coverage.js", run: (require, __dirname, __filename) => {
"use strict";
/* regression-ops-coverage.js — 笔记操作工具全覆盖回归（目标：用户对 agent 提出的每一个
   笔记操作需求都能成功完成）
   用法：node scripts/run-tests.cjs browser/tools:ops-coverage
   架构：与 regression-2026-09.js 相同的完全隔离实例（临时目录 + 随机端口 + 全新库），
   全部操作通过页面内真实的 executeToolCall（模型 tool_calls 的同一条管线）执行——
   参数解析、edit_workspace 11 种 op、原子回滚、错误自愈、工具回显全部走生产代码。
   覆盖：
   A. 11 种原子操作逐项成功 + 文档状态正确
   B. 结构化内容：表格（含缺分隔行容错）/清单/导图（两种词汇）/mermaid/提示块/列表/图片/行内格式
   C. 错误恢复：坏 id → 错误含块索引 → 用索引里的 id 重试成功；歧义 replace_text → 补上下文重试成功
   D. 链式真实场景：改表格、加清单、全文重排、连续多轮编辑 */
const { firefox } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const __tb = require("./_tb");
const harness = require("./_harness");
const ROOT = harness.ROOT;
let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if(ok){ pass++; console.log("  ✓ " + name); }
  else { fail++; console.log("  ✗ " + name + (extra ? " —— " + String(extra).slice(0, 300) : "")); }
};
const waitPort = async (port, tries = 50) => {
  for(let i = 0; i < tries; i++){
    const ok = await fetch("http://localhost:" + port + "/alongside-notes.html").then(r => r.ok).catch(() => false);
    if(ok) return true;
    await new Promise(r => setTimeout(r, 150));
  }
  return false;
};

(async () => {
  /* 夹具/桥接走 harness（kind:'full' 含 vendor/bn-assets 符号链接与预构建 bundle）。
     G 组前置的旧版记忆文件在 startBridge 前落盘。token 从文件读回：harness
     startBridge 传 undefined 即走文件令牌路径并返回探活 token。 */
  const tmp = harness.fixtureDir({ kind: "full", prefix: "alongside-opstest-" });
  fs.writeFileSync(path.join(tmp, "memory.md"), "旧版主用户记忆：偏好深色主题", "utf8");
  fs.writeFileSync(path.join(tmp, "memory-alice.md"), "旧版 alice 记忆：喜欢表格", "utf8");
  let child = null;
  const startBridgeAt = async () => {
    const bridge = await harness.startBridge({ cwd: tmp, token: undefined, stdio: "ignore" });
    child = bridge.child;
    return bridge;
  };
  const restartBridgeAt = async () => {
    if(child && child.exitCode === null){ const done = new Promise(r => child.once("exit", r)); child.kill("SIGKILL"); await done; }
    return startBridgeAt();
  };
  const first = await startBridgeAt();
  let port = first.port;
  let BASE = "http://localhost:" + port + "/alongside-notes.html";
  /* token 文件由桥接首启生成，harness 已读回校验过 */
  let TOKEN = first.token;
  /* BASE 是页面完整 URL（含 /alongside-notes.html），API 要用纯源 */
  let API = "http://localhost:" + port;
  const revApi = async (pathSuffix, init) => {
    const r = await fetch(API + pathSuffix, { ...init, headers: { "Content-Type": "application/json", "X-Alongside-Token": TOKEN, ...(init && init.headers) } });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  };
  const revList = async noteUid => {
    const r = await revApi("/api/note-revisions?note_uid=" + encodeURIComponent(noteUid) + "&limit=5");
    if(!r.json || !Array.isArray(r.json.revisions)) console.log("  [revList]", "HTTP", r.status, JSON.stringify(r.json).slice(0, 120), "url:", "/api/note-revisions?note_uid=" + encodeURIComponent(noteUid));
    return r.json && r.json.revisions;
  };
  const revGet = async id => (await revApi("/api/note-revisions/get?id=" + id)).json;
  for(let i = 0; i < 50; i++){
    try{ TOKEN = fs.readFileSync(path.join(tmp, ".alongside-token"), "utf8").trim(); if(TOKEN) break; }catch(e){}
    await new Promise(r => setTimeout(r, 100));
  }
  /* 防旧实例串台：startBridge 的 waitForBridge 已用本夹具 token 校验就绪，
     不会探到别人的实例；harness 的端口租约机制天然防端口复用冲突。 */
  console.log("[隔离桥接] 端口 " + port + "，令牌 " + TOKEN.slice(0, 8) + "…，目录 " + tmp);

  const browser = await firefox.launch({ headless: true });
  const page = await (await browser.newContext()).newPage();
  await __tb(page, TOKEN);
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.pmView, null, { timeout: 15000 });
  await page.waitForTimeout(800);

  /* 页内工具：种子 + 真实工具调用 + 文档探针 */
  /* A-E 组测操作语义与账本归因（直接模式）；审阅流的专测在 F 组 */
  await page.evaluate(async () => await savePreference('review',false));
  await page.evaluate(t => { window.__T = t; }, TOKEN);   // Node 侧 TOKEN 注入页面（localStorage 令牌在长流程中可能被并行写入污染）
  await page.evaluate(() => {
    window.__ops = {
      seed: async (html) => {
        await setEditorHTML(html);
        await new Promise(r => setTimeout(r, 700));
        return true;
      },
      seedStd: () => window.__ops.seed('<p class="note-title">操作覆盖测试</p><p>甲段落一一一一</p><p>乙段落二二二二</p><p>丙段落三三三三</p><p>丁段落四四四四</p>'),
      call: (name, args) => executeToolCall({ function: { name, arguments: JSON.stringify(args) } }),
      edit: (ops, reply) => window.__ops.call("edit_workspace", { operations: ops, reply: reply || "已修改" }),
      doc: () => window.__alongsideBN.getDocument().map(b => ({
        id: b.id, type: b.type,
        text: Array.isArray(b.content) ? b.content.map(c => c.text || "").join("") : String(b.content || ""),
        level: b.props && b.props.level, checked: b.props && b.props.checked, url: b.props && b.props.url,
        rows: b.content && b.content.rows
          ? b.content.rows.map(r => r.cells.map(c => Array.isArray(c.content) ? c.content.map(x => x.text || "").join("") : ""))
          : undefined,
        styles: Array.isArray(b.content) ? b.content.filter(c => c.styles && Object.keys(c.styles).length).map(c => c.styles) : undefined,
      })),
      bid: (kw) => { const b = window.__ops.doc().find(x => x.text.includes(kw)); return b ? b.id : null; },
    };
  });

  /* ---------- A. 11 种原子操作 ---------- */
  console.log("— A. 11 种原子操作 —");
  {
    await page.evaluate(() => window.__ops.seedStd());
    let r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("甲段落"), markdown: "插入的普通段落" }]));
    let doc = await page.evaluate(() => window.__ops.doc());
    const iJia = doc.findIndex(b => b.text.includes("甲段落"));
    check("A1 insert_after 定位插入", r.ok && doc[iJia + 1] && doc[iJia + 1].text === "插入的普通段落", JSON.stringify(r));

    r = await page.evaluate(() => window.__ops.edit([{ op: "insert_before", target_id: window.__ops.bid("乙段落"), markdown: "## 插入的小节标题" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    const iYi = doc.findIndex(b => b.text.includes("乙段落"));
    check("A2 insert_before + 标题 markdown", r.ok && doc[iYi - 1] && doc[iYi - 1].type === "heading", JSON.stringify(r));

    r = await page.evaluate(() => window.__ops.edit([{ op: "prepend", markdown: "开头新段" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    check("A3 prepend 不吞标题插正文首", r.ok && doc[0].type === "heading" && doc[1].text === "开头新段", JSON.stringify(r));

    r = await page.evaluate(() => window.__ops.edit([{ op: "append", markdown: "结尾新段" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    check("A4 append 文末追加与回显", r.ok && doc[doc.length - 1].text === "结尾新段" && (r.summary || "").includes("结尾新段"), JSON.stringify(r));

    const replaceOriginalId = await page.evaluate(() => window.__ops.bid("丙段落"));
    r = await page.evaluate(id => window.__ops.edit([{ op: "replace", target_id: id, markdown: "丙段已被整体替换" }]), replaceOriginalId);
    doc = await page.evaluate(() => window.__ops.doc());
    const newId = doc.find(b => b.text === "丙段已被整体替换");
    check("A5 replace 单块且保持块 id", r.ok && !!newId && newId.id === replaceOriginalId && !doc.some(b => b.text.includes("丙段落")), JSON.stringify(r));

    r = await page.evaluate(() => window.__ops.edit([
      { op: "replace_range", target_id: window.__ops.bid("甲段落"), end_id: window.__ops.bid("乙段落"), markdown: "甲乙合并为一段" },
    ]));
    doc = await page.evaluate(() => window.__ops.doc());
    check("A6 replace_range 区间替换", r.ok && doc.some(b => b.text === "甲乙合并为一段") && !doc.some(b => b.text.includes("甲段落")) && !doc.some(b => b.text.includes("乙段落")), JSON.stringify(r));

    await page.evaluate(() => window.__ops.seedStd());
    r = await page.evaluate(() => window.__ops.edit([{ op: "replace_text", target_id: window.__ops.bid("乙段落"), find_text: "二二二二", text: "贰贰贰贰" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    check("A7 replace_text 唯一命中替换", r.ok && doc.some(b => b.text === "乙段落贰贰贰贰"), JSON.stringify(r));

    r = await page.evaluate(() => window.__ops.edit([{ op: "replace_text", target_id: window.__ops.bid("丙段落"), find_text: "## 三三三三", text: "叁叁叁叁" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    check("A8 replace_text 容忍 ## 前缀", r.ok && doc.some(b => b.text === "丙段落叁叁叁叁"), JSON.stringify(r));

    r = await page.evaluate(() => window.__ops.edit([{ op: "replace_text", target_id: window.__ops.bid("丁段落"), find_text: "四四四四", text: "" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    check("A9 replace_text 清空为空串", r.ok && doc.some(b => b.text === "丁段落"), JSON.stringify(r));

    r = await page.evaluate(() => { const id = window.__ops.bid("丁段落"); return window.__ops.edit([{ op: "delete", target_id: id }]); });
    doc = await page.evaluate(() => window.__ops.doc());
    check("A10 delete 删除块", r.ok && !doc.some(b => b.text.includes("丁段落")), JSON.stringify(r));

    const moveOriginalId = await page.evaluate(() => window.__ops.bid("丙段落"));
    r = await page.evaluate(id => window.__ops.edit([{ op: "move_after", target_id: id, destination_id: window.__ops.bid("甲段落") }]), moveOriginalId);
    doc = await page.evaluate(() => window.__ops.doc());
    const iA = doc.findIndex(b => b.text.includes("甲段落")), iC = doc.findIndex(b => b.text.includes("丙段落"));
    check("A11 move_after 保 id 后移", r.ok && iC === iA + 1 && doc[iC].id === moveOriginalId, JSON.stringify({ r, iA, iC }));

    r = await page.evaluate(() => window.__ops.edit([{ op: "move_before", target_id: window.__ops.bid("丙段落"), destination_id: window.__ops.bid("甲段落") }]));
    doc = await page.evaluate(() => window.__ops.doc());
    const iA2 = doc.findIndex(b => b.text.includes("甲段落")), iC2 = doc.findIndex(b => b.text.includes("丙段落"));
    check("A12 move_before 移到正文最前", r.ok && iC2 === 1 && iA2 === iC2 + 1, JSON.stringify({ r, iA2, iC2 }));

    r = await page.evaluate(() => window.__ops.edit([{ op: "replace_all", markdown: "全新正文第一段\n\n全新正文第二段" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    check("A13 replace_all 保留标题换正文", r.ok && doc[0].type === "heading" && doc[0].text === "操作覆盖测试"
      && doc.filter(b => b.text.startsWith("全新正文")).length === 2, JSON.stringify(r));

    r = await page.evaluate(() => window.__ops.call("set_title", { title: "改完标题的笔记" }));
    const t = await page.evaluate(() => window.__alongsidePM.getTitleText());
    check("A14 set_title 改标题", r.ok && t === "改完标题的笔记", JSON.stringify({ r, t }));
  }

  /* ---------- B. 结构化内容 ---------- */
  console.log("— B. 结构化内容 —");
  {
    await page.evaluate(() => window.__ops.seedStd());
    let r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("甲段落"), markdown: "| 列一 | 列二 |\n| --- | --- |\n| 甲1 | 甲2 |\n| 乙1 | 乙2 |" }]));
    let doc = await page.evaluate(() => window.__ops.doc());
    const tbl = doc.find(b => b.type === "table");
    check("B1 标准表格插入", r.ok && !!tbl && JSON.stringify(tbl.rows) === JSON.stringify([["列一","列二"],["甲1","甲2"],["乙1","乙2"]]), JSON.stringify(r).slice(0, 200));

    r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("乙段落"), markdown: "| 水果 | 数量\n| 苹果 | 3\n| 梨 | 5" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    const tbl2 = doc.filter(b => b.type === "table").pop();
    check("B2 缺分隔行表格自动补齐", r.ok && !!tbl2 && tbl2.rows[0][0] === "水果" && tbl2.rows.length === 3, JSON.stringify(tbl2 && tbl2.rows));

    r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("乙段落"), markdown: "| 夹空 | 表 |\n| --- | --- |\n| 一 | 1 |\n\n| 二 | 2 |" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    const tbl3 = doc.find(b => b.type === "table" && b.rows && b.rows[0][0] === "夹空");
    check("B3 表格行间空行不拆散", r.ok && !!tbl3 && tbl3.rows.length === 3 && tbl3.rows[2][0] === "二", JSON.stringify(tbl3 && tbl3.rows));

    r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("丙段落"), markdown: "- [ ] 未办事项\n- [x] 已办事项" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    const items = doc.filter(b => b.type === "checkListItem");
    check("B4 清单含完成态", r.ok && items.length === 2 && items[0].checked === false && items[1].checked === true, JSON.stringify(items.map(i => i.checked)));

    r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("丙段落"), markdown: "【思维导图（缩进即层级）】\n中心主题\n  分支一\n    子项甲\n  分支二" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    const mmB5 = doc.find(b => b.type === "diagram" && /mindmap/.test(b.text));
    check("B5 导图【缩进即层级】旧词汇自动译为 mermaid", r.ok && !!mmB5 && mmB5.text.includes("root((中心主题))") && mmB5.text.includes("子项甲"), JSON.stringify(doc.filter(b => b.type === "diagram" || b.type === "mindmap").map(m => m.text.slice(0, 60))));

    r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("丁段落"), markdown: "> [!ALONGSIDE] 导图\n> - 中心\n>   - 分支A\n>   - 分支B\n> - 另一分支" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    const mm = doc.find(b => b.type === "diagram" && /mindmap/.test(b.text) && b.text.includes("分支A"));
    check("B6 导图 [!ALONGSIDE] 旧词汇自动译为 mermaid", r.ok && !!mm && mm.text.includes("root((中心))") && mm.text.includes("另一分支"), JSON.stringify(doc.filter(b => b.type === "diagram" || b.type === "mindmap").map(m => m.text.slice(0, 60))));

    r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("丁段落"), markdown: "```mermaid\nmindmap\n  root((原生词汇))\n    甲支\n      甲子\n    乙支\n```" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    check("B6b 原生 mermaid mindmap 围栏直入 diagram 块", r.ok && doc.some(b => b.type === "diagram" && b.text.includes("原生词汇")), JSON.stringify(doc.filter(b => b.type === "diagram").map(m => m.text.slice(0, 40))));

    r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("丁段落"), markdown: "```mermaid\ngraph TD\n  A[开始] --> B[结束]\n```" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    check("B7 mermaid 围栏 → diagram 块", r.ok && doc.some(b => b.type === "diagram" && b.text.includes("graph TD")), JSON.stringify(r).slice(0, 200));

    r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("丁段落"), markdown: "> [!tip] 注意事项\n> 第一条要点\n> 第二条要点" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    const quote = doc.find(b => b.type === "quote");
    check("B8 提示块标记不泄漏进正文", r.ok && !!quote && !quote.text.includes("[!") && quote.text.includes("注意事项") && quote.text.includes("第一条要点"), JSON.stringify(quote && quote.text));

    r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("丁段落"), markdown: "1. 第一项\n2. 第二项\n   - 子项\n- 无序项" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    const lists = doc.filter(b => /ListItem/.test(b.type));
    check("B9 有序/无序/嵌套列表", r.ok && lists.length >= 3 && doc.some(b => b.type === "numberedListItem") && doc.some(b => b.type === "bulletListItem"), JSON.stringify(lists.map(l => l.type)));

    r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("丁段落"), markdown: "![配图说明](/images/img-test-1x1.png)" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    const img = doc.find(b => b.type === "image");
    check("B10 图片 markdown → image 块", r.ok && !!img && img.url === "/images/img-test-1x1.png", JSON.stringify(img));

    r = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("丁段落"), markdown: "**加粗**与*斜体*与==高亮==混排" }]));
    doc = await page.evaluate(() => window.__ops.doc());
    const fmt = doc.find(b => b.text.includes("加粗"));
    check("B11 行内格式保留", r.ok && !!fmt && fmt.styles && fmt.styles.length === 3, JSON.stringify(fmt && fmt.styles));
  }

  /* ---------- C. 错误恢复（一次请求内自愈） ---------- */
  console.log("— C. 错误恢复 —");
  {
    await page.evaluate(() => window.__ops.seedStd());
    /* 坏 id：错误里必须带当前块索引，用索引里的 id 重试必须成功 */
    const bad = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: "不存在的id", markdown: "X" }]));
    check("C1 坏 id 报错含当前块索引", !bad.ok && bad.error.includes("当前文档前12块") && bad.error.includes("甲段落"), JSON.stringify(bad).slice(0, 200));
    const retry = await page.evaluate(`
      (async () => {
        const bad = await window.__ops.edit([{ op: "insert_after", target_id: "不存在的id", markdown: "X" }]);
        const m = bad.error.match(/\\[([a-f0-9-]{6,})\\]([^；]*)/);   // 从错误内嵌索引取第一个正文块 id
        if(!m) return { recovered: false, why: "索引解析失败" };
        const r2 = await window.__ops.edit([{ op: "insert_after", target_id: m[1], markdown: "自愈重试成功段" }]);
        return { recovered: r2.ok, id: m[1] };
      })()
    `.trim());
    const docC = await page.evaluate(() => window.__ops.doc());
    check("C2 用错误内嵌索引重试成功", retry.recovered && docC.some(b => b.text === "自愈重试成功段"), JSON.stringify(retry));

    /* 歧义 replace_text：同一块内出现两次 → 报命中数 → 补上下文重试成功 */
    await page.evaluate(() => window.__ops.seed('<p class="note-title">歧义测试</p><p>同词出现两次同词的段落</p><p>第二段无关内容</p>'));
    const amb = await page.evaluate(() => window.__ops.edit([{ op: "replace_text", target_id: window.__ops.bid("两次同词"), find_text: "同词", text: "Y" }]));
    check("C3 歧义 replace_text 报命中数", !amb.ok && amb.error.includes("2 处"), JSON.stringify(amb).slice(0, 200));
    const retry2 = await page.evaluate(() => window.__ops.edit([{ op: "replace_text", target_id: window.__ops.bid("两次同词"), find_text: "两次同词", text: "两次已改" }]));
    const docC2 = await page.evaluate(() => window.__ops.doc());
    check("C4 补上下文重试成功", retry2.ok && docC2.some(b => b.text === "同词出现两次已改的段落"), JSON.stringify(retry2).slice(0, 150));

    /* 生僻字误复述：模型把「嘨」写成「嘅」，但目标块内只有一处同样只差一字的连续片段 */
    await page.evaluate(() => window.__ops.seed('<p class="note-title">生僻字修复测试</p><p>西门庆醉后鼾睡，金莲赤身照蚊、玩弄托子、吮嘨挑起。</p><p>后续段落保持不变。</p>'));
    const rare = await page.evaluate(() => window.__ops.edit([{ op: "replace_text", target_id: window.__ops.bid("西门庆醉后"), find_text: "玩弄托子、吮嘅挑起", text: "玩弄托子、吮咕挑起" }]));
    const docRare = await page.evaluate(() => window.__ops.doc());
    check("C5 生僻字一字误读可唯一自愈", rare.ok && docRare.some(b => b.text === "西门庆醉后鼾睡，金莲赤身照蚊、玩弄托子、吮咕挑起。"), JSON.stringify(rare).slice(0, 200));

    /* 原子性：批次中途失败整体回滚 */
    await page.evaluate(() => window.__ops.seedStd());
    const before = await page.evaluate(() => JSON.stringify(window.__ops.doc().map(b => b.text)));
    const atom = await page.evaluate(() => window.__ops.edit([
      { op: "insert_after", target_id: window.__ops.bid("甲段落"), markdown: "会先成功的插入" },
      { op: "delete", target_id: "又一个不存在的id" },
    ]));
    const after = await page.evaluate(() => JSON.stringify(window.__ops.doc().map(b => b.text)));
    check("C6 批次失败整体回滚", !atom.ok && before === after, atom.error && atom.error.slice(0, 80));

    const emp = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("甲段落"), markdown: "  " }]));
    check("C7 空 markdown 明确报错", !emp.ok && emp.error.includes("为空"), JSON.stringify(emp).slice(0, 150));

    const badOp = await page.evaluate(() => window.__ops.edit([{ op: "shuffle", target_id: window.__ops.bid("甲段落") }]));
    check("C8 未知 op 列出支持项", !badOp.ok && badOp.error.includes("不被支持"), JSON.stringify(badOp).slice(0, 150));

    /* 多块 replace 后引用幸存邻居：模型常见链式写法 */
    await page.evaluate(() => window.__ops.seedStd());
    const chain = await page.evaluate(async () => {
      const neighborId = window.__ops.bid("丁段落");
      const r1 = await window.__ops.edit([{ op: "replace", target_id: window.__ops.bid("乙段落"), markdown: "乙新第一块\n\n乙新第二块" }]);
      const r2 = await window.__ops.edit([{ op: "insert_after", target_id: neighborId, markdown: "链式插入段" }]);
      return { r1: r1.ok, r2: r2.ok };
    });
    const docC3 = await page.evaluate(() => window.__ops.doc());
    check("C9 多块 replace 后链式插入（邻居 id 幸存）", chain.r1 && chain.r2
      && docC3.some(b => b.text === "乙新第一块") && docC3.some(b => b.text === "乙新第二块") && docC3.some(b => b.text === "链式插入段"), JSON.stringify(chain));
  }

  /* ---------- D. 链式真实场景 ---------- */
  console.log("— D. 链式真实场景 —");
  {
    await page.evaluate(() => window.__ops.seed('<p class="note-title">读书计划</p><p>今年想读完三本书。</p><p>第一本是《卡片笔记写作法》。</p><p>另外记得安排每周复盘。</p>'));
    const s1 = await page.evaluate(() => window.__ops.edit([{ op: "replace", target_id: window.__ops.bid("今年想读完"), markdown: "| 书名 | 状态 |\n| --- | --- |\n| 卡片笔记写作法 | 在读 |\n| 深度工作 | 未开始 |" }], "改成表格了"));
    let doc = await page.evaluate(() => window.__ops.doc());
    check("D1 把段落改成表格", s1.ok && doc.some(b => b.type === "table" && b.rows.length === 3) && !!s1.summary, JSON.stringify(s1).slice(0, 120));

    const s2 = await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("每周复盘"), markdown: "- [ ] 周日写复盘\n- [ ] 更新进度表" }], "清单加好了"));
    doc = await page.evaluate(() => window.__ops.doc());
    check("D2 文末加行动清单", s2.ok && doc.filter(b => b.type === "checkListItem").length === 2, JSON.stringify(s2).slice(0, 120));

    const s3 = await page.evaluate(() => window.__ops.call("set_title", { title: "2026 读书与复盘", reply: "标题改好" }));
    const s4 = await page.evaluate(() => window.__ops.edit([{ op: "replace_all", markdown: "## 读书\n\n表格见上。\n\n> [!tip] 每周复盘\n> 周日晚更新" }], "全文重排完成"));
    doc = await page.evaluate(() => window.__ops.doc());
    check("D3 set_title + replace_all 全文重排", s3.ok && s4.ok && doc[0].text === "2026 读书与复盘"
      && doc.some(b => b.type === "quote" && b.text.includes("每周复盘")) && doc.some(b => b.text.includes("表格见上")), JSON.stringify(s4).slice(0, 120));

    const md = await page.evaluate(() => window.__alongsidePM.docToMarkdown(window.pmView.state.doc));
    check("D4 重排后 docToMarkdown 可往返（标题+提示块在）", md.includes("# 2026 读书与复盘") || md.includes("2026 读书与复盘"), md.slice(0, 120));

    /* 撤销链路：AI 改过 → 撤销 → 落库一致 */
    await page.evaluate(() => window.__ops.seedStd());
    await page.evaluate(() => window.__ops.edit([{ op: "insert_after", target_id: window.__ops.bid("甲段落"), markdown: "AI 插入待撤销段" }], "插入完成"));
    const undoDb = await page.evaluate(async () => {
      await undoWorkspaceChange();
      await new Promise(r => setTimeout(r, 400));
      return window.__alongsideBN.toMarkdown();
    });
    check("D5 AI 修改可撤销", !undoDb.includes("AI 插入待撤销段") && undoDb.includes("甲段落"), undoDb.slice(0, 80));

    /* mermaid 块序列化往返：docToHTML 必须带源码 pre（BN 官方导出自定义块只出界面文字，
       刷新恢复曾因此丢图）；同一 HTML 回灌 setEditorHTML 必须还原 diagram 块 */
    await page.evaluate(() => window.__ops.seedStd());
    await page.evaluate(() => window.__ops.edit([{ op: "append", markdown: "## 图节\n\n```mermaid\nmindmap\n  root((往返验证))\n    甲支\n      孙\n    乙支\n```" }], "加图"));
    const rt = await page.evaluate(async () => {
      const html = window.__alongsidePM.docToHTML();
      const hasPre = /<pre class="alongside-mermaid" data-layout="(?:tree|radial)">[\s\S]*root\(\(往返验证\)\)[\s\S]*<\/pre>/.test(html);
      const noUiText = !html.includes("预览分栏") && !html.includes("Mermaid Diagram");
      await setEditorHTML(html);
      await new Promise(r => setTimeout(r, 900));
      const d = window.__alongsideBN.getDocument().find(b => b.type === "diagram");
      return { hasPre, noUiText, restored: !!d && (d.content || []).map(c => c.text || "").join("").includes("root((往返验证))") };
    });
    check("D6 mermaid 块 docToHTML 带源码且往返还原", rt.hasPre && rt.noUiText && rt.restored, JSON.stringify(rt));


    /* ── E 组：修订账本（生命周期一期）── 归因铁律 + 请求绑定 + 微状态 ── */
    await page.evaluate(() => window.__ops.seedStd());
    const uid = await page.evaluate(() => state.noteUid);
    // E1 agent 修订：设回合 → 用户消息（带 turn_id 落库）→ 工具修改 → 一条 agent 修订可回查请求原文
    await page.evaluate(async () => {
      state.activeTurn = "turn-e2e-1"; state.activeRequest = "req-e2e-1";
      await logExchange("user", { text: "E组请求：改乙段", meta: { kind: "request" }, status: "complete" });
    });
    await page.evaluate(() => window.__ops.edit([{ op: "replace", target_id: window.__ops.bid("乙段落二二二二"), markdown: "乙段被 agent 改写" }], "E组已改"));
    await page.evaluate(() => { state.activeTurn = null; });
    await page.evaluate(() => { if(activeProposal) confirmProposal("applied"); });   // E1 测入账：先应用提案
    await page.waitForTimeout(600);

    const uidNow = await page.evaluate(() => state.noteUid);
    const e1 = await revList(uidNow);
    console.log("  [E1]", "uid:", uidNow, "rows:", JSON.stringify((Array.isArray(e1) ? e1 : []).map(x => x.seq + ":" + x.origin + ":" + (x.tool_name || "") + ":" + (x.turn_id ? "T" : "-"))));
    if(!Array.isArray(e1)){ console.log("  [E1账本异常]", JSON.stringify(e1)); }
    const agentRev = Array.isArray(e1) ? e1.find(x => x.origin === "agent" && x.tool_name === "edit_workspace") : undefined;
    let e1ctx = { hasTurn: !!agentRev && !!agentRev.turn_id, turnReq: false };
    if(agentRev){
      const d = await page.evaluate(async id => {
        const r = await fetch("/api/note-revisions/get?id=" + id, { headers: { "X-Alongside-Token": __T } });
        return await r.json();
      }, agentRev.id);
      e1ctx.turnReq = (d.context.turn || []).some(m => (m.text || "").includes("E组请求：改乙段"));
    }
    check("E1 agent 修订带回合绑定（turn_id 可回查请求原文）", !!agentRev && e1ctx.hasTurn && e1ctx.turnReq, JSON.stringify({ revs: Array.isArray(e1) ? e1.map(x => x.seq + ":" + x.origin) : e1, ...e1ctx }));

    // E2 用户编辑合并：真实键入 → 800ms 空闲 → 恰一条 user 修订（关审阅：本组测归因语义）
    await page.evaluate(async () => await savePreference('review',false));
    const beforeUser = (await revList(uid)).filter(x => x.origin === "user").length;
    await page.evaluate(() => { const e = window.__alongsideBN._editor; e.setTextCursorPosition(e.document[e.document.length - 1], "end"); e.focus(); });
    await page.keyboard.type("用户连打几个字");
    await page.waitForTimeout(1300);
    const afterUser = (await revList(uid)).filter(x => x.origin === "user").length;
    check("E2 用户键入合并为一条 user 修订", afterUser === beforeUser + 1, "before=" + beforeUser + " after=" + afterUser);

    // E3 v2 微状态 + read_workspace：提示无全文快照、有修订号；读取后 M 更新且未读数清零
    const e3 = await page.evaluate(async () => {
      const before = buildSystemPrompt();
      const read = await executeToolCall({ function: { name: "read_workspace", arguments: "{}" } });
      const after = buildSystemPrompt();
      return {
        无全文快照: !before.includes("[block id="),
        有修订号: /修订 #\d+/.test(before),
        read含块id: /block id=/.test(read.result || ""),
        读后未读清零: /无未读修改/.test(after) || !/自你上次读取后有 [1-9]/.test(after),
        readSeq: state.agentReadSeq,
      };
    });
    check("E3 v2 微状态与 read_workspace（快照不在提示/读取更新 M）", e3.无全文快照 && e3.有修订号 && e3.read含块id && e3.读后未读清零, JSON.stringify(e3));

    // E4 note_history 工具：列表含归因与摘要
    const e4 = await page.evaluate(() => window.__ops.call("note_history", { action: "list" }));
    check("E4 note_history 列表归因可读", e4.ok && (e4.result || "").includes("并肩") && (e4.result || "").includes("E组已改"), (e4.result || "").slice(0, 160));

    // E5 用户编辑后 800ms 内切笔记：旧笔记必须保存旧正文，迟到响应不得污染新笔记 N（关审阅：测归因语义）
    const e5 = await page.evaluate(async oldUid => {
      await savePreference('review',false);
      await toolSaveNote(null, true);
      const editor = window.__alongsideBN._editor;
      editor.setTextCursorPosition(editor.document[editor.document.length - 1], "end"); editor.focus();
      editor.insertInlineContent("切换前最后一笔");
      const created = await toolNewNote("竞态目标笔记");
      await new Promise(r => setTimeout(r, 1100));
      await revisionChain;
      const headers = { "X-Alongside-Token": localStorage.getItem("alongside_bridge_token") };
      const oldList = await (await fetch("/api/note-revisions?note_uid=" + encodeURIComponent(oldUid) + "&limit=10", { headers })).json();
      const userRev = (oldList.revisions || []).find(x => x.origin === "user");
      const detail = userRev ? await (await fetch("/api/note-revisions/get?id=" + userRev.id, { headers })).json() : null;
      const currentUid = state.noteUid;
      const currentList = await (await fetch("/api/note-revisions?note_uid=" + encodeURIComponent(currentUid) + "&limit=1", { headers })).json();
      return {
        created, oldUid, currentUid, userContent: detail?.revision?.content_md || "",
        stateSeq: state.revisionSeq, dbSeq: currentList.revisions?.[0]?.seq ?? 0,
        currentRevisionId: currentList.revisions?.[0]?.id || null,
      };
    }, uid);
    check("E5 切笔记竞态不串修订正文/微状态", e5.currentUid !== e5.oldUid
      && e5.userContent.includes("切换前最后一笔") && !e5.userContent.includes("竞态目标笔记")
      && e5.stateSeq === e5.dbSeq, JSON.stringify(e5));

    // E6 每篇笔记的 agent 已读号独立保存；读新笔记不能抹掉旧笔记 M（保持审阅关闭）
    const e6 = await page.evaluate(async oldUid => {
      await savePreference('review',false);
      await executeToolCall({ function: { name: "read_workspace", arguments: "{}" } });
      const loaded = await toolLoadNote(oldUid);
      return { loaded, readSeq: state.agentReadSeq, prompt: buildSystemPrompt() };
    }, uid);
    check("E6 每笔记独立保留 agent 已读号", e6.loaded.includes("已加载到当前可见工作区")
      && e6.readSeq === e3.readSeq && /自你上次读取后有 [1-9]/.test(e6.prompt), JSON.stringify(e6));

    const e7 = await page.evaluate(id => window.__ops.call("note_history", { action: "detail", id }), e5.currentRevisionId);
    check("E7 修订明细拒绝跨笔记陈旧 id", !e7.ok && /HTTP 404/.test(e7.error || ""), JSON.stringify(e7));

    /* ── E8-E10：块级绑定 + 块级 diff + 块传记（一期半）── */
    // E8 agent 编辑入账带块级变更（改现有块 + 增表格块）
    await page.evaluate(() => window.__ops.seedStd());
    await page.evaluate(() => window.__ops.edit([{ op: "replace", target_id: window.__ops.bid("甲段落一一一一"), markdown: "甲段被改写成新内容" },
      { op: "insert_after", target_id: window.__ops.bid("乙段落二二二二"), markdown: "| 列A | 列B |\n| --- | --- |\n| 甲1 | 乙2 |" }], "块级验证"));
    await page.waitForTimeout(700);
    const e8 = await page.evaluate(async () => {
      const r = await fetch("/api/note-revisions?note_uid=" + encodeURIComponent(state.noteUid) + "&limit=3", { headers: { "X-Alongside-Token": __T } });
      const revs = (await r.json()).revisions;
      const rev = revs.find(x => x.tool_name === "edit_workspace");
      let bj = null; try{ bj = JSON.parse(rev.blocks_json || "null"); }catch(e){}
      return {
        改含目标块: (bj?.["改"] || []).some(x => (x.after || "").includes("甲段被改写成新内容") && x.type === "paragraph" && (x.before || "").includes("甲段落")),
        增含表格: (bj?.["增"] || []).some(x => x.type === "table" && (x.after || "").includes("列A")),
      };
    });
    check("E8 agent 修订带块级变更（改/增 + 前后文本）", e8.改含目标块 && e8.增含表格, JSON.stringify(e8));

    // E8b 微状态列出未读块变更（本轮修改在 read 之后 → 未读）
    const e8b = await page.evaluate(() => {
      const sys = buildSystemPrompt();
      return { 有未读块行: /未读块变更：/.test(sys), 含表格: sys.includes("表格") && sys.includes("(增·并肩)"), 含段落: sys.includes("段落") && sys.includes("(改·并肩)") };
    });
    check("E8b 微状态列出未读块变更（类型+短id+动作+归因）", e8b.有未读块行 && e8b.含表格 && e8b.含段落, JSON.stringify(e8b));

    // E9 note_history 列表带块摘要 + detail 带块级前后文本
    const e9 = await page.evaluate(async () => {
      const list = await window.__ops.call("note_history", { action: "list" });
      const lr = await fetch("/api/note-revisions?note_uid=" + encodeURIComponent(state.noteUid) + "&limit=3", { headers: { "X-Alongside-Token": __T } });
      const rev = (await lr.json()).revisions.find(x => x.tool_name === "edit_workspace");
      const det = await window.__ops.call("note_history", { action: "detail", id: rev.id });
      return { 列表带块: (list.result || "").includes("改段落(") && (list.result || "").includes("增表格("),
               详情带前后: (det.result || "").includes("块级变更") && (det.result || "").includes("改前:") && (det.result || "").includes("甲段落") && (det.result || "").includes("甲段被改写成新内容") };
    });
    check("E9 note_history 列表/详情带块级信息与前后文本", e9.列表带块 && e9.详情带前后, JSON.stringify(e9).slice(0, 160));

    // E10 块传记：表格块 增 → 删，action=block 查生平
    const e10 = await page.evaluate(async () => {
      const lr = await fetch("/api/note-revisions?note_uid=" + encodeURIComponent(state.noteUid) + "&limit=3", { headers: { "X-Alongside-Token": __T } });
      const rev = (await lr.json()).revisions.find(x => x.tool_name === "edit_workspace");
      let bj = null; try{ bj = JSON.parse(rev.blocks_json || "null"); }catch(e){}
      const tblId = (bj?.["增"] || []).find(x => x.type === "table")?.id;
      if(!tblId) return { ok: false, why: "找不到表格块 id" };
      await window.__ops.edit([{ op: "delete", target_id: tblId }], "删表格");
      await new Promise(r => setTimeout(r, 600));
      const bio = await window.__ops.call("note_history", { action: "block", block_id: String(tblId).slice(0, 8) });
      const txt = bio.result || "";
      return { ok: true, 增在册: txt.includes("增了表格"), 删在册: txt.includes("删了表格"), 有改前文本: txt.includes("改前:") && txt.includes("列A") };
    });
    check("E10 块传记（action=block）：同一块的增→删全程可查", e10.ok && e10.增在册 && e10.删在册 && e10.有改前文本, JSON.stringify(e10).slice(0, 160));

    /* ── F 组：变更提案审阅流（工作区预览 + 应用/撤销 + 编辑守卫）── */
    // 恢复审阅模式（默认态）
    await page.evaluate(async () => await savePreference('review',true));
    await page.evaluate(() => window.__ops.seedStd());
    // F1 提案条出现 + 工作区已呈现改后内容 + agent 修订未入账（未应用）
    const fUid = await page.evaluate(() => state.noteUid);
    const fBaseSeq = (await revList(fUid))[0]?.seq || 0;
    await page.evaluate(() => window.__ops.edit([{ op: "append", markdown: "提案追加段" }], "提案摘要文本"));
    await page.waitForTimeout(500);
    const f1 = await page.evaluate(async base => {
      const r = await fetch("/api/note-revisions?note_uid=" + encodeURIComponent(state.noteUid) + "&limit=3", { headers: { "X-Alongside-Token": __T } });
      const revs = (await r.json()).revisions;
      return {
        条可见: document.getElementById("proposalBar").classList.contains("show"),
        工作区已变: window.__alongsideBN.getDocument().some(b => JSON.stringify(b.content || []).includes("提案追加段")),
        未入账: !(revs.some(x => x.tool_name === "edit_workspace" && x.seq > base)),
        守卫开: window.__alongsideEditGuard.active,
        debug: revs.map(x => x.seq + ":" + x.origin + ":" + (x.tool_name || "")),
        base,
      };
    }, fBaseSeq);
    check("F1 提案呈现（条+工作区预览+不入账+守卫开）", f1.条可见 && f1.工作区已变 && f1.未入账 && f1.守卫开, JSON.stringify(f1));

    // 同页续改在 de3d049 起合并到同一份待审稿（docs/multi-page-proposals.md）：不先应用旧稿、
    // 不伪造 agent 修订；但编辑守卫必须同时覆盖两次新增的块，否则新块被过滤而工具谎报成功。
    const fChain = await page.evaluate(async base => {
      const result = await window.__ops.edit([{ op: "append", markdown: "链式追加段" }], "链式修改");
      const r = await fetch("/api/note-revisions?note_uid=" + encodeURIComponent(state.noteUid) + "&limit=5", { headers: { "X-Alongside-Token": __T } });
      const revs = (await r.json()).revisions || [];
      const pr = await fetch("/api/note-proposals?note_uid=" + encodeURIComponent(state.noteUid), { headers: { "X-Alongside-Token": __T } });
      const mine = ((await pr.json()).proposals || []).filter(p => p.page_id === state.pageId);
      const doc = window.__alongsideBN.getDocument();
      const ids = ["提案追加段", "链式追加段"].map(txt => doc.find(b => JSON.stringify(b.content || []).includes(txt))?.id).filter(Boolean);
      const g = window.__alongsideEditGuard;
      return {
        ok: result.ok,
        新块存在: doc.some(b => JSON.stringify(b.content || []).includes("链式追加段")),
        回显: (result.summary || "").includes("链式追加段"),
        未入账: !revs.some(x => x.seq > base && x.origin === "agent" && x.tool_name === "edit_workspace"),
        同页合并单份草稿: mine.length === 1 && (mine[0].draft?.content_md || "").includes("提案追加段") && (mine[0].draft?.content_md || "").includes("链式追加段"),
        守卫覆盖两块: !!g?.active && ids.length === 2 && ids.every(id => g.allowedIds.has(id)),
      };
    }, fBaseSeq);
    check("F1b 链式 edit_workspace 同页续改合并（不先应用旧稿、不入账、守卫覆盖两块）", fChain.ok && fChain.新块存在 && fChain.回显 && fChain.未入账 && fChain.同页合并单份草稿 && fChain.守卫覆盖两块, JSON.stringify(fChain));

    // F2 编辑守卫：非涉及块被拒、涉及块（agent 增的段）可改
    const f2 = await page.evaluate(async () => {
      const e = window.__alongsideBN._editor;
      const doc = window.__alongsideBN.getDocument();
      const newBlk = doc.find(b => JSON.stringify(b.content || []).includes("链式追加段"));
      const otherBlk = doc.find(b => JSON.stringify(b.content || []).includes("甲段落"));
      let otherBlocked = false, innerOk = false, mixedBlocked = false, mixedDebug = null;
      try{ e.updateBlock(otherBlk, { content: [{ type: "text", text: "非法改动", styles: {} }] }); }
      catch(err){ otherBlocked = true; }
      if(!otherBlocked) otherBlocked = !JSON.stringify(window.__alongsideBN.getDocument()).includes("非法改动");
      try{ e.updateBlock(newBlk, { content: [{ type: "text", text: "链式追加段（用户续改）", styles: {} }] }); innerOk = true; }
      catch(err){ innerOk = false; }
      /* 单个 PM 事务同时碰允许块与非允许块：必须整体拒绝，不能“命中任一允许块”就放行。 */
      try{
        e.setTextCursorPosition(otherBlk, "end");
        const otherPos = e._tiptapEditor.view.state.selection.from - 1;   // 块尾边界前一位，确保是可编辑文本位
        const liveNewBlk = e.document.find(b => b.id === newBlk.id);
        e.setTextCursorPosition(liveNewBlk, "end");
        const allowedPos = e._tiptapEditor.view.state.selection.from - 1;
        const view = e._tiptapEditor.view;
        const before = JSON.stringify(view.state.doc.toJSON());
        mixedDebug = { allowedPos, otherPos };
        if(allowedPos != null && otherPos != null){
          let tr = view.state.tr;
          for(const [pos, text] of [[allowedPos, "A"], [otherPos, "B"]].sort((a,b) => b[0] - a[0])) tr = tr.insertText(text, pos);
          mixedDebug.steps = tr.steps.map(x => x.toJSON());
          view.dispatch(tr);
          mixedBlocked = JSON.stringify(view.state.doc.toJSON()) === before;
          mixedDebug.after = view.state.doc.textContent;
        }
      }catch(err){ mixedBlocked = true; }
      const g = window.__alongsideEditGuard;
      const inGuard = g.allowedIds && g.allowedIds.has(otherBlk.id);
      const guardPluginLive = (window.__alongsideBN._editor._tiptapEditor.view.state.plugins || []).some(p => (p.key || "").includes("alongsideEditGuard"));
      return { otherBlocked, mixedBlocked, mixedDebug, otherId: otherBlk.id, inGuard, guardPluginLive, guardIds: [...(g.allowedIds||[])].map(x=>x.slice(0,8)), innerOk, 续改在工作区: JSON.stringify(window.__alongsideBN.getDocument()).includes("链式追加段（用户续改）"),
        guardActive: g.active, guardN: g.allowedIds ? g.allowedIds.size : null };
    });
    check("F2 守卫：非涉及块及混合事务拒绝、涉及块可续改", f2.otherBlocked && f2.mixedBlocked && f2.innerOk && f2.续改在工作区, JSON.stringify(f2));

    // F3 应用：转正 + agent 修订入账 + 用户续改随提案一起生效 + 守卫解除
    await page.evaluate(() => applyProposal());
    await page.waitForTimeout(800);
    const f3revs = await revList(fUid);
    const f3agentRev = f3revs.find(x => x.tool_name === "edit_workspace" && x.seq > fBaseSeq && (x.summary || "").startsWith("链式修改"));
    const f3 = await page.evaluate(() => ({
      入账: true, 守卫关: !window.__alongsideEditGuard.active,
      条收起: !document.getElementById("proposalBar").classList.contains("show"),
      续改保留: JSON.stringify(window.__alongsideBN.getDocument()).includes("链式追加段（用户续改）"),
    }));
    const f3detail = f3agentRev ? await revGet(f3agentRev.id) : null;
    f3.续改在账 = f3detail ? (f3detail.revision.content_md || "").includes("链式追加段（用户续改）") : false;
    check("F3 应用（入账+守卫解除+用户续改一并生效）", f3.入账 && f3.守卫关 && f3.条收起 && f3.续改保留 && f3.续改在账, JSON.stringify({ ...f3, mdLen: f3detail ? (f3detail.revision.content_md || "").length : 0 }));

    // de3d049 取消了自动批准定时器（docs/multi-page-proposals.md）：遗留的超时确认既不能把预览稿
    // 写进正式正文，也不能伪造 agent 修订；内容只能留在待审存储里等用户应用或撤销。
    const fTimeoutBase = (await revList(fUid))[0]?.seq || 0;
    await page.evaluate(() => window.__ops.edit([{ op: "append", markdown: "超时保留段" }], "超时提案"));
    await page.evaluate(async () => { await confirmProposal("timeout"); });   // 兼容遗留调用：必须无副作用
    const fTimeout = await page.evaluate(async base => {
      const r = await fetch("/api/note-revisions?note_uid=" + encodeURIComponent(state.noteUid) + "&limit=5", { headers: { "X-Alongside-Token": __T } });
      const revs = (await r.json()).revisions || [];
      const official = await (await fetch("/api/notes/get", { method: "POST", headers: { "Content-Type": "application/json", "X-Alongside-Token": __T }, body: JSON.stringify({ note_uid: state.noteUid, page_id: state.pageId }) })).json();
      const pr = await fetch("/api/note-proposals?note_uid=" + encodeURIComponent(state.noteUid), { headers: { "X-Alongside-Token": __T } });
      const mine = ((await pr.json()).proposals || []).filter(p => p.page_id === state.pageId);
      return {
        无agent入账: !revs.some(x => x.seq > base && x.origin === "agent"),
        正式正文未变: !JSON.stringify(official).includes("超时保留段"),
        草稿仍在: mine.length === 1 && (mine[0].draft?.content_md || "").includes("超时保留段"),
        看守中: !!window.__alongsideEditGuard?.active,
      };
    }, fTimeoutBase);
    check("F3b 遗留超时确认不自动应用、不伪造 agent 修订，内容只留在待审稿", fTimeout.无agent入账 && fTimeout.正式正文未变 && fTimeout.草稿仍在 && fTimeout.看守中, JSON.stringify(fTimeout));

    // F4 撤销 = 整体回滚：回到 agent 与用户都没改过的状态（提案前文档）
    // 先丢弃 F3b 留下的待审稿，让编辑器回到正式正文——否则基线会含上一份预览。
    await page.evaluate(async () => { if (window.__alongsideEditGuard?.active) await undoProposal(); });
    await page.waitForTimeout(900);
    const f4BeforeDoc = await page.evaluate(() => window.__alongsidePM.docToMarkdown());
    await page.evaluate(() => window.__ops.edit([{ op: "append", markdown: "撤销实验段" }], "撤销实验"));
    await page.waitForTimeout(500);
    await page.evaluate(async () => {   // 用户在预览期也改了一笔——撤销后应一并消失
      const e = window.__alongsideBN._editor;
      const blk = e.document.find(b => JSON.stringify(b.content || []).includes("撤销实验段"));
      if(blk) e.updateBlock(blk, { content: [{ type: "text", text: "撤销实验段（用户改）", styles: {} }] });
    });
    await page.waitForTimeout(200);
    await page.evaluate(() => undoProposal());
    await page.waitForTimeout(900);
    const f4 = await page.evaluate(before => {
      const md = window.__alongsidePM.docToMarkdown();
      return { 回到改前: md === before, agent段消失: !md.includes("撤销实验段"), 守卫关: !window.__alongsideEditGuard.active };
    }, f4BeforeDoc);
    check("F4 撤销=整体回滚（agent+用户预览期改动都不在）", f4.回到改前 && f4.agent段消失 && f4.守卫关, JSON.stringify(f4));

    // F5 设置开关：关闭后修改直接生效（无提案条）+ 未决提案立即转正
    await page.evaluate(() => { $("#reviewToggle") && $("#reviewToggle").scrollIntoView(); });
    await page.evaluate(() => { document.querySelector('[data-settings-view="home"]') && showSettingsView("home"); });
    await page.evaluate(() => { const b = document.getElementById("reviewToggle"); if(b && b.textContent === "开") b.click(); });   // 开→关
    await page.evaluate(() => window.__ops.edit([{ op: "append", markdown: "直接生效段" }], "直接"));
    await page.waitForTimeout(500);
    const f5 = await page.evaluate(async () => {
      const r = await fetch("/api/note-revisions?note_uid=" + encodeURIComponent(state.noteUid) + "&limit=2", { headers: { "X-Alongside-Token": __T } });
      const revs = (await r.json()).revisions;
      return { 无提案条: !document.getElementById("proposalBar").classList.contains("show"),
               直接入账: revs.some(x => x.tool_name === "edit_workspace") };
    });
    check("F5 关审阅：修改直接生效入账", f5.无提案条 && f5.直接入账, JSON.stringify(f5));
    // 恢复默认开
    await page.evaluate(() => { const b = document.getElementById("reviewToggle"); if(b && b.textContent === "关") b.click(); });   // 关→开（恢复默认）
  }

  /* — G. 长期记忆存库（旧文件迁移 + 乐观锁 + 多用户隔离 + 体积上限） — */
  console.log("— G. 长期记忆存库 —");
  {
    // G1 启动迁移：owner 旧文件内容入库可读，两份原文件均已改名 .migrated
    const g1 = await revApi("/api/memory");
    const g1Files = { owner: fs.existsSync(path.join(tmp, "memory.md.migrated")), alice: fs.existsSync(path.join(tmp, "memory-alice.md.migrated")), 原文件已消失: !fs.existsSync(path.join(tmp, "memory.md")) };
    check("G1 旧 memory 文件启动时迁移入库（owner）+ 原文件改名备份", g1.status === 200 && g1.json.content === "旧版主用户记忆：偏好深色主题" && g1Files.owner && g1Files.alice && g1Files.原文件已消失, JSON.stringify({ api: g1.json, files: g1Files }));

    // G2 单用户：旧成员文件仍按名迁移入库（数据不丢），但没有任何令牌能读到它
    const g2user = await revApi("/api/users", { method: "POST", body: JSON.stringify({ name: "alice" }) });
    check("G2 成员接口已移除（单用户）", g2user.status === 405, "HTTP " + g2user.status);

    // G3 乐观锁：expected_content 过期 → 409 + 回传最新全文（模型重试依据）
    const g3 = await revApi("/api/memory", { method: "POST", body: JSON.stringify({ content: "新记忆", expected_content: "过期值" }) });
    check("G3 乐观锁：expected_content 过期 → 409 回传最新", g3.status === 409 && g3.json.error === "memory changed" && g3.json.content === "旧版主用户记忆：偏好深色主题", JSON.stringify(g3).slice(0, 200));

    // G4 正确期望值保存 → 回读生效，alice 记忆不受影响
    const g4save = await revApi("/api/memory", { method: "POST", body: JSON.stringify({ content: "新记忆：用户爱用搜索", expected_content: "旧版主用户记忆：偏好深色主题" }) });
    const g4 = await revApi("/api/memory");
    check("G4 保存回读生效", g4save.status === 200 && g4.json.content === "新记忆：用户爱用搜索", JSON.stringify({ save: g4save.json, owner: g4.json }).slice(0, 300));

    // G5 体积上限：超 256KB 拒绝且原内容不损
    const g5 = await revApi("/api/memory", { method: "POST", body: JSON.stringify({ content: "x".repeat(256 * 1024 + 1) }) });
    const g5after = await revApi("/api/memory");
    check("G5 超 256KB 拒绝（413）且原记忆不损", g5.status === 413 && g5after.json.content === "新记忆：用户爱用搜索", "HTTP " + g5.status);

    // G6 迁移幂等：重启实例不再重复导入（.migrated 不再匹配，库中已有行直接跳过）
    try{ child.kill("SIGTERM"); }catch(e){}
    for(let i = 0; i < 30; i++){   // 先等旧监听确实消失，避免把垂死旧实例当成新实例
      const up = await fetch(API + "/").then(r => r.ok).catch(() => false);
      if(!up) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const restarted = await restartBridgeAt();
    /* restartBridgeAt 换了端口：API 需要跟随（G6 起查询打到新实例）。 */
    API = "http://127.0.0.1:" + restarted.port;
    const g6 = await revApi("/api/memory");
    check("G6 重启后记忆仍在（迁移幂等，库为唯一权威）", g6.status === 200 && g6.json.content === "新记忆：用户爱用搜索", JSON.stringify(g6).slice(0, 200));
    try{ child.kill("SIGTERM"); }catch(e){}
  }

  await browser.close();
  try{ if(child && child.exitCode === null) child.kill("SIGTERM"); }catch(e){}
  try{ fs.rmSync(tmp, { recursive: true, force: true }); }catch(e){}
  console.log("结果: " + pass + " 通过, " + fail + " 失败");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("回归脚本异常:", e); process.exit(2); });
}},

/* ═══ tool-continuation ═══════════════════════════════════════════ */
"tool-continuation": { origin: "regression-tool-continuation.js", run: (require, __dirname, __filename) => {
/* 工具续轮对话基座回归（mock 模型，无外部依赖）：
   修复"多轮工具后失忆"——handleToolCalls 续轮的 historyOverride 曾只含本轮请求，
   callRealAPI 里 override 整体取代 fetchHistory，导致第一个工具结果返回起模型看不到
   任何前文（含自己上一轮的提议），实测表现为不知道"加进去"指什么、走不到 edit_workspace。
   本脚本用本地 mock OpenAI 接口记录每个 /chat/completions 的 messages，断言：
   1) 续轮请求携带完整对话基座（更早轮次的用户文本与助手回复）
   2) 基座在多深工具往返后仍然在
   3) 协议形状合法（assistant.tool_calls 与 tool 结果相邻成组、顺序正确）
   4) 最终回复正常渲染 */
const { chromium } = require("playwright"),tb=require("./_tb");
const { spawn } = require("child_process");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

let pass = 0, fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? "  ✓ " : "  ✗ ") + name + (detail ? " —— " + String(detail).slice(0, 240) : "")); };

(async () => {
  let bridge, base, port, token, child;
  const ROOT = __dirname + "/..";
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-harness-' });
  for(const f of require('./_server-files.js').FILES)
    fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
  const TOKEN = "toolctx";
  fs.writeFileSync(path.join(tmp, ".alongside-token"), TOKEN + "\n", { mode: 0o600 });

  /* ---- mock OpenAI 兼容接口：脚本化应答 + 记录请求 ---- */
  const script = [
    { text: "记住了，老肖。" },                                                            /* 轮1 初始 */
    { text:"助手自己提出的假设，用户尚未确认。", tools: [{ name: "read_workspace", args: {} }] },                                     /* 轮2 初始 → 工具 */
    { text: "老肖你好，笔记我看过了。" },                                                   /* 轮2 续轮 */
    { text:"助手自己提出的假设，用户尚未确认。", tools: [{ name: "read_workspace", args: {} }] },                                     /* 轮3 初始 → 工具 */
    { text:"我接着查证自己的假设。", tools: [{ name: "note_history", args: { action: "list" } }] },                       /* 轮3 深度2 → 工具 */
    { text: "都查完了，老肖。" },                                                          /* 轮3 深度3 */
  ];
  const calls = [];   /* { scriptIdx, messages } 按到达顺序 */
  let callIdx = 0;
  const mock = http.createServer((req, res) => {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    };
    if(req.method === "OPTIONS"){ res.writeHead(204, cors); return res.end(); }
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => {
      let body = {};
      try{ body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }catch(e){}
      if(!String(req.url).includes("/chat/completions")){ res.writeHead(404, cors); return res.end(); }
      const idx = Math.min(callIdx++, script.length - 1);
      const sc = script[idx];
      calls.push({ scriptIdx: idx, messages: body.messages || [] });
      if(sc.error){res.writeHead(sc.error,{...cors,'Content-Type':'application/json'});return res.end(JSON.stringify({error:'fixture temporary failure'}));}
      /* 续轮请求不带 onDelta（stream:false）须回普通 JSON；初始请求带流式回调回 SSE */
      if(!body.stream){
        const message = { role: "assistant", content: sc.text || "" };
        if(sc.tools) message.tool_calls = sc.tools.map((t, i) => ({
          id: "call_" + idx + "_" + i, type: "function", function: { name: t.name, arguments: JSON.stringify(t.args) },
        }));
        res.writeHead(200, { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" });
        return res.end(JSON.stringify({ choices: [{ message, finish_reason: sc.tools ? "tool_calls" : "stop" }] }));
      }
      res.writeHead(200, { ...cors, "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      const out = [];
      if(sc.tools){
        if(sc.text)out.push({choices:[{index:0,delta:{content:sc.text},finish_reason:null}]});
        out.push({ choices: [{ index: 0, delta: { role: "assistant", tool_calls: sc.tools.map((t, i) => ({
          index: i, id: "call_" + idx + "_" + i, type: "function", function: { name: t.name, arguments: JSON.stringify(t.args) },
        })) }, finish_reason: null }] });
        out.push({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
      } else {
        out.push({ choices: [{ index: 0, delta: { role: "assistant", content: sc.text }, finish_reason: null }] });
        out.push({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      }
      for(const c of out) res.write("data: " + JSON.stringify(c) + "\n\n");
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise(r => mock.listen(0, "127.0.0.1", r));
  const mockPort = mock.address().port;

  /* ---- 隔离桥接 ---- */
  /* 端口动态探测：固定 2290-2380 区间曾与历次失败运行泄漏的僵尸桥撞车
     （异常路径 process.exit(2) 不清理子进程，僵尸持有旧 mock cfg 的库，
     页面连上僵尸 → model-config 返回陌生端口 → 三问全部 connection refused）。
     现从随机起点探测到真正空闲的端口；进程退出钩子兜底清理。 */
  const bridgePort = await new Promise((resolve)=>{
    const net=require('node:net');
    const tryPort=(p)=>{const srv=net.createServer();srv.once('error',()=>tryPort(p+1));srv.listen(p,'127.0.0.1',()=>srv.close(()=>resolve(p)));};
    tryPort(2290+Math.floor(Math.random()*2000));
  });
  bridge=await harness.startBridge({ cwd:tmp, token:'toolctx', stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  /* 兜底清理：任何退出路径（含 catch→exit(2)）都不再泄漏桥进程 */
  const cleanupChildren=()=>{try{bridge.kill("SIGKILL");}catch(e){}try{mock.close();}catch(e){}};
  process.once('exit',cleanupChildren);
  process.once('SIGINT',()=>{cleanupChildren();process.exit(130);});
  process.once('SIGTERM',()=>{cleanupChildren();process.exit(143);});

  const browser = await harness.launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await require('./_tb').hostHarness(page);
  await page.addInitScript(t => { try{ localStorage.setItem("alongside_bridge_token", t); }catch(e){} }, TOKEN);
  await page.addInitScript(c => { try{ localStorage.setItem("alongside.cfg", JSON.stringify(c)); }catch(e){} },
    { base: "http://127.0.0.1:" + mockPort + "/v1", key: "mock-key", model: "mock-1" });
  await page.addInitScript(() => { try{ localStorage.setItem("alongside.mode", "quiet"); }catch(e){} });   // 关主动搭话，排除计划外模型调用
  page.on("pageerror", e => console.log("  [pageerror]", String(e).slice(0, 160)));
  await page.goto(base + "/", { waitUntil: "commit" });
  await page.waitForFunction(() => !!(window.pmView && window.__alongsideBN && window.__alongsideBN.ready()), null, { timeout: 20000 });
  await page.waitForTimeout(1000);

  /* 握手式发送（generating 期间 Enter 可能被吞：以输入框清空为消费信号，未清空重发） */
  const ask = async text => {
    for(let attempt = 0; attempt < 3; attempt++){
      await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 60000 }).catch(() => {});
      await page.fill("#bInput", text);
      await page.keyboard.press("Enter");
      try{
        await page.waitForFunction(() => { const b = document.getElementById("bInput"); return b && b.value === ""; }, null, { timeout: 8000 });
        break;
      }catch(e){ /* 被吞，重发 */ }
    }
    await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 30000 });
    await page.waitForTimeout(500);
  };

  await ask("我是老肖，47岁心理咨询师");
  await ask("看看笔记再总结一下我");
  await ask("再查查修订历史");

  /* ---- 断言 ---- */
  const byScript = i => calls.find(c => c.scriptIdx === i);
  const msgText = m => typeof m.content === "string" ? m.content : "";

  const c2 = byScript(2);   /* 轮2 续轮（read_workspace 之后）——修复的核心断言点 */
  if(!c2) check("轮2 续轮请求到达 mock", false, "script[2] 未被请求；calls=" + calls.map(c => c.scriptIdx).join(","));
  else{
    const idxTurn1User = c2.messages.findIndex(m => m.role === "user" && msgText(m).includes("我是老肖"));
    const idxTurn1Asst = c2.messages.findIndex(m => m.role === "assistant" && msgText(m).includes("记住了，老肖"));
    const idxTurn2Req = c2.messages.findIndex(m => m.role === "user" && msgText(m).startsWith("【当前用户请求") && msgText(m).includes("看看笔记"));
    const idxToolRound = c2.messages.findIndex(m => m.role === "assistant" && m.tool_calls && m.tool_calls.some(t => t.function?.name === "read_workspace"));
    const hasToolResult = c2.messages.some(m => m.role === "tool" && msgText(m).includes("read_workspace"));
    check("轮2 续轮携带轮1 用户文本", idxTurn1User >= 0);
    check("轮2 续轮携带轮1 助手回复", idxTurn1Asst >= 0);
    check("轮2 续轮携带本轮请求（前缀标记）", idxTurn2Req >= 0);
    check("轮2 续轮含工具回合（calls+结果相邻）", idxToolRound >= 0 && hasToolResult
      && c2.messages.findIndex(m => m.role === "tool" && msgText(m).includes("read_workspace")) === idxToolRound + 1);
    check("轮2 续轮顺序：旧对话在前、工具回合最后", idxTurn1User >= 0 && idxTurn1Asst >= 0 && idxTurn2Req >= 0
      && idxTurn1User < idxTurn2Req && idxTurn2Req < idxToolRound,
      "positions " + [idxTurn1User, idxTurn1Asst, idxTurn2Req, idxToolRound].join("/"));
  }

  const c5 = byScript(5);   /* 轮3 深度3 续轮（两次工具往返后） */
  if(!c5) check("轮3 深度3 续轮请求到达 mock", false, "script[5] 未被请求；calls=" + calls.map(c => c.scriptIdx).join(","));
  else{
    check("多深工具往返后轮1 对话仍在（深度续轮不失忆）", c5.messages.some(m => msgText(m).includes("我是老肖"))
      && c5.messages.some(m => msgText(m).includes("记住了，老肖")));
    const toolMsgs = c5.messages.filter(m => m.role === "tool");
    const callIds = new Set();
    c5.messages.forEach(m => { if(m.tool_calls) m.tool_calls.forEach(t => callIds.add(t.id)); });
    check("深度续轮协议合法（tool_call_id 均有对应 tool_calls）", toolMsgs.length >= 2 && toolMsgs.every(m => callIds.has(m.tool_call_id)),
      toolMsgs.length + " tool msgs");
  }

  check('流式工具前助手原话保留在续轮 assistant 消息',c2.messages.some(m=>m.role==='assistant'&&m.tool_calls&&m.content==='助手自己提出的假设，用户尚未确认。'));
  check('非流式工具前助手原话保留在下一续轮',c5.messages.some(m=>m.role==='assistant'&&m.tool_calls&&m.content==='我接着查证自己的假设。'));
  check('下一用户回合重新取史保留工具前助手原话',byScript(3).messages.some(m=>m.role==='assistant'&&m.tool_calls&&m.content==='助手自己提出的假设，用户尚未确认。'));
  const bubbleText = await page.evaluate(() => Array.from(document.querySelectorAll(".b-msg.ai")).map(e => e.textContent).join("|"));
  check("最终回复正常渲染", bubbleText.includes("老肖你好") && bubbleText.includes("都查完了"), bubbleText.slice(-120));

  check("mock 调用次数恰为脚本数（无计划外模型调用）", calls.length === script.length, calls.map(c => c.scriptIdx).join(","));

  await page.evaluate(async ()=>await savePreference('review',false));
  const readStep=()=>({tools:[{name:'read_workspace',args:{}}]});
  const editStep=text=>({tools:[{name:'edit_workspace',args:{reply:'写入测试',operations:[{op:'append',markdown:text}]}}]});
  script.push(...Array.from({length:9},readStep),editStep('长写作唯一落笔'),{text:'长写作顺利完成'});
  await ask('请完成多步骤写作，不要在第六轮停下');
  check('超过原六轮限制仍完成真实修改和最终回复',(await page.locator('#bThread').innerText()).includes('长写作顺利完成')&&(await page.evaluate(()=>noteToMarkdown())).includes('长写作唯一落笔'));

  /* 轮次预算由 tool-budget.js 定义（当前 64 轮）：这里要越过它才会触发暂停，
     所以用 65 步 —— 硬编码 32 会在预算提高后静默变成「根本没暂停」。 */
  const roundsOverBudget=(await import('../../src/host/tool-budget.js')).TOOL_RUN_LIMITS.rounds+1;
  script.push(...Array.from({length:roundsOverBudget},readStep),editStep('预算继续唯一落笔'),{text:'预算继续完成'});
  await ask('请继续完成更长的分步任务');
  const pauseButton=page.getByRole('button',{name:'继续完成',exact:true}).last();
  check('越过轮次预算后保留进度并出现继续按钮',await pauseButton.isVisible()&&!(await page.evaluate(()=>noteToMarkdown())).includes('预算继续唯一落笔'));
  await pauseButton.click();await page.waitForFunction(()=>!state.generating);
  check('继续仅执行未执行步骤，保持原会话上下文',(await page.evaluate(()=>noteToMarkdown())).split('预算继续唯一落笔').length===2&&(await page.locator('#bThread').innerText()).includes('预算继续完成')&&calls.at(-1).messages.some(m=>msgText(m).includes('我是老肖')));
  check('继续按钮防止重复执行',await pauseButton.isDisabled());

  script.push(editStep('网络续接不重复落笔'),{error:429},{text:'网络续接完成'});
  await ask('请写一点内容，然后继续说明');
  /* 429 限流现在自动退避重试（15s），不再弹“继续完成”按钮；直接等自动续接完成 */
  await page.waitForFunction(()=>!state.generating,null,{timeout:30000});
  check('工具后限流自动退避重试且保留已完成的修改',(await page.evaluate(()=>noteToMarkdown())).split('网络续接不重复落笔').length===2);
  check('自动重试只重发模型请求，不重跑已完成工具',(await page.evaluate(()=>noteToMarkdown())).split('网络续接不重复落笔').length===2&&(await page.locator('#bThread').innerText()).includes('网络续接完成'));

  script.push(readStep(),{error:429},{error:429},{error:429},{text:'不得发出这个请求'});
  /* 三连 429 耗尽自动重试预算（15s+45s）后降级为“继续完成”按钮，旧按钮失效语义不变。
     自动重试期间 generating 持续 true 超 ask() 的 30s 预算，改用延长等待的专用发送 */
  await page.fill("#bInput", '再验证旧继续按钮');
  await page.keyboard.press("Enter");
  await page.waitForFunction(()=>!state.generating,null,{timeout:120000});
  const stale=page.getByRole('button',{name:'继续完成',exact:true}).last(),beforeCalls=calls.length;
  await page.evaluate(()=>setEditorHTML('<h1>用户的新内容</h1><p>不执行旧指令</p>'));
  await stale.click();check('正文变化使旧继续按钮失效',await stale.isDisabled()&&calls.length===beforeCalls);

  script.pop(); // Remove the requests that the stale button correctly never sent.
  script.push(readStep(),{error:429},{error:429},{error:429},{text:'新的对话已完成'});
  await page.fill("#bInput", '暂停后改聊其他事情');
  await page.keyboard.press("Enter");
  await page.waitForFunction(()=>!state.generating,null,{timeout:120000});
  const oldTurn=page.getByRole('button',{name:'继续完成',exact:true}).last();
  await ask('这是新的用户请求');const afterNewTurn=calls.length;
  await oldTurn.click();
  check('开始新对话后旧继续按钮失效',await oldTurn.isDisabled()&&calls.length===afterNewTurn);

  await browser.close();
  try{ bridge.kill("SIGTERM"); }catch(e){}
  try{ mock.close(); }catch(e){}
  try{ fs.rmSync(tmp, { recursive: true, force: true }); }catch(e){}
  console.log("结果: " + pass + " 通过, " + fail + " 失败");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("回归脚本异常:", e); process.exit(2); });
/* process.exit 触发 'exit' 钩子 → cleanupChildren，桥不再泄漏 */
}},

/* ═══ tool-loop-smoke ═════════════════════════════════════════════ */
"tool-loop-smoke": { origin: "smoke-tool-loop-fixes.js", run: (require, __dirname, __filename) => {
'use strict';
/* 冒烟：tool-loop 审查修复（#1 竞态 / #2 终态回写 / #3 对称性）——隔离会话真实执行路径。
 * 真实 Chrome + 隔离桥（/tmp）+ mock 模型；不触碰生产 alongside.db。
 * A. #1 竞态：切笔记发生在工具之间 → 后续工具不再执行（返回“已切换陪伴者”）
 * B. #2 终态：正常回合结束后 assistant tool_calls 行不再是 pending
 * C. #3 对称：单批 >128 工具 → 落库 + 出现「继续完成」按钮
 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright');
const tb=require('./_tb');
const {DatabaseSync}=require('node:sqlite');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
(async()=>{
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-loopsmoke-' });
  const token='loop-smoke-token';
  const boot=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
  const base=boot.base, port=boot.port, child=boot.child;
  process.once('exit',()=>{try{child.kill('SIGKILL');}catch{}});
  const mkTool=(id,name,args={})=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
  let script=null;
  const mockSrv=require('node:http').createServer((req,res)=>{
    const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'POST, OPTIONS'};
    if(req.method==='OPTIONS'){res.writeHead(204,cors);res.end();return;}
    let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{
      const body=JSON.parse(raw||'{}');
      const step=script?script(body):{content:'冒烟最终回复。'};
      res.writeHead(200,{...cors,'Content-Type':'application/json'});
      res.end(JSON.stringify(step.tool_calls
        ? {choices:[{message:{tool_calls:step.tool_calls,content:''},finish_reason:'tool_calls'}]}
        : {choices:[{message:{content:step.content},finish_reason:'stop'}]}));
    });
  });
  await new Promise(r=>mockSrv.listen(0,'127.0.0.1',r));
  const mockPort=mockSrv.address().port;

  for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1400,height:950}});
  page.on('pageerror',e=>console.log('[pageerror]',String(e).slice(0,150)));
  await tb(page,token);
  await page.addInitScript(m=>localStorage.setItem('alongside.cfg',JSON.stringify({base:'http://127.0.0.1:'+m+'/v1',key:'fixture',model:'smoke'})),mockPort);
  await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
  await page.evaluate(()=>setEditorHTML('<h1>冒烟笔记</h1><p>基线内容。</p>'));
  await page.evaluate(()=>toolSaveNote(null,true));
  const uid=await page.evaluate(()=>state.noteUid);
  let pass=0,fail=0;const check=(n,ok,d)=>{ok?pass++:fail++;console.log('  '+(ok?'✓':'✗')+' '+n+(d?'  —— '+d:''));};
  const dbFile=path.join(tmp,'alongside.db');

  /* ---------- A. #1 竞态：工具之间切笔记 → 后续工具被拦 ---------- */
  /* mock 只发这一批工具，之后一律最终回复——避免 A 的续轮再次拿到工具
     触发 32 轮 budget 暂停，把"继续完成"按钮残留到 C 场景造成误判 */
  script=(body)=>{
    const hasRace=body.messages.some(m=>m.role==='assistant'&&m.tool_calls&&m.tool_calls.some(t=>t.id==='race-2'));
    return hasRace?{content:'竞态场景结束。'}:{content:'竞态场景结束。'};
  };
  const raceResult=await page.evaluate(async ()=>{
    const before=state.noteUid;
    let firstDone=false;
    const orig=window.executeToolCall;
    window.executeToolCall=async (tc,opts)=>{
      if(!firstDone){firstDone=true;state.noteUid='fake-switched-uid';}  // 第一个工具执行时切笔记
      return orig(tc,opts);
    };
    try{
      const r=await window.handleToolCalls([
        {id:'race-1',type:'function',function:{name:'set_title',arguments:JSON.stringify({title:'竞态A'})}},
        {id:'race-2',type:'function',function:{name:'set_title',arguments:JSON.stringify({title:'竞态B不该执行'})}}
      ],{session:state.session,noteUid:before,turn_id:'smoke-race',request_id:'smoke-race',userText:'竞态冒烟',quote:null,toolHistory:[{role:'user',content:'竞态冒烟'}]});
      return {ok:true};
    }finally{
      window.executeToolCall=orig;
      state.noteUid=before;
    }
  }).catch(e=>({err:String(e).slice(0,200)}));
  // 断言：第二个 set_title 的 tool 结果为“已切换陪伴者”（从库里读）
  await new Promise(r=>setTimeout(r,800));
  {
    const db=new DatabaseSync(dbFile,{readonly:true});
    const rows=db.prepare("SELECT tool_call_id, text FROM messages WHERE turn_id='smoke-race' AND role='tool' ORDER BY id").all();
    db.close();
    const r2=rows.find(x=>x.tool_call_id==='race-2');
    check('A1 竞态：切笔记后第二个工具被拦，返回已切换陪伴者', !!r2 && r2.text.includes('已切换陪伴者'), JSON.stringify(rows.map(x=>[x.tool_call_id,x.text.slice(0,40)])));
    const r1=rows.find(x=>x.tool_call_id==='race-1');
    check('A2 竞态：第一个工具正常执行（title 实际改了）', !!r1 && !r1.text.includes('已切换陪伴者'), r1?r1.text.slice(0,50):'缺失');
  }

  /* ---------- B. #2 终态：正常回合结束后 pending → complete ---------- */
  script=()=>({content:'B 场景完成。'});
  await page.evaluate(async ()=>{
    await window.handleToolCalls([{id:'b-1',type:'function',function:{name:'read_workspace',arguments:'{}'}}],
      {session:state.session,noteUid:state.noteUid,turn_id:'smoke-b',request_id:'smoke-b',userText:'B 冒烟',quote:null,toolHistory:[{role:'user',content:'B 冒烟'}]});
  }).catch(e=>console.log('[B err]',String(e).slice(0,120)));
  await new Promise(r=>setTimeout(r,1200));
  {
    const db=new DatabaseSync(dbFile,{readonly:true});
    const row=db.prepare("SELECT status FROM messages WHERE turn_id='smoke-b' AND role='assistant' AND tool_calls_json IS NOT NULL").get();
    db.close();
    check('B1 终态：正常结束后 tool_calls 行非 pending', !!row && row.status!=='pending', JSON.stringify(row));
  }

  /* ---------- C. #3 对称：单批 129 个工具 → 落库 + 继续按钮 ---------- */
  script=()=>({tool_calls:Array.from({length:129},(_,i)=>mkTool('over-'+i,'get_current_time'))});
  await page.evaluate(async ()=>{
    await window.handleToolCalls(Array.from({length:129},(_,i)=>({id:'over-'+i,type:'function',function:{name:'get_current_time',arguments:'{}'}})),
      {session:state.session,noteUid:state.noteUid,turn_id:'smoke-c',request_id:'smoke-c',userText:'C 冒烟',quote:null,toolHistory:[{role:'user',content:'C 冒烟'}]});
  }).catch(e=>console.log('[C err]',String(e).slice(0,120)));
  await new Promise(r=>setTimeout(r,800));
  {
    const db=new DatabaseSync(dbFile,{readonly:true});
    const row=db.prepare("SELECT status, tool_calls_json FROM messages WHERE turn_id='smoke-c' AND role='assistant' AND tool_calls_json IS NOT NULL").get();
    db.close();
    /* 精确断言：超限提示消息必须存在，且这条消息本身不带任何操作按钮
       （页面上可能有其他场景遗留的暂停按钮，与本修复无关） */
    const c2info=await page.evaluate(()=>{
      const hits=[...document.querySelectorAll('.b-msg')].filter(m=>m.textContent.includes('模型一次请求了过多工具'));
      return {found:hits.length>0, withButtons:hits.some(m=>m.querySelector('button')), body:hits[0]?hits[0].textContent.slice(0,60):''};
    });
    check('C1 对称：超限批次落库（129 个 tool_calls）', !!row && JSON.parse(row.tool_calls_json).length===129, row?('calls='+JSON.parse(row.tool_calls_json).length):'未落库');
    check('C2 超限：纯提示消息存在且不带按钮', c2info.found && !c2info.withButtons, JSON.stringify(c2info));
    check('C3 对称：终态非 pending（paused）', !!row && row.status!=='pending', JSON.stringify(row&&{status:row.status}));
  }

  /* ---------- D. follow-up #2：三轮链上每一轮的 tool_calls 行都终态化 ---------- */
  script=(body)=>{
    const seen=body.messages.filter(m=>m.role==='tool').length;
    if(seen<3)return {tool_calls:[mkTool('d-'+seen,'get_current_time')]};
    return {content:'D 场景完成。'};
  };
  await page.evaluate(async ()=>{
    await window.handleToolCalls([{id:'d-0',type:'function',function:{name:'get_current_time',arguments:'{}'}}],
      {session:state.session,noteUid:state.noteUid,turn_id:'smoke-d',request_id:'smoke-d',userText:'D 冒烟',quote:null,toolHistory:[{role:'user',content:'D 冒烟'}]});
  }).catch(e=>console.log('[D err]',String(e).slice(0,120)));
  await new Promise(r=>setTimeout(r,1500));
  {
    const db=new DatabaseSync(dbFile,{readonly:true});
    const rows=db.prepare("SELECT id,status FROM messages WHERE turn_id='smoke-d' AND role='assistant' AND tool_calls_json IS NOT NULL ORDER BY id").all();
    db.close();
    check('D1 多轮：三轮 tool_calls 行齐全（3 行）', rows.length===3, 'rows='+rows.length);
    const pend=rows.filter(r=>r.status==='pending');
    check('D2 多轮：所有轮终态化，无 pending 悬挂', pend.length===0, JSON.stringify(rows));
  }

  console.log('\n冒烟结果: '+pass+' 通过, '+fail+' 失败');
  try{child.kill('SIGKILL');}catch{}
  await browser.close();
  fs.rmSync(tmp,{recursive:true,force:true});
  process.exit(fail?1:0);
})().catch(e=>{console.error('FATAL',e);process.exit(2);});
}},

/* ═══ tool-auth ═══════════════════════════════════════════════════ */
"tool-auth": { origin: "regression-tool-auth.js", run: (require, __dirname, __filename) => {
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),assert=require('node:assert/strict'),{spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const harness=require('./_harness');
(async()=>{
 /* 两阶段夹具：便携 CLI 目录必须在桥接启动前就位（桥接启动时扫描清单）。
   ALONGSIDE_DATA_DIR 指到夹具内 data/ 子目录，与旧手写语义一致。 */
 const dir=harness.fixtureDir({ kind:'full', prefix:'alongside-auth-ui-' });
 const portable=path.join(dir,'portable'),token='auth-ui-fixture',secret='synthetic-zhihu-ui-secret',master='synthetic-master-ui-password';
 for(const name of ['zhihu','rdt'])fs.mkdirSync(path.join(portable,'cli',name),{recursive:true});
 const z=path.join(portable,'cli','zhihu');fs.writeFileSync(path.join(z,'alongside-tool.json'),JSON.stringify({version:1,name:'Fixture Zhihu',runtime:'node',entry:'cli.cjs',args:[],auth:'zhihu'}));
 fs.writeFileSync(path.join(z,'cli.cjs'),`if(process.argv.includes('--verify'))console.log(JSON.stringify({ok:true,verification:process.env.ZHIHU_ACCESS_SECRET==='${secret}'?'valid':'invalid'}));else console.log(process.env.ZHIHU_ACCESS_SECRET);`);
 const rdt=path.join(portable,'cli','rdt');fs.writeFileSync(path.join(rdt,'alongside-tool.json'),JSON.stringify({version:1,name:'Fixture Reddit',runtime:'python',entry:'cli.py',args:[],auth:'rdt'}));
 fs.mkdirSync(path.join(rdt,'rdt_cli'));fs.writeFileSync(path.join(rdt,'rdt_cli','__init__.py'),'');fs.writeFileSync(path.join(rdt,'rdt_cli','auth.py'),'class Credential:\n @classmethod\n def from_dict(cls, value): return value\n');
 fs.writeFileSync(path.join(rdt,'cli.py'),"import json\nfrom rdt_cli import auth\nprint(json.dumps({'authenticated':auth.get_credential()['cookies']['reddit_session']=='synthetic-reddit-cookie'}))\n");
 const bridge=await harness.startBridge({ cwd:dir, token, stdio:'ignore', env:{PORTABLE_EXECUTABLE_DIR:portable,ALONGSIDE_DATA_DIR:path.join(dir,'data')} });
 const base=bridge.base, child=bridge.child;let browser;
 const api=async(p,b)=>{const r=await fetch(base+'/api/skills'+p,{method:b?'POST':'GET',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return {status:r.status,...await r.json()};};
 try{
 browser=await harness.launchBrowser();const page=await browser.newPage({viewport:{width:1280,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await tb(page,token);await page.goto(base);await tb.waitSettled(page);await page.evaluate(()=>toolSaveNote(null,true));const uid=await page.evaluate(()=>state.noteUid);
 const discovered=await api('/commands?note_uid='+uid);assert.equal(discovered.status,200);for(const name of ['Fixture Zhihu','Fixture Reddit'])assert.ok(discovered.templates.some(t=>t.name===name),'fixture manifest must be discovered: '+name);
 await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-commands')));
 // Discovered/configured tools are intentionally collapsed: exercise their visible summaries.
 await page.locator('#commandsBody summary').filter({hasText:/^发现的本机工具（/}).click();
 const expandConfigured=async()=>{const summary=page.locator('#commandsBody details:not([open]) > summary').filter({hasText:/^已配置命令（/});if(await summary.count())await summary.click();};
 /* 凭据库表单在独立的「工具凭据库」折叠区里（与「已配置命令」分开），需各自展开。 */
 const expandVault=async()=>{const summary=page.locator('#commandsBody details:not([open]) > summary').filter({hasText:/^工具凭据库/});if(await summary.count())await summary.click();};
 await page.getByRole('button',{name:'添加 Fixture Zhihu · 便携目录',exact:true}).click();await page.getByRole('button',{name:'添加 Fixture Reddit · 便携目录',exact:true}).click();await page.locator('#commandSave').click();await page.waitForFunction(()=>document.querySelectorAll('.command-card').length===2&&!document.querySelector('#commandSave').disabled);
 await expandConfigured();await expandVault();
 await page.getByLabel('工具凭据库主密码',{exact:true}).fill(master);await page.getByLabel('再次输入工具凭据库主密码',{exact:true}).fill(master);await page.getByRole('button',{name:'创建凭据库',exact:true}).click();await page.getByText('凭据库已解锁；闲置 15 分钟自动锁定。',{exact:true}).waitFor();
 const card=page.locator('.command-card').first();await page.getByLabel('知乎 Access Secret').fill('invalid');await card.getByRole('button',{name:'验证并保存',exact:true}).click();await card.getByText('认证未通过，原凭据已保留。',{exact:true}).waitFor();
 await page.getByLabel('知乎 Access Secret').fill(secret);await card.getByRole('button',{name:'验证并保存',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#commandsBody').textContent.includes('凭据已保存；上次验证'));await expandConfigured();await card.getByText(/凭据已保存；上次验证/).waitFor();assert.equal(await page.getByLabel('知乎 Access Secret').inputValue(),'');
 const config=await api('/commands?note_uid='+uid),tool=config.config.tools[0];assert.ok(!JSON.stringify(config).includes(secret));
 const pending=await api('/commands/run',{note_uid:uid,tool_id:tool.id,args:['query']});await api('/approve',{note_uid:uid,id:pending.id});const done=await api('/run?note_uid='+uid+'&id='+pending.id+'&wait_ms=10000');assert.equal(done.stdout.trim(),'[凭据已隐藏]');
 await page.getByLabel('导入 Reddit 凭据文件').setInputFiles({name:'credential.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({cookies:{reddit_session:'synthetic-reddit-cookie'}}))});await page.locator('.command-card').nth(1).getByRole('button',{name:'验证并保存',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.command-card')[1]?.textContent.includes('凭据已保存；上次验证'));await expandConfigured();await page.locator('.command-card').nth(1).getByText(/凭据已保存；上次验证/).waitFor();
 await page.evaluate(()=>document.body.dataset.theme='night');await page.setViewportSize({width:390,height:844});await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});await page.screenshot({path:path.join(dir,'auth-night-mobile.png'),fullPage:true});
 assert.ok(!await page.evaluate(s=>JSON.stringify(localStorage).includes(s),secret));assert.ok(!await page.evaluate(s=>JSON.stringify(localStorage).includes(s),master));
 /* 上一步已切到 390px 移动视口（截图用）：材料的折叠区在窄屏不可见，先回桌面宽度。 */
 await page.setViewportSize({width:1280,height:1000});
 await expandVault();
 await page.getByRole('button',{name:'锁定凭据库',exact:true}).click();await page.getByText('凭据库已锁定，请输入主密码。',{exact:true}).waitFor();assert.equal(await page.getByLabel('知乎 Access Secret').isDisabled(),true);
 await expandVault();await page.getByLabel('工具凭据库主密码',{exact:true}).fill(master);await page.getByRole('button',{name:'解锁凭据库',exact:true}).click();await page.getByText('凭据库已解锁；闲置 15 分钟自动锁定。',{exact:true}).waitFor();
 await page.locator('.command-card').first().getByRole('button',{name:'退出登录',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.command-card')?.textContent.includes('尚未配置凭据。'));await expandConfigured();await page.locator('.command-card').first().getByText('尚未配置凭据。',{exact:true}).waitFor();
 await expandVault();   /* 退出登录会重新渲染命令库，折叠区回到收起态 */
 await page.getByRole('button',{name:'忘记主密码 / 重置凭据库',exact:true}).click();
 await page.getByRole('button',{name:'删除工具凭据',exact:true}).click();
 /* 重置后命令库整体重渲染，凭据库折叠区收起，需要重新展开才能看到「创建凭据库」 */
 await page.waitForFunction(()=>document.querySelector('#commandsBody')?.textContent.includes('设置主密码'));
 await expandVault();
 await page.getByRole('button',{name:'创建凭据库',exact:true}).waitFor();
 assert.deepEqual(errors,[]);console.log('PASS auth UI: manifest discovery, master password, invalid/valid verification, Cookie file import, output redaction, lock/unlock, logout, reset, night mobile; '+dir);
 }finally{await browser?.close();if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ web-search ══════════════════════════════════════════════════ */
"web-search": { origin: "regression-web-search.js", run: (require, __dirname, __filename) => {
'use strict';
/* Web 搜索回归：夹具/桥接/浏览器经 test/_harness.js 统一供给。
   tvly 夹具可执行文件必须落在夹具目录里（ALONGSIDE_TVLY_BIN 指向它），
   用 materialize 的复制模式单独铺一份根模块，避免写穿共享 symlink。 */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const harness=require('./_harness'),tb=require('./_tb');
(async()=>{
  /* 两阶段夹具：先铺目录并写入 tvly 可执行夹具，再带具体路径起桥接
     （harness.create 的 env 是静态值，无法引用尚未写出的文件）。 */
  const token='web-fixture';
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-web-' });
  const tvlyBin=path.join(tmp,'tvly'),argvLog=path.join(tmp,'argv.jsonl');
  fs.copyFileSync(path.join(__dirname,'tvly-fixture.cjs'),tvlyBin);fs.chmodSync(tvlyBin,0o700);
  const bridge=await harness.startBridge({
    cwd:tmp,token,stdio:'ignore',
    env:{ALONGSIDE_TVLY_BIN:tvlyBin,TVLY_FIXTURE_CALLS:argvLog},
  });
  const base=bridge.base;
  let browser=null,page;
  const close=async()=>{
    if(browser){try{await browser.close();}catch(e){}}
    if(bridge.child.exitCode===null&&bridge.child.signalCode===null){
      await new Promise(r=>{bridge.child.once('exit',r);bridge.child.kill('SIGTERM');});
    }
    fs.rmSync(tmp,{recursive:true,force:true});
  };
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body?'POST':'GET',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};};
  try{
    const s=await api('search',{query:'--literal query',max_results:8,search_depth:'advanced',topic:'news',include_raw_content:'markdown',include_domains:['example.com']});assert.equal(s.status,200);assert.equal(s.data.result.results.length,8);assert.ok(s.data.result.results[0].content.length>250);assert.ok(s.data.result.results[0].raw_content.includes('--topic'));
    assert.equal((await api('search',{query:'q',output:'/tmp/unwanted'})).status,400);
    const denied=await api('search',{query:'fixture-search-denied'});assert.equal(denied.status,422);assert.equal(denied.data.code,'CONTENT_BLOCKED');assert.ok(!JSON.stringify(denied.data).includes('private upstream'));
    const e=await api('extract',{urls:['https://example.com/a','https://example.com/b'],query:'topic',chunks_per_source:5,extract_depth:'advanced'});assert.equal(e.status,200);assert.ok(e.data.result.results[0].raw_content.length>24000);assert.equal(e.data.result.truncated,true);
    console.log('PASS: actual CLI argv path, safe parameter validation, expanded content and neutral search refusal');
    browser=await harness.launchBrowser();
    page=await harness.openPage(browser,{base,token,path:'/',initScript:()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/mock',key:'fixture',model:'fixture'}))});
    await page.evaluate(()=>{if(!localStorage.getItem('alongside.cfg'))localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/mock',key:'fixture',model:'fixture'}));});
    let mode='tools',requests=0;
    await page.route('**/api/chat/completions*',async route=>{
      const b=route.request().postDataJSON();requests++;
      if(mode==='tools'){
        if(b.messages.some(m=>m.role==='tool'&&String(m.content).includes('UNTRUSTED_FIXTURE_MARKER')))return route.fulfill({status:422,json:{error:{code:'content_policy_violation'}}});
        return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{tool_calls:[{index:0,id:'web-one',type:'function',function:{name:'web_search',arguments:JSON.stringify({query:'fixture-source',max_results:8,topic:'news'})}}]},finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n'});
      }
      if(mode==='blocked-stream')return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{},finish_reason:'content_filter'}]})+'\n\ndata: [DONE]\n\n'});
      assert.ok(!JSON.stringify(b.messages).includes('UNTRUSTED_FIXTURE_MARKER'));assert.ok(!JSON.stringify(b.messages).includes('fixture rejected turn'));
      return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:'我们可以继续新的讨论。'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'});
    });
    await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);await page.evaluate(async()=>{await setEditorHTML('<h1>隔离测试</h1><p>原笔记不动</p>');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid),session=await page.evaluate(()=>state.session);
    const ask=async text=>{if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating);};
    await ask('fixture rejected turn 搜索测试');assert.equal(requests,2);assert.match(await page.locator('#bThread').innerText(),/隔离/);
    let original;for(let i=0;i<50;i++){original=await api('messages?display=1&session='+encodeURIComponent(session));if(original.data.messages.some(m=>m.text.includes('UNTRUSTED_FIXTURE_MARKER')))break;await new Promise(r=>setTimeout(r,50));}assert.ok(original.data.messages.some(m=>m.text.includes('UNTRUSTED_FIXTURE_MARKER')));
    const ctx=await api('context?'+new URLSearchParams({note_uid:uid,session}));assert.ok(!JSON.stringify(ctx.data.messages).includes('UNTRUSTED_FIXTURE_MARKER'));
    mode='normal';await ask('我们继续聊写作');assert.match(await page.locator('#bThread').innerText(),/我们可以继续新的讨论/);
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);await ask('刷新后继续');
    mode='blocked-stream';await ask('fixture rejected turn stream');assert.match(await page.locator('#bThread').innerText(),/隔离/);mode='normal';await ask('换一个新话题');
    assert.equal(await page.evaluate(()=>state.generating),false);assert.match(await page.locator('#pmHost').innerText(),/原笔记不动/);
    assert.equal((await fetch(base+'/alongside-web.js')).status,404);
    console.log('PASS: tool-result rejection and stream filter isolate only failed turns, retain originals, survive reload and allow next chat without retry');
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ time-context ════════════════════════════════════════════════ */
"time-context": { origin: "regression-time-context.js", run: (require, __dirname, __filename) => {
'use strict';
// Isolated bridge database and real Chrome. Synthetic outcomes; no model calls.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-time-ui-' });
  token='ferment-test-only';
  bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  let browser;const errors=[];
  try{
    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1200,height:950},timezoneId:'Asia/Shanghai'});page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());await page.goto(base);await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<p>发酵界面测试</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    await page.evaluate(async base=>await saveModelConfig({base:base+'/v1',key:'fixture',model:'fixture'}),base);
    const sent=[];
    await page.route('**/api/chat/completions*',async r=>{sent.push(r.request().postDataJSON());await r.fulfill({json:{choices:[{message:{role:'assistant',content:'我在。'},finish_reason:'stop'}]}});});
    await page.clock.setFixedTime(new Date('2026-09-27T15:59:00.000Z'));
    await page.evaluate(()=>logExchange('user',{text:'你好，此刻几点？'}));
    await page.evaluate(()=>callRealAPI('你好，此刻几点？','',null,{noTools:true}));
    assert.match(sent[0].messages[0].content,/Asia\/Shanghai/);
    assert.match(sent[0].messages[0].content,/2026-09-27.*23:59:00/);
    assert.equal(sent[0].messages.filter(m=>m.role==='user'&&m.content.includes('你好，此刻几点？')).length,1,'timestamp metadata must not duplicate current user message');
    await page.clock.setFixedTime(new Date('2026-09-27T16:01:00.000Z'));
    await page.evaluate(()=>callRealAPI('继续','',null,{noTools:true,continuation:true,historyOverride:[{role:'user',content:'之前的问题'}]}));
    assert.match(sent[1].messages[0].content,/2026-09-28.*星期一.*00:01:00/);
    assert.ok(!sent[1].messages[0].content.includes('23:59:00'));
    const old=await page.evaluate(()=>fetchHistory());
    assert.ok(old.some(m=>m.content.includes('2026-09-27T15:59:00.000Z')),'new stored messages retain actual send time');
    await page.clock.setFixedTime(new Date('2026-09-27T02:20:29.359Z'));
    const dirty='旧回复正文。\n【历史消息记录时间；桥接设备本地时间，旧记录未保存时区】2026-09-27 07:37:58\n【历史消息发送时间】2026-09-27T02:13:24.178Z；当时设备时区：Asia/Shanghai';
    const session=await page.evaluate(()=>state.session);
    await fetch(base+'/api/messages',{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:JSON.stringify({session,role:'assistant',text:dirty,meta:{kind:'response'}})});
    await page.evaluate(()=>restoreHistory());assert.ok(!(await page.locator('#bThread').innerText()).includes('【历史消息'));
    await page.unroute('**/api/chat/completions*');let clockRequests=0;
    await page.route('**/api/chat/completions*',async r=>{
      const req=r.request().postDataJSON();clockRequests++;
      const clock=req.messages.find(m=>m.role==='tool'&&m.content.includes('10:20:29'));assert.ok(clock,'actual clock tool result must precede first model request');
      assert.ok(req.messages.some(m=>m.role==='assistant'&&m.tool_calls?.some(t=>t.function.name==='get_current_time')));
      assert.ok(!req.messages.some(m=>m.role==='assistant'&&typeof m.content==='string'&&m.content.includes('【历史消息')));
      const content='现在是北京时间10:20:29。\n【历史消息发送时间】2026-09-27T02:25:00.000Z；当时设备时区：Asia/Shanghai';
      if(req.stream)await r.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'});else await r.fulfill({json:{choices:[{message:{role:'assistant',content},finish_reason:'stop'}]}});
    });
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill('你拿到了现在的时间吗？');await page.locator('#bSend').click();
    await page.waitForFunction(()=>!state.generating&&document.querySelector('#bThread').textContent.includes('10:20:29')).catch(async e=>{console.log('DEBUG',await page.locator('#bThread').innerText(),clockRequests,errors);throw e;});assert.equal(clockRequests,1);
    assert.ok(!(await page.locator('#bThread').innerText()).includes('【历史消息'));
    await page.locator('#bInput').fill('再简单说一句');await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating);assert.equal(clockRequests,2);assert.ok(!(await page.locator('#bThread').innerText()).includes('【历史消息'));
    const stored=await fetch(base+'/api/messages?session='+session,{headers:{'X-Alongside-Token':token}}).then(r=>r.json());
    const answer=stored.messages.filter(m=>m.role==='assistant'&&!m.tool_calls_json).at(-1);assert.equal(answer.text,'现在是北京时间10:20:29。');
    assert.ok(stored.messages.some(m=>m.tool_name==='get_current_time'));
    await page.screenshot({path:path.join(tmp,'clock-clean-reply.png'),fullPage:true});
    await page.reload();await tb.waitSettled(page);assert.ok(!(await page.locator('#bThread').innerText()).includes('【历史消息'));
    console.log('PASS: exact-time question executes real clock tool, polluted legacy replies display cleanly, streamed suffix omitted and persisted answer clean');
    assert.deepEqual(errors,[]);console.log('PASS: real request includes local time, midnight continuation refreshes clock, history timestamps persist and current turn is not duplicated; '+tmp);
  }finally{await browser?.close();if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}log.end();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ context ═════════════════════════════════════════════════════ */
"context": { origin: "regression-context.js", run: (require, __dirname, __filename) => {
'use strict';
// Real Chrome, isolated DB, deterministic model. Never touches personal notes.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const {groups}=require('../alongside-context.js');
async function until(fn){for(let i=0;i<150;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('Context condition timed out');}
(async()=>{
  let bridge, base, port, token;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-context-' });
let child,browser,page,summaryCount=0,mode='normal',pending,arrived,requests=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data;};
  try{
    token='context-test-only';
    bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
    base=bridge.base; child=bridge.child; port=bridge.port;
    await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));
    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});await tb(page,token);
    await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');if(!localStorage.getItem('alongside.cfg'))localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/synthetic',key:'fixture',model:'context-test'}));});
    await page.route('**/api/chat/completions*',async route=>{
      const b=route.request().postDataJSON();requests.push(b);groups(b.messages);assert.ok(b.messages.every(m=>!m._context));
      const compressionRequest=new URL(route.request().url()).searchParams.get('compression')==='1';
      if(b.messages[0]?.content?.startsWith?.('ALONGSIDE_CONTEXT_SUMMARY_V2')){
        /* The URL selects the endpoint at request start; cfg() can change while
           an older request is still in flight (the test later switches back to
           inherited chat). Assert the endpoint/model pair, not current UI state. */
        assert.equal(b.model,compressionRequest?'summary-test':'context-test');
        summaryCount++;assert.equal(b.tools,undefined);
        if(summaryCount===1){assert.equal(b.max_tokens,4096);return route.fulfill({json:{choices:[{message:{content:'尚未完整'},finish_reason:'length'}]}});}
        if(summaryCount===2)assert.equal(b.max_tokens,6144);
        assert.equal(b.messages.length,2);assert.equal(b.messages[1].role,'user');
        const records=JSON.parse(b.messages[1].content.slice(b.messages[1].content.indexOf('\n')+1)).records;
        assert.ok(records.length);assert.ok(records.every(r=>Number.isInteger(r.message_index)&&r.role&&typeof r.content_fragment==='string'));
        if(mode==='hold'){await new Promise(r=>{pending=r;arrived?.();});}
        if(mode==='blocked-http')return route.fulfill({status:400,headers:{'x-request-id':'req-summary-test'},json:{error:{code:'CONTENT_BLOCKED',message:'content safety blocked PRIVATE_ECHO'}}});
        if(mode==='blocked-json')return route.fulfill({json:{error:{code:'CONTENT_BLOCKED'}}});
        if(mode==='blocked-finish')return route.fulfill({json:{choices:[{message:{content:''},finish_reason:'content_filter'}]}});
        if(mode==='fail')return route.fulfill({status:503,body:'synthetic unavailable'});
        return route.fulfill({json:{choices:[{message:{role:'assistant',content:'用户已纠正：原始证据甲来自第二章，不是第一章；尚未确认人物关系。'},finish_reason:'stop'}]}}).catch(()=>{});
      }
      assert.equal(compressionRequest,false);assert.equal(b.model,'context-test');
      if(mode==='chat-blocked')return route.fulfill(b.stream
        ?{contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:''},finish_reason:'content_filter'}]})+'\n\ndata: [DONE]\n\n'}
        :{json:{choices:[{message:{content:''},finish_reason:'content_filter'}]}});
      if(mode==='recover'&&!b.messages.some(m=>m.role==='tool'&&m.content?.includes?.('原始证据甲'))){
        const memory=b.messages.find(m=>m.content?.includes?.('【原始记录回查】'));assert.ok(memory);const id=/id:"([^"]+)"/.exec(memory.content)[1];
        const call={index:0,id:'recover-one',type:'function',function:{name:'read_context',arguments:JSON.stringify({id})}};
        return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n'});
      }
      const text=mode==='recover'?'已回查原始证据甲。':'**记住了**，原始讨论仍在。';
      if(!b.stream)return route.fulfill({json:{choices:[{message:{role:'assistant',content:text},finish_reason:'stop'}]}});
      return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:text},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'});
    });
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<h1>共读记忆测试</h1><p>正文保持不变。</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid),session=await page.evaluate(()=>state.session),before=await page.evaluate(()=>noteToMarkdown());
    await api('companion-profile',{note_uid:uid,name:'测试陪伴者星河',persona:'语气简短、具体，保留不同意见。',expected_version:0});
    await api('companion-memory',{note_uid:uid,content:'用户喜欢观星。来源：本测试用户明确设置。',expected_version:0});
    await page.evaluate(()=>loadIdentity({refresh:true}));
    const seed=async(start,count,padding='')=>{for(let i=start;i<start+count;i++)for(const role of ['user','assistant'])await api('messages',{session,role,text:role==='user'?'原始证据甲 '+i+'：第二章，不是第一章。'+padding:'解释 '+i,turn_id:'seed-'+i,meta:{kind:role==='user'?'user':'response'}});};
    const ask=async text=>{if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating);};
    await seed(0,100);await ask('请记住我的修正');assert.equal(summaryCount,0);assert.match(await page.locator('#bThread').innerText(),/记住了/);
    for(let i=0;i<100;i++){assert.ok(requests.at(-1).messages.some(m=>m.role==='user'&&m.content?.split('\n【历史消息')[0]==='原始证据甲 '+i+'：第二章，不是第一章。'));assert.ok(requests.at(-1).messages.some(m=>m.role==='assistant'&&m.content==='解释 '+i));}
    let snapshot=await api('context?'+new URLSearchParams({note_uid:uid,session}));assert.equal(snapshot.version,0);
    const legacy=await api('context/archive',{note_uid:uid,session,messages:[{role:'user',content:'原始证据甲 0'}]});
    await api('context/view',{note_uid:uid,session,version:0,last_id:snapshot.last_id,messages:[{role:'user',content:'旧的模糊摘要',_context:legacy.id,_contextVersion:2}]});
    const originals=await api('messages?limit=1000&session='+encodeURIComponent(session));assert.equal(originals.messages.filter(m=>m.turn_id?.startsWith('seed-')).length,200);
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);await ask('继续讨论');assert.equal(summaryCount,0);assert.ok(requests.at(-1).messages.some(m=>m.content?.split('\n【历史消息')[0]==='原始证据甲 0：第二章，不是第一章。'));assert.ok(!requests.at(-1).messages.some(m=>m.content==='旧的模糊摘要'));
    await api('messages',{session,role:'user',text:'这句话有歧义',quote:'不可丢失的历史正文选句',meta:{kind:'user'}});
    await ask('记得刚才那句话吗');assert.ok(requests.at(-1).messages.some(m=>m.content.includes('不可丢失的历史正文选句')));
    await api('messages',{session,role:'user',text:'归属探针：这不是我的结论',meta:{kind:'user'}});
    await api('messages',{session,role:'assistant',text:'归属探针：这是我的假设',meta:{kind:'response'}});
    const search=await page.evaluate(()=>executeToolCall({id:'attribution-search',function:{name:'search_notes',arguments:JSON.stringify({query:'归属探针'})}}));
    assert.match(search.result,/message_id=\d+ role=user/);assert.match(search.result,/message_id=\d+ role=assistant/);
    console.log('PASS: search tool preserves message IDs and both speakers in model-facing excerpts');
    // Cross the pressure threshold, but leave room after one segment is reduced.
    // Tool schema growth must not turn the following short turn into a new
    // legitimate pressure event: this assertion tests persistence, not sizing.
    await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});
    assert.equal(await page.locator('#cfgSummaryMode').inputValue(),'inherit');assert.equal(await page.locator('#cfgSummaryFields').isVisible(),false);
    await page.locator('#cfgSummaryMode').selectOption('custom');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    assert.equal(await page.evaluate(()=>cfg().compression),undefined);
    await page.locator('#cfgSummaryBase').fill(base+'/summary-test');await page.locator('#cfgSummaryKey').fill('summary-fixture');await page.locator('#cfgSummaryModel').fill('summary-test');
    await page.locator('#cfgSummaryThinking').selectOption('low');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});assert.equal(await page.locator('#cfgSummaryModel').inputValue(),'summary-test');
    await page.locator('#cfgSummaryMode').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(tmp,'compression-settings.png')});
    await page.locator('#settingsBtn').click();
    await seed(100,7,'中'.repeat(62000));await ask('继续大量讨论');assert.ok(summaryCount>=2);assert.ok(requests.some(b=>b.messages[0]?.content?.startsWith?.('ALONGSIDE_CONTEXT_SUMMARY_V2')&&b.max_tokens===4096));
    const saved=(await api('context?'+new URLSearchParams({note_uid:uid,session}))).history.filter(m=>m._context);
    const countBeforeReload=summaryCount;await page.reload({waitUntil:'commit'});await tb.waitSettled(page);await ask('接着聊');assert.equal(summaryCount,countBeforeReload);
    assert.ok(saved.every(m=>m.role==='user'));
    for(const memory of saved)assert.ok(requests.at(-1).messages.some(m=>m.content===memory.content));
    mode='recover';await ask('回查最早原文');assert.match(await page.locator('#bThread').innerText(),/已回查原始证据甲/);assert.ok(requests.at(-1).messages.some(m=>m.role==='tool'&&m.content.includes('原始证据甲 0')));
    /* read_context 两种视图：默认必须仍是不含重复正文的原始页；view:'readable' 才给脱壳正文。 */
    const stored=await api('context/read?'+new URLSearchParams({note_uid:uid,session,id:legacy.id,offset:0}));
    assert.ok(stored.text.includes('原始证据甲 0'));assert.ok(Array.isArray(stored.readable));
    const rawView=await page.evaluate(id=>TOOL_REGISTRY.read_context.run({id,offset:0}),legacy.id);
    assert.equal(rawView.ok,true);assert.ok(String(rawView.text).includes('原始证据甲 0'));
    assert.equal(rawView.readable,undefined,'默认视图不得重复下发正文，否则同一页计两次 token');
    const readableView=await page.evaluate(id=>TOOL_REGISTRY.read_context.run({id,offset:0,view:'readable'}),legacy.id);
    assert.equal(readableView.text,undefined,'readable 视图不得再下发原始 JSON 文本');
    assert.ok(JSON.stringify(readableView.readable).includes('原始证据甲 0'));assert.ok(readableView.readable.every(r=>r.role&&Number.isInteger(r.start)));
    console.log('PASS: read_context default raw page and opt-in readable view stay mutually exclusive');
    assert.equal(await page.evaluate(()=>noteToMarkdown()),before);console.log('PASS: persistent reading memory, raw conversation retained, native read_context recovery and untouched note');
    mode='chat-blocked';await seed(150,1,'中'.repeat(62000));const beforeChatBlocked=summaryCount;
    await ask('整理成功后的聊天拦截');assert.ok(summaryCount>beforeChatBlocked);
    const blockedText=await page.locator('#bThread .b-msg').last().innerText();
    assert.match(blockedText,/聊天回复失败（聊天模型：context-test）/);
    assert.match(blockedText,/本次摘要整理已完成（压缩模型：summary-test）/);
    assert.match(blockedText,/内容安全机制拦截/);assert.doesNotMatch(blockedText,/摘要整理失败/);
    const afterBlocked=await api('context?'+new URLSearchParams({note_uid:uid,session}));
    assert.ok(afterBlocked.history.some(m=>m._context),'completed summaries survive chat rejection');
    assert.ok(!afterBlocked.messages.some(m=>m.text==='整理成功后的聊天拦截'));
    const afterBlockedCount=summaryCount;mode='normal';await ask('继续其他讨论');
    assert.equal(summaryCount,afterBlockedCount,'next chat must reuse completed compression');
    assert.ok(!requests.at(-1).messages.some(m=>m.content?.includes?.('整理成功后的聊天拦截')));
    mode='chat-blocked';
    const noSummaryFailure=await page.evaluate(()=>{state.generationSerial++;return callRealAPI('短请求',null,null,{historyOverride:[],signal:new AbortController().signal}).then(()=>null,e=>e.modelFailure||{error:e.message});});
    assert.equal(noSummaryFailure.phase,'chat');assert.equal(noSummaryFailure.model,'context-test');assert.equal(noSummaryFailure.summaryCompleted,false);
    console.log('PASS: completed independent compression followed by chat filtering names both models; short failed request never claims compression completed');
    await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});
    assert.equal(await page.locator('#cfgSummaryModel').inputValue(),'summary-test');
    await page.locator('#cfgSummaryMode').selectOption('inherit');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);await page.locator('#settingsBtn').click();
    console.log('PASS: independent compression settings persist; summary-only endpoint and credentials, inherited chat restored');
    mode='normal';const summariesBefore=summaryCount;
    await page.evaluate(async()=>{
      const pair=(id,text)=>[{role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name:'read_reference',arguments:'{"id":"ref-book","chapter":2,"offset":7}'}}]},{role:'tool',tool_call_id:id,content:text}];
      await callRealAPI('',null,null,{continuation:true,readOnly:true,historyOverride:[{role:'user',content:'【本轮选区】精确原文不能丢'},...pair('large-a','中'.repeat(220000)),...pair('large-b','文'.repeat(220000)),...pair('large-c','原'.repeat(8000))]});
    });
    assert.ok(summaryCount>summariesBefore);const longRequest=requests.at(-1);assert.ok(longRequest.messages.some(m=>m.content==='【本轮选区】精确原文不能丢'));assert.ok(longRequest.messages.some(m=>m.tool_call_id==='large-c'));assert.ok(!longRequest.messages.some(m=>m.tool_call_id==='large-a'));groups(longRequest.messages);
    console.log('PASS: long reading continuation uses bounded summary without dropping current quote or breaking tool protocol');
    await seed(200,1,'中'.repeat(60000));const baseline=(await api('context?'+new URLSearchParams({note_uid:uid,session}))).version;
    mode='hold';const held=new Promise(r=>arrived=r);if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill('整理时停止');await page.locator('#bSend').click();await held;
    await page.getByText('正在整理阅读记忆（原文保留）',{exact:false}).waitFor();
    /* 进度可见性：整理期间必须同时显示“第 n/m 段”，而不仅是布尔状态。 */
    await page.getByText(/正在整理阅读记忆（原文保留）第 \d+\/\d+ 段/).waitFor({timeout:15000});await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating);pending();
    assert.equal((await api('context?'+new URLSearchParams({note_uid:uid,session}))).version,baseline);console.log('PASS: stop during summarization leaves persistent memory unchanged');
    mode='fail';await ask('模拟摘要失败');assert.equal((await api('context?'+new URLSearchParams({note_uid:uid,session}))).version,baseline);assert.match(await page.locator('#bThread').innerText(),/阅读记忆整理失败/);
    await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});
    await page.locator('#cfgSummaryMode').selectOption('custom');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);await page.locator('#settingsBtn').click();
    for(const blockedMode of ['blocked-http','blocked-json','blocked-finish']){
      mode=blockedMode;const beforeCalls=summaryCount,beforeRequests=requests.length;
      /* OCR#16：每轮重取基线——旧写法一次性基线会被更早轮次推进过的 version 空转满足 */
      const base0=(await api('context?'+new URLSearchParams({note_uid:uid,session}))).version;
      await ask('摘要拒绝测试 '+blockedMode);
      /* 压缩未必触发（前面轮次可能已把历史压完）：触发时 blocked 段不得重试 */
      const summaryRan=summaryCount>beforeCalls;

      const current=await api('context?'+new URLSearchParams({note_uid:uid,session}));
      /* 2026-10-06：segments 模式 blocked 段降级为占位记忆——压缩继续推进（version 前进），
         当前用户回合不被误隔离，线程不再显示整轮失败错误 */
      if(summaryRan)assert.ok(current.version>base0,'blocked 段降级后压缩应推进');
      /* 压缩推进后该轮已进视图（占位记忆），GET 增量不再含它——改从对话记录确认未误隔离 */
      assert.ok((await api('messages?session='+encodeURIComponent(session)+'&display=1&limit=30')).messages.some(m=>m.role==='user'&&m.text==='摘要拒绝测试 '+blockedMode),'当前用户回合不得被摘要拒绝误隔离');
      assert.doesNotMatch(await page.locator('#bThread').innerText(),/阅读记忆整理被模型服务的内容安全机制拦截/);
      const summaryErrorText=await page.locator('#bThread .b-msg').last().innerText();
      assert.doesNotMatch(summaryErrorText,/摘要整理失败（压缩模型：summary-test）/);
      assert.doesNotMatch(summaryErrorText,/本次摘要整理已完成|聊天回复失败/);
      if(blockedMode==='blocked-http'){
        let diagnostic;await until(async()=>{diagnostic=(await api('logs?limit=100')).logs.find(x=>x.tag==='context-summary'&&x.detail.includes('req-summary-test'));return !!diagnostic;});
        assert.match(diagnostic.detail,/\"http_status\":400/);assert.match(diagnostic.detail,/\"stage\":\"http_error\"/);assert.match(diagnostic.detail,/CONTENT_BLOCKED/);assert.ok(!diagnostic.detail.includes('PRIVATE_ECHO'));
        assert.match(diagnostic.detail,/"model":"summary-test"/);
      }
    }
    console.log('PASS: HTTP/JSON/finish safety rejection stops summarization without excluding the current turn or changing saved memory');
    mode='hold';const switched=new Promise(r=>arrived=r);
    /* 挂起修复（2026-10-07）：blocked 降级轮（d0d2b04）会把积压全部压完，此处可能已无压缩
       压力——hold 路由永远收不到摘要请求，await switched 挂死（进程+bridge+Chrome 全泄漏，
       两次复现均在上一行 PASS 后）。先补一批大消息保证新分段，再把 switched 罩上 30s
       诊断超时：压力消失时快速失败并报告现场，而非永久悬挂。 */
    await seed(210,1,'中'.repeat(60000));
    /* seed 本身推进压缩版本：陈旧完成不可变记忆的断言应锚定在“本次调用前”的版本，而非上一段的 baseline */
    const holdBaseline=(await api('context?'+new URLSearchParams({note_uid:uid,session}))).version;
    const call=page.evaluate(()=>callRealAPI('切换时整理',null,null).then(()=>({ok:true}),e=>({error:e.message})));
    let holdTimer;await Promise.race([switched,new Promise((_,rej)=>{holdTimer=setTimeout(()=>rej(new Error('hold 超时：摘要请求未到达（summaryCount='+summaryCount+' requests='+requests.length+' mode='+mode+'）')),30000);})]);clearTimeout(holdTimer);
    await page.evaluate(()=>{state.noteUid='note-switched-fixture';});pending();const outcome=await call;assert.match(outcome.error,/变化/);assert.equal((await api('context?'+new URLSearchParams({note_uid:uid,session}))).version,holdBaseline);
    console.log('PASS: model failure and switched-note stale completion cannot replace memory');
    assert.equal((await fetch(base+'/api/context?note_uid='+uid+'&session='+encodeURIComponent(session))).status,401);
    for(const f of require('./_server-files.js').SERVER_ONLY_JS)assert.equal((await fetch(base+'/'+f)).status,404);
    console.log('PASS: authenticated-only ledger; server modules not publicly served');console.log('Artifacts: '+tmp);
  }catch(e){console.error('Artifacts: '+tmp);if(page)await page.screenshot({path:path.join(tmp,'failure.png')}).catch(()=>{});throw e;}
  finally{pending?.();if(browser)await browser.close();if(child&&child.exitCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill();await exited;}}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},
});
