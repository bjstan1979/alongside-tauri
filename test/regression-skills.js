'use strict';
// Real isolated bridge, Chrome and generic subprocesses.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),{chromium}=require('playwright'),tb=require('./_tb');
const harness=require('./_harness');
(async()=>{
  const until=async(fn)=>{for(let i=0;i<250;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('condition timed out');};
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-skills-ui-')),home=path.join(tmp,'home');
  for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(js|css|html)$/.test(f)).concat(['vendor','bn-assets']))fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  for(const id of ['echo-skill','second-skill']){const dir=path.join(home,'.agents','skills',id);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+id+'\ndescription: 通用命令测试技能\n---\n运行 node -e 或 bash 命令验证技能。');}
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const token='skills-ui-fixture',base='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,HOME:home,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:''},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  const api=async(p,b)=>{const r=await fetch(base+'/api/'+p,{method:b===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});assert.equal(r.status,200,p);return r.json();};
  let browser;const errors=[];
  try{
    for(let i=0;i<200;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,50));}
    browser=await tb.launchBrowser();const page=await browser.newPage({viewport:{width:1280,height:1000}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());await page.goto(base);await tb.waitSettled(page);await page.evaluate(()=>setEditorHTML('<p>陪伴者的私人笔记，不可擅自公开。</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid);
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));await page.locator('#skillsTab').click();
    assert.deepEqual(await page.locator('.materials-tabs button').allTextContents(),require('../src/host/ui-structure.json').materialsTabs);
    await page.getByLabel('echo-skill',{exact:true}).check();await page.getByLabel('second-skill',{exact:true}).check();await page.locator('#skillSave').click();
    await page.waitForFunction(()=>document.querySelector('#skillSave')&&!document.querySelector('#skillSave').disabled);
    assert.deepEqual((await api('skills?note_uid='+uid)).config.enabled,['echo-skill','second-skill']);
    let round=0;const modelRequests=[];
    const tool=(name,args,id)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
    await page.route('**/api/chat/completions*',async r=>{const req=r.request().postDataJSON();modelRequests.push(req);round++;
      const message=round===1?{role:'assistant',content:'',tool_calls:[tool('list_skills',{},'s1'),tool('read_skill',{id:'echo-skill'},'s2'),tool('check_skill',{skill_id:'echo-skill',programs:['node','bash']},'s3')]}:round===2?{role:'assistant',content:'',tool_calls:[tool('run_skill_command',{skill_id:'echo-skill',program:'node',args:['-e','console.log("通用技能执行成功")']},'s4')]}:{role:'assistant',content:'命令已经准备好，尚未执行，等你确认。'};
      if(req.stream){if(message.tool_calls)message.tool_calls=message.tool_calls.map((t,index)=>({...t,index}));await r.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:message,finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{delta:{},finish_reason:message.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});}else await r.fulfill({json:{choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}]}});
    });
    await page.evaluate(async base=>{await saveModelConfig({base:base+'/v1',key:'fixture-model',model:'fixture'});document.querySelector('#settings').classList.remove('open');},base);
    /* 资料抽屉占右栏，聊天就在这里；本用例的目标是技能执行，先收起抽屉再说话。 */
    await page.evaluate(()=>document.dispatchEvent(new Event('alongside:close-materials')));
    await page.waitForFunction(()=>!document.body.classList.contains('materials-open'));
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill('请使用 echo-skill 的命令，验证本机程序能够运行。');await page.locator('#bSend').click();
    await page.waitForFunction(()=>!state.generating&&document.querySelector('#bThread').textContent.includes('等你确认'));await page.getByRole('button',{name:'确认运行',exact:true}).waitFor();
    fs.writeFileSync(path.join(tmp,'model-requests.json'),JSON.stringify(modelRequests,null,2));console.log('Artifacts:',tmp);
    const pending=(await api('skills/history?note_uid='+uid)).records[0];assert.equal(pending.status,'pending');assert.equal((await api('skills/run?note_uid='+uid+'&id='+pending.id)).stdout,'');
    await page.screenshot({path:path.join(tmp,'library-paper.png'),fullPage:true});await page.getByRole('button',{name:'确认运行',exact:true}).click();await until(async()=>{const current=await api('skills/history?note_uid='+uid);return current.records[0]?.status!=='pending';});
    const finished=await api('skills/run?note_uid='+uid+'&id='+pending.id+'&wait_ms=10000');assert.equal(finished.status,'completed');assert.match(finished.stdout,/通用技能执行成功/);
    await page.locator('#skillsTab').click();await page.waitForFunction(()=>document.querySelectorAll('#skillsBody .run-card').length>0);if(await page.locator('#skillsBody .skill-history').evaluate(e=>!e.open))await page.locator('#skillsBody .skill-history>summary').click();
    const completedCard=page.locator('#skillsBody .run-card').first();if(!(await completedCard.getAttribute('open')))await completedCard.locator('summary').click();await completedCard.getByRole('button',{name:'查看 / 刷新结果',exact:true}).click();await page.locator('#skillsBody').getByText('已完成 · 退出码 0',{exact:true}).waitFor();
    await page.locator('#skillPolicy').selectOption('auto');await page.locator('#skillSave').click();await page.waitForFunction(()=>document.querySelector('#skillSave')&&!document.querySelector('#skillSave').disabled);
    const auto=await page.evaluate(()=>TOOL_REGISTRY.run_skill_command.run({skill_id:'second-skill',program:'bash',args:['-c','printf "second-generic-skill"']}));
    const autoResult=await page.evaluate(id=>TOOL_REGISTRY.skill_command_status.run({id,wait_ms:10000}),auto.id);assert.equal(autoResult.stdout,'second-generic-skill');
    await page.locator('.document-actions > summary').click();await page.locator('.document-actions-menu #historyBtn').click();await page.locator('#historyExternal').click();const externalCard=page.locator('#externalHistoryRows .run-card').first();if((await externalCard.getAttribute('open'))===null)await externalCard.locator('summary').click();await externalCard.locator('button').last().click();await page.locator('#externalHistoryRows').getByText('second-generic-skill',{exact:true}).waitFor();await page.locator('#revisionClose').click();
    await page.evaluate(()=>document.body.dataset.theme='night');await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'library-night-mobile.png'),fullPage:true});await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});
    const recalled=await page.evaluate(()=>TOOL_REGISTRY.recall_skill_runs.run({q:'second-generic'}));assert.equal(recalled.records.length,1);
    const other=await api('notes',{title:'另一位陪伴者',session:'other-companion',content_md:''});await page.evaluate(id=>toolLoadNote(id),other.note_uid);const isolated=await api('skills?note_uid='+other.note_uid);assert.deepEqual(isolated.config.enabled,[]);assert.deepEqual((await api('skills/history?note_uid='+other.note_uid)).records,[]);
    await page.locator('#skillsTab').click();await page.getByLabel('echo-skill',{exact:true}).waitFor();assert.equal(await page.getByLabel('echo-skill',{exact:true}).isChecked(),false);
    assert.equal((await fetch(base+'/alongside-skills.js')).status,404);assert.equal((await fetch(base+'/api/skills?note_uid='+uid)).status,401);
    assert.deepEqual(errors,[]);console.log('PASS: skill library, real model tool loop, approval, two generic skills, command output and companion isolation; '+tmp);
  }finally{await browser?.close();if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}log.end();}
})().catch(e=>{console.error(e);process.exitCode=1;});
