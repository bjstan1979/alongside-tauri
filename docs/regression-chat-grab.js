"use strict";
// 空白区抓取滚动回归：真实 Chrome + 隔离桥接。验证手形光标、拖动跟手、
// 流式跟随联动、气泡内文本选择不受影响。无模型调用、无生产数据。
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-chat-grab-"));
  for(const f of ["alongside-antigravity.js","alongside-references.js","alongside-tasks.js","alongside-task-session.js","alongside-task-tools.js","alongside-history.js","alongside-task-schedule.js","alongside-web.js","alongside-context.js","alongside-context-store.js","alongside-protection.js","alongside-backup-data.js","alongside-core.js","alongside-pages.js","alongside-bridge.js","alongside-notes.html","alongside-host.js","alongside-host.css","alongside-pm.js","alongside-pm.css","alongside-md.js","bn-assets","vendor"])
    fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive:true });
  const port = await new Promise(resolve => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const token = "chat-grab-test-token";
  const child = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { env:{ ...process.env, ALONGSIDE_HOST:"127.0.0.1", ALONGSIDE_TOKEN:token }, stdio:"ignore" });
  let browser;
  const base = "http://127.0.0.1:" + port;
  const check = s => console.log("PASS: " + s);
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
    await page.goto(base + "/alongside-notes.html",{waitUntil:"commit"});
    await require("./_tb").waitSettled(page);
    await page.evaluate(async () => { await toolNewNote("抓取滚动测试"); });
    // 灌入足够多的历史消息,让线程可滚动
    await page.evaluate(async () => {
      for(let i=0;i<30;i++){
        const row=document.createElement("div");row.className="b-row";
        const msg=document.createElement("div");msg.className="b-msg ai";msg.textContent="历史消息 "+i+"。".repeat(40);
        row.appendChild(msg);document.getElementById("bThread").appendChild(row);
      }
    });
    const th = () => page.evaluate(() => { const t=document.getElementById("bThread"); return {top:t.scrollTop,max:t.scrollHeight-t.clientHeight}; });
    // 初始在顶部(历史消息直接 append,未触发跟随)
    // T1 手形光标:空白区域(gap/两侧)为 grab,气泡内为 auto
    const gapBox = await page.locator("#bThread").boundingBox();
    const cursorBlank = await page.evaluate(({x,y})=>getComputedStyle(document.elementFromPoint(x,y) || document.body).cursor, {x:gapBox.x+2, y:gapBox.y+gapBox.height/2});
    assert.equal(cursorBlank, "grab");
    const aiBox = await page.locator(".b-msg.ai").first().boundingBox();
    const cursorMsg = await page.evaluate(({x,y})=>{const elx=document.elementFromPoint(x,y);return elx?getComputedStyle(elx.closest(".b-msg")?elx:elx).cursor:"none";}, {x:aiBox.x+aiBox.width/2, y:aiBox.y+4});
    assert.ok(cursorMsg==="auto"||cursorMsg==="text", "气泡内光标应为 auto/text,实际 "+cursorMsg);
    check("T1 空白区手形光标、气泡内保持原生光标");
    // T2 按住向下拖 = 看历史(scrollTop 减小)
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2);
    await page.mouse.down();
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2+160, {steps:8});
    await page.mouse.up();
    const afterDown = await th();
    assert.ok(afterDown.top===0, "顶部再往下拖应保持 0,实际 "+afterDown.top);
    // 先滚到底部再拖
    await page.evaluate(()=>{const t=document.getElementById("bThread");t.scrollTop=t.scrollHeight;});
    const before = await th();
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2);
    await page.mouse.down();
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2+200, {steps:10});
    await page.mouse.up();
    const after = await th();
    assert.ok(after.top < before.top-80, "向下拖应大幅减小 scrollTop: "+before.top+" → "+after.top);
    check("T2 按住空白区下拖查看历史,内容跟手");
    // T3 上拖回最新(负方向,行程适中为 T4 留出离底距离)
    const beforeUp = await th();
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2);
    await page.mouse.down();
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2-80, {steps:10});
    await page.mouse.up();
    const afterUp = await th();
    assert.ok(afterUp.top > beforeUp.top+30, "向上拖应增大 scrollTop: "+beforeUp.top+" → "+afterUp.top);
    check("T3 按住空白区上拖回到最新");
    // T4 跟随联动（真实管线 addAIMsg → threadAdd → followChat）：T3 拖动后视图已不在底部，
    // 新消息不应把视线拉到底部（距底仍应远大于一条消息高度）
    const mid = await th();
    await page.evaluate(()=>window.addAIMsg("新消息不应拉走视线"));
    await page.waitForTimeout(120);
    const stayMid = await th();
    assert.ok(stayMid.max-stayMid.top>100, "非跟随态下新消息不应把视线拉到底部,距底仅 "+(stayMid.max-stayMid.top));
    check("T4 拖离底部后流式跟随自动暂停");
    // T5 拖回底部恢复跟随：先滚到距底 100px 处，拖动行程足够触底，再用真实管线追加消息
    await page.evaluate(()=>{const t=document.getElementById("bThread");t.scrollTop=t.scrollHeight-t.clientHeight-100;});
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2);
    await page.mouse.down();
    await page.mouse.move(gapBox.x+4, gapBox.y+40, {steps:8});
    await page.mouse.up();
    await page.waitForTimeout(50);
    await page.evaluate(()=>window.addAIMsg("跟随恢复后的消息"));
    await page.waitForTimeout(150);
    const backBottom = await th();
    assert.ok(backBottom.max-backBottom.top<=8, "拖回底部后应恢复跟随,差距 "+(backBottom.max-backBottom.top));
    check("T5 拖回底部恢复流式跟随");
    assert.equal(errors.length, 0, "页面错误: "+errors.join(" | "));
    console.log("chat-grab 回归全部通过");
  }catch(e){ console.error("FAIL:", e.message); process.exitCode=1; }
  finally{ if(browser) await browser.close(); child.kill("SIGTERM"); }
})();
