'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-note-pages-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='note-pages-fixture';
  let child,browser,page;const requests=[],errors=[];
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.route('**/model/chat/completions',async route=>{
      const b=route.request().postDataJSON();requests.push(b);const text=b.messages.findLast(m=>m.role==='user')?.content||'',old=text.includes('请处理旧页内容'),fresh=text.includes('请安排后续内容');
      const prefix=old?'old-page':fresh?'fresh-page':'page-tool';
      const steps=old||fresh?[[old?'open_page':'new_page',old?{page_id:'page-1'}:{}],['read_workspace',{}],['edit_workspace',{reply:'已写入目标页',operations:[{op:'append',markdown:old?'Agent旧页补充验证':'Agent自主新页写入验证'}]}]]:[['new_page',{}]];
      const index=steps.findIndex((_,i)=>!b.messages.some(m=>m.tool_call_id===prefix+'-'+i));
      const step=index>=0&&(old||fresh||text.includes('请另起一页'))?steps[index]:null;
      const delta=step?{tool_calls:[{index:0,id:prefix+'-'+index,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}:{content:'仍在同一本笔记里，我们接着想。'};
      if(b.stream)await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta,finish_reason:step?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});
      else await route.fulfill({json:{choices:[{message:{role:'assistant',...delta},finish_reason:step?'tool_calls':'stop'}]}});
    });
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    const assertNav=async()=>{await page.waitForFunction(()=>{const p=document.querySelector('#pmHost').getBoundingClientRect(),a=document.querySelector('.page').getBoundingClientRect(),n=document.querySelector('.note-page-nav').getBoundingClientRect();return n.left>=p.right && Math.abs((n.top+n.bottom)/2-(Math.max(p.top,a.top)+Math.min(p.bottom,a.bottom))/2)<2;});};
    await assertNav();
    await page.evaluate(async()=>{await setEditorHTML('<h1>一本慢慢写的笔记</h1><p>第一页原文，不能丢。</p>');await toolSaveNote(null,true);await writeRevision({origin:'user',summary:'第一页原文'});});
    const identity=await page.evaluate(()=>({uid:state.noteUid,session:state.session}));
    const ask=async text=>{if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};
    await ask('请记住：我们的主题是自由与理解。');
    await page.locator('#notePageNext').click();await page.waitForFunction(()=>state.pageList.length===2&&!state.turningPage);const second=await page.evaluate(()=>state.pageId);
    assert.notEqual(second,'page-1');assert.equal(await page.locator('#noteName').innerText(),'一本慢慢写的笔记');assert.equal(await page.evaluate(()=>state.session),identity.session);assert.ok(!await page.evaluate(()=>noteToMarkdown().includes('第一页原文')));
    await page.keyboard.type('第二页独立的思考。');assert.match(await page.evaluate(()=>noteToMarkdown()),/第二页独立/);
    await page.evaluate(()=>toolSaveNote(null,true));await ask('接着刚才的话题。');assert.ok(requests.at(-1).messages.some(m=>JSON.stringify(m.content).includes('我们的主题是自由与理解')));assert.ok(requests.at(-1).messages[0].content.includes(second));
    const read=await page.evaluate(()=>readNotePage({page_id:'page-1'}));assert.match(read.content_md,/第一页原文/);assert.equal(await page.evaluate(()=>state.pageId),second);
    await page.locator('#notePagePrevious').click();await page.waitForFunction(()=>state.pageId==='page-1'&&!state.turningPage);assert.match(await page.evaluate(()=>noteToMarkdown()),/第一页原文/);assert.ok(!await page.evaluate(()=>noteToMarkdown().includes('第二页独立')));
    await page.locator('#notePageNext').click();await page.waitForFunction(p=>state.pageId===p&&!state.turningPage,second);assert.match(await page.evaluate(()=>noteToMarkdown()),/第二页独立/);
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.equal(await page.evaluate(()=>state.pageId),second);assert.match(await page.evaluate(()=>noteToMarkdown()),/第二页独立/);assert.equal(await page.evaluate(()=>state.workspaceConflict),undefined);
    const full=await page.evaluate(()=>wholeNoteMarkdown());assert.match(full,/第一页原文/);assert.match(full,/第二页独立/);assert.match(full,/\n\n---\n\n/);
    assert.ok((await api('notes/search',{q:'第二页独立'})).notes.some(n=>n.note_uid===identity.uid&&n.page_id===second));
    await page.route('**/api/notes',route=>route.request().method()==='POST'?route.fulfill({status:503,json:{error:'isolated save failure'}}):route.continue());
    const failed=await page.evaluate(()=>turnNotePage('create').then(()=>'',e=>e.message));assert.match(failed,/保存失败/);assert.equal(await page.evaluate(()=>state.pageId),second);assert.equal((await api('note-pages?note_uid='+identity.uid)).pages.length,2);await page.unroute('**/api/notes');
    console.log('PASS: real keyboard, independent pages, same session/history, silent old-page read, reload and full Markdown export');
    const readonly=await page.evaluate(()=>executeToolCall({function:{name:'new_page',arguments:'{}'}},{readOnly:true}));assert.equal(readonly.ok,false);
    await ask('请另起一页');assert.equal(await page.evaluate(()=>state.pageList.length),3);assert.equal(await page.evaluate(()=>state.session),identity.session);assert.ok(requests.at(-1).messages.some(m=>m.tool_call_id==='page-tool-0'));assert.ok(requests.at(-1).messages[0].content.includes(await page.evaluate(()=>state.pageId)));
    await page.evaluate(()=>toolSaveNote(null,true));
    const revs=await api('note-revisions?note_uid='+identity.uid+'&limit=100'),first=revs.revisions.find(r=>r.summary==='第一页原文');assert.equal(first.page_id,'page-1');assert.ok(revs.revisions.some(r=>r.page_id===second));
    const lastSecond=revs.revisions.find(r=>r.page_id===second),detail=await api('note-revisions/get?note_uid='+identity.uid+'&id='+lastSecond.id);assert.ok(!detail.prev_content_md?.includes('第一页原文'));
    // Restore another page must preserve the current page and all sibling docs.
    await page.evaluate(()=>setEditorHTML('<h1>第三页</h1><p>第三页保留内容</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    const third=await page.evaluate(()=>state.pageId);await page.evaluate(()=>turnNotePage('open','page-1'));await page.evaluate(async()=>{await setEditorHTML('<h1>一本慢慢写的笔记</h1><p>第一页的新改动</p>');await toolSaveNote(null,true);});await page.evaluate(id=>turnNotePage('open',id),third);
    const n=(await api('notes/get',{note_uid:identity.uid})).note;
    const restore=await api('note-revisions/restore',{note_uid:identity.uid,id:first.id,expected_version:n.version});assert.equal(restore.status,200);assert.equal(restore.note.page_id,'page-1');const after=await api('note-pages?note_uid='+identity.uid+'&full=1');assert.match(after.markdown,/第一页原文/);assert.ok(!after.markdown.includes('第一页的新改动'));assert.match(after.markdown,/第二页独立/);assert.match(after.markdown,/第三页保留内容/);
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.equal(await page.evaluate(()=>state.pageId),third);
    const foreign=(await api('users',{name:'pages_other'})).token;assert.equal((await api('note-pages?note_uid='+identity.uid,undefined,foreign)).status,404);
    assert.equal((await api('note-pages',{note_uid:identity.uid,action:'create',expected_version:0})).status,409);
    assert.equal((await api('notes',{note_uid:identity.uid,title:'old-client',session:identity.session,content_md:'overwrite',expected_version:n.version})).status,409);
    console.log('PASS: agent creates pages, read-only mode denies mutation, page-specific history, restore isolation, tenant/CAS/legacy-client fences');
    const run=async(name,args={},options={})=>page.evaluate(({name,args,options})=>executeToolCall({function:{name,arguments:JSON.stringify(args)}},options),{name,args,options});
    assert.equal((await run('open_page',{page_id:'page-1'},{readOnly:true})).ok,false);assert.equal(await page.evaluate(()=>state.pageId),third);
    assert.equal((await run('open_page',{})).ok,false);assert.equal((await run('open_page',{page_id:'missing-page'})).ok,false);assert.equal(await page.evaluate(()=>state.pageId),third);
    await page.evaluate(()=>localStorage.setItem('alongside.review','0'));
    await ask('请处理旧页内容');assert.equal(await page.evaluate(()=>state.pageId),'page-1');assert.match(await page.evaluate(()=>noteToMarkdown()),/Agent旧页补充验证/);
    await ask('请安排后续内容');assert.equal(await page.evaluate(()=>state.pageList.length),4);assert.match(await page.evaluate(()=>noteToMarkdown()),/Agent自主新页写入验证/);assert.equal(await page.evaluate(()=>state.session),identity.session);
    await page.evaluate(()=>toolSaveNote(null,true));const allPages=await api('note-pages?note_uid='+identity.uid+'&full=1');assert.match(allPages.markdown,/Agent旧页补充验证/);assert.match(allPages.markdown,/第二页独立/);assert.match(allPages.markdown,/第三页保留内容/);assert.match(allPages.markdown,/Agent自主新页写入验证/);
    const ledger=await api('note-revisions?note_uid='+identity.uid+'&limit=100');assert.ok(ledger.revisions.some(r=>r.origin==='agent'&&r.page_id==='page-1'&&r.tool_name==='edit_workspace'));
    const currentPage=await page.evaluate(()=>state.pageId),beforeNoop=await page.evaluate(()=>workspaceHTML());assert.equal((await run('open_page',{page_id:currentPage})).ok,true);assert.equal(await page.evaluate(()=>workspaceHTML()),beforeNoop);
    await page.evaluate(()=>localStorage.setItem('alongside.review','1'));await run('edit_workspace',{reply:'待审核',operations:[{op:'append',markdown:'待审核内容'}]});assert.equal((await run('open_page',{page_id:'page-1'})).ok,false);assert.equal((await run('new_page')).ok,false);await page.evaluate(()=>undoProposal());assert.ok(!await page.evaluate(()=>noteToMarkdown().includes('待审核内容')));
    console.log('PASS: model opens/reads/edits old page and independently creates/reads/writes new page; same session, scoped ledger, invalid/read-only/proposal guards');
    await page.evaluate(async()=>{await toolNewNote('另外一本');});await page.evaluate(uid=>toolLoadNote(uid),identity.uid);assert.equal(await page.evaluate(()=>state.session),identity.session);assert.match(await page.locator('#bThread').innerText(),/我们的主题是自由与理解/);
    if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();await page.screenshot({path:path.join(tmp,'pages-desktop.png'),fullPage:true});await page.evaluate(()=>document.body.dataset.theme='night');await page.screenshot({path:path.join(tmp,'pages-night.png'),fullPage:true});
    await page.setViewportSize({width:390,height:844});await assertNav();await page.screenshot({path:path.join(tmp,'pages-mobile.png'),fullPage:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.ok(await page.locator('#notePageNext').isVisible());
    assert.deepEqual(errors,[]);console.log('PASS: leave and return restores page/session; desktop/night/mobile controls');console.log('Evidence: '+tmp);
  }catch(e){console.error('Evidence: '+tmp);if(page)await page.screenshot({path:path.join(tmp,'failure.png')}).catch(()=>{});throw e;}
  finally{await browser?.close();child?.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
