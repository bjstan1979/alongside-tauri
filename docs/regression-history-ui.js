"use strict";
// Real Chrome + isolated bridge/database. No model calls or production data.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const net = require("node:net");
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";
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
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", e=>errors.push(e.message));
    await require("./_tb")(page, token);
    await page.addInitScript(()=>localStorage.setItem("alongside.mode","quiet"));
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
    const shared="每个人先写下自己的想法，我们再一起讨论。".repeat(45);
    const before="# 写作的来路\n\n读书会定在周四晚上，每人准备三张卡片。\n\n会上逐个汇报，不留讨论时间。\n\n"+shared+"\n最后请小林确认场地。";
    const after="# 写作的来路\n\n读书会定在周五晚上，每人准备两张卡片。\n\n先用十分钟交换卡片，再一起讨论。\n\n"+shared+'\n最后请小陈确认场地。\n<img src=x onerror="window.historyXss=1">';
    for(let i=0;i<32;i++) await post("/api/note-revisions", {note_uid:uid,origin:i===31?"agent":"user",content_md:i===31?after:i===30?before:"# 写作的来路\n版本 "+i,summary:i===31?"整理读书会计划":"草稿 "+i,turn_id:i===31?"history-turn":null,blocks:{changed:[{id:"block-1",type:"paragraph",before:"只有400字的摘要",after:"摘要无法覆盖完整的改动"}]}});
    await page.getByRole("button",{name:"来路",exact:true}).click();
    await page.locator(".revision-row").first().click();
    await page.waitForFunction(()=>document.querySelector("#revisionDetail").textContent.includes("把读书会的想法整理成行动。"));
    assert.equal(await page.locator("#revisionDetail img").count(),0);
    assert.equal(await page.evaluate(()=>window.historyXss),undefined);
    assert.equal(await page.evaluate(()=>workspaceHTML()),original);
    const detailText=await page.locator("#revisionDetail").innerText();
    for(const redundant of ["这次改了什么","− 删去的文字","+ 新增的文字","其余文字未改动","对比来自完整笔记"])
      assert.ok(!detailText.includes(redundant),"no repeated diff explanation: "+redundant);
    const textDiff=await page.locator(".revision-diff").evaluate(e=>{
      const parts=Array.from(e.querySelectorAll("[data-diff-kind]"),n=>({kind:n.dataset.diffKind,text:n.textContent}));
      return {before:parts.filter(p=>p.kind!=="insert").map(p=>p.text).join(""),after:parts.filter(p=>p.kind!=="delete").map(p=>p.text).join(""),
        deleted:e.querySelector("del")?.textContent,inserted:e.querySelector("ins")?.textContent,
        strike:getComputedStyle(e.querySelector("del")).textDecorationLine,underline:getComputedStyle(e.querySelector("ins")).textDecorationLine};
    });
    assert.equal(textDiff.before,before);assert.equal(textDiff.after,after);
    assert.equal(textDiff.deleted,"四");assert.equal(textDiff.inserted,"五");
    assert.equal(textDiff.strike,"line-through");assert.equal(textDiff.underline,"underline");
    assert.ok(await page.locator(".revision-unchanged:not([open])").count());
    await page.locator(".revision-unchanged summary").first().click();
    assert.ok(await page.locator(".revision-unchanged[open]").count());
    await page.locator(".revision-unchanged summary").first().click();
    await page.screenshot({path:path.join(tmp,"history-desktop.png")});
    console.log("PASS: full-snapshot inline Chinese diff, deletion strike, addition underline, unchanged context folding, linked conversation, XSS safety, read-only document");
    const edgeCases=await page.evaluate(()=>{
      const render=(before,after)=>{const box=document.createElement("div");renderRevisionDiff(box,before,after);return box;};
      const baseline=render(null,"首个版本"),same=render("相同内容","相同内容"),large=render("甲".repeat(30000),"乙".repeat(30000));
      return {baseline:baseline.textContent.includes("首个留存版本") && !baseline.querySelector("del,ins"),
        same:same.textContent.includes("文字相同") && !same.querySelector("del,ins"),
        large:large.textContent.includes("按整段标记") && large.querySelector(".revision-diff del").textContent.length===30000 && large.querySelector(".revision-diff ins").textContent.length===30000};
    });
    assert.deepEqual(edgeCases,{baseline:true,same:true,large:true});
    console.log("PASS: first snapshot, unchanged snapshot and bounded large rewrites have honest lossless displays");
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
    await page.locator(".revision-row").first().click();
    await page.waitForFunction(()=>document.querySelector("#revisionDetail").textContent.includes("整理读书会计划"));
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:path.join(tmp,"history-mobile.png")});
    assert.ok(await page.locator("#revisionDialog").evaluate(e=>e.scrollWidth<=e.clientWidth));
    assert.ok(await page.locator("#revisionDetail").evaluate(e=>e.scrollWidth<=e.clientWidth));
    await page.setViewportSize({width:1440,height:960});
    await page.evaluate(()=>document.body.dataset.theme="night");
    await page.screenshot({path:path.join(tmp,"history-night.png")});
    const colors=await page.locator(".revision-diff").evaluate(e=>({deleted:getComputedStyle(e.querySelector("del")).color,inserted:getComputedStyle(e.querySelector("ins")).color}));
    assert.equal(colors.deleted,"rgb(243, 164, 155)");assert.equal(colors.inserted,"rgb(133, 217, 177)");
    await page.evaluate(()=>document.body.dataset.theme="paper");
    await page.setViewportSize({width:390,height:844});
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
