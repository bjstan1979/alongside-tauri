'use strict';
// Isolated bridge database and real Chrome. Synthetic outcomes; no model calls.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-time-ui-'));
  for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(js|css|html)$/.test(f)).concat(['vendor','bn-assets']))fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const token='ferment-test-only',base='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:''},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  let browser,db;const errors=[];
  try{
    for(let i=0;i<200;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,50));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1200,height:950},timezoneId:'Asia/Shanghai'});page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());await page.goto(base);await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<p>发酵界面测试</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    await page.evaluate(base=>localStorage.setItem('alongside.cfg',JSON.stringify({base:base+'/v1',key:'fixture',model:'fixture'})),base);
    const sent=[];
    await page.route('**/v1/chat/completions',async r=>{sent.push(r.request().postDataJSON());await r.fulfill({json:{choices:[{message:{role:'assistant',content:'我在。'},finish_reason:'stop'}]}});});
    await page.clock.setFixedTime(new Date('2026-09-27T15:59:00.000Z'));
    await page.evaluate(()=>logExchange('user',{text:'你好，此刻几点？'}));
    await page.evaluate(()=>callRealAPI('你好，此刻几点？','',null,{noTools:true}));
    assert.match(sent[0].messages[0].content,/Asia\/Shanghai/);
    assert.match(sent[0].messages[0].content,/2026-09-27.*23:59:00/);
    assert.equal(sent[0].messages.filter(m=>m.role==='user'&&m.content.includes('你好，此刻几点？')).length,1,'timestamp metadata must not duplicate current user message');
    await page.clock.setFixedTime(new Date('2026-09-27T16:01:00.000Z'));
    await page.evaluate(()=>callRealAPI('继续','',null,{noTools:true,continuation:true,historyOverride:[{role:'user',content:'之前的问题'}]}));
    assert.match(sent[1].messages[0].content,/2026-09-28.*星期一.*00:01:00/);
    assert.ok(!sent[1].messages[0].content.includes('23:59:00'));
    const old=await page.evaluate(()=>fetchHistory());
    assert.ok(old.some(m=>m.content.includes('2026-09-27T15:59:00.000Z')),'new stored messages retain actual send time');
    assert.deepEqual(errors,[]);console.log('PASS: real request includes local time, midnight continuation refreshes clock, history timestamps persist and current turn is not duplicated; '+tmp);
  }finally{db?.close();await browser?.close();if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}log.end();}
})().catch(e=>{console.error(e);process.exitCode=1;});
