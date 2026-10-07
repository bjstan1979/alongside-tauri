'use strict';
/* 真实链路验证（手动运行，不并入 npm 测试链）：agent 调用真实 mmx CLI 生成语音，
   对话框内识别并播放。
   与 docs/regression-voice-player.js 的区别：那条用伪 mmx（node 写死 WAV）验证管道；
   本脚本用用户实际登记的二进制 /home/stan/.npm-global/bin/mmx（npm 全局 mmx-cli），
   走真实云端 TTS（消耗一次真实调用），产物为真实 mp3，浏览器真实解码。
   生产差异说明：桌面版把 mmx 挂在 WSL 运行时（wsl.exe 包装 + 逻辑路径 cwd）；
   本脚本在 WSL 内以 native 运行时直跑同一二进制——cwd=工作区、ALONGSIDE_WORKSPACE、
   产物扫描逻辑完全一致，仅缺 wsl.exe 包装层与 UNC 读取（那两层无法在 WSL 内验证）。
   mmx 不存在时跳过（exit 0），供无依赖环境安全运行。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const MMX='/home/stan/.npm-global/bin/mmx';
(async()=>{
  if(!fs.existsSync(MMX)){console.log('SKIP: 未找到真实 mmx（'+MMX+'），跳过真实链路验证');return;}
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-mmx-real-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='mmx-real-fixture';
  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    let reqCount=0,runId=null;const toolResults=[];
    const mmxArgs=['speech','synthesize','--text','并肩的真实语音链路验证。','--voice','female-yujie-jingpin','--emotion','calm','--language','zh','--out','alongside-voice.mp3'];
    await page.route('**/model/chat/completions',async route=>{
      reqCount++;
      const b=route.request().postDataJSON();
      for(const m of b.messages)if(m.role==='tool'&&m.content!=null){const c=String(m.content);if(!toolResults.includes(c))toolResults.push(c);}
      try{const last=JSON.parse(toolResults[toolResults.length-1]);if(last.id)runId=last.id;}catch{}
      const steps=[
        ['run_command_tool',{tool_id:'mmx',args:mmxArgs}],
      ];
      /* 真实云端 TTS 需要时间：像真实模型一样轮询 command_status（wait_ms 上限 10s）直到完成 */
      let done=false;try{const o=JSON.parse(toolResults[toolResults.length-1]);done=o.status==='completed'||o.status==='failed';}catch{}
      const step=reqCount===1?steps[0]:(done?null:['command_status',{id:runId||'none',wait_ms:10000}]);
      const delta=step?{tool_calls:[{index:0,id:'mx-'+reqCount,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}:{content:'语音已经生成好了，点播放就能听到。'};
      if(b.stream)await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta,finish_reason:step?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});
      else await route.fulfill({json:{choices:[{message:{role:'assistant',...delta},finish_reason:step?'tool_calls':'stop'}]}});
    });
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await savePreference('review',false);await setEditorHTML('<h1>真实 mmx 验证</h1><p>正文。</p>');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid);
    const desc='mmx speech synthesize --text … --voice female-yujie-jingpin --emotion calm --language zh --out <文件名>.mp3';
    const saved=await api('skills/commands',{note_uid:uid,tools:[{id:'mmx',name:'mmx',program:MMX,description:desc,runtime:'native',policy:'auto',shell_env:false}],expected_version:0});
    assert.equal(saved.ok,true,'真实 mmx 工具应保存成功');
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    await page.locator('#bInput').fill('用 mmx 给我说一句话');await page.locator('#bSend').click();
    await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value,{timeout:240000});
    assert.ok(runId,'应拿到真实运行 id');
    const statusRes=JSON.parse(toolResults.findLast(r=>{try{const o=JSON.parse(r);return o.id&&o.status&&'stdout' in o&&o.audio!==undefined&&o.command;}catch{return false;}}));
    assert.equal(statusRes.status,'completed','真实 mmx 应执行完成');
    assert.equal(statusRes.exit_code,0,'退出码 0');
    assert.ok(statusRes.audio?.some(f=>f.name==='alongside-voice.mp3'),'真实 mp3 应被登记：'+JSON.stringify(statusRes.audio));
    /* 对话内播放行：真 mp3 浏览器解码 */
    await page.waitForSelector('.voice-list .voice-item');
    const dur=await page.evaluate(()=>new Promise(res=>{const a=document.querySelector('.voice-item audio');if(a&&a.readyState>=1)res(a.duration);else a?.addEventListener('loadedmetadata',()=>res(a.duration),{once:true});setTimeout(()=>res(NaN),8000);}));
    assert.ok(Number.isFinite(dur)&&dur>2,'真实 mp3 应解出时长（>2s）：'+dur);
    await page.locator('.voice-item .voice-btn').first().click();
    await page.waitForFunction(()=>{const a=document.querySelector('.voice-item audio');return a&&!a.paused&&a.currentTime>0;},{timeout:8000});
    assert.match(await page.locator('.voice-item .voice-btn').first().innerText(),/暂停/);
    await page.locator('.voice-item .voice-btn').first().click();
    await page.waitForFunction(()=>{const a=document.querySelector('.voice-item audio');return a&&a.paused;});
    /* 字节流：audio/mpeg + 与磁盘一致 */
    const bin=await fetch(base+'/api/skills/command-audio?'+new URLSearchParams({token,note_uid:uid,id:runId,name:'alongside-voice.mp3'}));
    assert.equal(bin.status,200);assert.match(bin.headers.get('content-type')||'',/audio\/mpeg/);
    const bytes=Buffer.from(await bin.arrayBuffer());
    const onDisk=statusRes.audio.find(f=>f.name==='alongside-voice.mp3').size;
    assert.equal(bytes.length,onDisk,'下发字节应与登记大小一致');
    assert.equal(bytes.slice(0,3).toString('utf8'),'ID3','应为真实 mp3（ID3 头）');
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 真实 mmx 端到端——CLI 执行、mp3 登记识别、对话框播放/暂停、字节流下发（'+onDisk+' 字节，'+dur.toFixed(1)+'s）；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
