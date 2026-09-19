/* bughunt2 #3/#4/#5: escapeHTML 引号审计 + docToHTML 属性逃逸 + 渲染层中性化 + 长文档性能(300段)
   用法: node docs/bughunt2-xss-perf.js */
const { firefox } = require("playwright");
const __tb = require("./_tb");
const URL = "http://localhost:8787/alongside-notes.html";
const SESS = "s-bughunt2-xss-" + Date.now();

(async () => {
  const b = await firefox.launch({ headless: true });
  const ctx = await b.newContext();
  const pg = await ctx.newPage();
  await __tb(pg);   // 令牌注入
  pg.on("pageerror", e => console.log("PAGEERROR:", e.message));
  pg.on("dialog", async d => { console.log("!! DIALOG(XSS执行!):", d.message().slice(0,80)); await d.dismiss(); });
  await pg.addInitScript(async s => {
    localStorage.clear();
    localStorage.setItem("alongside.session", s);
    localStorage.setItem("alongside.mode", "quiet");
  }, SESS);
  await pg.goto(URL);
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await pg.evaluate(async s => {
    await fetch("/api/session", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({action:"set", session: s}) });
  }, SESS);
  await pg.reload();
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });

  // ---- 4/5. escapeHTML 引号逃逸：href 带双引号 → docToHTML 属性插值 ----
  await pg.evaluate(() => { window.__xss = 0; });
  const esc = await pg.evaluate(() => {
    const PM = window.__alongsidePM;
    // href 含 "><img onerror> （从 HTML 属性带进来）
    const doc = PM.htmlToDoc('<p class="note-title">T</p><p><a href=\'https://x.com/"><img src=x onerror=window.__xss=1>\'>点我</a></p>');
    const href = doc.content.content[1].content.content[0].marks[0].attrs.href;
    const html = PM.docToHTML(doc);
    // art img alt 逃逸
    const docA = PM.htmlToDoc('<p class="note-title">T</p><div class="art img" data-block-id="q"><div class="art-tag">图片 · 并肩生成</div><img src="https://x.com/a.png" alt=\'"><img src=x onerror=window.__xss=2>\'></div>');
    const htmlA = PM.docToHTML(docA);
    return { href, docToHTML: html, artAltOut: htmlA };
  });
  console.log("[XSS-5] href 原值:", JSON.stringify(esc.href));
  console.log("[XSS-5] docToHTML 输出:", esc.docToHTML.slice(0, 240));
  console.log("[XSS-5] href 属性逃逸?", esc.docToHTML.includes('"><img src=x onerror'));
  console.log("[XSS-5] art alt 输出:", esc.artAltOut.slice(0, 260), "| 逃逸?", esc.artAltOut.includes('"><img'));

  // 存储往返污染：把逃逸 HTML 写进 localStorage → reload → 文档是否被破坏
  await pg.evaluate(h => localStorage.setItem("alongside.note", h), esc.docToHTML);
  await pg.reload();
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  const round = await pg.evaluate(() => ({
    doc: window.pmView.state.doc.textContent,
    rendered: window.pmView.dom.innerHTML,
  }));
  console.log("[XSS-5b] 存储往返后 doc text:", JSON.stringify(round.doc.slice(0,120)));
  console.log("[XSS-5b] 渲染 DOM 中 script?", /<script/.test(round.rendered), "| img[onerror]?", /onerror/i.test(round.rendered), "| iframe?", /<iframe/i.test(round.rendered), "| __xss 触发?", await pg.evaluate(() => window.__xss));

  // ---- 4. 渲染层中性化：script/img onerror/js: href/iframe/style expression 全过一遍 ----
  await pg.evaluate(() => window.setEditorHTML('<p class="note-title">X</p>' +
    '<p><script>window.__xss=3<\/script>正文</p>' +
    '<p><img src=x onerror="window.__xss=4">图</p>' +
    '<p><a href="javascript:window.__xss=5">点我</a></p>' +
    '<p><iframe src="about:blank"></iframe>框</p>' +
    '<p><span style="width:expression(window.__xss=6)">样式</span></p>'));
  await new Promise(r => setTimeout(r, 500));
  const neutral = await pg.evaluate(() => {
    const dom = window.pmView.dom;
    return {
      script: !!dom.querySelector("script"),
      imgOnerror: !!dom.querySelector("img[onerror]"),
      jsHref: dom.querySelector("a[href^='javascript:']")?.getAttribute("href") || null,
      iframe: !!dom.querySelector("iframe"),
      exprStyle: [...dom.querySelectorAll("[style]")].some(e => /expression/i.test(e.getAttribute("style"))),
      xssFlag: window.__xss,
      savedHTML: (localStorage.getItem("alongside.note") || "").slice(0, 200),
    };
  });
  console.log("[XSS-4] 渲染DOM中性化:", JSON.stringify(neutral, null, 1));
  // 点击 javascript: 链接
  await pg.evaluate(() => { const a = window.pmView.dom.querySelector("a"); if(a) a.click(); });
  await new Promise(r => setTimeout(r, 400));
  console.log("[XSS-4] 点击链接后 __xss:", await pg.evaluate(() => window.__xss));

  // ---- 3. 长文档性能：300 段 ----
  await pg.evaluate(() => {
    let html = '<p class="note-title">长文档300</p>';
    for (let i = 0; i < 300; i++) html += "<p>这是第" + i + "段测试内容，包含足够长度的文字以模拟真实段落的阅读与序列化开销。</p>";
    window.setEditorHTML(html);
  });
  await new Promise(r => setTimeout(r, 600));
  const perf = await pg.evaluate(() => {
    const PM = window.__alongsidePM;
    const t0 = performance.now(); const h = PM.docToHTML(window.pmView.state.doc); const t1 = performance.now();
    const md = PM.docToMarkdown(window.pmView.state.doc); const t2 = performance.now();
    window.saveAll(); const t3 = performance.now();
    const ws = PM.docToHTML(window.pmView.state.doc); const t4 = performance.now();
    return { docToHTMLms: +(t1-t0).toFixed(1), docToMarkdownms: +(t2-t1).toFixed(1), saveAllms: +(t3-t2).toFixed(1), workspaceHTMLms2: +(t4-t3).toFixed(1), htmlKB: +(h.length/1024).toFixed(1), mdKB: +(md.length/1024).toFixed(1) };
  });
  console.log("[PERF-300] 一次:", JSON.stringify(perf));
  // 打字 dispatch 单次耗时（含 ensurePMBlockIds + saveAll 全链路）
  await pg.click("div.pm-editor p:not(.note-title)");
  await pg.keyboard.press("End");
  const times = [];
  for (let i = 0; i < 10; i++) {
    const t = await pg.evaluate(() => {
      const t0 = performance.now();
      window.pmView.dispatch(window.pmView.state.tr.insertText("字"));
      return performance.now() - t0;
    });
    times.push(+t.toFixed(1));
  }
  console.log("[PERF-300] 打字dispatch ms x10:", times.join(","), "| 平均", (times.reduce((a,c)=>a+c,0)/times.length).toFixed(1));
  // 真实键盘输入耗时（含 DOM 渲染）
  const real = [];
  for (let i = 0; i < 6; i++) {
    const t0 = Date.now();
    await pg.keyboard.type("真");
    await pg.waitForTimeout(30);
    real.push(Date.now() - t0);
  }
  console.log("[PERF-300] 真实按键+渲染 ms:", real.join(","));

  await b.close();
})().catch(e => { console.error("FATAL:", e); process.exit(1); });
