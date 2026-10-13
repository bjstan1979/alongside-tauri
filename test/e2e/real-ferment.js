'use strict';
/* Real-provider fermentation acceptance. Uses an isolated bridge/data directory and
   copied OAuth credentials, then lets the installed scheduler call the real model.
   The two remove-the-mechanism controls distinguish actual evidence short-circuiting
   from interval/quota timing or a broken provider. Secret material is never logged. */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),crypto=require('node:crypto');
const {spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const ROOT=path.resolve(__dirname,'../..'),tb=require('../_tb');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function freePort(){return new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});}
(async()=>{
 const configuredTest=tb.modelCfg();if(!configuredTest)throw new Error('Set a validated real-model test configuration first');
 const model='gemini-3.1-flash-lite',credential=path.join(ROOT,'.alongside-antigravity.json');
 if(!fs.existsSync(credential))throw new Error('Google Antigravity OAuth account is required for this live test');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-ferment-real-')),runtime=path.join(tmp,'runtime'),data=path.join(tmp,'data');
 fs.mkdirSync(runtime);fs.mkdirSync(data,{mode:0o700});const {ALL}=require('../_server-files');
 for(const f of ALL)fs.cpSync(path.join(ROOT,f),path.join(runtime,f),{recursive:true});
 fs.copyFileSync(credential,path.join(data,'.alongside-antigravity.json'));fs.chmodSync(path.join(data,'.alongside-antigravity.json'),0o600);
 const token='real-ferment-'+crypto.randomBytes(16).toString('hex'),port=await freePort(),base=`http://127.0.0.1:${port}`;
 const child=spawn(process.execPath,[path.join(runtime,'alongside-bridge.js'),String(port)],{cwd:runtime,env:{...process.env,ALONGSIDE_DATA_DIR:data,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:'',NODE_PATH:path.join(ROOT,'node_modules')},stdio:['ignore','pipe','pipe']});
 let bridgeLog='',browser,db;child.stdout.on('data',d=>bridgeLog+=d.toString());child.stderr.on('data',d=>bridgeLog+=d.toString());
 const safe={model,provider:'Google Antigravity OAuth',outcomes:[],realModelCallsObserved:0};
 const api=async(route,body,method='GET')=>{const r=await fetch(base+route,{method,headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const x=await r.json();if(!r.ok)throw new Error(`API ${route} failed (${r.status}): ${x.error||'unknown'}`);return x;};
 const waitRun=async(uid,count,timeout=240000)=>{const end=Date.now()+timeout;while(Date.now()<end){const s=await api('/api/ferment?note_uid='+encodeURIComponent(uid));if(s.runs.length>=count)return s;await wait(1000);}throw new Error(`Timed out waiting for run ${count}`);};
 try{
   for(let i=0;i<150&&!await fetch(base).then(r=>r.ok).catch(()=>false);i++)await wait(100);
   if(child.exitCode!==null)throw new Error('Isolated bridge failed to start');
   const connection=await api('/api/antigravity/status');if(!connection.connected||connection.needsLogin)throw new Error('Copied Google OAuth account is not connected');
   const models=await api('/api/antigravity/models');if(!models.models?.some(m=>m.id===model))throw new Error('Live model unavailable in current OAuth catalog');
   browser=await tb.launchBrowser();const page=await browser.newPage({viewport:{width:1280,height:900}});await tb(page,token);await page.goto(base+'/alongside-notes.html',{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.__alongsidePM&&window.__alongsidePM.editor,{timeout:20000});await page.waitForTimeout(1200);
   const created=await page.evaluate(async()=>{await toolNewNote('隔离真实模型发酵验证');await setEditorHTML('<h1>隔离真实模型发酵验证</h1><p>我正在写一个关于长期记忆的故事。记忆中的细节会随着讲述而变化，但记录也会改变我们以后如何理解一段关系。我想区分保存事实与保存当时感受，并观察具体经历如何影响这种区分。</p><p>一个具体片段：多年后读到旧信，发现自己记得的是后来讲述过的版本，而不是信纸上的原句。</p>');await toolSaveNote(null,true);return {uid:state.noteUid,session:state.session};});
   const uid=created.uid;if(!uid)throw new Error('User-flow note creation returned no identity');
   await api('/api/model-config',{expected_version:0,config:{provider:'antigravity',model,max_tokens:2048,contextWindow:128000}},'POST');
   db=new DatabaseSync(path.join(data,'alongside.db'));db.exec('PRAGMA busy_timeout=5000');
   db.prepare("UPDATE notes SET updated_at='2025-01-01 00:00:00' WHERE user='owner' AND note_uid=?").run(uid);
   await page.evaluate(()=>{for(const id of ['welcomeDialog','roleSetupDialog']){const d=document.getElementById(id);if(d?.open)d.close();}const b=document.querySelector('#bubble');if(b)b.style.pointerEvents='none';});
   const section=page.locator('details').filter({has:page.locator('summary').filter({hasText:'后台发酵（离线认知循环）'})}).first();
   await page.locator('#referencesBtn').click({force:true});await page.waitForFunction(()=>!document.querySelector('#materialsPanel').hidden,{timeout:10000});await page.locator('#tasksTab').click({force:true});await section.locator('summary').click();
   await section.locator('select[aria-label="发酵模型"]').selectOption(model);await section.locator('select[aria-label="发酵间隔"]').selectOption('2');await section.locator('#fermentWeb').uncheck();await section.getByRole('button',{name:'开启后台发酵',exact:true}).click();
   await section.getByRole('button',{name:'刷新状态',exact:true}).waitFor();
   if(!(await api('/api/ferment?note_uid='+encodeURIComponent(uid))).config.enabled)throw new Error('Real user flow did not enable fermentation');
   let status=await waitRun(uid,1);safe.outcomes.push(status.runs[0].outcome);safe.realModelCallsObserved++;
   if(!status.config||['failed','circuit_open'].includes(status.runs[0].outcome))throw new Error('Initial live model cycle failed: '+JSON.stringify({outcome:status.runs[0].outcome,diagnostic:bridgeLog.split('\n').filter(x=>x.includes('[ferment] 循环失败')).slice(-1)[0]||''}));
   db.prepare("UPDATE note_ferment_config SET last_cycle_at=?,cycles_day='2000-01-01',cycles_count=0 WHERE user=? AND note_uid=?").run(Date.now()-3*3600000,'owner',uid);
   status=await waitRun(uid,2);safe.outcomes.push(status.runs[0].outcome);if(status.runs[0].outcome!=='no_new_evidence')throw new Error('Unchanged-evidence control did not short-circuit');
   await section.getByRole('button',{name:'刷新状态'}).click();await section.getByText('上次结果：暂无新证据：本轮未重复调用模型',{exact:true}).waitFor();
   // Counterfactual: remove only the cursor, leave the evidence unchanged.
   db.prepare("UPDATE note_ferment_config SET evidence_cursor='',evidence_windows=0,last_cycle_at=?,cycles_day='2000-01-01',cycles_count=0 WHERE user=? AND note_uid=?").run(Date.now()-3*3600000,'owner',uid);
   status=await waitRun(uid,3);safe.outcomes.push(status.runs[0].outcome);safe.realModelCallsObserved++;
   if(['no_new_evidence','failed','circuit_open'].includes(status.runs[0].outcome))throw new Error('Cursor-removal control did not reactivate real model path');
   // Independent positive control: edit durable companion memory and keep the cursor.
   const memory=await api('/api/companion-memory?note_uid='+encodeURIComponent(uid));
   await api('/api/companion-memory',{note_uid:uid,content:'新的陪伴者记忆：后来读旧信时，我发现记忆里的版本来自多次转述，而不是原文。',expected_version:memory.version},'POST');
   db.prepare("UPDATE notes SET updated_at='2025-01-01 00:00:00' WHERE user=? AND note_uid=?").run('owner',uid);
   db.prepare("UPDATE note_ferment_config SET last_cycle_at=?,cycles_day='2000-01-01',cycles_count=0 WHERE user=? AND note_uid=?").run(Date.now()-3*3600000,'owner',uid);
   status=await waitRun(uid,4);safe.outcomes.push(status.runs[0].outcome);safe.realModelCallsObserved++;
   if(['no_new_evidence','failed','circuit_open'].includes(status.runs[0].outcome))throw new Error('Memory-change control did not reactivate real model path');
   safe.browserObservedOutcomes=await page.evaluate(async uid=>{const r=await fetch('/api/ferment?note_uid='+encodeURIComponent(uid));const d=await r.json();return d.runs.slice(0,4).map(x=>x.outcome)},uid);
   if(JSON.stringify(safe.browserObservedOutcomes)!==JSON.stringify(safe.outcomes.slice().reverse()))throw new Error('Browser-visible history differs from persisted outcomes');
   safe.assertions=['real OAuth account and live model catalog','user selects model and enables fermentation through browser','real installed scheduler + provider path','no-new-evidence skips model and UI labels it','cursor-removal counterfactual restores model path','companion-memory edit restores model path','browser observes persisted outcomes'];
   const evidence=path.join(os.tmpdir(),'alongside-ferment-live-e2e-evidence.json');fs.writeFileSync(evidence,JSON.stringify(safe,null,2)+'\n',{mode:0o600});console.log('PASS real fermentation E2E: '+JSON.stringify(safe));console.log('Evidence: '+evidence);
 }finally{db?.close();await browser?.close().catch(()=>{});if(child.exitCode===null){child.kill('SIGTERM');await new Promise(r=>child.once('exit',r));}fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error('FAIL real fermentation E2E:',e.message);process.exitCode=1;});
