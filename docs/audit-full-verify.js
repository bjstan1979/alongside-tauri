#!/usr/bin/env node
/* 功能验证审计：删除旧编辑器后 ProseMirror 唯一编辑器（commit 02efeab）
   用途：真实 Firefox 浏览器逐项验证 9 大功能项，只读产品代码，不改产品。
   用法：node docs/audit-full-verify.js
   输出：JSON 结果汇总 + bug 列表。 */
"use strict";
const { firefox } = require("playwright");
const __tb = require("./_tb");

const URL_ = "http://localhost:8787/alongside-notes.html";
const results = [];   // { item, pass, detail }
const bugs = [];      // { item, 现象, 复现步骤, 疑似根因 }
const errors = [];    // 全局 pageerror 收集

function record(item, pass, detail, bug) {
  results.push({ item, pass, detail });
  if (!pass && bug) bugs.push({ item, ...bug });
  console.error((pass ? "PASS" : "FAIL") + "  " + item + "  " + JSON.stringify(detail));
}

(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await __tb(page);   // 令牌注入
  page.on("pageerror", e => errors.push(String(e.message || e)));

  // 清干净本地状态：模拟新用户首次打开（种子笔记）
  await page.goto(URL_, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    localStorage.removeItem("alongside.note");
    localStorage.removeItem("alongside.cfg");
    localStorage.setItem("alongside.mode", "quiet"); // 全程安静模式：主动评论只测第4项
    location.reload();
  });
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(3000);

  // ---------- 1 启动与种子 ----------
  try {
    const r = await page.evaluate(() => {
      const PM = window.__alongsidePM;
      const doc = window.pmView && window.pmView.state.doc;
      const saved = localStorage.getItem("alongside.note");
      return {
        hasPM: !!PM,
        hasView: !!window.pmView,
        noEditorDom: !document.getElementById("editor"),
        firstType: doc ? doc.firstChild.type.name : null,
        childCount: doc ? doc.childCount : 0,
        titleText: doc ? doc.firstChild.textContent.trim() : null,
        seedTitle: saved ? (new DOMParser().parseFromString(saved, "text/html").querySelector("p")?.textContent || "").trim() : null,
        hostMounted: !!document.getElementById("pmHost") && document.getElementById("pmHost").children.length > 0,
      };
    });
    const pass = r.hasPM && r.hasView && r.noEditorDom && r.firstType === "title" && r.childCount >= 2
      && r.titleText && r.titleText === r.seedTitle && r.hostMounted;
    record("1.启动与种子", pass, r, {
      现象: "pmView/doc结构/标题与种子不一致",
      复现步骤: "打开 http://localhost:8787/alongside-notes.html，检查 window.pmView、doc 首块类型与标题",
      疑似根因: "createPMEditor 挂载失败或 htmlToDoc 未把 .h 提升为 title",
    });
  } catch (e) { record("1.启动与种子", false, { error: e.message }, { 现象: e.message }); }

  // ---------- 2 编辑持久化 ----------
  try {
    await page.evaluate(() => {
      const v = window.pmView;
      const end = v.state.doc.content.size;
      const tr = v.state.tr.insertText("审计持久化探针A1B2", Math.max(1, end - 1));
      window.__alongsidePM.ensurePMBlockIds(v);
      v.dispatch(tr);   // 无 meta → 用户输入路径，会 armPauseTimer（quiet模式 maybeComment 直接 return）
    });
    await page.waitForTimeout(600);
    const saved = await page.evaluate(() => localStorage.getItem("alongside.note") || "");
    const pass1 = saved.includes("审计持久化探针A1B2");
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(3000);
    const after = await page.evaluate(() => window.pmView.state.doc.textContent);
    const pass2 = after.includes("审计持久化探针A1B2");
    record("2.编辑持久化", pass1 && pass2, { saveAll写入: pass1, reload后仍在: pass2 }, {
      现象: "dispatch 后 saveAll 未写 localStorage 或 reload 后种子未还原",
      复现步骤: "用户输入文本 → 等 saveAll → reload",
      疑似根因: "onTransaction 未触发 saveAll 或 loadNote/editorSeed 链路断裂",
    });
  } catch (e) { record("2.编辑持久化", false, { error: e.message }, { 现象: e.message }); }

  // ---------- 3 setEditorHTML 全量替换 ----------
  try {
    const before = await page.evaluate(() => ({
      msg: document.querySelectorAll(".b-msg").length,
      title: window.__alongsidePM.getTitleText(window.pmView),
    }));
    await page.evaluate(() => {
      window.setEditorHTML('<p class="h">替换标题测试</p><p>全量替换第一段。</p><p>全量替换第二段。</p>');
    });
    const after = await page.evaluate(() => ({
      title: window.__alongsidePM.getTitleText(window.pmView),
      paras: [...window.pmView.state.doc.content.content].map(n => n.textContent.trim()),
      msg: document.querySelectorAll(".b-msg").length,
    }));
    const docOk = after.title === "替换标题测试" && after.paras.some(t => t.includes("全量替换第一段"));
    // alongside-remote meta 不触发停顿评论：3s 内 .b-msg 数量不变
    await page.waitForTimeout(3000);
    const msgStill = await page.evaluate(() => document.querySelectorAll(".b-msg").length);
    record("3.setEditorHTML全量替换", docOk && msgStill === before.msg, { docOk, before, after: { title: after.title, 段数: after.paras.length }, msgBefore: before.msg, msgAfter3s: msgStill }, {
      现象: "setEditorHTML 后 doc 未更新，或 remote 事务错误触发了停顿评论",
      复现步骤: "调用 window.setEditorHTML(html) 后观察 doc 与 .b-msg 数量",
      疑似根因: "htmlToDoc / replaceWith 事务失败，或 alongside-remote meta 丢失",
    });
  } catch (e) { record("3.setEditorHTML全量替换", false, { error: e.message }, { 现象: e.message }); }

  // ---------- 4 停顿评论真触发 ----------
  try {
    // 切回 companion 模式，让 maybeComment 有机会说话
    await page.evaluate(() => {
      localStorage.setItem("alongside.mode", "companion");
      state.mode = "companion";
      bThread.innerHTML = ""; // 清空对话流：跨运行恢复的历史会让 say() 的 alreadyShown 去重抑制评论
      state.lastAI = 0;
      state.generating = false;
    });
    const beforeMsg = await page.evaluate(() => document.querySelectorAll(".b-msg").length);
    // 模拟用户真实打字：view.dispatch 无 meta，插入 >12 字含「但是」的段落
    await page.evaluate(() => {
      const v = window.pmView;
      const end = v.state.doc.content.size;
      v.dispatch(v.state.tr.insertText("这段写完了，但是转折的地方还没想清楚，先记下来。", Math.max(1, end - 1)));
    });
    await page.waitForTimeout(3600); // 2.2s 停顿 + 余量
    const r = await page.evaluate(() => ({
      msg: document.querySelectorAll(".b-msg").length,
      lastAI: state.lastAI,
      文本已插入: window.pmView.state.doc.textContent.includes("但是转折"),
    }));
    const pass = r.msg > beforeMsg && r.lastAI > 0 && r.文本已插入;
    record("4.停顿评论真触发", pass, { beforeMsg, afterMsg: r.msg, lastAI更新: r.lastAI > 0, 文本已插入: r.文本已插入 }, {
      现象: "用户真实打字停顿2.2s后没有出现新的 .b-msg 停顿评论",
      复现步骤: "state.lastAI=0 → view.dispatch(无meta) 插入>12字含「但是」的文本 → 等3s",
      疑似根因: "onTransaction 的 armPauseTimer 未触发或 maybeComment 早退（mode/generating/规则池为空）",
    });
  } catch (e) { record("4.停顿评论真触发", false, { error: e.message }, { 现象: e.message }); }

  // ---------- 5 九工具矩阵 ----------
  try {
    const r = await page.evaluate(async () => {
      const PM = window.__alongsidePM;
      const out = {};
      // --- set_title：标题变 + 顶部 noteName 同步 ---
      const tRes = await executeToolCall({ function: { name: "set_title", arguments: JSON.stringify({ title: "## 审计新标题" }) } });
      out.set_title = {
        ok: tRes.ok,
        title: PM.getTitleText(window.pmView),
        noteName: document.getElementById("noteName")?.textContent,
      };
      // --- edit_workspace：11 op 全抽测 ---
      // 重建可控文档（remote 事务，不算用户输入）
      window.setEditorHTML('<p class="h">审计新标题</p>'
        + '<p data-block-id="s1">第一段：卡片盒方法。</p>'
        + '<p data-block-id="s2">第二段：读书会筹备。</p>'
        + '<p data-block-id="s3">第三段：周四前发通知。</p>');
      const v = window.pmView;
      const ids = () => [...v.state.doc.content.content].map(n => n.attrs.blockId);
      const apply = (ops) => PM.applyWorkspaceOps(v, ops);
      const ew = {};
      ew.replace_text = apply([{ op: "replace_text", target_id: "s2", find_text: "读书会筹备", text: "读书会改期" }]);
      ew.append = apply([{ op: "append", markdown: "文末追加段。" }]);
      ew.prepend = apply([{ op: "prepend", markdown: "文首前置段。" }]);
      ew.insert_after = apply([{ op: "insert_after", target_id: "s1", markdown: "插入在第一段后。" }]);
      ew.insert_before = apply([{ op: "insert_before", target_id: "s1", markdown: "插入在第一段前。" }]);
      ew.replace = apply([{ op: "replace", target_id: "s3", markdown: "整块替换后的第三段。" }]);
      ew.replace_range = (() => {
        const cur = ids();
        return apply([{ op: "replace_range", target_id: cur[1], end_id: cur[2], markdown: "## 区间标题\n区间正文。" }]);
      })();
      ew.move_after = (() => {
        const cur = ids();
        return apply([{ op: "move_after", target_id: cur[cur.length - 1], destination_id: cur[1] }]);
      })();
      ew.delete = apply([{ op: "delete", target_id: ids()[2] }]);
      ew.replace_all = apply([{ op: "replace_all", markdown: "## 全量覆盖\n只剩这一段。" }]);
      const beforeBad = PM.docToHTML(v.state.doc);
      // 错误 op 回灌：未知块ID → 返回错误信息，doc 不变
      ew.错误op回灌 = apply([{ op: "delete", target_id: "不存在的ID" }]);
      ew.错误op后doc不变 = PM.docToHTML(v.state.doc) === beforeBad;
      // 未知 op 类型（在有效目标上触发，需要先重铺，因为 replace_all 已把 s1 覆盖）
      window.setEditorHTML('<p class="h">审计新标题</p><p data-block-id="s1">未知op目标段。</p>');
      ew.未知op有效目标 = apply([{ op: "find_text", target_id: "s1" }]);
      // replace_text 非唯一命中拒绝
      window.setEditorHTML('<p class="h">审计新标题</p><p data-block-id="s1">重复词重复词一段。</p>');
      ew.replace_text非唯一拒绝 = apply([{ op: "replace_text", target_id: "s1", find_text: "重复词", text: "X" }]);
      out.edit_workspace = ew;
      // --- insert_image：只测 pmCalcImagePos 三种定位 ---
      window.setEditorHTML('<p class="h">审计新标题</p><p data-block-id="s1">定位目标段落在这里。</p><p data-block-id="s2">最后一段。</p>');
      const img = {};
      // 锚点1：直接设 anchorKey state（等同 anchorInteract 成功后的状态）
      v.dispatch(v.state.tr.setMeta(PM.anchorKey, { a: 3 }));   // title 段内某 pos
      img.锚点 = PM.pmCalcImagePos(v, 1, null);
      img.文本 = PM.pmCalcImagePos(v, null, "定位目标段落");
      img.末尾 = PM.pmCalcImagePos(v, null, "不存在的段落文本");
      const endPos = v.state.doc.content.size;
      img.锚点pos有效 = img.锚点.ok && img.锚点.pos != null;
      img.文本pos有效 = img.文本.ok && img.文本.pos > 0 && img.文本.pos <= endPos;
      img.末尾pos = img.末尾.ok && img.末尾.pos === endPos;
      out.insert_image定位 = img;
      // --- load_note / search_notes：桥接服务连通性冒烟 ---
      out.search_notes = await executeToolCall({ function: { name: "search_notes", arguments: JSON.stringify({ query: "读书会" }) } });
      out.load_note = await executeToolCall({ function: { name: "load_note", arguments: JSON.stringify({ title: "不存在的笔记XYZ" }) } });
      return out;
    });
    // 评估
    const ew = r.edit_workspace;
    const allOpsNoErr = ["replace_text", "append", "prepend", "insert_after", "insert_before", "replace", "replace_range", "move_after", "delete", "replace_all"]
      .every(k => ew[k] === null);
    const set_title_ok = r.set_title.ok && r.set_title.title === "审计新标题";
    const img = r.insert_image定位;
    const img_ok = img.锚点pos有效 && img.文本pos有效 && img.末尾pos;
    const errOps_ok = !!ew.未知op有效目标 && !!ew.错误op回灌 && ew.错误op后doc不变 && !!ew.replace_text非唯一拒绝;
    const pass = set_title_ok && allOpsNoErr && img_ok && errOps_ok;
    record("5.九工具矩阵", pass, { set_title_ok, allOpsNoErr, img_ok, errOps_ok, ewErrors: Object.fromEntries(Object.entries(ew).filter(([, v]) => v !== null && typeof v === "string")), search_notes_ok: r.search_notes.ok, load_note_404容错: !r.load_note.ok }, {
      现象: "某个 op 或工具返回错误/未生效",
      复现步骤: "见 ewErrors 字段",
      疑似根因: "applyWorkspaceOps 对应 op 分支",
    });
  } catch (e) { record("5.九工具矩阵", false, { error: e.message }, { 现象: e.message }); }

  // ---------- 6 用户可见交互 ----------
  try {
    // 先重置锚点状态（第5项 pmCalcImagePos 测试可能遗留 a/b）
    await page.evaluate(() => {
      const v = window.pmView;
      v.dispatch(v.state.tr.setMeta(window.__alongsidePM.anchorKey, { a: null, b: null }));
    });
    // Ctrl+click 段落下锚
    const paras = await page.locator("#pmHost .pm-editor > p").all();
    let anchorOk = false, anchorDetail = {};
    if (paras.length > 1) {
      const box = await paras[1].boundingBox();
      if (box) {
        await page.keyboard.down("Control");
        await page.mouse.click(box.x + 60, box.y + box.height / 2);
        await page.keyboard.up("Control");
        await page.waitForTimeout(400);
        anchorDetail = await page.evaluate(() => {
          const st = window.__alongsidePM.anchorKey.getState(window.pmView.state);
          return {
            a: st.a,
            a非空: st.a != null,
            badges: document.querySelectorAll("#pmHost .anchor-badge").length,
          };
        });
        anchorOk = anchorDetail.a非空 && anchorDetail.badges >= 1;
      }
    }
    // Ctrl+click title 下锚（刚修的）
    const titleBox = await page.locator("#pmHost .pm-editor > p.note-title").first().boundingBox();
    let titleAnchorOk = false, titleAnchorDetail = {};
    if (titleBox) {
      // 若段落下锚已占用锚点1，先取消（Ctrl+click 同一处 = 取消），让 title 成为锚点1
      const box0 = await paras[1].boundingBox();
      if (box0) {
        await page.keyboard.down("Control");
        await page.mouse.click(box0.x + 60, box0.y + box0.height / 2);
        await page.keyboard.up("Control");
        await page.waitForTimeout(300);
      }
      await page.keyboard.down("Control");
      await page.mouse.click(titleBox.x + 40, titleBox.y + titleBox.height / 2);
      await page.keyboard.up("Control");
      await page.waitForTimeout(400);
      titleAnchorDetail = await page.evaluate(() => {
        const st = window.__alongsidePM.anchorKey.getState(window.pmView.state);
        return { a: st.a, badges: document.querySelectorAll("#pmHost .anchor-badge").length };
      });
      titleAnchorOk = titleAnchorDetail.a != null && titleAnchorDetail.badges >= 1;
    }
    // 工具栏加粗
    await page.evaluate(() => {
      const v = window.pmView;
      const last = v.state.doc.lastChild;
      const from = v.state.doc.content.size - last.nodeSize + 1;
      v.dispatch(v.state.tr.setSelection(window.__alongsidePM.TextSelection.create(v.state.doc, from, from + Math.min(4, last.content.size))));
    });
    await page.click('#fmtBar button[data-cmd="bold"]');
    await page.waitForTimeout(400);
    const boldOk = await page.evaluate(() => {
      let has = false;
      window.pmView.state.doc.descendants(n => { if (n.marks && n.marks.some(m => m.type.name === "strong")) has = true; });
      return has;
    });
    record("6.用户可见交互", anchorOk && titleAnchorOk && boldOk, { 段落下锚: anchorOk, title下锚: titleAnchorOk, 加粗: boldOk, ...anchorDetail, titleDetail: titleAnchorDetail }, {
      现象: "Ctrl+click 或加粗失败",
      复现步骤: "Ctrl+click 段落/title；选中文字点加粗",
      疑似根因: "handleClickOn 的 node.type 白名单或 pmToggleMark",
    });
  } catch (e) { record("6.用户可见交互", false, { error: e.message }, { 现象: e.message }); }

  // ---------- 7 撤销链路 ----------
  try {
    const r = await page.evaluate(async () => {
      window.undoWorkspaceChange();   // lastSnapshot=null → toast「没有可撤销的修改」
      await new Promise(res => setTimeout(res, 200));
      const toastText = document.getElementById("toast")?.textContent || "";
      const toastShown = document.getElementById("toast")?.classList.contains("show");
      return { toastText, toastShown };
    });
    const pass = r.toastShown && r.toastText.includes("没有可撤销的修改");
    record("7.撤销链路(lastSnapshot=null容错)", pass, r, {
      现象: "lastSnapshot 为 null 时 undoWorkspaceChange 未 toast 或抛异常",
      复现步骤: "直接调用 undoWorkspaceChange()",
      疑似根因: "空守卫缺失",
    });
  } catch (e) { record("7.撤销链路", false, { error: e.message }, { 现象: e.message }); }

  // ---------- 8 删除整篇 ----------
  try {
    const r = await page.evaluate(() => {
      const PM = window.__alongsidePM;
      const v = window.pmView;
      // 先铺一篇含 title 的完整文档
      window.setEditorHTML('<p class="h">整篇删除测试标题</p><p>第一段。</p><p>第二段。</p><p>第三段。</p>');
      PM.ensurePMBlockIds(v);
      const all = [...v.state.doc.content.content];
      const ids = all.map(n => n.attrs.blockId);
      const titleIncluded = all[0].type.name === "title" && !!ids[0];
      const ops = ids.map(id => ({ op: "delete", target_id: id }));
      const err = PM.applyWorkspaceOps(v, ops);
      const remain = [...v.state.doc.content.content];
      return {
        titleIncluded,
        err,   // null = 成功；含 "target is null"/"找不到目标块" = bug
        remainCount: remain.length,
        remainText: remain.map(n => n.textContent.trim()).join("|"),
      };
    });
    const pass = r.titleIncluded && r.err === null;
    record("8.删除整篇(含title)", pass, r, {
      现象: "对全部块(含title)发 delete ops 报 target is null 或失败",
      复现步骤: "setEditorHTML 一篇含标题的文档 → ensurePMBlockIds → 对全部 blockId 发 delete",
      疑似根因: "title 块 blockId 未生成或 blockIndexAt 找不到 title",
    });
  } catch (e) { record("8.删除整篇", false, { error: e.message }, { 现象: e.message }); }

  // ---------- 9 控制台零错误 ----------
  try {
    const pass = errors.length === 0;
    record("9.控制台零pageerror", pass, { errors }, {
      现象: "页面运行期间出现未捕获 JS 错误",
      复现步骤: "整个审计流程",
      疑似根因: "见 errors 列表",
    });
  } catch (e) { record("9.控制台零错误", false, { error: e.message }); }

  await browser.close();
  const passCount = results.filter(r => r.pass).length;
  console.log(JSON.stringify({ 汇总: passCount + "/" + results.length + " 通过", 结果: results, bugs }, null, 2));
  if (bugs.length) process.exitCode = 2;
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
