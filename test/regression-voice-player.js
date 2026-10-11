'use strict';
/* 回归：命令工具（mmx 等 TTS CLI）生成的合成语音在对话中可播放。
   链路：命令在工作区（cwd=workspace）写音频文件 → 运行完成时 diff 登记 audio 清单 →
   view/历史携带 → 对话工具活动区与执行记录渲染播放行 → 字节经
   /api/skills/command-audio?token= 鉴权下发 → 浏览器 <audio> 解码播放。
   用一个“假 mmx”（node 生成器脚本写出真 WAV）走全链路。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
/* 最小合法 WAV：8kHz 单声道 16bit，0.5 秒方波，保证浏览器能解出时长 */
function makeWav(){
  const rate=8000,sec=0.5,n=Math.floor(rate*sec),data=Buffer.alloc(n*2);
  for(let i=0;i<n;i++)data.writeInt16LE(Math.floor(1200*Math.sign(Math.sin(2*Math.PI*440*i/rate))),i*2);
  const h=Buffer.alloc(44);
  h.write('RIFF',0);h.writeUInt32LE(36+data.length,4);h.write('WAVE',8);h.write('fmt ',12);
  h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(rate,24);
  h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);
  h.write('data',36);h.writeUInt32LE(data.length,40);
  return Buffer.concat([h,data]);
}
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-voice-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const gen=path.join(tmp,'fake-mmx-gen.js');
  fs.writeFileSync(gen,'\"use strict\";\n/* 假 mmx：把内置 WAV 写进当前目录 */\nconst fs=require("fs");const b=Buffer.from(process.argv[2],"base64");fs.writeFileSync("voice-test.wav",b);console.log("语音已生成 voice-test.wav");\n');
  const wavB64=makeWav().toString('base64');
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='voice-fixture';
  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await tb.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    let reqCount=0,runId=null;const toolResults=[];
    await page.route('**/model/chat/completions',async route=>{
      reqCount++;
      const b=route.request().postDataJSON();
      for(const m of b.messages)if(m.role==='tool'&&m.content!=null){const c=String(m.content);if(!toolResults.includes(c))toolResults.push(c);}
      const last=toolResults.length?toolResults[toolResults.length-1]:'';
      try{const parsed=JSON.parse(last);if(parsed.id)runId=parsed.id;}catch{}
      const steps=[
        ['list_command_tools',{}],
        ['run_command_tool',{tool_id:'mmx',args:[gen,wavB64]}],
        ['command_status',{id:runId||'none',wait_ms:5000}],
      ];
      const step=steps[reqCount-1]||null;
      const delta=step?{tool_calls:[{index:0,id:'vc-'+reqCount,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}:{content:'语音已经生成好了，你可以直接点播放听。'};
      if(b.stream)await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta,finish_reason:step?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});
      else await route.fulfill({json:{choices:[{message:{role:'assistant',...delta},finish_reason:step?'tool_calls':'stop'}]}});
    });
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await savePreference('review',false);await setEditorHTML('<h1>语音测试</h1><p>正文。</p>');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid);
    /* 注册假 mmx 命令工具（policy:auto 立即执行） */
    const saved=await api('skills/commands',{note_uid:uid,tools:[{id:'mmx',name:'mmx 语音合成',program:process.execPath,description:'生成语音',runtime:'native',policy:'auto',shell_env:false}],expected_version:0});
    assert.equal(saved.ok,true,'命令工具应保存成功');

    const ask=async text=>{reqCount=0;if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};
    await ask('用 mmx 给我生成一段语音');
    assert.ok(runId,'应拿到运行 id');
    /* A. 工具结果携带音频清单（取最后一条状态视图：run 的 message 文本里也含 command_status 字样，不能按子串找） */
    const statusRes=JSON.parse(toolResults.findLast(r=>{try{const o=JSON.parse(r);return o.id&&o.status&&'stdout' in o&&o.audio!==undefined&&o.command;}catch{return false;}}));
    assert.equal(statusRes.status,'completed','命令应执行完成');
    assert.ok(statusRes.audio?.some(f=>f.name==='voice-test.wav'),'运行结果应登记音频文件');
    assert.match(statusRes.audio_notice||'',/用户可以在对话和执行记录里直接播放/);
    /* B. 对话内出现播放行，点击可播可停 */
    await page.waitForSelector('.voice-list .voice-item');
    assert.match(await page.locator('.voice-item .voice-btn').first().innerText(),/播放/);
    const dur=await page.evaluate(()=>new Promise(res=>{const a=document.querySelector('.voice-item audio');if(a&&a.readyState>=1)res(a.duration);else a?.addEventListener('loadedmetadata',()=>res(a.duration),{once:true});setTimeout(()=>res(NaN),4000);}));
    assert.ok(Number.isFinite(dur)&&dur>0,'浏览器应解出 WAV 时长：'+dur);
    await page.locator('.voice-item .voice-btn').first().click();
    /* Chromium in headless Linux can decode and start a WAV while its audio
       hardware clock remains at zero. Prefer real progress, but accept the
       observable playback state when decoding is ready and the element is
       not paused; desktop/browser runs still exercise currentTime > 0. */
    try{
      await page.waitForFunction(()=>{const a=document.querySelector('.voice-item audio');return a&&(a.ended||a.currentTime>0||(!a.paused&&a.readyState>=2));},null,{timeout:5000});
    }catch(error){
      console.error('Playback diagnostics:',await page.locator('.voice-item').first().evaluate(n=>{const a=n.querySelector('audio');return {button:n.querySelector('.voice-btn')?.innerText,paused:a.paused,ended:a.ended,time:a.currentTime,readyState:a.readyState,networkState:a.networkState,error:a.error?.message,src:a.currentSrc};}));
      throw error;
    }
    if(await page.locator('.voice-item audio').first().evaluate(a=>a.ended)){
      assert.match(await page.locator('.voice-item .voice-btn').first().innerText(),/播放/,'自然结束应恢复播放按钮');
    }else{
      assert.match(await page.locator('.voice-item .voice-btn').first().innerText(),/暂停/,'播放中应显示暂停');
      await page.locator('.voice-item .voice-btn').first().click();
    }
    await page.waitForFunction(()=>{const a=document.querySelector('.voice-item audio');return a&&a.paused;});
    /* C. 字节端点：鉴权 + 正确 content-type + 完整长度；未登记文件 404 */
    const audioUrl=base+'/api/skills/command-audio?'+new URLSearchParams({token,note_uid:uid,id:runId,name:'voice-test.wav'});
    const bin=await fetch(audioUrl);
    assert.equal(bin.status,200);assert.match(bin.headers.get('content-type')||'',/audio\/wav/);
    assert.equal((await bin.arrayBuffer()).byteLength,makeWav().length,'音频字节应完整下发');
    const forbidden=await fetch(base+'/api/skills/command-audio?'+new URLSearchParams({token,note_uid:uid,id:runId,name:'../alongside-bridge.js'}));
    assert.equal(forbidden.status,404,'未登记/越权路径必须拒绝');
    const noToken=await fetch(base+'/api/skills/command-audio?'+new URLSearchParams({note_uid:uid,id:runId,name:'voice-test.wav'}));
    assert.ok(noToken.status===401||noToken.status===403,'缺令牌必须拒绝');
    /* D. 执行记录面板同样有播放行 */
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));
    await page.locator('#commandsTab').click();
    await page.locator('#commandsBody .skill-history>summary').click();
    await page.locator('#commandsBody .run-card').first().locator('summary').click();
    await page.waitForSelector('#commandsBody .voice-item');
    assert.ok(await page.locator('#commandsBody .voice-item').count()>=1,'执行记录应含播放控件');
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 命令工具合成语音——登记、对话内播放/暂停、鉴权字节流、面板控件；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
