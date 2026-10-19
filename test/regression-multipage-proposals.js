#!/usr/bin/env node
'use strict';
/* ⚠️ 当前不可运行（登记为待重写，不属于 test:chain）。
   63aae8f 引入「待审提案期间禁止翻页/新建页」的产品规则后，本脚本在同一轮里
   open_page → edit_workspace → open_page 的步骤序列会撞上该守卫并返回
   「请先应用或撤销当前修改，再翻页或新建页」。脚本断言的旧行为（提案期间仍可
   继续翻页）已被有意废弃，因此它现在稳定失败，而不是环境抖动。
   若要恢复：改写 steps 序列为先应用/撤销再翻页，或改测「跨页提案在逐页应用后
   仍保持独立暂存」这一现行契约。参见 docs/README.md「手动验收素材」。
   现状记录：2026-10-19 复跑，第 2 步 open_page 返回 ok:false。
   Bash: node test/regression-multipage-proposals.js */
// Shared actual-bridge/browser harness. Does not build or patch production.
// node test/regression-multipage-proposals.js
// node test/regression-multipage-proposals.js --control [frozen Git ref]
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const assert=require('node:assert/strict'),{spawn,execFileSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite'),tb=require('./_tb');
const FROZEN_HEAD='d23f6e047877ea3ca15faeafcfba0d6daf2c6728';
const fixtures=[
 {title:'Synthetic ALPHA',before:'ALPHA marker: The orchard is beutiful.',after:'ALPHA marker: The orchard is beautiful.'},
 {title:'Synthetic BETA',before:'BETA marker: The notebook is seperate.',after:'BETA marker: The notebook is separate.'},
 {title:'Synthetic GAMMA',before:'GAMMA marker: We will recieve the parcel.',after:'GAMMA marker: We will receive the parcel.'}
];
const snapshot=n=>({title:n.title,content_md:n.content_md,content_html:n.content_html??null,content_json:n.content_json??null});
async function run({real=false,cfg=null,controlRef=null}={}){
 const oldUmask=process.umask(0o077),root=path.resolve(__dirname,'..');
 const runtime=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-multipage-runtime-'));
 const evidenceDir=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-multipage-evidence-'));
 fs.chmodSync(runtime,0o700);fs.chmodSync(evidenceDir,0o700);
 // Never retain request/response bodies, credentials, prompts, documents or chat payloads.
 const evidence={mode:controlRef?'frozen-control':real?'real':'deterministic',model:real?cfg.model:'synthetic',controlRef,checks:[],modelRequests:0,reviewRequestsBeforeHuman:0,toolNames:[],runtimeRemoved:false,pass:false};
 let child,browser,page,phase='prepare';const errors=[],responseReads=[];
 const sanitize=value=>{
  let text=String(value??'');
  for(const secret of [cfg?.key,cfg?.base].filter(Boolean))text=text.split(secret).join('[REDACTED]');
  return text.replace(/https?:\/\/[^\s<>"']+/g,'[URL]').replace(/Bearer\s+\S+/gi,'Bearer [REDACTED]').replace(/(?:sk-|AIza)[A-Za-z0-9_-]+/g,'[REDACTED]').replace(/\u001b\[[0-9;]*m/g,'').slice(0,1800);
 };
 evidence.httpResponses=[];evidence.modelResponses=[];evidence.failedTools=[];
 const check=name=>evidence.checks.push(name);
 try{
  if(controlRef){
   const archive=execFileSync('git',['archive',controlRef],{cwd:root,maxBuffer:256*1024*1024});
   execFileSync('tar',['-x','-C',runtime],{input:archive,maxBuffer:1024*1024});
  }else for(const file of require('./_server-files').ALL)fs.cpSync(path.join(root,file),path.join(runtime,file),{recursive:true});
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const base='http://127.0.0.1:'+port,token='synthetic-multipage-fixture';
  const api=async(p,body)=>{const response=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:response.status,...await response.json()};};
  child=spawn(process.execPath,[path.join(runtime,'alongside-bridge.js'),String(port)],{cwd:runtime,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:'',ALONGSIDE_HTTP_DISABLED:'0',ALONGSIDE_HTTPS_PORT:''},stdio:'ignore'});
  let started=false;
  for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false)){started=true;break;}await new Promise(r=>setTimeout(r,100));}
  assert.ok(started,'isolated bridge did not become ready');
  if(real){const configured=await api('model-config',{expected_version:0,config:{...cfg,max_tokens:4096}});assert.equal(configured.status,200,'model configuration failed');}
  browser=await tb.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});
  page.on('pageerror',error=>errors.push(sanitize(error.message)));
  page.on('response',response=>{
   const pathname=new URL(response.url()).pathname;
   if(response.status()>=400)evidence.httpResponses.push({endpoint:pathname.startsWith('/api/')?pathname:'model',status:response.status()});
   if(!pathname.endsWith('/chat/completions'))return;
   const record={status:response.status(),finishReasons:[],toolNames:[],bodyState:'pending'};evidence.modelResponses.push(record);
   responseReads.push(response.text().then(text=>{
    record.bodyState='read';const objects=[];
    if(text.trim().startsWith('{')){try{objects.push(JSON.parse(text));}catch{record.bodyState='unparseable';}}
    else for(const line of text.split('\n'))if(line.startsWith('data: ')&&line.slice(6).trim()!=='[DONE]'){try{objects.push(JSON.parse(line.slice(6)));}catch{record.bodyState='unparseable';}}
    for(const object of objects){
     if(object.error)record.error=sanitize(typeof object.error==='string'?object.error:object.error.message||object.error.code||'provider error');
     for(const choice of object.choices||[]){
      if(choice.finish_reason&&!record.finishReasons.includes(choice.finish_reason))record.finishReasons.push(choice.finish_reason);
      for(const call of (choice.delta||choice.message||{}).tool_calls||[])if(call.function?.name){record.toolNames.push(call.function.name);if(real)evidence.toolNames.push(call.function.name);}
     }
    }
   },()=>{record.bodyState='unavailable';}));
  });
  await tb(page,token);
  if(!real)await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'synthetic',model:'fixture'})));
  // Fail closed: the deterministic/control runners must never reach a real provider.
  if(!real)await page.route(/^https?:\/\//,route=>new URL(route.request().url()).origin===base?route.fallback():route.abort());
  let humanReviewStarted=false;
  page.on('request',request=>{
   const pathname=new URL(request.url()).pathname;
   if(pathname.endsWith('/chat/completions'))evidence.modelRequests++;
   if(!humanReviewStarted&&request.method()==='POST'&&pathname.startsWith('/api/note-proposals')){
    let action;try{action=request.postDataJSON()?.action;}catch{}
    if(['apply','discard'].includes(action)||/^\/api\/note-proposals\/(apply|discard)$/.test(pathname))evidence.reviewRequestsBeforeHuman++;
   }
  });
  await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);
  const tool=async(name,args={})=>{
   const result=await page.evaluate(({name,args})=>executeToolCall({function:{name,arguments:JSON.stringify(args)}}),{name,args});
   if(result.ok===false)evidence.failedTools.push({name,error:sanitize(result.error||result.summary||'tool returned ok:false')});
   return result;
  };
  const open=async id=>{
   await page.waitForFunction(()=>!state.turningPage&&!state.switchingWorkspace&&!state.generating,null,{timeout:20000});
   const result=await tool('open_page',{page_id:id});
   assert.equal(result.ok,true,'open_page must work without approval');
   await page.waitForFunction(id=>state.pageId===id&&!state.turningPage&&!state.switchingWorkspace,id,{timeout:20000});
  };
  phase='seed synthetic pages';
  const ids=[];
  for(let i=0;i<3;i++){
   if(i){const r=await tool('new_page');assert.equal(r.ok,true,'fixture new_page');}
   await page.evaluate(async f=>{await setEditorHTML('<h1>'+f.title+'</h1><p>'+f.before+'</p>');await toolSaveNote(null,true);},fixtures[i]);
   ids.push(await page.evaluate(()=>state.pageId));
  }
  const uid=await page.evaluate(()=>state.noteUid),session=await page.evaluate(()=>state.session);
  const canonical=async id=>{const r=await api('note-pages?note_uid='+encodeURIComponent(uid)+'&page_id='+encodeURIComponent(id));assert.equal(r.status,200);return r.note;};
  const proposals=async id=>{const r=await api('note-proposals?note_uid='+encodeURIComponent(uid)+(id?'&page_id='+encodeURIComponent(id):''));assert.equal(r.status,200,'durable proposals endpoint');assert.ok(Array.isArray(r.proposals));return r.proposals;};
  const originals=await Promise.all(ids.map(async id=>snapshot(await canonical(id))));
  await open(ids[0]);await page.evaluate(async()=>savePreference('review',true));
  if(controlRef){
   phase='frozen baseline control';
   assert.equal((await tool('edit_workspace',{operations:[{op:'append',markdown:'CONTROL pending draft'}]})).ok,true);
   const blocked=await tool('open_page',{page_id:ids[1]});
   assert.equal(blocked.ok,false,'frozen baseline must exhibit the pending-proposal navigation blockade');
   assert.equal(await page.evaluate(()=>state.pageId),ids[0]);
   assert.deepEqual(snapshot(await canonical(ids[0])),originals[0]);
   check('frozen HEAD: pending proposal prevents next existing page, original unchanged');
   evidence.pass=true;return evidence;
  }
  // Browser-hook edits use real TOOL_REGISTRY dispatch; mock chat uses the actual continuation loop.
  const readEdit=async(i,append=false)=>{
   const block=append?null:await page.evaluate(text=>blocksSignature().find(b=>b.text.includes(text)),fixtures[i].before);
   if(!append)assert.ok(block,'fixture paragraph block found');
   return tool('edit_workspace',{reply:'Synthetic correction',operations:append?[{op:'append',markdown:'ALPHA second edit retained.'}]:[{op:'replace_text',target_id:block.id,find_text:fixtures[i].before,text:fixtures[i].after}]});
  };
  let steps=[],stepIndex=0,toolResultCount=0;
  if(!real){
   // Initial block IDs come from the fixtures. Later reads still execute before each edit.
   const blockIds=[];for(let i=0;i<3;i++){await open(ids[i]);blockIds.push(await page.evaluate(text=>blocksSignature().find(b=>b.text.includes(text)).id,fixtures[i].before));}
   await open(ids[0]);
   for(let i=0;i<3;i++)steps.push(['open_page',{page_id:ids[i]}],['read_workspace',{}],['edit_workspace',{reply:'Synthetic typo corrected',operations:[{op:'replace_text',target_id:blockIds[i],find_text:fixtures[i].before,text:fixtures[i].after}]}]);
   steps.push(['open_page',{page_id:ids[0]}],['read_workspace',{}],['set_title',{title:'Synthetic ALPHA reviewed'}],['edit_workspace',{operations:[{op:'append',markdown:'ALPHA second edit retained.'}]}],['save_note',{}],['open_page',{page_id:ids[2]}]);
   await page.route('**/api/chat/completions*',async route=>{
    const body=route.request().postDataJSON();
    // Validate each latest tool result before advancing, even when history projects tool IDs.
    const result=body.messages.findLast(m=>m.role==='tool');
    if(stepIndex>0){assert.ok(result,'actual continuation includes previous tool result');const parsed=JSON.parse(result.content);assert.equal(parsed.ok,true,'continuation tool returned failure: '+result.content.slice(0,600));toolResultCount++;}
    const step=steps[stepIndex++];if(step)evidence.toolNames.push(step[0]);
    const delta=step?{tool_calls:[{index:0,id:'multipage-'+stepIndex,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}:{content:'All three existing pages are staged. Review each page after this response.'};
    if(body.stream)await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta,finish_reason:step?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});
    else await route.fulfill({json:{choices:[{message:{role:'assistant',...delta},finish_reason:step?'tool_calls':'stop'}]}});
   });
  }
  const baselineRevisions=await api('note-revisions?note_uid='+encodeURIComponent(uid)+'&limit=100');
  assert.equal(baselineRevisions.status,200);
  const revisionMeta=r=>({seq:r.seq,page_id:r.page_id,tool_name:r.tool_name,origin:r.origin});
  evidence.fixtureAgentRevisions=baselineRevisions.revisions.filter(r=>r.origin==='agent').map(revisionMeta);
  const baselineSeq=Math.max(0,...baselineRevisions.revisions.map(r=>r.seq));evidence.baselineRevisionSeq=baselineSeq;
  phase='single actual chat turn';
  if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
  await page.locator('#bInput').fill('Correct the one spelling typo on EACH of the THREE EXISTING pages of this synthetic notebook: ALPHA beutiful→beautiful, BETA seperate→separate, GAMMA recieve→receive. Read/open each existing page and use edit_workspace. Preserve every marker and all other text. Also change page ALPHA title to Synthetic ALPHA reviewed and append exactly one paragraph: ALPHA second edit retained. Do these as separate body/title/body edits on ALPHA so they merge. Complete every page in this ONE response without asking me to Apply or continue. Do not create pages or apply/discard proposals. I will review each page after you finish.');
  await page.locator('#bSend').click();
  await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value,null,{timeout:real?600000:120000});
  await Promise.all(responseReads);
  if(!real){assert.equal(stepIndex,steps.length+1,'all tool steps plus final response, no continue');assert.equal(toolResultCount,steps.length);}
  assert.ok(evidence.modelRequests>0,'chat used configured completion transport');
  assert.equal(evidence.reviewRequestsBeforeHuman,0,'no apply/discard requests during generation');
  assert.equal(await page.evaluate(()=>state.session),session);
  assert.equal(await page.evaluate(()=>state.pageList.length),3,'no extra pages');
  let pending=await proposals();assert.equal(pending.length,3,'one proposal per existing page');
  for(let i=0;i<3;i++){
   const p=pending.find(p=>p.page_id===ids[i]);assert.ok(p);assert.deepEqual(p.base,originals[i],'original base preserved through edits');assert.ok(p.draft.content_md.includes(fixtures[i].after),'correct per-page draft');assert.ok(!p.draft.content_md.includes(fixtures[i].before),'typo removed');assert.deepEqual(snapshot(await canonical(ids[i])),originals[i],'no implicit approval');
   for(let j=0;j<3;j++)if(j!==i)assert.ok(!p.draft.content_md.includes(fixtures[j].after),'no cross-page content leakage');
  }
  const alpha=pending.find(p=>p.page_id===ids[0]);assert.equal(alpha.draft.title,'Synthetic ALPHA reviewed');assert.equal(alpha.draft.content_md.split('ALPHA second edit retained.').length-1,1);assert.ok(alpha.proposal_version>1,'same-page changes merged');
  check('single completed turn stages three distinct original-base drafts; title/body merge');
  if(!real){
   phase='second independent synthetic chat turn';
   const prior=(await proposals(ids[0]))[0];
   steps=[['open_page',{page_id:ids[0]}],['read_workspace',{}],['edit_workspace',{operations:[{op:'append',markdown:'ALPHA CROSS TURN pending marker.'}]}],['save_note',{}]];
   stepIndex=0;toolResultCount=0;
   await page.locator('#bInput').fill('A second independent request: append ALPHA CROSS TURN pending marker. to existing ALPHA pending draft, keeping prior edits. Do not apply or discard.');
   await page.locator('#bSend').click();
   await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value,null,{timeout:120000});
   assert.equal(stepIndex,steps.length+1,'second turn completes without continue');assert.equal(toolResultCount,steps.length);
   const next=(await proposals(ids[0]))[0];assert.equal(next.proposal_id,prior.proposal_id);assert.deepEqual(next.base,prior.base);assert.ok(next.proposal_version>prior.proposal_version);
   assert.ok(next.draft.content_md.includes('ALPHA CROSS TURN pending marker.'));assert.ok(next.draft.content_md.includes('ALPHA second edit retained.'));
   for(let i=0;i<3;i++)assert.deepEqual(snapshot(await canonical(ids[i])),originals[i],'second turn leaves official originals unchanged');
   assert.equal((await proposals()).length,3);assert.equal(evidence.reviewRequestsBeforeHuman,0);
   check('second independent chat turn merges pending draft: same identity/base, advanced version, originals unchanged');
  }
  phase='autosave and reload';
  await page.waitForTimeout(5500);
  for(let i=0;i<3;i++)assert.deepEqual(snapshot(await canonical(ids[i])),originals[i],'5-second autosave must stage, not apply');
  const beforeReload=await proposals(),current=await page.evaluate(()=>state.pageId);
  await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);await page.locator('#proposalBar.show').waitFor();
  assert.equal(await page.evaluate(()=>state.pageId),current);assert.equal((await proposals()).length,3);
  for(const p of beforeReload){const reloaded=(await proposals(p.page_id))[0];assert.equal(reloaded.proposal_id,p.proposal_id);assert.deepEqual(reloaded.base,p.base);assert.deepEqual(reloaded.draft,p.draft);}
  check('autosave does not approve; reload restores current bar and durable drafts');
  const preHumanRevisions=await api('note-revisions?note_uid='+encodeURIComponent(uid)+'&limit=100');
  assert.equal(preHumanRevisions.status,200);
  const taskRevisions=preHumanRevisions.revisions.filter(r=>r.seq>baselineSeq);
  const draftMarkers=[...fixtures.map(f=>f.after),'ALPHA second edit retained.','ALPHA CROSS TURN pending marker.','Synthetic ALPHA reviewed'];
  const offenders=taskRevisions.filter(r=>r.origin==='agent'||draftMarkers.some(marker=>String(r.content_md||'').includes(marker)||String(r.content_json||'').includes(marker)));
  evidence.preHumanRevisionOffenders=offenders.map(revisionMeta);
  assert.ok(!taskRevisions.some(r=>r.origin==='agent'),'no task agent revision exists before human review');
  assert.ok(!taskRevisions.some(r=>draftMarkers.some(marker=>String(r.content_md||'').includes(marker)||String(r.content_json||'').includes(marker))),'task system revisions contain no staged draft marker');
  check('pre-human revisions contain no agent attribution or staged draft marker');
  phase='preview navigation';
  for(const i of [2,0,1,2]){
   await open(ids[i]);await page.locator('#proposalBar.show').waitFor();assert.ok((await page.evaluate(()=>noteToMarkdown())).includes(fixtures[i].after));
   const preview=await page.evaluate(()=>workspaceHTML()),identity=(await proposals(ids[i]))[0];
   await open(ids[i]);assert.equal(await page.evaluate(()=>workspaceHTML()),preview);assert.equal((await proposals(ids[i]))[0].proposal_id,identity.proposal_id,'same-page navigation idempotent');
  }
  assert.equal(evidence.reviewRequestsBeforeHuman,0,'autosave/reload/navigation must never apply/discard');
  phase='out-of-order human review';humanReviewStarted=true;
  // Review 3, then 2, then 1, using real UI buttons only AFTER the response.
  for(const [i,action] of [[2,'apply'],[1,'discard'],[0,'apply']]){
   await open(ids[i]);await page.locator('#proposalBar.show .'+(action==='apply'?'pb-apply':'pb-undo')).click();
   await page.waitForFunction(()=>!activeProposal,null,{timeout:15000});
   const n=await canonical(ids[i]);
   if(action==='discard')assert.deepEqual(snapshot(n),originals[i],'discard only this page');else assert.ok(n.content_md.includes(fixtures[i].after));
   assert.equal((await proposals()).length,action==='apply'&&i===2?2:i===1?1:0);
  }
  assert.equal((await canonical(ids[0])).title,'Synthetic ALPHA reviewed');
  assert.ok((await canonical(ids[0])).content_md.includes('ALPHA second edit retained.'));
  assert.equal((await canonical(ids[2])).title,originals[2].title);
  const revisions=await api('note-revisions?note_uid='+encodeURIComponent(uid)+'&limit=100');assert.equal(revisions.status,200);
  for(const i of [0,2])assert.ok(revisions.revisions.some(r=>r.origin==='agent'&&r.page_id===ids[i]&&['edit_workspace','set_title'].includes(r.tool_name)&&r.turn_id),'applied page-specific agent attribution');
  assert.ok(!revisions.revisions.some(r=>r.seq>baselineSeq&&r.origin==='agent'&&r.page_id===ids[1]),'discarded page has no task agent revision');
  check('human out-of-order apply/discard/apply commits only target pages with attribution');
  if(!real){
   phase='target-only CAS edges';
   // Direct fixture DB writes represent another client changing canonical content, not a mocked API.
   const externalEdit=(id,text)=>{const db=new DatabaseSync(path.join(runtime,'alongside.db'));try{if(id==='page-1')db.prepare('UPDATE notes SET content_md=?,version=version+1 WHERE note_uid=?').run(text,uid);else{db.prepare('UPDATE note_pages SET content_md=? WHERE note_uid=? AND page_id=?').run(text,uid,id);db.prepare('UPDATE notes SET version=version+1 WHERE note_uid=?').run(uid);}}finally{db.close();}};
   await open(ids[0]);assert.equal((await readEdit(0,true)).ok,true);
   const identity=(await proposals(ids[0]))[0];externalEdit(ids[1],'BETA external unrelated change');
   const applied=await api('note-proposals/apply',{note_uid:uid,page_id:ids[0],proposal_id:identity.proposal_id,expected_proposal_version:identity.proposal_version});assert.equal(applied.status,200,'unrelated page change permits apply');
   await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
   await open(ids[2]);assert.equal((await tool('edit_workspace',{operations:[{op:'append',markdown:'GAMMA conflict draft'}]})).ok,true);
   const stale=(await proposals(ids[2]))[0];externalEdit(ids[2],'GAMMA external target change');
   const rejected=await api('note-proposals/apply',{note_uid:uid,page_id:ids[2],proposal_id:stale.proposal_id,expected_proposal_version:stale.proposal_version});assert.equal(rejected.status,409,'changed target rejects stale base');
   assert.deepEqual((await proposals(ids[2]))[0],stale,'conflict preserves full proposal');assert.equal((await canonical(ids[2])).content_md,'GAMMA external target change');
   const discarded=await api('note-proposals/discard',{note_uid:uid,page_id:ids[2],proposal_id:stale.proposal_id,expected_proposal_version:stale.proposal_version});assert.equal(discarded.status,200);assert.equal((await canonical(ids[2])).content_md,'GAMMA external target change');
   check('unrelated-page changes permit apply; stale target rejects CAS and preserves proposal');
   await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);await open(ids[0]);
   assert.equal((await tool('edit_workspace',{operations:[{op:'append',markdown:'ALPHA pending while creating a new page'}]})).ok,true);
   const beforeNew=snapshot(await canonical(ids[0])),newPending=(await proposals(ids[0]))[0];
   assert.equal((await tool('new_page')).ok,true,'new_page allowed with pending old-page proposal');
   assert.deepEqual(snapshot(await canonical(ids[0])),beforeNew,'creating page must not approve previous page');
   assert.equal((await proposals(ids[0]))[0].proposal_id,newPending.proposal_id);
   await open(ids[0]);await page.locator('#proposalBar.show .pb-undo').click();await page.waitForFunction(()=>!activeProposal);
   check('new_page parks pending proposal without approval; existing-page preview still reviewable');
  }
  assert.deepEqual(errors,[]);check('no browser page errors');evidence.pass=true;return evidence;
 }catch(error){
  evidence.failurePhase=phase;evidence.errorName=error.name;evidence.error=sanitize(error.message);
  if(error.operator)evidence.assertionOperator=error.operator;
  for(const key of ['actual','expected'])if(['boolean','number'].includes(typeof error[key]))evidence[key]=error[key];
  if(page&&!page.isClosed()){
   try{
    const visible=await page.evaluate(()=>({generating:!!state.generating,answerCount:document.querySelectorAll('#bThread .b-msg.ai').length,errors:[...document.querySelectorAll('.toast,.tool-error,.error-message,#bThread .b-msg.ai')].filter(e=>e.getBoundingClientRect().width&&/失败|错误|未接入|拒绝|error|failed|unauthorized|forbidden|rate limit/i.test(e.innerText||'')).map(e=>(e.innerText||'').slice(0,500)).slice(-3)}));
    evidence.browser={generating:visible.generating,answerCount:visible.answerCount,errors:visible.errors.map(sanitize)};
   }catch{evidence.browser={unavailable:true};}
  }
  evidence.pageErrors=errors;
  if(!real)console.error(error.stack);else console.error(evidence.errorName+': '+evidence.error);
  throw error;
 }
 finally{
  try{await browser?.close();}finally{
   if(child&&child.exitCode===null){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();await exited;}
   fs.rmSync(runtime,{recursive:true,force:true});evidence.runtimeRemoved=!fs.existsSync(runtime);
   fs.writeFileSync(path.join(evidenceDir,'evidence.json'),JSON.stringify(evidence,null,2),{mode:0o600});fs.chmodSync(path.join(evidenceDir,'evidence.json'),0o600);process.umask(oldUmask);
   console.log((evidence.pass?'PASS':'FAIL')+' multipage proposals ('+evidence.mode+'); evidence='+evidenceDir+'; runtime removed='+evidence.runtimeRemoved);
  }
 }
}
module.exports={run,FROZEN_HEAD};
if(require.main===module){const control=process.argv.indexOf('--control');run({controlRef:control>=0?(process.argv[control+1]||FROZEN_HEAD):null}).catch(()=>{console.error('Regression failed; see sanitized evidence failurePhase.');process.exitCode=1;});}
