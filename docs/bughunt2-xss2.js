/* bughunt2 补充：inlineToHTML 引号逃逸细节 + insert_image 无 mmx 时的报错路径
   用法: node docs/bughunt2-xss2.js */
const { firefox } = require("playwright");
const __tb = require("./_tb");
const URL = "http://localhost:8787/alongside-notes.html";
const SESS = "s-bughunt2-xss2-" + Date.now();

(async () => {
  const b = await firefox.launch({ headless: true });
  const ctx = await b.newContext();
  const pg = await ctx.newPage();
  await __tb(pg);   // 令牌注入
  pg.on("pageerror", e => console.log("PAGEERROR:", e.message));
  pg.on("dialog", async d => { console.log("!! DIALOG(XSS!):", d.message().slice(0,80)); await d.dismiss(); });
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

  // 引号细节：escapeHTML 不转义 " → 属性边界字符进入 href 输出
  const q = await pg.evaluate(() => {
    const PM = window.__alongsidePM;
    const doc = PM.htmlToDoc('<p class="note-title">T</p><p><a href="a&quot;b&quot;c=x1">L</a></p>');
    const href = doc.content.content[1].content.content[0].marks[0].attrs.href;
    const out = PM.docToHTML(doc);
    return { href, out, rawQuoteInAttr: /<a href="[^"]*"[^a-z]/.test(out) };
  });
  console.log("[Q1] href:", JSON.stringify(q.href), "\n     docToHTML:", q.out.trim(), "\n     引号破坏属性结构?", q.rawQuoteInAttr);

  // insert_image：无 mmx 环境的报错路径
  const img = await pg.evaluate(async () => await window.executeToolCall({
    function: { name: "insert_image", arguments: JSON.stringify({ anchor_text: "正文", prompt: "一只橘猫" }) }
  }));
  console.log("[IMG] insert_image(无mmx):", JSON.stringify(img).slice(0, 220));

  await b.close();
})().catch(e => { console.error("FATAL:", e); process.exit(1); });
