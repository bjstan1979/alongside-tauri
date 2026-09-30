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
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-note-audio-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const gen=path.join(tmp,'fake-mmx.js');
  fs.writeFileSync(gen,'"use strict";\nconst fs=require("fs");const chunks=[];process.stdin.on("data",c=>chunks.push(c));process.stdin.on("end",()=>{fs.writeFileSync("note-voice.wav",Buffer.from(Buffer.concat(chunks).toString("utf8").trim(),"base64"));console.log("ok note-voice.wav");});\n');
  const wavB64=makeWav().toString('base64');
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='note-audio-fixture';
  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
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
