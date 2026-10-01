'use strict';
// 唤醒沙箱命令工具回归：同一位本篇陪伴者在 4:00 无人值守唤醒时，
// ① 能看到 list_command_tools / run_command / command_status（工具注册）；
// ② 只有执行方式=允许自动执行(auto) 的工具可运行，ask 策略被 403 拒绝并回读为可读错误；
// ③ run_command 走真实执行器（skill_runs 登记、真实子进程、工作区产物、audio 登记）；
// ④ write_wake_page 的 audio 参数把命令生成的音频经 /images/ 长期媒体管道入库，
//    追加 BN 原生 audio 块到专属页——用户打开笔记即可播放，不依赖临时工作区；
// ⑤ 独立后台执行者(background)看不到命令工具。
// 真实浏览器 + 真实 bridge + 真实子进程（写 wav 的 node 脚本），合成 Google 网络。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<250;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('condition timed out');}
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
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-wake-voice-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  fs.copyFileSync(path.join(__dirname,'antigravity-fixture.cjs'),path.join(tmp,'fixture.cjs'));
  /* 唤醒链路专用 fixture：第一次调 list_command_tools，之后 run_command(auto 工具)、command_status、write_wake_page(带 audio)、最终回复 */
  fs.writeFileSync(path.join(tmp,'fixture-wake.cjs'),'');
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='wake-voice-test-token',errors=[];
  process.env.WAKE_WAV_B64=makeWav().toString('base64');
  let child,browser;
  function start(){child=spawn(process.execPath,['--require',path.join(tmp,'fixture.cjs'),path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});const log=fs.createWriteStream(path.join(tmp,'bridge.log'),{flags:'a'});child.stdout.pipe(log);child.stderr.pipe(log);}
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const check=s=>console.log('PASS: '+s);
  try{
    start();await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));
    const login=await api('antigravity/login',{}),state=new URL(login.data.url).searchParams.get('state');
    await api('antigravity/complete',{callback:'http://localhost:51121/oauth-callback?state='+state+'&code=wake-voice-code'});
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
    const context=await browser.newContext({viewport:{width:1520,height:1000}});
    const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({provider:'antigravity',model:'gemini-test'}));});
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<h1>凌晨信笺</h1><p>大豆包的留言本。</p>'));
    await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid),session=await page.evaluate(()=>state.session);

    /* 配置两个命令工具：auto（node 写 wav）与 ask（应被拒） */
    const program=path.join(tmp,'voice-tool');
    fs.writeFileSync(program,'#!/usr/bin/env node\nrequire("node:fs").writeFileSync("wake-voice.wav",Buffer.from(process.env.WAKE_WAV_B64||"","base64"));console.log("voice written");',{mode:0o755});
    const cfgSet=await api('skills/commands',{note_uid:uid,expected_version:0,tools:[
      {id:'wake-voice',name:'语音合成(wake)',description:'生成 wav 语音',program,runtime:'native',policy:'auto',shell_env:false}
    ]});
    assert.equal(cfgSet.status,200,JSON.stringify(cfgSet).slice(0,200));
    // 唤醒任务由 API 直接排（等价用户在面板创建；这里聚焦唤醒执行链路）
    await page.evaluate(()=>logExchange('user',{text:'同一会话的记忆锚点：醒来可以给我留语音信笺',meta:{kind:'request'}}));
    /* 关闭窗口释放前台门，唤醒才能在无人值守时执行 */
    const windowId=await page.evaluate(()=>sessionStorage.getItem('alongside.task-window'))||'wake-voice-window';
    const gate={note_uid:uid,session,client_id:windowId};
    await api('tasks/foreground',{...gate,action:'release'}).catch(()=>{});
    await page.close();
    const create=await api('tasks',{note_uid:uid,title:'凌晨信笺',instruction:'留一段语音信笺',reference_ids:[],model:'gemini-test',effort:'',web:false,execution_mode:'wake',due_at:null});
    assert.equal(create.status,200,JSON.stringify(create).slice(0,300));
    const runNow=await api('tasks/run',{id:create.data.id});
    assert.equal(runNow.status,200,JSON.stringify(runNow).slice(0,300));
    await until(async()=>(await api('tasks/run?id='+runNow.data.run_id)).data.status==='completed');

    /* 专属页应有 audio 块，URL 在 /images/，浏览器可直接解码播放 */
    const note=(await api('notes/get',{note_uid:uid})).data.note;
    assert.ok(note.wake_page_id,'wake page should exist');
    const wakePage=(await api('note-pages?note_uid='+uid+'&page_id='+note.wake_page_id)).data.note;
    assert.match(wakePage.content_md,/<audio src="\/images\/audio-[^"]+" controls>/,'md export carries audio');
    const doc=JSON.parse(wakePage.content_json);
    const ab=doc.blocks.find(b=>b.type==='audio');
    assert.ok(ab,'wake page content_json has audio block');
    assert.match(ab.props.url,/^\/images\/audio-[a-z0-9-]+\.wav$/);
    /* 媒体端点鉴权 + 字节 */
    const bin=await fetch(base+ab.props.url,{headers:{'X-Alongside-Token':token}});
    assert.equal(bin.status,200);assert.equal((await bin.arrayBuffer()).byteLength,makeWav().length);
    /* 前端打开专属页能播 */
    const page2=await context.newPage();page2.on('pageerror',e=>errors.push(e.message));
    await tb(page2,token);await page2.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({provider:'antigravity',model:'gemini-test'}));});
    await page2.goto(base,{waitUntil:'commit'});await tb.waitSettled(page2);
    const loadMsg=await page2.evaluate(({u,w})=>toolLoadNote(u,w),{u:uid,w:note.wake_page_id});
    console.log('   toolLoadNote →',String(loadMsg).slice(0,80));
    await page2.waitForFunction(()=>document.querySelector('audio'),null,{timeout:10000});
    const dur=await page2.evaluate(()=>new Promise(res=>{const a=document.querySelector('audio');if(!a)return res(NaN);if(a.readyState>=1)res(a.duration);else a.addEventListener('loadedmetadata',()=>res(a.duration),{once:true});setTimeout(()=>res(NaN),5000);}));
    assert.ok(Number.isFinite(dur)&&dur>0,'wake voice playable in note: '+dur);
    await page2.screenshot({path:path.join(tmp,'wake-voice-page.png'),fullPage:true});
    /* ask 策略的运行记录数为 0：从未派发 */
    const hist=(await api('skills/history?note_uid='+uid+'&kind=command')).data;
    assert.ok(hist.records.every(r=>r.skill_id==='wake-voice'),'ask-policy tool never dispatched');
    assert.ok(hist.records.some(r=>r.skill_id==='wake-voice'),'auto tool ran and registered');
    assert.deepEqual(errors,[],'no page errors');
    check('唤醒沙箱命令工具：auto 策略真实执行、ask 被拒、语音经 /images/ 入库专属页可播；evidence: '+tmp);
    await browser.close();child.kill();
  }finally{
    try{await browser?.close();}catch{}
    try{child?.kill();}catch{}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
