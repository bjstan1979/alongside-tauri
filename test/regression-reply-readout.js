'use strict';
/* Frontend regression ONLY: installed bundles + isolated real bridge/browser.
   Synthetic model/TTS transport and controllable speechSynthesis are not real
   provider/voice acceptance. WebAudio decoding/source lifecycle remain real;
   source.stop() drains fixtures without requiring a WSL/Pulse audio clock. */
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{createHash}=require('node:crypto'),tb=require('./_tb');
function wav(){
  const rate=8000,data=Buffer.alloc(rate*2); // one second, valid mono PCM
  for(let i=0;i<rate;i++)data.writeInt16LE(Math.round(800*Math.sin(2*Math.PI*440*i/rate)),i*2);
  const h=Buffer.alloc(44);h.write('RIFF');h.writeUInt32LE(36+data.length,4);h.write('WAVE',8);h.write('fmt ',12);
  h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(rate,24);
  h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(data.length,40);
  return Buffer.concat([h,data]);
}
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-reply-readout-'));
  const evidence=path.join(tmp,'evidence');fs.mkdirSync(evidence);
  for(const f of require('./_server-files').ALL)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='reply-readout-isolated-fixture';
  // No inherited provider keys/tokens or user data are needed by this bridge.
  const env={PATH:process.env.PATH,HOME:tmp,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token};
  const bridgeLog=fs.openSync(path.join(evidence,'bridge.log'),'w');
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env,stdio:['ignore',bridgeLog,bridgeLog]});
  let browser,page,mode='wav',modelIndex=0;const tts=[],models=[],checks=[],errors=[];
  const scripts=[];
  const check=(name,ok)=>{assert.ok(ok,name);checks.push(name);console.log('PASS: '+name);};
  const snapshot=()=>page.evaluate(()=>({queue:readoutState.queue.slice(),buf:readoutState.buf,pumping:readoutState.pumping,
    paused:readoutState.paused,source:!!readoutState.source,fallback:!!readoutState.fallback,
    context:readoutState.ctx?.state,time:readoutState.ctx?.currentTime,barHidden:document.querySelector('#readoutBar').hidden,
    speaking:document.querySelector('#orb').hasAttribute('data-speaking'),speech:window.fixtureSpeech.events,toast:document.querySelector('#toast').textContent}));
  // Test-side stop + explicit end callback drains the real decoded source.
  // WSL/Pulse may not dispatch onended while its audio clock is frozen; this
  // is lifecycle injection, not proof of audible playback.
  const drain=async()=>{
    for(let i=0;i<30;i++){
      const s=await snapshot();if(!s.pumping&&!s.queue.length)return;
      await page.evaluate(()=>{const src=readoutState.source;if(src){src.stop();src.onended?.();}});await page.waitForTimeout(80);
    }
    throw new Error('fixture did not drain: '+JSON.stringify(await snapshot()));
  };
  try{
    let ready=false;
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false)){ready=true;break;}await new Promise(r=>setTimeout(r,100));}
    assert.ok(ready,'isolated bridge ready');
    browser=await tb.launchBrowser({args:['--autoplay-policy=no-user-gesture-required']});
    page=await browser.newPage({viewport:{width:1440,height:960}});page.setDefaultTimeout(15000);
    page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>{
      localStorage.setItem('alongside.mode','quiet');
      localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/readout-model',key:'fixture',model:'synthetic-readout'}));
      const f=window.fixtureSpeech={events:[],current:null};
      Object.defineProperty(window,'speechSynthesis',{configurable:true,value:{
        getVoices:()=>[],speak:u=>{f.current=u;f.events.push({event:'speak',text:u.text});},
        cancel:()=>{f.events.push({event:'cancel'});const u=f.current;f.current=null;u?.onerror?.({error:'canceled'});},
        pause:()=>f.events.push({event:'pause'}),resume:()=>f.events.push({event:'resume'})
      }});
      window.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};
    });
    await page.route('**/api/voice/tts',async route=>{
      const text=route.request().postDataJSON().text;tts.push({text,mode});
      if(mode==='fail'||(mode==='middle-fail'&&text==='中间失败。'))return route.fulfill({status:504,json:{error:'synthetic TTS unavailable'}});
      await route.fulfill({json:{b64:wav().toString('base64'),mime:'audio/wav',boundaries:[]}});
    });
    await page.route('**/readout-model/chat/completions',async route=>{
      const body=route.request().postDataJSON(),sc=scripts[modelIndex++];
      assert.ok(sc,'unexpected synthetic model request');
      models.push({stream:body.stream,tools:body.messages.filter(m=>m.role==='tool').map(m=>({tool_call_id:m.tool_call_id,content:m.content}))});
      const tools=sc.tool?[{id:'readout-tool-'+modelIndex,type:'function',function:{name:'read_workspace',arguments:'{}'}}]:undefined;
      if(!body.stream)return route.fulfill({json:{choices:[{message:{role:'assistant',content:sc.text,reasoning_content:'PRIVATE_REASONING_NOT_SPOKEN',...(tools?{tool_calls:tools}:{})},finish_reason:tools?'tool_calls':'stop'}]}});
      const deltas=[{reasoning_content:'PRIVATE_REASONING_NOT_SPOKEN'},...Array.from(sc.text).map(content=>({content}))];
      if(tools)deltas.push({tool_calls:tools.map((t,index)=>({...t,index}))});
      await route.fulfill({contentType:'text/event-stream',body:deltas.map(delta=>'data: '+JSON.stringify({choices:[{delta} ]})+'\n\n').join('')+'data: [DONE]\n\n'});
    });
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await savePreference('voiceReadout',true);await savePreference('review',false);await setEditorHTML('<h1>Readout fixture</h1><p>Only fixture note text.</p>');await toolSaveNote(null,true);});
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    const ask=async(text)=>{await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};
    const visible=()=>page.locator('#bThread .b-msg.ai[data-message-body]').last().getAttribute('data-message-body');
    const plain='普通回复第一句。尾部没有句号';scripts.push({text:plain});const start=tts.length;
    await ask('plain fixture');await drain();
    check('plain reply exact visible text, sentence + unterminated tail',await visible()===plain&&tts.slice(start).map(x=>x.text).join('')===plain);
    const before=tts.length;await page.evaluate(text=>{readoutFeed(text);readoutFeed(text);readoutEnd();},plain);await drain();
    check('repeated cumulative feed and end do not duplicate TTS',tts.length===before);
    for(const [intro,final] of [['这是一段比最终答案更长的工具前开场白用于验证新段游标。','完成了。'],['先看。','最终回复比前面的开场白更长仍然应该完整朗读']]){
      scripts.push({text:intro,tool:true},{text:final});const from=tts.length,requestFrom=models.length;
      await ask('read workspace fixture');await drain();
      assert.deepEqual(tts.slice(from).map(x=>x.text),[intro,final]);
      check('tool final exact visible text with intro '+(intro.length>final.length?'longer':'shorter'),await visible()===final);
      check('real read_workspace result reaches continuation',models[requestFrom+1].tools.some(t=>t.tool_call_id==='readout-tool-'+(requestFrom+1)&&t.content.includes('read_workspace')));
    }
    check('reasoning never reaches synthetic TTS',tts.every(x=>!x.text.includes('PRIVATE_REASONING')));
    check('valid WAV decoded by actual WebAudio',await page.evaluate(()=>readoutState.ctx instanceof AudioContext));

    // A paused source must survive the five-second watchdog, then off clears
    // both the active source and queued/prefetched sentences immediately.
    await page.evaluate(()=>{readoutAbort();readoutFeed('暂停中的第一句。排队中的第二句。尚未播出的第三句。');});
    await page.waitForFunction(()=>!!readoutState.source);await page.locator('#readoutPause').click();
    const speechBefore=await page.evaluate(()=>fixtureSpeech.events.filter(e=>e.event==='speak').length);
    await page.waitForTimeout(6200);
    check('user pause excludes watchdog, source survives',await page.evaluate(()=>readoutState.paused&&!!readoutState.source&&readoutState.ctx.state==='suspended'));
    check('pause does not invoke fallback',await page.evaluate(()=>fixtureSpeech.events.filter(e=>e.event==='speak').length)===speechBefore);
    check('toggle-off fixture has active audio and queued speech',await page.evaluate(()=>!!readoutState.source&&readoutState.queue.length>0));
    await page.evaluate(()=>window.fixtureStoppedSource=readoutState.source);
    await page.locator('#settingsBtn').click();await page.locator('#voiceToggle').click();
    const off=await snapshot(),offRequests=tts.length;
    check('settings toggle off aborts playback and queue',!off.source&&!off.fallback&&!off.paused&&!off.queue.length&&!off.buf&&off.barHidden&&!off.speaking);
    // Verify abort first, then release the frozen-clock source's end callback.
    await page.evaluate(()=>{fixtureStoppedSource.onended?.();window.fixtureStoppedSource=null;});await drain();
    await page.evaluate(()=>{readoutFeed('关闭后不应朗读。');readoutEnd();});await page.waitForTimeout(300);
    check('disabled readout emits no further TTS',tts.length===offRequests&&await page.locator('#voiceToggle').getAttribute('aria-pressed')==='false');
    await page.locator('#voiceToggle').click();await page.locator('#settingsBtn').click();

    // A frozen context must report failure without switching voice engines.
    await page.evaluate(()=>{readoutAbort();readoutFeed('冻结测试。');});await page.waitForFunction(()=>!!readoutState.source);
    await page.evaluate(()=>readoutState.ctx.suspend());
    await page.waitForFunction(()=>!readoutState.pumping,null,{timeout:10000});
    check('watchdog failure is visible without system voice',await page.locator('#toast').isVisible()&&(await page.locator('#toast').innerText()).includes('播放停滞')&&await page.evaluate(()=>fixtureSpeech.events.filter(e=>e.event==='speak').length)===speechBefore);await drain();

    mode='fail';await page.evaluate(()=>{readoutAbort();readoutFeed('失败测试。');});
    await page.waitForFunction(()=>!readoutState.pumping);
    check('TTS504 reports failure without mechanical voice',await page.locator('#toast').isVisible()&&(await page.locator('#toast').innerText()).includes('语音播报失败：synthetic TTS unavailable')&&await page.evaluate(()=>fixtureSpeech.events.filter(e=>e.event==='speak').length)===speechBefore);
    await page.screenshot({path:path.join(evidence,'tts-failure-no-fallback.png')});
    mode='middle-fail';const mixedFrom=tts.length;
    await page.evaluate(()=>{readoutAbort();readoutFeed('第一句正常。中间失败。最后恢复。');readoutEnd();});await drain();
    check('middle sentence failure does not switch voice and later sentence is attempted',JSON.stringify(tts.slice(mixedFrom).map(x=>x.text))===JSON.stringify(['第一句正常。','中间失败。','最后恢复。'])&&await page.evaluate(()=>fixtureSpeech.events.filter(e=>e.event==='speak').length)===speechBefore);
    mode='wav';const longFrom=tts.length;
    await page.evaluate(()=>{readoutAbort();readoutPause();readoutFeed('长'.repeat(5000)+'。');readoutEnd();});
    const longQueue=await page.evaluate(()=>readoutState.queue.slice());
    check('5001-character single sentence splits into bounded queued clauses',longQueue.length>1&&longQueue.every(s=>s.length<=91));
    await page.evaluate(()=>readoutResume());await drain();
    check('long single sentence sends only bounded TTS payloads',tts.length>longFrom&&tts.slice(longFrom).every(x=>x.text.length<=91));
    // Queue pressure intentionally drops oldest clauses at 1200 characters;
    // this case verifies payload bounds only, not full long-text delivery.

    const punctFrom=tts.length;
    scripts.push({text:'……第一句！！\n第二句……第三句。'});
    await ask('punctuation fixture');await drain();
    check('streamed punctuation never becomes a separate TTS request',tts.length>punctFrom&&tts.slice(punctFrom).every(x=>/[\p{L}\p{N}]/u.test(x.text)));
    check('successful recovery keeps original voice without system speech',await page.evaluate(()=>fixtureSpeech.events.filter(e=>e.event==='speak').length)===speechBefore);
    // Empty/markdown-only input must not send meaningless synthesis.
    const emptyFrom=tts.length;await page.evaluate(()=>{readoutAbort();readoutFeed('');readoutEnd();readoutFeed('** **');readoutEnd();readoutAbort();readoutFeed('……！！\n——（）🙂');readoutEnd();});await drain();
    check('empty and whitespace-only speakable text are ignored',tts.length===emptyFrom);
    assert.deepEqual(errors,[]);check('no uncaught browser errors',true);
    console.log('PASS: '+checks.length+' frontend checks; NOT real voice acceptance; evidence: '+evidence);
  }finally{
    const state=page&&!page.isClosed()?await snapshot().catch(()=>null):null;
    fs.writeFileSync(path.join(evidence,'report.json'),JSON.stringify({scope:'synthetic frontend regression; NOT real provider/voice acceptance',checks,tts,models,errors,state,
      bundles:Object.fromEntries(['alongside-host.js','alongside-notes.html'].map(f=>[f,createHash('sha256').update(fs.readFileSync(path.join(tmp,f))).digest('hex')]))},null,2));
    console.log('Evidence retained: '+evidence);
    await browser?.close();child.kill();await new Promise(r=>child.exitCode!==null?r():child.once('exit',r));fs.closeSync(bridgeLog);
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exitCode=1;});
