/* bughunt2 清理：删除本轮测试创建的笔记（title 或 session 含 bughunt2 标识），恢复干净状态 */
const URL_ = "http://localhost:8787";
(async () => {
  const r = await fetch(URL_ + "/api/notes?limit=200");
  const { notes } = await r.json();
  const targets = notes.filter(n => /bughunt2/.test(n.title) || /bughunt2/.test(n.session || ""));
  for (const n of targets) {
    const d = await fetch(URL_ + "/api/notes", { method: "DELETE", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ id: n.id }) });
    console.log("delete", n.id, n.title, d.ok ? "OK" : "FAIL");
  }
  console.log("remaining:", (await (await fetch(URL_ + "/api/notes?limit=200")).json()).notes.length);
})().catch(e => { console.error(e); process.exit(1); });
