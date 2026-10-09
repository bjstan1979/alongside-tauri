#!/usr/bin/env node
"use strict";
/* E2E 回归：生成中锁定正文编辑——真实用户路径（2026-10-09 用户两次反馈）。
   与 test/regression-generate-lock.js（契约级）互补：这里用真实浏览器点真实发送按钮、
   真实 SSE 流式回包、流中真实键盘输入；锁的验证不经任何内部函数直调。

   场景 A（基础锁链路）：发送 → 锁自动生效（isEditable=false+提示条）→ 流中键入不落盘
     → 流结束自动解锁 → AI 回复到达聊天区。
   场景 B（流中重挂持锁，用户反馈「生成中仍可编辑」的根因）：流中 setEditorHTML 触发
     编辑器岛重挂（冲突恢复/撤销的同一入口）→ 新实例必须继承锁定 → 键入仍被拦截
     → 流结束恢复可编辑。

   自包含：自带可编程慢速 SSE mock（~2.8s 窗口，避免快流下锁窗口 < 轮询延迟的假红），
   桥接用仓库根 server 文件（与 pre-commit 校验的 bundle 一致），独立临时数据目录。 */
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),net=require("node:net"),http=require("node:http");
const {spawn}=require("node:child_process");
const {launchBrowser}=require("../_tb");
const ROOT=path.resolve(__dirname,"../..");
const freePort=()=>new Promise(r=>{const s=net.createServer();s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>r(p));});});
const SEG=["第一段流式内容。","第二段流式内容。","第三段流式内容。","第四段流式内容。"];
const SEG_MS=700;   // 4×700ms ≈ 2.8s 锁窗口

function startMockModel(port){
  const server=http.createServer((req,res)=>{
    const origin=req.headers.origin||"*";
    res.setHeader("Access-Control-Allow-Origin",origin);
    res.setHeader("Access-Control-Allow-Headers","Content-Type, Authorization");
    res.setHeader("Access-Control-Allow-Methods","POST, OPTIONS");
    if(req.method==="OPTIONS"){res.writeHead(204);return res.end();}
    let raw="";req.on("data",d=>raw+=d);
    req.on("end",()=>{
      if(!req.url.includes("/chat/completions")){res.writeHead(404);return res.end("{}");}
      res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-cache"});
      const send=o=>res.write("data: "+JSON.stringify(o)+"\n\n");
      send({choices:[{delta:{role:"assistant"},finish_reason:null}]});
      let i=0;
      const timer=setInterval(()=>{
        if(i<SEG.length)send({choices:[{delta:{content:SEG[i++]},finish_reason:null}]});
        else{clearInterval(timer);send({choices:[{delta:{},finish_reason:"stop"}]});res.write("data: [DONE]\n\n");res.end();}
      },SEG_MS);
    });
  });
  return new Promise(res=>server.listen(port,"127.0.0.1",()=>res(server)));
}

(async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"alongside-genlock-e2e-"));
  for(const f of fs.readdirSync(ROOT).filter(f=>/^alongside-.*\.(js|css|html)$/.test(f)))fs.cpSync(path.join(ROOT,f),path.join(tmp,f));
  fs.cpSync(path.join(ROOT,"bn-assets"),path.join(tmp,"bn-assets"),{recursive:true});
  if(fs.existsSync(path.join(ROOT,"vendor")))fs.cpSync(path.join(ROOT,"vendor"),path.join(tmp,"vendor"),{recursive:true});
  const token="genlock-e2e-token",bridgePort=await freePort(),modelPort=await freePort();
  let bridge,mock,browser,page;const errors=[];const log=[];
  try{
    mock=await startMockModel(modelPort);
    bridge=spawn(process.execPath,[path.join(tmp,"alongside-bridge.js"),String(bridgePort)],{env:{...process.env,ALONGSIDE_HOST:"127.0.0.1",ALONGSIDE_TOKEN:token},stdio:"ignore"});
    const base="http://127.0.0.1:"+bridgePort;
    for(let i=0;i<100&&!await fetch(base).then(r=>r.ok).catch(()=>false);i++)await new Promise(r=>setTimeout(r,100));
    // 真实 API 配置模型（CAS 写入）：
    const cfg=await fetch(base+"/api/model-config",{method:"POST",headers:{"Content-Type":"application/json","X-Alongside-Token":token},
      body:JSON.stringify({expected_version:0,config:{provider:"openai",base:"http://127.0.0.1:"+modelPort+"/v1",key:"sk-e2e",model:"mock-e2e",max_tokens:2048,contextWindow:128000}})});
    if(!cfg.ok)throw new Error("模型配置写入失败:"+cfg.status);

    browser=await launchBrowser({headless:true});
    page=await browser.newPage({viewport:{width:1440,height:960}});
    page.on("pageerror",e=>errors.push(e.message));
    const openPage=async()=>{
      await page.goto(base+"/alongside-notes.html",{waitUntil:"domcontentloaded",timeout:30000});
      await page.evaluate(t=>localStorage.setItem("alongside_bridge_token",t),token);
      await page.reload({waitUntil:"domcontentloaded"});
      await page.waitForFunction(()=>window.__alongsidePM&&window.__alongsidePM.editor,{timeout:20000});
      await page.waitForTimeout(1500);
      await page.evaluate(()=>{const d=document.querySelector("#welcomeDialog");if(d&&d.open)d.close();});
    };
    await openPage();
    const docJson=()=>JSON.stringify(window.__alongsidePM.editor.document);

    /* ── 场景 A：基础锁链路 ── */
    await page.fill("#bInput","场景A锁定验证");
    await page.click("#bSend");
    await page.waitForFunction(()=>window.__alongsidePM.isWorkspaceLocked()===true,{timeout:15000});
    const midA=await page.evaluate(()=>({locked:window.__alongsidePM.isWorkspaceLocked(),editable:window.__alongsidePM.editor.isEditable,
      hint:(()=>{const h=document.querySelector(".workspace-lock-hint");return !!h&&!h.hidden;})()}));
    const beforeA=await page.evaluate(docJson);
    await page.focus(".bn-editor").catch(()=>{});
    await page.keyboard.type("流中键入AAA");
    await page.waitForTimeout(400);
    const afterA=await page.evaluate(docJson);
    await page.waitForFunction(()=>window.__alongsidePM.isWorkspaceLocked()===false,{timeout:20000});
    const endA=await page.evaluate(()=>window.__alongsidePM.editor.isEditable);
    const replyA=await page.evaluate(()=>document.querySelector("#bThread").textContent.includes("流式内容"));
    log.push((midA.locked&&midA.editable===false?"✓":"✗")+" A: 发送后锁生效 "+JSON.stringify(midA));
    log.push((midA.hint?"✓":"✗")+" A: 提示条可见");
    log.push((beforeA===afterA?"✓":"✗")+" A: 流中真实键入未落盘");
    log.push((endA===true?"✓":"✗")+" A: 流结束自动解锁 (editable="+endA+")");
    log.push((replyA?"✓":"✗")+" A: AI 回复到达聊天区");

    /* ── 场景 B：流中重挂持锁 ── */
    await page.fill("#bInput","场景B重挂验证");
    await page.click("#bSend");
    await page.waitForFunction(()=>window.__alongsidePM.isWorkspaceLocked()===true,{timeout:15000});
    await page.evaluate(()=>window.__alongsidePM.setEditorHTML("<h1>流中重挂</h1><p>重挂后的正文。</p>"));
    await page.waitForTimeout(2500);
    const midB=await page.evaluate(()=>({locked:window.__alongsidePM.isWorkspaceLocked(),editable:window.__alongsidePM.editor.isEditable}));
    const beforeB=await page.evaluate(docJson);
    await page.focus(".bn-editor").catch(()=>{});
    await page.keyboard.type("重挂后键入BBB");
    await page.waitForTimeout(400);
    const afterB=await page.evaluate(docJson);
    await page.waitForFunction(()=>window.__alongsidePM.isWorkspaceLocked()===false,{timeout:20000});
    const endB=await page.evaluate(()=>window.__alongsidePM.editor.isEditable);
    log.push((midB.locked&&midB.editable===false?"✓":"✗")+" B: 流中重挂后保持锁定 "+JSON.stringify(midB));
    log.push((beforeB===afterB?"✓":"✗")+" B: 重挂后键入仍被拦截");
    log.push((endB===true?"✓":"✗")+" B: 流结束恢复可编辑 (editable="+endB+")");
    log.push(errors.length?"✗ 页面错误: "+errors.join(" | "):"✓ 无页面错误");
    console.log(log.join("\n"));
    const failed=log.some(l=>l.startsWith("✗"));
    console.log(failed?"FAIL":"PASS: 生成锁端到端（真实发送/流中键入拦截/流中重挂持锁/自动解锁）");
    console.log("Evidence: "+tmp);
    process.exit(failed?1:0);
  }catch(e){
    console.error("FAIL:",e.message);
    console.error("Evidence: "+tmp);
    process.exit(1);
  }finally{
    try{await browser?.close();}catch{}
    bridge?.kill();mock?.close();
  }
})().catch(e=>{console.error("FAIL:",e);process.exit(1);});
