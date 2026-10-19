'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),{chromium}=require('playwright'),tb=require('./_tb');
const harness=require('./_harness');
(async()=>{
 const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-command-ui-')),home=path.join(tmp,'home');
 for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(js|css|html)$/.test(f)).concat(['vendor','bn-assets']))fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
 fs.mkdirSync(path.join(home,'.agents'),{recursive:true});fs.writeFileSync(path.join(home,'.agents','commands.json'),JSON.stringify([{id:'echo',name:'Echo CLI',description:'用 node 输出结果，不需要技能文件',program:process.execPath,runtime:'native'}]));
 const portable=path.join(tmp,'portable');fs.mkdirSync(path.join(portable,'cli','hello'),{recursive:true});fs.writeFileSync(path.join(portable,'cli','hello','hello.exe'),'#!/bin/sh\nprintf portable-ui\n',{mode:0o755});
 const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});}),base='http://127.0.0.1:'+port,token='commands-fixture';
 const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,HOME:home,PORTABLE_EXECUTABLE_DIR:portable,ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:''},stdio:['ignore','pipe','pipe']});const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
 const api=async(p,b)=>{const r=await fetch(base+'/api/'+p,{method:b===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});assert.equal(r.status,200,p);return r.json();};
 let browser;const errors=[];
 try{
  for(let i=0;i<200;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,50));}
  browser=await tb.launchBrowser();const page=await browser.newPage({viewport:{width:1280,height:1000}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);await page.goto(base);await tb.waitSettled(page);
  await page.evaluate(()=>toolSaveNote(null,true));const uid=await page.evaluate(()=>state.noteUid);
  assert.ok((await api('skills/commands?note_uid='+uid)).templates.some(t=>t.name==='Echo CLI'),'fixture CLI must be discovered');
  // Tool sections are collapsed by default; exercise the visible summary controls.
  await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-commands')));await page.locator('#commandsBody summary').filter({hasText:/^发现的本机工具（/}).click();await page.getByRole('button',{name:'添加 Echo CLI',exact:true}).click();
  await page.locator('#commandSave').click();await page.waitForFunction(()=>document.querySelector('#commandSave')&&!document.querySelector('#commandSave').disabled);
  assert.equal((await api('skills/commands?note_uid='+uid)).config.tools[0].policy,'ask');
  /* 侧栏统一到 13px 级正文尺度：说明文字一律小于正文，且全栏同一档。 */
  const helpSizes=await page.locator('#commandsBody .materials-help').evaluateAll(nodes=>[...new Set(nodes.map(n=>parseFloat(getComputedStyle(n).fontSize)))]);
  assert.ok(helpSizes.every(size=>size>=11&&size<=13.5),'说明文字在侧栏尺度内：'+JSON.stringify(helpSizes));
  await page.screenshot({path:path.join(tmp,'commands-paper.png'),fullPage:true});
  await page.evaluate(()=>document.body.dataset.theme='night');await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'commands-mobile.png'),fullPage:true});await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});
  await page.setViewportSize({width:1280,height:900});
  await page.setViewportSize({width:1280,height:1000});await page.evaluate(()=>document.body.dataset.theme='paper');
  let round=0;const requests=[];const call=(name,args)=>({id:'cli-'+round,type:'function',function:{name,arguments:JSON.stringify(args)}});
  await page.route('**/api/chat/completions*',async r=>{const req=r.request().postDataJSON();requests.push(req);round++;
   const message=round===1?{role:'assistant',content:'',tool_calls:[call('list_command_tools',{})]}:round===2?{role:'assistant',content:'',tool_calls:[call('run_command_tool',{tool_id:'echo',args:['-e','console.log("独立CLI成功")']})]}:{role:'assistant',content:'命令等待确认，尚未执行。'};
   if(req.stream){if(message.tool_calls)message.tool_calls=message.tool_calls.map((t,index)=>({...t,index}));await r.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:message,finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{delta:{},finish_reason:message.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});}else await r.fulfill({json:{choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}]}});
  });
  await page.evaluate(async base=>{await saveModelConfig({base:base+'/v1',key:'fixture',model:'fixture'});document.querySelector('#settings').classList.remove('open');},base);
  /* Commands live in the materials drawer; close it so the chat bubble is reachable. */
  await page.evaluate(()=>document.dispatchEvent(new Event('alongside:close-materials')));await page.waitForFunction(()=>!document.body.classList.contains('materials-open'));
  if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill('请用 Echo CLI 输出验证结果。');await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&document.querySelector('#bThread').textContent.includes('尚未执行'));
  const pending=(await api('skills/history?note_uid='+uid+'&kind=command')).records[0];assert.equal(pending.status,'pending');assert.equal((await api('skills/run?note_uid='+uid+'&id='+pending.id)).stdout,'');
  await page.getByRole('button',{name:'确认运行',exact:true}).click();const done=await api('skills/run?note_uid='+uid+'&id='+pending.id+'&wait_ms=10000');assert.equal(done.exit_code,0);assert.equal(done.stdout,'独立CLI成功\n');
  await page.locator('#commandsBody').getByRole('button',{name:'刷新命令工具',exact:true}).click();await page.locator('#commandsBody summary').filter({hasText:'执行记录'}).click();await page.locator('#commandsBody .run-card > summary').click();await page.locator('#commandsBody').getByRole('button',{name:'查看 / 刷新结果',exact:true}).click();await page.getByText('独立CLI成功',{exact:true}).waitFor();
  const modelTools=requests[0].tools.map(t=>t.function.name);assert.ok(modelTools.includes('run_command_tool'));assert.ok(requests.some(r=>r.messages.some(m=>m.role==='tool'&&m.content.includes('Echo CLI'))));
  await page.reload();await tb.waitSettled(page);await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-commands')));await page.locator('#commandsBody summary').filter({hasText:/^已配置命令（/}).click();await page.locator('.command-card').waitFor();assert.equal(await page.locator('.command-card [name=program]').inputValue(),process.execPath);
  await page.locator('#commandsBody summary').filter({hasText:/^发现的本机工具（/}).click();await page.getByRole('button',{name:'添加 hello.exe · 便携目录',exact:true}).click();await page.locator('#commandSave').click();await page.waitForFunction(()=>document.querySelectorAll('.command-card').length===2&&!document.querySelector('#commandSave').disabled);
  const local=(await api('skills/commands?note_uid='+uid)).config.tools.find(t=>t.program.startsWith('portable:'));assert.equal(local.program,'portable:cli/hello/hello.exe');assert.equal(local.policy,'ask');
  const queued=await api('skills/commands/run',{note_uid:uid,tool_id:local.id,args:[]});await api('skills/approve',{note_uid:uid,id:queued.id});const localDone=await api('skills/run?note_uid='+uid+'&id='+queued.id+'&wait_ms=10000');assert.equal(localDone.stdout,'portable-ui');
  assert.equal(fs.existsSync(path.join(home,'.agents','skills')),false);assert.deepEqual(errors,[]);console.log('PASS: independent CLI template/configuration, model tool registration/invocation, approval, real subprocess output, reload, paper/night/mobile; '+tmp);
 }finally{await browser?.close();child.kill('SIGTERM');}
})().catch(e=>{console.error(e);process.exitCode=1});
