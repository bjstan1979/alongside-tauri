#!/usr/bin/env node
/* 回归：审阅模式提案期间插入媒体块（2026-10-01 第31页插图丢失事故）
 *
 * 事故链：edit_workspace 建立提案 → 编辑守卫(allowedIds=agent 动过的块)生效 →
 *   insert_image 的 insertBlocks 落点命中允许集外的块（文末追加时是 BN 尾随空段）
 *   → transaction 被守卫 filterTransaction 静默拒绝 → BN 不抛错 → 工具谎报成功。
 * 修复：insert_image/insert_audio/set_title 在变异前先 confirmProposal 转正旧提案
 *   （守卫解除），再执行插入——与 edit_workspace 开头同一防线。
 *
 * 断言：
 *   A. 模拟图生成端点 + 审阅模式(review:true)下：edit_workspace(append) 建提案后
 *      insert_image(anchor=占位块)——图片块必须真的出现在工作区且随提案应用落库。
 *   B. 直接模式(review:false)不受影响。
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { chromium } = require("playwright");
const tb = require("./_tb");

/* 1x1 PNG */
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==";

(async () => {
  let pass = 0, fail = 0;
  const check = (name, ok) => { ok ? pass++ : fail++; console.log("  " + (ok ? "✓" : "✗") + " " + name); };

  /* 隔离桥：随机空闲端口 + 显式令牌（同 media-review 模式） */
  const net = require("node:net");
  const port = await new Promise(r => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const BASE = "http://127.0.0.1:" + port;
  const token = "media-guard-fixture";

  const src = path.resolve(__dirname, "..");   /* 仓库根，不硬编码绝对路径（H11：其他 checkout 上 ENOENT→exit(2)） */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-imgguard-"));
  for (const f of fs.readdirSync(src).filter(f => /^alongside-.*\.(?:js|css|html)$/.test(f)))
    fs.copyFileSync(path.join(src, f), path.join(tmp, f));
  for (const d of ["vendor", "bn-assets"]) fs.cpSync(path.join(src, d), path.join(tmp, d), { recursive: true });

  const bridge = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { cwd: tmp, env: { ...process.env, ALONGSIDE_HOST: "127.0.0.1", ALONGSIDE_TOKEN: token }, stdio: "ignore" });
  const cleanup = () => { try { bridge.kill("SIGKILL"); } catch {} try { mock.close(); } catch {} };
  process.once("exit", cleanup);
  process.once("SIGINT", () => { cleanup(); process.exit(130); });
  process.once("SIGTERM", () => { cleanup(); process.exit(143); });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(BASE + "/")).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }

  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  page.on("pageerror", e => console.log("  [pageerror]", String(e).slice(0, 150)));
  await tb(page, token);
  await page.addInitScript(() => { window.__ALONGSIDE_TEST_HOOK__ = b => Object.defineProperties(window, Object.getOwnPropertyDescriptors(b)); });

  /* ---------- 审阅模式主场景 ---------- */
  await page.addInitScript(() => localStorage.setItem("alongside.cfg", JSON.stringify({ base: location.origin + "/model", key: "fixture", model: "test" })));
  /* 图片生成端点：喂 1x1 PNG dataUrl（不入真实 antigravity） */
  await page.route("**/api/image", route => route.fulfill({ json: { dataUrl: PNG } }));
  await page.goto(BASE, { waitUntil: "commit" });
  await tb.waitSettled(page);
  /* 审阅模式开启 */
  const prefR = await page.evaluate(async t => {
    const r = await fetch("/api/preferences", { method: "POST", headers: { "Content-Type": "application/json", "X-Alongside-Token": t }, body: JSON.stringify({ review: true }) });
    return r.status;
  }, token);
  console.log("  [pref] review=true " + prefR);
  await page.reload({ waitUntil: "commit" });
  await tb.waitSettled(page);

  /* 工作区写基础文本（直接 setEditorHTML 绕开工具，构造干净起点） */
  await page.evaluate(() => setEditorHTML("<h1>第 31 页</h1><p>占位开头。</p>"));
  await page.waitForTimeout(600);

  /* 复用页面内模块直接走工具注册表（绕开模型）：edit_workspace append → insert_image */
  /* edit_workspace：append 占位段（建提案 → 守卫生效） */  const editRes = await page.evaluate(async () => {
    const r = await window.executeToolCall({ function: { name: "edit_workspace", arguments: JSON.stringify({ operations: [{ op: "append", markdown: "（图片稍后插入这里）" }], reply: "加占位" }) } }, {});
    return { ok: r.ok, summary: r.summary };
  }).catch(e => ({ err: String(e).slice(0, 200) }));
  console.log("  [edit] ", JSON.stringify(editRes).slice(0, 140));

  /* 提案条应显示 */
  await page.waitForTimeout(300);
  const barOn = await page.evaluate(() => { const b = document.getElementById("proposalBar"); return !!(b && b.classList.contains("show")); });
  check("edit_workspace 在审阅模式下建立提案条", barOn);

  /* insert_image：锚点=占位段（事故现场：守卫下插块） */
  /* 图生成端点：桥 /api/image 走模型；改为直接注入返回（拦截 generateImageAtBridge 依赖的 /v1）——
     不可行时用 page.route 拦截 /api/image */
  await page.route("**/api/image", async route => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ dataUrl: PNG }) });
  });
  const imgRes = await page.evaluate(async () => {
    const r = await window.executeToolCall({ function: { name: "insert_image", arguments: JSON.stringify({ anchor_text: "（图片稍后插入这里）", prompt: "测试图" }) } }, {});
    return { ok: r.ok, summary: r.summary, error: r.error };
  }).catch(e => ({ err: String(e).slice(0, 200) }));
  console.log("  [img] ", JSON.stringify(imgRes).slice(0, 140));

  /* 核心断言 A：图片块真的在工作区 */
  const hasImg = await page.evaluate(() => {
    const doc = window.__alongsideBN.getDocument();
    return doc.some(b => b.type === "image");
  });
  check("提案守卫活跃时 insert_image 后图片块真实在工作区", hasImg);

  /* 核心断言 A2：插入后仍有提案（新提案建立在含图文档上） */
  const barOn2 = await page.evaluate(() => { const b = document.getElementById("proposalBar"); return !!(b && b.classList.contains("show")); });
  check("insert_image 后新提案条仍在（等待应用/撤销）", barOn2);

  /* 应用提案 → 落库 */
  await page.evaluate(() => { document.querySelector("#proposalBar .pb-apply").click(); });
  await page.waitForTimeout(800);
  const afterApply = await page.evaluate(() => window.__alongsideBN.getDocument().some(b => b.type === "image"));
  check("应用提案后图片块保留", afterApply);

  /* DB 侧：保存后笔记文档含 image 块 */
  await page.evaluate(() => toolSaveNote(null, true)).catch(() => {});
  await page.waitForTimeout(1500);
  const dbHas = await (async () => {
    const { DatabaseSync } = require("node:sqlite");
    const files = fs.readdirSync(tmp).filter(f => f.endsWith(".db"));
    for (const f of files) {
      try {
        const db = new DatabaseSync(path.join(tmp, f), { readonly: true });
        const rows = db.prepare("SELECT content_json FROM notes ORDER BY id DESC LIMIT 5").all();
        db.close();
        for (const r of rows) if (String(r.content_json || "").includes('"image"')) return true;
      } catch {}
    }
    return false;
  })();
  check("落库笔记文档含 image 块", dbHas);

  /* ---------- E. markdown 锚点：模型照抄 read_workspace 文本（含 **加粗**）也能命中 ---------- */
  await page.evaluate(async t => {
    await fetch("/api/preferences", { method: "POST", headers: { "Content-Type": "application/json", "X-Alongside-Token": t }, body: JSON.stringify({ review: true }) });
  }, token).catch(()=>{});
  await page.waitForTimeout(300);
  await page.evaluate(() => setEditorHTML("<h1>锚点测试页</h1><p>开头段。</p><p><strong>② 灯楼一瞥（第15回）</strong>——西门庆穿越灯市望向金莲窗口。</p><p>结尾。</p>"));
  await page.waitForTimeout(600);
  const imgResE = await page.evaluate(async () => {
    const r = await window.executeToolCall({ function: { name: "insert_image", arguments: JSON.stringify({ anchor_text: "**② 灯楼一瞥（第15回）**——西门庆穿越灯市望向金莲窗口。", prompt: "markdown 锚点测试" }) } }, {});
    return { ok: r.ok, error: r.error, summary: r.summary };
  }).catch(e => ({ err: String(e).slice(0, 160) }));
  const docE = await page.evaluate(() => {
    const doc = window.__alongsideBN.getDocument();
    const idx = doc.findIndex(b => b.type === "image");
    return { hasImg: idx >= 0, prevText: idx > 0 ? (doc[idx-1].content||[]).map(c=>c.text||"").join("") : "" };
  });
  check("E1 markdown 锚点（含**加粗**）命中：图片插入成功", imgResE.ok === true && docE.hasImg, JSON.stringify(imgResE).slice(0,120));
  check("E2 插在锚点段之后", docE.prevText.includes("灯楼一瞥"), JSON.stringify(docE.prevText.slice(0,40)));

  /* ---------- F. 同图查重：同一 URL 已在工作区时不重复插入 ----------
     模拟模型重排/重试时引用已有图的 URL 再调 insert_image（第32页事故形态）：
     /api/image 与 /api/upload_image 双拦截，upload 固定返回已有图的 URL。 */
  {
    const urlF = await page.evaluate(() => {
      const img = window.__alongsideBN.getDocument().find(b => b.type === "image");
      return img ? img.props?.url : null;
    });
    if(!urlF) check("F0 前置：工作区已有图", false);
    else {
      await page.route("**/api/upload_image", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ url: urlF }) }));
      const rF = await page.evaluate(async () => {
        const r = await window.executeToolCall({ function: { name: "insert_image", arguments: JSON.stringify({ anchor_text: "结尾", prompt: "同图重试" }) } }, {});
        return { ok: r.ok, summary: r.summary, existing: r.existing_block_id };
      }).catch(e => ({ err: String(e).slice(0, 160) }));
      const imgCount = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === "image").length);
      check("F1 同 URL 再插入被拦：返回 existing_block_id", rF.ok === true && !!rF.existing, JSON.stringify(rF).slice(0, 140));
      check("F2 工作区图片数不变（仍为 1）", imgCount === 1, "count=" + imgCount);
    }
  }

  /* ---------- 直接模式对照 ---------- */
  await page.unroute("**/api/upload_image").catch(()=>{});   /* 解除 F 场景的 URL 劫持 */
  await page.evaluate(async t => {
    await fetch("/api/preferences", { method: "POST", headers: { "Content-Type": "application/json", "X-Alongside-Token": t }, body: JSON.stringify({ review: false }) });
  }, token);
  await page.waitForTimeout(400);
  await page.waitForTimeout(200);
  const before2 = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === "image").length);
  const imgRes2 = await page.evaluate(async () => {
    const r = await window.executeToolCall({ function: { name: "insert_image", arguments: JSON.stringify({ anchor_text: "开头段", prompt: "直接模式图" }) } }, {});
    return { ok: r.ok, error: r.error };
  }).catch(e => ({ err: String(e).slice(0, 160) }));
  const after2 = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === "image").length);
  check("直接模式 insert_image 不受影响（新图落位）", imgRes2.ok !== false && after2 === before2 + 1, JSON.stringify(imgRes2).slice(0,120)+" before="+before2+" after="+after2);

  console.log("\n结果: " + pass + " 通过, " + fail + " 失败");
  cleanup();
  await browser.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("FATAL", e); process.exit(2); });
