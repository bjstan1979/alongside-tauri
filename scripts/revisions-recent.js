const HERE = require("node:path").join(__dirname, "..", "test"); /* 文件迁入 scripts/ 前的目录 */
/* 修订账本抽查面（一期验收工具）：查看笔记最近修订，核对归因/绑定是否符合操作回忆。
   用法：node docs/revisions-recent.js [note_uid]        — 省略=最近更新的笔记
         node docs/revisions-recent.js <id> --detail     — 单条修订详情（前后版本+当时对话） */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(HERE, "..");
const TOKEN = (fs.readFileSync(path.join(ROOT, ".alongside-token"), "utf8") || "").trim();
const BASE = process.env.ALONGSIDE_BASE || "http://127.0.0.1:8787";
const H = { "X-Alongside-Token": TOKEN, "Content-Type": "application/json" };
const api = (p, options = {}) => fetch(BASE + p, { ...options, headers: { ...H, ...(options.headers || {}) } });

(async () => {
  const argId = process.argv.includes("--detail") ? process.argv[process.argv.indexOf("--detail") - 1] : null;
  if(argId && /^\d+$/.test(argId)){
    const r = await api(`/api/note-revisions/get?id=${argId}&context=3`);
    const d = await r.json();
    if(!d.revision){ console.log("查询失败:", JSON.stringify(d)); process.exit(1); }
    const rev = d.revision;
    console.log(`修订 #${rev.seq}  ${rev.created_at}  归因: ${rev.actor}(${rev.origin})${rev.tool_name ? "  工具: " + rev.tool_name : ""}`);
    console.log(`摘要: ${rev.summary || "(无)"}`);
    console.log(`turn_id: ${rev.turn_id || "-"}  note_uid: ${rev.note_uid}`);
    const c = d.context || {};
    const fmt = m => `  [${m.created_at}] ${m.role === "user" ? "用户" : m.role === "assistant" ? "并肩" : m.role}${m.tool_name ? "(" + m.tool_name + ")" : ""}: ${String(m.text || "").slice(0, 200)}`;
    if(c.before?.length){ console.log("—— 修改前对话 ——"); c.before.forEach(fmt); }
    if(c.turn?.length){ console.log("—— 触发回合 ——"); c.turn.forEach(fmt); }
    if(c.after?.length){ console.log("—— 之后对话 ——"); c.after.forEach(fmt); }
    console.log("—— 修改前版本 ——\n" + String(d.prev_content_md || "(最早版本)").slice(0, 600));
    console.log("—— 修改后版本 ——\n" + String(rev.content_md || "").slice(0, 600));
    return;
  }
  let uid = process.argv[2];
  if(!uid){
    const r = await api("/api/notes?limit=1");
    const d = await r.json();
    const list = d.notes || d || [];
    uid = list[0]?.note_uid;
    if(!uid){ console.log("库里没有笔记"); process.exit(1); }
  }
  const r = await api(`/api/note-revisions?note_uid=${encodeURIComponent(uid)}&limit=20`);
  if(!r.ok){ console.log("查询失败 HTTP", r.status, await r.text()); process.exit(1); }
  const d = await r.json();
  console.log(`note_uid: ${uid}  共返回 ${d.revisions.length} 条（新→旧）`);
  if(!d.revisions.length) console.log("（暂无修订——账本从部署时刻开始记录）");
  for(const x of d.revisions){
    const tag = { agent: "并肩", user: "你  ", system: "系统" }[x.origin] || x.origin;
    console.log(`#${String(x.seq).padStart(3)} ${x.created_at} [${tag}]${x.tool_name ? " " + x.tool_name : ""} ${x.summary || ""} (${x.content_len}字, id=${x.id})`);
  }
  console.log("\n详情：node docs/revisions-recent.js <id> --detail");
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
