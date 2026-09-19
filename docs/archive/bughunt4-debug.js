"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const r = await page.evaluate(async () => {
    setEditorHTML('<p class="h">冲突测试</p><p>本地草稿版本A后续修改。</p>');
    await toolSaveNote("冲突测试", true);
    // 直接改库
    const r2 = await fetch(BRIDGE_URL + "/api/notes", { method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({ session: state.session, title: "冲突测试", content_md: "数据库版本B。", content_html: '<p class="note-title">冲突测试</p><p>数据库版本B。</p>' }) });
    // 重新调 restore 逻辑看走哪个分支
    const r3 = await fetch(BRIDGE_URL + "/api/notes/get", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({ session:state.session }) });
    const { note } = await r3.json();
    const localHtml = localStorage.getItem("alongside.note");
    const dbHtml = note.content_html || (note.content_md ? mdToNoteHTMLSafe(note.content_md) : "");
    const norm = h => (h || "").replace(/\s+/g, " ").replace(/ data-block-id="[^"]*"/g, "").trim();
    return {
      noteTitle: note.title, NOTE_NAME,
      标题相同短路: note.title === NOTE_NAME,
      localNorm: norm(localHtml).slice(0, 60),
      dbNorm: norm(dbHtml).slice(0, 60),
      内容不同: norm(localHtml) !== norm(dbHtml),
      _conflictPending: !!state._conflictPending,
    };
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
  // 清理
  const { firefox: f2 } = require("playwright");
  const b2 = await f2.launch(); const p2 = await (await b2.newContext()).newPage();
  await p2.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await p2.evaluate(async () => {
    const r = await fetch(BRIDGE_URL + "/api/notes/get", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ session: state.session }) });
    const { note } = await r.json();
    if(note && note.title === "冲突测试") await fetch(BRIDGE_URL + "/api/notes/delete", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ id: note.id }) });
  }).catch(()=>{});
  await b2.close();
})();
