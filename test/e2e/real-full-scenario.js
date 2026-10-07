"use strict";
/* real-full-scenario.js — 真实模型全场景人机交互 E2E（手动运行，需真实 API）
   用法：ALONGSIDE_API_BASE=… ALONGSIDE_API_KEY=… ALONGSIDE_MODEL=… node docs/e2e/real-full-scenario.js
   架构：与回归脚本同款隔离环境（临时目录 + 随机端口 + 全新库），页面配置真实模型后，
   通过真实用户路径驱动：气泡输入框输入 + Enter 发送（bInput keydown → send → aiRespond →
   callRealAPI 流式 → 工具回合 → 工作区/数据库），逐场景断言工作区内容、数据库状态与 AI 行为。

   场景（MiniMax-M3 真实决策，非 mock）：
   S1 插入段落  S2 局部修改(replace_text)  S3 改标题(set_title)  S4 结构化插入(小节+待办)
   S5 表格插入  S6 整节删除  S7 保存(CAS 落库)  S8 搜索历史笔记  S9 打开历史笔记(load_note)
   M1 三种模式切换与吉祥物状态(安静=sleep / 陪伴·活跃=listen)
   M2 主动评论三态：陪伴→开口；活跃(冷却后)→开口；安静→保持沉默
   交互保真：M 阶段用真实键盘输入（focus + Ctrl+End + page.keyboard.type）触发停顿检测。 */
const { firefox } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const __tb = require("../_tb");
/* 环境变量净化：配置文件若为 CRLF 行尾，\r 会混进 key/base 导致模型请求静默挂起/被拒 */
for(const k of ["ALONGSIDE_API_BASE", "ALONGSIDE_API_KEY", "ALONGSIDE_MODEL", "ALONGSIDE_TEST_MODEL"])
  if(process.env[k]) process.env[k] = process.env[k].trim();

const ROOT = path.join(__dirname, "..", "..");
let pass = 0, fail = 0;
const failures = [];
const check = (name, ok, extra) => {
  if(ok){ pass++; console.log("  ✓ " + name); }
  else { fail++; failures.push(name + (extra ? " —— " + extra : "")); console.log("  ✗ " + name + (extra ? " —— " + String(extra).slice(0, 260) : "")); }
};

(async () => {
  const cfg = __tb.modelCfg();
  if(!cfg){ console.error("缺少真实模型配置：设置 ALONGSIDE_API_BASE/ALONGSIDE_API_KEY/ALONGSIDE_MODEL"); process.exit(2); }
  console.log("[真实E2E] 模型: " + cfg.model + " @ " + cfg.base);

  /* ---- 隔离环境 ---- */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-real-e2e-"));
  for(const f of ["alongside-bookshelves.js", "alongside-bridge.js",  "alongside-notes.html", "alongside-pm.js", "alongside-md.js", "alongside-pm.css"])
    fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
  fs.cpSync(path.join(ROOT, "bn-assets"), path.join(tmp, "bn-assets"), { recursive: true });
  fs.cpSync(path.join(ROOT, "vendor"), path.join(tmp, "vendor"), { recursive: true });
  const port = 9100 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { cwd: tmp, stdio: "ignore" });
  process.on("exit", () => { try{ child.kill(); }catch(e){} });   // 任何退出路径都杀掉隔离桥接，不留孤儿
  const BASE = "http://127.0.0.1:" + port;
  const waitPort = async () => {
    for(let i = 0; i < 60; i++){
      if(await fetch(BASE + "/alongside-notes.html").then(r => r.ok).catch(() => false)) return true;
      await new Promise(r => setTimeout(r, 150));
    }
    return false;
  };
  if(!await waitPort()){ console.error("隔离桥接启动失败"); process.exit(2); }
  const TOKEN = fs.readFileSync(path.join(tmp, ".alongside-token"), "utf8").trim();
  const api = async (p, opts = {}) => {
    const r = await fetch(BASE + p, Object.assign({}, opts, { headers: Object.assign({ "Content-Type": "application/json", "X-Alongside-Token": TOKEN }, opts.headers || {}) }));
    return r;
  };
  console.log("[隔离桥接] 端口 " + port);

  /* ---- 预置一篇历史笔记（供 S8 搜索 / S9 加载）；标题写在 md 里保证加载后标题节点存在 ---- */
  await api("/api/notes", { method: "POST", body: JSON.stringify({
    title: "旅行清单",
    content_md: "# 旅行清单\n\n秋天想去海边。\n\n停靠点：镰仓的海边小城，想看灌篮高手同款铁道口。\n\n要带相机。"
  })});

  const browser = await firefox.launch({ headless: true });
  const page = await (await browser.newContext()).newPage();
  page.on("pageerror", e => console.log("  [pageerror]", String(e).slice(0, 120)));
  await __tb(page, TOKEN);
  await __tb.applyCfg(page);
  await page.goto(BASE + "/alongside-notes.html", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.pmView && window.__alongsideBN && window.__alongsideBN.ready(), null, { timeout: 30000 });
  await page.waitForTimeout(800);
  /* 真实 API 下 boot 会发起初始问候回合；等它结束，避免后续 send()/maybeComment 撞上 generating=true */
  await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 120000 }).catch(() => {});
  await page.waitForTimeout(1500);

  /* ---- 页内工具：读工作区/发消息/等回合结束 ---- */
  const docMd = () => page.evaluate(() => window.__alongsidePM.docToMarkdown());
  const docBlocks = () => page.evaluate(() => window.__alongsideBN.getDocument().length);
  const title = () => page.evaluate(() => window.__alongsidePM.getTitleText());
  const uid = () => page.evaluate(() => state.noteUid);
  const aiMsgs = () => page.evaluate(() => [...document.querySelectorAll(".b-msg.ai")].map(m => m.textContent.trim()));
  const mascotState = () => page.evaluate(() => { const m = document.querySelector(".mascot"); return m ? m.dataset.state : null; });
  /* 真实用户路径：往气泡输入框打字 + 回车。握手式等待：
     先等回合真正开始（generating=true，避免 enter→send 异步竞态下谓词瞬间通过），
     10 秒未开始则重发（send 在 generating=true 期间会静默吞掉消息）；
     再等回合结束（generating=false）与工作区/消息双重稳定。 */
  const aiCount = () => page.evaluate(() => document.querySelectorAll(".b-msg.ai").length);
  const waitForIdle = () => page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 30000 }).catch(() => {});
  const askAndWait = async (text) => {
    for(let attempt = 0; attempt < 3; attempt++){
      await waitForIdle();   // generating 期间 send() 会静默吞消息：空闲时才发
      await page.fill("#bInput", text);
      await page.keyboard.press("Enter");
      /* send 成功会立即清空输入框——用这个作为"消息真正被消费"的握手信号 */
      try{
        await page.waitForFunction(() => { const b = document.getElementById("bInput"); return b && b.value === ""; }, null, { timeout: 10000 });
        break;
      }catch(e){ /* 输入框未清空 = 被吞，重发 */ }
    }
    await page.waitForFunction(() => typeof state === "object" && state.generating === true, null, { timeout: 15000 }).catch(() => {});
    await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 180000 });
    for(let i = 0; i < 20; i++){
      const a = await docMd(), n1 = await aiCount();
      await page.waitForTimeout(400);
      const b = await docMd(), n2 = await aiCount();
      if(a === b && n1 === n2) return;
    }
  };
  const lastReply = async () => (await aiMsgs()).pop() || "";

  /* ================= 交互场景（真实模型决策） ================= */
  console.log("\n== S1 插入段落 ==");
  await askAndWait("请在这篇笔记里插入一段话：今晚的风有点凉，适合早点休息。");
  let md = await docMd();
  check("S1 段落已插入工作区", md.includes("今晚的风有点凉"), md.slice(0, 150));
  check("S1 AI 给出了完成回复", (await lastReply()).length > 2, await lastReply());

  console.log("== S2 局部修改（replace_text 语义） ==");
  await askAndWait("把「今晚的风有点凉」改成「今晚的月色很亮」，其他内容不要动。");
  md = await docMd();
  check("S2 新文本在", md.includes("今晚的月色很亮"), md.slice(0, 150));
  check("S2 旧文本已消失", !md.includes("风有点凉"), md.slice(0, 150));

  console.log("== S3 改标题（set_title） ==");
  await askAndWait("把这篇笔记的标题改成《秋夜手记》。");
  const gotTitle = (await title()).replace(/[《》]/g, "");
  check("S3 标题已改为 秋夜手记（容错书名号）", gotTitle === "秋夜手记", await title());

  console.log("== S4 结构化插入（小节 + 待办清单） ==");
  await askAndWait("在笔记末尾加一个小节：小节标题叫「明天的计划」，下面放三条待办：买咖啡豆、还书、给妈妈打电话。");
  md = await docMd();
  check("S4 小节标题在", /明天的计划/.test(md), md.slice(-220));
  check("S4 三条待办都在", ["买咖啡豆", "还书", "给妈妈打电话"].every(k => md.includes(k)), md.slice(-220));

  console.log("== S5 表格插入 ==");
  await askAndWait("在笔记末尾插入一个表格：表头是「项目」和「状态」，内容一行：写日记、已完成。");
  md = await docMd();
  check("S5 表格内容在（写日记/已完成）", md.includes("写日记") && md.includes("已完成"), md.slice(-220));

  console.log("== S6 整节删除 ==");
  const beforeBlocks = await docBlocks();
  await askAndWait("把「明天的计划」小节删掉：包括小节标题和它下面的三条待办，一条也不要留。其他内容都保留。");
  md = await docMd();
  check("S6 小节已被删除", !md.includes("明天的计划") && !md.includes("买咖啡豆"), md.slice(0, 200));
  check("S6 其他内容保留（月色很亮/写日记）", md.includes("今晚的月色很亮") && md.includes("写日记"), md.slice(0, 200));
  check("S6 块数下降", (await docBlocks()) < beforeBlocks, beforeBlocks + " → " + (await docBlocks()));

  console.log("== S7 保存（落库 + CAS） ==");
  await askAndWait("保存一下笔记。");
  const curUid = await uid();
  const stored = await (await api("/api/notes/get", { method: "POST", body: JSON.stringify({ note_uid: curUid }) })).json();
  check("S7 数据库有这篇笔记", !!(stored.note && stored.note.note_uid === curUid), JSON.stringify(stored).slice(0, 120));
  check("S7 库内标题 = 秋夜手记（容错书名号）", stored.note && stored.note.title.replace(/[《》]/g, "") === "秋夜手记", stored.note && stored.note.title);
  check("S7 库内内容含 S2/S5 结果", !!(stored.note && stored.note.content_md.includes("今晚的月色很亮") && stored.note.content_md.includes("写日记")),
    stored.note && stored.note.content_md.slice(0, 150));

  console.log("== S8 搜索历史笔记 ==");
  await askAndWait("我写过关于镰仓的笔记吗？");
  const s8reply = await lastReply();
  check("S8 回复提到历史笔记（旅行/镰仓/海边）", /旅行|镰仓|海边/.test(s8reply), s8reply.slice(0, 150));

  console.log("== S9 打开历史笔记（load_note） ==");
  const uidBefore = curUid;
  await askAndWait("打开《旅行清单》那篇笔记。");
  await page.waitForFunction(() => window.__alongsidePM.getTitleText() === "旅行清单", null, { timeout: 15000 }).catch(() => {});
  check("S9 工作区已切换到 旅行清单", (await title()) === "旅行清单", await title());
  check("S9 note_uid 已切换", (await uid()) !== uidBefore, uidBefore + " → " + (await uid()));
  check("S9 内容为历史笔记（镰仓停靠点）", (await docMd()).includes("镰仓"), (await docMd()).slice(0, 150));

  /* ================= 交互保真补充：真实 AI 回合中的吉祥物状态 ================= */
  console.log("== S10 AI 回合中的吉祥物状态（thinking → talk/listen） ==");
  await page.fill("#bInput", "在笔记末尾加一句话：海风也该吹到这里了。");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => typeof state === "object" && state.generating === true, null, { timeout: 15000 });
  const midState = await mascotState();
  await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 180000 });
  await page.waitForTimeout(3200);
  const endState = await mascotState();
  check("S10 生成中 mascot=thinking", midState === "thinking", midState);
  check("S10 结束后 mascot 回到 talk/listen", endState === "talk" || endState === "listen", endState);

  /* ================= 三种模式：切换 + 吉祥物 + 主动评论 ================= */
  console.log("\n== M1 三种模式切换与吉祥物状态 ==");
  const setMode = async (m) => {
    await page.click('#modeSwitch button[data-mode="' + m + '"]');
    await page.waitForTimeout(400);
  };
  await setMode("quiet");
  check("M1 安静模式 mascot=sleep", (await mascotState()) === "sleep", await mascotState());
  await setMode("companion");
  check("M1 陪伴模式 mascot=listen", (await mascotState()) === "listen", await mascotState());
  await setMode("active");
  check("M1 活跃模式 mascot=listen", (await mascotState()) === "listen", await mascotState());
  const modeOf = () => page.evaluate(() => state.mode);
  check("M1 state.mode=active 落库生效", (await modeOf()) === "active", await modeOf());

  console.log("\n== M2 主动评论三态（真实键盘输入 + 停顿检测） ==");
  /* 真实键盘路径：点进编辑器 → Ctrl+End 到文末 → 逐字输入触发文本（含情绪词，≥12 字） */
  const typeAtEnd = async (text) => {
    await waitForIdle();   // generating=true 期间 maybeComment 第一道门直接返回
    await page.click("#pmHost .ProseMirror");
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");   // 开新段：避免与前次输入同段落，触发规则互相污染 + say() 同文案去重
    await page.keyboard.type(text, { delay: 30 });
  };
  const waitProactive = async (timeout = 15000) => {
    const n0 = await aiCount();
    try{
      await page.waitForFunction((n) => document.querySelectorAll(".b-msg.ai").length > n, n0, { timeout });
      return true;
    }catch(e){ return false; }
  };

  await setMode("companion");
  const c0 = await aiCount();
  await typeAtEnd("我最近真的很累，压力大到睡不好。");
  const companionSpoke = await waitProactive();
  check("M2a 陪伴模式：停顿后主动开口", companionSpoke, "8+秒内无新 AI 消息");
  if(companionSpoke){
    const texts = await aiMsgs();
    check("M2a 主动消息内容来自评论引擎（非用户文本回显）", texts[texts.length - 1].length > 4 && !texts[texts.length - 1].includes("睡不好。"), texts[texts.length - 1].slice(0, 80));
  }

  await setMode("active");
  /* 真实冷却：活跃 11s。等页内 lastAI 距今超过冷却期再输入，消除计时漂移 */
  await page.waitForFunction(() => Date.now() - state.lastAI > 11500, null, { timeout: 30000 }).catch(() => {});
  await waitForIdle();
  await typeAtEnd("明天要交读书会的提纲，但是我现在完全没头绪。");   // 纯截止/转折规则，不与 M2a 情绪规则重叠
  const activeSpoke = await waitProactive(20000);
  if(!activeSpoke){
    const why = await page.evaluate(() => ({
      mode: state.mode, gen: state.generating, real: useRealAPI(),
      lastAIAge: Date.now() - state.lastAI, cd: COOLDOWN[state.mode],
      para: window.__alongsidePM.pmCurrentParaText(window.pmView),
    }));
    console.log("  [M2b 现场转储]", JSON.stringify(why));
  }
  check("M2b 活跃模式：冷却后再次开口", activeSpoke, "20秒内无新 AI 消息");

  await setMode("quiet");
  check("M2c-0 安静模式 mascot=sleep", (await mascotState()) === "sleep", await mascotState());
  await typeAtEnd("其实说实话我还是很累，焦虑。");
  const quietSpoke = await waitProactive(9000);
  check("M2c 安静模式：保持沉默", !quietSpoke, "安静模式不应主动开口");

  /* ================= 汇总与清理 ================= */
  await browser.close();
  child.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("\n[隔离桥接] 已销毁");
  console.log("\n========== 真实 E2E 结果 ==========");
  console.log("通过 " + pass + "，失败 " + fail);
  if(failures.length) console.log("失败项：\n - " + failures.join("\n - "));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("脚本失败:", e); process.exit(2); });
