'use strict';
/* Authorized real-provider acceptance only. No model/TTS/audio mocks, source
   stop injection, or synthetic end callbacks. Run explicitly:
   ALONGSIDE_REAL_READOUT_AUTHORIZED=1 node test/e2e/real-reply-readout.js
   Uses _tb.modelCfg() (gpt-6.1-sol only), a 0700 isolated runtime, current ALL
   bundles, real network TTS and real WebAudio. Evidence excludes credentials,
   URLs, model request/response bodies and audio payloads. */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const assert=require('node:assert/strict'),{spawn,execFileSync}=require('node:child_process'),{createHash,randomBytes}=require('node:crypto');
const tb=require('../_tb');
const hash=x=>createHash('sha256').update(x).digest('hex');
(async()=>{
  if(process.env.ALONGSIDE_REAL_READOUT_AUTHORIZED!=='1'){
    console.error('NOT RUN: explicit ALONGSIDE_REAL_READOUT_AUTHORIZED=1 required');process.exitCode=2;return;
  }
  const ttsControl=process.env.ALONGSIDE_READOUT_TTS_CONTROL==='1';
  const cfg=ttsControl?null:tb.modelCfg();
  if(!ttsControl){assert.ok(cfg,'real model configuration required');assert.equal(cfg.model,'gpt-6.1-sol','real readout policy requires gpt-6.1-sol');}
  const root=path.resolve(__dirname,'../..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-real-readout-'));
  fs.chmodSync(tmp,0o700);const evidence=path.join(tmp,'evidence');fs.mkdirSync(evidence,{mode:0o700});
  for(const f of require('../_server-files').ALL)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  fs.symlinkSync(path.join(root,'node_modules'),path.join(tmp,'node_modules'),'dir');
  execFileSync(process.execPath,['-e','require("ws");require("./alongside-tts.js")'],{cwd:tmp,stdio:'ignore'});
  const report={scope:ttsControl?'model removed control: fixed text + real network TTS + natural WebAudio; NOT model integration acceptance':'real model + network TTS + natural WebAudio browser acceptance',modelName:cfg?.model||null,checks:[],model:[],tts:[],turns:[],errors:[],
    reproduction:'ALONGSIDE_REAL_READOUT_AUTHORIZED=1 '+(ttsControl?'ALONGSIDE_READOUT_TTS_CONTROL=1 ':'')+'node test/e2e/real-reply-readout.js',
    browserPulseServer:'unix:/mnt/wslg/PulseServer',
    bundles:Object.fromEntries(require('../_server-files').FILES.map(f=>[f,hash(fs.readFileSync(path.join(tmp,f)))]))};
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token=randomBytes(24).toString('hex');
  // Private-runtime dependency symlink; no installs or shared builds.
  const env={PATH:process.env.PATH,HOME:tmp,NODE_PATH:path.join(root,'node_modules'),ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token};
  if(cfg?.provider==="openai-oauth")env.CODEX_HOME=process.env.CODEX_HOME||path.join(os.homedir(),".codex");
  const child=spawn(process.execPath,[...tb.realBridgeArgs(cfg),path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env,stdio:'ignore'});
  let browser,page,phase='setup',pending=[];const spokenTexts={};
  const check=(name,ok)=>{assert.ok(ok,name);report.checks.push(name);console.log('PASS: '+name);};
  const playback=()=>page.evaluate(()=>({samples:window.realReadoutEvidence.samples, sources:window.realReadoutEvidence.sources.map(s=>({phase:s.phase,start:s.start,last:s.last,ended:s.ended,duration:s.duration})),
    systemSpeechCalls:window.realReadoutEvidence.systemSpeechCalls,queue:readoutState.queue.length,pumping:readoutState.pumping,paused:readoutState.paused,source:!!readoutState.source,fallback:!!readoutState.fallback,
    ctx:readoutState.ctx?.state,time:readoutState.ctx?.currentTime,barHidden:document.querySelector('#readoutBar').hidden}));
  try{
    let ready=false;for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false)){ready=true;break;}await new Promise(r=>setTimeout(r,100));}
    check('isolated bridge ready',ready);
    browser=await tb.launchBrowser({env:{...process.env,PULSE_SERVER:'unix:/mnt/wslg/PulseServer'}});
    page=await browser.newPage({viewport:{width:1440,height:960}});page.setDefaultTimeout(20000);
    await tb(page,token);await page.addInitScript(c=>{
      window.realReadoutGenerationEvents=0;document.addEventListener('alongside:generation',()=>window.realReadoutGenerationEvents++);
      localStorage.setItem('alongside.mode','quiet');if(c)localStorage.setItem('alongside.cfg',JSON.stringify(c));
      const e=window.realReadoutEvidence={phase:'setup',sources:[],samples:[],systemSpeechCalls:[]};
      // Observe the real system engine without replacing its behavior.
      const systemSpeak=window.speechSynthesis?.speak;
      if(systemSpeak) window.speechSynthesis.speak=function(...args){e.systemSpeechCalls.push({phase:e.phase});return systemSpeak.apply(this,args);};
      setInterval(()=>{
        if(!window.readoutState)return;const s=readoutState,src=s.source;
        if(src&&!e.sources.some(x=>x.src===src)){
          const rec={src,phase:e.phase,start:s.ctx.currentTime,last:s.ctx.currentTime,duration:src.buffer?.duration,ended:false};
          e.sources.push(rec);src.addEventListener('ended',()=>{rec.ended=true;rec.last=s.ctx.currentTime;});
        }
        for(const rec of e.sources)if(rec.src===src)rec.last=s.ctx.currentTime;
        if(e.samples.length<20000)e.samples.push({phase:e.phase,time:s.ctx?.currentTime,source:!!src,paused:s.paused,fallback:!!s.fallback});
      },10);
    },cfg);
    // Observe real model/TTS HTTP responses only; never intercept or replace them.
    page.on('response',res=>{
      const pathname=new URL(res.url()).pathname,atPhase=phase;
      if(res.request().method()==='POST'&&/chat\/completions$/.test(pathname)){
        pending.push((async()=>{const entry={phase:atPhase,status:res.status(),contentType:res.headers()['content-type']||''};try{const body=(await res.text()).toLowerCase();entry.stream=body.includes('data:');entry.sseDone=body.includes('[done]');entry.sseError=body.includes('data: {"error"')||body.includes('"error":');entry.hasChoices=body.includes('"choices"');entry.hasDelta=body.includes('"delta"');entry.classification=entry.sseError?'provider_or_stream_error':entry.hasChoices?(entry.hasDelta?'stream_choices':'nonstream_choices'):'empty_or_unrecognized_stream';}catch{entry.responseUnreadable=true;entry.classification='response_unreadable';}report.model.push(entry);})());
        return;
      }
      if(pathname!=='/api/voice/tts')return;
      pending.push((async()=>{
        const request=res.request().postDataJSON(),entry={phase:atPhase,status:res.status(),textChars:String(request.text||'').length,textHash:hash(String(request.text||'')),audioBytes:0};
        (spokenTexts[atPhase]||=[]).push(String(request.text||''));
        try{const body=await res.json();if(body.b64){const audio=Buffer.from(body.b64,'base64');entry.audioBytes=audio.length;entry.audioHash=hash(audio);entry.mime=body.mime;}}catch{entry.responseUnreadable=true;}
        report.tts.push(entry);
      })());
    });
    page.on('pageerror',()=>report.errors.push('uncaught browser exception (content redacted)'));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await savePreference('voiceReadout',true);await savePreference('review',false);await setEditorHTML('<h1>真实播报隔离测试</h1><p>这是一篇没有个人数据的合成测试笔记。</p>');await toolSaveNote(null,true);});
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    const begin=async(name,prompt)=>{phase=name;await page.evaluate(p=>realReadoutEvidence.phase=p,name);const before=await page.evaluate(()=>({enabled:preference('voiceReadout')===true,generating:!!state.generating,events:window.realReadoutGenerationEvents||0}));assert.equal(before.enabled,true,name+': readout enabled before generation');assert.equal(before.generating,false,name+': generation idle before send');await page.locator('#bInput').fill(prompt);await page.locator('#bSend').click();await page.waitForFunction(n=>state.generating&&window.realReadoutGenerationEvents>n,before.events,{timeout:20000});};
    const finish=async()=>{
      await page.waitForFunction(()=>!state.generating&&!readoutState.pumping&&!readoutState.queue.length&&!readoutState.source&&!readoutState.fallback,null,{timeout:180000});
      await Promise.all(pending);pending=[];
      const last=page.locator('#bThread .b-msg.ai[data-message-body]').last();
      const text=await last.getAttribute('data-message-body');
      report.turns.push({phase,visibleChars:text.length,visibleHash:hash(text),domKind:await last.getAttribute('data-chat-kind'),domOk:await last.getAttribute('data-chat-ok')});
      const persisted=await page.evaluate(async()=>{await flushMessages(state.session);const r=await apiFetch('/api/messages?session='+encodeURIComponent(state.session)+'&limit=100');return (await r.json()).messages.slice(-8).map(m=>{let meta={};try{meta=JSON.parse(m.meta||'{}')||{};}catch{}return {role:m.role,status:m.status||null,textChars:String(m.text||'').length,kind:meta.kind||null,ok:typeof meta.ok==='boolean'?meta.ok:null};});});
      report.turns.at(-1).persisted=persisted;
      assert.notEqual(report.turns.at(-1).domOk,'false',phase+': reply is not an error');
      assert.ok(!persisted.some(m=>m.role==='assistant'&&m.ok===false),phase+': persisted assistant reply is not an error');
      return text;
    };
    const verifyNatural=async(name,text)=>{
      const p=await playback(),sources=p.sources.filter(s=>s.phase===name),requests=report.tts.filter(s=>s.phase===name);
      check(name+': visible short Chinese reply',text.length>0&&text.length<=80&&/[\u4e00-\u9fff]/.test(text));
      check(name+': real TTS HTTP200 with audio bytes',requests.length>0&&requests.every(r=>r.status===200&&r.audioBytes>0));
      check(name+': synthesized text exactly matches visible reply',hash((spokenTexts[name]||[]).join(''))===hash(text));
      check(name+': real source started, clock advances >0.1s, naturally ends',sources.length>0&&sources.every(s=>s.ended&&s.last-s.start>0.1));
      check(name+': no system speech fallback',!p.samples.some(s=>s.phase===name&&s.fallback)&&!p.systemSpeechCalls.some(s=>s.phase===name));
      if(name==='multi') check('multi: at least three real sentence requests naturally played',requests.length>=3&&sources.length>=3);
    };
    if(ttsControl){
      phase='multi';const text='今天一起出去走走。路边的树叶轻轻摇动。走累了就坐下来歇歇。';
      await page.evaluate(text=>{realReadoutEvidence.phase='multi';readoutAbort();readoutFeed(text);readoutEnd();},text);
      await page.waitForFunction(()=>!readoutState.pumping&&!readoutState.source&&!readoutState.queue.length,null,{timeout:180000});
      await Promise.all(pending);pending=[];
      await verifyNatural('multi',text);
      check('control: model mechanism removed, no model HTTP requests',report.model.length===0);
    }else{
    await begin('plain','这是语音测试。不要调用工具，不要修改笔记，不要用 Markdown。只回复一句约二十个汉字的中文问候，末尾用句号。');
    await verifyNatural('plain',await finish());
    await begin('multi','这是连续语音测试。不要调用工具，不要修改笔记，不要用 Markdown。只回复三句简短中文，每句十到十五个字，主题是轻松的散步，每句以句号结束。');
    await verifyNatural('multi',await finish());
    await begin('tool','这是工具后语音测试。请先实际调用 read_workspace 读取当前笔记（必须调用，不要只说已读取）；工具前不要输出开场白，不要修改笔记。调用后只回复一句约二十个汉字的中文说明，末尾句号，不要 Markdown。');
    const toolText=await finish();
    const toolExecuted=await page.evaluate(async()=>{
      await flushMessages(state.session);
      const r=await apiFetch('/api/messages?session='+encodeURIComponent(state.session)+'&limit=100');
      return (await r.json()).messages.some(m=>{
        if(m.role!=='tool')return false;
        try{const result=JSON.parse(m.text||m.content||'');return result.ok===true&&result.tool==='read_workspace';}catch{return false;}
      });
    });
    check('tool: successful actual read_workspace result persisted',toolExecuted);
    await verifyNatural('tool',toolText);
    // Additional actual-model turn supplies enough speech for genuine UI pause,
    // resume and off controls; only off intentionally stops playback.
    await begin('controls','语音控件测试。不要调用工具或修改笔记。请写六句中文，每句二十到三十个字，以句号分隔，不用 Markdown，主题是轻松的散步。');
    await page.waitForFunction(()=>!!readoutState.source,null,{timeout:120000});
    await page.locator('#readoutPause').click();
    await page.waitForFunction(()=>readoutState.paused&&readoutState.ctx.state==='suspended');
    const pausedAt=await page.evaluate(()=>readoutState.ctx.currentTime);await page.waitForTimeout(700);
    check('controls: user pause freezes real audio clock',Math.abs(await page.evaluate(()=>readoutState.ctx.currentTime)-pausedAt)<0.05);
    await page.locator('#readoutPause').click();
    await page.waitForFunction(t=>!readoutState.paused&&readoutState.ctx.currentTime>t+0.1,pausedAt);
    check('controls: resume advances actual clock',true);
    await page.locator('#settingsBtn').click();await page.locator('#voiceToggle').click();
    await page.waitForFunction(()=>preference('voiceReadout')===false&&!readoutState.source&&!readoutState.queue.length&&!readoutState.fallback&&document.querySelector('#readoutBar').hidden);
    check('controls: actual settings off stops active playback and clears queue',true);
    await finish();
    }
    check('no uncaught browser errors',report.errors.length===0);
    await page.screenshot({path:path.join(evidence,'controls-off.png')});report.passed=true;
    console.log('REAL READOUT PASS; evidence: '+evidence);
  }catch(e){report.passed=false;report.failure=e instanceof assert.AssertionError?e.message:'Real run failed; inspect phase/metadata (error content redacted)';console.error('REAL READOUT FAIL: '+report.failure);process.exitCode=1;}
  finally{
    if(page&&!page.isClosed())report.playback=await playback().catch(()=>null);
    await Promise.allSettled(pending);
    fs.writeFileSync(path.join(evidence,'report.json'),JSON.stringify(report,null,2),{mode:0o600});
    console.log('Evidence: '+evidence);await browser?.close();child.kill();await new Promise(r=>child.exitCode!==null?r():child.once('exit',r));
  }
})().catch(()=>{console.error('Real-readout setup failed (configuration values redacted)');process.exitCode=1;});
