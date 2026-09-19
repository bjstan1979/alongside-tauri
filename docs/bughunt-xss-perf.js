/* bughunt 3: XSS 防御 + 特殊内容 + 长文档性能 + localStorage 配额 + 双开一致性 */
const { firefox } = require("playwright");
const __tb = require("./_tb");
const URL = "http://localhost:8787/alongside-notes.html";

(async () => {
  const b = await firefox.launch({ headless: true });
  const ctx = await b.newContext();
  const pg = await ctx.newPage();
  await __tb(pg);   // 令牌注入
  pg.on("pageerror", e => console.log("PAGEERROR:", e.message));
  pg.on("dialog", async d => { console.log("!! DIALOG (XSS!):", d.message().slice(0, 80)); await d.dismiss(); });
  await pg.goto(URL);
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await pg.evaluate(() => localStorage.clear());

  // ---- 1. XSS：link href javascript: + img onerror + script 注入 ----
  const xss = await pg.evaluate(() => {
    const PM = window.__alongsidePM;
    const out = {};
    // 1a. htmlToDoc 接受带 script 的 html？
    const doc = PM.htmlToDoc('<p class="note-title">X</p><p><script>window.__xss=1<\/script>正文</p>');
    out.scriptText = doc.textContent.includes("window.__xss");
    // 1b. javascript: href 往返
    const doc2 = PM.htmlToDoc('<p class="note-title">X</p><p><a href="javascript:alert(1)">点我</a></p>');
    out.jsHrefDocToHTML = PM.docToHTML(doc2);
    // 1c. docToHTML 输出的 a 标签是否未转义引号内容：href 带引号
    const doc3 = PM.htmlToDoc('<p class="note-title">X</p><p><a href="http://x.com/" onmouseover="alert(1)">链接</a></p>');
    out.attrInjHTML = PM.docToHTML(doc3);
    // 1d. img src dataUrl 超长 + payload.html 脚本
    const doc4 = PM.htmlToDoc('<p class="note-title">X</p><div class="art tbl" data-block-id="z"><div class="art-tag">表格 · 并肩生成</div><table><tr><td><img src=x onerror="alert(1)"></td></tr></table></div>');
    out.artHTML = PM.docToHTML(doc4);
    return out;
  });
  console.log("XSS-1a script text kept:", xss.scriptText);
  console.log("XSS-1b js: href roundtrip:", xss.jsHrefDocToHTML.slice(0, 200));
  console.log("XSS-1c attr injection:", xss.attrInjHTML.slice(0, 220));
  console.log("XSS-1d art table html:", xss.artHTML.slice(0, 260));

  // 1e. 页面级 XSS：setEditorHTML 带 script → 渲染后是否执行
  await pg.evaluate(() => { window.__xssExec = 0; });
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">X</p><p><img src=x onerror="window.__xssExec=1">文</p>'));
  await new Promise(r => setTimeout(r, 400));
  console.log("XSS-1e img onerror executed?", await pg.evaluate(() => window.__xssExec));
  // javascript: 链接点击
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">X</p><p><a href="javascript:window.__xssExec=2">点我</a></p>'));
  await pg.evaluate(() => {
    const a = document.querySelector(".pm-editor a");
    if (a) a.click();
  });
  await new Promise(r => setTimeout(r, 300));
  console.log("XSS-1f javascript: link click executed?", await pg.evaluate(() => window.__xssExec));

  // ---- 2. 超长单词/emoji ----
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">T</p><p>AaaaaaaaaaaBbbbbbbbbbbCccccccccccDddddddddddEeeeeeeeeee</p><p>👨‍👩‍👧‍👦🇨🇳é́</p>'));
  const round = await pg.evaluate(() => {
    const PM = window.__alongsidePM;
    const h = PM.docToHTML(window.pmView.state.doc);
    const d2 = PM.htmlToDoc(h);
    return { orig: window.pmView.state.doc.textContent, back: d2.textContent, same: d2.textContent === window.pmView.state.doc.textContent };
  });
  console.log("special-content roundtrip same?", round.same, JSON.stringify(round.back));

  // ---- 3. 长文档性能：200 段 ----
  const perf = await pg.evaluate(() => {
    const PM = window.__alongsidePM;
    let html = '<p class="note-title">长文档</p>';
    for (let i = 0; i < 200; i++) html += "<p>这是第" + i + "段测试内容，包含足够长度的文字以模拟真实段落。</p>";
    window.setEditorHTML(html);
    const t0 = performance.now();
    const h = PM.docToHTML(window.pmView.state.doc);
    const t1 = performance.now();
    const md = PM.docToMarkdown(window.pmView.state.doc);
    const t2 = performance.now();
    localStorage.setItem("alongside.note", h); // 单独测序列化存储
    const t3 = performance.now();
    return { docToHTMLms: +(t1 - t0).toFixed(1), docToMarkdownms: +(t2 - t1).toFixed(1), lsSetMs: +(t3 - t2).toFixed(1), htmlKB: +(h.length / 1024).toFixed(1), mdKB: +(md.length / 1024).toFixed(1) };
  });
  console.log("perf:", JSON.stringify(perf));

  // 打字 dispatch 耗时（onTransaction 全量序列化）
  await pg.click(".pm-editor p:not(.note-title)");
  await pg.keyboard.press("End");
  const times = [];
  for (let i = 0; i < 10; i++) {
    const t = await pg.evaluate(() => { const t0 = performance.now(); window.pmView.dispatch(window.pmView.state.tr.insertText("字")); return performance.now() - t0; });
    times.push(+t.toFixed(1));
  }
  console.log("typing dispatch ms x10 (200 paras):", times.join(","));

  // ---- 4. localStorage 配额：dataUrl 图片 ----
  const quota = await pg.evaluate(() => {
    // 造一个 1MB base64 dataUrl 的 img art
    const chunk = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let big = chunk; while (big.length < 1024 * 1024) big += chunk;
    window.setEditorHTML('<p class="note-title">T</p><p>小图</p>');
    const PM = window.__alongsidePM;
    // 直接构造带 dataUrl 的 art 插入
    const artHtml = '<div class="art img" data-block-id="img1"><div class="art-tag">图片 · 并肩生成</div><img src="data:image/png;base64,' + big + '"></div>';
    window.setEditorHTML('<p class="note-title">T</p><p>小图</p>' + artHtml);
    const h = PM.docToHTML(window.pmView.state.doc);
    let err = null;
    try { localStorage.setItem("alongside.note", h); } catch (e) { err = e.name + ":" + e.message; }
    return { htmlMB: +(h.length / 1048576).toFixed(2), lsErr: err, lsNow: +((localStorage.getItem("alongside.note") || "").length / 1048576).toFixed(2) };
  });
  console.log("quota:", JSON.stringify(quota));
  // catch 分支是否只提示不崩：调 saveAll
  const saveRes = await pg.evaluate(() => { try { window.saveAll(); return "saveAll ok"; } catch (e) { return "saveAll threw: " + e.message; } });
  console.log("saveAll with oversized content:", saveRes, "| #autosave text:", await pg.evaluate(() => document.querySelector("#autosave").textContent));

  // ---- 5. 双开一致性 ----
  const pg2 = await ctx.newPage();
  await __tb(pg2);   // 令牌注入
  await pg2.addInitScript(() => localStorage.getItem("alongside.session")); // 同 context 同 localStorage
  await pg2.goto(URL);
  await pg2.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  // 两边都重置
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">双开</p><p>初始</p>'));
  await pg.evaluate(() => localStorage.clear());
  await pg2.reload();
  await pg2.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  // A 打字
  await pg.evaluate(() => window.pmView.dispatch(window.pmView.state.tr.insertText("A的内容")));
  const lsA = await pg.evaluate(() => (localStorage.getItem("alongside.note") || "").slice(0, 150));
  // B 编辑（B 不知道 A 的修改）
  await pg2.evaluate(() => window.pmView.dispatch(window.pmView.state.tr.insertText("B的内容")));
  const lsB = await pg2.evaluate(() => (localStorage.getItem("alongside.note") || "").slice(0, 150));
  console.log("two-tab: A wrote, ls from A view:", lsA);
  console.log("two-tab: B wrote, ls from B view:", lsB);
  // storage 事件监听？
  const storageListener = await pg.evaluate(() => {
    // 无法直接探测监听器，检查源码行为：B 覆盖后 A 的下一次 saveAll 是否感知
    return "see-source";
  });
  await b.close();
})().catch(e => { console.error("FATAL:", e); process.exit(1); });
