/* 探针: img payload 引号逃逸 → 全链路 XSS 验证（保存→重载→fire dialog） */
const { firefox } = require("playwright");
(async () => {
  const b = await firefox.launch({ headless: true });
  const ctx = await b.newContext();
  const pg = await ctx.newPage();
  let fired = 0;
  pg.on("dialog", async d => { fired++; console.log("!!! DIALOG FIRED:", d.message()); await d.dismiss(); });
  await pg.goto("http://localhost:8787/alongside-notes.html");
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await pg.evaluate(() => localStorage.clear());
  // 注入 payload（模拟 AI/数据库内容源：save_note→restore / load_note 走的都是这段 HTML）
  await pg.evaluate(() => {
    window.setEditorHTML('<p class="note-title">X</p><div class="art img" data-block-id="i1"><div class="art-tag">图片 · 并肩生成</div><img src=\'x" onerror="window.__xssImg=1\'></div>');
    window.__xssImg = 0;
  });
  // 模拟刷新恢复：localStorage 已含转义后 HTML；直接重载页面
  await pg.reload();
  await pg.waitForFunction(() => !!(window.pmView && window.__alongsidePM), null, { timeout: 20000 });
  await new Promise(r => setTimeout(r, 500));
  const dom = await pg.evaluate(() => ({ img: !!document.querySelector(".pm-editor .art img"), xss: window.__xssImg || 0, outer: (document.querySelector(".pm-editor .art img")||{}).outerHTML }));
  console.log("after reload:", JSON.stringify(dom).slice(0, 300));
  console.log("dialog fired:", fired);
  await b.close();
})().catch(e => { console.error("FATAL", e); process.exit(1); });
