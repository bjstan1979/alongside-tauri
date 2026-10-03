'use strict';
/* 回归：本地语音闭环（阶段0：按住说话 + 语音读出回复）——手动 nightly 套件，
   不进 CI（CI 无 850MB ASR 模型、不依赖微软 edge-tts 网络，见 TASK-10 报告 C1）。
   覆盖：
   A. （已拆出）wavToPcm16k 纯函数单元移至 test/voice-pcm.test.js，经 test:unit 接入
      CI；本脚本只保留需真模型/真网络的 B/C 深层组。
   B. 桥端 /api/voice/*：status 模型就绪；stt 真转写管线（输入为正弦波 fixture，
      只断言 200 + 文本字段——qwen3 对无语义音频的输出本就不定）；tts 真 edge-tts
      合成（mp3 魔数 + 词级时间戳；网络不可达时降级为「错误必须是 JSON 且带 error」）；
      无令牌 401；模型缺失目录下 status 完整性标志。
   C. 渲染端：readout 句级队列（半句不成句、补句后播、abort 清队）经真实桥合成播放
      （#orb[data-speaking] 状态）；按住说话全链路（Chromium 假麦克风 → 录音 →
      WAV → /api/voice/stt → 麦克风状态回位）。
   环境依赖：
   - ALONGSIDE_VOICE_MODEL_DIR 指向已含 qwen3-asr-0.6b GGUF 的目录（850MB，不随测试拷贝；
     缺失则以非零码退出并明确 SKIP——静默 return 0 的假绿已在 TASK-33 修掉）。WSL 开发机默认 /tmp/tspike。
   - edge-tts 需可达微软语音服务；不可达时相关断言降级（见 B）。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{execSync}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const voice=require('../alongside-voice.js');

function wavBytes({rate=16000,channels=1,seconds=1.0,freq=440,format=1}={}){
  const n=Math.floor(rate*seconds),data=Buffer.alloc(n*channels*2);
  for(let i=0;i<n;i++)for(let c=0;c<channels;c++)data.writeInt16LE(Math.floor(9000*Math.sin(2*Math.PI*freq*(i+c*7)/rate)),(i*channels+c)*2);
  const h=Buffer.alloc(44);
  h.write('RIFF',0);h.writeUInt32LE(36+data.length,4);h.write('WAVE',8);h.write('fmt ',12);
  h.writeUInt32LE(16,16);h.writeUInt16LE(format,20);h.writeUInt16LE(channels,22);h.writeUInt32LE(rate,24);
  h.writeUInt32LE(rate*channels*2,28);h.writeUInt16LE(channels*2,32);h.writeUInt16LE(16,34);
  h.write('data',36);h.writeUInt32LE(data.length,40);
  return Buffer.concat([h,data]);
}

(async()=>{
  const modelDir=process.env.ALONGSIDE_VOICE_MODEL_DIR||'/tmp/tspike';
  const modelFile=path.join(modelDir,'qwen3-asr-0.6b-q8_0.gguf');
  if(!fs.existsSync(modelFile)||fs.statSync(modelFile).size<500*1024*1024){
    console.log('SKIP：未找到语音模型',modelFile,'（设置 ALONGSIDE_VOICE_MODEL_DIR 或先下载模型）');
    console.log('SKIP：wavToPcm16k 纯单元组已拆至 test/voice-pcm.test.js（test:unit 进 CI），本深层套件未运行');
    process.exitCode=2; /* 非零退出：手动套件未运行必须显性，防止静默假绿（TASK-33） */
    return;
  }
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-voice-'));
  for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)))fs.cpSync(path.join(root,f),path.join(tmp,f));
  for(const d of ['bn-assets','vendor'])if(fs.existsSync(path.join(root,d)))fs.cpSync(path.join(root,d),path.join(tmp,d),{recursive:true});
  /* TASK-33：npm 11 allow-scripts 政策两处配合——
     1) 隔离目录写 package.json 并显式 allowScripts（koffi 的 install 脚本，tarball 自带
        prebuilt 二进制，脚本不跑也能加载，此处为显式批准）；
     2) 剥离 npm_config_allow_scripts：npm run 会把 ~/.npmrc 的 allow-scripts 导出进子进程
        环境，npm 的 resolveAllowScripts 视 env 层为 CLI 策略，在 project-scoped 安装中
        直接 EALLOWSCRIPTS 硬错（退出码 1）——这正是此前 test:voice 必红的根因。 */
  fs.writeFileSync(path.join(tmp,'package.json'),JSON.stringify({name:'alongside-voice-regression',private:true,
    allowScripts:{'koffi':true}}));
  const npmEnv={...process.env};
  for(const k of Object.keys(npmEnv))if(/^npm_config_allow_scripts/i.test(k))delete npmEnv[k];
  execSync('npm i transcribe-cpp edge-tts-universal --no-audit --no-fund',{cwd:tmp,stdio:'pipe',env:npmEnv});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='voice-local-fixture';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{
    env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_VOICE_MODEL_DIR:modelDir},stdio:['ignore','ignore','inherit']});
  let browser;const errors=[];
  const api=async(p,body,opts={})=>{
    const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',
      headers:{'X-Alongside-Token':token,...(body===undefined?{}:{'Content-Type':opts.raw?'audio/wav':'application/json'})},
      body:body===undefined?undefined:(opts.raw?body:JSON.stringify(body))});
    return r;
  };
  try{
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}

    /* B1. status：模型就绪、引擎声明 */
    const st=await (await api('voice/status')).json();
    assert.equal(st.asr.engine,'transcribe.cpp','ASR 引擎应为 transcribe.cpp');
    assert.equal(st.asr.family,'qwen3-asr-0.6b','模型族声明');
    assert.equal(st.asr.model.present,true,'模型应就绪');
    assert.equal(st.asr.loaded,false,'应惰性加载：首次 status 前不加载');
    console.log('B1. voice/status ✓');

    /* B2. STT：正弦波 fixture 走真转写（内容不校验，管线与鉴权校验） */
    const sttRes=await api('voice/stt',wavBytes({seconds:1.2,freq:220}),{raw:true});
    assert.equal(sttRes.status,200,'stt 应 200');
    const sttj=await sttRes.json();
    assert.equal(typeof sttj.text,'string','应返回 text 字段');
    assert.ok(Number.isFinite(sttj.ms),'应返回耗时');
    const afterSt=await (await api('voice/status')).json();
    assert.equal(afterSt.asr.loaded,true,'转写后模型应已加载');
    console.log('B2. voice/stt ✓ (ms='+sttj.ms+', text='+JSON.stringify(sttj.text.slice(0,30))+')');

    /* B3. 拒绝垃圾音频 / 空体 */
    const bad=await api('voice/stt',Buffer.from('garbage-not-a-wav'),{raw:true});
    assert.equal(bad.status,400,'垃圾音频应 400');
    const empty=await api('voice/stt',Buffer.alloc(0),{raw:true});
    assert.equal(empty.status,400,'空体应 400');
    console.log('B3. stt 错误路径 ✓');

    /* B4. TTS：真合成（网络不可达时降级断言） */
    const ttsRes=await api('voice/tts',{text:'你好，这是语音回归测试。'});
    if(ttsRes.ok){
      const ttsj=await ttsRes.json();
      const mp3=Buffer.from(ttsj.b64,'base64');
      assert.equal(ttsj.mime,'audio/mpeg','TTS 应为 mp3');
      assert.ok(mp3.length>500,'mp3 应有实际内容');
      assert.ok(Array.isArray(ttsj.boundaries)&&ttsj.boundaries.length>0,'应带词级时间戳');
      assert.ok(typeof ttsj.boundaries[0].offset==='number'&&typeof ttsj.boundaries[0].duration==='number','时间戳应为秒数值');
      console.log('B4. voice/tts ✓ (mp3='+mp3.length+'B, boundaries='+ttsj.boundaries.length+')');
    }else{
      const err=await ttsRes.json().catch(()=>({}));
      assert.ok(err.error,'TTS 失败时必须返回 JSON error（离线降级）');
      console.log('B4. voice/tts 降级（离线）：'+err.error);
    }

    /* B5. 无令牌 401 */
    assert.equal((await fetch(base+'/api/voice/status')).status,401,'voice 端点必须鉴权');
    console.log('B5. 鉴权 ✓');

    /* C. 渲染端 E2E：真桥 + 三层拆解验证。
       环境限制：无头/虚拟显示下 Chromium 实时 AudioContext 不推进（currentTime 冻结，
       设备输入与采集 worklet 均不拉取；xvfb 有头同样）。生产目标 Windows Electron
       桌面不受影响；本套件把链路拆为三层全真验证：
       C1 设置项/偏好；C2 readout 句级队列+真实合成+状态机；
       C3 录音状态机+错误面+真编码+真转写+回填。 */
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,
      args:['--autoplay-policy=no-user-gesture-required','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
    const page=await browser.newPage({viewport:{width:1440,height:960}});
    page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.goto(base,{waitUntil:'commit'});
    await tb.waitSettled(page);

    /* C1. 设置项存在；开关可存 */
    assert.ok(await page.$('#voiceRow'),'设置里应有语音读出行');
    assert.ok(await page.$('#bMic'),'输入行应有麦克风按钮');
    assert.equal(await page.evaluate(()=>savePreference('voiceReadout',true).then(()=>preference('voiceReadout'))),true,'voiceReadout 应可保存');

    /* C2. readout 句级队列：半句不入队；补全后入队并真实合成（edge-tts），状态机到位 */
    await page.evaluate(()=>{readoutAbort();readoutFeed('这是前半');});
    assert.equal(await page.evaluate(()=>readoutState.queue.length),0,'无句读的半句不应入队');
    await page.evaluate(()=>{readoutFeed('，这是后半句。');readoutEnd();});
    await page.waitForFunction(()=>readoutState.queue.length===0,{timeout:20000})
      .catch(async()=>{
        const s=await page.evaluate(()=>({q:readoutState.queue.length,p:readoutState.pumping}));
        throw new Error('队列应被消费，实际 '+JSON.stringify(s));
      });
    assert.equal(await page.evaluate(()=>document.querySelector('#orb').hasAttribute('data-speaking')),true,'消费期间应有播报状态');
    await page.evaluate(()=>readoutAbort());

    /* C2b. 朗读条 + 暂停/恢复：条随播报显隐；暂停置位、恢复清位、abort 解除暂停态 */
    assert.ok(await page.$('#readoutBar'),'气泡应有朗读状态条');
    await page.evaluate(()=>{readoutAbort();readoutFeed('这是暂停测试的第一句。这是第二句。这是第三句。');readoutPause();});
    assert.equal(await page.evaluate(()=>readoutState.paused),true,'暂停应置位');
    await page.waitForFunction(()=>document.getElementById('readoutBar').hidden===false,{timeout:15000}).catch(async()=>{
      throw new Error('播报中状态条应可见（含旧轮合成退场后重入 pump）');
    });
    assert.equal(await page.evaluate(()=>document.getElementById('readoutText').textContent.includes('暂停')),true,'暂停时条上文案应变化');
    await page.evaluate(()=>readoutResume());
    assert.equal(await page.evaluate(()=>readoutState.paused),false,'恢复应清暂停态');
    await page.evaluate(()=>readoutAbort());
    assert.equal(await page.evaluate(()=>readoutState.paused),false,'abort 应解除暂停态');
    await page.waitForFunction(()=>document.getElementById('readoutBar').hidden===true,{timeout:5000}).catch(()=>{});
    console.log('C2b. 朗读条+暂停/恢复 ✓');
    assert.equal(await page.evaluate(()=>document.querySelector('#orb').hasAttribute('data-speaking')),false,'abort 后播报状态应清除');
    console.log('C2. readout 句级队列+真实合成+状态机 ✓（音频渲染拉取由 Windows 桌面覆盖）');

    /* C3a. 录音状态机：按住→recording，松开→busy→idle；空样本环境下面向用户的错误提示 */
    const mic=await page.$('#bMic');const box=await mic.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.down();
    await page.waitForFunction(()=>document.getElementById('bMic').getAttribute('data-state')==='recording',null,{timeout:10000})
      .catch(()=>{throw new Error('按住后麦克风应进入 recording 态');});
    await page.mouse.up();
    await page.waitForFunction(()=>{const s=window.voiceCaptureState||{};const d=document.getElementById('bMic').getAttribute('data-state');return !s.active&&!s.busy&&!d;},null,{timeout:15000})
      .catch(()=>{throw new Error('松开后麦克风状态应回位');});
    const toastAfter=await page.evaluate(()=>{const t=document.getElementById('toast');return t?t.textContent:'';});
    assert.ok(toastAfter.length>0,'空样本环境下应有明确错误提示（录音太短/没有听清）：'+JSON.stringify(toastAfter.slice(0,40)));
    console.log('C3a. 录音状态机+错误面 ✓（toast='+JSON.stringify(toastAfter.slice(0,24))+'）');

    /* C3b. 真编码+真转写：encodeWav 钩子产 16k 正弦 WAV → 页内 fetch → 桥真转写 */
    const stt2=await page.evaluate(async()=>{
      const n=19200,pcm=new Float32Array(n);
      for(let i=0;i<n;i++)pcm[i]=0.3*Math.sin(2*Math.PI*220*i/16000);
      const wav=voiceInputEncodeWav(pcm,16000);
      const r=await fetch('/api/voice/stt',{method:'POST',headers:{'Content-Type':'audio/wav'},body:wav});
      return {status:r.status,body:await r.json()};
    });
    assert.equal(stt2.status,200,'渲染端产出的 WAV 应成功转写：'+JSON.stringify(stt2.body).slice(0,120));
    assert.equal(typeof stt2.body.text,'string','应返回 text 字段');
    console.log('C3b. 真编码+真转写 ✓');

    /* C3c. 回填：转写文本插入输入框光标处 */
    await page.evaluate(()=>{document.getElementById('bInput').value='';voiceInputInsertText('语音插入测试');});
    assert.equal(await page.evaluate(()=>document.getElementById('bInput').value),'语音插入测试','转写文本应填入输入框');
    console.log('C3c. 转写回填输入框 ✓');

    assert.deepEqual(errors,[],'页面不应有未捕获异常');
    console.log('REGRESSION OK: docs/regression-voice-local.js');
  }finally{
    if(browser)await browser.close().catch(()=>{});
    child.kill();
  }
})().catch(e=>{console.error('REGRESSION FAIL:',e);process.exit(1);});
