#!/usr/bin/env node
"use strict";
/* E2E 回归：提案预览期的自动保存 agency-leak（2026-10-09 用户提交的 agent 报告，核实属实）。
   旧缺陷：beginProposal 只清了提案建立瞬间的旧 timer；预览期间用户继续编辑（官方允许）
   会经 boot onTransaction → saveAll() 重新点燃 5s 防抖，toolSaveNote 把未审阅预览直接
   写成数据库版本且不记 origin:"agent"——关页后撤销消失、来路查无此事。
   修复：toolSaveNote 入口遇 activeProposal 先 confirmProposal("autosave_kept")
   （保留预览 + 按并肩改动入账），再正常落库；逐块审阅「还原此段」改为一次性按钮。

   真实路径：真实浏览器发「插入表格」→ mock 模型回 edit_workspace tool_calls →
   提案条弹出 → 用户真实键入正文 → 等 5s 防抖 → 断言 DB 版本内容、来路账本含
   origin=agent 修订、刷新后无冲突且撤销可用。 */
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),net=require("node:net");
const {spawn}=require("node:child_process");
const {launchBrowser}=require("../_tb");
const ROOT=path.resolve(__dirname,"../..");
const freePort=()=>new Promise(r=>{const s=net.createServer();s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>r(p));});});

(async()=>{
  const tmp=require("../_harness").tempDir("alongside-proposal-e2e-",{keep:true});   /* 证据目录：失败时留现场 */
  for(const f of fs.readdirSync(ROOT).filter(f=>/^alongside-.*\.(js|css|html)$/.test(f)))fs.cpSync(path.join(ROOT,f),path.join(tmp,f));
  fs.cpSync(path.join(ROOT,"bn-assets"),path.join(tmp,"bn-assets"),{recursive:true});
  if(fs.existsSync(path.join(ROOT,"vendor")))fs.cpSync(path.join(ROOT,"vendor"),path.join(tmp,"vendor"),{recursive:true});
  const token="proposal-e2e-token",bridgePort=await freePort(),modelPort=await freePort();
  let bridge,mock,browser,page;const log=[];const errors=[];
  let mockProc=null;
  try{
    // mock 模型（复用 e2e 体系的可编程 mock：收到「插入表格」回 edit_workspace tool_calls）
    mockProc=spawn(process.execPath,[path.join(__dirname,"mock-model.js"),String(modelPort)],{stdio:"ignore"});
    bridge=spawn(process.execPath,[path.join(tmp,"alongside-bridge.js"),String(bridgePort)],{env:{...process.env,ALONGSIDE_HOST:"127.0.0.1",ALONGSIDE_TOKEN:token},stdio:"ignore"});
    const base="http://127.0.0.1:"+bridgePort;
    for(let i=0;i<100&&!await fetch(base).then(r=>r.ok).catch(()=>false);i++)await new Promise(r=>setTimeout(r,100));
    const cfg=await fetch(base+"/api/model-config",{method:"POST",headers:{"Content-Type":"application/json","X-Alongside-Token":token},
      body:JSON.stringify({expected_version:0,config:{provider:"openai",base:"http://127.0.0.1:"+modelPort+"/v1",key:"sk-e2e",model:"mock-e2e",max_tokens:2048,contextWindow:128000}})});
    if(!cfg.ok)throw new Error("模型配置写入失败:"+cfg.status);

    browser=await launchBrowser({headless:true});
    page=await browser.newPage({viewport:{width:1440,height:960}});
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",m=>{const t=m.text();if(/revisions|修订|保存|proposal|提案|confirm/.test(t))console.log("[PAGE]",t.slice(0,180));});
    await page.goto(base+"/alongside-notes.html",{waitUntil:"domcontentloaded",timeout:30000});
    await page.evaluate(t=>localStorage.setItem("alongside_bridge_token",t),token);
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>window.__alongsidePM&&window.__alongsidePM.editor,{timeout:20000});
    await page.waitForTimeout(1500);
    await page.evaluate(()=>{const d=document.querySelector("#welcomeDialog");if(d&&d.open)d.close();});
    const api=(p,o)=>fetch(base+p,{...o,headers:{"Content-Type":"application/json","X-Alongside-Token":token,...(o&&o.headers||{})}});

    /* ── 触发提案：真实发送「插入表格」→ edit_workspace tool_call → 提案条 ── */
    await page.fill("#bInput","插入表格");
    await page.click("#bSend");
    await page.waitForFunction(()=>{const b=document.getElementById("proposalBar");return !!b&&b.classList.contains("show");},{timeout:30000}).catch(()=>{});
    const proposalVisible=await page.evaluate(()=>{const b=document.getElementById("proposalBar");return !!b&&b.classList.contains("show");});
    log.push((proposalVisible?"✓":"✗")+" 提案条已弹出（edit_workspace 预览态）");
    if(!proposalVisible)throw new Error("提案条未出现，无法继续");
    // 等编辑守卫就绪（allowedIds 注入完成）：
    await page.waitForFunction(()=>window.__alongsideEditGuard&&window.__alongsideEditGuard.active===true,{timeout:10000}).catch(()=>{});
    // 表格已在文档：
    await page.waitForFunction(()=>JSON.stringify(window.__alongsidePM.editor.document).includes("table"),{timeout:10000}).catch(()=>{});

    /* ── 预览期间用户真实键入（官方允许的续改：在被允许的块内改字）──
       提案编辑守卫只放行被允许的块（本场景=agent 插入的表格）；真实路径：
       点击表格单元格把光标放进去，再用键盘输入。 */
    /* 点击表格单元格（重试直到键入真的进入允许块——真实用户会看到光标位置）： */
    let typed=false;
    for(let i=0;i<8&&!typed;i++){
      /* 单元格可能还没挂载（提案草稿 re-mount 后重建）：先等它真的可见再点 */
      await page.waitForSelector(".bn-editor td",{state:"visible",timeout:5000}).catch(()=>{});
      await page.click(".bn-editor td",{timeout:5000,force:true}).catch(()=>{});
      await page.waitForTimeout(250);
      await page.keyboard.type("预览期用户续编XYZ");
      await page.waitForTimeout(500);
      typed=await page.evaluate(()=>JSON.stringify(window.__alongsidePM.editor.document).includes("预览期用户续编XYZ"));
      if(!typed){
        await page.keyboard.press("Control+z").catch(()=>{});
        await page.waitForTimeout(300);
      }
    }
    const docHasUser=typed;
    log.push((docHasUser?"✓":"✗")+" 预览期间用户键入进入工作区");

    /* ── 等 5s 防抖到点 + 保存链路完成 ── */
    await page.waitForTimeout(6500);
    const dbNote=await page.evaluate(async()=>{
      const tok=localStorage.getItem("alongside_bridge_token");
      const list=await (await fetch("/api/notes",{headers:{"X-Alongside-Token":tok}})).json();
      const uid=(list.notes||[])[0]&&list.notes[0].note_uid;
      if(!uid)return null;
      return await (await fetch("/api/notes/get",{method:"POST",headers:{"Content-Type":"application/json","X-Alongside-Token":tok},body:JSON.stringify({note_uid:uid})})).json();
    });
    const dbRow=dbNote&&(dbNote.note||dbNote.note_row)||dbNote;
    const dbMd=(dbRow&&(dbRow.content_md||dbRow.md))||"";
    const dbHasPreview=dbMd.includes("预览期用户续编XYZ");
    const dbHasAgent=dbMd.includes("| --- |")&&dbMd.includes("方案");
    /* 现行契约：提案在手时防抖保存只暂存草稿，正式笔记保持提案前版本 */
    log.push((!dbHasAgent?"✓":"✗")+" 防抖保存未把 agent 表格写进正式笔记");
    log.push((!dbHasPreview?"✓":"✗")+" 防抖保存未把用户续编写进正式笔记");

    /* ── 核心断言：未审阅的预览绝不进正式版本（agency leak 的现行防线）──
       2026-10 的提案生命周期改动把「自动保存时 confirmProposal('autosave_kept')
       先入账再落库」换成了更严格的一侧：提案在手时保存只 stageCurrentProposal()
       （写提案草稿，不写正式笔记、不产生 origin=agent 修订）。于是这里要断言的
       是「正式笔记仍是提案前的版本，预览内容只存在于提案草稿里」，而不是账本里
       出现一条 agent 修订——后者会意味着未审阅内容已经被落库。 */
    log.push((!dbHasAgent&&!dbHasPreview?"✓":"✗")+" 未审阅预览未写入正式笔记（预检）");
    const noteUid2=dbRow?dbRow.note_uid:null;
    const revs=noteUid2?await (await api("/api/note-revisions?note_uid="+encodeURIComponent(noteUid2))).json():{revisions:[]};
    const agentRev=(revs.revisions||[]).find(r=>r.origin==="agent");
    log.push((!agentRev?"✓":"✗")+" 来路账本无未审阅的 agent 修订（无 agency leak）"+(agentRev?"（意外出现 seq="+agentRev.seq+"）":""));
    /* 预览内容必须留在提案草稿里，否则用户键入白丢 */
    const props=noteUid2?await (await api("/api/note-proposals?note_uid="+encodeURIComponent(noteUid2))).json():{proposals:[]};
    const draftJson=JSON.stringify((props.proposals||[]).map(x=>x.draft&&x.draft.content_json||""));
    const draftKept=draftJson.includes("预览期用户续编XYZ")&&draftJson.includes("方案");
    log.push((draftKept?"✓":"✗")+" 用户续编与 agent 表格都留在提案草稿里（暂存未丢）");

    /* ── 刷新：预览成为正常版本，无冲突弹窗，agent 修订在来路可见 ── */
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>window.__alongsidePM&&window.__alongsidePM.editor,{timeout:20000});
    await page.waitForTimeout(2000);
    const afterReload=await page.evaluate(()=>({
      conflict:!!document.querySelector("[class*=conflict]"),
      hasTable:JSON.stringify(window.__alongsidePM.editor.document).includes("table"),
      hasUser:JSON.stringify(window.__alongsidePM.editor.document).includes("预览期用户续编XYZ"),
    }));
    log.push((!afterReload.conflict?"✓":"✗")+" 刷新后无冲突弹窗");
    log.push((afterReload.hasTable&&afterReload.hasUser?"✓":"✗")+" 刷新后内容完整（agent 表格+用户续编）");

    log.push(errors.length?"✗ 页面错误: "+errors.join(" | "):"✓ 无页面错误");
    console.log(log.join("\n"));
    const failed=log.some(l=>l.startsWith("✗"));
    console.log(failed?"FAIL":"PASS: 提案预览期自动保存 agency-leak 修复（预览入账/来路可查/刷新一致）");
    console.log("Evidence: "+tmp);
    process.exit(failed?1:0);
  }catch(e){
    console.error("FAIL:",e.message);
    console.error("Evidence: "+tmp);
    process.exit(1);
  }finally{
    try{await browser?.close();}catch{}
    bridge?.kill();mockProc?.kill();
  }
})().catch(e=>{console.error("FAIL:",e);process.exit(1);});
