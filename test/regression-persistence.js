'use strict';
// Real Chrome + an isolated bridge/SQLite. Never connects to the production DB.
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const tb=require('./_tb');
const harness=require('./_harness');
const token='persistence-fixture';
const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-persistence-' });
const results=[];
const check=(name,fn)=>{fn();results.push(name);fs.writeFileSync(path.join(tmp,'results.json'),JSON.stringify(results,null,2));console.log('PASS: '+name);};
(async()=>{
  const bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
  const base=bridge.base;
  const port=bridge.port;
  const api=async(url,body)=>{const r=await fetch(base+url,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,data:await r.json()};};
  let browser;
  try{
    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    page.on('pageerror',e=>fs.appendFileSync(path.join(tmp,'browser-errors.log'),e.stack+'\n'));
    await tb(page,token);await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    assert.equal(await page.locator('#newNoteBtn + #archiveNoteBtn').count(),1);
    await page.evaluate(async()=>{await setEditorHTML('<h1>手动存档测试</h1><p>不等自动保存</p>');clearTimeout(dbSaveTimer);});
    let releaseSave,saveArrived;
    const arrived=new Promise(r=>saveArrived=r),held=new Promise(r=>releaseSave=r);
    const holdSave=async route=>{saveArrived();await held;await route.continue();};
    await page.route('**/api/notes',holdSave);
    /* 238b7c6 起存档按钮收进 document-actions 折叠菜单（折叠内容不在 a11y 树），
       先展开再点；按钮的可见文本是「立即保存」。 */
    const actions=page.locator('.document-actions > summary');
    if(await actions.count() && !await page.locator('.document-actions').evaluate(d=>d.open)) await actions.click();
    await page.getByRole('button',{name:/立即保存|笔记存档/}).click();await arrived;
    assert.equal(await page.locator('#archiveNoteBtn').isDisabled(),true);
    releaseSave();await page.waitForFunction(()=>!document.querySelector('#archiveNoteBtn').disabled&&saveStatus.phase==='synced');
    await page.unroute('**/api/notes',holdSave);
    const manualUid=await page.evaluate(()=>state.noteUid);
    const manualSaved=(await api('/api/notes/get',{note_uid:manualUid})).data.note;
    check('manual archive immediately persists structured note through the save queue',()=>{assert.match(manualSaved.content_md,/不等自动保存/);assert.ok(manualSaved.content_json);});
    for(const [status,phase] of [[503,'error'],[409,'conflict']]){
      const fail=route=>route.fulfill({status,contentType:'application/json',body:'{}'});
      await page.route('**/api/notes',fail);
      /* 折叠菜单可能被上一轮的 waitForFunction/重渲染收起，每次点击前确保展开 */
      if(!await page.locator('.document-actions').evaluate(d=>d.open)) await page.locator('.document-actions > summary').click();
      await page.locator('#archiveNoteBtn').click();
      await page.waitForFunction(p=>!document.querySelector('#archiveNoteBtn').disabled&&saveStatus.phase===p,phase);
      await page.unroute('**/api/notes',fail);
    }
    check('manual archive exposes failure and version conflict and always releases its button',()=>{});
    if(!await page.locator('.document-actions').evaluate(d=>d.open)) await page.locator('.document-actions > summary').click();
    await page.locator('#archiveNoteBtn').click();await page.waitForFunction(()=>saveStatus.phase==='synced');
    const snapshotCounts=await page.evaluate(()=>{
      const pm=__alongsidePM,original=pm.docToMarkdown;let calls=0;
      pm.docToMarkdown=(...args)=>{calls++;return original(...args);};
      try{const e=__alongsideBN._editor;e.updateBlock(e.document[0],{content:'同一事务共用快照'});return calls;}
      finally{pm.docToMarkdown=original;}
    });
    check('editing serializes Markdown once for both local save and revision capture',()=>assert.equal(snapshotCounts,1));
    await page.evaluate(async()=>{
      const old={format:'alongside-blocknote',schema:1,blocks:[{id:'retired-section',type:'noteSection',props:{section:'thoughts',capacity:600,items:0,itemCapacity:0},children:[{id:'retained-child',type:'paragraph',props:{textColor:'default',backgroundColor:'default',textAlignment:'left'},content:[{type:'text',text:'区块里的原话仍然保留',styles:{bold:true}}],children:[]}]}]};
      await setEditorHTML('',undefined,old);await toolSaveNote(null,true);
      clearTimeout(dbSaveTimer);window.removeEventListener('beforeunload',flushBeforeUnload);
      const envelope=JSON.parse(localStorage.getItem('alongside.current_note.v2'));envelope.document=old;
      localStorage.setItem('alongside.current_note.v2',JSON.stringify(envelope));
    });
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    const retired=await page.evaluate(()=>({doc:workspaceDocument(),phase:saveStatus.phase}));
    check('retired section browser draft opens as ordinary editable blocks without a false conflict',()=>{
      assert.equal(retired.doc.blocks[0].type,'heading');assert.equal(retired.doc.blocks[1].id,'retained-child');
      assert.equal(retired.doc.blocks[1].content[0].styles.bold,true);assert.notEqual(retired.phase,'conflict');
    });
    await page.getByText('区块里的原话仍然保留',{exact:true}).click({position:{x:20,y:8}});
    await page.keyboard.press('End');await page.keyboard.type(' unrestricted');
    assert.match(await page.locator('#pmHost').innerText(),/unrestricted/);
    const rich=await page.evaluate(async()=>{
      await setEditorHTML('<h1>结构完整性</h1><p>正文</p>');
      const ed=__alongsideBN._editor;
      ed.updateBlock(ed.document[1],{props:{textAlignment:'right',backgroundColor:'blue'},content:[{type:'text',text:'多种格式',styles:{bold:true,italic:true,textColor:'red'}},{type:'link',href:'https://example.com',content:[{type:'text',text:'链接',styles:{underline:true}}]}],children:[{type:'checkListItem',props:{checked:true},content:'子项'}]});
      ed.insertBlocks([
        {type:'heading',props:{level:3,isToggleable:true},content:'折叠标题'},
        {type:'codeBlock',props:{language:'python'},content:'# literal\nprint("中文")'},
        {type:'table',content:{type:'tableContent',columnWidths:[130,220],headerRows:1,rows:[{cells:[['表头1'],['表头2']]},{cells:[[{type:'text',text:'高亮',styles:{backgroundColor:'green'}}],[{type:'link',href:'https://example.com',content:'表格链接'}]]}]}},
        {type:'diagram',props:{layout:'tree',caption:'保留图注'},content:'mindmap\n  root((中心))\n    分支'},
        {type:'mindmap',props:{title:'自定名称'},content:'中心\n  子项'},
        {type:'image',props:{url:'/images/missing-fixture.png',previewWidth:200,caption:'图片注释',textAlignment:'center'}},
        {type:'divider'},
        {type:'paragraph',content:'文末'}
      ],ed.document[1],'after');
      await new Promise(r=>setTimeout(r,50));
      clearTimeout(dbSaveTimer);
      const before=workspaceDocument(),saved=await toolSaveNote(null,true),uid=state.noteUid;
      await writeRevision({origin:'user',summary:'结构基线'});
      const md=noteToMarkdown();
      await commitWorkspace({session:'other',note_uid:createNoteUid()},'<h1>其他笔记</h1><p>另一份</p>');
      const loaded=await toolLoadNote(uid);
      return {uid,before,after:workspaceDocument(),saved,loaded,md,version:state.noteVersion,status:document.querySelector('#autosave').textContent};
    });
    check('rich JSON roundtrip retains IDs, nesting, table widths, links, alignment and component props',()=>{assert.match(rich.saved,/^已/);assert.match(rich.loaded,/已加载/);assert.deepEqual(rich.after,rich.before);assert.match(rich.status,/本地已保存.*数据库已同步/);});
    let row=(await api('/api/notes/get',{note_uid:rich.uid})).data.note;
    check('database stores versioned JSON and Markdown projection',()=>{assert.deepEqual(JSON.parse(row.content_json),rich.before);assert.equal(row.content_md,rich.md);});
    await page.evaluate(()=>{clearTimeout(dbSaveTimer);window.removeEventListener('beforeunload',flushBeforeUnload);});
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    check('hard refresh hydrates JSON without false conflict',()=>{});
    const refreshed=await page.evaluate(()=>({doc:workspaceDocument(),text:bThread.textContent,status:saveStatus.phase}));
    assert.deepEqual(refreshed.doc,rich.before);assert.ok(!refreshed.text.includes('两个不同'));assert.equal(refreshed.status,'synced');
    row=(await api('/api/notes/get',{note_uid:rich.uid})).data.note;
    const oldWrite=await api('/api/notes',{note_uid:row.note_uid,id:row.id,expected_version:row.version,title:row.title,session:row.session,content_md:'LOSSY OLD CLIENT'});
    const invalid=await api('/api/notes',{note_uid:row.note_uid,expected_version:row.version,title:row.title,content_md:'INVALID',content_json:{schema:999,format:'alongside-blocknote',blocks:[]}});
    check('old clients and unsupported JSON cannot downgrade or overwrite structured notes',()=>{assert.equal(oldWrite.status,409);assert.equal(invalid.status,400);});
    const versions=await page.evaluate(async()=>{
      const ed=__alongsideBN._editor,id=ed.document[1].id;
      const beforeMd=noteToMarkdown();ed.updateBlock(id,{props:{textAlignment:'center'}});
      await new Promise(r=>setTimeout(r,30));await flushPendingUserRevision();await revisionChain;
      const afterMd=noteToMarkdown();await toolSaveNote(null,true);clearTimeout(dbSaveTimer);
      return {beforeMd,afterMd,doc:workspaceDocument()};
    });
    const revs=(await api('/api/note-revisions?note_uid='+rich.uid+'&limit=100')).data.revisions;
    const baseline=revs.find(r=>r.summary==='结构基线');
    const latest=(await api('/api/note-revisions/get?id='+revs[0].id+'&note_uid='+rich.uid)).data.revision;
    check('format-only edits create structural history despite identical Markdown',()=>{assert.equal(versions.beforeMd,versions.afterMd);assert.ok(baseline);assert.ok(latest.seq>baseline.seq);assert.deepEqual(JSON.parse(latest.content_json),versions.doc);});
    row=(await api('/api/notes/get',{note_uid:rich.uid})).data.note;
    const restored=await api('/api/note-revisions/restore',{id:baseline.id,note_uid:rich.uid,expected_version:row.version});
    check('history restore atomically restores JSON including layout-only edits',()=>{assert.equal(restored.status,200);assert.deepEqual(JSON.parse(restored.data.note.content_json),rich.before);assert.ok(!restored.data.unchanged);});
    await page.evaluate(async n=>{await commitWorkspace({...n,skipRevision:true},noteHTML(n));},restored.data.note);
    assert.deepEqual(await page.evaluate(()=>workspaceDocument()),rich.before);
    // Delay a real database save while a newer edit is made. The acknowledgement
    // must not label that newer draft synced, or replace its local envelope.
    let release,started;
    const gate=new Promise(r=>release=r),seen=new Promise(r=>started=r);
    const delayed=async route=>{if(route.request().method()!=='POST')return route.continue();started();await gate;await route.continue();};
    await page.route('**/api/notes',delayed);
    await page.evaluate(()=>{window.pendingSave=toolSaveNote(null,true);});await seen;
    assert.equal(await page.locator('#autosave').getAttribute('data-sync'),'syncing');
    await page.evaluate(()=>{const ed=__alongsideBN._editor;ed.updateBlock(ed.document[1],{content:'NEWER LOCAL DRAFT'});});
    release();await page.evaluate(()=>pendingSave);await page.unroute('**/api/notes',delayed);
    check('late save acknowledgement preserves newer local draft and leaves it unsynced',()=>{});
    assert.equal(await page.locator('#autosave').getAttribute('data-sync'),'local');
    assert.match(await page.evaluate(()=>JSON.stringify(readCurrentNoteEnvelope().document)),/NEWER LOCAL DRAFT/);
    const reject=route=>route.fulfill({status:503,contentType:'application/json',body:'{"error":"fixture offline"}'});
    await page.route('**/api/notes',reject);
    await page.evaluate(()=>toolSaveNote(null,true));
    check('failed database save keeps local draft and exposes retry',()=>{});
    assert.match(await page.locator('#autosave').textContent(),/本地已保存.*数据库同步失败/);assert.ok(await page.locator('#saveRetry').isVisible());
    await page.unroute('**/api/notes',reject);await page.getByRole('button',{name:'重试同步'}).click();
    await page.waitForFunction(()=>saveStatus.phase==='synced');
    check('retry actually writes the latest draft and clears error status',()=>{});
    assert.match((await api('/api/notes/get',{note_uid:rich.uid})).data.note.content_json,/NEWER LOCAL DRAFT/);
    const quota=await page.evaluate(async()=>{
      const original=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v){if(k===CURRENT_NOTE_KEY)throw new DOMException('quota fixture','QuotaExceededError');return original.call(this,k,v);};
      const result=await toolSaveNote(null,true),label=document.querySelector('#autosave').textContent;
      Storage.prototype.setItem=original;persistCurrentWorkspace();return {result,label};
    });
    check('local quota failure is honest and does not prevent database sync',()=>{assert.match(quota.result,/^已更新/);assert.match(quota.label,/本地未保存.*数据库已同步/);});
    const conflict=route=>route.fulfill({status:409,contentType:'application/json',body:'{"error":"fixture conflict"}'});
    await page.route('**/api/notes',conflict);await page.evaluate(()=>toolSaveNote(null,true));
    const protectedUnload=await page.evaluate(()=>({phase:saveStatus.phase,sent:flushBeforeUnload()}));
    await page.unroute('**/api/notes',conflict);
    check('conflict is distinct and unload cannot silently overwrite the database',()=>{assert.equal(protectedUnload.phase,'conflict');assert.equal(protectedUnload.sent,false);});
    await page.evaluate(()=>toolSaveNote(null,true));
    // Compatibility: a note with only Markdown lazily upgrades after opening.
    const legacy=(await api('/api/notes',{title:'旧笔记',session:'legacy-fixture',content_md:'# 旧笔记\n\n旧正文',content_html:'<h1>WRONG HTML</h1>'})).data;
    const legacyLoad=await page.evaluate(uid=>toolLoadNote(uid),legacy.note_uid);
    await page.evaluate(()=>toolSaveNote(null,true));
    const upgraded=(await api('/api/notes/get',{note_uid:legacy.note_uid})).data.note;
    check('legacy Markdown imports once and upgrades on save',()=>{assert.match(legacyLoad,/已加载/);assert.match(upgraded.content_json,/旧正文/);assert.ok(!upgraded.content_json.includes('WRONG HTML'));});
    // Out-of-order note loads: only the latest intent can win.
    const b=(await api('/api/notes',{title:'B',session:'s-b',content_md:'# B\n\nB BODY'})).data;
    let releaseLoad,loadStarted;const loadGate=new Promise(r=>releaseLoad=r),loadSeen=new Promise(r=>loadStarted=r);
    const hold=async route=>{const body=route.request().postDataJSON();if(body.note_uid===rich.uid){loadStarted();await loadGate;}await route.continue();};
    await page.route('**/api/notes/get',hold);
    await page.evaluate(uid=>{window.oldLoad=toolLoadNote(uid);},rich.uid);await loadSeen;
    await page.evaluate(uid=>toolLoadNote(uid),b.note_uid);releaseLoad();
    const oldResult=await page.evaluate(()=>oldLoad);await page.unroute('**/api/notes/get',hold);
    check('out-of-order navigation cannot replace the latest selected note',()=>{assert.match(oldResult,/已取消/);});
    assert.equal(await page.evaluate(()=>state.noteUid),b.note_uid);
    await page.evaluate(()=>sessionPointerChain);
    const pointerBefore=(await api('/api/session')).data;
    await api('/api/session',{action:'new',activate:false});
    check('planning a new session does not activate a different workspace',()=>{});
    assert.deepEqual((await api('/api/session')).data,pointerBefore);
    let releaseNew,newStarted;const newGate=new Promise(r=>releaseNew=r),newSeen=new Promise(r=>newStarted=r);
    const holdNew=async route=>{if(route.request().method()==='POST'&&route.request().postDataJSON().action==='new'){newStarted();await newGate;}await route.continue();};
    await page.route('**/api/session',holdNew);
    await page.evaluate(()=>{window.staleNew=toolNewNote('不应创建',{new_role:true});});await newSeen;
    await page.evaluate(()=>{const ed=__alongsideBN._editor;ed.updateBlock(ed.document[1],{content:'continued writing'});});
    releaseNew();const canceled=await page.evaluate(()=>staleNew);
    await page.unroute('**/api/session',holdNew);await page.evaluate(()=>sessionPointerChain);
    check('editing during session allocation cancels navigation without changing server pointer',()=>{assert.match(canceled,/已取消/);});
    assert.equal(await page.evaluate(()=>state.noteUid),b.note_uid);
    assert.equal((await api('/api/session')).data.note_uid,b.note_uid);
    // Delayed second hydration response is scoped, not just its first request.
    const isolation=await page.evaluate(async()=>{
      state.agentReadSeq=0;
      const original=apiFetch;let release,started;
      const gate=new Promise(r=>release=r),seen=new Promise(r=>started=r);
      apiFetch=async(url,...args)=>{
        if(String(url).includes('/api/note-revisions?')&&String(url).includes('since_seq=')){
          started();await gate;
          return new Response(JSON.stringify({revisions:[{seq:999,origin:'user',blocks_json:JSON.stringify({'改':[{id:'STALE-A',type:'paragraph'}]})}]}),{status:200});
        }return original(url,...args);
      };
      const pending=refreshRevisionSeq();await seen;
      await commitWorkspace({session:'s-isolated',note_uid:createNoteUid()},'<h1>隔离笔记</h1><p>新正文</p>');
      release();await pending;apiFetch=original;
      return {events:state.unreadBlockEvents,seq:state.revisionSeq};
    });
    check('revision hydration second await cannot leak events into a new workspace',()=>{assert.ok(!JSON.stringify(isolation.events).includes('STALE-A'));assert.equal(isolation.seq,0);});
    const conflictBase=await page.evaluate(async()=>{
      await toolSaveNote(null,true);const doc=workspaceDocument();
      /* 冲突检测比较 Markdown：只改 props（textAlignment）不会改变 md，
         不会再被判定为「本地草稿与库不同」。这里真改正文，且只写 localStorage 不同步库。 */
      const ed=__alongsideBN._editor;ed.updateBlock(ed.document[1],{content:'仅本地草稿的正文改动'});
      await new Promise(r=>setTimeout(r,30));persistCurrentWorkspace();clearTimeout(dbSaveTimer);
      window.removeEventListener('beforeunload',flushBeforeUnload);return doc;
    });
    /* 让库侧也变化（外部写入不同正文），才能构成「本地草稿 vs 库版本」的真实冲突；
       只改本地时启动逻辑会静默采用本地草稿（localDirty && !serverDirty）。 */
    /* 结构化笔记保存必须带 content_json（CAS 保护）；冲突检测只比较 Markdown，
       所以沿用原 content_json、只换 content_md 就能模拟「另一端改了库」。 */
    const dbSide=(await api('/api/notes/get',{note_uid:await page.evaluate(()=>state.noteUid)})).data;
    const dbWrite=dbSide?.note?await api('/api/notes',{note_uid:dbSide.note.note_uid,title:dbSide.note.title,content_md:'# 数据库侧改动\n\n来自另一端的写入',content_json:dbSide.note.content_json,expected_version:dbSide.note.version}):null;
    assert.equal(dbWrite?.status,200,'fixture: external db write must succeed, got '+JSON.stringify(dbWrite?.data).slice(0,160));
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    await page.getByRole('button',{name:'用数据库版本',exact:true}).waitFor();
    const conflicting=await page.evaluate(async()=>({blocked:await toolSaveNote(null,true),beacon:flushBeforeUnload(),phase:saveStatus.phase}));
    check('two-sided Markdown startup changes require explicit choice and block all automatic writes',()=>{assert.match(conflicting.blocked,/保存冲突/);assert.equal(conflicting.beacon,false);assert.equal(conflicting.phase,'conflict');});
    await page.getByRole('button',{name:'用数据库版本',exact:true}).click();
    await page.waitForFunction(()=>!state.workspaceConflict && saveStatus.phase==='synced');
    assert.deepEqual(await page.evaluate(()=>workspaceDocument()),conflictBase);
    /* Same Markdown, genuinely different structured props: exercise both choices. */
    for(const choice of ['用数据库版本','保留本地草稿']){
      const jsonOnly=await page.evaluate(async()=>{
        await setEditorHTML('<h1>JSON-only 格式冲突</h1><p>正文保持不变</p>');
        await toolSaveNote(null,true);
        const before=workspaceDocument(),md=__alongsidePM.docToMarkdown();
        const ed=__alongsideBN._editor;
        ed.updateBlock(ed.document[1],{props:{textAlignment:'right'}});
        await new Promise(r=>setTimeout(r,30));
        persistCurrentWorkspace();clearTimeout(dbSaveTimer);
        window.removeEventListener('beforeunload',flushBeforeUnload);
        return {before,after:workspaceDocument(),md,afterMd:__alongsidePM.docToMarkdown(),uid:state.noteUid};
      });
      assert.equal(jsonOnly.afterMd,jsonOnly.md,'fixture must change JSON only, not Markdown');
      assert.notDeepEqual(jsonOnly.after,jsonOnly.before,'fixture must change structured props');
      const beforeReload=(await api('/api/notes/get',{note_uid:jsonOnly.uid})).data.note;
      await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
      await page.getByRole('button',{name:choice,exact:true}).waitFor({timeout:5000});
      const blocked=await page.evaluate(async()=>({save:await toolSaveNote(null,true),beacon:flushBeforeUnload(),phase:saveStatus.phase,doc:workspaceDocument()}));
      const stillStored=(await api('/api/notes/get',{note_uid:jsonOnly.uid})).data.note;
      check('JSON-only conflict blocks writes before explicit choice: '+choice,()=>{
        assert.match(blocked.save,/保存冲突/);assert.equal(blocked.beacon,false);assert.equal(blocked.phase,'conflict');
        assert.deepEqual(blocked.doc,jsonOnly.after);assert.equal(stillStored.version,beforeReload.version);
        assert.deepEqual(stillStored.content_json,beforeReload.content_json);
      });
      await page.getByRole('button',{name:choice,exact:true}).click();
      if(choice==='保留本地草稿')await page.evaluate(()=>toolSaveNote(null,true));
      await page.waitForFunction(()=>!state.workspaceConflict&&saveStatus.phase==='synced');
      const expected=choice==='用数据库版本'?jsonOnly.before:jsonOnly.after;
      assert.deepEqual(await page.evaluate(()=>workspaceDocument()),expected);
      const saved=(await api('/api/notes/get',{note_uid:jsonOnly.uid})).data.note;
      assert.deepEqual(typeof saved.content_json==='string'?JSON.parse(saved.content_json):saved.content_json,expected);
      await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
      const restored=await page.evaluate(()=>workspaceDocument());
      check('JSON-only explicit choice survives reload: '+choice,()=>assert.deepEqual(restored,expected));
    }
    const invalidDoc={schema:1,format:'alongside-blocknote',blocks:[{id:'bad',type:'paragraph',props:{unknown:'must not disappear'},content:[],children:[]}]};
    const broken=(await api('/api/notes',{title:'不兼容文档',session:'invalid-doc',content_md:'# 不兼容文档',content_json:invalidDoc})).data;
    const rejected=await page.evaluate(async uid=>{const before=workspaceDocument(),oldUid=state.noteUid;const result=await toolLoadNote(uid);return {before,after:workspaceDocument(),oldUid,uid:state.noteUid,result};},broken.note_uid);
    check('schema-incompatible JSON is rejected before unmounting the current document',()=>{assert.deepEqual(rejected.after,rejected.before);assert.equal(rejected.uid,rejected.oldUid);assert.match(rejected.result,/加载失败/);});
    const failScreenshot=route=>route.fulfill({status:503,contentType:'application/json',body:'{}'});
    await page.route('**/api/notes',failScreenshot);await page.evaluate(()=>toolSaveNote(null,true));
    await page.screenshot({path:path.join(tmp,'save-desktop.png')});
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:path.join(tmp,'save-mobile.png')});
    await page.evaluate(()=>applyTheme('night'));
    await page.screenshot({path:path.join(tmp,'save-mobile-night.png')});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    console.log('PASS: persistence, identity and sync regressions; evidence: '+tmp);
  }finally{await browser?.close();await bridge.stop();fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
