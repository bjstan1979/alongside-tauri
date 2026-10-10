#!/usr/bin/env node
"use strict";
/* Real Chrome / isolated bridge regression. Uses shipped bundles, never builds.
 * Real DOCX + real mammoth/turndown; only vendor response timing/failure and
 * convertToHtml completion timing are injected. Each scenario has fresh globals.
 * Run: node test/regression-vendor-import.js */
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), net = require('node:net');
const { spawn } = require("node:child_process");
const tb = require("./_tb");
const ROOT = path.join(__dirname, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-vendor-import-"));
const TOKEN = "VENDOR_IMPORT_REGRESSION_TOKEN";
const KEEP_ARTIFACTS = process.env.KEEP_ARTIFACTS === "1";
let bridge, browser, pass = 0, fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass++; console.log("PASS " + name); }
  else { fail++; console.error("FAIL " + name + " " + detail); }
};
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
async function snapshot(page) {
  return page.evaluate(() => ({
    html: workspaceHTML(), epoch: state.docEpoch,
    backups: Object.keys(localStorage).filter(k => k.startsWith("alongside.note.backup.")).sort()
      .map(k => ({ key: k, value: localStorage.getItem(k) })),
    toasts: window.__importToasts.slice()
  }));
}
async function seed(page, text) {
  const before = await snapshot(page);
  const ok = await page.evaluate(async text => {
    return await setEditorHTML(mdToNoteHTMLSafe(text), "vendor import regression");
  }, text);
  if (!ok) throw new Error("setEditorHTML returned false");
  await page.waitForFunction(() => __alongsideBN.ready());
  const after = await snapshot(page);
  check("setEditorHTML remount increments docEpoch", after.epoch > before.epoch,
    JSON.stringify({ before: before.epoch, after: after.epoch }));
  return after;
}
async function choose(page, docx) {
  await page.evaluate(() => { window.__importToasts.length = 0; document.querySelector("#loadDocxBtn").click(); });
  await page.locator(".ask-confirm-dialog").waitFor();
  const chooser = page.waitForEvent("filechooser", { timeout: 10000 });
  await page.locator(".ask-confirm-yes").click();
  await (await chooser).setFiles(docx);
}
async function waitToast(page, pattern) {
  await page.waitForFunction(source => window.__importToasts.some(t => new RegExp(source).test(t)), pattern, { timeout: 12000 });
}
(async () => {
  for (const f of require("./_server-files").FILES) fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
  for (const dir of ["vendor", "bn-assets"]) fs.cpSync(path.join(ROOT, dir), path.join(tmp, dir), { recursive: true });
  fs.writeFileSync(path.join(tmp, ".alongside-token"), TOKEN + "\n", { mode: 0o600 });
  const port = await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  bridge = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { cwd: tmp, env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:TOKEN,ALONGSIDE_TLS_CERT:'',ALONGSIDE_TLS_KEY:''}, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}/`;
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (bridge.exitCode !== null) throw new Error("isolated bridge exited: " + bridge.exitCode);
    try { if ((await fetch(url)).ok) { ready = true; break; } } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  if (!ready) throw new Error("isolated bridge did not start");
  browser = await tb.launchBrowser();
  console.log("Browser: " + browser.version() + "; shipped bundle (no build), isolated bridge " + url);
  async function newPage() {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await context.newPage();
    await tb(page, TOKEN);
    await page.addInitScript(t => {
      localStorage.clear(); localStorage.setItem("alongside_bridge_token", t); localStorage.setItem("alongside.mode", "quiet");
      window.__importToasts = [];
      new MutationObserver(() => {
        const text = document.querySelector("#toast")?.textContent;
        if (text && window.__importToasts.at(-1) !== text) window.__importToasts.push(text);
      }).observe(document, { subtree: true, childList: true, characterData: true });
    }, TOKEN);
    await page.goto(url, { waitUntil: "commit", timeout: 15000 });
    await page.waitForFunction(() => window.pmView && window.__alongsidePM && window.__alongsideBN?.ready() && window.state?.booted,
      null, { timeout: 25000 });
    await tb.waitSettled(page);
    return { context, page };
  }
  const docx = path.join(tmp, "regression-import.docx");
  const setup = await newPage();
  try {
    await seed(setup.page, "Imported DOCX sentinel");
    const bytes = await setup.page.evaluate(async () => {
      const blocks = __alongsideBN.getDocument();
      return Array.from(new Uint8Array(await (await __alongsidePM.docxExportBlocks(blocks, "Import regression")).arrayBuffer()));
    });
    fs.writeFileSync(docx, Buffer.from(bytes));
    console.log("Real DOCX fixture: " + bytes.length + " bytes");
  } finally { await setup.context.close(); }

  for (const mode of ["network-switch", "convert-switch", "normal", "retry-404", "retry-no-global"]) {
    const { context, page } = await newPage();
    const gate = deferred(), entered = deferred();
    let requests = 0;
    try {
      await page.route("**/vendor/mammoth.browser.min.js", async route => {
        requests++;
        if (mode === "network-switch") { entered.resolve(); await gate.promise; }
        if (requests === 1 && mode === "retry-404") return route.fulfill({ status: 404, body: "not found" });
        if (requests === 1 && mode === "retry-no-global") return route.fulfill({ status: 200, contentType: "text/javascript", body: "/* loaded but no mammoth global */" });
        let body = fs.readFileSync(path.join(tmp, "vendor/mammoth.browser.min.js"), "utf8");
        if (mode === "convert-switch") body += `\n;(()=>{const original=window.mammoth.convertToHtml.bind(window.mammoth);window.__convertRelease=null;window.mammoth.convertToHtml=async (...args)=>{const result=await original(...args);window.__convertedResult=result;await new Promise(r=>window.__convertRelease=r);return result;};})();`;
        await route.fulfill({ status: 200, contentType: "text/javascript", body });
      });
      const original = await seed(page, "ORIGINAL_WORKSPACE_" + mode);
      await choose(page, docx);
      if (mode.startsWith("retry-")) {
        await waitToast(page, "Word.*失败");
        const failed = await snapshot(page);
        check(mode + " failed load leaves document and backups untouched", failed.html === original.html && failed.backups.length === original.backups.length, JSON.stringify(failed));
        check(mode + " failed script removed", await page.locator('script[src*="mammoth.browser.min.js"]').count() === 0);
        await choose(page, docx);
      }
      if (mode === "network-switch" || mode === "convert-switch") {
        if (mode === "network-switch") {
          await Promise.race([entered.promise, new Promise((_, reject) => setTimeout(() => reject(new Error("mammoth request not observed")), 10000))]);
        } else {
          await page.waitForFunction(() => typeof window.__convertRelease === "function", null, { timeout: 15000 });
          check("real mammoth converted DOCX before delayed completion", await page.evaluate(() => __convertedResult.value.includes("Imported DOCX sentinel")));
        }
        const replacement = await seed(page, "NEW_WORKSPACE_" + mode);
        gate.resolve();
        if (mode === "convert-switch") await page.evaluate(() => window.__convertRelease());
        await waitToast(page, "已取消导入|已读入");
        const after = await snapshot(page);
        check(mode + " preserves replacement workspace", after.html === replacement.html && after.epoch === replacement.epoch, JSON.stringify(after));
        check(mode + " shows cancellation, not success", after.toasts.some(t => t.includes("已取消导入")) && !after.toasts.some(t => t.includes("已读入")), JSON.stringify(after.toasts));
        check(mode + " creates no stale backup", JSON.stringify(after.backups) === JSON.stringify(original.backups));
        console.log("EVIDENCE " + mode + " " + JSON.stringify({ originalEpoch: original.epoch, replacementEpoch: replacement.epoch, finalEpoch: after.epoch, toasts: after.toasts }));
      } else {
        await waitToast(page, "已读入");
        const after = await snapshot(page);
        const added = after.backups.filter(b => !original.backups.some(old => old.key === b.key));
        check(mode + " imports actual DOCX into same workspace", after.html.includes("Imported DOCX sentinel") && !after.html.includes("ORIGINAL_WORKSPACE_"), after.html);
        check(mode + " backs up original HTML exactly", added.length === 1 && added[0].value === original.html, JSON.stringify(added));
        check(mode + " success toast reports local backup", after.toasts.some(t => t.includes("原内容已本地备份")), JSON.stringify(after.toasts));
        check(mode + " expected vendor request count", requests === (mode.startsWith("retry-") ? 2 : 1), String(requests));
        console.log("EVIDENCE " + mode + " " + JSON.stringify({ requests, backups: added.map(b => b.key), toasts: after.toasts }));
      }
    } catch (e) {
      check(mode + " completes browser scenario", false, e.stack);
      try { console.error("EVIDENCE " + mode + " " + JSON.stringify(await snapshot(page))); } catch {}
    } finally { gate.resolve(); await context.close(); }
  }
})().catch(e => { console.error("FATAL", e.stack); fail++; }).finally(async () => {
  if (browser) await browser.close();
  if (bridge) bridge.kill("SIGTERM");
  fs.writeFileSync(path.join(tmp,'result.json'),JSON.stringify({pass,fail},null,2));
  if (KEEP_ARTIFACTS) console.log(`Vendor / Word import regression: ${pass} passed, ${fail} failed; artifacts: ${tmp}`);
  else { fs.rmSync(tmp, { recursive: true, force: true }); console.log(`Vendor / Word import regression: ${pass} passed, ${fail} failed`); }
  process.exitCode = fail ? 1 : 0;
});
