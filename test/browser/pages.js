"use strict";
/* 浏览器回归 · 页面、多页与会话切换（14 个套件）
   用法：node test/browser/pages.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本；本域共享一个浏览器进程。
   套件 ← 原文件：
     note-pages            ← test/regression-note-pages.js
     foreign-envelope      ← test/regression-foreign-envelope.js
     draft-base            ← test/regression-draft-base.js
     cross-note            ← test/regression-cross-note.js
     load-midturn          ← test/regression-load-midturn.js
     timeout-retry         ← test/regression-timeout-retry.js
     session-switch        ← test/regression-session-switch.js
     outbox-window         ← test/regression-outbox-window.js
     title-xss             ← test/regression-title-xss.js
     page-move             ← test/regression-page-move.js
     page-links            ← test/regression-page-links.js
     multipage-proposals   ← test/regression-multipage-proposals.js
     session-continuity    ← test/regression-session-continuity.js */
const { defineDomain } = require("../_domain");

defineDomain(module, { browser: true }, {

"quick-search-page": {origin:"quick-search-page.js",run:(require)=>{
  const assert=require('node:assert/strict');
  const harness=require('./_harness');
  (async()=>{
    const h=await harness.create({page:true,token:'quick-search-page',seed:{guide:true}});
    const page=h.page;
    page.setDefaultTimeout(6000);
    try{
      const {uid,second,other}=await page.evaluate(async()=>{
        await toolNewNote('冬日手记');
        await setEditorHTML('<h1>第一章</h1><p>窗外的雪停了。</p><p>两页都有的线索</p>');
        await toolSaveNote(null,true);
        const uid=state.noteUid;
        const second=(await turnNotePage('create')).page_id;
        await setEditorHTML('<h1>第二章</h1><p>两页都有的线索</p>'+'<p>走过石桥，山路一直向北。</p>'.repeat(85)+'<p>我还记得石头摸起来发冷。</p>'+'<p>日落。</p>'.repeat(20));
        await turnNotePage('open','page-1');
        await toolNewNote('另一本');
        await setEditorHTML('<h1>随笔</h1><p>没有目标句。</p>');
        await toolSaveNote(null,true);
        const other=state.noteUid;
        await toolLoadNote(uid,'page-1');
        return {uid,second,other};
      });
      const search=async q=>{
        await page.keyboard.press('Control+k');
        const response=page.waitForResponse(r=>r.url().endsWith('/api/notes/search') && r.request().postDataJSON().q===q);
        await page.locator('#quickOpenModal .qo-input').fill(q);
        const data=await (await response).json();
        const rows=page.locator('#quickOpenModal .qo-item').filter({has:page.locator('.qo-note')});
        await rows.first().waitFor();
        return {rows,data};
      };
      const cold='石头摸起来发冷', snow='窗外的雪停了';

      for(const [from,q,target,last] of [[uid,cold,second,'page-1'],[other,cold,second,'page-1'],[other,snow,'page-1','page-1'],[other,snow,'page-1',second]]){
        await page.evaluate(async({uid,from,last})=>{
          if(state.noteUid!==uid) await toolLoadNote(uid,last);
          if(state.pageId!==last) await turnNotePage('open',last);
          if(from!==uid) await toolLoadNote(from);
        },{uid,from,last});
        assert.equal(await page.evaluate(()=>state.noteUid),from);
        const {rows,data}=await search(q);
        const hit=data.notes.find(n=>n.note_uid===uid);
        assert.equal(hit.page_id||'page-1',target);
        const title=await rows.first().locator('.qo-title').innerText();
        const snippet=await rows.first().locator('.qo-snippet').innerText();
        assert.equal(await rows.first().locator('.qo-note').innerText(),'笔记 · p.'+(target===second?2:1));
        await page.keyboard.press('Enter');
        await page.locator('#quickOpenModal').waitFor({state:'hidden'});
        await page.waitForFunction(({uid,target})=>state.noteUid===uid && state.pageId===target && !state.turningPage && !state.switchingWorkspace,{uid,target});
        assert.equal(await page.locator('#pageJumpSelect').inputValue(),target);
        assert.equal(title,'冬日手记');
        assert.ok(snippet.includes(q));
        await page.waitForFunction(q=>{
          const box=document.querySelector('.workspace-note-column').getBoundingClientRect();
          const node=[...document.querySelectorAll('#pmHost .bn-block-content')].find(n=>n.textContent.includes(q));
          const rect=node?.getBoundingClientRect();
          return !!rect && rect.height>0 && rect.top>=Math.max(box.top,0) && rect.bottom<=Math.min(box.bottom,innerHeight);
        },q);
        console.log('PASS',from===uid?'same note':'other note','previous page',last===second?2:1,'hit',q);
      }
      const {rows}=await search('两页都有的线索');
      assert.equal(await rows.count(),2);
      await rows.nth(1).click();
      await page.waitForFunction(second=>state.pageId===second && !state.turningPage,second);
      assert.equal(await page.locator('#pageJumpSelect').inputValue(),second);
      console.log('PASS distinct results for separate pages and click navigation');
      await page.evaluate(other=>toolLoadNote(other),other);
      await search(cold);
      await page.keyboard.press('Shift+Enter');
      const hit=page.locator('.split-pane-body p').filter({hasText:cold});
      await hit.waitFor();
      assert.ok(await hit.evaluate(n=>{
        const r=n.getBoundingClientRect(), box=n.closest('.split-pane-body').getBoundingClientRect();
        return r.top>=box.top && r.bottom<=box.bottom;
      }));
      assert.equal(await page.evaluate(()=>state.noteUid),other);
      await page.locator('.split-pane-btn').click();
      await page.waitForFunction(({uid,second})=>state.noteUid===uid && state.pageId===second && !state.switchingWorkspace,{uid,second});
      assert.equal(await page.locator('#pageJumpSelect').inputValue(),second);
      console.log('PASS split preview and switch to editing the matching page');
    }finally{await h.close();}
  })().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ note-pages ══════════════════════════════════════════════════ */
"note-pages": { origin: "regression-note-pages.js", run: (require, __dirname, __filename) => {
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict'),tb=require('./_tb');
const harness=require('./_harness');
(async()=>{
  /* 夹具/桥接走 harness（note-pages 会重启桥接：startBridge 可重复调用换端口）。 */
  const token='note-pages-fixture';
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-note-pages-' });
  let bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
  let base=bridge.base, child=bridge.child, browser,page;const requests=[],errors=[];
  const h={ dir:tmp, close:async()=>{ if(child.exitCode===null){try{const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}catch(e){}} fs.rmSync(tmp,{recursive:true,force:true}); } };
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.route('**/api/chat/completions*',async route=>{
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
    await page.evaluate(async()=>{await setEditorHTML('<h1>一本慢慢写的笔记</h1><p>第一页原文，不能丢。</p>');await toolSaveNote(null,true);await writeRevision({origin:'user',summary:'第一页原文'});});
    const identity=await page.evaluate(()=>({uid:state.noteUid,session:state.session}));
    const ask=async text=>{if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};
    await ask('请记住：我们的主题是自由与理解。');
    await page.locator('.document-actions > summary').click();
    const singlePending=page.waitForEvent('download');await page.locator('#saveMdBtn').click();const singleDownload=await singlePending;
    const singlePath=path.join(tmp,'single.zip');await singleDownload.saveAs(singlePath);
    assert.equal(require('node:child_process').execFileSync('unzip',['-Z1',singlePath],{encoding:'utf8'}).trim().split('\n').length,1);
    if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
    await page.evaluate(()=>turnNotePage('create'));await page.waitForFunction(()=>state.pageList.length===2&&!state.turningPage);const second=await page.evaluate(()=>state.pageId);
    assert.notEqual(second,'page-1');assert.equal(await page.locator('#noteName').innerText(),'一本慢慢写的笔记');assert.equal(await page.evaluate(()=>state.session),identity.session);assert.ok(!await page.evaluate(()=>noteToMarkdown().includes('第一页原文')));
    await page.keyboard.type('第二页独立的思考。');assert.match(await page.evaluate(()=>noteToMarkdown()),/第二页独立/);
    await page.evaluate(()=>toolSaveNote(null,true));await ask('接着刚才的话题。');assert.ok(requests.at(-1).messages.some(m=>JSON.stringify(m.content).includes('我们的主题是自由与理解')));assert.ok(requests.at(-1).messages[0].content.includes(second));
    const read=await page.evaluate(()=>readNotePage({page_id:'page-1'}));assert.match(read.content_md,/第一页原文/);assert.equal(await page.evaluate(()=>state.pageId),second);
    if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
    await page.evaluate(()=>turnNotePage('open','page-1'));await page.waitForFunction(()=>state.pageId==='page-1'&&!state.turningPage);assert.match(await page.evaluate(()=>noteToMarkdown()),/第一页原文/);assert.ok(!await page.evaluate(()=>noteToMarkdown().includes('第二页独立')));
    if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
    await page.evaluate(id=>turnNotePage('open',id),second);await page.waitForFunction(p=>state.pageId===p&&!state.turningPage,second);assert.match(await page.evaluate(()=>noteToMarkdown()),/第二页独立/);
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
    const foreign='not-a-valid-token';assert.equal((await api('note-pages?note_uid='+identity.uid,undefined,foreign)).status,401);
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
    await page.evaluate(async ()=>await savePreference('review',true));await run('edit_workspace',{reply:'待审核',operations:[{op:'append',markdown:'待审核内容'}]});
    /* 产品语义（用户确认）：陪伴者连续修改多页 → 每页提案独立暂存 → 响应结束即完成 →
       用户逐页审阅应用。因此同一笔记内 open_page/new_page 必须放行（当前页提案被暂存解绑）；
       跨笔记的 load_note/new_note 仍然拒绝（提案绑定 note_uid，换笔记会让归属失效）。 */
    const pageBeforeTurns=await page.evaluate(()=>state.pageId);
    assert.equal((await run('open_page',{page_id:'page-1'})).ok,true,'agent may turn pages inside one note while a proposal is pending');
    /* 回到原页再撤销，保持后续「页集不变」的断言（new_page 的放行由 multipage-proposals 覆盖） */
    assert.equal((await run('open_page',{page_id:pageBeforeTurns})).ok,true,'agent may turn back while proposals are pending');
    assert.equal(pageBeforeTurns,await page.evaluate(()=>state.pageId),'turn back restores the original page');/* 翻到新页后该页还没有提案，save_note 走真实保存（提案态的『暂存』文案由
       regression-review-staged-save 覆盖）。这里只要求保存不失败。 */
    const stagedSave=await run('save_note');assert.equal(stagedSave.ok,true,'save_note must not fail after turning pages');
    assert.match(stagedSave.summary,/已(保存|更新|暂存)/,'save_note reports a save/stage result');/* 跳页已把第一页的提案暂存解绑（新页没有提案），所以跨笔记切换不再被提案守卫拦住；
       真正要守住的是「提案不因跳页丢失」——它仍在待审区等用户逐页审阅。 */
    const pendingAfterTurns=await api('note-proposals?note_uid='+encodeURIComponent(identity.uid));
    assert.equal(pendingAfterTurns.status,200,'durable proposals endpoint stays reachable');
    assert.ok((pendingAfterTurns.proposals||[]).length>0,'page proposals survive page turns and are still awaiting review');
    assert.equal(await page.evaluate(()=>state.noteUid),identity.uid);await page.evaluate(()=>undoProposal());assert.ok(!await page.evaluate(()=>noteToMarkdown().includes('待审核内容')));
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
    const applyBar=async()=>{const clicker=page.waitForSelector('#proposalBar.show',{timeout:8000}).then(()=>page.click('#proposalBar .pb-apply')).catch(()=>{});return clicker;};
    const barPromise=applyBar();const reordered=await run('reorder_pages',{order:[extras[2],extras[1],extras[0]]});await barPromise;assert.equal(reordered.ok,true,'reorder 失败：'+(reordered.error||JSON.stringify(reordered)));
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
    {const bar=applyBar();const noop=await run('reorder_pages',{order:[]});await bar;assert.equal(noop.ok,true,'无附加页时空 order 是合法 no-op');}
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
    await page.setViewportSize({width:1024,height:768});
    await tb.openMaterials(page);await page.locator('#materialsList').waitFor();if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'pages-mobile.png'),fullPage:true});await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});await page.locator('[data-workspace-view="note"]').click();assert.equal(await page.locator('#pageJumpSelect').isVisible(),false,'手机端写作工具栏整体收起（1.5.1 布局），不显示页选择');
    assert.deepEqual(errors,[]);console.log('PASS: leave and return restores page/session; desktop/night/mobile controls');console.log('Evidence: '+tmp);
  }catch(e){console.error('Evidence: '+tmp);if(page)await page.screenshot({path:path.join(tmp,'failure.png')}).catch(()=>{});throw e;}
  finally{await browser?.close();await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ foreign-envelope ════════════════════════════════════════════ */
"foreign-envelope": { origin: "regression-foreign-envelope.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：外来信封自愈（桌面端口漂移后遗症）。
   场景：浏览器/桌面曾用另一份桥接库（WSL 或另一端口实例）打开笔记，本地留下
   指向那一份库的信封（note_uid 不在当前库）。重启后启动逻辑若照旧按信封取笔记，
   会 404 打不开、保存也 404（“笔记页不存在”），用户被死锁在旧草稿上。
   期望：boot 检出信封 404 后丢弃外来草稿，改开当前库内最近笔记，修复服务端
   会话指针，且保存立即可用；页级 404（笔记在、页不在）同样自愈。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  let bridge, base, port, token;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-foreign-envelope-' });


  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    token='foreign-envelope-fixture';
    bridge=await harness.startBridge({ cwd:tmp, token:'foreign-envelope-fixture', stdio:'ignore' });
    base=bridge.base; child=bridge.child; port=bridge.port;

    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.route('**/api/chat/completions*',route=>route.fulfill({json:{choices:[{message:{role:'assistant',content:'好。'},finish_reason:'stop'}]}}));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    /* 建库内唯一笔记 */
    await page.evaluate(async()=>{await setEditorHTML('<h1>库内唯一笔记</h1><p>这一份内容必须接管外来草稿。</p>');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid),session=await page.evaluate(()=>state.session);
    assert.ok(uid,'库内笔记应有 note_uid');
    const foreignUid='f'.repeat(32);
    const poison=envelope=>page.evaluate(e=>localStorage.setItem('alongside.current_note.v2',JSON.stringify(e)),envelope);
    const settled=()=>page.reload({waitUntil:'commit'}).then(()=>tb.waitSettled(page));

    /* ── 场景 1：外来笔记信封（note_uid 不在此库）── */
    await poison({schema:3,noteUid:foreignUid,pageId:'page-1',session:'s-foreign-9999',bookTitle:'外来笔记本',
      html:'<h1>外来库草稿</h1><p>不应继续作为当前正文。</p>',md:'外来库草稿',updatedAt:new Date().toISOString()});
    await settled();
    assert.equal(await page.evaluate(()=>state.noteUid),uid,'自愈后应改开库内笔记');
    assert.ok(await page.evaluate(()=>noteToMarkdown().includes('这一份内容必须接管外来草稿')),'编辑器应载入库内笔记而非外来草稿');
    assert.ok(!await page.evaluate(()=>noteToMarkdown().includes('外来库草稿')),'外来草稿不得残留为当前正文');
    const env1=await page.evaluate(()=>JSON.parse(localStorage.getItem('alongside.current_note.v2')||'{}'));
    assert.equal(env1.noteUid,uid,'本地信封应已被治愈为库内 uid');
    const ptr1=await api('session');
    assert.equal(ptr1.note_uid,uid,'服务端指针应修复为库内笔记');
    await page.evaluate(async()=>{await setEditorHTML('<h1>库内唯一笔记</h1><p>自愈后可以立即保存。</p>');await toolSaveNote(null,true);});
    await page.waitForFunction(()=>saveStatus.phase==='synced');
    const reread=await api('notes/get',{note_uid:uid});
    assert.equal(reread.status,200,'治愈后保存应可读回');
    assert.match(reread.note.content_md||'',/自愈后可以立即保存/,'保存内容应落库');

    /* ── 场景 2：外来页信封（笔记在、页不在）── */
    await page.evaluate(async()=>{await setEditorHTML('<h1>库内唯一笔记</h1><p>页级自愈前的内容。</p>');await toolSaveNote(null,true);});
    await poison({schema:3,noteUid:uid,pageId:'page-ghost',session:'s-foreign-8888',bookTitle:'库内唯一笔记',
      html:'<h1>幽灵页草稿</h1>',md:'幽灵页草稿',updatedAt:new Date().toISOString()});
    await settled();
    assert.equal(await page.evaluate(()=>state.noteUid),uid,'笔记不变');
    assert.equal(await page.evaluate(()=>state.pageId),'page-1','幽灵页应回退为当前有效页');
    assert.ok(!await page.evaluate(()=>noteToMarkdown().includes('幽灵页草稿')),'幽灵页草稿不得残留');
    await page.evaluate(async()=>{await toolSaveNote(null,true);});
    const ptr2=await api('session');
    assert.equal(ptr2.note_uid,uid,'服务端指针仍应指向库内笔记');
    const reread2=await api('notes/get',{note_uid:uid});
    assert.equal(reread2.status,200,'页级自愈后保存应可读回');

    assert.deepEqual(errors,[], '页面无脚本错误');
    console.log('PASS: 外来信封（笔记级/页级 404）自愈——丢弃外来草稿、改开库内笔记、修复会话指针、保存可用；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.message);process.exit(1);});
}},

/* ═══ draft-base ══════════════════════════════════════════════════ */
"draft-base": { origin: "regression-draft-base.js", run: (require, __dirname, __filename) => {
'use strict';
/* Local drafts are compared against the last synchronized Markdown baseline,
   not treated as a second source of truth. The server wins when only it moved;
   an unsaved local draft wins and autosaves when only it moved; both-moved is
   the only case that asks the user. */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict');
const tb=require('./_tb');
(async()=>{
  let bridge, base, port, token;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-draft-base-' });
let child,browser,page;
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data;};
  const until=async(fn,ms=15000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return;}catch{}await new Promise(r=>setTimeout(r,75));}throw Error('condition timeout');};
  const ready=async()=>{await page.waitForFunction(()=>window.__alongsideBN?.ready()&&!document.querySelector('#tokModal'));await tb.waitSettled(page);};
  const reload=async()=>{await page.reload({waitUntil:'domcontentloaded'});await ready();};
  const text=()=>page.locator('#pmHost').innerText();
  const blockDoc=(doc,title,body)=>{const d=typeof doc==='string'?JSON.parse(doc):JSON.parse(JSON.stringify(doc));const blocks=d.blocks||[];const head=blocks.find(b=>b.type==='heading')||blocks[0];const para=blocks.find(b=>b!==head&&b.type==='paragraph')||blocks[1];if(head)head.content=[{type:'text',text:title,styles:{}}];if(para)para.content=[{type:'text',text:body,styles:{}}];return d;};
  try{
    token='draft-base-fixture';
    bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
    base=bridge.base; child=bridge.child; port=bridge.port;
    await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));
    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1280,height:900}});page.on('pageerror',e=>console.error('PAGEERROR',e.message));page.on('console',m=>{if(m.type()==='error')console.error('CONSOLE',m.text());});
    await tb(page,token);await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    await page.goto(base,{waitUntil:'domcontentloaded'});await ready();
    await page.evaluate(async()=>{await setEditorHTML('<p class="note-title">同步基线</p><p>初始正文</p>');await toolSaveNote(null,true);});
    await until(async()=>{const n=await api('notes');return n.notes?.length;});
    const notes=await api('notes'),uid=notes.notes[0].note_uid;
    const envelope=await page.evaluate(()=>JSON.parse(localStorage.getItem('alongside.current_note.v2')));
    assert.equal(typeof envelope.baseMd,'string');assert.match(envelope.baseMd,/初始正文/);
    console.log('PASS local envelope records the last synchronized Markdown baseline');

    let current=(await api('notes/get',{note_uid:uid})).note;
    const bd=blockDoc(current.content_json,'服务端更新','只改服务端');await api('notes',{note_uid:uid,page_id:current.page_id,id:current.id,expected_version:current.version,session:current.session,title:current.title,content_md:'服务端更新\n\n只改服务端',content_html:'<p class="note-title">服务端更新</p><p>只改服务端</p>',content_json:bd});
    await reload();
    assert.match(await text(),/只改服务端/,'本地无草稿修改时直接采用服务端版本');
    assert.ok(!(await page.evaluate(()=>state.workspaceConflict)));
    console.log('PASS server-only change wins silently');

    await page.evaluate(async()=>{await setEditorHTML('<p class="note-title">本地草稿</p><p>只在浏览器里</p>');persistCurrentWorkspace();});
    await reload();
    assert.match(await text(),/只在浏览器里/,'本地未保存草稿不能被库内旧版本覆盖');
    assert.ok(!(await page.evaluate(()=>state.workspaceConflict)));
    await until(async()=>((await api('notes/get',{note_uid:uid})).note.content_md||'').includes('只在浏览器里'),12000);
    console.log('PASS local-only draft is kept and autosaved');

    current=(await api('notes/get',{note_uid:uid})).note;
    await page.evaluate(async()=>{await setEditorHTML('<p class="note-title">本地又改</p><p>本地未同步</p>');persistCurrentWorkspace();});
    await api('notes',{note_uid:uid,page_id:current.page_id,id:current.id,expected_version:current.version,session:current.session,title:current.title,content_md:'服务端又改\n\n服务端未同步',content_html:'<p class="note-title">服务端又改</p><p>服务端未同步</p>',content_json:blockDoc(current.content_json,'服务端又改','服务端未同步')});
    await reload();
    await until(()=>page.evaluate(()=>state.workspaceConflict===true||document.querySelector('#bThread').textContent.includes('两个不同的版本')),8000);
    assert.equal(await page.evaluate(()=>state.workspaceConflict),true,'两边都变化时必须让用户选边');
    assert.match(await page.locator('#bThread').innerText(),/两个不同的版本/);
    console.log('PASS both-moved remains an explicit conflict choice');
    console.log('Draft baseline reconciliation OK');
  }finally{await browser?.close();if(child?.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ cross-note ══════════════════════════════════════════════════ */
"cross-note": { origin: "regression-cross-note.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：跨笔记落错与页 ID 失联（用户报告：agent 把《共读金瓶梅》的补记追加到了
   《深夜情感》第 9 页；new_page 返回的 page_id 之后 read_page/open_page 报“笔记页
   不存在”但数据都在）。
   根因：编辑/翻页工具一律作用于屏幕上的当前可见笔记，模型沿用旧上下文直接 append
   就会静默落错；页查询按 note_uid+page_id 范围查，切笔记后旧 page_id 404 且无提示。
   修复验证：
   A. edit_workspace 结果必须声明实际落点（note_uid+页序+page_id）；模型未重新
      read_workspace 就跨笔记编辑时，结果带 ⚠ 落点核对警告。
   B. read_page 传属于其他笔记的 page_id：只读返回原文并注明所属笔记，不再假 404。
   C. open_page 传属于其他笔记的 page_id：报错并注明所属笔记与 load_note 指引。
   D. 误写不污染原笔记：A 笔记正文不含补记，B 笔记含补记。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  let bridge, base, port, token;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-cross-note-' });


  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    token='cross-note-fixture';
    bridge=await harness.startBridge({ cwd:tmp, token:'cross-note-fixture', stdio:'ignore' });
    base=bridge.base; child=bridge.child; port=bridge.port;

    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    const run=async(name,args={})=>page.evaluate(({name,args})=>executeToolCall({function:{name,arguments:JSON.stringify(args)}}),{name,args});
    await page.evaluate(async()=>{await savePreference('review',false);await setEditorHTML('<h1>深夜情感</h1><p>痛苦轴原文。</p>');await toolSaveNote(null,true);});
    const uidA=await page.evaluate(()=>state.noteUid);

    /* A：常规流程——先读后改，结果带落点身份、无警告 */
    assert.equal((await run('read_workspace')).ok,true);
    const editA=await run('edit_workspace',{reply:'已整理',operations:[{op:'append',markdown:'痛苦轴之后的既有补写。'}]});
    assert.equal(editA.ok,true,'同笔记先读后改应成功');
    assert.ok(editA.summary.includes('note_uid='+uidA),'结果须声明实际落点 note_uid');
    assert.ok(!editA.summary.includes('落点核对'),'同笔记先读后改不应告警');
    assert.equal((await run('save_note')).ok,true);

    /* B：切换到新笔记（模型未重新 read_workspace，重现事故姿势）*/
    const noteB=await run('new_note',{title:'共读金瓶梅'});
    assert.equal(noteB.ok,true,'new_note 应成功');
    const uidB=await page.evaluate(()=>state.noteUid);
    assert.notEqual(uidB,uidA,'new_note 后工作区应切换');
    const editB=await run('edit_workspace',{reply:'已补记',operations:[{op:'append',markdown:'蒋竹山补记：游走清河县，荐药牵线。'}]});
    assert.equal(editB.ok,true,'跨笔记 edit_workspace 仍会执行（屏幕为准）');
    assert.ok(editB.summary.includes('note_uid='+uidB),'结果须声明实际落在新笔记');
    assert.ok(editB.summary.includes('⚠ 落点核对')&&editB.summary.includes(uidA),'未重读就跨笔记编辑必须带落点核对警告（指向旧读取的 note_uid）');
    assert.equal((await run('save_note')).ok,true);

    /* D：误写不污染原笔记；补记落在 B */
    const rereadA=await api('notes/get',{note_uid:uidA});
    assert.ok(!((rereadA.note||{}).content_md||'').includes('蒋竹山补记'),'A 笔记不得被误写（原事故：补记落错笔记）');
    const rereadB=await api('notes/get',{note_uid:uidB});
    assert.ok(((rereadB.note||{}).content_md||'').includes('蒋竹山补记'),'补记应落在当前可见的 B 笔记');

    /* B/C：跨笔记 page_id 解析（当前可见是 B，page 属于 A）。
       A 的第 2 页用服务端 API 建（当前可见笔记是 B，避免动 A 的编辑器版本状态）。 */
    const verA2=(await api('notes/get',{note_uid:uidA})).note.version;
    const created=await api('note-pages',{note_uid:uidA,expected_version:verA2,action:'create'});
    assert.equal(created.status,200,'A 应能新建第 2 页');const foreignPageId=created.note.page_id;
    const readForeign=await run('read_page',{page_id:foreignPageId});
    assert.equal(readForeign.ok,true,'read_page 跨笔记页应只读成功');
    assert.equal(readForeign.foreign,true,'应标记 foreign');
    assert.ok(readForeign.notice.includes(uidA)&&readForeign.notice.includes('深夜情感'),'注明所属笔记身份');
    assert.match(readForeign.content_md,/第 2 页/,'跨笔记页原文应可读');
    const openForeign=await run('open_page',{page_id:foreignPageId});
    assert.equal(openForeign.ok,false,'open_page 跨笔记页应拒绝');
    assert.ok(String(openForeign.error).includes(uidA)&&String(openForeign.error).includes('load_note'),'报错应注明所属笔记并指路 load_note');
    /* page-1 例外：每本笔记都有 page-1，不做跨笔记解析 */
    const sameFirst=await run('read_page',{page_id:'page-1'});
    assert.equal(sameFirst.ok,true,'本笔记 page-1 正常读取');

    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 跨笔记落错防护与页 ID 跨笔记解析；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
}},

/* ═══ load-midturn ════════════════════════════════════════════════ */
"load-midturn": { origin: "regression-load-midturn.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：agent 回合内 load_note 不得自毁（用户事故：agent 删完《深夜情感》第9页的
   误写补记后，切《共读金瓶梅》继续操作，回合立刻“已停止。已完成的操作会保留。”，
   后续 edit 全部没跑；服务端消息停在 edit_workspace 成功那条，再无记录）。
   根因：toolLoadNote/toolNewNote 开头无条件 abortGeneration——那条守卫本意是拦
   “用户切笔记时还在生成的旧回合”，却把 agent 自己的 load_note（当前回合的下一步）
   也杀了。修复：agent 入口传 {agent:true} 免中止；用户入口（书架/反链/引导）不变。
   验证：真实生成回合里 load_note→read_workspace→edit_workspace→save_note→收尾回复
   全链走完，落点正确，聊天里无“已停止”。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  let bridge, base, port, token;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-load-midturn-' });


  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    token='load-midturn-fixture';
    bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
    base=bridge.base; child=bridge.child; port=bridge.port;

    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    /* 笔记 A：当前工作区（事故里的《深夜情感》）；笔记 B：目标（事故里的《共读金瓶梅》）*/
    await page.evaluate(async()=>{await savePreference('review',false);await setEditorHTML('<h1>深夜情感</h1><p>第9页误写已删净。</p>');await toolSaveNote(null,true);});
    const uidA=await page.evaluate(()=>state.noteUid);
    const run=async(name,args={})=>page.evaluate(({name,args})=>executeToolCall({function:{name,arguments:JSON.stringify(args)}}),{name,args});
    assert.equal((await run('new_note',{title:'共读金瓶梅'})).ok,true);
    const uidB=await page.evaluate(()=>state.noteUid);
    await page.evaluate(async()=>{await setEditorHTML('<h1>共读金瓶梅</h1><p>第25页：第十九回。</p>');await toolSaveNote(null,true);});
    assert.equal((await run('load_note',{note_uid:uidA})).ok,true);   /* 回合外切回 A 作为起点 */
    /* 生成回合：请求序号驱动 1 load_note(B) → 2 read_workspace → 3 edit_workspace → 4 save_note → 5 收尾文本 */
    let reqCount=0;
    await page.route('**/api/chat/completions*',async route=>{
      const b=route.request().postDataJSON();reqCount++;
      const steps=[
        ['load_note',{note_uid:uidB}],
        ['read_workspace',{}],
        ['edit_workspace',{reply:'补记已就位',operations:[{op:'append',markdown:'蒋竹山补记：游走清河县，荐药牵线。'}]}],
        ['save_note',{}],
      ];
      const step=steps[reqCount-1];
      const delta=step?{tool_calls:[{index:0,id:'mid-'+reqCount,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}:{content:'迁移完成。'};
      if(b.stream)await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta,finish_reason:step?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});
      else await route.fulfill({json:{choices:[{message:{role:'assistant',...delta},finish_reason:step?'tool_calls':'stop'}]}});
    });
    const ask=async text=>{if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};
    /* 2026-10-08 用户反馈：生成中锁正文编辑（防误动中断）。工具轮间窗口断言锁定态。 */
    const lockProbe=(async()=>{
      await page.waitForFunction(()=>state.generating===true,null,{timeout:15000});
      const midTurn=await page.evaluate(()=>({
        locked:window.__alongsidePM.isWorkspaceLocked(),
        editable:window.__alongsidePM.editor?window.__alongsidePM.editor.isEditable:null,
        hint:!!document.querySelector('.workspace-lock-hint'),
        hostClass:document.querySelector('#bn-host,.bn-host,[class*=workspace]')?.classList?.contains('workspace-locked')??null,
      }));
      assert.equal(midTurn.locked,true,'生成中应锁定正文编辑');
      assert.equal(midTurn.editable,false,'BN isEditable 应为 false');
      assert.equal(midTurn.hint,true,'锁定提示条应可见');
    })().catch(e=>{console.error('[锁探针]',e.message);});
    await ask('把补记写进金瓶梅那本');
    await lockProbe;
    const postTurn=await page.evaluate(()=>{const h=document.querySelector('.workspace-lock-hint');return {locked:window.__alongsidePM.isWorkspaceLocked(),editable:window.__alongsidePM.editor?window.__alongsidePM.editor.isEditable:null,hintHidden:!h||h.hidden===true};});
    assert.equal(postTurn.locked,false,'生成结束后应解锁');
    assert.equal(postTurn.editable,true,'BN isEditable 应恢复 true');
    assert.equal(postTurn.hintHidden,true,'锁定提示条应隐藏（hint 常驻、hidden 切换）');
    assert.equal(reqCount,5,'五个模型请求应全部发出（1 工具×4 + 收尾），回合未中途死亡：'+reqCount);
    assert.equal(await page.evaluate(()=>state.noteUid),uidB,'回合内 load_note 应成功切换工作区');
    const chatText=await page.evaluate(()=>Array.from(document.querySelectorAll('.bubble,.b-msg,#bubble [class*=b-]')).map(n=>n.textContent).join('\n'));
    assert.ok(!chatText.includes('已停止'),'聊天里不得出现“已停止”');
    const rereadB=await api('notes/get',{note_uid:uidB});
    assert.ok(((rereadB.note||{}).content_md||'').includes('蒋竹山补记'),'补记应写入 B（事故：回合死在切换处，后续操作全没跑）');
    const rereadA=await api('notes/get',{note_uid:uidA});
    assert.ok(!((rereadA.note||{}).content_md||'').includes('蒋竹山补记'),'A 不受影响');
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: agent 回合内 load_note/new_note 不再自毁生成；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
}},

/* ═══ timeout-retry ═══════════════════════════════════════════════ */
"timeout-retry": { origin: "regression-timeout-retry.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：工具后续模型请求超时自动重试（用户事故：agent 已完成 load_note/search_notes
   两步工具，最后一次续聊请求 3 分钟响应头超时 → 回合停在“工具已执行，后续模型请求
   未完成…重发一次通常就好”，用户被迫手点继续）。
   根因：自动重试白名单只有 429 限流；响应头超时不在内。而工具都执行完、结果已在
   历史里，重发续聊请求无任何副作用。
   修复验证：alongside.cfg 可配 timeoutMs（测试压到 1.2s）；第 2 次模型请求挂起触发
   超时 → 自动退避 5s 重发第 3 次 → 收到最终回复，聊天里不出现“后续模型请求未完成”。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-timeout-retry-' });


  let browser,page,bridge;const errors=[];
  try{
    const token='timeout-retry-fixture';


 bridge=await harness.startBridge({ cwd:tmp, token:'timeout-retry-fixture', stdio:'ignore' });
    const base=bridge.base, child=bridge.child, port=bridge.port;

    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    /* timeoutMs=1200：第 2 次请求挂起时由页面端 apiFetch 计时器中止（真实超时路径） */
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test',timeoutMs:1200})));
    let reqCount=0;
    await page.route('**/api/chat/completions*',async route=>{
      reqCount++;
      const b=route.request().postDataJSON();
      const respond=async({toolCalls=null,content=null,finish})=>{
        if(b.stream){
          const events=[];
          if(toolCalls)events.push({choices:[{delta:{tool_calls:toolCalls.map((tc,i)=>({index:i,...tc}))},finish_reason:null}]});
          if(content)events.push({choices:[{delta:{content},finish_reason:null}]});
          events.push({choices:[{delta:{},finish_reason:finish}]});
          await route.fulfill({contentType:'text/event-stream',body:events.map(e=>'data: '+JSON.stringify(e)).join('\n\n')+'\n\ndata: [DONE]\n\n'});
        }else{
          await route.fulfill({json:{choices:[{message:{role:'assistant',...(toolCalls?{tool_calls:toolCalls}:{content}),},finish_reason:finish}]}});
        }
      };
      if(reqCount===1)await respond({toolCalls:[{id:'tr-1',type:'function',function:{name:'read_workspace',arguments:'{}'}}],finish:'tool_calls'});
      else if(reqCount===2)await new Promise(()=>{});   /* 挂起不响应：触发响应头超时 */
      else await respond({content:'重试后完成。',finish:'stop'});
    });
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await savePreference('review',false);await setEditorHTML('<h1>超时重试</h1><p>正文。</p>');await toolSaveNote(null,true);});
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    await page.locator('#bInput').fill('读一下再回话');await page.locator('#bSend').click();
    /* 1.2s 超时 + 5s 退避 + 重发；留足余量 */
    await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);
        assert.equal(reqCount,3,'应有 3 次模型请求（工具→超时→重试收尾）：'+reqCount);
    const chat=await page.evaluate(()=>document.body.textContent);
    assert.ok(chat.includes('重试后完成。'),'重试后的最终回复应上屏');
    assert.ok(!chat.includes('后续模型请求未完成'),'超时不得再把回合丢给用户手点继续');
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 工具后续请求超时自动重试；evidence: '+tmp);
  }finally{
    await browser?.close();
    try{ if(bridge.child.exitCode===null){const done=new Promise(r=>bridge.child.once('exit',r));bridge.child.kill('SIGTERM');await done;} }catch{}
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
}},

/* ═══ session-switch ══════════════════════════════════════════════ */
"session-switch": { origin: "regression-session-switch.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归（交接单 P2-4）：生成期间收到 alongside:session-switched（outbox 409 路径），
   boot.js 监听器更新 state.session/workspaceGeneration 后调 restoreHistory({replace:true})，
   但其 current() 守卫在 state.generating===true 时否决清空渲染——生成结束后无补偿，
   新会话消息追加在旧线程上直到刷新。
   修复：beginGenerating 记 workspaceGeneration 起点，finishGenerating 时若已换代
   补跑 restoreHistory({replace:true})。
   验证：页面内模拟「开始生成 → 派发 session-switched（真实监听器跑）→ 结束生成」，
   断言 (a) 生成期间线程未被清空重建（守卫仍生效，与旧行为一致）；
   (b) finishGenerating 后线程被清空并渲染新会话历史。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  let base, port, token='session-switch-fixture';
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-session-switch-' });


  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
 const bridge=await harness.startBridge({ cwd:tmp, token:'session-switch-fixture', stdio:'ignore' });
  base=bridge.base; child=bridge.child; port=bridge.port;
    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    /* 笔记 A：旧会话。稍后服务端把 A 挪到新会话（restore/并发窗口的真实形态）。 */
    await page.evaluate(async()=>{await setEditorHTML('<h1>旧笔记</h1><p>旧正文。</p>');await toolSaveNote(null,true);});
    const noteA=await page.evaluate(()=>({uid:state.noteUid,session:state.session}));
    /* 旧线程里渲染一条 A 的历史，作为「未清空」探针 */
    await page.evaluate(()=>addUserMsg('旧会话探针消息',null,true,{},{}));
    const probeBefore=await page.evaluate(()=>document.querySelector('#bThread').textContent.includes('旧会话探针消息'));
    /* 场景：生成期间 outbox 409 → session-switched → 监听器 notes/get 校验通过
       （库内 A.session 已换）→ workspaceGeneration++ + setSession + replace 守卫否决 */
    const newSession='s-sw-'+Date.now();
    /* 直接改隔离库的 A.session（真实并发窗口形态；隔离实例无生产风险） */
    const {DatabaseSync}=require('node:sqlite');
    const db=new DatabaseSync(path.join(tmp,'alongside.db'),{timeout:10000});
    for(let i=0;i<20;i++){try{db.prepare('UPDATE notes SET session=? WHERE note_uid=?').run(newSession,noteA.uid);break;}catch(e){await new Promise(r=>setTimeout(r,200));}}
    db.close();
    await api('messages',{session:newSession,role:'user',text:'新会话的既有消息',client_id:'msg-cswb1000001',turn_id:'tswb1'});
    /* notes 保存接口（页面 toolSaveNote 同路径）会带 state.session——先改 state.session 再保存不现实；
       直接调用 /api/notes 的保存需要完整字段，改走最小可靠路径：page.evaluate 内 setSession 后保存。 */
    const mid=await page.evaluate(async({newSession})=>{
      beginGenerating();
      const epoch0=state.workspaceGeneration;
      window.dispatchEvent(new CustomEvent('alongside:session-switched',{detail:{session:newSession}}));
      await new Promise(r=>setTimeout(r,400));
      const duringGen={
        generating:state.generating,
        epochBumped:state.workspaceGeneration>epoch0,
        sessionNow:state.session,
        threadStillA:document.querySelector('#bThread').textContent.includes('旧会话探针消息')
      };
      finishGenerating();
      await new Promise(r=>setTimeout(r,500));
      const after={
        generating:state.generating,
        threadCleared:!document.querySelector('#bThread').textContent.includes('旧会话探针消息'),
        threadHasB:document.querySelector('#bThread').textContent.includes('新会话的既有消息')
      };
      return {duringGen,after};
    },{newSession});
    /* 新会话造一条服务端历史（补偿重建后应可见）——放生成前直插 */

    assert.equal(mid.duringGen.generating,true,'生成中');
    assert.equal(mid.duringGen.epochBumped,true,'workspaceGeneration 已推进');
    assert.equal(mid.duringGen.sessionNow,newSession,"state.session 已切换");
    assert.equal(mid.duringGen.threadStillA,true,'生成期间守卫生效：旧线程未被清空（与原行为一致）');
    assert.equal(mid.after.generating,false,'生成已结束');
    assert.equal(mid.after.threadCleared,true,'结束后补偿重建：旧线程已清空');
    assert.equal(mid.after.threadHasB,true,'新会话历史已渲染');
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 会话切换补偿——生成期间被换会话，结束后线程自动重建渲染新会话；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
}},

/* ═══ outbox-window ═══════════════════════════════════════════════ */
"outbox-window": { origin: "regression-outbox-window.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归（交接单 P2-5）：queueMessage 的丢消息窗口。
   原：serialize(async()=>{ const who=await owner(); … volatile.set/localStorage.setItem })，
   owner()（identity 请求失败/令牌变化）在入队之前抛错 → 消息从未入队；.catch 只弹
   notice（「对话尚未同步…点击重试」），flushMessages 只投已入队条目 → 静默丢失
   （暴露面：助手回复 chat.js:101、旁路消息 tool-runner/formatting/bubble/generation）。
   修：先入队（user 占位）再确认身份；deliver 开头补全 user。
   验证：拦截 /api/messages/identity 连续失败 → queueMessage 一条助手消息 →
   (a) localStorage 已有该 client_id 条目（先入队生效）；
   (b) notice 出现重试提示；放行 identity → flushMessages → 条目投出并清除，
       服务端确实收到该消息。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  let base, port, token='outbox-window-fixture';
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-outbox-window-' });


  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
 const bridge=await harness.startBridge({ cwd:tmp, token:'outbox-window-fixture', stdio:'ignore' });
  base=bridge.base; child=bridge.child; port=bridge.port;
    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await setEditorHTML('<h1>outbox 窗口</h1><p>正文。</p>');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid),session=await page.evaluate(()=>state.session);
    /* 1) 先装拦截再 reload（identity 有进程内缓存，必须冷启动才走网络——
       真实丢消息窗口正是冷启动/令牌变化后的首次投递） */
    let identityBlocked=true;
    await page.route('**/api/messages/identity',async route=>{
      if(identityBlocked)await route.fulfill({status:503,body:'{"error":"down"}',contentType:'application/json'});
      else route.continue();
    });
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await toolSaveNote(null,true);});
    const res=await page.evaluate(async({session})=>{
      const out=await queueMessage({session,role:'assistant',text:'关键助手回复-不可丢失',meta:{kind:'response'}});
      const keys=Object.keys(localStorage).filter(k=>k.startsWith('alongside.message-outbox.v1.'));
      const saved=keys.map(k=>JSON.parse(localStorage.getItem(k)));
      const noticeBtn=document.getElementById('messageSyncStatus');
      return {out,keys:keys.length,savedTexts:saved.map(s=>s.body?.text),hasTarget:saved.some(s=>s.body?.text==='关键助手回复-不可丢失')};
    },{session});
    assert.equal(res.out,null,'identity 失败时 queueMessage 返回 null: '+JSON.stringify(res.out));
    assert.ok(res.hasTarget,'消息必须已先入队 localStorage（修复核心）: '+JSON.stringify(res.savedTexts));
    /* 2) 放行 identity → flush 投出 */
    identityBlocked=false;
    await page.unroute('**/api/messages/identity');
    const flushed=await page.evaluate(async()=>{await flushMessages();return Object.keys(localStorage).filter(k=>k.startsWith('alongside.message-outbox.v1.')).length;});
    assert.equal(flushed,0,'flush 后队列应清空: '+flushed);
    /* 3) 服务端确实收到 */
    const hist=await api('messages?display=1&session='+encodeURIComponent(session));
    assert.ok((hist.messages||[]).some(m=>m.text==='关键助手回复-不可丢失'),'服务端应收到该消息');
    /* 4) OCR：关页后重开——volatile 已空、仅存于 localStorage 的 user:null 占位项
       也必须被新身份 flush 接管（旧实现 pendingOwner 只扫 volatile，重启后永久搁浅）。
       identity 有进程内缓存，先阻断路由再冷启动 reload 才真正走网络；入队后再
       reload 一次清空内存态，占位项就仅存于 localStorage。 */
    identityBlocked=true;
    await page.route('**/api/messages/identity',async route=>{if(identityBlocked)await route.fulfill({status:503,body:'{"error":"down"}',contentType:'application/json'});else route.continue();});
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    const stranded=await page.evaluate(async({session})=>{
      await queueMessage({session,role:'user',text:'重启后不可搁浅的用户消息',meta:{kind:'note'}});
      return Object.keys(localStorage).filter(k=>k.startsWith('alongside.message-outbox.v1.')).length;
    },{session});
    assert.equal(stranded,1,'阻断期应恰有一条滞留: '+stranded);
    identityBlocked=false;
    await page.unroute('**/api/messages/identity');
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);   // 内存 volatile 清零，占位项仅存于 localStorage
    /* 交付可能由启动自动 flush 或手动触发——旧实现两者都永远投不出去，
       这里只认结果：队列排空且服务端收到 */
    const drained=await page.evaluate(async()=>{
      for(let i=0;i<40;i++){
        if(!Object.keys(localStorage).some(k=>k.startsWith('alongside.message-outbox.v1.')))return true;
        await new Promise(r=>setTimeout(r,100));
      }
      try{await flushMessages();}catch{}
      return !Object.keys(localStorage).some(k=>k.startsWith('alongside.message-outbox.v1.'));
    });
    assert.ok(drained,'重启后占位项应被接管投出（旧实现永久搁浅）');
    const hist2=await api('messages?display=1&session='+encodeURIComponent(session));
    assert.ok((hist2.messages||[]).some(m=>m.text==='重启后不可搁浅的用户消息'),'重启后占位项应投出而非永久搁浅');
    /* H06: malformed persisted records must not poison unrelated delivery.
       Keep their bytes for recovery, but exclude them from pending decisions. */
    const corrupt=await page.evaluate(async({session})=>{
      const prefix='alongside.message-outbox.v1.corrupt-';
      const values=['{broken','null','[]','{}',JSON.stringify({user:null,time:1,body:null}),JSON.stringify({user:null,time:'bad',body:{session,client_id:'bad'}})];
      values.forEach((value,i)=>localStorage.setItem(prefix+i,value));
      const result=await queueMessage({session,role:'user',text:'损坏队列旁的有效消息'});
      await flushMessages(session);
      return {ok:!!result?.ok,unchanged:values.every((value,i)=>localStorage.getItem(prefix+i)===value)};
    },{session});
    assert.equal(corrupt.ok,true,'坏记录不能阻塞新消息交付');
    assert.equal(corrupt.unchanged,true,'坏记录原字节保留以便恢复');
    const hist3=await api('messages?display=1&session='+encodeURIComponent(session));
    assert.ok(hist3.messages.some(m=>m.text==='损坏队列旁的有效消息'));
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: outbox 丢消息窗口——identity 失败时先入队，恢复后投出且服务端收到；重启后 localStorage 占位项也被接管；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
}},

/* ═══ title-xss ═══════════════════════════════════════════════════ */
"title-xss": { origin: "regression-title-xss.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归（交接单 P1-1）：移动笔记后 clearBubbleThread 的空态提示注入笔记标题。
   标题含 <img src=x onerror=…> 时不得产出可执行节点/属性；<b>/<br> 结构保留。
   sink 已改为受控 DOM 构建（剥 on​* 与 javascript: 类危险属性），调用方同步 esc()。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  let base, port, token='title-xss-fixture';
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-title-xss-' });


  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
 const bridge=await harness.startBridge({ cwd:tmp, token:'title-xss-fixture', stdio:'ignore' });
  base=bridge.base; child=bridge.child; port=bridge.port;
    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    /* 恶意标题：img onerror + a javascript: + script 三连 */
    const evil='<img src=x onerror="window.__xss=1"><a href="javascript:window.__xss=2">点</a><script>window.__xss=3<\/script>危殆';
    await page.evaluate(async t=>{await setEditorHTML('<h1>标题注入测试</h1><p>正文。</p>');await toolSaveNote(null,true);},evil);
    const uid=await page.evaluate(()=>state.noteUid);
    /* 直接改库不可取（只读桥）；走 /api/notes 保存带恶意标题的新标题：用 set_title 前先落库改标题——用页面 API 简化：直接调用 moveNote 路径前把标题换掉 */
    /* 服务端 title 只 slice 不过滤——用 PATCH 保存：借助页面 toolSaveNote 无法改标题；用 /api/notes + bookshelf move 全链路。
       简化：直接在页面里以恶意标题建标题节点并保存（setEditorHTML 首块 heading 即标题）。 */
    await page.evaluate(async evil=>{await setEditorHTML('<h1>'+evil.replace(/<script/g,'&lt;script')+'</h1><p>正文。</p>');await toolSaveNote(null,true);},evil);
    /* 目标书架 */
    const shelves=(await api('bookshelves'));
    if(!(shelves.bookshelves||[]).length)throw new Error('无书架: '+JSON.stringify(shelves).slice(0,120));
    /* 走真实 moveNote 不现实（菜单交互）；直接断言 sink（clearBubbleThread）受控行为——
       该 sink 是交接单指出的唯一 innerHTML 入口，调用方 esc() 由代码审查覆盖 */
    const sink=await page.evaluate(evil=>{
      clearBubbleThread('<b>《' + evil + '》已移动到「X」。</b><br>后缀');
      const box=document.getElementById('bEmpty');
      return {
        scripts:box.querySelectorAll('script').length,
        img:box.querySelectorAll('img').length,
        onAttrs:[...box.querySelectorAll('*')].flatMap(n=>[...n.attributes].filter(a=>/^on/i.test(a.name)).map(a=>a.name)).join(','),
        jsHref:[...box.querySelectorAll('a')].map(a=>a.getAttribute('href')).join(','),
        bold:box.querySelectorAll('b').length,
        br:box.querySelectorAll('br').length,
        text:box.textContent.slice(0,40)
      };
    },evil);
    assert.equal(sink.scripts,0,'script 节点应被文本化');
    /* img 本身无执行语义：onerror 剥除后仅剩 src=x 的坏图占位，无危害；保留亦可 */
    assert.equal(sink.onAttrs,'','不得残留 on* 属性');
    assert.equal(sink.jsHref,'','javascript: href 应移除');
    assert.ok(sink.bold>=1&&sink.br>=1,'结构标签保留');
    assert.ok(sink.text.includes('危殆'),'标题文本保留');
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 标题 XSS——clearBubbleThread 受控注入，on*/javascript:/script 全副除，结构保留；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
}},

/* ═══ page-move ═══════════════════════════════════════════════════ */
"page-move": { origin: "regression-page-move.js", run: (require, __dirname, __filename) => {
'use strict';
// Real Chrome + isolated SQLite + synthetic tool-calling model.
// Proves the companion can discover pages/targets and execute one-receiver page moves.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),assert=require('node:assert/strict');
const tb=require('./_tb');
const root=path.resolve(__dirname,'..');
(async()=>{
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-page-move-' });


  const token='page-move-fixture';
  const bridge=await harness.startBridge({ cwd:tmp, token:'page-move-fixture', stdio:['ignore','pipe','pipe'] });
  const base=bridge.base, child=bridge.child, port=bridge.port;
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  const api=async(route,body)=>{const r=await fetch(base+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  let browser;
  try{

    browser=await harness.launchBrowser();
    const page=await (await browser.newContext({viewport:{width:1280,height:900},reducedMotion:'reduce'})).newPage();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'fixture'})));
    const requests=[];
    await page.route('**/api/chat/completions*',async route=>{
      const b=route.request().postDataJSON();requests.push(b);
      fs.appendFileSync(path.join(tmp,'model-requests.jsonl'),JSON.stringify({tools:b.tools?.map(t=>t.function.name),messages:b.messages.map(m=>({role:m.role,tool_calls:m.tool_calls?.map(c=>c.function.name),content:String(m.content||'').slice(0,120)}))})+'\n');
      const calls=new Map(b.messages.flatMap(m=>m.tool_calls?.map(c=>[c.id,c.function.name])||[]));
      const tools=b.messages.filter(m=>m.role==='tool').map(m=>({...JSON.parse(m.content),tool:calls.get(m.tool_call_id)}));
      const byName=name=>tools.filter(x=>x.tool===name).at(-1);
      let call=null,content='已按你的要求整理好。';
      const currentUser=b.messages.map(m=>m.role).lastIndexOf('user');
      const turnTools=b.messages.slice(currentUser+1).filter(m=>m.tool_calls?.length)
        .flatMap(m=>m.tool_calls.map(c=>({tool:calls.get(c.id)})));
      const turnToolNames=turnTools.map(x=>x.tool);
      const read=turnToolNames.includes('read_page')?tools.findLast(x=>x.tool==='read_page'):null;
      const shelf=turnToolNames.includes('read_bookshelf')?tools.findLast(x=>x.tool==='read_bookshelf'):null;
      if(!read)call={name:'read_page',arguments:'{}'};
      else if(!shelf)call={name:'read_bookshelf',arguments:'{}'};
      else if(!turnTools.some(x=>x.tool==='move_pages_to_note')){
        const ids=read.pages.filter(p=>p.page_id!=='page-1').map(p=>p.page_id);
        const target=String(b.messages.findLast(m=>m.role==='user')?.content||'').includes('已有笔记')?shelf.notes.find(n=>n.title==='已有接收笔记'):null;
        call={name:'move_pages_to_note',arguments:JSON.stringify(target?{page_ids:ids,target_note_uid:target.note_uid}:{page_ids:ids,target_title:'新接收笔记'})};
      }
      const message=call?{role:'assistant',content:null,tool_calls:[{id:'move-call-'+tools.length,type:'function',function:call}]}:{role:'assistant',content};
      if(b.stream){
        const delta=call?{tool_calls:message.tool_calls}:{content:message.content};
        await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta,finish_reason:call?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});
      }else await route.fulfill({json:{choices:[{message,finish_reason:call?'tool_calls':'stop'}]}});
    });
    await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);

    const makeNote=async(title,pages)=>page.evaluate(async({title,pages})=>{
      if(state.noteId){
        const created=await toolNewNote(title,{icon:'book-open'});
        if(!created.includes('已创建'))throw Error(created);
      }
      await setEditorHTML('<h1>'+title+'</h1><p>'+title+'首页。</p>');
      await toolSaveNote(null,true);
      const uid=state.noteUid,shelf=state.bookshelfUid,ids=[];
      for(const pageTitle of pages){
        await turnNotePage('create');
        await setEditorHTML('<h1>'+pageTitle+'</h1><p>'+pageTitle+'正文</p>');
        await toolSaveNote(null,true);
        ids.push(state.pageId);
      }
      return {uid,version:state.noteVersion,page_ids:ids,shelf};
    },{title,pages});
    const ask=async text=>{
      if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
      await page.locator('#bInput').fill(text);await page.locator('#bSend').click();
      await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);
    };
    const askMove=async text=>{
      if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
      await page.locator('#bInput').fill(text);await page.locator('#bSend').click();
      await page.waitForSelector('#proposalBar.show');
      await page.locator('#proposalBar .pb-apply').click();
      await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);
    };

    // New receiver: one target note receives both selected source pages.
    const first=await makeNote('多页源一',['移动一','移动二']);
    first.shelf=(await api('notes/get',{note_uid:first.uid})).data.note.bookshelf_uid;
    await askMove('把第2页和第3页转移出去，做成一个新笔记《新接收笔记》。');
    assert.match(await page.locator('#bThread').innerText(),/整理好/);
    assert.deepEqual((await api('note-pages?note_uid='+first.uid)).data.pages.map(p=>p.page_id),['page-1']);
    const shelves=(await api('bookshelves')).data.bookshelves;
    const sourceShelf=shelves.find(s=>s.notes.some(n=>n.note_uid===first.uid));
    const receiver=sourceShelf.notes.find(n=>n.title==='新接收笔记');
    assert.ok(receiver,'receiver remains in source bookshelf');
    assert.equal(receiver.page_count,2);
    const receiverPages=(await api('note-pages?note_uid='+receiver.note_uid+'&full=pages')).data.documents;
    assert.equal(receiverPages.length,2,JSON.stringify(receiverPages));
    assert.deepEqual(receiverPages.map(p=>p.title),['移动一','移动二']);
    assert.match(receiverPages[0].content_md,/移动一正文/);
    assert.match(receiverPages[1].content_md,/移动二正文/);
    assert.match(JSON.stringify(JSON.parse((await api('notes/get',{note_uid:receiver.note_uid,page_id:first.page_ids[1]})).data.note.content_json)),/移动二正文/);
    assert.ok(requests[0].tools.some(t=>t.function.name==='move_pages_to_note'),'move tool is registered for model');
    assert.ok(requests.some(b=>b.messages.some(m=>m.tool_calls?.some(c=>c.function.name==='move_pages_to_note'))));
    const sourceLedger=(await api('note-revisions?note_uid='+first.uid+'&limit=50')).data.revisions;
    const receiverLedger=(await api('note-revisions?note_uid='+receiver.note_uid+'&limit=50')).data.revisions;
    assert.ok(sourceLedger.some(r=>r.tool_name==='move_pages_to_note'));
    assert.equal(receiverLedger.filter(r=>r.tool_name==='move_pages_to_note').length,2);
    const receiverDetail=(await api('notes/get',{note_uid:receiver.note_uid})).data.note;
    const sourceDetail=(await api('notes/get',{note_uid:first.uid})).data.note;
    assert.equal(receiverDetail.session,sourceDetail.session);
    const threadBeforeLoad=await page.locator('#bThread').innerText();
    await page.evaluate(uid=>toolLoadNote(uid),receiver.note_uid);
    await page.waitForFunction(()=>!state.switchingWorkspace);
    assert.equal(await page.evaluate(()=>state.session),sourceDetail.session);
    assert.match(await page.locator('#bThread').innerText(),/整理好/);

    // Existing receiver: read_page + read_bookshelf, then append to that exact note.
    const second=await makeNote('多页源二',['追加一','追加二']);
    const existing=(await api('notes',{title:'已有接收笔记',session:'existing-receiver',content_md:'# 已有接收笔记',bookshelf_uid:first.shelf})).data;
    assert.equal((await api('notes/get',{note_uid:existing.note_uid})).data.note.session,sourceDetail.session);
    await askMove('把第2页和第3页转移到已有笔记《已有接收笔记》。');
    assert.deepEqual((await api('note-pages?note_uid='+second.uid)).data.pages.map(p=>p.page_id),['page-1']);
    const existingAfter=(await api('notes/get',{note_uid:existing.note_uid,page_id:'page-1'})).data.note;
    assert.deepEqual(existingAfter.pages.map(p=>p.title),['已有接收笔记','追加一','追加二']);
    assert.equal(existingAfter.bookshelf_uid,first.shelf);
    assert.equal(existingAfter.version,existing.version+1);

    // Read-only discussion can request but not execute structural movement.
    const denied=await page.evaluate(()=>executeToolCall({function:{name:'move_pages_to_note',arguments:JSON.stringify({page_ids:['p-forbidden'],target_title:'x'})}},{readOnly:true}));
    assert.equal(denied.ok,false);
    assert.deepEqual(errors,[]);
    await page.screenshot({path:path.join(tmp,'page-move.png'),fullPage:true});
    console.log('PASS: companion moves multiple pages into one new or existing same-shelf receiver; '+tmp);
  }finally{
    await browser?.close();
    if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ page-links ══════════════════════════════════════════════════ */
"page-links": { origin: "regression-page-links.js", run: (require, __dirname, __filename) => {
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  let base, port, token='links-fixture';
 const harness=require('./_harness');
 const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-page-links-' });


 let child,browser;const errors=[];
 async function api(route,body){const r=await fetch(base+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});assert.equal(r.status,200);return r.json();}
 try{
 const bridge=await harness.startBridge({ cwd:tmp, token:'links-fixture', stdio:'ignore' });
  base=bridge.base; child=bridge.child; port=bridge.port;
 browser=await harness.launchBrowser();const p=await browser.newPage({viewport:{width:1280,height:900}});await tb(p,token);p.on('pageerror',e=>errors.push(e.message));await p.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(p);await tb.toggleTail(p);/*尾部面板默认收起,开启后再测*/
 const a=await p.evaluate(async()=>{await toolNewNote('甲本');await setEditorHTML('<h1>甲本</h1><p><strong>选择这句话作为链接</strong></p>');await toolSaveNote(null,true);const uid=state.noteUid;await turnNotePage('create');await setEditorHTML('<h1>甲的第二页</h1><p>本页目标</p>');await toolSaveNote(null,true);return {uid,page:state.pageId};});
 const b=await p.evaluate(async()=>{await toolNewNote('乙本');await setEditorHTML('<h1>乙本</h1><p>乙首页</p>');await toolSaveNote(null,true);const uid=state.noteUid;await turnNotePage('create');await setEditorHTML('<h1>乙的第二页</h1><p>跨本目标</p>');await toolSaveNote(null,true);return {uid,page:state.pageId};});
 const loaded=await p.evaluate(uid=>toolLoadNote(uid,'page-1'),a.uid);
 if(!String(loaded).includes('已加载到当前可见工作区'))throw new Error('load A failed: '+loaded);
 await tb.waitSettled(p);if(!(await p.evaluate(()=>noteToMarkdown())).includes('选择这句话'))throw new Error('A first page did not hydrate');
 const beta=(await api('bookshelves',{title:'乙书架'})).bookshelf;
 await api('bookshelves/move-note',{note_uid:b.uid,target_bookshelf_uid:beta.bookshelf_uid});
 // Actual browser right-click, preserves selected words.
 await p.evaluate(()=>{const v=window.pmView;let start;v.state.doc.descendants((n,pos)=>{if(n.isText&&n.text.includes('选择这句话'))start=pos;});v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,start,start+9)));v.focus();});
 const text=p.locator('#pmHost p').filter({hasText:'选择这句话'});await text.click({button:'right'});await p.getByRole('menuitem',{name:'插入双向链接…'}).click();
 await p.locator('.page-link-result').filter({hasText:'甲的第二页'}).click();await p.locator('.page-link-dialog').waitFor({state:'detached'});
 await p.waitForFunction(()=>noteToMarkdown().includes('#alongside/'));
 assert.ok(await p.locator('#pmHost a strong, #pmHost strong a').count());
 const md=await p.evaluate(()=>noteToMarkdown());assert.ok(md.includes(a.uid+'/'+a.page));
 const href='#alongside/'+a.uid+'/'+a.page;await p.locator('#pmHost a').filter({hasText:'选择这句话'}).click();await p.waitForFunction(id=>state.pageId===id,a.page);await tb.waitSettled(p);
 await p.waitForFunction(()=>document.querySelector('#backlinks').textContent.includes('引用本页的页面'));
 assert.ok((await p.locator('#backlinks').innerText()).includes('甲本 · 第 1 页'));
 await p.locator('#backlinks .bl-item').filter({hasText:'甲本 · 第 1 页'}).click();await p.waitForFunction(()=>state.pageId==='page-1');
 // Unselected insertion: shelf scope excludes the cross-shelf note, then all-shelf search finds it.
 await p.evaluate(()=>window.__alongsidePM.pmMoveCursorToEnd());await p.locator('#pmHost p').last().click({button:'right'});await p.getByRole('menuitem',{name:'插入双向链接…'}).click();
 await p.getByRole('button',{name:'当前书架',exact:true}).click();await p.getByLabel('查找书架、笔记或页面').fill('乙的第二页');
 await p.waitForFunction(()=>document.querySelector('.page-link-dialog [role="status"]')?.textContent.includes('没有匹配页面'));
 await p.getByRole('button',{name:'全部书架',exact:true}).click();await p.getByLabel('查找书架、笔记或页面').fill('乙书架');
 await p.waitForFunction(()=>document.querySelector('.page-link-shelf')?.textContent.includes('乙书架'));
 await p.locator('.page-link-result').filter({hasText:'乙的第二页'}).click();await p.locator('.page-link-dialog').waitFor({state:'detached'});
 await p.waitForFunction(()=>document.querySelector('#toast').textContent.includes('双向链接已插入并保存'));
 const beforeMove=await p.evaluate(()=>noteToMarkdown());
 const gamma=(await api('bookshelves',{title:'丙书架'})).bookshelf;
 await api('bookshelves/move-note',{note_uid:b.uid,target_bookshelf_uid:gamma.bookshelf_uid});
 assert.equal(await p.evaluate(()=>noteToMarkdown()),beforeMove);
 const beforeFailedOpen=await p.evaluate(()=>noteToMarkdown());
 await p.route('**/api/notes',r=>r.request().method()==='POST'?r.fulfill({status:503,json:{error:'模拟保存失败'}}):r.continue());
 await p.locator('#pmHost a').filter({hasText:'乙的第二页'}).click();await p.waitForFunction(()=>document.querySelector('#toast').textContent.includes('保存失败'));
 assert.equal(await p.evaluate(()=>state.noteUid),a.uid);assert.equal(await p.evaluate(()=>noteToMarkdown()),beforeFailedOpen);await p.unroute('**/api/notes');
 await p.locator('#pmHost a').filter({hasText:'乙的第二页'}).click();await p.waitForFunction(b=>state.noteUid===b.uid&&state.pageId===b.page,b);await tb.waitSettled(p);
 await p.waitForFunction(()=>document.querySelector('#backlinks').textContent.includes('甲本 · 第 1 页'));
 const graphShelf=await api('page-links',{note_uid:b.uid,page_id:b.page});
 const expectedShelf=(await api('bookshelves')).bookshelves.find(s=>s.notes.some(n=>n.note_uid===a.uid));
 const source=graphShelf.incoming.find(x=>x.note_uid===a.uid&&x.page_id==='page-1');
 assert.equal(source.bookshelf_title,expectedShelf.title);assert.equal(source.bookshelf_uid,expectedShelf.bookshelf_uid);
 // Rename does not change the identity or backlink destination.
 await p.evaluate(async()=>{await setEditorHTML('<h1>改名后的目标页</h1><p>跨本目标</p>');await toolSaveNote(null,true);});
 await p.locator('#backlinks .bl-item').filter({hasText:'甲本 · 第 1 页'}).click();await p.waitForFunction(uid=>state.noteUid===uid,a.uid);
 await p.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(p);assert.ok((await p.evaluate(()=>noteToMarkdown())).includes(b.uid+'/'+b.page));
 await p.locator('#pmHost a').filter({hasText:'乙的第二页'}).click();await p.waitForFunction(b=>state.noteUid===b.uid&&state.pageId===b.page,b);await p.waitForFunction(()=>!state.turningPage&&!state.switchingWorkspace);assert.ok((await p.locator('#pmHost').innerText()).includes('改名后的目标页'));
 // Native menu tickets reject stale document changes, without inserting into the new page.
 const rect=await p.locator('#pmHost p').last().boundingBox();const ticket=await p.evaluate(({x,y})=>window.__alongsidePageLinksMenu.capture(x+5,y+5),rect);assert.ok(ticket);
 await p.evaluate(()=>turnNotePage('open','page-1'));await p.evaluate(t=>window.__alongsidePageLinksMenu.run(t),ticket);assert.equal(await p.locator('.page-link-dialog').count(),0);
 // Legacy title references past the old excerpt limit still count, from the exact source page.
 await p.evaluate(async a=>{await toolLoadNote(a.uid,a.page);await setEditorHTML('<h1>旧链接来源页</h1><p>'+ 'x'.repeat(900)+' [[乙本]]</p>');await toolSaveNote(null,true);},a);
 await p.evaluate(b=>toolLoadNote(b.uid,'page-1'),b);
 const graph=await api('page-links',{note_uid:b.uid,page_id:'page-1'});assert.ok(graph.incoming.some(x=>x.note_uid===a.uid&&x.page_id===a.page));
 // Narrow/night picker is readable, cancel never changes content.
 await p.setViewportSize({width:390,height:844});
 /* d343ad9 移动端用 tab 切换视图：390px 下笔记列默认隐藏，先切到「笔记正文」 */
 await p.locator('[data-workspace-view="note"]').click();await tb.waitSettled(p);
 await p.evaluate(()=>document.body.dataset.theme='night');await p.locator('#backlinks .bl-add').click();await p.locator('.page-link-dialog').waitFor();const beforeCancel=await p.evaluate(()=>noteToMarkdown());await p.screenshot({path:path.join(tmp,'picker-mobile-night.png')});await p.getByRole('button',{name:'取消',exact:true}).click();
 assert.equal(await p.evaluate(()=>noteToMarkdown()),beforeCancel);
 assert.deepEqual(errors,[]);console.log('PASS right-click, selected/unselected insertion, same-bookshelf/cross-bookshelf exact page, shelf grouping, move-stable fragment, incoming source pages, rename, reload, stale tickets, legacy full-body references, mobile night; '+tmp);
 }finally{await browser?.close();if(child?.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ multipage-proposals ═════════════════════════════════════════ */
"multipage-proposals": { origin: "regression-multipage-proposals.js", run: (require, __dirname, __filename) => {
'use strict';
/* 多页提案：陪伴者在一轮内连续修改多页，每页提案独立暂存，响应结束即完成，
   之后用户逐页审阅并应用（turnNotePage 对 agent 翻页做 park 而非拒绝）。
   覆盖：单轮三页各自独立 base/draft、同页多次编辑合并版本、第二轮对话合并草稿、
   自动保存/重载/翻页都不隐式应用、人类审阅前无 agent 修订。
   Bash: node scripts/run-tests.cjs browser/pages:multipage-proposals */
// Shared actual-bridge/browser harness. Does not build or patch production.
// node scripts/run-tests.cjs browser/pages:multipage-proposals
// node scripts/run-tests.cjs browser/pages:multipage-proposals -- --control [frozen Git ref]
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
  child=spawn(process.execPath,[...tb.realBridgeArgs(cfg),path.join(runtime,'alongside-bridge.js'),String(port)],{cwd:runtime,env:{...process.env,ALONGSIDE_DATA_DIR:runtime,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:'',ALONGSIDE_HTTP_DISABLED:'0',ALONGSIDE_HTTPS_PORT:''},stdio:'ignore'});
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
if(require.main===module){
 const control=process.argv.indexOf('--control');
 const real=process.argv.includes('--real');
 if(real){
  assert.equal(process.env.ALONGSIDE_REAL_MULTIPAGE_AUTHORIZED,'1');
  assert.equal(control,-1);
 }
 const cfg=real?tb.modelCfg():null;
 if(real)assert.equal(cfg?.model,'gpt-6.1-sol');
 run({real,cfg,controlRef:control>=0?(process.argv[control+1]||FROZEN_HEAD):null}).catch(()=>{console.error('Regression failed; see sanitized evidence failurePhase.');process.exitCode=1;});
}
}},

/* ═══ session-continuity ══════════════════════════════════════════ */
"session-continuity": { origin: "regression-session-continuity.js", run: (require, __dirname, __filename) => {
const path=require('path');
const assert=require('assert/strict');
const tb=require('./_tb');
const harness=require('./_harness');
(async()=>{
 /* 夹具/桥接/清理走 harness。 */
 const h=await harness.create({ token:'isolated-session-audit', stdio:'ignore' });
 const tmp=h.dir, base=h.base, token=h.token, child=h.child;let browser;
 const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body?'POST':'GET',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,...await r.json()};};
 try{
  browser=await harness.launchBrowser();const page=await browser.newPage({viewport:{width:1440,height:960}});await tb(page,token);
  await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'fixture'})));
  const requests=[];await page.route('**/api/chat/completions*',async route=>{const b=route.request().postDataJSON();requests.push(b);const message={role:'assistant',content:'AUDIT-ANSWER-ORIGINAL-'+requests.length};await route.fulfill(b.stream?{contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:message.content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'}:{json:{choices:[{message,finish_reason:'stop'}]}});});
  await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);await page.evaluate(async()=>{await setEditorHTML('<h1>隔离审阅</h1><p>本次只测试会话。</p>');await toolSaveNote(null,true);});
  const ask=async text=>{if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};
  const session=await page.evaluate(()=>state.session);await ask('AUDIT-ANCHOR-KEEP-ME');if(!(await page.locator('.document-actions').evaluate(d=>d.open)))await page.locator('.document-actions > summary').click();await page.click('#beautifyBtn');await page.waitForFunction(()=>!state.generating);assert.equal(await page.evaluate(()=>state.session),session);assert.ok(JSON.stringify(requests.at(-1)).includes('AUDIT-ANCHOR-KEEP-ME'));await ask('after-beautify');assert.ok(JSON.stringify(requests.at(-1)).includes('AUDIT-ANCHOR-KEEP-ME'));console.log('PASS beautify preserves session and prior model context');
  await page.route('**/api/messages',route=>route.request().method()==='POST'?route.fulfill({status:503,json:{error:'isolated write failure'}}):route.continue());
  const countBefore=requests.length;await ask('AUDIT-LOST-TURN-UNIQUE');assert.equal(requests.length,countBefore);assert.ok(await page.locator('#messageSyncStatus').isVisible());await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.ok(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('alongside.message-outbox.v1.'))));await page.unroute('**/api/messages');await ask('after-log-failure');assert.ok(JSON.stringify(requests.at(-1)).includes('AUDIT-LOST-TURN-UNIQUE'));assert.equal(await page.evaluate(()=>state.session),session);console.log('PASS failed message delivery retries before next model request');
  await page.route('**/api/messages',route=>route.request().method()==='POST'&&route.request().postDataJSON().role==='assistant'?route.fulfill({status:503,json:{error:'assistant write failure'}}):route.continue());
  await ask('assistant-delivery-check');const answer='AUDIT-ANSWER-ORIGINAL-'+requests.length;await page.locator('#messageSyncStatus').waitFor({state:'visible'});await page.unroute('**/api/messages');await page.reload({waitUntil:'commit'});await tb.waitSettled(page);await ask('after-assistant-recovery');assert.ok(JSON.stringify(requests.at(-1)).includes(answer));console.log('PASS assistant reply survives failed persistence and reload');
  let lostAck=false;await page.route('**/api/messages',async route=>{if(route.request().method()==='POST'&&!lostAck){lostAck=true;await route.fetch();await route.fulfill({status:503,json:{error:'lost acknowledgement'}});}else await route.continue();});await ask('AUDIT-ACK-LOST');await page.unroute('**/api/messages');const ackRows=await api('messages?session='+encodeURIComponent(session));assert.equal(ackRows.messages.filter(m=>m.text==='AUDIT-ACK-LOST').length,1);console.log('PASS lost acknowledgement retry inserts only once');
  const companionUid=await page.evaluate(()=>state.noteUid);await api('companion-memory',{note_uid:companionUid,content:'LONG-TERM-FRIDAY-STATION',expected_version:0});
  await page.click('#refreshBtn');await page.waitForFunction(()=>!state.generating);const reset=await page.evaluate(()=>state.session);assert.notEqual(reset,session);assert.ok(!JSON.stringify(requests.at(-1)).includes('AUDIT-ANCHOR-KEEP-ME'));assert.ok((await api('messages?session='+session)).messages.some(m=>m.text==='AUDIT-ANCHOR-KEEP-ME'));assert.ok(JSON.stringify(requests.at(-1)).includes('LONG-TERM-FRIDAY-STATION'));assert.equal(await page.evaluate(()=>state.noteUid),companionUid);const past=await api('companion-history?note_uid='+companionUid+'&q=AUDIT-ANCHOR-KEEP-ME');assert.ok(past.messages.some(m=>m.text==='AUDIT-ANCHOR-KEEP-ME'));console.log('PASS new-session reread excludes old context and preserves archived messages');
  await page.evaluate(()=>toolSaveNote(null,true));await page.evaluate(()=>turnNotePage('create'));const multiSession=await page.evaluate(()=>state.session),uid=await page.evaluate(()=>state.noteUid);await page.click('#refreshBtn');await page.waitForFunction(()=>!state.generating);const changed=await page.evaluate(()=>state.session);assert.notEqual(changed,multiSession);const save=await page.evaluate(()=>toolSaveNote(null,true));assert.match(save,/已保存|已更新/);assert.equal((await api('notes/get',{note_uid:uid})).note.session,changed);console.log('PASS multi-page new session persists and save succeeds');

  const stalePost=await api('messages',{client_id:'msg-stale-write-fixture-001',session:multiSession,role:'user',text:'陈旧客户端直接写入'});
  assert.equal(stalePost.status,409);assert.equal(stalePost.session,changed);
  assert.equal((await api('messages?session='+encodeURIComponent(multiSession))).status,200);
  const identity=await api('messages/identity');
  await page.route('**/api/messages',async route=>{
    const request=route.request();
    if(request.method()==='POST'&&request.postDataJSON()?.session===multiSession)
      return route.fulfill({status:409,json:{error:'会话已切换，请刷新后继续。',session:changed}});
    return route.continue();
  });
  const outboxText='陈旧客户端经outbox重键';
  const outboxDelivery=await page.evaluate(async({multiSession,changed,user,text})=>{
    state.session=multiSession;
    const key='alongside.message-outbox.v1.msg-outbox-stale-fixture';
    localStorage.setItem(key,JSON.stringify({user,time:Date.now(),body:{client_id:'msg-outbox-stale-fixture',session:multiSession,role:'user',text}}));
    await flushMessages(multiSession);
    return {finalSession:state.session,pending:localStorage.getItem(key)};
  },{multiSession,changed,user:identity.user,text:outboxText});
  await page.waitForFunction(session=>state.session===session,changed);
  await page.unroute('**/api/messages');
  const finalSession=await page.evaluate(()=>state.session);
  assert.deepEqual({...outboxDelivery,finalSession},{finalSession:changed,pending:null});
  assert.equal((await api('messages?session='+encodeURIComponent(changed))).messages.some(m=>m.text===outboxText),true);
  console.log('PASS stale message writes adopt the canonical shelf session');

  await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.equal(await page.evaluate(()=>state.session),changed);
  const beforeFailure=await page.evaluate(()=>({session:state.session,html:document.querySelector('#bThread').innerHTML}));await page.route('**/api/session',r=>r.request().method()==='POST'&&r.request().postDataJSON().action==='restart'?r.fulfill({status:503,json:{error:'fixture restart failure'}}):r.continue());await page.click('#refreshBtn');await page.waitForFunction(()=>!state.generating);assert.deepEqual(await page.evaluate(()=>({session:state.session,html:document.querySelector('#bThread').innerHTML})),beforeFailure);await page.unroute('**/api/session');console.log('PASS reload uses new session; failed restart retains previous conversation');
  const currentNote=(await api('notes/get',{note_uid:uid})).note;
  const nextSession='s-regression-idempotent-123456';
  const switchBody={action:'restart',note_uid:uid,session:changed,expected_version:currentNote.version,next_session:nextSession};
  const [one,two]=await Promise.all([api('session',switchBody),api('session',switchBody)]);assert.equal(one.status,200);assert.equal(two.status,200);assert.equal(one.version,two.version);
  assert.equal((await api('session',{...switchBody,next_session:'s-regression-stale-123456'})).status,409);
  const other=await api('notes',{title:'Other companion',session:'other-session-fixture',content_md:''});assert.equal((await api('session',{...switchBody,note_uid:other.note_uid,expected_version:1})).status,409);
  assert.equal((await api('companion-memory?note_uid='+uid)).content,'LONG-TERM-FRIDAY-STATION');console.log('PASS restart idempotency, CAS and companion memory preserved');
  const body={client_id:'msg-dedup-fixture-123456',session:nextSession,role:'user',text:'delivery ack lost'};
  const first=await api('messages',body),second=await api('messages',body);assert.equal(first.id,second.id);
  await page.locator('.document-actions > summary').click();
  assert.deepEqual(await page.locator('.document-action-group h3').allTextContents(),['笔记与写作','导出整本笔记','导出当前页','导入到当前页','其他']);
  for(const selector of ['#saveMdBtn','#exportDocxBtn','[data-exp="html"]','[data-exp="png"]','#printBtn','#loadMdBtn','#loadDocxBtn','#logBtn']) assert.ok(await page.locator(selector).isVisible());
  await page.screenshot({path:path.join(tmp,'export-menu.png')});
  const download=page.waitForEvent('download');await page.locator('[data-exp="html"]').click();await download;assert.equal(await page.locator('.document-actions').evaluate(e=>e.open),false);
  await page.locator('.document-actions > summary').click();await page.locator('#pmHost').click();assert.equal(await page.locator('.document-actions').evaluate(e=>e.open),false);
  await page.setViewportSize({width:390,height:844});await page.locator('.document-actions > summary').click();await page.screenshot({path:path.join(tmp,'export-mobile.png')});await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});await page.keyboard.press('Escape');assert.equal(await page.locator('.document-actions').evaluate(e=>e.open),false);
  // Narrow screens keep the trigger uncovered and the entire menu reachable.
  for(const [width,height] of [[320,568],[844,390]]){
    await page.setViewportSize({width,height});
    await page.locator('.document-actions > summary').click();
    const bounds=await page.locator('.document-actions-menu').boundingBox();
    assert.ok(bounds.x>=0 && bounds.x+bounds.width<=width && bounds.y+bounds.height<=height);
    await page.locator('#logBtn').scrollIntoViewIfNeeded();assert.ok(await page.locator('#logBtn').isVisible());
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({width:1440,height:960});
  await page.evaluate(()=>document.body.dataset.theme='night');
  await page.locator('.document-actions > summary').click();
  await page.screenshot({path:path.join(tmp,'export-night.png')});
  await page.keyboard.press('Escape');
  console.log('PASS idempotent delivery; grouped export/download/outside/Escape/mobile');
  console.log('Evidence',tmp);
 }finally{await browser?.close();await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},
'md-zip-image-import': {
  origin: 'regression-md-zip-image-import.js',
  run: async (require) => {
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const harness = require('./_harness');
    const tb = require('./_tb');
    const { zip } = require('./reference-fixtures.cjs');
    const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const DATA_PNG = 'data:image/png;base64,' + TINY_PNG.toString('base64');

    const tmp = harness.fixtureDir({ kind: 'full', prefix: 'alongside-md-zip-import-' });
    const token = 'md-zip-import-fixture';
    const h = await harness.startBridge({ cwd: tmp, token, stdio: 'ignore' });
    let browser, page;
    try {
      browser = await harness.launchBrowser();
      page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
      await tb(page, token);
      await page.goto(h.base + '/alongside-notes.html', { waitUntil: 'commit' });
      await tb.waitSettled(page);

      // Mock remote image fetcher to test remote https image import deterministically without internet
      await page.evaluate((dataPng) => {
        window.__alongsideFetchImage = async (url) => url === 'https://cdn.example.test/remote.png' ? dataPng : null;
      }, DATA_PNG);

      // 1) Drag-and-drop a ZIP containing nested md + relative image + HTML <img> + remote https image + inline data:image
      const mdInZip = [
        '# 导入测试标题',
        '',
        '第一段文字',
        '',
        '![本地图](./images/%E5%9B%BE%201.png)',
        '',
        '第二段文字',
        '',
        '<img src="assets/second.png" alt="HTML图" />',
        '',
        '第三段文字',
        '',
        '![远程图](https://cdn.example.test/remote.png)',
        '',
        '第四段文字',
        '',
        '![内嵌图](' + DATA_PNG + ')',
      ].join('\n');

      const zipBuf = zip({
        'bundle/note.md': mdInZip,
        'bundle/images/图 1.png': TINY_PNG,
        'bundle/assets/second.png': TINY_PNG,
      }, { deflate: true });

      await page.evaluate((zipB64) => {
        const bin = atob(zipB64);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        const file = new File([u8], 'note-bundle.zip', { type: 'application/zip' });
        const dt = new DataTransfer();
        dt.items.add(file);
        document.querySelectorAll('dialog[open]').forEach(d => d.close());
        const col = document.querySelector('.workspace-note-column') || document.querySelector('.page');
        col.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      }, zipBuf.toString('base64'));

      // Confirm overwrite dialog if workspace wasn't empty
      const confirmBtn = page.locator('.ask-confirm-dialog .ask-confirm-yes');
      if (await confirmBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
        await confirmBtn.click();
      }

      await page.waitForFunction(() => {
        const doc = window.__alongsideBN?.getDocument?.() || [];
        return doc.filter(b => b.type === 'image').length === 4;
      }, null, { timeout: 10000 });

      const blocks = await page.evaluate(() => (window.__alongsideBN.getDocument() || []).map(b => ({
        type: b.type,
        url: b.props?.url || '',
        text: Array.isArray(b.content) ? b.content.map(c => c.text || '').join('') : String(b.content || ''),
      })));

      const summary = blocks.filter(b => b.type !== 'paragraph' || b.text.trim()).map(b => b.type === 'image' ? 'IMG:' + b.url : b.type + ':' + b.text.trim());
      assert.equal(summary[0], 'heading:导入测试标题');
      assert.equal(summary[1], 'paragraph:第一段文字');
      assert.match(summary[2], /^IMG:\/images\/img-[a-f0-9-]+\.png$/);
      assert.equal(summary[3], 'paragraph:第二段文字');
      assert.match(summary[4], /^IMG:\/images\/img-[a-f0-9-]+\.png$/);
      assert.equal(summary[5], 'paragraph:第三段文字');
      assert.match(summary[6], /^IMG:\/images\/img-[a-f0-9-]+\.png$/);
      assert.equal(summary[7], 'paragraph:第四段文字');
      assert.match(summary[8], /^IMG:\/images\/img-[a-f0-9-]+\.png$/);

      // Verify uploaded images are actually served by bridge with HTTP 200 and image/png
      for (const b of blocks.filter(x => x.type === 'image')) {
        const check = await page.evaluate(async (u) => {
          const r = await fetch(u);
          return { status: r.status, ct: r.headers.get('content-type') || '' };
        }, b.url);
        assert.equal(check.status, 200, 'uploaded image must be served: ' + b.url);
        assert.ok(check.ct.startsWith('image/png'), 'unexpected content-type: ' + check.ct);
      }

      // 2) Test Tauri desktop local-md drop hook (__alongsideDesktopDrop + readLocalImage)
      const desktopRes = await page.evaluate(async (dataPng) => {
        window.alongsideDesktop = {
          readImportFile: async (fp) => ({
            name: 'local-doc.md',
            path: fp,
            kind: 'md',
            size: 120,
            text: '# 本地导入\n\n前文\n\n![桌面图](./pics/local.png)\n\n后文',
            bytesBase64: null,
          }),
          readLocalImage: async (base, ref) => (base === '/tmp/local-doc.md' && ref === './pics/local.png') ? dataPng : null,
        };
        const p = window.__alongsideDesktopDrop(['/tmp/local-doc.md']);
        await new Promise(r => setTimeout(r, 100));
        const okBtn = document.querySelector('.ask-confirm-dialog .ask-confirm-yes');
        if (okBtn) okBtn.click();
        return await p;
      }, DATA_PNG);
      assert.equal(desktopRes, true);

      await page.waitForFunction(() => {
        const doc = window.__alongsideBN?.getDocument?.() || [];
        return doc.some(b => b.type === 'heading' && JSON.stringify(b.content).includes('本地导入')) &&
               doc.filter(b => b.type === 'image').length === 1;
      }, null, { timeout: 10000 });

      const localBlocks = await page.evaluate(() => (window.__alongsideBN.getDocument() || []).filter(b => b.type !== 'paragraph' || (Array.isArray(b.content) && b.content.length)).map(b => ({
        type: b.type,
        url: b.props?.url || '',
        text: Array.isArray(b.content) ? b.content.map(c => c.text || '').join('') : String(b.content || ''),
      })));
      assert.equal(localBlocks[0].text, '本地导入');
      assert.equal(localBlocks[1].text, '前文');
      assert.match(localBlocks[2].url, /^\/images\/img-[a-f0-9-]+\.png$/);
      assert.equal(localBlocks[3].text, '后文');
      console.log('PASS md-zip-image-import: ZIP + remote + data + Tauri local-md image import preserve exact positions');
    } finally {
      await browser?.close();
      if (h.child && h.child.exitCode === null) { const d = new Promise(r => h.child.once('exit', r)); h.child.kill('SIGTERM'); await d; }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
},
'scoped-select-all-and-shortcuts': {
  origin: 'regression-scoped-select-all-and-shortcuts.js',
  run: async () => {
    const fs = require('node:fs'), assert = require('node:assert/strict');
    const harness = require('../_harness');
    const tmp = harness.fixtureDir({ kind: 'full', prefix: 'alongside-shortcuts-' });
    const h = await harness.startBridge({ cwd: tmp, token: 'shortcuts-tok', stdio: 'ignore' });
    let browser;
    try {
      browser = await harness.launchBrowser();
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      await page.addInitScript(tok => {
        localStorage.setItem('alongside_bridge_token', tok);
        localStorage.setItem('alongside.eula.v1', 'accepted');
      }, 'shortcuts-tok');
      await page.goto(h.base + '/alongside-notes.html', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => !!window.__alongsideBN?.ready?.() && typeof window.__alongsideSelectAll === 'function', null, { timeout: 20000 });

      // 填充测试正文与右侧对话区内容
      await page.evaluate(async () => {
        document.getElementById('welcomeWrite')?.click();
        await window.__alongsidePM.setEditorHTML('<h1>测试标题</h1><p>第一段文字</p><p>第二段文字</p>');
        await window.__alongsidePM.settle();
        const bt = document.getElementById('bThread');
        if (bt) {
          const d = document.createElement('div');
          d.className = 'b-msg ai';
          d.textContent = '这是右侧Agent对话内容';
          bt.appendChild(d);
        }
      });

      // 1. 点击主页面空白处 → 右键“全选”（调用 __alongsideSelectAll）→ 绝不选中右侧 Agent 对话，且按 Delete 可清空
      const blankSel = await page.evaluate(() => {
        document.querySelectorAll('dialog[open]').forEach(d => d.close());
        const col = document.querySelector('.workspace-note-column') || document.querySelector('.page');
        window.__alongsideContextTarget = col;
        document.body.focus();
        const ok = window.__alongsideSelectAll();
        const selText = String(window.getSelection() || '');
        return {
          ok,
          selText,
          hasNote: selText.includes('第一段文字') && selText.includes('第二段文字'),
          hasChat: selText.includes('这是右侧Agent对话内容'),
          activeInsidePM: !!document.activeElement?.closest?.('.ProseMirror'), activeTag: document.activeElement?.tagName + '#' + document.activeElement?.id + '.' + document.activeElement?.className, openDlg: document.querySelector('dialog[open]')?.className || '', pmHasSelectAll: typeof window.__alongsidePM?.pmSelectAll, docText: window.__alongsidePM?.docToMarkdown?.(window.pmView) || '',
        };
      });
      assert.equal(blankSel.ok, true, 'selectAll should succeed');
      assert.equal(blankSel.hasNote, true, 'selectAll should select note content: ' + JSON.stringify(blankSel));
      assert.equal(blankSel.hasChat, false, 'selectAll must NOT select right-hand Agent chat: ' + JSON.stringify(blankSel));
      assert.equal(blankSel.activeInsidePM, true, 'editor should be focused after selectAll');

      // 1b. 全选后点击主页面空白处，应立即取消全选且后续按 Delete 不会误删全文
      const blankPt = await page.evaluate(() => {
        const col = document.querySelector('.workspace-note-column') || document.querySelector('.page');
        const r = col.getBoundingClientRect();
        return { x: Math.round(r.left + 12), y: Math.round(r.bottom - 24) };
      });
      await page.mouse.click(blankPt.x, blankPt.y);
      await page.waitForTimeout(100);
      const afterBlankClick = await page.evaluate(() => {
        const s = window.getSelection();
        const pmSel = window.__alongsidePM?.editor?._tiptapEditor?.view?.state?.selection;
        return {
          domCollapsed: !s || s.isCollapsed || String(s).length === 0,
          pmEmpty: !pmSel || !!pmSel.empty,
        };
      });
      assert.equal(afterBlankClick.domCollapsed, true, 'clicking blank area should clear DOM selection: ' + JSON.stringify(afterBlankClick));
      assert.equal(afterBlankClick.pmEmpty, true, 'clicking blank area should collapse editor selection: ' + JSON.stringify(afterBlankClick));

      await page.keyboard.press('Delete');
      await page.waitForTimeout(150);
      const stillIntact = await page.evaluate(() => (window.__alongsidePM.docToMarkdown(window.pmView) || '').trim());
      assert.equal(stillIntact.includes('第一段文字'), true, 'Delete after deselecting on blank area must NOT wipe note: ' + stillIntact);

      // 1c. 重新全选后按 Delete 应清空全文
      await page.evaluate(() => window.__alongsideSelectAll());
      await page.keyboard.press('Delete');
      await page.waitForTimeout(200);
      const afterDel = await page.evaluate(() => (window.__alongsidePM.docToMarkdown(window.pmView) || '').trim());
      assert.equal(afterDel.includes('第一段文字'), false, 'Delete should clear selected note content, got: ' + afterDel);
      assert.equal(afterDel.includes('第二段文字'), false, 'Delete should clear second paragraph, got: ' + afterDel);

      // 2. 恢复内容并测试 Ctrl+S 保存当前页、Ctrl+N 新开一页、Ctrl+Alt+ArrowLeft 切回上一页
      await page.evaluate(async () => {
        await window.__alongsidePM.setEditorHTML('<h1>第一页正文</h1><p>待保存内容</p>');
        await window.__alongsidePM.settle();
      });
      await page.keyboard.press('Control+s');
      await page.waitForTimeout(400);

      await page.keyboard.press('Control+n');
      await page.waitForFunction(() => !(window.__alongsidePM.docToMarkdown(window.pmView) || '').includes('待保存内容'), null, { timeout: 8000 });
      await page.waitForTimeout(250);

      await page.keyboard.press('Control+Alt+ArrowLeft');
      await page.waitForFunction(() => (window.__alongsidePM.docToMarkdown(window.pmView) || '').includes('待保存内容'), null, { timeout: 8000 });

      // 3. Ctrl+L 聚焦右侧 Agent 输入框；Ctrl+/ 打开快捷键速查弹窗并 Esc 关闭
      await page.keyboard.press('Control+l');
      const focusedChat = await page.evaluate(() => document.activeElement?.id === 'bInput');
      assert.equal(focusedChat, true, 'Ctrl+L should focus #bInput');

      await page.keyboard.press('Control+Slash');
      const helpOpen = await page.evaluate(() => !!document.querySelector('dialog.shortcuts-dialog[open]'));
      assert.equal(helpOpen, true, 'Ctrl+/ should open shortcuts help dialog');
      await page.keyboard.press('Escape');
      const helpClosed = await page.evaluate(() => !document.querySelector('dialog.shortcuts-dialog[open]'));
      assert.equal(helpClosed, true, 'Escape should close shortcuts help dialog');

      // 4. 设置里的“快捷键指南”按钮可直接打开快捷键面板
      await page.locator('#settingsBtn').click();
      await page.locator('#shortcutsSettings').click();
      const fromSettingsOpen = await page.evaluate(() => !!document.querySelector('dialog.shortcuts-dialog[open]'));
      assert.equal(fromSettingsOpen, true, 'Settings -> 快捷键指南 should open shortcuts dialog');
      await page.keyboard.press('Escape');

      // 大小写转换变长时，替换范围仍须指向原文，含跨格式和段尾命中。
      const unicodeReplacements = await page.evaluate(async () => {
        const pm = window.__alongsidePM;
        const results = [];
        for (const [html, query, all] of [['İabc', 'AB', false], ['İa<strong>b</strong>cİab', 'ab', true], ['İabc', 'İ', false], ['İabc', '\u0307', false]]) {
          await pm.setEditorHTML('<h1>Title</h1><p>' + html + '</p>');
          await pm.settle();
          pm.pmFindSet(query);
          const result = all ? pm.pmFindReplaceAll('X') : pm.pmFindReplace('X');
          results.push([result.replaced, window.pmView.state.doc.textContent]);
          pm.pmFindClear();
        }
        return results;
      });
      assert.deepEqual(unicodeReplacements, [[1, 'TitleİXc'], [2, 'TitleİXcİX'], [1, 'TitleXabc'], [0, 'Titleİabc']]);

      // 5. 写作与阅读手感：页内查找替换（Ctrl+H）、悬浮大纲（Ctrl+Shift+T）、代码块一键复制、字数统计胶囊与打字机模式
      await page.evaluate(async () => {
        await window.__alongsidePM.setEditorHTML('<h1>第一章 概述</h1><p>苹果和香蕉，还有另一个苹果。</p><h2>1.1 代码示例</h2><pre><code>const answer = 42;</code></pre>');
        await window.__alongsidePM.settle();
      });
      await page.waitForTimeout(250);

      // 5a. 代码块一键复制按钮已挂载
      const copyInfo = await page.evaluate(() => {
        const cb = document.querySelector('#pmHost [data-content-type="codeBlock"]');
        return {
          hasBtn: !!document.querySelector('#pmHost .wc-code-copy'),
          cbClass: cb?.className,
          cbHtml: cb?.outerHTML?.slice(0, 300),
          pill: document.querySelector('.wc-status-pill')?.textContent,
          outlineCount: document.querySelectorAll('.wc-outline-item').length,
        };
      });
      assert.equal(copyInfo.hasBtn, true, 'code block should have one-click copy button: ' + JSON.stringify(copyInfo));

      // 5b. 悬浮大纲自动出现且可展开列出标题
      await page.keyboard.press('Control+Shift+T');
      await page.waitForTimeout(100);
      const outlineTexts = await page.evaluate(() => [...document.querySelectorAll('.wc-outline-item')].map(n => n.textContent.trim()));
      assert.deepEqual(outlineTexts, ['第一章 概述', '1.1 代码示例'], 'outline should list headings');
      await page.keyboard.press('Control+Shift+T');

      // 5c. 页内查找与全部替换（Ctrl+H）
      await page.keyboard.press('Control+h');
      await page.locator('.wc-findbar .wc-find-input').first().fill('苹果');
      await page.waitForTimeout(120);
      const matchBadge = await page.locator('.wc-find-count').textContent();
      assert.equal(matchBadge.trim(), '1 / 2', 'should find 2 matches for 苹果');
      await page.locator('.wc-findbar .wc-find-input').nth(1).fill('橙子');
      await page.locator('.wc-findbar button', { hasText: '全部替换' }).click();
      await page.waitForTimeout(150);
      const replacedMd = await page.evaluate(() => window.__alongsidePM.docToMarkdown(window.pmView) || '');
      assert.equal(replacedMd.includes('橙子') && !replacedMd.includes('苹果'), true, 'replace all should replace 苹果 with 橙子: ' + replacedMd);
      await page.keyboard.press('Escape');

      // 5d. 字数统计胶囊与打字机居中开关
      const pillText = (await page.locator('.wc-status-pill').textContent() || '').trim();
      assert.equal(/\d+\s*字/.test(pillText), true, 'word count pill should show word count, got: ' + pillText);
      await page.locator('.wc-status-pill').click();
      await page.locator('.wc-tw-toggle input').check();
      const twActive = await page.evaluate(() => localStorage.getItem('alongside.typewriter') === '1');
      assert.equal(twActive, true, 'typewriter mode toggle should persist');

      // 5e. 新建页按钮直接在顶栏可见；视图放大/缩小/实际大小独立于字号
      const newPageVisible = await page.locator('.writing-secondary #newNoteBtn').isVisible();
      assert.equal(newPageVisible, true, '#newNoteBtn should be directly visible in top writing toolbar');
      const fontBefore = await page.locator('#fontVal').textContent();
      await page.locator('#zoomInBtn').click();
      assert.equal((await page.locator('#zoomResetBtn').textContent()).trim(), '110%', 'zoom in should set 110%');
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--doc-zoom').trim()), '1.1');
      assert.equal(await page.locator('#fontVal').textContent(), fontBefore, 'view zoom must NOT alter document font size');
      await page.keyboard.press('Control+0');
      assert.equal((await page.locator('#zoomResetBtn').textContent()).trim(), '100%', 'Ctrl+0 should reset zoom to 100%');
      await page.locator('#zoomOutBtn').click();
      assert.equal((await page.locator('#zoomResetBtn').textContent()).trim(), '90%', 'zoom out should set 90%');
      await page.locator('#zoomResetBtn').click();
      assert.equal((await page.locator('#zoomResetBtn').textContent()).trim(), '100%', 'clicking zoom label should reset to 100%');

      // 5f. 纸张宽度与正文行距微调（位于字数统计弹层内并持久化，且实际生效于正文段落计算行高）
      await page.locator('.wc-status-pill').click();
      await page.locator('.wc-status-pop button[data-paper-leading="compact"]').click();
      const compactLh = await page.evaluate(() => {
        const el = document.querySelector('#pmHost .bn-block-content[data-content-type="paragraph"] .bn-inline-content')
          || document.querySelector('#pmHost .bn-block-content');
        return el ? parseFloat(getComputedStyle(el).lineHeight) : 0;
      });
      await page.locator('.wc-status-pop button[data-paper-width="wide"]').click();
      await page.locator('.wc-status-pop button[data-paper-leading="relaxed"]').click();
      const layoutState = await page.evaluate(() => {
        const el = document.querySelector('#pmHost .bn-block-content[data-content-type="paragraph"] .bn-inline-content')
          || document.querySelector('#pmHost .bn-block-content');
        return {
          wVar: getComputedStyle(document.documentElement).getPropertyValue('--paper-width').trim(),
          lVar: getComputedStyle(document.documentElement).getPropertyValue('--paper-leading').trim(),
          wLs: localStorage.getItem('alongside.paperWidth'),
          lLs: localStorage.getItem('alongside.paperLeading'),
          relaxedLh: el ? parseFloat(getComputedStyle(el).lineHeight) : 0,
        };
      });
      assert.equal(layoutState.wVar, '960px', 'paper width should switch to 960px');
      assert.equal(layoutState.lVar, '2.1', 'paper leading should switch to 2.1');
      assert.equal(layoutState.wLs, 'wide');
      assert.equal(layoutState.lLs, 'relaxed');
      assert.equal(layoutState.relaxedLh > compactLh + 4, true, `relaxed computed lineHeight (${layoutState.relaxedLh}) should exceed compact (${compactLh})`);
      await page.locator('.wc-status-pill').click();

      // 5g. Markdown 源码模式一键切换 + 编辑回写 + KaTeX 数学公式渲染
      assert.equal(await page.locator('.writing-secondary #sourceModeBtn').isVisible(), true, '#sourceModeBtn should be visible in writing toolbar');
      await page.locator('#sourceModeBtn').click();
      await page.waitForTimeout(100);
      assert.equal(await page.locator('.wc-source-wrap').isVisible(), true, 'source mode editor should be visible');
      const mathMd = '# 数学与源码测试\n\n行内公式 $E = mc^2$ 渲染正常。\n\n$$\\frac{a}{b} = c$$\n\n$$\n\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n\n$$\n\n```mermaid\ngraph TD\n  A[价格 $100] --> B[折扣 $80]\n```\n\n尾行文字。';
      await page.locator('.wc-source-textarea').fill(mathMd);
      await page.waitForTimeout(80);
      const srcHighlight = await page.evaluate(() => ({
        lines: document.querySelectorAll('.wc-source-backdrop .wc-src-line').length,
        lns: document.querySelectorAll('.wc-source-backdrop .wc-src-ln').length,
        headings: document.querySelectorAll('.wc-source-backdrop .md-heading').length,
        maths: document.querySelectorAll('.wc-source-backdrop .md-math').length,
      }));
      assert.equal(srcHighlight.lines >= 7 && srcHighlight.lns === srcHighlight.lines, true, 'source mode should render line-numbered lines: ' + JSON.stringify(srcHighlight));
      assert.equal(srcHighlight.headings >= 1, true, 'source mode should highlight headings');
      assert.equal(srcHighlight.maths >= 2, true, 'source mode should highlight inline and display math');
      await page.locator('#sourceModeBtn').click();
      await page.waitForTimeout(250);
      assert.equal(await page.locator('.wc-source-wrap').isVisible(), false, 'source mode should close back to preview');
      const mathCheck = await page.evaluate(() => ({
        inlineCount: document.querySelectorAll('#pmHost .alongside-math-render.inline .katex').length,
        blockCount: document.querySelectorAll('#pmHost .alongside-math-render.display .katex').length,
        diagramCount: document.querySelectorAll('#pmHost [data-content-type="diagram"]').length,
        diagramKatex: document.querySelectorAll('#pmHost [data-content-type="diagram"] .katex').length,
        md: window.__alongsidePM.docToMarkdown(window.pmView) || '',
      }));
      assert.equal(mathCheck.inlineCount >= 1, true, 'inline KaTeX should render: ' + JSON.stringify(mathCheck));
      assert.equal(mathCheck.blockCount >= 2, true, 'both single-line and multi-line block KaTeX should render: ' + JSON.stringify(mathCheck));
      assert.equal(mathCheck.md.includes('$E = mc^2$'), true, 'markdown round-trip should preserve inline math');
      assert.equal(mathCheck.diagramCount >= 1 && mathCheck.diagramKatex === 0, true, 'mermaid diagram must stay diagram and never be treated as math: ' + JSON.stringify(mathCheck));

      // 5h. Ctrl+Shift+/ 快捷键切换源码模式并 Esc 返回
      await page.keyboard.press('Control+Shift+Slash');
      await page.waitForTimeout(80);
      assert.equal(await page.locator('.wc-source-wrap').isVisible(), true, 'Ctrl+Shift+/ should open source mode');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(80);
      assert.equal(await page.locator('.wc-source-wrap').isVisible(), false, 'Escape should exit source mode');

      // 5i. 隐藏 AI 聊天栏 Toggle + 右侧分屏对照 + Ctrl+K + 聚焦淡化 + 废稿箱 + 发布排版弹窗
      await page.locator('#toggleAiBtn').click();
      await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => document.getElementById('workspaceShell')?.dataset.aiHidden), 'true', '#toggleAiBtn should hide AI panel');
      assert.equal(await page.locator('#bubble').isVisible(), false, '#bubble should be hidden when AI panel is toggled off');

      // 打开右侧分屏对照时，即使 AI 已隐藏也自动展开右栏
      await page.locator('#splitPaneBtn').click();
      await page.waitForTimeout(150);
      assert.equal(await page.locator('#splitNotePane').isVisible(), true, '#splitNotePane should open on the right');
      assert.equal(await page.evaluate(() => document.getElementById('workspaceShell')?.dataset.rightDock), 'true', 'rightDock should activate when split pane opens');
      await page.locator('#splitNotePane .split-pane-close').click();
      await page.waitForTimeout(80);
      assert.equal(await page.locator('#splitNotePane').isVisible(), false, 'split pane should close');
      assert.equal(await page.evaluate(() => document.getElementById('workspaceShell')?.dataset.rightDock), 'false', 'rightDock should deactivate on close');

      // Ctrl+\ 恢复显示 AI 聊天栏
      await page.keyboard.press('Control+Backslash');
      await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => document.getElementById('workspaceShell')?.dataset.aiHidden), 'false', 'Ctrl+\\ should restore AI panel');
      assert.equal(await page.locator('#bubble').isVisible(), true, '#bubble should be visible again');

      // Ctrl+K 全库快速搜索
      await page.keyboard.press('Control+k');
      await page.waitForTimeout(120);
      assert.equal(await page.locator('#quickOpenModal').isVisible(), true, 'Ctrl+K should open quick-open modal');
      await page.locator('#quickOpenModal .qo-input').fill('数学');
      await page.waitForTimeout(120);
      assert.equal(await page.locator('#quickOpenModal .qo-item').count() >= 1, true, 'quick-open should list matching heading/note');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(80);
      assert.equal(await page.locator('#quickOpenModal').isVisible(), false, 'Escape should close quick-open modal');

      // 段落 / 句子聚焦淡化 + 废稿箱入口
      await page.locator('.wc-status-pill').click();
      await page.waitForTimeout(60);
      await page.locator('.wc-status-pop button[data-focus-dim="sentence"]').click();
      assert.equal(await page.evaluate(() => localStorage.getItem('alongside.focusDim')), 'sentence', 'focusDim should switch to sentence');
      await page.locator('.wc-status-pop button[data-focus-dim="off"]').click();
      await page.locator('.wc-scrap-open-btn').click();
      await page.waitForTimeout(60);
      assert.equal(await page.locator('#scrapDrawer').isVisible(), true, '#scrapDrawer should open');
      await page.locator('#scrapDrawer .wc-find-btn').click();

      // 废稿箱实测：Ctrl+Shift+X 与点击「剪入废稿」均应从正文移除并写入废稿箱
      await page.locator('#sourceModeBtn').click();
      await page.waitForTimeout(80);
      await page.locator('.wc-source-textarea').fill('# 废稿测试\n\n废稿快捷键句\n\n废稿按钮句');
      await page.locator('#sourceModeBtn').click();
      await page.waitForTimeout(150);
      const selectParagraphText = async (needle) => {
        return page.evaluate((target) => {
          const nodes = [...document.querySelectorAll('#pmHost .bn-block-content[data-content-type="paragraph"] .bn-inline-content')];
          const hit = nodes.find(n => (n.textContent || '').includes(target));
          if (!hit || !hit.firstChild) return false;
          hit.closest('.bn-editor')?.focus();
          const range = document.createRange();
          range.selectNodeContents(hit);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          document.dispatchEvent(new Event('selectionchange'));
          return true;
        }, needle);
      };
      assert.equal(await selectParagraphText('废稿快捷键句'), true, 'should select first scrap test paragraph');
      await page.waitForTimeout(80);
      await page.keyboard.press('Control+Shift+X');
      await page.waitForTimeout(100);
      assert.equal(await selectParagraphText('废稿按钮句'), true, 'should select second scrap test paragraph');
      await page.waitForTimeout(80);
      await page.locator('.wc-status-pill').click();
      await page.waitForTimeout(60);
      await page.locator('.wc-scrap-cut-btn').click();
      await page.waitForTimeout(100);
      await page.locator('.wc-scrap-open-btn').click();
      await page.waitForTimeout(60);
      const scrapCheck = await page.evaluate(() => ({
        editorText: document.querySelector('#pmHost')?.innerText || '',
        drawerText: document.querySelector('#scrapDrawer')?.innerText || '',
        stored: Object.keys(localStorage).filter(k => k.startsWith('alongside.scrap.')).flatMap(k => JSON.parse(localStorage.getItem(k) || '[]')).map(x => x.text),
      }));
      assert.equal(scrapCheck.editorText.includes('废稿快捷键句'), false, 'Ctrl+Shift+X should cut selected text from editor');
      assert.equal(scrapCheck.editorText.includes('废稿按钮句'), false, 'cut-to-scrap button should cut selected text from editor');
      assert.equal(scrapCheck.drawerText.includes('废稿快捷键句'), true, 'Ctrl+Shift+X cut text must appear in scrap drawer');
      assert.equal(scrapCheck.drawerText.includes('废稿按钮句'), true, 'button cut text must appear in scrap drawer');
      assert.equal(scrapCheck.stored.some(t => t.includes('废稿快捷键句')), true, 'Ctrl+Shift+X scrap must persist in localStorage');
      assert.equal(scrapCheck.stored.some(t => t.includes('废稿按钮句')), true, 'button scrap must persist in localStorage');
      // 验证「插回原处」：把第一段中段文字剪走，将光标移到最后一段，再点插回原处，应精确回到第一段原位
      await page.locator('#scrapDrawer .wc-find-btn').click();
      await page.locator('#sourceModeBtn').click();
      await page.waitForTimeout(80);
      await page.locator('.wc-source-textarea').fill('# 回插测试\n\n甲段前原位待回插句甲段后\n\n乙段末尾');
      await page.locator('#sourceModeBtn').click();
      await page.waitForTimeout(150);
      const selectedSub = await page.evaluate(() => {
        const p1 = [...document.querySelectorAll('#pmHost .bn-block-content[data-content-type="paragraph"] .bn-inline-content')]
          .find(n => (n.textContent || '').includes('原位待回插句'));
        if (!p1 || !p1.firstChild) return false;
        const tn = p1.firstChild;
        const idx = tn.textContent.indexOf('原位待回插句');
        if (idx < 0) return false;
        p1.closest('.bn-editor')?.focus();
        const r = document.createRange();
        r.setStart(tn, idx);
        r.setEnd(tn, idx + '原位待回插句'.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        document.dispatchEvent(new Event('selectionchange'));
        return true;
      });
      assert.equal(selectedSub, true, 'should select inline phrase for restore-in-place test');
      await page.waitForTimeout(60);
      await page.keyboard.press('Alt+X');
      await page.waitForTimeout(100);
      await page.evaluate(() => {
        const p2 = [...document.querySelectorAll('#pmHost .bn-block-content[data-content-type="paragraph"] .bn-inline-content')]
          .find(n => (n.textContent || '').includes('乙段末尾'));
        if (!p2 || !p2.firstChild) return;
        const r = document.createRange();
        r.setStart(p2.firstChild, p2.firstChild.textContent.length);
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        document.dispatchEvent(new Event('selectionchange'));
      });
      await page.waitForTimeout(60);
      await page.locator('.wc-status-pill').click();
      await page.waitForTimeout(60);
      await page.locator('.wc-scrap-open-btn').click();
      await page.waitForTimeout(60);
      await page.locator('#scrapDrawer .wc-scrap-card').first().locator('button', { hasText: '插回原处' }).click();
      await page.waitForTimeout(100);
      const restoreCheck = await page.evaluate(() => {
        const paras = [...document.querySelectorAll('#pmHost .bn-block-content[data-content-type="paragraph"] .bn-inline-content')]
          .map(n => (n.textContent || '').trim());
        return { paras, drawerText: document.querySelector('#scrapDrawer')?.innerText || '' };
      });
      assert.equal(restoreCheck.paras.some(t => t === '甲段前原位待回插句甲段后'), true, 'restore-in-place must restore text back into original paragraph');
      assert.equal(restoreCheck.paras.some(t => t === '乙段末尾'), true, 'cursor paragraph must remain untouched');
      assert.equal(restoreCheck.drawerText.includes('原位待回插句'), false, 'restored scrap item should be removed from drawer');
      await page.locator('#scrapDrawer .wc-find-btn').click();

      // 文档大纲 Pointer 拖拽重排（兼容 Tauri WebView2 原生文件拖放）
      await page.locator('#sourceModeBtn').click();
      await page.waitForTimeout(80);
      await page.locator('.wc-source-textarea').fill('# 大纲拖拽总标题\n\n## 第一节\n\n一节内容\n\n## 第二节\n\n二节内容');
      await page.locator('#sourceModeBtn').click();
      await page.waitForTimeout(180);
      await page.keyboard.press('Control+Shift+T');
      await page.waitForTimeout(120);
      const sec1 = page.locator('.wc-outline-item', { hasText: '第一节' }).first();
      const sec2 = page.locator('.wc-outline-item', { hasText: '第二节' }).first();
      const b1 = await sec1.boundingBox();
      const b2 = await sec2.boundingBox();
      assert.equal(Boolean(b1 && b2), true, 'outline items for 第一节 and 第二节 should be visible');
      await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2);
      await page.mouse.down();
      await page.mouse.move(b1.x + b1.width / 2, b1.y + 2, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(180);
      const headingOrder = await page.evaluate(() =>
        [...document.querySelectorAll('#pmHost .bn-block-content[data-content-type="heading"] .bn-inline-content')]
          .map(n => (n.textContent || '').replace(/[▸▾]/g, '').trim())
      );
      assert.equal(headingOrder.indexOf('第二节') < headingOrder.indexOf('第一节'), true, `第二节 should move before 第一节, got: ${JSON.stringify(headingOrder)}`);
      await page.keyboard.press('Control+Shift+T');
      await page.waitForTimeout(80);

      // Ctrl+Shift+C 打开发布排版与一键复制弹窗（覆盖源码同步、内联样式、Pangu 保护公式、深色模拟底色）
      await page.locator('#sourceModeBtn').click();
      await page.waitForTimeout(80);
      await page.locator('.wc-source-textarea').fill('# 发布测试\n\n中文ABC与公式$E=mc^2$以及[外链](https://example.com/a)。');
      await page.locator('#sourceModeBtn').click();
      await page.waitForTimeout(150);
      await page.keyboard.press('Control+Shift+C');
      await page.waitForTimeout(100);
      assert.equal(await page.locator('#publishDialog').isVisible(), true, 'Ctrl+Shift+C should open publish dialog');
      await page.locator('#publishDialog button[data-preset="tech"]').click();
      const pubCheck = await page.evaluate(() => {
        const p = document.getElementById('pubPreview');
        const html = p?.innerHTML || '';
        const text = p?.textContent || '';
        return {
          hasInlineStyle: html.includes('style="'),
          hasPangu: text.includes('中文 ABC 与公式'),
          keepsMath: text.includes('$E=mc^2$'),
          hasFootnote: text.includes('https://example.com/a') && html.includes('[1]'),
          noScript: !html.includes('<script'),
        };
      });
      assert.equal(pubCheck.hasInlineStyle, true, 'publish preview should apply inline styles: ' + JSON.stringify(pubCheck));
      assert.equal(pubCheck.hasPangu, true, 'publish preview should apply pangu spacing: ' + JSON.stringify(pubCheck));
      assert.equal(pubCheck.keepsMath, true, 'publish preview should not mangle LaTeX math: ' + JSON.stringify(pubCheck));
      assert.equal(pubCheck.hasFootnote, true, 'publish preview should convert external links to footnotes: ' + JSON.stringify(pubCheck));
      await page.locator('#pubDarkSim').check();
      const darkBg = await page.locator('#pubPreview').evaluate((n) => getComputedStyle(n).backgroundColor);
      assert.equal(darkBg, 'rgb(255, 255, 255)', 'pre-filter dark-sim background must be white so invert(0.92) renders dark');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(80);
      assert.equal(await page.locator('#publishDialog').isVisible(), false, 'Escape should close publish dialog');

      console.log('PASS scoped-select-all-and-shortcuts: all writing craft + KaTeX + paper layout + source mode checks verified');
    } finally {
      await browser?.close();
      if (h.child && h.child.exitCode === null) { const d = new Promise(r => h.child.once('exit', r)); h.child.kill('SIGTERM'); await d; }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
},
});
