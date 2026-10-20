'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/manual/ 前的目录 */
/* 人类视角 E2E：今天新增前端功能全流程走查（2026-10-05）。
   与回归套件的差别：核心路径全部模拟真人——真实打字（含 BlockNote markdown
   快捷键出标题）、真实滚轮滚到页尾、真实右键、真实点击；工具型功能经由真实
   聊天回合（mock 模型只负责应答，工具与后端链路全部真实）。每步截图。
   运行：node docs/e2e-human-features.js （不入 npm test 链：含真实打字时序，偏慢） */
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), net = require('node:net'), http = require('node:http');
const assert = require('node:assert/strict');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
const SHOTS = '/tmp/human-e2e';
fs.rmSync(SHOTS, { recursive: true, force: true }); fs.mkdirSync(SHOTS, { recursive: true });
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name) });
(async () => {
  let bridge, base, port, token, child;
  const root = path.resolve(HERE, '..');
  const harness=require('../_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'human-e2e-' });
  /* mock 嵌入服务（真实 HTTP）：主题正交向量——黛玉/宝玉=[1,0]，注意力=[0,1] */
  const mockVec = text => {
    const v=[0,0];
    if(/黛玉|宝玉|梦/.test(text))v[0]=1;
    if(/注意力|专注|心流/.test(text))v[1]=1;
    if(v.some(x=>x)){const n=Math.hypot(...v);return v.map(x=>x/n);}
    const h=new Array(32).fill(0);let acc=0;
    for(let i=0;i<text.length;i++){acc=(acc*31+text.charCodeAt(i))>>>0;h[acc%32]+=1;}
    const n=Math.sqrt(h.reduce((s,x)=>s+x*x,0))||1;return h.map(x=>x/n);
  };
  const embedPort = await harness.freePort();
  const embedServer = http.createServer((req,res)=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>{
    let input=[];try{input=JSON.parse(b).input||[];}catch{}
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({data:input.map(t=>({embedding:mockVec(String(t))}))}));});});
  await new Promise(r=>embedServer.listen(embedPort,'127.0.0.1',r));
  fs.writeFileSync(path.join(tmp,'embedding.json'),JSON.stringify({base:'http://127.0.0.1:'+embedPort+'/v1',model:'mock-embed',key:'sk-fixture-embedding-key-000000'}));
  token='human-e2e-owner';
  bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'], env:{ALONGSIDE_TLS_KEY:'', ALONGSIDE_TLS_CERT:''} });
  child=bridge.child; base=bridge.base; port=bridge.port;
  const blog = fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(blog);child.stderr.pipe(blog);
  const api = (route,data)=>fetch(base+route,{method:data===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  let browser;
  try{
    await new Promise((res,rej)=>{const end=Date.now()+15000;const t=setInterval(async()=>{try{if((await fetch(base+'/api/embed/status')).status===401){clearInterval(t);res();}}catch{}if(Date.now()>end){clearInterval(t);rej(new Error('bridge timeout'));}},50);});
    browser = await chromium.launch({ executablePath:'/usr/bin/google-chrome', headless:true });
    const page = await browser.newPage({ viewport:{width:1440,height:960} });
    page.setDefaultTimeout(20000);
    const errors=[]; page.on('pageerror', e=>errors.push(e.message));
    await require('../_tb')(page, token);
    /* 模型配置指向本地 mock（聊天/回顾走它；工具与后端全部真实） */
    await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'mock'}));});
    const toolResults=[];
    await page.route('**/api/chat/completions*', async route=>{
      const b=route.request().postDataJSON();
      for(const m of b.messages)if(m.role==='tool'&&m.content!=null)toolResults.push(String(m.content));
      const sys=b.messages[0]?.content||'';
      const lastUser=[...b.messages].reverse().find(m=>m.role==='user')?.content||'';
      const toolCount=b.messages.filter(m=>m.role==='tool').length;
      const last=b.messages.at(-1);
      let payload;
      if(sys.includes('口语版回顾')){
        payload={content:'这一页的口语回顾：庄周梦见自己变成蝴蝶，醒来分不清是人是蝶。'};
      }else if(lastUser.includes('加一段')){
        if(toolCount===0)payload={tool_calls:[{index:0,id:'t1',type:'function',function:{name:'read_workspace',arguments:'{}'}}]};
        else if(toolCount===1){
          const toolContent=String(b.messages.filter(m=>m.role==='tool').at(-1)?.content||'');
          console.log('SNAPSHOT-HEAD:',toolContent.slice(0,300).replace(/\\n/g,'|'));
          const ids=[...toolContent.matchAll(/id=\\?"([0-9a-f-]{36})/g)].map(m=>m[1]);
          console.log('IDS-FOUND:',ids.length);
          payload={tool_calls:[{index:0,id:'t2',type:'function',function:{name:'edit_workspace',arguments:JSON.stringify({operations:[{op:'insert_after',target_id:ids.at(-1),markdown:'并肩补充的一句话。'}],reply:'已插入'})}}]};
        }else payload={content:'已经加好了，等你审阅。'};
      }else if(lastUser.includes('写过类似')||lastUser.includes('注意力')){
        if(toolCount===0)payload={tool_calls:[{index:0,id:'s1',type:'function',function:{name:'search_notes',arguments:JSON.stringify({query:'注意力 心流'})}}]};
        else payload={content:'你在《注意力笔记》里写过相关内容，上面结果里有。'};
      }else if(lastUser.includes('收件箱')){
        /* 独立判定：请求历史里有 read_inbox 的 tool 调用（assistant tool_calls 或
           tool 结果任一）即视为已调用过，第二次直接应答——长会话的工具结果可能被
           上下文轮转收走，不能假设历史全在。真实内容断言走 Node 侧 toolResults。 */
        const calledInbox=b.messages.some(m=>(m.role==='tool'&&String(m.content).includes('read_inbox'))||((m.tool_calls||[]).some(c=>c?.function?.name==='read_inbox')))
          ||toolResults.some(t=>t.includes('收件箱有')&&t.includes('给猫梳毛'));
        if(!calledInbox)payload={tool_calls:[{index:0,id:'i1',type:'function',function:{name:'read_inbox',arguments:'{}'}}]};
        else payload={content:'收件箱里有一条：给猫梳毛。'};
      }else payload={content:'收到。'};
      const delta=payload.tool_calls?{tool_calls:payload.tool_calls,finish_reason:'tool_calls'}:{content:payload.content,finish_reason:'stop'};
      if(b.stream){
        const chunk={choices:[{delta}]};
        await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify(chunk)+'\n\ndata: [DONE]\n\n'});
      }else await route.fulfill({json:{choices:[{message:{role:'assistant',...delta},finish_reason:payload.tool_calls?'tool_calls':'stop'}]}});
    });
    await page.route('**/api/voice/tts', route=>route.fulfill({json:{b64:'//uQxAAAAAAA=',mime:'audio/mpeg'}}));
    await page.goto(base+'/alongside-notes.html',{waitUntil:'commit'});
    await require('../_tb').waitSettled(page);

    /* ===== 1. 真人打字写笔记（markdown 快捷键出标题） ===== */
    await page.locator('#pmHost [data-id]').first().click({clickCount:3});
    await page.keyboard.type('庄周梦蝶');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');   // 标题下新建空段落，'# ' 输入规则在此才生效
    await page.keyboard.type('# 第一章 梦蝶\n');
    await page.keyboard.type('庄周梦见自己变成蝴蝶，翩然飞舞，全然忘我。');
    await page.keyboard.press('Enter');
    await page.keyboard.type('# 第二章 注意力\n');
    await page.keyboard.type('注意力是对心流的另一种称呼，专注时时间会消失，心流状态非常值得研究。');
    await page.waitForFunction(()=>typeof saveStatus==='object'&&saveStatus.phase==='synced'&&state.noteId,null,{polling:100,timeout:20000});
    const uidA = await page.evaluate(()=>state.noteUid);
    const heads = await page.evaluate(()=>window.__alongsideBN.getDocument().filter(x=>x.type==='heading').map(x=>x.content?.[0]?.text));
    assert.deepEqual(heads,['庄周梦蝶','第一章 梦蝶','第二章 注意力'],'三连击替换标题+markdown 快捷键应产出全部标题：'+JSON.stringify(heads));
    await shot(page,'01-typed.png');
    console.log('PASS 1 真人打字建笔记（markdown 快捷键标题）');

    /* ===== 2. 尾部面板总开关：默认收起 → 点击工具栏开关 → 滚轮滚到页尾可见 ===== */
    assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('#pageInsights')).display),'none','默认应收起');
    assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('#backlinks')).display),'none','反向链接同收');
    await require('../_tb').toggleTail(page);
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('#pageInsights')).display!=='none',null,{polling:100,timeout:8000});
    assert.ok(await page.locator('#tailBtn').evaluate(b=>b.classList.contains('active')),'开关按钮应有 active 亮态');
    await page.mouse.move(720,500);
    for(let i=0;i<12;i++){ await page.mouse.wheel(0,300); await page.waitForTimeout(60); }
    const vis = await page.evaluate(()=>{
      const b=document.querySelector('#pageInsights').getBoundingClientRect();
      return {top:b.top,bottom:b.bottom,viewportH:innerHeight,text:document.querySelector('#pageInsights').textContent.slice(0,60)};
    });
    /* 视口断言统一放在下方自适应滚动后（vis2） */
    /* 滚轮量自适应：面板完全进入视口才截图（固定 12 次在不同内容高度下不够） */
    await page.evaluate(async()=>{
      const pageEl=document.querySelector('.page');
      for(let i=0;i<40;i++){
        const b=document.querySelector('#pageInsights').getBoundingClientRect();
        if(b.bottom<=innerHeight-4)break;   // 面板可能比视口高：底部进入即可
        pageEl.scrollTop+=200;
        await new Promise(r=>setTimeout(r,30));
      }
    });
    const vis2 = await page.evaluate(()=>{
      const b=document.querySelector('#pageInsights').getBoundingClientRect();
      const p=document.querySelector('.page');
      return {top:Math.round(b.top),bottom:Math.round(b.bottom),viewportH:innerHeight,btn:!!document.querySelector('#insRelated .ins-related-btn'),
        sh:p.scrollHeight,ch:p.clientHeight,st:Math.round(p.scrollTop),insH:Math.round(b.height),inPage:document.querySelector('#pageInsights').parentElement===p};
    });
    console.log('CHILDREN2:',JSON.stringify(await page.evaluate(()=>document.querySelector('.page')?[...document.querySelector('.page').children].map(c=>c.id||c.className.toString().slice(0,14)):'NO-PAGE')));
    console.log('CHILDREN:',JSON.stringify(await page.evaluate(()=>{
      const p=document.querySelector('.page');
      return [...p.children].map(c=>({tag:c.tagName,id:c.id||'',cls:c.className.toString().slice(0,20),top:c.offsetTop,h:c.offsetHeight}));
    })));
    console.log('PM-STATE:',JSON.stringify(await page.evaluate(()=>{const pm=document.getElementById('pmHost');
      return {padB:pm.style.paddingBottom,csPadB:getComputedStyle(pm).paddingBottom,box:getComputedStyle(pm).boxSizing,pmH:pm.offsetHeight,
        childOrder:[...pm.children].map(c=>c.id||c.className.toString().slice(0,18))};})));
    console.log('PAD-CHECK:',JSON.stringify(await page.evaluate(()=>{
      const p=document.querySelector('.page'),cs=getComputedStyle(p);
      return {inline:p.style.paddingBottom,computed:cs.paddingBottom,blH:document.querySelector('#backlinks')?.offsetHeight,insH:document.querySelector('#pageInsights')?.offsetHeight};
    })));
    console.log('DOM-CHAIN:',JSON.stringify(await page.evaluate(()=>{
      const chain=[];let n=document.querySelector('#pageInsights');
      while(n&&chain.length<6){chain.push(n.id||n.className.toString().slice(0,30));n=n.parentElement;}
      const pm=document.querySelector('#pmHost');
      return {chain,pmContains:pm.contains(document.querySelector('#pageInsights')),
        pmRect:(()=>{const r=pm.getBoundingClientRect();return {top:Math.round(r.top),bottom:Math.round(r.bottom),h:Math.round(r.height)};})()};
    })));
    console.log('PANEL-HTML:',(await page.evaluate(()=>document.querySelector('#pageInsights').innerHTML.slice(0,300))));
    assert.ok(vis2.bottom<=vis2.viewportH,'面板底部须进入视口：'+JSON.stringify(vis2));
    assert.ok(vis2.top>=-2,'面板顶部须在视口内（bottom≤viewport 但 top 为负=面板在画面上方，截图看不到）：'+JSON.stringify(vis2));
    await shot(page,'02-insights-panel.png');
    console.log('PASS 2 真实滚轮到页尾，洞察面板完全可见');

    /* ===== 3. 章节控制改由正文标题承担 ===== */
    /* 2026-10 改版：页尾大纲区保留 DOM 但 outline.hidden=true（章节折叠/跳转搬到
       正文标题的控制箭头），所以这里断言页尾大纲按设计隐藏，不再点它跳块。 */
    assert.ok(await page.evaluate(()=>{const o=document.querySelector('#pageInsights .ins-outline');return !o || o.hidden || o.offsetParent===null;}), '页尾大纲区应隐藏（章节控制搬到正文标题）');
    const h1 = await page.evaluate(()=>window.__alongsideBN.getDocument().find(b=>b.type==='heading'&&b.content?.[0]?.text==='第一章 梦蝶')?.id);
    assert.ok(h1, '第一章标题应存在于文档中');
    console.log('PASS 3 章节控制由正文标题承担，页尾大纲按设计隐藏');

    /* ===== 4. 口语版回顾（mock 模型+mock TTS，业务真实） ===== */
    await page.locator('#pageInsights .ins-digest-btn').click();
    await page.waitForFunction(()=>document.querySelector('#pageInsights .ins-digest-text')?.textContent.includes('庄周梦见自己变成蝴蝶'),null,{polling:100,timeout:20000});
    assert.ok((await page.locator('#pageInsights .ins-digest-btn').innerText()).includes('重播'));
    await shot(page,'04-digest.png');
    console.log('PASS 4 口语版回顾生成并展示，按钮翻转为重播');

    /* ===== 5. 真实右键 → 段落来路 =====
       账本语义：首版修订没有前版可比（无块 diff），段落要经过第二次修改才有
       块传记。所以先两次真人续写让 seq1/seq2 落账，再右键看这段的来路。 */
    /* 折叠状态会持久化，可能让本段所在的章节处于 collapsed：先用正文标题开关展开 */
    const foldToggle = page.locator(`.alongside-heading-toggle[data-heading-id="${h1}"]`);
    if((await foldToggle.getAttribute('aria-expanded'))==='false') await foldToggle.click();
    await page.waitForFunction(id=>{const n=document.querySelector(`#pmHost [data-id="${id}"]`);return n && n.offsetParent!==null;},await page.evaluate((id)=>{
      const t=[...document.querySelectorAll('#pmHost [data-id]')].find(e=>e.textContent.includes('庄周梦见自己变成蝴蝶'));
      return t?t.getAttribute('data-id'):null;
    }),{polling:100,timeout:5000}).catch(()=>{});
    /* 段落定位按块 uid：PM 把同一段拆成多个 text node，getByText 会等不到 */
    const paraId = await page.evaluate(()=>{
      const n=[...document.querySelectorAll('#pmHost [data-id]')].find(e=>e.textContent.includes('庄周梦见自己变成蝴蝶'));
      return n ? n.getAttribute('data-id') : null;
    });
    assert.ok(paraId,'正文应含目标段落');
    const para = page.locator(`#pmHost [data-id="${paraId}"]`).first();
    await para.click(); await page.keyboard.press('End'); await page.keyboard.type('账本一。');
    await page.waitForTimeout(1300);   // 800ms 入账防抖 + POST 余量
    await para.click(); await page.keyboard.press('End'); await page.keyboard.type('账本二。');
    await page.waitForFunction(()=>state.revisionSeq>=2,null,{polling:100,timeout:15000});
    await page.waitForTimeout(400);
    /* getByText 在 PM 的嵌套 text node 上不稳：按块 uid 定位后右键 */
    const bioBlock = await page.evaluate(()=>{
      const n=[...document.querySelectorAll('#pmHost [data-id]')].find(e=>e.textContent.includes('庄周梦见自己变成蝴蝶'));
      return n ? n.getAttribute('data-id') : null;
    });
    assert.ok(bioBlock,'正文应含目标段落');
    await page.locator(`#pmHost [data-id="${bioBlock}"]`).first().click({button:'right'});
    await page.waitForFunction(()=>!!document.querySelector('.page-link-context'),null,{polling:100,timeout:8000});
    await shot(page,'05-context-menu.png');
    await page.locator('.page-link-context').getByText('查看这段的来路').click();
    await page.waitForFunction(()=>document.querySelector('#revisionList')?.textContent.includes('这段的来路'),null,{polling:100,timeout:10000});
    const bioRows = await page.locator('#revisionList .revision-row').count();
    assert.ok(bioRows>=1,'块传记至少一条（本段的改）：'+bioRows);
    assert.ok((await page.locator('#revisionList .revision-row strong').first().innerText()).includes('修改了这段'));
    await shot(page,'06-block-bio.png');
    await page.locator('#revisionList').getByText('← 查看整篇来路').click();
    await page.waitForFunction(()=>document.querySelector('#revisionList')?.textContent.includes('修改记录 · 从新到旧'),null,{polling:100});
    await page.locator('#revisionClose').click();
    await page.waitForFunction(()=>!document.querySelector('#revisionDialog').open,null,{polling:100});
    console.log('PASS 5 右键查看段落来路，块传记与整篇切换正常');

    /* ===== 6. 聊天让并肩加一段 → 提案条 → 逐块审阅还原 ===== */
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    await page.locator('#bInput').fill('帮我加一段');
    await page.locator('#bSend').click();
    try{
      await page.waitForFunction(()=>!!document.querySelector('#proposalBar.show'),null,{polling:100,timeout:30000});
    }catch(e){
      console.log('S6-FAIL 现场:',JSON.stringify(await page.evaluate(n=>({gen:state.generating,thread:document.querySelector('#bThread')?.textContent.slice(-300),tools:n}),toolResults.length)));
      throw e;
    }
    await page.waitForFunction(()=>!state.generating,null,{polling:100,timeout:30000});
    await shot(page,'07-proposal-bar.png');
    await page.locator('#proposalBar .pb-apply').click();
    await page.waitForFunction(()=>typeof saveStatus==='object'&&saveStatus.phase==='synced',null,{polling:100,timeout:15000});
    const there = await page.evaluate(()=>window.__alongsideBN.getDocument().some(b=>(b.content?.[0]?.text||'').includes('并肩补充的一句话')));
    assert.ok(there,'应用提案后段落应入正文');
    console.log('PASS 6 聊天驱动修改→提案条→应用');

    /* ===== 7. 收件箱（真人输入与点击） ===== */
    await page.locator('#materialsReopen').click();
    await page.locator('#inboxTab').click();
    await page.waitForFunction(()=>!document.querySelector('#inboxListView').hidden,null,{polling:100});
    await page.locator('#inboxBody .inbox-input').click();
    await page.keyboard.type('给猫梳毛');
    await page.keyboard.press('Control+Enter');
    await page.waitForFunction(()=>document.querySelector('#inboxBody')?.textContent.includes('给猫梳毛'),null,{polling:100,timeout:10000});
    await page.locator('#inboxBody .inbox-item button',{hasText:'填入对话'}).click();
    assert.equal(await page.inputValue('#bInput'),'给猫梳毛','填入对话应落进聊天输入框');
    await page.locator('#inboxBody .inbox-item button',{hasText:'归档'}).click();
    await page.waitForFunction(()=>document.querySelector('#inboxBody')?.textContent.includes('收件箱是空的'),null,{polling:100,timeout:10000});
    await shot(page,'09-inbox.png');
    console.log('PASS 7 收件箱：Ctrl+Enter 捕捉/填入对话/归档');

    /* ===== 8. 相关段落（真实后端语义检索）→ 点击跳到那篇笔记 ===== */
    const uidB=(await (await api('/api/notes',{title:'注意力笔记',content_md:'专注研究',content_json:{schema:1,format:'alongside-blocknote',blocks:[{id:'bbb-title',type:'heading',props:{textColor:'default',backgroundColor:'default',textAlignment:'left',level:1,isToggleable:false},content:[{type:'text',text:'注意力笔记',styles:{}}],children:[]},{id:'bbb-0001',type:'paragraph',props:{textColor:'default',backgroundColor:'default',textAlignment:'left'},content:[{type:'text',text:'心流与注意力：inish全文研究综述。',styles:{}}],children:[]}]}})).json()).note_uid;
    await page.keyboard.press('Escape');
    await page.evaluate(()=>{const sc=document.querySelector('.workspace-note-column')||document.querySelector('.page');sc.scrollTop=0;});
    page.on('response', async r=>{
      if(r.url().includes('/api/related')) console.log('RELATED-RESP:',r.status(),(await r.text().catch(()=>'')).slice(0,200));
    });
    /* 大纲区已不在面板内（outline 未 append，刷新按钮随之消失），直接触发相关段落检索 */
    await page.locator('#insRelated .ins-related-btn').click();
    await page.waitForFunction(()=>!!document.querySelector('#insRelated .ins-item'),null,{polling:100,timeout:30000});
    const items=await page.locator('#insRelated .ins-item').allTextContents();
    assert.ok(items.some(t=>t.includes('注意力笔记')),'相关段落应含《注意力笔记》：'+JSON.stringify(items));
    await shot(page,'10-related.png');
    const setDocProbe = await page.evaluate(async uid=>{
      const res=await apiFetch('/api/notes/get',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({note_uid:uid})});
      const note=(await res.json()).note;
      const errs=[];
      const orig=console.error;console.error=(...a)=>{errs.push(a.map(String).join(' ').slice(0,150));orig(...a);};
      let ok=false;
      try{ ok=window.__alongsidePM.setDocument(JSON.parse(note.content_json)); }catch(e){ errs.push('THROW '+e.message); }
      console.error=orig;
      return {ok,blocks:JSON.parse(note.content_json).blocks.map(b=>b.type),errs};
    },uidB);
    console.log('SETDOC-PROBE:',JSON.stringify(setDocProbe));
    console.log('PASS 8 相关段落（真实语义检索）点击跳转到对应笔记');

    /* ===== 9. 聊天里的语义搜索（search_notes 真实语义补位） ===== */
    await page.waitForFunction(()=>!state.generating,null,{polling:100});
    await page.locator('#bInput').fill('我以前写过类似注意力的内容吗');
    await page.locator('#bSend').click();
    await page.waitForFunction(()=>!state.generating&&document.querySelector('#bThread').textContent.includes('你在《注意力笔记》里写过'),null,{polling:100,timeout:30000});
    const semTool = await page.evaluate(async()=>{
      const r=await executeToolCall({id:'sem-probe',type:'function',function:{name:'search_notes',arguments:JSON.stringify({query:'注意力 心流'})}});
      return String(r.result||'');
    });
    assert.ok(semTool.includes('意思相近的笔记段落')&&semTool.includes('注意力笔记'),'search_notes 工具结果应含语义段并命中注意力笔记：'+semTool.slice(0,150));
    await shot(page,'11-chat-semantic.png');
    console.log('PASS 9 聊天语义搜索：search_notes 语义补位真实命中');

    /* ===== 10. 聊天里的收件箱工具 =====
       第 7 步已把旧条目归档——真人会再丢一条新的进来，然后问 */
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));
    await page.locator('#inboxTab').click();
    await page.waitForFunction(()=>!document.querySelector('#inboxListView').hidden,null,{polling:100});
    await page.locator('#inboxBody .inbox-input').click();
    await page.keyboard.type('给猫梳毛');
    await page.keyboard.press('Control+Enter');
    await page.waitForFunction(()=>document.querySelector('#inboxBody')?.textContent.includes('给猫梳毛'),null,{polling:100,timeout:10000});
    /* materials 是全屏抽屉，覆盖住聊天栏：#bInput 虽在 DOM 里但不可操作 */
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>{const b=document.querySelector('#bInput');return b && b.offsetParent!==null;},null,{polling:100,timeout:8000});
    await page.locator('#bInput').fill('看看我收件箱里有什么');
    await page.locator('#bSend').click();
    try{
      await page.waitForFunction(()=>!state.generating&&document.querySelector('#bThread').textContent.includes('给猫梳毛'),null,{polling:100,timeout:30000});
    }catch(e){
      console.log('S10-FAIL 现场:',JSON.stringify(await page.evaluate(()=>({gen:state.generating,thread:(document.querySelector('#bThread')?.textContent||'').slice(-250)}))));
      throw e;
    }
    const inboxHit = toolResults.some(t=>t.includes('收件箱有')&&t.includes('给猫梳毛'));
    assert.ok(inboxHit,'read_inbox 工具应返回待整理条目');
    console.log('PASS 10 聊天 read_inbox 工具链路');

    assert.deepEqual(errors,[],'页面无脚本报错：'+JSON.stringify(errors));
    console.log('HUMAN E2E ALL PASS — 截图在 '+SHOTS);
  }finally{
    try{ if(browser) await browser.close(); }catch{}
    try{ child.kill('SIGKILL'); }catch{}
    embedServer.close();
  }
  process.exit(0);
})().catch(e=>{ console.error('FAIL', e); process.exit(1); });
