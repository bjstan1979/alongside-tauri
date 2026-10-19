#!/usr/bin/env node
"use strict";
/* 迁移包隔离回归（P2-8）：实例 A 导出 → 实例 B 两步导入 → 重启收编全链。
   覆盖：管理员门、损坏包拒收、报告不动数据、暂存自检、收编前旧库备份、
   owner/成员数据按用户键迁移语义（成员需同名重建账号）、图片替换、
   收编失败保现场（.migrate-corrupt）。纯 Node API 级，不启浏览器。 */
const fs = require("fs");
const os = require("os");
const path = require("path");
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : (fail++, console.error("  ✗ " + name + (detail ? " —— " + detail : ""))); if(ok) console.log("  ✓ " + name); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const harness = require('./_harness');
/* 迁移测试需要两个互相独立的库：fixtureDir 提供目录，startBridge 提供端口/就绪/停止。
   原来这里自己拼 mkdtemp + 固定端口段（23100/23250 + rand），既会撞端口也重复了
   harness 的就绪探测。 */
function instance(name, token){
  const tmp = harness.fixtureDir({ kind:'full', prefix: "alongside-migrate-" + name + "-" });
  let boot = null, errTail = [];
  const start = async () => {
    errTail = [];
    boot = await harness.startBridge({ cwd: tmp, token, stdio: ["ignore", "ignore", "pipe"] });
    boot.child.stderr.on("data", c => { errTail.push(String(c)); if(errTail.length > 8) errTail.shift(); });
    boot.child.on("exit", code => { if(code && code !== 0) errTail.push("进程退出码 " + code); });
  };
  const stop = async () => { if(boot) { await boot.stop(); boot = null; } };
  const api = (p, options = {}, tok = token) => fetch(boot.base + p, { ...options, headers: { "X-Alongside-Token": tok, ...(options.headers || {}) } });
  return { tmp, get port(){ return boot.port; }, start, stop, api };
}
const saveNote = (inst, tok, session, title, md) => inst.api("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session, title, content_md: md }) }, tok).then(r => r.json());
(async () => {
  const A = instance("a", "MIG_A_TOKEN"), B = instance("b", "MIG_B_TOKEN");
  globalThis.__instA = A; globalThis.__instB = B;
  await A.start();
  /* 种子：owner 笔记 + 修订 + 约定 + 记忆 + 图片；成员 alice 及其笔记 */
  const n1 = await saveNote(A, "MIG_A_TOKEN", "mig-s1", "主人的笔记", "# 主人的笔记\n\n第一段。");
  await A.api("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note_uid: n1.note_uid, session: "mig-s1", title: "主人的笔记", content_md: "# 主人的笔记\n\n第一段。\n\n第二段。", expected_version: 1 }) });
  await A.api("/api/memory", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: "迁移记忆：用户在测试迁移。" }) });
  await A.api('/api/companion-memory', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({note_uid:n1.note_uid,content:'陪伴约定：先听我说。',expected_version:0})});
  fs.mkdirSync(path.join(A.tmp, "images"));
  fs.writeFileSync(path.join(A.tmp, "images", "mig-image.png"), Buffer.from("89504e470d0a1a0a0000", "hex"));
  /* 单用户：旧版成员数据只存在于库里（无令牌可读），迁移包必须原样带走、不得并入 owner */
  { const { DatabaseSync } = require("node:sqlite"); const adb = new DatabaseSync(path.join(A.tmp, "alongside.db"));
    adb.prepare("INSERT INTO notes(user,note_uid,session,title,content_md) VALUES('alice','alice-legacy','alice-s1','爱丽丝的笔记','alice 内容')").run(); adb.close(); }

  console.log("▸ 导出（实例 A）");
  const rExp = await A.api("/api/migrate/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dir: path.join(os.tmpdir(), "migrate-export-" + Date.now()) }) });
  const exp = await rExp.json();
  check("导出成功且自校验", rExp.status === 200 && exp.ok && exp.counts.notes >= 2 && fs.existsSync(path.join(exp.path, "manifest.json")), JSON.stringify(exp).slice(0, 200));
  const exportedManifest=JSON.parse(fs.readFileSync(path.join(exp.path,"manifest.json"),"utf8"));
  check("导出清单带数据架构版本", exportedManifest.schemaVersion===1, JSON.stringify({schemaVersion:exportedManifest.schemaVersion}));
  check("导出声明排除凭据", /excluded/.test(String(exp.credentials)));
  const aliceExp = await A.api("/api/migrate/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, "not-a-valid-token");
  check("错误令牌导出被拒", aliceExp.status === 401, String(aliceExp.status));
  check("迁移包不含成员令牌", !fs.existsSync(path.join(exp.path, ".alongside-token")));

  console.log("▸ 导入（实例 B，先校验后暂存）");
  await B.start();
  await saveNote(B, "MIG_B_TOKEN", "b-s1", "B 自己的旧笔记", "B local");
  fs.mkdirSync(path.join(B.tmp, "images"), { recursive: true });
  fs.writeFileSync(path.join(B.tmp, "images", "b-local.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  check("垃圾路径被拒", (await B.api("/api/migrate/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: path.join(os.tmpdir(), "not-exist-" + Date.now()) }) })).status === 400);
  const tampered = path.join(os.tmpdir(), "migrate-tampered-" + Date.now());
  fs.cpSync(exp.path, tampered, { recursive: true });
  const dbBuf = fs.readFileSync(path.join(tampered, "alongside.db"));
  dbBuf[dbBuf.length - 10] ^= 0xff;
  fs.writeFileSync(path.join(tampered, "alongside.db"), dbBuf);
  check("损坏包校验被拒", (await B.api("/api/migrate/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: tampered }) })).status === 400);
  const rep = await (await B.api("/api/migrate/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: exp.path }) })).json();
  check("校验报告不动数据", rep.staged === false && rep.report.counts.notes >= 2 && (await B.api("/api/notes")).status === 200 && (await (await B.api("/api/notes")).json()).notes.length === 1, JSON.stringify(rep).slice(0, 160));
  const staged = await (await B.api("/api/migrate/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: exp.path, confirm: true }) })).json();
  check("确认后暂存成功", staged.staged === true);
  check("pending 标记可查", (await (await B.api("/api/migrate/pending")).json()).pending === true);

  console.log("▸ 重启收编（实例 B）");
  await B.stop(); await B.start();
  const pre = fs.readdirSync(B.tmp).filter(n => n.startsWith(".pre-migrate-"));
  check("收编前旧数据已备份", pre.length === 1 && fs.existsSync(path.join(B.tmp, pre[0], "alongside.db")), pre.join(","));
  const bNotes = await (await B.api("/api/notes")).json();
  check("A 的 owner 笔记已生效", bNotes.notes.some(n => n.title === "主人的笔记"), JSON.stringify(bNotes).slice(0, 160));
  check("B 原有数据被整体替换（可从备份找回）", !bNotes.notes.some(n => n.title === "B 自己的旧笔记"));
  check("owner 记忆随包迁移", ((await (await B.api("/api/memory")).json()).content || "").includes("迁移记忆"));
  check('陪伴记忆按原笔记归属随包迁移', (await (await B.api('/api/companion-memory?note_uid='+n1.note_uid)).json()).content==='陪伴约定：先听我说。');
  const memoryLedger=await (await B.api('/api/companion-memory/revisions?note_uid='+n1.note_uid)).json();
  check('陪伴记忆修订账本随包迁移', memoryLedger.current_version===1&&memoryLedger.revisions?.some(r=>r.content_len==='陪伴约定：先听我说。'.length&&r.origin==='user'),JSON.stringify(memoryLedger).slice(0,200));
  check("图片已替换为包内版本", fs.existsSync(path.join(B.tmp, "images", "mig-image.png")) && !fs.existsSync(path.join(B.tmp, "images", "b-local.png")));
  check("pending 标记已消费", (await (await B.api("/api/migrate/pending")).json()).pending === false);
  { const { DatabaseSync } = require("node:sqlite"); const bdb = new DatabaseSync(path.join(B.tmp, "alongside.db"), { readOnly: true });
    const legacyRows = bdb.prepare("SELECT count(*) n FROM notes WHERE user='alice' AND title='爱丽丝的笔记'").get().n; bdb.close();
    const ownerNotes = await (await B.api("/api/notes")).json();
    check("旧成员数据随包迁移且不并入 owner", legacyRows === 1 && !ownerNotes.notes.some(n => n.title === "爱丽丝的笔记"), "rows=" + legacyRows); }

  console.log("▸ 收编失败保现场（实例 B 二次迁移，暂存后破坏包）");
  await (await B.api("/api/migrate/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: exp.path, confirm: true }) })).json();
  const pendDb = path.join(B.tmp, ".migrate-pending", "alongside.db");
  const buf = fs.readFileSync(pendDb); buf[buf.length - 10] ^= 0xff; fs.writeFileSync(pendDb, buf);
  await B.stop(); await B.start();
  const afterNotes = await (await B.api("/api/notes")).json();
  check("收编失败保持现有数据", afterNotes.notes.some(n => n.title === "主人的笔记"), JSON.stringify(afterNotes).slice(0, 120));
  check("现场保留在 .migrate-corrupt", fs.readdirSync(B.tmp).some(n => n.startsWith(".migrate-corrupt-")));
  check("pending 已清", (await (await B.api("/api/migrate/pending")).json()).pending === false);

  await A.stop(); await B.stop();
  console.log(`\n迁移包回归：${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("FATAL:", e); process.exitCode = 2; }).finally(() => {
  /* 防僵尸：任何退出路径都杀掉两个隔离实例（曾因 FATAL 退出漏杀占死端口池） */
  for(const inst of [globalThis.__instA, globalThis.__instB]) try{ inst && inst.stop(); }catch(e){}
  setTimeout(() => process.exit(process.exitCode || 0), 300);
});
