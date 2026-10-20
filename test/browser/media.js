"use strict";
/* 浏览器回归 · 图片、音频、粘贴与媒体菜单（9 个套件）
   用法：node test/browser/media.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本；本域共享一个浏览器进程。
   套件 ← 原文件：
     review-staged-save    ← test/regression-review-staged-save.js
     note-audio            ← test/regression-note-audio.js
     media-review          ← test/regression-media-review.js
     media-guard           ← test/regression-media-guard.js
     image-paste           ← test/regression-image-paste.js
     file-paste            ← test/regression-file-paste.js
     table-paste           ← test/regression-table-paste.js
     media-menu            ← test/regression-media-menu.js
     ocr                   ← test/ocr-browser.js */
const { defineDomain } = require("../_domain");

defineDomain(module, { browser: true }, {

/* ═══ review-staged-save ══════════════════════════════════════════ */
"review-staged-save": { origin: "regression-review-staged-save.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：审阅模式下 agent 修改后的“暂存待审”不得被当作保存失败（用户反馈：agent
   改完笔记要保存，保存前又要求等用户点“应用/撤销”，用户反应慢时 agent 反复
   save_note、每次都返回失败，回合空转）。
   事实基线：提案按笔记/页面独立持久化；暂存与 autosave 不得隐式应用。
   用户在整轮回复结束后逐页应用/撤销，重载仍能恢复待审内容。
   save_note 对待审草稿返回 ok:true 暂存说明，模型无需等待或重试。
   修复验证：
   A. 审阅模式 edit_workspace 结果带“暂存待审、无需 save_note”告知；
   B. 待审态 save_note 返回 ok:true + 暂存说明（不是错误），模型无需重试；
   C. 用户点「应用」后自动落盘（修订账本 + 数据库内容）；
   D. 直接模式（审阅关）不受影响：edit 后 save_note 正常落盘。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  let base, port, token='review-staged-fixture';
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-review-staged-' });


  let child,browser,page;const errors=[],toolResults=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  const stepsFor=text=>{
    if(text.includes('审阅改一段'))return [['edit_workspace',{reply:'已补一段',operations:[{op:'append',markdown:'审阅模式追加的段落。'}]}],['save_note',{}]];
    if(text.includes('直接改一段'))return [['edit_workspace',{reply:'直接模式也补一段',operations:[{op:'append',markdown:'直接模式追加的段落。'}]}],['save_note',{}]];
    return [];
  };
  try{
 const bridge=await harness.startBridge({ cwd:tmp, token:'review-staged-fixture', stdio:'ignore' });
  base=bridge.base; child=bridge.child; port=bridge.port;
    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    let reqCount=0;
    await page.route('**/api/chat/completions*',async route=>{
      reqCount++;
      const b=route.request().postDataJSON();
      for(const m of b.messages)if(m.role==='tool'&&m.content!=null){const c=String(m.content);if(!toolResults.includes(c))toolResults.push(c);}
      const text=b.messages.findLast(m=>m.role==='user')?.content||'';
      const steps=stepsFor(text);
      /* 按请求序号取步：续聊请求的历史投影会改写 tool_call_id，不能靠 id 去重 */
      const step=steps[reqCount-1]||null;
      const delta=step?{tool_calls:[{index:0,id:'rs-'+reqCount,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}:{content:'收到。'};
      if(b.stream)await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta,finish_reason:step?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});
      else await route.fulfill({json:{choices:[{message:{role:'assistant',...delta},finish_reason:step?'tool_calls':'stop'}]}});
    });
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await setEditorHTML('<h1>审阅流程</h1><p>原有正文。</p>');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid);
    const ask=async text=>{reqCount=0;toolResults.length=0;if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};

    /* A/B：审阅模式（默认开）——edit 带暂存告知；save_note 返回暂存说明而非错误；回合不空转 */
    await ask('审阅改一段');
    const editRes=JSON.parse(toolResults[0]);
    assert.equal(editRes.ok,true);
    assert.match(editRes.summary,/审阅模式/,'edit identifies review mode');
    assert.match(editRes.summary,/暂存/,'edit identifies staged draft');
    assert.match(editRes.summary,/尚未应用|未.*正式/,'edit must not claim approval');
    /* 2026-10-04 实录：审阅模式下工具结果声称“这就是笔记当前唯一内容”，模型在 10 小时后
       引用提案预览 id（页面已被用户删除），连续两次 edit_workspace 找不到目标块。
       审阅模式的块清单必须标明是提案预览，且不得使用“唯一内容”措辞。 */
    assert.ok(editRes.summary.includes('提案预览'),'审阅模式下块清单应标明是提案预览而非已落库内容');
    assert.ok(!editRes.summary.includes('这就是笔记当前唯一内容'),'审阅模式不得声称预览即唯一内容');
    assert.ok(await page.locator('#proposalBar.show').count()>=1,'提案条应出现等待用户');
    const saveRes=JSON.parse(toolResults.find(r=>r.includes('\"tool\":\"save_note\"')));
    assert.equal(saveRes.ok,true,'待审态 save_note 不是失败');
    assert.match(saveRes.summary,/暂存/,'save result identifies staged content');
    assert.match(saveRes.summary,/尚未|应用|撤销|待审/,'save result describes pending review, not approval');
    assert.ok(!JSON.stringify(saveRes).includes('请先应用或撤销当前修改，再保存笔记'),'不得再返回旧错误');
    assert.equal(reqCount,3,'edit+save+收尾共 3 次请求，无重试空转：'+reqCount);
    /* 提案已持久化，但正式正文在应用前不变 */
    let note=(await api('notes/get',{note_uid:uid})).note;
    assert.ok(!(note.content_md||'').includes('审阅模式追加的段落'),'应用前正式正文不得改变');
    const proposalResponse=await api('note-proposals?note_uid='+encodeURIComponent(uid));
    assert.equal(proposalResponse.status,200);
    assert.equal(proposalResponse.proposals.length,1,'save_note leaves one durable pending proposal');
    const staged=proposalResponse.proposals[0];
    assert.equal(staged.page_id,'page-1');
    assert.ok(staged.base.content_md.includes('原有正文'));
    assert.ok(!staged.base.content_md.includes('审阅模式追加的段落'));
    assert.ok(staged.draft.content_md.includes('审阅模式追加的段落'));
    await page.waitForTimeout(5500);
    assert.ok(!(await api('notes/get',{note_uid:uid})).note.content_md.includes('审阅模式追加的段落'),'autosave must not implicitly apply');
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    await page.locator('#proposalBar.show').waitFor();
    const reloaded=(await api('note-proposals?note_uid='+encodeURIComponent(uid))).proposals;
    assert.equal(reloaded.length,1);assert.equal(reloaded[0].proposal_id,staged.proposal_id);
    assert.deepEqual(reloaded[0].base,staged.base);
    assert.ok((await page.evaluate(()=>noteToMarkdown())).includes('审阅模式追加的段落'),'reload hydrates draft preview');
    /* C：用户点应用 → 自动入账 */
    await page.locator('#proposalBar .pb-apply').click();
    await page.waitForFunction(()=>!activeProposal,null,{timeout:15000});
    note=(await api('notes/get',{note_uid:uid})).note;
    assert.ok((note.content_md||'').includes('审阅模式追加的段落'),'应用后应自动落盘');
    assert.equal((await api('note-proposals?note_uid='+encodeURIComponent(uid))).proposals.length,0,'explicit apply removes pending proposal');

    /* D：直接模式不受影响 */
    await page.evaluate(async()=>{await savePreference('review',false);});
    await ask('直接改一段');
    const editRes2=JSON.parse(toolResults.find(r=>r.includes('直接模式也补一段')));const saveRes2=JSON.parse(toolResults.findLast(r=>r.includes('save_note')));
    assert.equal(editRes2.ok,true);assert.ok(!editRes2.summary.includes('审阅模式：本次修改已呈现'),'直接模式不带暂存告知');
    assert.equal(saveRes2.ok,true);
    note=(await api('notes/get',{note_uid:uid})).note;
    assert.ok((note.content_md||'').includes('直接模式追加的段落'),'直接模式 save_note 应正常落盘');

    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 审阅模式暂存契约——save_note 不再把待审当失败，应用即落盘，直接模式不受影响；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
}},

/* ═══ note-audio ══════════════════════════════════════════════════ */
"note-audio": { origin: "regression-note-audio.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：命令工具生成的语音插入笔记并可播放。
   用户诉求：mmx 生成语音后 /file 嵌入不可行，需要 agent 能把语音嵌进笔记并支持播放。
   方案：insert_audio 工具——从命令运行登记的音频取字节（同播放端点的鉴权路径），
   入库为长期媒体（复用 /api/upload_image 管道，audio-* 前缀 + audio MIME），
   按 BN 原生 audio 块（defaultBlockSpecs 自带，props {url,name,caption}，渲染 <audio>）
   插入锚点后或文末；保存后 content_json 持久化块结构，重载恢复仍可播放。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
function makeWav(){
  const rate=8000,sec=0.6,n=Math.floor(rate*sec),data=Buffer.alloc(n*2);
  for(let i=0;i<n;i++)data.writeInt16LE(Math.floor(1200*Math.sign(Math.sin(2*Math.PI*440*i/rate))),i*2);
  const h=Buffer.alloc(44);
  h.write('RIFF',0);h.writeUInt32LE(36+data.length,4);h.write('WAVE',8);h.write('fmt ',12);
  h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(rate,24);
  h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);
  h.write('data',36);h.writeUInt32LE(data.length,40);
  return Buffer.concat([h,data]);
}
(async()=>{
  let bridge, base, port, token;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-note-audio-' });

  const gen=path.join(tmp,'fake-mmx.js');
  fs.writeFileSync(gen,'"use strict";\nconst fs=require("fs");const chunks=[];process.stdin.on("data",c=>chunks.push(c));process.stdin.on("end",()=>{fs.writeFileSync("note-voice.wav",Buffer.from(Buffer.concat(chunks).toString("utf8").trim(),"base64"));console.log("ok note-voice.wav");});\n');
  const wavB64=makeWav().toString('base64');

  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    token='note-audio-fixture';
    bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
    base=bridge.base; child=bridge.child; port=bridge.port;

    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await savePreference('review',false);await setEditorHTML('<h1>语音入笔记</h1><p>锚点段：旁白放在这里。</p><p>结尾段。</p>');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid);
    const saved=await api('skills/commands',{note_uid:uid,tools:[{id:'mmx',name:'mmx',program:process.execPath,description:'生成语音',runtime:'native',policy:'auto',shell_env:false}],expected_version:0});
    assert.equal(saved.ok,true,'命令工具应保存');
    /* 直接以命令工具执行生成（不走 mock 模型：insert_audio 用页面内 executeToolCall 驱动，聚焦插入链路）*/
    const run=await api('skills/commands/run',{note_uid:uid,tool_id:'mmx',args:[gen],stdin:wavB64});

    let runRow=null;
    for(let i=0;i<10;i++){runRow=await api('skills/run?'+new URLSearchParams({note_uid:uid,id:run.id,wait_ms:3000}));if(runRow.status!=='running')break;}
    assert.equal(runRow.status,'completed','伪 mmx 应完成');
    assert.ok(runRow.audio?.some(f=>f.name==='note-voice.wav'),'音频应登记');
    /* 插入：锚点段后 */
    const ins=await page.evaluate(async({runId})=>{const r=await executeToolCall({function:{name:'insert_audio',arguments:JSON.stringify({run_id:runId,name:'note-voice.wav',anchor_text:'锚点段：旁白放在这里。',caption:'第一段旁白'})}});return r;},{runId:run.id});
    assert.equal(ins.ok,true,'insert_audio 应成功：'+JSON.stringify(ins).slice(0,200));
    /* BN audio 块存在且带入库 URL */
    const doc=await page.evaluate(()=>window.__alongsideBN.getDocument());
    const audioBlock=doc.find(b=>b.type==='audio');
    assert.ok(audioBlock,'文档应含 audio 块');
    assert.match(audioBlock.props.url,/^\/images\/audio-[a-z0-9-]+\.wav$/,'URL 应为入库媒体路径');
    /* 编辑器渲染出 <audio> 且可播放 */
    await page.waitForSelector('.bn-block audio, [data-content-type="audio"] audio, audio');
        const dur=await page.evaluate(()=>new Promise(res=>{const a=document.querySelector('.page audio, #pmHost audio, audio');if(a&&a.readyState>=1)res(a.duration);else a?.addEventListener('loadedmetadata',()=>res(a.duration),{once:true});setTimeout(()=>res(NaN),5000);}));
    assert.ok(Number.isFinite(dur)&&dur>0,'笔记内 audio 应解出时长：'+dur);
    await page.evaluate(()=>{const a=document.querySelector('audio');a.currentTime=0;a.play();});
    await page.waitForFunction(()=>{const a=document.querySelector('audio');return a&&!a.paused&&a.currentTime>0;},{timeout:5000}).catch(()=>{});
    const playing=await page.evaluate(()=>{const a=document.querySelector('audio');return a&&!a.paused;});
    assert.ok(playing,'笔记内 audio 应可播放（BN 原生控件）');
    await page.evaluate(()=>{document.querySelector('audio').pause();});
    /* 媒体端点：audio/wav + 鉴权（cookie 同源 /images 路径带页面令牌） */
    const bin=await fetch(base+audioBlock.props.url,{headers:{'X-Alongside-Token':token}});
    assert.equal(bin.status,200);assert.match(bin.headers.get('content-type')||'',/audio\/wav/);
    assert.equal((await bin.arrayBuffer()).byteLength,makeWav().length,'字节完整');
    const noAuth=await fetch(base+audioBlock.props.url);
    assert.ok(noAuth.status===401,'未鉴权应拒绝');
    /* 保存 + 重载恢复：块结构与播放仍在 */
    await page.evaluate(async()=>{await toolSaveNote(null,true);});
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    const doc2=await page.evaluate(()=>window.__alongsideBN.getDocument());
    const audio2=doc2.find(b=>b.type==='audio');
    assert.ok(audio2&&audio2.props.url===audioBlock.props.url,'重载后 audio 块与 URL 应保留');
    await page.waitForSelector('audio');
    const dur2=await page.evaluate(()=>new Promise(res=>{const a=document.querySelector('audio');if(a&&a.readyState>=1)res(a.duration);else a?.addEventListener('loadedmetadata',()=>res(a.duration),{once:true});setTimeout(()=>res(NaN),5000);}));
    assert.ok(Number.isFinite(dur2)&&dur2>0,'重载后仍可解码播放');
    /* 坏输入护栏：错的 run_id / 未登记文件名 */
    const bad=await page.evaluate(async()=>{const r=await executeToolCall({function:{name:'insert_audio',arguments:JSON.stringify({run_id:'nope',name:'note-voice.wav'})}});return r;});
    assert.equal(bad.ok,false,'错 run_id 应失败');
    assert.match(bad.error||'',/音频|运行/,'错误应可读');
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 语音插入笔记——insert_audio、BN audio 块、笔记内播放、媒体鉴权、保存重载恢复、坏输入护栏；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
}},

/* ═══ media-review ════════════════════════════════════════════════ */
"media-review": { origin: "regression-media-review.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：审阅模式下 agent 的媒体插入（insert_audio / insert_image）必须走提案条
   （用户反馈：agent 插入音频条不走审核，"应用/撤销"条没出来；广义是所有 agent
   写工作区的工具都不得绕过审阅流直接 saveAll 落盘）。
   事实基线：edit_workspace 走 beginProposal（146-157 行），应用/撤销/超时/被替代
   都有账本语义（84a03c2 / 2688611）。insert_audio(866eafc) 与 insert_image 曾直接
   saveAll()+updateWatch() 落库——审阅模式形同虚设。
   修复验证：
   A. 审阅模式 insert_audio 后：提案条出现（#proposalBar.show），应用前不落盘；
   B. 用户点「应用」→ 自动入账，笔记含 audio 块且可播；
   C. insert_image 同一契约（用 page.route 拦截生成端点喂假 dataUrl）；
   D. 直接模式（review:false）不受影响：插入后无提案条、正常落盘。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const WAV=(()=>{const rate=8000,n=Math.floor(rate*0.3),data=Buffer.alloc(n*2);
  for(let i=0;i<n;i++)data.writeInt16LE(Math.floor(800*Math.sin(2*Math.PI*440*i/rate)),i*2);
  const h=Buffer.alloc(44);h.write('RIFF',0);h.writeUInt32LE(36+data.length,4);h.write('WAVE',8);h.write('fmt ',12);
  h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(rate,24);
  h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(data.length,40);
  return Buffer.concat([h,data]);})();
(async()=>{
  let bridge, base, port, token;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-media-review-' });


  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    token='media-review-fixture';
    bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
    base=bridge.base; child=bridge.child; port=bridge.port;

    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    /* 图片生成端点：喂 1x1 PNG dataUrl（不入真实 antigravity） */
    await page.route('**/api/image',route=>route.fulfill({json:{url:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='}}));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    /* 审阅模式默认开；建笔记 */
    await page.evaluate(async()=>{await setEditorHTML('<h1>媒体审阅</h1><p>锚点段：语音放这里。</p><p>图放这里。</p>');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid);
    const gen=path.join(tmp,'fake-mmx.js');
    fs.writeFileSync(gen,'"use strict";\nconst fs=require("fs");const chunks=[];process.stdin.on("data",c=>chunks.push(c));process.stdin.on("end",()=>{fs.writeFileSync("note-voice.wav",Buffer.from(Buffer.concat(chunks).toString("utf8").trim(),"base64"));console.log("ok note-voice.wav");});\n');
    const saved=await api("skills/commands",{note_uid:uid,tools:[{id:"mmx",name:"mmx",program:process.execPath,description:"生成语音",runtime:"native",policy:"auto",shell_env:false}],expected_version:0});
    assert.equal(saved.ok,true,"命令工具应保存: "+JSON.stringify(saved).slice(0,120));
    const run=await api('skills/commands/run',{note_uid:uid,tool_id:'mmx',args:[gen],stdin:WAV.toString('base64')});
    if(!run.id)console.log('run resp:',JSON.stringify(run).slice(0,200));
    let runRow=run;
    for(let i=0;i<10&&run.id;i++){runRow=await api('skills/run?'+new URLSearchParams({note_uid:uid,id:run.id,wait_ms:3000}));if(runRow.status!=='running')break;}
    assert.equal(runRow.status,'completed','伪 mmx 应完成: '+JSON.stringify({status:runRow.status,stderr:String(runRow.stderr||'').slice(0,200),error:runRow.error}).slice(0,300));

    /* A：审阅模式 insert_audio → 提案条出现，未应用前不落盘 */
    const ins=await page.evaluate(async({runId})=>{const r=await executeToolCall({function:{name:'insert_audio',arguments:JSON.stringify({run_id:runId,name:'note-voice.wav',anchor_text:'锚点段：语音放这里。',caption:'第一段旁白'})}});return r;},{runId:run.id});
    assert.equal(ins.ok,true,'insert_audio 应成功：'+JSON.stringify(ins).slice(0,200));
    assert.ok(ins.summary.includes('等待用户审阅'),'结果应告知待审：'+ins.summary);
    assert.ok(await page.locator('#proposalBar.show').count()>=1,'提案条应出现等待用户');
    let note=(await api('notes/get',{note_uid:uid})).note;
    let docNow=null;
    try{docNow=JSON.parse(note.pages?.find?.(p=>p.page_id===note.current_page_id)?.content_json||note.content_json||'null');}catch{}
    const audioBefore=docNow?JSON.stringify(docNow).includes('"type":"audio"'):JSON.stringify(note.content_md||'').includes('<audio');
    /* 页面内可见（工作区已呈现），但库未入账 */
    const inEditor=await page.evaluate(()=>window.__alongsideBN.getDocument().some(b=>b.type==='audio'));
    assert.ok(inEditor,'工作区应已呈现音频块（提案预览态）');
    assert.ok(!audioBefore,'应用前不得落盘');
    /* OCR：审阅模式提案流工具不得即时写修订账（旧实现 insert_audio/insert_image
       在此即写 → 撤销后残留幽灵修订） */
    const revsAfterStage=(await api('note-revisions?note_uid='+uid+'&limit=50')).data?.revisions
      ??(await api('note-revisions?note_uid='+uid+'&limit=50')).revisions??[];
    const stagedAgent=revsAfterStage.filter(r=>r.origin==='agent'&&r.tool_name==='insert_audio');
    assert.equal(stagedAgent.length,0,'预览态不得先入账 insert_audio 修订：'+JSON.stringify(stagedAgent.map(r=>r.summary)).slice(0,150));

    /* B：用户点应用 → 自动入账，可播放 */
    await page.locator('#proposalBar .pb-apply').click();
    await page.waitForFunction(()=>saveStatus.phase==='synced');
    note=(await api('notes/get',{note_uid:uid})).note;
    try{docNow=JSON.parse(note.pages?.find?.(p=>p.page_id===note.current_page_id)?.content_json||note.content_json||'null');}catch{}
    assert.ok(docNow&&JSON.stringify(docNow).includes('"type":"audio"'),'应用后库内应含 audio 块');
    const dur=await page.evaluate(()=>new Promise(res=>{const a=document.querySelector('audio');if(!a)return res(NaN);if(a.readyState>=1)res(a.duration);else a.addEventListener('loadedmetadata',()=>res(a.duration),{once:true});setTimeout(()=>res(NaN),5000);}));
    assert.ok(Number.isFinite(dur)&&dur>0,'应用后音频可播：'+dur);
    /* OCR：应用后恰好一条修订，且工具名是 insert_audio（不再误标 edit_workspace） */
    const revsApplied=(await api('note-revisions?note_uid='+uid+'&limit=50')).data?.revisions
      ??(await api('note-revisions?note_uid='+uid+'&limit=50')).revisions??[];
    const audioRevs=revsApplied.filter(r=>r.origin==='agent'&&r.tool_name==='insert_audio');
    assert.equal(audioRevs.length,1,'应用后应恰好一条 insert_audio 修订：'+JSON.stringify(revsApplied.filter(r=>r.origin==='agent').map(r=>r.tool_name+':'+r.summary)).slice(0,200));
    assert.ok(!revsApplied.some(r=>r.origin==='agent'&&r.tool_name==='edit_workspace'),'提案应用不得误标为 edit_workspace');

    /* C：insert_image 同一契约 */
    const img=await page.evaluate(async()=>{const r=await executeToolCall({function:{name:'insert_image',arguments:JSON.stringify({prompt:'一张测试图',anchor_text:'图放这里。'})}});return r;});
    assert.equal(img.ok,true,'insert_image 应成功：'+JSON.stringify(img).slice(0,300));
    assert.ok(await page.locator('#proposalBar.show').count()>=1,'图片插入也应走提案条');
    await page.locator('#proposalBar .pb-undo').click();
    await page.waitForFunction(()=>!document.querySelector('#proposalBar.show'),null,{timeout:8000});
    const imgGone=await page.evaluate(()=>!window.__alongsideBN.getDocument().some(b=>b.type==='image'&&b.props?.url?.startsWith('/images/')||b.props?.url?.startsWith('data:')));
    assert.ok(imgGone,'撤销后图片块应消失');
    note=(await api('notes/get',{note_uid:uid})).note;
    let imgInDb=false;
    try{const d=JSON.parse(note.pages?.find?.(p=>p.page_id===note.current_page_id)?.content_json||note.content_json||'null');imgInDb=!!d&&JSON.stringify(d).includes('/images/')===true&&JSON.stringify(d).includes('"type":"image"');}catch{}
    assert.ok(!imgInDb,'撤销后不得落盘');
    /* OCR：撤销不得新增修订（幽灵行）——insert_image 撤销后 agent 修订数不增 */
    const revsUndo=(await api('note-revisions?note_uid='+uid+'&limit=50')).data?.revisions
      ??(await api('note-revisions?note_uid='+uid+'&limit=50')).revisions??[];
    assert.ok(!revsUndo.some(r=>r.origin==='agent'&&r.tool_name==='insert_image'),'撤销后不得残留 insert_image 幽灵修订：'+JSON.stringify(revsUndo.filter(r=>r.tool_name==='insert_image').map(r=>r.summary)).slice(0,150));

    /* D：直接模式不受影响（插入即落盘，无提案条） */
    const ins2=await page.evaluate(async({runId})=>{
      await savePreference('review',false);
      const before={review:preference('review'),bar:!!document.querySelector('#proposalBar.show')};
      const r=await executeToolCall({function:{name:'insert_audio',arguments:JSON.stringify({run_id:runId,name:'note-voice.wav'})}});
      return {r,before,after:{review:preference('review'),bar:!!document.querySelector('#proposalBar.show')}};
    },{runId:run.id});
    console.log('ins2:',JSON.stringify(ins2).slice(0,360));
    console.log('ins2:',JSON.stringify(ins2).slice(0,200));assert.ok(!ins2.r.summary.includes('等待用户审阅'),'直接模式不带待审告知: '+ins2.r.summary);
    await page.waitForFunction(()=>saveStatus.phase==='synced');
    note=(await api('notes/get',{note_uid:uid})).note;
    let cnt=0;try{const d=JSON.parse(note.pages?.find?.(p=>p.page_id===note.current_page_id)?.content_json||note.content_json||'null');cnt=(JSON.stringify(d).match(/"type":"audio"/g)||[]).length;}catch{}
    assert.ok(cnt>=2,'直接模式应直接落盘：'+cnt);

    assert.deepEqual(errors,[],'页面无脚本错误');
    await page.screenshot({path:path.join(tmp,'media-review.png'),fullPage:true});
    console.log('PASS: 媒体插入审阅契约——insert_audio/insert_image 走提案条（应用才落盘、撤销即回滚），直接模式不受影响；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
}},

/* ═══ media-guard ═════════════════════════════════════════════════ */
"media-guard": { origin: "regression-media-guard.js", run: (require, __dirname, __filename) => {
/* 回归：审阅模式提案期间插入媒体块（2026-10-01 第31页插图丢失事故）
 *
 * 事故链：edit_workspace 建立提案 → 编辑守卫(allowedIds=agent 动过的块)生效 →
 *   insert_image 的 insertBlocks 落点命中允许集外的块（文末追加时是 BN 尾随空段）
 *   → transaction 被守卫 filterTransaction 静默拒绝 → BN 不抛错 → 工具谎报成功。
 * 修复：insert_image/insert_audio/set_title 在变异前先 confirmProposal 转正旧提案
 *   （守卫解除），再执行插入——与 edit_workspace 开头同一防线。
 *
 * 断言：
 *   A. 模拟图生成端点 + 审阅模式(review:true)下：edit_workspace(append) 建提案后
 *      insert_image(anchor=占位块)——图片块必须真的出现在工作区且随提案应用落库。
 *   B. 直接模式(review:false)不受影响。
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { chromium } = require("playwright");
const tb = require("./_tb");

/* 1x1 PNG */
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==";

(async () => {
  let bridge, base, port, token, child;
  let pass = 0, fail = 0;
  const check = (name, ok) => { ok ? pass++ : fail++; console.log("  " + (ok ? "✓" : "✗") + " " + name); };

  /* 隔离桥：随机空闲端口 + 显式令牌（同 media-review 模式） */
  const net = require("node:net");
  token="media-guard-fixture";
  const src = path.resolve(__dirname, "..");   /* 仓库根，不硬编码绝对路径（H11：其他 checkout 上 ENOENT→exit(2)） */
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-harness-' });
  for (const f of fs.readdirSync(src).filter(f => /^alongside-.*\.(?:js|css|html)$/.test(f)))
    fs.copyFileSync(path.join(src, f), path.join(tmp, f));

  bridge=await harness.startBridge({ cwd:tmp, token:'media-guard-fixture', stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  const cleanup = () => { try { bridge.kill("SIGKILL"); } catch {} try { mock.close(); } catch {} };
  process.once("exit", cleanup);
  process.once("SIGINT", () => { cleanup(); process.exit(130); });
  process.once("SIGTERM", () => { cleanup(); process.exit(143); });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/")).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }

  const browser = await harness.launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  page.on("pageerror", e => console.log("  [pageerror]", String(e).slice(0, 150)));
  await tb(page, token);
  await page.addInitScript(() => { window.__ALONGSIDE_TEST_HOOK__ = b => Object.defineProperties(window, Object.getOwnPropertyDescriptors(b)); });

  /* ---------- 审阅模式主场景 ---------- */
  await page.addInitScript(() => localStorage.setItem("alongside.cfg", JSON.stringify({ base: location.origin + "/model", key: "fixture", model: "test" })));
  /* 图片生成端点：喂 1x1 PNG dataUrl（不入真实 antigravity） */
  await page.route("**/api/image", route => route.fulfill({ json: { dataUrl: PNG } }));
  await page.goto(base, { waitUntil: "commit" });
  await tb.waitSettled(page);
  /* 审阅模式开启 */
  const prefR = await page.evaluate(async t => {
    const r = await fetch("/api/preferences", { method: "POST", headers: { "Content-Type": "application/json", "X-Alongside-Token": t }, body: JSON.stringify({ review: true }) });
    return r.status;
  }, token);
  console.log("  [pref] review=true " + prefR);
  await page.reload({ waitUntil: "commit" });
  await tb.waitSettled(page);

  /* 工作区写基础文本（直接 setEditorHTML 绕开工具，构造干净起点） */
  await page.evaluate(() => setEditorHTML("<h1>第 31 页</h1><p>占位开头。</p>"));
  await page.waitForTimeout(600);

  /* 复用页面内模块直接走工具注册表（绕开模型）：edit_workspace append → insert_image */
  /* edit_workspace：append 占位段（建提案 → 守卫生效） */  const editRes = await page.evaluate(async () => {
    const r = await window.executeToolCall({ function: { name: "edit_workspace", arguments: JSON.stringify({ operations: [{ op: "append", markdown: "（图片稍后插入这里）" }], reply: "加占位" }) } }, {});
    return { ok: r.ok, summary: r.summary };
  }).catch(e => ({ err: String(e).slice(0, 200) }));
  console.log("  [edit] ", JSON.stringify(editRes).slice(0, 140));

  /* 提案条应显示 */
  await page.waitForTimeout(300);
  const barOn = await page.evaluate(() => { const b = document.getElementById("proposalBar"); return !!(b && b.classList.contains("show")); });
  check("edit_workspace 在审阅模式下建立提案条", barOn);

  /* insert_image：锚点=占位段（事故现场：守卫下插块） */
  /* 图生成端点：桥 /api/image 走模型；改为直接注入返回（拦截 generateImageAtBridge 依赖的 /v1）——
     不可行时用 page.route 拦截 /api/image */
  await page.route("**/api/image", async route => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ dataUrl: PNG }) });
  });
  const imgRes = await page.evaluate(async () => {
    const r = await window.executeToolCall({ function: { name: "insert_image", arguments: JSON.stringify({ anchor_text: "（图片稍后插入这里）", prompt: "测试图" }) } }, {});
    return { ok: r.ok, summary: r.summary, error: r.error };
  }).catch(e => ({ err: String(e).slice(0, 200) }));
  console.log("  [img] ", JSON.stringify(imgRes).slice(0, 140));

  /* 核心断言 A：图片块真的在工作区 */
  const hasImg = await page.evaluate(() => {
    const doc = window.__alongsideBN.getDocument();
    return doc.some(b => b.type === "image");
  });
  check("提案守卫活跃时 insert_image 后图片块真实在工作区", hasImg);

  /* 核心断言 A2：插入后仍有提案（新提案建立在含图文档上） */
  const barOn2 = await page.evaluate(() => { const b = document.getElementById("proposalBar"); return !!(b && b.classList.contains("show")); });
  check("insert_image 后新提案条仍在（等待应用/撤销）", barOn2);

  /* 应用提案 → 落库 */
  await page.evaluate(() => { document.querySelector("#proposalBar .pb-apply").click(); });
  await page.waitForTimeout(800);
  const afterApply = await page.evaluate(() => window.__alongsideBN.getDocument().some(b => b.type === "image"));
  check("应用提案后图片块保留", afterApply);

  /* DB 侧：保存后笔记文档含 image 块 */
  await page.evaluate(() => toolSaveNote(null, true)).catch(() => {});
  await page.waitForTimeout(1500);
  const dbHas = await (async () => {
    const { DatabaseSync } = require("node:sqlite");
    const files = fs.readdirSync(tmp).filter(f => f.endsWith(".db"));
    for (const f of files) {
      try {
        const db = new DatabaseSync(path.join(tmp, f), { readonly: true });
        const rows = db.prepare("SELECT content_json FROM notes ORDER BY id DESC LIMIT 5").all();
        db.close();
        for (const r of rows) if (String(r.content_json || "").includes('"image"')) return true;
      } catch {}
    }
    return false;
  })();
  check("落库笔记文档含 image 块", dbHas);

  /* ---------- E. markdown 锚点：模型照抄 read_workspace 文本（含 **加粗**）也能命中 ---------- */
  await page.evaluate(async t => {
    await fetch("/api/preferences", { method: "POST", headers: { "Content-Type": "application/json", "X-Alongside-Token": t }, body: JSON.stringify({ review: true }) });
  }, token).catch(()=>{});
  await page.waitForTimeout(300);
  await page.evaluate(() => setEditorHTML("<h1>锚点测试页</h1><p>开头段。</p><p><strong>② 灯楼一瞥（第15回）</strong>——西门庆穿越灯市望向金莲窗口。</p><p>结尾。</p>"));
  await page.waitForTimeout(600);
  const imgResE = await page.evaluate(async () => {
    const r = await window.executeToolCall({ function: { name: "insert_image", arguments: JSON.stringify({ anchor_text: "**② 灯楼一瞥（第15回）**——西门庆穿越灯市望向金莲窗口。", prompt: "markdown 锚点测试" }) } }, {});
    return { ok: r.ok, error: r.error, summary: r.summary };
  }).catch(e => ({ err: String(e).slice(0, 160) }));
  const docE = await page.evaluate(() => {
    const doc = window.__alongsideBN.getDocument();
    const idx = doc.findIndex(b => b.type === "image");
    return { hasImg: idx >= 0, prevText: idx > 0 ? (doc[idx-1].content||[]).map(c=>c.text||"").join("") : "" };
  });
  check("E1 markdown 锚点（含**加粗**）命中：图片插入成功", imgResE.ok === true && docE.hasImg, JSON.stringify(imgResE).slice(0,120));
  check("E2 插在锚点段之后", docE.prevText.includes("灯楼一瞥"), JSON.stringify(docE.prevText.slice(0,40)));

  /* ---------- F. 同图查重：同一 URL 已在工作区时不重复插入 ----------
     模拟模型重排/重试时引用已有图的 URL 再调 insert_image（第32页事故形态）：
     /api/image 与 /api/upload_image 双拦截，upload 固定返回已有图的 URL。 */
  {
    const urlF = await page.evaluate(() => {
      const img = window.__alongsideBN.getDocument().find(b => b.type === "image");
      return img ? img.props?.url : null;
    });
    if(!urlF) check("F0 前置：工作区已有图", false);
    else {
      await page.route("**/api/upload_image", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ url: urlF }) }));
      const rF = await page.evaluate(async () => {
        const r = await window.executeToolCall({ function: { name: "insert_image", arguments: JSON.stringify({ anchor_text: "结尾", prompt: "同图重试" }) } }, {});
        return { ok: r.ok, summary: r.summary, existing: r.existing_block_id };
      }).catch(e => ({ err: String(e).slice(0, 160) }));
      const imgCount = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === "image").length);
      check("F1 同 URL 再插入被拦：返回 existing_block_id", rF.ok === true && !!rF.existing, JSON.stringify(rF).slice(0, 140));
      check("F2 工作区图片数不变（仍为 1）", imgCount === 1, "count=" + imgCount);
    }
  }

  /* ---------- 直接模式对照 ---------- */
  await page.unroute("**/api/upload_image").catch(()=>{});   /* 解除 F 场景的 URL 劫持 */
  await page.evaluate(async t => {
    await fetch("/api/preferences", { method: "POST", headers: { "Content-Type": "application/json", "X-Alongside-Token": t }, body: JSON.stringify({ review: false }) });
  }, token);
  await page.waitForTimeout(400);
  await page.waitForTimeout(200);
  const before2 = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === "image").length);
  const imgRes2 = await page.evaluate(async () => {
    const r = await window.executeToolCall({ function: { name: "insert_image", arguments: JSON.stringify({ anchor_text: "开头段", prompt: "直接模式图" }) } }, {});
    return { ok: r.ok, error: r.error };
  }).catch(e => ({ err: String(e).slice(0, 160) }));
  const after2 = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === "image").length);
  check("直接模式 insert_image 不受影响（新图落位）", imgRes2.ok !== false && after2 === before2 + 1, JSON.stringify(imgRes2).slice(0,120)+" before="+before2+" after="+after2);

  console.log("\n结果: " + pass + " 通过, " + fail + " 失败");
  cleanup();
  await browser.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("FATAL", e); process.exit(2); });
}},

/* ═══ image-paste ═════════════════════════════════════════════════ */
"image-paste": { origin: "regression-image-paste.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：桌面/网页复制的图片粘贴进笔记（2026-10-02 用户报告：文字能粘贴，图片不行）
 * 根因：编辑器未配置 uploadFile——BN 的 handleFileInsertion 在 editor.uploadFile
 * 缺失时静默 return（仅 console.warn），粘贴图片永远无反应。
 * 修复：island.jsx 配 uploadFile（File → dataUrl → POST /api/upload_image →
 * /images/... 稳定地址，与 AI 插图同一媒体管道）。
 * 断言：
 *   1. 粘贴 PNG File → image 块出现，props.url 落在 /images/ 下，磁盘有对应文件
 *   2. 再次粘贴同名图片 → 块数 +1（不合并不覆盖，各自独立文件）
 *   3. 上传失败（服务端 500）→ BN 预插的无 URL 占位块被清理（块数不残留），
 *      且发出 alongside-toast 事件（宿主 showToast 桥接）
 *   4. 刷新页面 → 粘贴的图块仍在（URL 持久，不是内存态）
 */
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process'), { chromium } = require('playwright');
const tb = require('./_tb.js');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
/* 8x8 红 PNG：小图即可，粘贴路径不看渲染只看块与文件 */
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGP8z8Dwn4GBgYGJAQwAAGv9AwfknYvfAAAAAElFTkSuQmCC';
let pass = 0, fail = 0; const check = (n, ok, d) => { ok ? pass++ : fail++; console.log('  ' + (ok ? '✓' : '✗') + ' ' + n + (d ? '  —— ' + d : '')); };
(async () => {
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-imgpaste-' });



  token='img-paste-test';
  token='img-paste-test';
  bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
  base=bridge.base; child=bridge.child; port=bridge.port;
  process.once('exit', () => { try { child.kill('SIGKILL'); } catch {} });
  for (let i = 0; i < 100; i++) { if (await fetch('http://127.0.0.1:' + port + '/').then(r => r.ok).catch(() => false)) break; await new Promise(r => setTimeout(r, 100)); }

  const browser = await harness.launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 150)));
  await tb(page, token);
  await page.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'commit' });
  await page.waitForFunction(() => !!(window.__alongsideBN && window.__alongsideBN.ready() && window.pmView), null, { timeout: 20000 });
  await page.waitForTimeout(400);

  const imagesDir = () => fs.readdirSync(path.join(tmp, 'images')).filter(n => n.startsWith('img-'));
  const imgCount = () => page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === 'image').length);

  async function pastePNG(name) {
    return page.evaluate(async ({ b64, name }) => {
      const bin = atob(b64), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], name, { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const pm = document.querySelector('#pmHost .ProseMirror');
      pm.focus();
      pm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      const expect = window.__alongsideBN.getDocument().filter(b => b.type === 'image' && b.props.url).length + 1;   /* OCR#12：同步到「本次粘贴之后」的预期块数，any-match 早退会让旧块冒充新粘贴 */
      for (let i = 0; i < 60; i++) {
        await new Promise(r => setTimeout(r, 250));
        const blocks = window.__alongsideBN.getDocument().filter(b => b.type === 'image' && b.props.url && String(b.props.url).startsWith('/images/'));
        if (blocks.length >= expect) return blocks.map(b => ({ url: b.props.url, name: b.props.name }));
      }
      return window.__alongsideBN.getDocument().filter(b => b.type === 'image').map(b => ({ url: b.props.url, name: b.props.name }));
    }, { b64: PNG_B64, name });
  }

  /* 1. 粘贴 → 块出现 + /images/ URL + 磁盘文件 */
  const r1 = await pastePNG('shot.png');
  check('粘贴 PNG 产生 image 块', r1.length >= 1);
  const u1 = r1[r1.length - 1];
  check('URL 落在 /images/ 稳定媒体管道', !!u1 && /^\/images\/img-[0-9a-f-]+\.png$/.test(u1.url || ''), u1 ? u1.url : 'no-image-block');   /* OCR#11：上传链路坏时不 TypeError，余下检查照常跑 */
  const onDisk1 = imagesDir();
  check('图片真实落盘 IMG_DIR', onDisk1.length >= 1, onDisk1.join(','));
  const blockCount1 = await imgCount();
  check('文档块数 = 1', blockCount1 === 1, String(blockCount1));

  /* 2. 再粘贴一次 → 独立文件独立块 */
  await pastePNG('shot.png');
  const blockCount2 = await imgCount();
  check('重复粘贴为独立块（块数 2）', blockCount2 === 2, String(blockCount2));
  check('重复粘贴落盘两份文件', imagesDir().length === 2, imagesDir().length + ' files');

  /* 3. 上传失败路径：拦截 /api/upload_image 返回 500 → 占位块被清理 + toast 事件 */
  await page.evaluate(() => {
    window.__toastLog = [];
    window.addEventListener('alongside-toast', e => window.__toastLog.push(String(e.detail)));
  });
  await page.route('**/api/upload_image', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '模拟上传失败' }) }));
  await pastePNG('broken.png');
  await page.waitForTimeout(1200);
  const blockCount3 = await imgCount();
  const noUrlResidue = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === 'image' && !b.props.url).length);
  check('上传失败不残留无 URL 占位块', noUrlResidue === 0 && blockCount3 === 2, 'blocks=' + blockCount3 + ' residue=' + noUrlResidue);
  const toasts = await page.evaluate(() => window.__toastLog);
  check('失败经 alongside-toast 提示宿主', toasts.length >= 1 && String(toasts[0]).includes('粘贴失败'), JSON.stringify(toasts).slice(0, 80));
  await page.unroute('**/api/upload_image');

  /* 4. 刷新持久化：显式触发落库并等同步完成（DB 自动保存防抖 5s，不靠猜时间） */
  await page.evaluate(() => { document.querySelector('#saveRetry').click(); });
  /* 等保存 POST 真正 200（synced 相位在首存分支不可靠），再刷新 */
  await page.waitForResponse(r => /\/api\/notes/.test(r.url()) && r.request().method() === 'POST' && r.status() === 200, { timeout: 10000 });
  await page.reload({ waitUntil: 'commit' });
  await page.waitForFunction(() => !!(window.__alongsideBN && window.__alongsideBN.ready() && window.pmView), null, { timeout: 20000 });
  await page.waitForTimeout(600);
  const blockCount4 = await imgCount();
  check('刷新后粘贴的图块仍在（持久化）', blockCount4 === 2, String(blockCount4));

  await browser.close();
  try { child.kill('SIGKILL'); } catch {}
  try { fs.rmSync(tmp,{recursive:true,force:true}); } catch {}   /* OCR#13：清理临时工作区 */
  console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
}},

/* ═══ file-paste ══════════════════════════════════════════════════ */
"file-paste": { origin: "regression-file-paste.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：任意文件粘贴/拖放为附件块（2026-10-02 A+B 方案之 A）
 * 背景：uploadFile 接通后 BN 对非媒体文件自动落通用 file 块；服务端
 * saveDataUrlImage 的 MIME 白名单扩展到 xlsx/docx/pdf/zip/csv 等；
 * file- 前缀附件 GET /images 时强制 octet-stream + attachment（防本源渲染 XSS）。
 * 断言：
 *   1. 粘贴 xlsx File → file 块，URL 为 /images/file-*.xlsx，磁盘存在
 *   2. 下载该附件 → 200 + application/octet-stream + Content-Disposition: attachment
 *   3. 粘贴 text/html File（安全面）→ 服务端拒绝 → 占位块清理 + toast 提示
 *   4. 刷新后附件块仍在
 */
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process'), { chromium } = require('playwright');
const tb = require('./_tb.js');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
/* 最小 xlsx 字节流：PK zip 头 + 占位内容（MIME 由 File.type 决定，字节仅用于落盘） */
const XLSX_BYTES = btoa('PK\x03\x04minimal-xlsx-payload');
const HTML_BYTES = btoa('<html><body>evil</body></html>');
let pass = 0, fail = 0; const check = (n, ok, d) => { ok ? pass++ : fail++; console.log('  ' + (ok ? '✓' : '✗') + ' ' + n + (d ? '  —— ' + d : '')); };
(async () => {
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-filepaste-' });

  token='file-paste-test';
  bridge=await harness.startBridge({ cwd:tmp, token:'file-paste-test', stdio:'ignore' });
  base=bridge.base; child=bridge.child; port=bridge.port;
  process.once('exit', () => { try { child.kill('SIGKILL'); } catch {} });
  for (let i = 0; i < 100; i++) { if (await fetch('http://127.0.0.1:' + port + '/').then(r => r.ok).catch(() => false)) break; await new Promise(r => setTimeout(r, 100)); }

  const browser = await harness.launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 150)));
  await tb(page, token);
  await page.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'commit' });
  await page.waitForFunction(() => !!(window.__alongsideBN && window.__alongsideBN.ready() && window.pmView), null, { timeout: 20000 });
  await page.waitForTimeout(400);

  async function pasteFile(name, mime, b64) {
    return page.evaluate(async ({ name, mime, b64 }) => {
      const bin = atob(b64), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], name, { type: mime }));
      const pm = document.querySelector('#pmHost .ProseMirror');
      pm.focus();
      pm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      for (let i = 0; i < 60; i++) {
        await new Promise(r => setTimeout(r, 250));
        const hits = window.__alongsideBN.getDocument().filter(b => b.props && b.props.url && String(b.props.url).startsWith('/images/'));
        if (hits.length) return { done: true, blocks: hits.map(b => ({ type: b.type, url: b.props.url, name: b.props.name })) };
      }
      return { done: false, blocks: window.__alongsideBN.getDocument().map(b => ({ type: b.type, url: b.props && b.props.url })) };
    }, { name, mime, b64 });
  }

  /* 1. xlsx → file 附件块 + 落盘 */
  await page.evaluate(() => { window.__toastLog = []; window.addEventListener('alongside-toast', e => window.__toastLog.push(String(e.detail))); });
  const r1 = await pasteFile('季度报表.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', XLSX_BYTES);
  check('xlsx 粘贴产生 file 附件块', r1.done && r1.blocks.some(b => b.type === 'file'), JSON.stringify(r1.blocks).slice(0, 100));
  const att = r1.blocks.find(b => /^\/images\/file-[0-9a-f-]+\.xlsx$/.test(b.url || ''));
  check('URL 为 /images/file-*.xlsx', !!att, att && att.url);   /* OCR#9：att 缺失时后续检查用可选链，不 TypeErro 中断整套 */
  const onDisk = att ? fs.existsSync(path.join(tmp, 'images', att.url.split('/').pop())) : false;
  check('附件真实落盘 IMG_DIR', onDisk, att ? att.url.split('/').pop() : 'no-att');

  /* 2. 下载响应：octet-stream + attachment（防本源渲染） */
  const head = await page.evaluate(async (u) => {
    const r = await fetch(u);
    return { status: r.status, type: r.headers.get('content-type'), disp: r.headers.get('content-disposition') };
  }, att.url);
  check('附件响应 200 + octet-stream + attachment', head.status === 200 && head.type === 'application/octet-stream' && String(head.disp).startsWith('attachment'), JSON.stringify(head));

  /* 3. text/html 文件 → 服务端拒绝 + 占位清理 + toast */
  const fileBlocksBefore = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === 'file').length);
  await pasteFile('evil.html', 'text/html', HTML_BYTES);
  await page.waitForTimeout(1500);
  const fileBlocksAfter = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === 'file').length);
  const toasts = await page.evaluate(() => window.__toastLog);
  check('text/html 文件被拒收（附件块不增加）', fileBlocksAfter === fileBlocksBefore, fileBlocksBefore + '→' + fileBlocksAfter);
  check('拒收经 toast 提示', toasts.length >= 1 && String(toasts[0]).includes('附件粘贴失败'), JSON.stringify(toasts).slice(0, 80));

  /* 4. 刷新持久化：显式触发落库并等同步完成（DB 自动保存防抖 5s，不靠猜时间） */
  await page.evaluate(() => { document.querySelector('#saveRetry').click(); });
  /* 等保存 POST 真正 200（synced 相位在首存分支不可靠），再刷新 */
  await page.waitForResponse(r => /\/api\/notes/.test(r.url()) && r.request().method() === 'POST' && r.status() === 200, { timeout: 10000 });
  await page.reload({ waitUntil: 'commit' });
  await page.waitForFunction(() => !!(window.__alongsideBN && window.__alongsideBN.ready() && window.pmView), null, { timeout: 20000 });
  await page.waitForTimeout(600);
  const persisted = await page.evaluate(() => window.__alongsideBN.getDocument().some(b => b.type === 'file' && String(b.props.url).startsWith('/images/file-')));
  check('刷新后附件块仍在', persisted);

  await browser.close();
  try { child.kill('SIGKILL'); } catch {}
  try { fs.rmSync(tmp,{recursive:true,force:true}); } catch {}   /* OCR#10：不再泄漏整份 vendor/bn-assets 临时副本 */
  console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
}},

/* ═══ table-paste ═════════════════════════════════════════════════ */
"table-paste": { origin: "regression-table-paste.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：Excel/网页表格粘贴转 BN 表格块（2026-10-02 用户问：能否识别 Excel）
 * 背景：BN 0.54 的 HTML→块转换器无法把外部 <table> 转成表格块（静默丢弃），
 * TSV 只落纯文本。island.jsx 在 document 捕获阶段加粘贴预处理：
 * HTML 表格 / 规整 TSV / Markdown 表格 → 真表格块。
 * 断言：
 *   1. TSV（规整）→ table 块，行列与单元格文本正确
 *   2. Excel 风格 HTML 表格（含包装标签、th、colspan）→ table 块，colspan 补空列
 *   3. Markdown 表格 → table 块
 *   4. 无制表符纯文本 → 不转换（保持原行为）
 *   5. 不规整 TSV（各行列数不一）→ 不转换
 *   6. 光标在表格单元格内粘贴 → 不新建表格（不劫持）
 *   7. 光标在代码块内粘贴 → 不转换
 *   8. 空段落上粘贴 → 替换空段（不残留空块）
 */
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process'), { chromium } = require('playwright');
const tb = require('./_tb.js');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
let pass = 0, fail = 0; const check = (n, ok, d) => { ok ? pass++ : fail++; console.log('  ' + (ok ? '✓' : '✗') + ' ' + n + (d ? '  —— ' + d : '')); };
(async () => {
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-tblpaste-' });
  token='tbl-paste-test';
  bridge=await harness.startBridge({ cwd:tmp, token:'tbl-paste-test', stdio:'ignore' });
  base=bridge.base; child=bridge.child; port=bridge.port;
  process.once('exit', () => { try { child.kill('SIGKILL'); } catch {} });
  for (let i = 0; i < 100; i++) { if (await fetch('http://127.0.0.1:' + port + '/').then(r => r.ok).catch(() => false)) break; await new Promise(r => setTimeout(r, 100)); }

  const browser = await harness.launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 150)));
  await tb(page, token);
  await page.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'commit' });
  await page.waitForFunction(() => !!(window.__alongsideBN && window.__alongsideBN.ready() && window.pmView), null, { timeout: 20000 });
  await page.waitForTimeout(400);

  const tables = () => page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === 'table').map(t => t.content.rows.map(r => r.cells.map(c => Array.isArray(c) ? c.map(x => x.text || '').join('') : (c.content || []).map(x => x.text || '').join('')))));
  /* 把 PM 光标移到文档末块文本末尾（岛契约无 setTextCursorPosition，走 PM selection） */
  const toDocEnd = () => page.evaluate(() => {
    const v = window.pmView, TS = v.state.selection.constructor;
    v.dispatch(v.state.tr.setSelection(TS.near(v.state.doc.resolve(v.state.doc.content.size), -1)));
    v.focus();
    return 'ok';
  });
  /* 文档末尾追加锚点段（含/不含文本）并把光标放进去 */
  const addAnchor = (text) => page.evaluate((t) => {
    const d = window.__alongsideBN.getDocument();
    window.__alongsideBN.insertBlocks(t ? [{ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }] }] : [{ type: 'paragraph' }], d[d.length - 1], 'after');
    const v = window.pmView, TS = v.state.selection.constructor;
    v.dispatch(v.state.tr.setSelection(TS.near(v.state.doc.resolve(v.state.doc.content.size), -1)));
    v.focus();
    return 'ok';
  }, text);
  async function pasteTypes(types, opts = {}) {
    return page.evaluate(({ types, opts }) => {
      const dt = new DataTransfer();
      for (const [t, v] of types) dt.setData(t, v);
      const pm = document.querySelector('#pmHost .ProseMirror');
      if (opts && opts.clickTd) {
        const td = document.querySelector('#pmHost .ProseMirror table td, #pmHost .ProseMirror table th');
        if (!td) return 'no-td';
        const r = td.getBoundingClientRect();
        pm.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: r.x + 5, clientY: r.y + 5 }));
        pm.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: r.x + 5, clientY: r.y + 5 }));
      } else {
        pm.focus();
      }
      pm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return 'dispatched';
    }, { types, opts });
  }

  /* 1. TSV → 表格 */
  await pasteTypes([['text/html', '<meta charset="utf-8">'], ['text/plain', '月份\t销量\n1月\t1520\n2月\t1834']]);
  await page.waitForTimeout(700);
  let t = await tables();
  check('TSV 粘贴产生 table 块', t.length === 1 && t[0].length === 3 && t[0][0].length === 2, JSON.stringify(t).slice(0, 90));
  check('单元格文本正确', t.length === 1 && t[0][1][0] === '1月' && t[0][2][1] === '1834', t.length === 1 ? JSON.stringify(t[0][2]) : '');

  /* 2. Excel 风格 HTML 表格（包装标签 + th + colspan） */
  await addAnchor('html锚点');
  await pasteTypes([['text/html', '<html><body><!--StartFragment--><table><tr><th>姓名</th><th>分数</th></tr><tr><td colspan="2">合计</td></tr></table><!--EndFragment--></body></html>']]);
  await page.waitForTimeout(700);
  t = await tables();
  check('HTML 表格粘贴产生第二个 table 块', t.length === 2, 'count=' + t.length);
  check('th 表头与 colspan 补齐正确', t.length === 2 && t[1][0][0] === '姓名' && t[1][1].length === 2 && t[1][1][1] === '', JSON.stringify(t[1]).slice(0, 80));

  /* 3. Markdown 表格 */
  await addAnchor('md锚点');
  await pasteTypes([['text/plain', '| 城市 | 人口 |\n| --- | --- |\n| 上海 | 2487万 |']]);
  await page.waitForTimeout(700);
  t = await tables();
  check('Markdown 表格粘贴产生第三个 table 块', t.length === 3 && t[2][1][0] === '上海', t.length === 3 ? JSON.stringify(t[2]).slice(0, 60) : 'count=' + t.length);

  /* 4. 无制表符纯文本 → 不转换 */
  await toDocEnd();
  await pasteTypes([['text/plain', '这是一段普通文字没有制表符']]);
  await page.waitForTimeout(500);
  check('普通文本不转表格', (await tables()).length === 3);

  /* 5. 不规整 TSV → 不转换 */
  await toDocEnd();
  await pasteTypes([['text/plain', 'a\tb\nc']]);
  await page.waitForTimeout(500);
  check('不规整 TSV 不转表格', (await tables()).length === 3);

  /* 6. 表格单元格内粘贴 → 不新建表格 */
  const inTd = await pasteTypes([['text/plain', 'x\ty']], { clickTd: true });
  check('表格单元格前置条件成立（找到 td 并派发粘贴）', inTd !== 'no-td', String(inTd));   /* OCR#14：前置失败时原断言空转通过，真回归被掩盖 */
  await page.waitForTimeout(600);
  const t6 = await tables();
  check('表格内粘贴不新建表格', inTd !== 'no-td' && t6.length === 3, 'count=' + t6.length);

  /* 7. 代码块内粘贴 → 不转换 */
  await page.evaluate(() => {
    const d = window.__alongsideBN.getDocument();
    window.__alongsideBN.insertBlocks([{ type: 'codeBlock', props: { language: 'text' }, content: [{ type: 'text', text: '', styles: {} }] }], d[d.length - 1], 'after');
    const v = window.pmView, TS = v.state.selection.constructor;
    v.dispatch(v.state.tr.setSelection(TS.near(v.state.doc.resolve(v.state.doc.content.size), -1)));
    v.focus();
    return 'ok';
  });
  await pasteTypes([['text/plain', 'code\there']]);
  await page.waitForTimeout(500);
  const codeBlocks = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === 'codeBlock').map(b => b.content.map(c => c.text).join('')));
  check('代码块内粘贴保持原样（不转表格）', (await tables()).length === 3 && codeBlocks.some(x => x.includes('code\there')), JSON.stringify(codeBlocks).slice(0, 60));

  /* 8. 空段落上粘贴 → 替换空段 */
  const blockCountBefore = await page.evaluate(() => window.__alongsideBN.getDocument().length);
  await addAnchor('');
  await pasteTypes([['text/plain', 'K1\tV1']]);
  await page.waitForTimeout(600);
  const t8 = await tables();
  const blockCountAfter = await page.evaluate(() => window.__alongsideBN.getDocument().length);
  check('空段上粘贴替换空段（不残留）', t8.length === 4 && blockCountAfter === blockCountBefore + 1, 'blocks ' + blockCountBefore + '→' + blockCountAfter);

  await browser.close();
  try { child.kill('SIGKILL'); } catch {}
  try { fs.rmSync(tmp,{recursive:true,force:true}); } catch {}   /* OCR#15：清理临时工作区 */
  console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
}},

/* ═══ media-menu ══════════════════════════════════════════════════ */
"media-menu": { origin: "regression-media-menu.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：媒体块右键操作菜单（2026-10-01 用户报告无法对图片做任何操作）
 * 根因：右键菜单入口 pmCaptureLinkSelection 只认文本块——媒体块上返回
 * null 且不 preventDefault，浏览器原生菜单也不接管；BN side menu（拖拽
 * 句柄）未挂载。修复：pmCaptureMediaAt 探测媒体块 → mediaMenu 提供块操作。
 * 断言：右键图片出现 5 项块菜单；上移/剪切动作真实生效（块位置/删除）。
 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright');
const tb=require('./_tb.js');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
/* 200x140 纯色 PNG：1x1 测试图渲染高度不足，右键坐标会落到块外（伪失败） */
const PNG='data:image/png;base64,'+fs.readFileSync(path.join(__dirname,'_media-menu-img.b64'),'utf8').trim();
let pass=0,fail=0;const check=(n,ok,d)=>{ok?pass++:fail++;console.log('  '+(ok?'✓':'✗')+' '+n+(d?'  —— '+d:''));};
(async()=>{
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-mmenu-' });



  token='media-menu-test';
  token='media-menu-test';
  bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
  base=bridge.base; child=bridge.child; port=bridge.port;
  process.once('exit',()=>{try{child.kill('SIGKILL');}catch{}});
  for(let i=0;i<100;i++){if(await fetch('http://127.0.0.1:'+port+'/').then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  const browser=await harness.launchBrowser();
  const page=await browser.newPage({viewport:{width:1400,height:950}});
  page.on('pageerror',e=>console.log('[pageerror]',String(e).slice(0,150)));
  await tb(page,token);
  await page.goto('http://127.0.0.1:'+port+'/',{waitUntil:'commit'});
  await page.waitForFunction(()=>!!(window.__alongsideBN&&window.__alongsideBN.ready()&&window.pmView),null,{timeout:20000});
  await page.waitForTimeout(500);
  await page.evaluate(png=>{
    const doc=window.__alongsideBN.getDocument();
    window.__alongsideBN.insertBlocks([{type:'image',props:{url:png,caption:''}}],doc[doc.length-1],'after');
  },PNG);
  await page.waitForTimeout(600);
  const imgBox=await page.locator('#pmHost img').first().boundingBox();
  const yIn=Math.max(4,Math.min(10,imgBox.height/2));
  /* 1) 右键图片 → 5 项媒体块菜单 */
  await page.mouse.click(imgBox.x+imgBox.width/2,imgBox.y+yIn,{button:'right'});
  await page.waitForTimeout(400);
  const items=await page.evaluate(()=>[...document.querySelectorAll('.page-link-context button')].map(b=>b.textContent));
  check('右键图片出现媒体块菜单（6 项：来路+5 动作）',items.length===6&&items.some(x=>x.includes('查看这段的来路'))&&items.some(x=>x.includes('复制 图片'))&&items.some(x=>x.includes('上移'))&&items.some(x=>x.includes('删除')),JSON.stringify(items));
  /* 2) 上移：块位置前移 */
  await page.evaluate(()=>{const bs=[...document.querySelectorAll('.page-link-context button')];bs.find(b=>b.textContent.includes('上移'))?.click();});
  await page.waitForTimeout(500);
  const idx=await page.evaluate(()=>window.__alongsideBN.getDocument().findIndex(b=>b.type==='image'));
  /* OCR#16 修复后的正确契约：i===1 的块上移到 idx 0（旧断言 idx===1 固化了「原地不动」缺陷） */
  check('上移后图片块位置前移',idx===0,'idx='+idx);
  /* 3) 剪切：块删除 + 剪贴板含 markdown */
  const box2=await page.locator('#pmHost img').first().boundingBox();
  await page.mouse.click(box2.x+box2.width/2,box2.y+Math.max(4,Math.min(10,box2.height/2)),{button:'right'});
  await page.waitForTimeout(300);
  await page.evaluate(()=>{const bs=[...document.querySelectorAll('.page-link-context button')];bs.find(b=>b.textContent.includes('剪切'))?.click();});
  await page.waitForTimeout(600);
  const cnt=await page.evaluate(()=>window.__alongsideBN.getDocument().filter(b=>b.type==='image').length);
  let clip='';
  try{await page.context().grantPermissions(['clipboard-read','clipboard-write']);clip=await page.evaluate(()=>navigator.clipboard.readText());}catch(e){clip='(读取失败)';}
  check('剪切后图片块已删除',cnt===0,'count='+cnt);
  check('剪贴板写入图片 markdown',clip.startsWith('![]('),String(clip).slice(0,40));
  /* 4) BN side menu（拖拽句柄）挂载：悬停块左侧应出现 */
  const box3=await page.evaluate(png=>{
    const doc=window.__alongsideBN.getDocument();
    window.__alongsideBN.insertBlocks([{type:'image',props:{url:png,caption:''}}],doc[doc.length-1],'after');
    return true;
  },PNG).catch(()=>null);
  if(box3!==null){
    await page.waitForTimeout(400);
    const box4=await page.locator('#pmHost img').last().boundingBox();
    if(!box4){ check('§4 悬停目标图存在',false,'boundingBox() 为 null——图片未挂载'); }
    else await page.mouse.move(box4.x-14,box4.y+Math.max(4,Math.min(10,box4.height/2)));
    await page.waitForTimeout(500);
    const side=await page.evaluate(()=>({
      handle:!!document.querySelector('.bn-side-menu [data-testid],.bn-side-menu > div')||!!document.querySelector('.bn-side-menu'),
      dragHandle:!!document.querySelector('[data-block-type-drag-handle],.bn-drag-handle'),
    }));
    check('悬停块左侧出现 BN side menu（拖拽句柄载体）',side.handle||side.dragHandle,JSON.stringify(side));
  }
  /* 5) 桌面协议：__alongsideMediaMenu capture/run 冒烟（Electron 原生菜单的页面侧半边） */
  {
    const proto=await page.evaluate(()=>{
      const doc=window.__alongsideBN.getDocument();
      const img=doc.find(b=>b.type==='image');
      if(!img)return {skip:true};
      const box=document.querySelector('#pmHost img').getBoundingClientRect();
      const token=window.__alongsideMediaMenu.capture(box.x+box.width/2,box.y+Math.max(4,Math.min(10,box.height/2)));
      return {skip:false,tokenOk:/^[a-f0-9]{32}$/.test(token||''),before:doc.filter(b=>b.type==='image').length};
    });
    if(proto.skip)check('桌面协议：工作区有图',false);
    else{
      await page.evaluate(t=>window.__alongsideMediaMenu.run(t,'copy'),proto.token);   /* OCR#7：删掉恒假的 tokenOk 三元——两支都取 proto.token */
      const clip=await page.evaluate(()=>navigator.clipboard.readText().catch(()=>''));
      /* OCR#6：cut 必须走真实产品路径 __alongsideMediaMenu.run(token,'cut')——
         此前由测试自己 deleteBlock 冒充，断言验证的是测试本身 */
      const token2=await page.evaluate(()=>{const b=document.querySelector('#pmHost img').getBoundingClientRect();return window.__alongsideMediaMenu.capture(b.x+b.width/2,b.y+Math.max(4,Math.min(10,b.height/2)));});
      await page.evaluate(t=>window.__alongsideMediaMenu.run(t,'cut'),token2);   /* run 为一次性令牌（与 runMenu 同口径）：每次动作前重新 capture */
      await page.waitForTimeout(300);
      const after=await page.evaluate(()=>window.__alongsideBN.getDocument().filter(b=>b.type==='image').length);
      check('桌面协议 capture 出令牌',proto.tokenOk);
      check('桌面协议 copy→剪贴板 markdown',clip.startsWith('![]('),String(clip).slice(0,30));
      check('桌面协议 cut→块删除（真实产品路径，'+proto.before+'→'+after+'）',after===proto.before-1);
    }
  }
  console.log('\n结果: '+pass+' 通过, '+fail+' 失败');
  try{child.kill('SIGKILL');}catch{}
  await browser.close();fs.rmSync(tmp,{recursive:true,force:true});
  process.exit(fail?1:0);
})().catch(e=>{console.error('FATAL',e);process.exit(2);});
}},

/* ═══ ocr ═════════════════════════════════════════════════════════ */
"ocr": { origin: "ocr-browser.js", run: (require, __dirname, __filename) => {
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
(async()=>{
  const browser = await require('./_harness').launchBrowser();
  try{
    const page = await browser.newPage({viewport:{width:1200,height:800}});
    const css = ['src/host/styles.css','src/host/references.css'].map(f=>fs.readFileSync(path.join(root,f),'utf8')).join('\n');
    await page.setContent('<style>'+css+'</style><body data-theme="night" style="--toolbar-height:50px"><div id="pmHost">打印内容 <a href="#internal">内链</a><a href="https://example.com">外链</a></div><aside class="reference-reader dragged" style="left:1700px;top:1200px"><header class="reader-head">关闭</header></aside><div id="readerLightbox"><img alt=""></div></body>');
    await page.setViewportSize({width:600,height:800});
    const rect = await page.locator('.reference-reader').boundingBox();
    assert.equal(rect.x,0); assert.equal(rect.y,50);
    const light = await page.locator('#readerLightbox').boundingBox();
    assert.deepEqual(light,{x:0,y:0,width:600,height:800});
    const html=fs.readFileSync(path.join(root,'alongside-notes.html'),'utf8');
    await page.setContent(html);
    assert.equal(await page.locator('#readerLightbox').evaluate(el=>el.parentElement.tagName),'BODY');
    await page.setContent('<style>'+css+'</style><body data-theme="night"><div id="pmHost">打印内容 <a href="#internal">内链</a><a href="https://example.com">外链</a></div></body>');
    await page.emulateMedia({media:'print'});
    const print = await page.evaluate(()=>({ink:getComputedStyle(document.body).getPropertyValue('--ink').trim(), internal:getComputedStyle(document.querySelector('[href="#internal"]'),'::after').content,external:getComputedStyle(document.querySelector('[href^="https"]'),'::after').content}));
    assert.equal(print.ink,'#1c1917'); assert.equal(print.internal,'none'); assert.match(print.external,/https/);
    const src = fs.readFileSync(path.join(root,'src/bn/docx-export.js'),'utf8');
    const fn = src.slice(src.indexOf('async function svgToPngDataUrl('),src.indexOf('\n/* 自定义块 mapping'));
    await page.addScriptTag({content:fn+';window.convertSVG=svgToPngDataUrl;'});
    const out = await page.evaluate(async()=>{
      window.__xss = 0;
      const png = await convertSVG('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 60"><rect width="80" height="60" fill="red"/><foreignObject width="1" height="1"><img xmlns="http://www.w3.org/1999/xhtml" src="bad" onerror="window.__xss=1"/></foreignObject></svg>');
      let rejected=false;try{await convertSVG('<svg><broken>');}catch{rejected=true;}
      return {width:png.width,height:png.height,png:png.dataUrl.startsWith('data:image/png'),xss:window.__xss,rejected};
    });
    assert.deepEqual(out,{width:80,height:60,png:true,xss:0,rejected:true});
    console.log('PASS: mobile inline position, viewport lightbox, body-level markup, night print, inert SVG PNG conversion');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},
});
