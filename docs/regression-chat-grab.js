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
  for(const f of ["alongside-antigravity.js","alongside-references.js","alongside-tasks.js","alongside-task-session.js","alongside-task-tools.js","alongside-history.js","alongside-task-schedule.js","alongside-web.js","alongside-context.js","alongside-context-store.js","alongside-protection.js","alongside-backup-data.js",'alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js',"alongside-core.js","alongside-pages.js","alongside-page-links.js","alongside-links-store.js", "alongside-bookshelves.js", "alongside-bridge.js", "alongside-notes.html","alongside-host.js","alongside-host.css","alongside-pm.js","alongside-pm.css","alongside-md.js","bn-assets","vendor"])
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
    // 先填实编辑器:PM 异步 boot 会改变中央面板高度进而影响对话面板高度,先稳定布局
    await page.evaluate(()=>setEditorHTML('<h1>占位标题</h1><p>'+"内容段落。".repeat(60)+'</p><p>'+"第二段落。".repeat(60)+'</p>'));
    await page.waitForTimeout(200);
    // 灌入足够多的历史消息,让线程可滚动
    await page.evaluate(async () => {
      for(let i=0;i<12;i++){
        const row=document.createElement("div");row.className="b-row";
        const msg=document.createElement("div");msg.className="b-msg ai";msg.textContent="历史消息 "+i+"。".repeat(40);
        row.appendChild(msg);document.getElementById("bThread").appendChild(row);
      }
    });
    const th = () => page.evaluate(() => { const t=document.getElementById("bThread"); return {top:t.scrollTop,max:t.scrollHeight-t.clientHeight}; });
    // 再追加一条真实管线消息(带 chat-markdown 包裹结构),T1 光标采样用它;followChat 会滚到底部使其可见
    await page.evaluate(()=>window.addAIMsg({body:"采样用的助手回复文本,等待动画结束后测量。"}));
    await page.waitForTimeout(450); // msgIn .3s 动画结束
    // 初始在顶部(历史消息直接 append,未触发跟随)
    // T1 手形光标(JS 判据驱动,需真实 mousemove 触发):空白=gab;气泡文字=text;
    // 气泡 padding/时间戳旁=gab;按钮=pointer
    const gapBox = await page.locator("#bThread").boundingBox();
    const cur = async (x,y)=>{ await page.mouse.move(x,y,{steps:2}); await page.waitForTimeout(30); return page.evaluate(({x,y})=>getComputedStyle(document.getElementById("bThread")).cursor,{x,y}); };
    assert.equal(await cur(gapBox.x+2, gapBox.y+gapBox.height/2), "grab", "空白区应为 grab");
    // 采样气泡前手动滚到底,消除布局微变与 followChat 时序差的影响
    await page.evaluate(()=>{const t=document.getElementById("bThread");t.scrollTop=t.scrollHeight;});
    await page.waitForTimeout(80);
    const threadBox = await page.locator("#bThread").boundingBox();
    const aiBox = await page.locator(".b-msg.ai").last().boundingBox();
    assert.ok(aiBox.y>=threadBox.y && aiBox.y+aiBox.height<=threadBox.y+threadBox.height, "采样气泡应在线程可视区内: ai="+JSON.stringify(aiBox)+" thread="+JSON.stringify(threadBox));
    assert.equal(await cur(aiBox.x+aiBox.width/2, aiBox.y+14), "text", "气泡文字上应为 text");
    assert.equal(await cur(aiBox.x+2, aiBox.y+14), "grab", "气泡左 padding 应为 grab");
    const btn = page.locator(".b-msg .m-acts button").first();
    if(await btn.count()){ const bb=await btn.boundingBox(); if(bb) assert.equal(await cur(bb.x+bb.width/2, bb.y+bb.height/2), "pointer", "按钮应为 pointer"); }
    check("T1 空白/padding 手形、文本 text、按钮 pointer");
    // 短行的行尾仍在 p 元素内，必须按字形范围而非元素范围命中。
    await page.evaluate(()=>{
      const row=document.createElement('div');row.className='b-row';
      row.innerHTML='<div class="b-msg ai" style="width:100%"><p id="grab-probe" style="margin:0;line-height:2.5">短句<strong>加粗</strong></p></div>';
      document.getElementById('bThread').append(row);
      row.scrollIntoView({block:'end'});
    });
    await page.waitForTimeout(450);
    const points=await page.evaluate(()=>{
      const p=document.getElementById('grab-probe'), r=document.createRange();
      r.selectNodeContents(p);const rects=[...r.getClientRects()];
      const first=rects[0],last=rects.at(-1),box=p.getBoundingClientRect();
      return {text:{x:first.left+2,y:(first.top+first.bottom)/2},
        end:{x:last.right-2,y:(last.top+last.bottom)/2},
        edge:{x:last.right,y:(last.top+last.bottom)/2},
        blank:{x:box.right-8,y:(first.top+first.bottom)/2},
        lineGap:{x:first.left+2,y:box.top+1}};
    });
    assert.equal(await cur(points.blank.x,points.blank.y),'grab','短行行尾空白应为 grab');
    assert.equal(await cur(points.lineGap.x,points.lineGap.y),'grab','行高内文字上方空白应为 grab');
    assert.equal(await cur(points.edge.x-0.5,points.edge.y),'text','文字右缘内应为 text');
    assert.equal(await cur(points.edge.x+0.5,points.edge.y),'grab','移动 1px 越过文字边缘即为 grab');
    assert.equal(await cur(points.text.x,points.text.y),'text','实际文字应为 text');
    await page.mouse.down();
    await page.mouse.move(points.end.x,points.end.y,{steps:8});
    await page.mouse.up();
    assert.match(await page.evaluate(()=>getSelection().toString()),/短句加粗/,'跨内联格式文字可原生选择');
    await page.evaluate(()=>getSelection().removeAllRanges());
    const blankBefore=await th();
    await page.mouse.move(points.blank.x,points.blank.y);
    await page.mouse.down();
    await page.mouse.move(points.blank.x,points.blank.y+55,{steps:8});
    await page.mouse.up();
    assert.ok((await th()).top<blankBefore.top-35,'段落行尾空白可拖动滚动');
    check('T1b 行尾、行高空白可抓取，跨格式文字可选择');
    // T2 按住向下拖 = 看历史(scrollTop 减小):先显式归零,拖动后仍应为 0(已到顶)
    await page.evaluate(()=>{const t=document.getElementById("bThread");t.scrollTop=0;});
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
    await page.evaluate(()=>window.addAIMsg({body:"新消息不应拉走视线"}));
    await page.waitForTimeout(120);
    const stayMid = await th();
    assert.ok(stayMid.max-stayMid.top>100, "非跟随态下新消息不应把视线拉到底部,距底仅 "+(stayMid.max-stayMid.top));
    check("T4 拖离底部后流式跟随自动暂停");
    // T5 拖回底部恢复跟随：先滚到距底 100px 处，拖动行程足够触底，再用真实管线追加消息
    await page.evaluate(()=>{const t=document.getElementById("bThread");t.scrollTop=t.scrollHeight-t.clientHeight-60;});
    await page.mouse.move(gapBox.x+4, gapBox.y+gapBox.height/2);
    await page.mouse.down();
    await page.mouse.move(gapBox.x+4, gapBox.y+40, {steps:8});
    await page.mouse.up();
    await page.waitForTimeout(50);
    await page.evaluate(()=>window.addAIMsg({body:"跟随恢复后的消息"}));
    await page.waitForTimeout(150);
    const backBottom = await th();
    assert.ok(backBottom.max-backBottom.top<=8, "拖回底部后应恢复跟随,差距 "+(backBottom.max-backBottom.top));
    check("T5 拖回底部恢复流式跟随");
    assert.equal(errors.length, 0, "页面错误: "+errors.join(" | "));
    console.log("chat-grab 回归全部通过");
  }catch(e){ console.error("FAIL:", e.message); process.exitCode=1; }
  finally{ if(browser) await browser.close(); child.kill("SIGTERM"); }
})();
