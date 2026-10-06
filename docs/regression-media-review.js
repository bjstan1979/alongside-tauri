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
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-media-review-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='media-review-fixture';
  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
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
