'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-note-pages-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='note-pages-fixture';
  let child,browser,page;const requests=[],errors=[];
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await tb.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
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
    const assertNav=async()=>{await page.waitForFunction(()=>{const p=document.querySelector('#pmHost').getBoundingClientRect(),a=document.querySelector('.page').getBoundingClientRect(),n=document.querySelector('.note-page-nav').getBoundingClientRect();const gap=n.left-p.right;return Math.abs(gap-8)<=1 && n.right<=innerWidth+1 && Math.abs((n.top+n.bottom)/2-(Math.max(p.top,a.top)+Math.min(p.bottom,a.bottom))/2)<2;});};
    await assertNav();
    // A paper-only transform transition does not resize #pmHost. The page rail must follow it
    // throughout the animation and settle at the new edge without a scroll/resize nudge.
    const railMotion=await page.evaluate(async()=>{
      const paper=document.querySelector('#pmHost'),area=document.querySelector('.page'),nav=document.querySelector('.note-page-nav');
      const room=area.getBoundingClientRect().right-44-paper.getBoundingClientRect().right-12;
      const shift=Math.min(80,Math.floor(room-8));
      /* 双栏工作区里纸面填满正文列，没有横向富余可推移：保留落点校验，跳过位移采样。 */
      if(shift<40)return {shift:0,samples:[],settled:nav.getBoundingClientRect().left-paper.getBoundingClientRect().right,skipped:true};
      const samples=[];let ended=false;
      const onEnd=e=>{if(e.propertyName==='transform'){ended=true;paper.removeEventListener('transitionend',onEnd);}};
      paper.addEventListener('transitionend',onEnd);
      paper.style.transform='translateX(calc(var(--paper-shift, 0px) + '+shift+'px))';
      await new Promise(resolve=>{const sample=()=>{samples.push(nav.getBoundingClientRect().left-paper.getBoundingClientRect().right);if(ended)resolve();else requestAnimationFrame(sample);};requestAnimationFrame(sample);});
      const settled=nav.getBoundingClientRect().left-paper.getBoundingClientRect().right;
      return {shift,samples,settled};
    });
    assert.ok(railMotion.samples.slice(2).every(gap=>gap>=-9),'翻页按钮不得在正文列过渡中明显压进正文：'+JSON.stringify(railMotion));
    assert.ok(Math.abs(railMotion.settled-8)<=1,'翻页按钮须在过渡结束后贴回正文右侧 8px：'+JSON.stringify(railMotion));
    if(!railMotion.skipped)await page.evaluate(async()=>{
      const paper=document.querySelector('#pmHost');
      const done=new Promise(resolve=>{const end=e=>{if(e.propertyName==='transform'){paper.removeEventListener('transitionend',end);resolve();}};paper.addEventListener('transitionend',end);});
      paper.style.removeProperty('transform');await done;
    });
    await assertNav();
    await page.evaluate(async()=>{await setEditorHTML('<h1>一本慢慢写的笔记</h1><p>第一页原文，不能丢。</p>');await toolSaveNote(null,true);await writeRevision({origin:'user',summary:'第一页原文'});});
    const identity=await page.evaluate(()=>({uid:state.noteUid,session:state.session}));
    const ask=async text=>{if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};
    await ask('请记住：我们的主题是自由与理解。');
    await page.locator('.document-actions > summary').click();
    const singlePending=page.waitForEvent('download');await page.locator('#saveMdBtn').click();const singleDownload=await singlePending;
    const singlePath=path.join(tmp,'single.zip');await singleDownload.saveAs(singlePath);
    assert.equal(require('node:child_process').execFileSync('unzip',['-Z1',singlePath],{encoding:'utf8'}).trim().split('\n').length,1);
    if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
    await page.locator('#notePageNext').click();await page.waitForFunction(()=>state.pageList.length===2&&!state.turningPage);await assertNav();const second=await page.evaluate(()=>state.pageId);
    assert.notEqual(second,'page-1');assert.equal(await page.locator('#noteName').innerText(),'一本慢慢写的笔记');assert.equal(await page.evaluate(()=>state.session),identity.session);assert.ok(!await page.evaluate(()=>noteToMarkdown().includes('第一页原文')));
    await page.keyboard.type('第二页独立的思考。');assert.match(await page.evaluate(()=>noteToMarkdown()),/第二页独立/);
    await page.evaluate(()=>toolSaveNote(null,true));await ask('接着刚才的话题。');assert.ok(requests.at(-1).messages.some(m=>JSON.stringify(m.content).includes('我们的主题是自由与理解')));assert.ok(requests.at(-1).messages[0].content.includes(second));
    const read=await page.evaluate(()=>readNotePage({page_id:'page-1'}));assert.match(read.content_md,/第一页原文/);assert.equal(await page.evaluate(()=>state.pageId),second);
    if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
    await page.locator('#notePagePrevious').click();await page.waitForFunction(()=>state.pageId==='page-1'&&!state.turningPage);await assertNav();assert.match(await page.evaluate(()=>noteToMarkdown()),/第一页原文/);assert.ok(!await page.evaluate(()=>noteToMarkdown().includes('第二页独立')));
    if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
    await page.locator('#notePageNext').click();await page.waitForFunction(p=>state.pageId===p&&!state.turningPage,second);await assertNav();assert.match(await page.evaluate(()=>noteToMarkdown()),/第二页独立/);
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.equal(await page.evaluate(()=>state.pageId),second);assert.match(await page.evaluate(()=>noteToMarkdown()),/第二页独立/);assert.equal(await page.evaluate(()=>state.workspaceConflict),undefined);
    const full=await page.evaluate(()=>wholeNoteMarkdown());assert.match(full,/第一页原文/);assert.match(full,/第二页独立/);assert.match(full,/\n\n---\n\n/);
    // Real user download, then an independent system unzip verifies CRC and pages.
    await page.evaluate(()=>{const e=__alongsideBN._editor;e.setTextCursorPosition(e.document.at(-1),'end');e.focus();});await page.keyboard.type('导出前刚写的内容');
    await page.locator('.document-actions > summary').click();
    const pendingZip=page.waitForEvent('download');await page.locator('#saveMdBtn').click();const download=await pendingZip;
    assert.ok(download.suggestedFilename().endsWith('.zip'));const archive=path.join(tmp,'pages.zip');await download.saveAs(archive);
    const {execFileSync}=require('node:child_process');execFileSync('unzip',['-t',archive]);
    const names=execFileSync('unzip',['-Z1',archive],{encoding:'utf8'}).trim().split('\n');assert.equal(names.length,2);assert.ok(names[0].startsWith('001-'));assert.ok(names[1].startsWith('002-'));
    assert.match(execFileSync('unzip',['-p',archive,names[0]],{encoding:'utf8'}),/第一页原文/);assert.match(execFileSync('unzip',['-p',archive,names[1]],{encoding:'utf8'}),/导出前刚写的内容/);
    assert.equal(await page.evaluate(()=>state.pageId),second);assert.equal(await page.evaluate(()=>state.session),identity.session);
    console.log('PASS: real ZIP download, UTF8 per-page files, current unsaved edits, independent unzip CRC validation');
    let unexpectedDownloads=0;page.on('download',()=>unexpectedDownloads++);
    await page.route('**/api/note-pages?*',route=>route.fulfill({status:503,json:{error:'export fixture unavailable'}}));
    await page.locator('.document-actions > summary').click();await page.locator('#saveMdBtn').click();
    await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('导出失败：export fixture unavailable'));
    assert.equal(unexpectedDownloads,0);await page.unroute('**/api/note-pages?*');
    assert.equal(await page.evaluate(()=>state.pageId),second);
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
    /* delete_page 现在复用提案条做应用/撤销审核：answer 自动点 .pb-apply 或 .pb-undo */
    const runDelete=async(args,answer='apply')=>{const clicker=page.waitForSelector('#proposalBar.show',{timeout:8000}).then(()=>page.click(answer==='apply'?'#proposalBar .pb-apply':'#proposalBar .pb-undo')).catch(()=>{});const r=await run('delete_page',args);await clicker;return r;};
    assert.equal((await run('open_page',{page_id:'page-1'},{readOnly:true})).ok,false);assert.equal(await page.evaluate(()=>state.pageId),third);
    assert.equal((await run('open_page',{})).ok,false);assert.equal((await run('open_page',{page_id:'missing-page'})).ok,false);assert.equal(await page.evaluate(()=>state.pageId),third);
    await page.evaluate(async ()=>await savePreference('review',false));
    await ask('请处理旧页内容');assert.equal(await page.evaluate(()=>state.pageId),'page-1');assert.match(await page.evaluate(()=>noteToMarkdown()),/Agent旧页补充验证/);
    await ask('请安排后续内容');assert.equal(await page.evaluate(()=>state.pageList.length),4);assert.match(await page.evaluate(()=>noteToMarkdown()),/Agent自主新页写入验证/);assert.equal(await page.evaluate(()=>state.session),identity.session);
    /* 页目录进系统提示：agent 视野里必须有"本笔记还有哪些页、哪些是空页"（修复：用户指定页号时
       agent 看不到空页只能 new_page 新开）。抓最近一次请求的 system 消息断言目录段。 */
    {
      const sysMsg=(requests.at(-1).messages||[]).find(m=>m.role==='system')?.content||'';
      assert.match(sysMsg,/【页目录（同本笔记/, '系统提示应含页目录段');
      const catalog=(sysMsg.match(/【页目录（同本笔记[^】]*】[^\n]*/)||[''])[0];
      assert.match(catalog,/←当前/, '页目录应标注当前页');
      assert.match(catalog,/第\d+页[^；]*「[^」]*」[^；]*\d+字/, '页目录每页应带页号/标题/字数');
      console.log('PASS: 系统提示含页目录（当前页标注+每页页号/标题/字数），agent 可见空页与已有页');
    }
    await page.evaluate(()=>toolSaveNote(null,true));const allPages=await api('note-pages?note_uid='+identity.uid+'&full=1');assert.match(allPages.markdown,/Agent旧页补充验证/);assert.match(allPages.markdown,/第二页独立/);assert.match(allPages.markdown,/第三页保留内容/);assert.match(allPages.markdown,/Agent自主新页写入验证/);
    const ledger=await api('note-revisions?note_uid='+identity.uid+'&limit=100');assert.ok(ledger.revisions.some(r=>r.origin==='agent'&&r.page_id==='page-1'&&r.tool_name==='edit_workspace'));
    const currentPage=await page.evaluate(()=>state.pageId),beforeNoop=await page.evaluate(()=>workspaceHTML());assert.equal((await run('open_page',{page_id:currentPage})).ok,true);assert.equal(await page.evaluate(()=>workspaceHTML()),beforeNoop);
    await page.evaluate(async ()=>await savePreference('review',true));await run('edit_workspace',{reply:'待审核',operations:[{op:'append',markdown:'待审核内容'}]});assert.equal((await run('open_page',{page_id:'page-1'})).ok,false);assert.equal((await run('new_page')).ok,false);const stagedSave=await run('save_note');assert.equal(stagedSave.ok,true,'待审态 save_note 返回暂存说明而非失败');assert.ok(stagedSave.summary.includes('等待用户审阅'),'暂存说明应告知等待审阅');assert.equal((await run('load_note',{note_uid:identity.uid})).ok,false);assert.equal((await run('new_note',{title:'绕行新笔记'})).ok,false);assert.equal(await page.evaluate(()=>state.noteUid),identity.uid);await page.evaluate(()=>undoProposal());assert.ok(!await page.evaluate(()=>noteToMarkdown().includes('待审核内容')));
    console.log('PASS: model opens/reads/edits old page and independently creates/reads/writes new page; same session, scoped ledger, invalid/read-only/proposal guards');
    /* ---- 页序调整与删除页（agent 工具）：结构变更入账、内容可追溯、CAS/校验/围栏 ---- */
    await page.evaluate(()=>toolSaveNote(null,true));
    const uidRef=identity.uid,ver0=(await api('notes/get',{note_uid:uidRef})).note.version;
    const orderList=await api('note-pages?note_uid='+uidRef);
    const extras=orderList.pages.filter(p=>p.page_id!=='page-1').map(p=>p.page_id); // [second, third, fresh]
    assert.equal((await run('reorder_pages',{order:[...extras.slice(0,-1)]})).ok,false,'缺页的 order 必须被拒');
    assert.equal((await run('reorder_pages',{order:[extras[0],extras[1],extras[2],'page-1']})).ok,false,'包含首页的 order 必须被拒');
    assert.equal((await run('reorder_pages',{order:[extras[0],extras[0],extras[2]]})).ok,false,'重复页的 order 必须被拒');
    assert.equal((await api('note-pages/reorder',{note_uid:uidRef,expected_version:ver0-1,order:extras})).status,409,'CAS 过期必须 409');
    assert.equal((await api('note-pages/reorder',{note_uid:'n-00000000-0000-aaaa',expected_version:1,order:[]})).status,404,'他人/不存在笔记必须 404');
    assert.equal((await api('note-pages?note_uid='+uidRef)).pages.length,4,'被拒操作不得改动页集');
    const freshId=await page.evaluate(()=>state.pageId);
    const reordered=await run('reorder_pages',{order:[extras[2],extras[1],extras[0]]});assert.equal(reordered.ok,true,'reorder 失败：'+(reordered.error||JSON.stringify(reordered)));
    assert.deepEqual(reordered.pages.map(p=>p.page_id),['page-1',extras[2],extras[1],extras[0]]);
    assert.equal(await page.evaluate(()=>state.pageId),freshId,'页序调整不得改变当前打开页');
    const afterReorder=await api('note-pages?note_uid='+uidRef+'&full=1');
    const parts=afterReorder.markdown.split('\n\n---\n\n');
    assert.match(parts[1],/Agent自主新页写入验证/);assert.match(parts[2],/第三页保留内容/);assert.match(parts[3],/第二页独立/);
    const revAfterReorder=await api('note-revisions?note_uid='+uidRef+'&limit=100');
    const reorderRev=revAfterReorder.revisions.find(r=>r.tool_name==='reorder_pages');
    assert.ok(reorderRev&&reorderRev.origin==='agent'&&reorderRev.page_id==='page-1','页序调整必须以 agent 归因入账本（page-1）');
    const deleted=extras[0]; // 第二页独立（现位置第 4 页），非当前页
    await page.evaluate(()=>{state.generationAbort=new AbortController();});
    const stoppedApproval=page.evaluate(id=>deleteNotePage({page_id:id}),deleted);
    await page.waitForSelector('#proposalBar.show');
    await page.evaluate(()=>state.generationAbort.abort(new Error('用户停止生成')));
    assert.equal((await stoppedApproval).cancelled,true,'停止生成应立即取消待审核删除');
    await page.evaluate(()=>{state.generationAbort=null;});
    assert.equal((await api('note-pages?note_uid='+uidRef)).pages.length,4);
    const staleApproval=page.evaluate(id=>deleteNotePage({page_id:id}).then(()=>'',e=>e.message),deleted);
    await page.waitForSelector('#proposalBar.show');
    await page.evaluate(()=>turnNotePage('open','page-1'));
    await page.locator('#proposalBar .pb-apply').click();
    assert.match(await staleApproval,/审核期间笔记已变化/,'切页后的旧审核不得删除页面');
    assert.equal((await api('note-pages?note_uid='+uidRef)).pages.length,4);
    await page.evaluate(id=>turnNotePage('open',id),freshId);
    const refused=await runDelete({page_id:deleted},'cancel');assert.equal(refused.ok,false,'用户撤销时删除不得生效');assert.equal(refused.cancelled,true,'撤销必须以 cancelled 标记返回');assert.equal((await api('note-pages?note_uid='+uidRef)).pages.length,4,'撤销后页集不变');
    const del=await runDelete({page_id:deleted});assert.equal(del.ok,true,'delete 失败：'+(del.error||JSON.stringify(del)));
    assert.equal(await page.evaluate(()=>state.pageList.map(p=>p.page_id).join(',')),['page-1',extras[2],extras[1]].join(','));
    assert.equal(await page.evaluate(()=>state.pageId),freshId,'删除非当前页不得翻页');
    const revAfterDelete=await api('note-revisions?note_uid='+uidRef+'&limit=100');
    const delSnap=revAfterDelete.revisions.filter(r=>r.page_id===deleted).at(0); /* 列表按 seq 降序，at(0) 即最新 */
    assert.ok(delSnap,'被删页内容必须留在账本（删除前快照或既有最新快照）');
    const snapDetail=await api('note-revisions/get?note_uid='+uidRef+'&id='+delSnap.id);
    assert.match((snapDetail.revision?.content_md||'')+(snapDetail.prev_content_md||''),/第二页独立/,'账本必须可追溯被删页全文');
    const delRev=revAfterDelete.revisions.find(r=>r.tool_name==='delete_page'&&r.page_id==='page-1');
    assert.ok(delRev&&delRev.origin==='agent','删除必须以 agent 归因在 page-1 入账');
    assert.ok(!/第二页独立/.test((await api('note-pages?note_uid='+uidRef+'&full=1')).markdown),'删除后正文导出不再含该页');
    assert.equal((await run('delete_page',{page_id:'page-1'})).ok,false,'首页必须拒删');
    assert.equal((await runDelete({page_id:deleted})).ok,false,'已删除的页再删必须 404');
    assert.equal((await run('delete_page',{page_id:'page-1'},{readOnly:true})).ok,false,'只读模式必须拒绝结构操作');
    assert.equal((await run('reorder_pages',{order:[extras[2],extras[1]]},{readOnly:true})).ok,false,'只读模式必须拒绝页序调整');
    const currentId=await page.evaluate(()=>state.pageId);
    const cancelCurrent=await runDelete({page_id:currentId},'cancel');assert.equal(cancelCurrent.ok,false,'撤销删除当前页不得生效');assert.equal(await page.evaluate(()=>state.pageId),currentId,'撤销后当前页不变');
    const delCurrent=await runDelete({page_id:currentId});assert.equal(delCurrent.ok,true,'删除当前页失败：'+(delCurrent.error||''));
    assert.equal(await page.evaluate(()=>state.pageId),'page-1');assert.match(await page.evaluate(()=>noteToMarkdown()),/第一页原文/);
    assert.equal((await api('note-pages?note_uid='+uidRef)).pages.length,2,'仅剩首页与一个附加页');
    await page.evaluate(()=>{const e=__alongsideBN._editor;e.updateBlock(e.document[0],{content:'删除测试后的首页'});});await page.evaluate(()=>toolSaveNote(null,true));
    const lastExtra=(await api('note-pages?note_uid='+uidRef)).pages.find(p=>p.page_id!=='page-1').page_id;
    assert.equal((await runDelete({page_id:lastExtra})).ok,true);
    assert.equal((await api('note-pages?note_uid='+uidRef)).pages.length,1,'附加页删尽后仅剩首页');
    assert.equal((await run('reorder_pages',{order:[]})).ok,true,'无附加页时空 order 是合法 no-op');
    /* 审计闭环：被删页的来路快照可恢复——按原 page_id 重建（追加到末页），内容与删除前一致 */
    const verB=(await api('note-pages?note_uid='+uidRef+'&full=pages')).version;
    const beforeFailedRestore=await api('note-revisions?note_uid='+uidRef+'&limit=100');
    const restoreDb=new DatabaseSync(path.join(tmp,'alongside.db'));
    try{
      restoreDb.exec("CREATE TRIGGER fail_page_restore BEFORE UPDATE ON notes BEGIN SELECT RAISE(ABORT,'fixture restore failure'); END");
      assert.equal((await api('note-revisions/restore',{note_uid:uidRef,id:delSnap.id,expected_version:verB})).status,500,'恢复中途失败必须返回错误');
      assert.equal((await api('note-pages?note_uid='+uidRef)).pages.length,1,'恢复失败不得留下已重建的孤页');
      assert.deepEqual((await api('note-revisions?note_uid='+uidRef+'&limit=100')).revisions,beforeFailedRestore.revisions,'恢复失败不得留下修订');
    }finally{restoreDb.exec('DROP TRIGGER IF EXISTS fail_page_restore');restoreDb.close();}
    const rsData=await api('note-revisions/restore',{note_uid:uidRef,id:delSnap.id,expected_version:verB});
    assert.equal(rsData.status,200,'被删页快照必须可恢复：'+JSON.stringify(rsData));
    assert.equal(rsData.recreated,true,'恢复被删页必须标记重建');
    assert.ok(rsData.note.pages.some(p=>p.page_id===deleted)&&rsData.note.pages.at(-1).page_id===deleted,'重建页同 id 且追加到末页');
    assert.match(rsData.note.content_md,/第二页独立/,'重建页正文与删除前快照一致');
    const rsLedger=await api('note-revisions?note_uid='+uidRef+'&limit=10');
    assert.ok(rsLedger.revisions.some(r=>r.origin==='user'&&r.page_id===deleted&&/重建/.test(r.summary||'')),'重建必须以 user 归因入账本');
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);   // 裸 API 恢复后同步客户端页列表（真实用户走来路 UI 会由 commitWorkspace 同步）
    assert.equal((await runDelete({page_id:deleted})).ok,true,'清理：审核应用后可再删');
    assert.equal((await api('note-pages?note_uid='+uidRef)).pages.length,1,'清理后回到单页');
    console.log('PASS: reorder/delete tools — structural ops ledgered with agent attribution, deleted content recoverable, validation/CAS/readonly fences');
    await page.evaluate(async()=>{await toolNewNote('另外一本');});await page.evaluate(uid=>toolLoadNote(uid),identity.uid);assert.equal(await page.evaluate(()=>state.session),identity.session);assert.match(await page.locator('#bThread').innerText(),/我们的主题是自由与理解/);
    if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();await page.screenshot({path:path.join(tmp,'pages-desktop.png'),fullPage:true});await page.evaluate(()=>document.body.dataset.theme='night');await page.screenshot({path:path.join(tmp,'pages-night.png'),fullPage:true});
    await page.setViewportSize({width:1024,height:768});await assertNav();
    await page.locator('#referencesBtn').click();await page.locator('#materialsList').waitFor();await assertNav();if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    await page.setViewportSize({width:390,height:844});await assertNav();await page.screenshot({path:path.join(tmp,'pages-mobile.png'),fullPage:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.ok(await page.locator('#notePageNext').isVisible());
    assert.deepEqual(errors,[]);console.log('PASS: leave and return restores page/session; desktop/night/mobile controls');console.log('Evidence: '+tmp);
  }catch(e){console.error('Evidence: '+tmp);if(page)await page.screenshot({path:path.join(tmp,'failure.png')}).catch(()=>{});throw e;}
  finally{await browser?.close();child?.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
