#!/usr/bin/env node
"use strict";
/* Markdown 往返黄金语料性质测试（P1-4，见 docs/project-assessment-2026-09.md）。
   管线：md --mdToNoteHTMLSafe--> 工作区 HTML --setEditorHTML--> BN 块 --docToMarkdown--> md。
   每条语料断言三层不变量：
     A. 忠实：app 方言的语料一次往返后 md1 === md0（foreign 语料豁免，见 corpus 注记）
     B. 幂等：md1 === md2 === md3（三轮导出-重导计数恒定）
     C. 结构：相邻两次导入的块结构（id 按文档序归一后）逐键相等（AlongsideCore.equal）
   外加黄金层：每条语料的 md1 必须等于语料文件里锁定的 golden——BlockNote 升级或
   序列化改动导致输出漂移时门禁变红，强制人工重验后 --bless 重锁。
   用法：node docs/regression-md-roundtrip.js [--bless]
   --bless：以当前输出重写语料文件的 golden 字段（审查 diff 后再提交，不得盲锁）。
   已知 md 不承载的属性（语料不做要求，见 README「Markdown 不承载全部编辑器属性」）：
   下划线、块背景色、对齐、列宽。隔离桥接 + 系统 Chrome，不接触生产数据。 */
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const CORPUS = path.join(__dirname, "md-roundtrip-corpus.json");
const BLESS = process.argv.includes("--bless");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-md-roundtrip-"));
for(const f of ["alongside-antigravity.js",'alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js',"alongside-core.js",'alongside-pages.js','alongside-page-links.js','alongside-links-store.js', "alongside-bookshelves.js", "alongside-bridge.js", "alongside-notes.html","alongside-host.js","alongside-host.css","alongside-pm.js","alongside-md.js","alongside-pm.css"])
  fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
fs.cpSync(path.join(ROOT, "vendor"), path.join(tmp, "vendor"), { recursive: true });
const TOKEN = "MD_ROUNDTRIP_TOKEN";
fs.writeFileSync(path.join(tmp, ".alongside-token"), TOKEN + "\n", { mode: 0o600 });
const bridgePort = 22900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${bridgePort}`;
const bridge = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(bridgePort)], { cwd: tmp, stdio: "ignore" });
let pass = 0, fail = 0, blessed = 0;
const problems = [];
function check(name, ok, detail = ""){
  if(ok){ pass++; console.log("  ✓ " + name); }
  else { fail++; console.error("  ✗ " + name + (detail ? " —— " + detail : "")); problems.push(name + (detail ? "： " + detail : "")); }
}
const waitBridge = async () => {
  for(let i = 0; i < 80; i++){ try{ if((await fetch(BASE + "/")).ok) return; }catch(e){} await new Promise(r => setTimeout(r, 100)); }
  throw new Error("隔离桥接启动超时");
};
const firstDiff = (a, b) => {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while(i < n && a[i] === b[i]) i++;
  const show = s => JSON.stringify(s.slice(Math.max(0, i - 30), i + 40));
  const cc = x => i < x.length ? "U+" + x.codePointAt(i).toString(16) : "EOF(len " + x.length + ")";
  return `首个差异@${i}：got[${cc(a)}] want[${cc(b)}] 上下文 got=${show(a)} want=${show(b)}`;
};
(async () => {
  await waitBridge();
  const corpus = JSON.parse(fs.readFileSync(CORPUS, "utf8"));
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await require("./_tb").hostHarness(page);
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(String(e.message || e)));
  await page.addInitScript(t => {
    try{ localStorage.clear(); localStorage.setItem("alongside_bridge_token", t); localStorage.setItem("alongside.mode", "quiet"); }catch(e){}
  }, TOKEN);
  await page.goto(BASE + "/", { waitUntil: "commit", timeout: 15000 });
  await page.waitForFunction(() => !!(window.pmView && window.__alongsidePM && window.__alongsideBN && window.__alongsideBN.ready()), null, { timeout: 20000 });

  for(const c of corpus.cases){
    console.log("▸ " + c.name);
    const r = await page.evaluate(async c => {
      const PM = window.__alongsidePM, BN = window.__alongsideBN;
      const setDoc = async html => {
        if(!setEditorHTML(html)) throw new Error("setEditorHTML 返回 false");
        await new Promise(r2 => setTimeout(r2, 450));
        /* 硬重挂后文档可能尚未稳定：连续两次采样一致才继续，防读取时序抖动 */
        let last = null;
        for(let k = 0; k < 10; k++){
          const cur = JSON.stringify(BN.getDocument());
          if(cur === last) break;
          last = cur;
          await new Promise(r2 => setTimeout(r2, 120));
        }
        if(!BN.ready()) throw new Error("替换后编辑器未就绪");
      };
      /* 块 id 按文档序归一：md 不携带 id，导入必然重新生成 uuid，结构比较只看形状 */
      const norm = blocks => {
        let i = 0;
        const walk = bs => (bs || []).map(b => {
          const out = { ...b, id: "n" + (i++) };
          if(b.children && b.children.length) out.children = walk(b.children);
          return out;
        });
        return walk(blocks);
      };
      const types = bs => (bs || []).map(b => b.type + (b.children && b.children.length ? "(" + types(b.children) + ")" : ""));
      /* md 语料走载入管线（mdToNoteHTMLSafe）；html 语料直接注入真实样式，
         用于固定点盲区（如 ~~文字~~ 字面量与 strike 样式往返同形，只有样式种子能区分） */
      const seed = c.html != null ? c.html : mdToNoteHTMLSafe(c.md);
      await setDoc(seed);
      const doc0 = BN.getDocument();
      const md1 = PM.docToMarkdown();
      await setDoc(mdToNoteHTMLSafe(md1));
      const doc1 = BN.getDocument();
      const md2 = PM.docToMarkdown();
      await setDoc(mdToNoteHTMLSafe(md2));
      const doc2 = BN.getDocument();
      const md3 = PM.docToMarkdown();
      return { types0: types(doc0), types1: types(doc1), md1, md2, md3,
        idem: md1 === md2 && md2 === md3,
        struct: window.AlongsideCore ? AlongsideCore.equal(norm(doc1), norm(doc2)) : JSON.stringify(norm(doc1)) === JSON.stringify(norm(doc2)),
        struct0: window.AlongsideCore ? AlongsideCore.equal(norm(doc0), norm(doc1)) : JSON.stringify(norm(doc0)) === JSON.stringify(norm(doc1)),
        n0: JSON.stringify(norm(doc0)), n1: JSON.stringify(norm(doc1)) };
    }, c);
    const canonical = r.md1;
    const golden = c.golden == null ? canonical : c.golden;
    if(!BLESS && c.md != null) check("忠实（md1===md0）", c.foreign || r.md1 === c.md, c.foreign ? "foreign 语料豁免" : firstDiff(r.md1, c.md));
    check("幂等（md1===md2===md3）", r.idem, firstDiff(r.md2, r.md3));
    check("结构等价（doc1≡doc2）", r.struct);
    if(c.html != null) check("样式保真（doc0≡doc1）", r.struct0, r.struct0 ? "" : firstDiff(r.n0, r.n1) + " | md1=" + JSON.stringify(r.md1));
    if(!BLESS) check("黄金锁定（md1===golden）", canonical === golden, canonical === golden ? "" : firstDiff(canonical, golden));
    if(BLESS){
      c.golden = canonical;
      blessed++;
      console.log("    bless → " + JSON.stringify(canonical));
      console.log("    块形 " + r.types0 + "  ⇒  " + r.types1);
    } else if(canonical !== golden){
      console.log("    got  md1=" + JSON.stringify(canonical));
      console.log("    want golden=" + JSON.stringify(golden));
      console.log("    块形 " + r.types0 + "  ⇒  " + r.types1);
    }
    if(pageErrors.length){ check("无页面错误", false, pageErrors.join(" | ")); pageErrors.length = 0; }
  }
  await browser.close();
  if(BLESS){
    if(problems.length){
      console.error(`\nBLESS 中止：${problems.length} 项结构性不变量（幂等/结构）未过，禁止带病锁定黄金。先修序列化再 bless。`);
      problems.forEach(p => console.error("  ✗ " + p));
      process.exitCode = 1;
    } else {
      fs.writeFileSync(CORPUS, JSON.stringify(corpus, null, 2) + "\n");
      console.log(`\n已重锁 ${blessed} 条语料黄金 → ${path.relative(ROOT, CORPUS)}。请人工审查 diff：bless 只记录现状，不证明现状正确。`);
    }
  } else {
    console.log(`\nmd 往返黄金语料：${pass} 项断言，${fail} 失败（语料 ${corpus.cases.length} 条 × 忠实/幂等/结构/黄金）`);
    process.exitCode = fail ? 1 : 0;
  }
})().catch(e => { console.error("FATAL:", e); process.exitCode = 1; }).finally(() => { try{ bridge.kill("SIGTERM"); }catch(e){} });
