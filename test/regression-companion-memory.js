'use strict';
// Real isolated bridge + Chrome; no production records or paid model calls.
const path=require('node:path');
const assert=require('node:assert/strict');
const tb=require('./_tb');
const harness=require('./_harness');
const check=s=>console.log('PASS: '+s);
async function until(fn){const end=Date.now()+20000;while(!await fn()){assert.ok(Date.now()<end,'fixture timeout');await new Promise(r=>setTimeout(r,50));}}
(async()=>{
  /* 夹具/桥接/清理走 harness；token/TLS/数据目录语义与旧手写引导一致。 */
  const h=await harness.create({ token:'memory-fixture-owner', stdio:'ignore' });
  const tmp=h.dir, base=h.base, token=h.token, child=h.child;
  const api=(url,data,auth=token)=>fetch(base+url,{method:data===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  const get=async url=>{const r=await api(url);assert.equal(r.status,200,url);return r.json();};
  let browser;
  /* showSettingsView 只切换内部视图，不打开设置模态；直接调用前先确保面板已打开。 */
  const ensureSettings=async p=>{ if(!await p.evaluate(()=>document.getElementById('settings').classList.contains('open'))) await p.locator('#settingsBtn').click(); };
  try{
    const create=async(title,session)=>{const d=await (await api('/api/notes',{title,session,content_md:'# '+title})).json();return {uid:d.note_uid,session:d.session,shelf:d.bookshelf_uid};};
    const a=await create('小雨的陪伴','memory-a');
    const b=await create('老周的陪伴','memory-b');
    const retention=await create('记忆保留策略','memory-retention');
    await api('/api/memory',{content:'旧全局：喜欢安静。旧约定：老周直接指出问题。'});
    const url=uid=>'/api/companion-memory?note_uid='+uid;
    assert.equal((await get(url(a.uid))).content,'');assert.equal((await get(url(b.uid))).content,'');
    assert.equal((await api('/api/companion-memory',{note_uid:a.uid,content:'与小雨约定：先听我说。下周面试还想聊聊。',expected_version:0})).status,200);
    assert.equal((await api('/api/companion-memory',{note_uid:a.uid,content:'bad'})).status,400);
    let current=await get(url(a.uid));
    assert.equal(current.current_length,current.content.length);assert.equal(current.limit,16000);
    const over=await (await api('/api/companion-memory',{note_uid:a.uid,content:'x'.repeat(16001),expected_version:current.version})).json();
    assert.equal(over.current_length,current.content.length);assert.equal(over.limit,16000);
    const conflict=await (await api('/api/companion-memory',{note_uid:a.uid,content:'stale',expected_version:0})).json();
    assert.equal(conflict.content,current.content);assert.equal(conflict.current_length,current.content.length);assert.equal(conflict.limit,16000);
    let history=await get('/api/companion-memory/revisions?note_uid='+a.uid);
    assert.equal(history.current_version,1);assert.equal(history.revisions.length,1);
    assert.equal(history.revisions[0].origin,'user');assert.equal(history.revisions[0].actor,'你');
    assert.equal((await api('/api/companion-memory/restore',null)).status,400);
    assert.equal((await api('/api/companion-memory/restore',[a.uid,1,1])).status,400);
    const other='not-a-valid-token';
    assert.equal((await api(url(a.uid),undefined,other)).status,401);
    assert.equal((await api('/api/companion-memory',{note_uid:a.uid,content:'leak',expected_version:1},other)).status,401);
    assert.equal((await get(url(b.uid))).content,'');
    check('per-notebook/user memory, mandatory CAS, legacy archive never auto-copied');
    const msg=async(session,text,role='user',meta={})=>(await (await api('/api/messages',{session,role,text,meta,turn_id:'t-'+session})).json()).id;
    const source=await msg(a.session,'今天面试有些紧张。请先听我说。');
    await msg(a.session,'我在，慢慢说。','assistant',{companion_name:'小雨'});
    const secret=await msg(b.session,'面试秘密只告诉老周。');
    const long=await msg(a.session,'开头'.repeat(7000)+'结尾关键词');
    for(let i=0;i<25;i++)await msg(a.session,'共同散步 '+i);
    const hist=uid=>'/api/companion-history?note_uid='+uid;
    let h=await get(hist(a.uid)+'&q=面试');
    assert.ok(h.messages.some(m=>m.id===source));assert.ok(!h.messages.some(m=>m.id===secret));
    assert.equal((await get(hist(a.uid)+'&id='+secret)).messages.length,0);
    assert.equal((await api(hist(a.uid),undefined,other)).status,401);
    h=await get(hist(a.uid));assert.equal(h.more,true);assert.equal(h.messages.length,20);
    const next=await get(hist(a.uid)+'&before='+h.next_cursor);assert.ok(next.messages.every(m=>m.id<h.next_cursor));
    let whole='',offset=0;
    do{const m=(await get(hist(a.uid)+'&id='+long+'&offset='+offset)).messages[0];whole+=m.text;offset=m.next;}while(offset!=null);
    assert.equal(whole,'开头'.repeat(7000)+'结尾关键词');
    const hit=(await get(hist(a.uid)+'&q=结尾关键词')).messages[0];assert.ok(hit.text.includes('结尾关键词'));
    const search=await (await api('/api/notes/search',{q:'面试',note_uid:a.uid})).json();
    assert.ok(search.messages.some(m=>m.id===source));assert.ok(!search.messages.some(m=>m.id===secret));
    assert.equal((await (await api('/api/notes/search',{q:'面试'})).json()).messages.length,0);
    check('pure conversation archive, literal search, source ownership, pagination and complete long-message reads');
    await api('/api/session',{action:'set',session:a.session,note_uid:a.uid});
    browser=await harness.launchBrowser();
    const context=await browser.newContext({viewport:{width:1280,height:900},reducedMotion:'reduce'}),page=await context.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    await page.evaluate(uid=>toolLoadNote(uid),a.uid);
    await ensureSettings(page);await page.evaluate(()=>showSettingsView('memory'));
    await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='已读取');
    assert.match(await page.locator('#memoryEditor').inputValue(),/先听我说/);
    assert.match(await page.evaluate(()=>buildSystemPrompt()),/先听我说/);
    assert.match(await page.evaluate(()=>buildSystemPrompt()),/当前用量 \d+\/16000 字/);
    assert.ok(!(await page.evaluate(()=>buildSystemPrompt())).includes('旧全局'));
    // A delayed read must not undo a successfully saved newer memory.
    let readArrived=false;const park=[];const releaseRead=()=>park.shift()?.();
    const memoryPattern='**/api/companion-memory?note_uid='+a.uid;
    await page.route(memoryPattern,async route=>{const response=await route.fetch();readArrived=true;await new Promise(r=>park.push(r));await route.fulfill({response});});
    await ensureSettings(page);await page.evaluate(()=>showSettingsView('memory'));await until(()=>readArrived);
    const beforeWrite=await get(url(a.uid));
    const written=await page.evaluate(m=>TOOL_REGISTRY.update_memory.run({content:m.content+'\n一起约好下次再聊面试。',expected_version:m.version,summary:'更新约定'}),beforeWrite);
    assert.equal(written.ok,true,JSON.stringify(written));releaseRead();
    await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='已读取');
    assert.match(await page.locator('#memoryEditor').inputValue(),/下次再聊/);
    await page.unroute(memoryPattern);
    check('memory tool persists changes; a late GET cannot roll back the saved version');
    await page.evaluate(()=>document.querySelector('#settings').classList.add('open'));
    const draftBeforeHistory=await page.locator('#memoryEditor').inputValue();
    await page.locator('#memoryEditor').fill(draftBeforeHistory+'\n尚未保存的草稿');
    await page.locator('#memoryHistory').click();
    await page.locator('#memoryHistoryRows .memory-history-version').nth(1).waitFor();
    assert.equal(await page.locator('#memoryEditor').isVisible(),false);
    await page.locator('#memoryHistoryBack').click();
    assert.equal(await page.locator('#memoryEditor').inputValue(),draftBeforeHistory+'\n尚未保存的草稿');
    await page.locator('#memoryHistory').click();
    await page.locator('#memoryHistoryRows .memory-history-version').nth(1).waitFor();
    const historyText=await page.locator('#memoryHistoryRows').innerText();
    assert.match(historyText,/并肩/);assert.match(historyText,/update_memory/);
    await page.locator('#memoryHistoryRows button').filter({hasText:'版本 1'}).first().click();
    assert.equal(await page.locator('#memoryHistoryPreview .memory-revision').count(),1);
    const historyViewport=page.viewportSize();await page.setViewportSize({width:390,height:844});
    assert.equal(await page.locator('#settingsMemoryHistory').evaluate(n=>n.scrollWidth<=n.clientWidth),true);
    await page.setViewportSize(historyViewport);
    await page.locator('#memoryHistoryPreview').getByRole('button',{name:'恢复此版本'}).click();
    await page.locator('.ask-confirm-dialog').getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await page.locator('#memoryEditor').inputValue(),draftBeforeHistory+'\n尚未保存的草稿');
    assert.equal((await get('/api/companion-memory/revisions?note_uid='+a.uid)).current_version,2);
    await page.locator('#memoryHistoryPreview').getByRole('button',{name:'恢复此版本'}).click();
    await page.locator('.ask-confirm-yes').click();
    await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='已恢复');
    assert.doesNotMatch(await page.locator('#memoryEditor').inputValue(),/下次再聊/);
    history=await get('/api/companion-memory/revisions?note_uid='+a.uid);
    assert.equal(history.current_version,3);assert.equal(history.revisions[0].summary,'恢复记忆版本 1');
    check('memory history separates browsing, preserves unsaved draft and user restore appends provenance');
    await page.locator('#memoryHistoryBack').click();
    await page.evaluate(()=>document.querySelector('#settings').classList.add('open'));
    await page.locator('.legacy-memory:not(.memory-history) summary').click();await page.locator('#legacyMemoryLoad').click();
    await page.waitForFunction(()=>document.querySelector('#legacyMemoryEditor').value.includes('旧全局'));
    await page.locator('#legacyMemoryEditor').evaluate(n=>n.setSelectionRange(4,9));
    await page.locator('#legacyMemoryCopy').click();assert.match(await page.locator('#memoryEditor').inputValue(),/喜欢安静/);
    await page.locator('#memorySave').click();await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='已保存');
    assert.match((await get('/api/memory')).content,/老周/);
    await ensureSettings(page);await page.evaluate(()=>showSettingsView('persona'));await page.waitForFunction(()=>document.querySelector('#personaStatus').textContent==='已读取');
    await page.locator('#companionName').fill('小晴');await page.locator('#personaEditor').fill('活泼直接，温柔关心生活。');await page.locator('#personaSave').click();
    await page.waitForFunction(()=>document.querySelector('#personaStatus').textContent==='已同步');
    assert.match((await get(url(a.uid))).content,/先听我说/);
    await page.evaluate(()=>document.querySelector('#settings').classList.remove('open'));
    const newPage=await page.evaluate(()=>TOOL_REGISTRY.new_page.run({title:'第二页'}));
    assert.equal(newPage.ok,true,JSON.stringify(newPage));
    assert.equal(await page.evaluate(()=>state.noteUid),a.uid);
    assert.match(await page.evaluate(()=>buildSystemPrompt()),/先听我说/);
    const recalled=await page.evaluate(()=>TOOL_REGISTRY.recall_companion.run({q:'面试'}));
    assert.ok(recalled.messages.some(m=>m.id===source));
    check('real UI selected legacy import, rename/persona continuity, same memory and source across pages');
    await page.locator('.document-actions > summary').click();await page.locator('.document-actions-menu #historyBtn').click();await page.locator('#historyConversations').click();
    await page.locator('#companionHistoryQuery').fill('面试');await page.locator('#companionHistorySearch button').click();
    await page.waitForFunction(()=>document.querySelector('#companionHistoryRows').textContent.includes('先听我说'));
    assert.ok(!(await page.locator('#companionHistoryRows').innerText()).includes('秘密'));
    await page.screenshot({path:path.join(tmp,'history-desktop.png')});
    await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'history-mobile.png')});
    await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});
    await page.locator('#revisionClose').click();await page.setViewportSize({width:1280,height:900});
    await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="persona"]').click();
    await page.locator('#createCompanionBtn').click();await page.locator('.ask-input-field').fill('新的伙伴');await page.locator('.ask-confirm-yes').click();
    await page.waitForFunction(uid=>state.noteUid!==uid,a);await page.waitForFunction(()=>!state.switchingWorkspace);
    await page.waitForFunction(()=>!!state.noteId);
    /* 修复 2026-10-08 挂点竞态：commitWorkspace 已切 noteUid/noteId 且 switchingWorkspace 复位，
       但 state.bookshelfUid（companion-memory 快照 owner 键的一半）要到创建流程末尾才更新。
       少等这一步时，下方打开记忆面板会在切换窗口内用旧键发读——post-fetch 守卫抛「陪伴者已切换」
       （memoryStatus 定格「读取失败」），或响应抢先处理完（定格「已读取」）——waitForFunction 挂死。 */
    await page.waitForFunction(shelf=>state.bookshelfUid===shelf,a.shelf);
    /* 此时设置面板已在 memory 视图：settingsHome（含导航项）随之隐藏，
       不能再用 [data-settings-view] 导航；直接切视图即可（showSettingsView 会重新 loadMemory）。 */
    await ensureSettings(page);
    await page.evaluate(()=>showSettingsView('memory'));
    await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='暂无记忆');
    assert.equal(await page.locator('#memoryEditor').inputValue(),'');
    assert.match(await page.locator('#memoryEditor').getAttribute('placeholder'),/还没有保存长期记忆/);
    assert.equal(await page.locator('#memoryEditor').getAttribute('aria-busy'),'false');assert.equal(await page.locator('#memoryEditor').isDisabled(),false);
    /* 异步 loadCares/loadSemanticRecall 完成可能把视图切回 home；恢复模态 + memory 视图
       （preserveDraft 保持当前空记忆状态，不重新拉取）。 */
    await page.evaluate(()=>{document.querySelector('#settings').classList.add('open');showSettingsView('memory',{preserveDraft:true});});
    assert.ok(await page.locator('#memoryEmptyHint').isVisible());
    await page.screenshot({path:path.join(tmp,'memory-empty.png')});
    await page.route('**/api/companion-memory?*',r=>r.fulfill({status:503,json:{error:'fixture failure'}}));
    await page.locator('#memoryReload').click();await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='读取失败');
    assert.match(await page.locator('#memoryEditor').getAttribute('placeholder'),/读取失败/);assert.equal(await page.locator('#memoryEditor').getAttribute('aria-busy'),'false');assert.ok(await page.locator('#memorySave').isDisabled());
    await page.unroute('**/api/companion-memory?*');await page.locator('#memoryReload').click();await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='暂无记忆');
    await page.evaluate(()=>document.querySelector('#settings').classList.remove('open'));
    check('empty memory is not loading; failed read clears busy and retry recovers');
    assert.ok(!(await page.evaluate(()=>buildSystemPrompt())).includes('先听我说'));
    assert.match((await get(url(a.uid))).content,/先听我说/);
    await page.evaluate(uid=>toolLoadNote(uid),a.uid);await ensureSettings(page);await page.evaluate(()=>showSettingsView('memory'));await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='已读取');
    assert.match(await page.locator('#memoryEditor').inputValue(),/先听我说/);
    // Verify the actual request, not just the prompt builder.
    let sent;
    await page.route('**/api/chat/completions*',async r=>{sent=r.request().postDataJSON();await r.fulfill({json:{choices:[{message:{role:'assistant',content:'我在。'},finish_reason:'stop'}]}});});
    await page.evaluate(async base=>await saveModelConfig({base:base+'/v1',key:'fixture',model:'fixture-model'}),base);
    await page.evaluate(()=>callRealAPI('你好','',null));
    assert.match(sent.messages[0].content,/先听我说/);assert.ok(!sent.messages[0].content.includes('旧全局'));
    assert.ok(sent.tools.some(t=>t.function.name==='recall_companion'));
    const prompted=await get(url(a.uid));
    const external=prompted.content+'\n其他窗口的新约定。';
    assert.equal((await api('/api/companion-memory',{note_uid:a.uid,content:external,expected_version:prompted.version})).status,200);
    const stale=await page.evaluate(m=>TOOL_REGISTRY.update_memory.run({content:m.content+'过时模型输出',expected_version:m.version,summary:'stale'}),prompted);
    assert.equal(stale.ok,false);assert.match(stale.error,/当前用量/);assert.match(stale.error,/其他窗口的新约定/);assert.equal((await get(url(a.uid))).content,external);
    const latest=await get(url(a.uid));
    const overTool=await page.evaluate(m=>TOOL_REGISTRY.update_memory.run({content:'x'.repeat(16001),expected_version:m.version,summary:'over'}),latest);
    // Direct API already verified the structured 400 payload; this checks the model-facing wrapper preserves usage.
    assert.equal(overTool.ok,false);assert.match(overTool.error,/16000/);assert.match(overTool.error,/当前用量/);
    // Delayed reads from a previous companion cannot populate the new form.
    readArrived=false;
    await page.route(memoryPattern,async route=>{const response=await route.fetch();readArrived=true;await new Promise(r=>park.push(r));await route.fulfill({response});});
    await ensureSettings(page);await page.evaluate(()=>showSettingsView('memory'));await until(()=>readArrived);
    await page.evaluate(uid=>toolLoadNote(uid),b.uid);
    await page.waitForFunction(shelf=>state.bookshelfUid===shelf,b.shelf);
    await ensureSettings(page);await page.evaluate(()=>showSettingsView('memory'));await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='暂无记忆');
    releaseRead();await page.unroute(memoryPattern);
    assert.equal(await page.locator('#memoryEditor').inputValue(),'');
    check('stale model writes conflict; delayed previous-companion reads cannot populate a new companion');
    await page.evaluate(uid=>toolLoadNote(uid),b.uid);sent=null;await page.evaluate(()=>callRealAPI('你好','',null));
    assert.ok(!sent.messages[0].content.includes('先听我说'));
    check('new companion preserves original; source UI desktop/mobile; actual model requests reload scoped memory');
    sent=null;
    await page.evaluate(()=>handleToolCalls([
      {id:'new-companion-call',type:'function',function:{name:'new_note',arguments:JSON.stringify({title:'工具创建的新陪伴者'})}},
      {id:'stale-memory-call',type:'function',function:{name:'update_memory',arguments:JSON.stringify({content:'旧角色秘密不应转移',expected_version:0,summary:'不该执行'})}}
    ],{session:state.session,noteUid:state.noteUid,turn_id:'navigation-fixture',request_id:'navigation-request',userText:'创建一位新陪伴者',quote:null,toolHistory:[{role:'user',content:'旧角色秘密不应转移'}]}));
    assert.ok(sent);
    assert.ok(!JSON.stringify(sent.messages).includes('旧角色秘密不应转移'));
    assert.ok(JSON.stringify(sent.messages).includes('创建一位新陪伴者'));
    const created=await page.evaluate(()=>state.noteUid);
    assert.notEqual(created,b.uid);assert.equal((await get(url(created))).content,'');
    check('model-created companion receives only current request; old history and queued memory writes cannot cross');
    let version=0;
    for(let i=1;i<=105;i++){
      const r=await api('/api/companion-memory',{note_uid:retention.uid,content:'记忆版本 '+i,expected_version:version,origin:'user',summary:'保留策略 '+i});
      assert.equal(r.status,200,'retention write '+i);version=i;
    }
    history=await get('/api/companion-memory/revisions?note_uid='+retention.uid+'&limit=100');
    assert.equal(history.revisions.length,100);assert.equal(history.revisions[0].version,105);assert.equal(history.revisions.at(-1).version,6);
    check('memory ledger keeps the latest 100 versions with versioned retention');
    assert.deepEqual(errors,[]);
    console.log('Artifacts: '+tmp);
  }finally{await browser?.close();await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
