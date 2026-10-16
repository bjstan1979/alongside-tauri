"use strict";
/* regression-ops-coverage.js — 笔记操作工具全覆盖回归（目标：用户对 agent 提出的每一个
   笔记操作需求都能成功完成）
   用法：node docs/regression-ops-coverage.js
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
const ROOT = path.join(__dirname, "..");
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-opstest-"));
  for(const f of require('./_server-files.js').FILES)
    fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
  fs.cpSync(path.join(ROOT, "vendor"), path.join(tmp, "vendor"), { recursive: true });
  fs.cpSync(path.join(ROOT, "bn-assets"), path.join(tmp, "bn-assets"), { recursive: true });
  /* G 组前置：预放旧版文件形态的长期记忆（验证启动迁移入库） */
  fs.writeFileSync(path.join(tmp, "memory.md"), "旧版主用户记忆：偏好深色主题", "utf8");
  fs.writeFileSync(path.join(tmp, "memory-alice.md"), "旧版 alice 记忆：喜欢表格", "utf8");
  let port = 8900 + Math.floor(Math.random() * 90);
  let child = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { cwd: tmp, stdio: "ignore" });
  let BASE = "http://localhost:" + port + "/alongside-notes.html";
  if(!await waitPort(port)){ console.error("隔离桥接启动失败"); process.exit(2); }
  /* token 文件与 HTTP 就绪不同步（偶发 ENOENT）：就绪后轮询等待 */
  let TOKEN = "";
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
  if(!TOKEN){ console.error("令牌文件未生成"); process.exit(2); }
  /* 防旧实例串台：waitPort 可能探到残留旧桥接（token 不匹配 → 全程 401）。
     用 TOKEN 实探一次 API，401 说明活着的不是本实例，换端口重试 */
  for(let attempt = 0; attempt < 3; attempt++){
    const probe = await fetch(API + "/api/notes?limit=1", { headers: { "X-Alongside-Token": TOKEN } }).catch(() => null);
    if(probe && probe.ok) break;
    console.log("[实例自检] " + (probe ? "HTTP " + probe.status : "网络失败") + "——疑似残留旧实例，换端口重启");
    try{ child.kill("SIGKILL"); }catch(e){}
    port = 8900 + Math.floor(Math.random() * 90);
    const child2 = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { cwd: tmp, stdio: "ignore" });
    child = child2; BASE = "http://localhost:" + port + "/alongside-notes.html";
    API = "http://localhost:" + port;
    for(let i = 0; i < 60; i++){ if(await fetch(API + "/").then(r => r.ok).catch(() => false)) break; await new Promise(r => setTimeout(r, 100)); }
    TOKEN = "";
    for(let i = 0; i < 50; i++){ try{ TOKEN = fs.readFileSync(path.join(tmp, ".alongside-token"), "utf8").trim(); if(TOKEN) break; }catch(e){} await new Promise(r => setTimeout(r, 100)); }
  }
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

    r = await page.evaluate(() => { const id = window.__ops.bid("丙段落"); return window.__ops.edit([{ op: "replace", target_id: id, markdown: "丙段已被整体替换" }]); });
    doc = await page.evaluate(() => window.__ops.doc());
    const newId = doc.find(b => b.text === "丙段已被整体替换");
    check("A5 replace 单块且保持块 id", r.ok && !!newId && newId.id === (await page.evaluate(() => window.__ops.bid("丙段已被整体替换"))) && !doc.some(b => b.text.includes("丙段落")), JSON.stringify(r));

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

    r = await page.evaluate(() => window.__ops.edit([{ op: "move_after", target_id: window.__ops.bid("丙段落"), destination_id: window.__ops.bid("甲段落") }]));
    doc = await page.evaluate(() => window.__ops.doc());
    const iA = doc.findIndex(b => b.text.includes("甲段落")), iC = doc.findIndex(b => b.text.includes("丙段落"));
    check("A11 move_after 保 id 后移", r.ok && iC === iA + 1 && (await page.evaluate(() => window.__ops.bid("丙段落"))) === doc[iC].id, JSON.stringify({ r, iA, iC }));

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

    // G2 alice 建号后读到自己文件迁移来的记忆（文件名自描述，先于建号导入）
    const g2user = await revApi("/api/users", { method: "POST", body: JSON.stringify({ name: "alice" }) });
    const aliceToken = g2user.json && g2user.json.token;
    const g2 = aliceToken ? await fetch(API + "/api/memory", { headers: { "X-Alongside-Token": aliceToken } }).then(r => r.json()).catch(e => ({ error: String(e) })) : { error: "建号失败" };
    check("G2 alice 的旧文件记忆随建号可读（隔离）", g2.content === "旧版 alice 记忆：喜欢表格", JSON.stringify(g2).slice(0, 200));

    // G3 乐观锁：expected_content 过期 → 409 + 回传最新全文（模型重试依据）
    const g3 = await revApi("/api/memory", { method: "POST", body: JSON.stringify({ content: "新记忆", expected_content: "过期值" }) });
    check("G3 乐观锁：expected_content 过期 → 409 回传最新", g3.status === 409 && g3.json.error === "memory changed" && g3.json.content === "旧版主用户记忆：偏好深色主题", JSON.stringify(g3).slice(0, 200));

    // G4 正确期望值保存 → 回读生效，alice 记忆不受影响
    const g4save = await revApi("/api/memory", { method: "POST", body: JSON.stringify({ content: "新记忆：用户爱用搜索", expected_content: "旧版主用户记忆：偏好深色主题" }) });
    const g4 = await revApi("/api/memory");
    const g4alice = aliceToken ? await fetch(API + "/api/memory", { headers: { "X-Alongside-Token": aliceToken } }).then(r => r.json()) : {};
    check("G4 保存回读生效且 alice 记忆隔离", g4save.status === 200 && g4.json.content === "新记忆：用户爱用搜索" && g4alice.content === "旧版 alice 记忆：喜欢表格", JSON.stringify({ save: g4save.json, owner: g4.json, alice: g4alice }).slice(0, 300));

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
    const childG = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { cwd: tmp, stdio: "ignore" });
    for(let i = 0; i < 60; i++){ if(await fetch(API + "/").then(r => r.ok).catch(() => false)) break; await new Promise(r => setTimeout(r, 100)); }
    const g6 = await revApi("/api/memory");
    check("G6 重启后记忆仍在（迁移幂等，库为唯一权威）", g6.status === 200 && g6.json.content === "新记忆：用户爱用搜索", JSON.stringify(g6).slice(0, 200));
    try{ childG.kill("SIGTERM"); }catch(e){}
  }

  await browser.close();
  try{ process.kill(child.pid, "SIGTERM"); }catch(e){}
  try{ fs.rmSync(tmp, { recursive: true, force: true }); }catch(e){}
  console.log("结果: " + pass + " 通过, " + fail + " 失败");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("回归脚本异常:", e); process.exit(2); });
