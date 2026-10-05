/* 工具续轮对话基座回归（mock 模型，无外部依赖）：
   修复"多轮工具后失忆"——handleToolCalls 续轮的 historyOverride 曾只含本轮请求，
   callRealAPI 里 override 整体取代 fetchHistory，导致第一个工具结果返回起模型看不到
   任何前文（含自己上一轮的提议），实测表现为不知道"加进去"指什么、走不到 edit_workspace。
   本脚本用本地 mock OpenAI 接口记录每个 /chat/completions 的 messages，断言：
   1) 续轮请求携带完整对话基座（更早轮次的用户文本与助手回复）
   2) 基座在多深工具往返后仍然在
   3) 协议形状合法（assistant.tool_calls 与 tool 结果相邻成组、顺序正确）
   4) 最终回复正常渲染 */
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

let pass = 0, fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? "  ✓ " : "  ✗ ") + name + (detail ? " —— " + String(detail).slice(0, 240) : "")); };

(async () => {
  const ROOT = __dirname + "/..";
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-toolctx-"));
  for(const f of ["alongside-antigravity.js", 'alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js',"alongside-core.js",'alongside-pages.js','alongside-page-links.js','alongside-links-store.js', "alongside-bookshelves.js", "alongside-bridge.js",  "alongside-notes.html","alongside-host.js","alongside-host.css", "alongside-pm.js", "alongside-md.js", "alongside-pm.css"])
    fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
  fs.cpSync(path.join(ROOT, "vendor"), path.join(tmp, "vendor"), { recursive: true });
  const TOKEN = "toolctx";
  fs.writeFileSync(path.join(tmp, ".alongside-token"), TOKEN + "\n", { mode: 0o600 });

  /* ---- mock OpenAI 兼容接口：脚本化应答 + 记录请求 ---- */
  const script = [
    { text: "记住了，老肖。" },                                                            /* 轮1 初始 */
    { text:"助手自己提出的假设，用户尚未确认。", tools: [{ name: "read_workspace", args: {} }] },                                     /* 轮2 初始 → 工具 */
    { text: "老肖你好，笔记我看过了。" },                                                   /* 轮2 续轮 */
    { text:"助手自己提出的假设，用户尚未确认。", tools: [{ name: "read_workspace", args: {} }] },                                     /* 轮3 初始 → 工具 */
    { text:"我接着查证自己的假设。", tools: [{ name: "note_history", args: { action: "list" } }] },                       /* 轮3 深度2 → 工具 */
    { text: "都查完了，老肖。" },                                                          /* 轮3 深度3 */
  ];
  const calls = [];   /* { scriptIdx, messages } 按到达顺序 */
  let callIdx = 0;
  const mock = http.createServer((req, res) => {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    };
    if(req.method === "OPTIONS"){ res.writeHead(204, cors); return res.end(); }
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => {
      let body = {};
      try{ body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }catch(e){}
      if(!String(req.url).includes("/chat/completions")){ res.writeHead(404, cors); return res.end(); }
      const idx = Math.min(callIdx++, script.length - 1);
      const sc = script[idx];
      calls.push({ scriptIdx: idx, messages: body.messages || [] });
      if(sc.error){res.writeHead(sc.error,{...cors,'Content-Type':'application/json'});return res.end(JSON.stringify({error:'fixture temporary failure'}));}
      /* 续轮请求不带 onDelta（stream:false）须回普通 JSON；初始请求带流式回调回 SSE */
      if(!body.stream){
        const message = { role: "assistant", content: sc.text || "" };
        if(sc.tools) message.tool_calls = sc.tools.map((t, i) => ({
          id: "call_" + idx + "_" + i, type: "function", function: { name: t.name, arguments: JSON.stringify(t.args) },
        }));
        res.writeHead(200, { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" });
        return res.end(JSON.stringify({ choices: [{ message, finish_reason: sc.tools ? "tool_calls" : "stop" }] }));
      }
      res.writeHead(200, { ...cors, "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      const out = [];
      if(sc.tools){
        if(sc.text)out.push({choices:[{index:0,delta:{content:sc.text},finish_reason:null}]});
        out.push({ choices: [{ index: 0, delta: { role: "assistant", tool_calls: sc.tools.map((t, i) => ({
          index: i, id: "call_" + idx + "_" + i, type: "function", function: { name: t.name, arguments: JSON.stringify(t.args) },
        })) }, finish_reason: null }] });
        out.push({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
      } else {
        out.push({ choices: [{ index: 0, delta: { role: "assistant", content: sc.text }, finish_reason: null }] });
        out.push({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      }
      for(const c of out) res.write("data: " + JSON.stringify(c) + "\n\n");
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise(r => mock.listen(0, "127.0.0.1", r));
  const mockPort = mock.address().port;

  /* ---- 隔离桥接 ---- */
  /* 端口动态探测：固定 2290-2380 区间曾与历次失败运行泄漏的僵尸桥撞车
     （异常路径 process.exit(2) 不清理子进程，僵尸持有旧 mock cfg 的库，
     页面连上僵尸 → model-config 返回陌生端口 → 三问全部 connection refused）。
     现从随机起点探测到真正空闲的端口；进程退出钩子兜底清理。 */
  const bridgePort = await new Promise((resolve)=>{
    const net=require('node:net');
    const tryPort=(p)=>{const srv=net.createServer();srv.once('error',()=>tryPort(p+1));srv.listen(p,'127.0.0.1',()=>srv.close(()=>resolve(p)));};
    tryPort(2290+Math.floor(Math.random()*2000));
  });
  const port = bridgePort;
  const BASE = "http://127.0.0.1:" + port;
  const bridge = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { cwd: tmp, stdio: "ignore" });
  /* 兜底清理：任何退出路径（含 catch→exit(2)）都不再泄漏桥进程 */
  const cleanupChildren=()=>{try{bridge.kill("SIGKILL");}catch(e){}try{mock.close();}catch(e){}};
  process.once('exit',cleanupChildren);
  process.once('SIGINT',()=>{cleanupChildren();process.exit(130);});
  process.once('SIGTERM',()=>{cleanupChildren();process.exit(143);});
  for(let i = 0; i < 80; i++){ try{ if((await fetch(BASE + "/")).ok) break; }catch(e){} await new Promise(r => setTimeout(r, 100)); }

  const browser = await chromium.launch({ executablePath:'/usr/bin/google-chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await require('./_tb').hostHarness(page);
  await page.addInitScript(t => { try{ localStorage.setItem("alongside_bridge_token", t); }catch(e){} }, TOKEN);
  await page.addInitScript(c => { try{ localStorage.setItem("alongside.cfg", JSON.stringify(c)); }catch(e){} },
    { base: "http://127.0.0.1:" + mockPort + "/v1", key: "mock-key", model: "mock-1" });
  await page.addInitScript(() => { try{ localStorage.setItem("alongside.mode", "quiet"); }catch(e){} });   // 关主动搭话，排除计划外模型调用
  page.on("pageerror", e => console.log("  [pageerror]", String(e).slice(0, 160)));
  await page.goto(BASE + "/", { waitUntil: "commit" });
  await page.waitForFunction(() => !!(window.pmView && window.__alongsideBN && window.__alongsideBN.ready()), null, { timeout: 20000 });
  await page.waitForTimeout(1000);

  /* 握手式发送（generating 期间 Enter 可能被吞：以输入框清空为消费信号，未清空重发） */
  const ask = async text => {
    for(let attempt = 0; attempt < 3; attempt++){
      await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 60000 }).catch(() => {});
      await page.fill("#bInput", text);
      await page.keyboard.press("Enter");
      try{
        await page.waitForFunction(() => { const b = document.getElementById("bInput"); return b && b.value === ""; }, null, { timeout: 8000 });
        break;
      }catch(e){ /* 被吞，重发 */ }
    }
    await page.waitForFunction(() => typeof state === "object" && state.generating === false, null, { timeout: 30000 });
    await page.waitForTimeout(500);
  };

  await ask("我是老肖，47岁心理咨询师");
  await ask("看看笔记再总结一下我");
  await ask("再查查修订历史");

  /* ---- 断言 ---- */
  const byScript = i => calls.find(c => c.scriptIdx === i);
  const msgText = m => typeof m.content === "string" ? m.content : "";

  const c2 = byScript(2);   /* 轮2 续轮（read_workspace 之后）——修复的核心断言点 */
  if(!c2) check("轮2 续轮请求到达 mock", false, "script[2] 未被请求；calls=" + calls.map(c => c.scriptIdx).join(","));
  else{
    const idxTurn1User = c2.messages.findIndex(m => m.role === "user" && msgText(m).includes("我是老肖"));
    const idxTurn1Asst = c2.messages.findIndex(m => m.role === "assistant" && msgText(m).includes("记住了，老肖"));
    const idxTurn2Req = c2.messages.findIndex(m => m.role === "user" && msgText(m).startsWith("【当前用户请求") && msgText(m).includes("看看笔记"));
    const idxToolRound = c2.messages.findIndex(m => m.role === "assistant" && m.tool_calls && m.tool_calls.some(t => t.function?.name === "read_workspace"));
    const hasToolResult = c2.messages.some(m => m.role === "tool" && msgText(m).includes("read_workspace"));
    check("轮2 续轮携带轮1 用户文本", idxTurn1User >= 0);
    check("轮2 续轮携带轮1 助手回复", idxTurn1Asst >= 0);
    check("轮2 续轮携带本轮请求（前缀标记）", idxTurn2Req >= 0);
    check("轮2 续轮含工具回合（calls+结果相邻）", idxToolRound >= 0 && hasToolResult
      && c2.messages.findIndex(m => m.role === "tool" && msgText(m).includes("read_workspace")) === idxToolRound + 1);
    check("轮2 续轮顺序：旧对话在前、工具回合最后", idxTurn1User >= 0 && idxTurn1Asst >= 0 && idxTurn2Req >= 0
      && idxTurn1User < idxTurn2Req && idxTurn2Req < idxToolRound,
      "positions " + [idxTurn1User, idxTurn1Asst, idxTurn2Req, idxToolRound].join("/"));
  }

  const c5 = byScript(5);   /* 轮3 深度3 续轮（两次工具往返后） */
  if(!c5) check("轮3 深度3 续轮请求到达 mock", false, "script[5] 未被请求；calls=" + calls.map(c => c.scriptIdx).join(","));
  else{
    check("多深工具往返后轮1 对话仍在（深度续轮不失忆）", c5.messages.some(m => msgText(m).includes("我是老肖"))
      && c5.messages.some(m => msgText(m).includes("记住了，老肖")));
    const toolMsgs = c5.messages.filter(m => m.role === "tool");
    const callIds = new Set();
    c5.messages.forEach(m => { if(m.tool_calls) m.tool_calls.forEach(t => callIds.add(t.id)); });
    check("深度续轮协议合法（tool_call_id 均有对应 tool_calls）", toolMsgs.length >= 2 && toolMsgs.every(m => callIds.has(m.tool_call_id)),
      toolMsgs.length + " tool msgs");
  }

  check('流式工具前助手原话保留在续轮 assistant 消息',c2.messages.some(m=>m.role==='assistant'&&m.tool_calls&&m.content==='助手自己提出的假设，用户尚未确认。'));
  check('非流式工具前助手原话保留在下一续轮',c5.messages.some(m=>m.role==='assistant'&&m.tool_calls&&m.content==='我接着查证自己的假设。'));
  check('下一用户回合重新取史保留工具前助手原话',byScript(3).messages.some(m=>m.role==='assistant'&&m.tool_calls&&m.content==='助手自己提出的假设，用户尚未确认。'));
  const bubbleText = await page.evaluate(() => Array.from(document.querySelectorAll(".b-msg.ai")).map(e => e.textContent).join("|"));
  check("最终回复正常渲染", bubbleText.includes("老肖你好") && bubbleText.includes("都查完了"), bubbleText.slice(-120));

  check("mock 调用次数恰为脚本数（无计划外模型调用）", calls.length === script.length, calls.map(c => c.scriptIdx).join(","));

  await page.evaluate(async ()=>await savePreference('review',false));
  const readStep=()=>({tools:[{name:'read_workspace',args:{}}]});
  const editStep=text=>({tools:[{name:'edit_workspace',args:{reply:'写入测试',operations:[{op:'append',markdown:text}]}}]});
  script.push(...Array.from({length:9},readStep),editStep('长写作唯一落笔'),{text:'长写作顺利完成'});
  await ask('请完成多步骤写作，不要在第六轮停下');
  check('超过原六轮限制仍完成真实修改和最终回复',(await page.locator('#bThread').innerText()).includes('长写作顺利完成')&&(await page.evaluate(()=>noteToMarkdown())).includes('长写作唯一落笔'));

  script.push(...Array.from({length:32},readStep),editStep('预算继续唯一落笔'),{text:'预算继续完成'});
  await ask('请继续完成更长的分步任务');
  const pauseButton=page.getByRole('button',{name:'继续完成',exact:true}).last();
  check('32轮后保留进度并出现继续按钮',await pauseButton.isVisible()&&!(await page.evaluate(()=>noteToMarkdown())).includes('预算继续唯一落笔'));
  await pauseButton.click();await page.waitForFunction(()=>!state.generating);
  check('继续仅执行未执行步骤，保持原会话上下文',(await page.evaluate(()=>noteToMarkdown())).split('预算继续唯一落笔').length===2&&(await page.locator('#bThread').innerText()).includes('预算继续完成')&&calls.at(-1).messages.some(m=>msgText(m).includes('我是老肖')));
  check('继续按钮防止重复执行',await pauseButton.isDisabled());

  script.push(editStep('网络续接不重复落笔'),{error:429},{text:'网络续接完成'});
  await ask('请写一点内容，然后继续说明');
  /* 429 限流现在自动退避重试（15s），不再弹“继续完成”按钮；直接等自动续接完成 */
  await page.waitForFunction(()=>!state.generating,null,{timeout:30000});
  check('工具后限流自动退避重试且保留已完成的修改',(await page.evaluate(()=>noteToMarkdown())).split('网络续接不重复落笔').length===2);
  check('自动重试只重发模型请求，不重跑已完成工具',(await page.evaluate(()=>noteToMarkdown())).split('网络续接不重复落笔').length===2&&(await page.locator('#bThread').innerText()).includes('网络续接完成'));

  script.push(readStep(),{error:429},{error:429},{error:429},{text:'不得发出这个请求'});
  /* 三连 429 耗尽自动重试预算（15s+45s）后降级为“继续完成”按钮，旧按钮失效语义不变。
     自动重试期间 generating 持续 true 超 ask() 的 30s 预算，改用延长等待的专用发送 */
  await page.fill("#bInput", '再验证旧继续按钮');
  await page.keyboard.press("Enter");
  await page.waitForFunction(()=>!state.generating,null,{timeout:120000});
  const stale=page.getByRole('button',{name:'继续完成',exact:true}).last(),beforeCalls=calls.length;
  await page.evaluate(()=>setEditorHTML('<h1>用户的新内容</h1><p>不执行旧指令</p>'));
  await stale.click();check('正文变化使旧继续按钮失效',await stale.isDisabled()&&calls.length===beforeCalls);

  script.pop(); // Remove the requests that the stale button correctly never sent.
  script.push(readStep(),{error:429},{error:429},{error:429},{text:'新的对话已完成'});
  await page.fill("#bInput", '暂停后改聊其他事情');
  await page.keyboard.press("Enter");
  await page.waitForFunction(()=>!state.generating,null,{timeout:120000});
  const oldTurn=page.getByRole('button',{name:'继续完成',exact:true}).last();
  await ask('这是新的用户请求');const afterNewTurn=calls.length;
  await oldTurn.click();
  check('开始新对话后旧继续按钮失效',await oldTurn.isDisabled()&&calls.length===afterNewTurn);

  await browser.close();
  try{ bridge.kill("SIGTERM"); }catch(e){}
  try{ mock.close(); }catch(e){}
  try{ fs.rmSync(tmp, { recursive: true, force: true }); }catch(e){}
  console.log("结果: " + pass + " 通过, " + fail + " 失败");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("回归脚本异常:", e); process.exit(2); });
/* process.exit 触发 'exit' 钩子 → cleanupChildren，桥不再泄漏 */
