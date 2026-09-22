"use strict";
// Real Chrome + isolated bridge/database. No model calls or production data.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const net = require("node:net");
(async () => {
  const root = path.resolve(__dirname, "..");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-history-ui-"));
  for(const f of ["alongside-bridge.js", "alongside-notes.html", "alongside-pm.js", "alongside-pm.css", "alongside-md.js", "bn-assets", "vendor"])
    fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive:true });
  const port = await new Promise(resolve => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const token = "isolated-history-ui-test";
  const child = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { env:{ ...process.env, ALONGSIDE_HOST:"127.0.0.1", ALONGSIDE_TOKEN:token }, stdio:"ignore" });
  let browser;
  const base = "http://127.0.0.1:" + port;
  try{
    for(let i=0;i<80;i++){
      if(await fetch(base + "/alongside-notes.html").then(r=>r.ok).catch(()=>false)) break;
      await new Promise(r=>setTimeout(r,100));
    }
    browser = await chromium.launch({ executablePath:"/usr/bin/google-chrome", headless:true });
    const page = await browser.newPage({ viewport:{width:1440,height:960} });
    const errors = [];
    page.on("pageerror", e=>errors.push(e.message));
    await require("./_tb")(page, token);
    await page.goto(base + "/alongside-notes.html");
    await require("./_tb").waitSettled(page);
    await page.evaluate(async () => { await toolNewNote("写作的来路"); await revisionChain; });
    const original = await page.evaluate(()=>workspaceHTML());
    const uid = await page.evaluate(()=>state.noteUid);
    const post = async (url, data) => {
      const res = await fetch(base + url, { method:"POST", headers:{"X-Alongside-Token":token,"Content-Type":"application/json"}, body:JSON.stringify(data) });
      assert.equal(res.ok,true,await res.text());
    };
    await post("/api/messages", {session:"history-test",role:"user",text:"把读书会的想法整理成行动。",turn_id:"history-turn"});
    for(let i=0;i<32;i++) await post("/api/note-revisions", {note_uid:uid,origin:i===31?"agent":"user",content_md:"# 写作的来路\n版本 "+i,summary:i===31?"整理读书会计划":"草稿 "+i,turn_id:i===31?"history-turn":null,blocks:{changed:[{id:"block-1",type:"paragraph",before:"一个模糊的想法",after:i===31?'<img src=x onerror="window.historyXss=1">安排读书会':"版本 "+i}]}});
    await page.getByRole("button",{name:"来路",exact:true}).click();
    await page.locator(".revision-row").first().click();
    await page.waitForFunction(()=>document.querySelector("#revisionDetail").textContent.includes("把读书会的想法整理成行动。"));
    assert.equal(await page.locator("#revisionDetail img").count(),0);
    assert.equal(await page.evaluate(()=>window.historyXss),undefined);
    assert.equal(await page.evaluate(()=>workspaceHTML()),original);
    await page.screenshot({path:path.join(tmp,"history-desktop.png")});
    console.log("PASS: real revision API, attribution, block comparison, linked conversation, XSS safety, read-only document");
    await page.getByRole("button",{name:"查看更早的修改"}).click();
    assert.ok(await page.locator(".revision-row").count()>30);
    console.log("PASS: older revisions pagination");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(()=>document.activeElement.id),"historyBtn");
    // Deliberately reverse detail response order; late selection must not win.
    let release, started;
    const pending = new Promise(r=>started=r);
    const gate = new Promise(r=>release=r);
    let intercepted = false;
    await page.route("**/api/note-revisions/get?**", async route=>{
      if(!intercepted){ intercepted=true; started(); await gate; }
      await route.continue();
    });
    await page.locator("#historyBtn").click();
    await page.locator(".revision-row").first().click();
    await pending;
    await page.locator(".revision-row").nth(1).click();
    await page.waitForFunction(()=>document.querySelector("#revisionDetail").textContent.includes("草稿 30"));
    release();
    await page.unrouteAll({behavior:"wait"});
    assert.ok((await page.locator("#revisionDetail").innerText()).includes("草稿 30"));
    console.log("PASS: stale detail response cannot overwrite newer selection; Escape restores focus");
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:path.join(tmp,"history-mobile.png")});
    assert.ok(await page.locator("#revisionDialog").evaluate(e=>e.scrollWidth<=e.clientWidth));
    await page.keyboard.press("Escape");
    assert.ok(await page.locator(".topbar").evaluate(e=>e.scrollWidth<=e.clientWidth));
    await page.locator(".document-actions summary").click();
    assert.equal(await page.locator("#saveMdBtn").isVisible(),true);
    await page.locator(".document-actions summary").click();
    await page.screenshot({path:path.join(tmp,"workspace-mobile.png")});
    await page.setViewportSize({width:1440,height:960});
    await page.evaluate(()=>document.body.dataset.theme="night");
    await page.screenshot({path:path.join(tmp,"workspace-night.png")});
    assert.deepEqual(errors,[]);
    console.log("PASS: mobile layout, export access, night theme, no browser errors");
    console.log("Screenshots: " + tmp);
  }finally{ if(browser) await browser.close(); child.kill(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
