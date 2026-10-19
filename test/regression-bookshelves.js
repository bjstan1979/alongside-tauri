'use strict';
// Real isolated Chrome + SQLite. Verifies the actual bookshelf work surface.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),assert=require('node:assert/strict');
const tb=require('./_tb');
const harness=require('./_harness');
const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-bookshelf-ui-'));
for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)).concat(['bn-assets','vendor']))fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
const token='bookshelf-ui-fixture';
(async()=>{
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  const api=async(url,body)=>{
    const r=await fetch(base+url,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,data:await r.json()};
  };
  let browser;
  try{
    for(let i=0;i<100;i++){if(await api('/api/session').then(r=>r.status===200).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await tb.launchBrowser();
    const page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    const realCfg=process.env.ALONGSIDE_BOOKSHELF_REAL==='1'?tb.modelCfg():null;
    if(realCfg){
      assert.equal((await api('/api/model-config',{expected_version:0,config:{...realCfg,max_tokens:512}})).status,200);
    }else await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await setEditorHTML('<h1>第一主题</h1><p>书架界面测试。</p>');await toolSaveNote(null,true);});
    const firstUid=await page.evaluate(()=>state.noteUid);
    const initialShelf=(await api('/api/bookshelves')).data.bookshelves[0];
    const disposable=(await api('/api/notes',{title:'待删除笔记',session:'disposable-session',content_md:'# 待删除笔记',bookshelf_uid:initialShelf.bookshelf_uid})).data;
    await page.locator('#bookshelfBtn').click();
    await page.locator('.book-card').filter({hasText:'第一主题'}).waitFor();
    assert.equal(await page.locator('.book-card').count(),2);
    assert.equal(await page.locator('#bookshelfBtn').getAttribute('title'),'书架笔记：查看 / 加载 / 删除');
    assert.equal(await page.locator('.book-card').filter({hasText:'第一主题'}).locator('.book-icon .ph-notebook').count(),1);
    assert.ok(page.url().endsWith('#bookshelf'));
    assert.equal(await page.locator('#pmHost').isVisible(),false);
    await page.locator('#bookshelfFilter').fill('不存在');
    await page.waitForFunction(()=>document.querySelector('.bookshelf-empty')?.textContent.includes('没有匹配笔记'));
    await page.locator('#bookshelfFilter').fill('第一主题');
    await page.locator('.book-card').filter({hasText:'第一主题'}).waitFor();
    assert.equal(await page.locator('.book-note-delete:enabled').count(),0);
    const beforeDeleteCount=await page.locator('.book-card').count();
    await page.locator('#bookshelfFilter').fill('待删除笔记');
    const disposableCard=page.locator('.book-card').filter({hasText:'待删除笔记'});
    await disposableCard.waitFor();
    await disposableCard.locator('.book-note-menu-summary').click();
    await disposableCard.locator('.book-note-delete').click();
    assert.equal(await disposableCard.locator('.book-note-delete').innerText(),'确认删除');
    await disposableCard.locator('.book-note-delete').click();
    await page.waitForFunction(()=>document.querySelector('.bookshelf-empty')?.textContent.includes('没有匹配笔记'));
    assert.equal((await api('/api/notes/get',{note_uid:disposable.note_uid})).status,404);
    await page.locator('#bookshelfFilter').fill('');
    await page.locator('.book-card').filter({hasText:'第一主题'}).waitFor();
    assert.equal(await page.locator('.book-card').count(),beforeDeleteCount);
    await page.screenshot({path:path.join(tmp,'bookshelf-desktop.png'),fullPage:true});

    // Current-card close keeps the editor identity untouched.
    await page.locator('.book-open-control').filter({hasText:'第一主题'}).click();
    await page.waitForFunction(()=>document.querySelector('#bookshelfView').hidden);
    assert.equal(await page.evaluate(()=>state.noteUid),firstUid);
    assert.equal(await page.locator('#pmHost').isVisible(),true);

    // A shelf note joins the same role and returns to the normal pages workspace.
    await page.locator('#bookshelfBtn').click();
    await page.locator('#bookshelfNewNote').click();
    await page.locator('.ask-input-field').fill('第二主题');
    await page.locator('.ask-confirm-yes').click();
    await page.waitForFunction(()=>document.querySelector('#bookshelfView').hidden&&!state.switchingWorkspace);
    const secondUid=await page.evaluate(()=>state.noteUid);
    assert.notEqual(secondUid,firstUid);
    const immediateShelf=await page.evaluate(()=>executeToolCall({id:'bookshelf-immediate',function:{name:'read_bookshelf',arguments:'{}'}}));
    assert.ok(immediateShelf.ok,JSON.stringify(immediateShelf));
    assert.ok(immediateShelf.notes.some(n=>n.note_uid===secondUid),'read_bookshelf must bypass its previously opened stale catalog cache');
    assert.match(await page.locator('#noteName').innerText(),/第一主题|第二主题/);
    const shelves=(await api('/api/bookshelves')).data.bookshelves;
    assert.equal(shelves.length,1);
    assert.equal(shelves[0].notes.length,2);
    assert.deepEqual(shelves[0].notes.map(n=>n.note_uid).sort(),[firstUid,secondUid].sort());
    assert.equal(await page.evaluate(()=>state.bookshelfUid),shelves[0].bookshelf_uid);

    // Shelf-level identity is shared, not reset by a topic navigation.
    await api('/api/companion-profile',{note_uid:firstUid,name:'共享角色',persona:'同一书架人格',expected_version:0});
    await api('/api/messages',{session:shelves[0].session,role:'user',text:'旧书架上下文不应跟着笔记移动',turn_id:'shelf-move-context'});
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    await page.waitForFunction(()=>document.querySelector('#bThread').textContent.includes('旧书架上下文不应跟着笔记移动'));
    assert.equal(await page.evaluate(()=>state.bookshelfUid),shelves[0].bookshelf_uid);
    assert.equal((await api('/api/companion-profile?note_uid='+secondUid)).data.name,'共享角色');

    // The shelf session picker previews and restores an earlier shelf thread.
    const pickerNote=(await api('/api/notes/get',{note_uid:secondUid})).data.note;
    const renewed='s-ui-picker-renewed-0001';
    assert.equal((await api('/api/session',{action:'restart',note_uid:secondUid,session:pickerNote.session,expected_version:pickerNote.version,next_session:renewed})).status,200);
    await api('/api/messages',{session:renewed,role:'user',text:'手动开的新会话',turn_id:'picker-new'});
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    await page.waitForFunction(session=>state.session===session,renewed);
    await page.locator('#bookshelfBtn').click();
    await page.locator('#bookshelfSessionsBtn').click();
    await page.locator('.bookshelf-session').filter({hasText:'旧书架上下文不应跟着笔记移动'}).waitFor();
    assert.ok((await page.locator('.bookshelf-session').filter({hasText:'手动开的新会话'}).innerText()).includes('当前'));
    assert.equal(await page.locator('.bookshelf-session').filter({hasText:'手动开的新会话'}).locator('.bookshelf-session-delete').isDisabled(),true);
    await page.locator('.bookshelf-session').filter({hasText:'旧书架上下文不应跟着笔记移动'}).locator('.bookshelf-session-continue').click();
    await page.waitForFunction(session=>state.session===session&&document.querySelector('#bThread').textContent.includes('旧书架上下文不应跟着笔记移动'),shelves[0].session);
    assert.equal((await api('/api/bookshelves/sessions?bookshelf_uid='+shelves[0].bookshelf_uid)).data.sessions.some(s=>s.session===renewed&&!s.current),true);
    await page.locator('.bookshelf-session').filter({hasText:'旧书架上下文不应跟着笔记移动'}).waitFor();
    assert.equal(await page.locator('.bookshelf-session-continue').first().evaluate(button=>button.scrollWidth<=button.clientWidth+1),true);
    assert.equal(await page.locator('.bookshelf-session-delete').first().evaluate(button=>button.scrollWidth<=button.clientWidth+1),true);
    const renewedRow=page.locator('.bookshelf-session').filter({hasText:'手动开的新会话'});
    await renewedRow.locator('.bookshelf-session-delete').click();
    assert.equal(await renewedRow.locator('.bookshelf-session-delete').innerText(),'确认删除');
    await renewedRow.locator('.bookshelf-session-delete').click();
    await renewedRow.waitFor({state:'detached'});
    assert.equal((await api('/api/bookshelves/sessions?bookshelf_uid='+shelves[0].bookshelf_uid)).data.sessions.some(s=>s.session===renewed),false);
    assert.equal((await api('/api/bookshelves/sessions?bookshelf_uid='+shelves[0].bookshelf_uid)).data.sessions.some(s=>s.session===shelves[0].session&&s.current),true);
    await page.screenshot({path:path.join(tmp,'bookshelf-sessions.png'),fullPage:true});

    // Metadata icon editing updates the tile and database without changing note content.
    await page.locator('#bookshelfSessionsClose').click();
    const secondCard=page.locator('.book-card').filter({hasText:'第二主题'});
    if(!(await secondCard.locator('.book-note-menu').evaluate(d=>d.open)))await secondCard.locator('.book-note-menu-summary').click();
    await secondCard.locator('.book-icon-select:not(.book-move-select)').selectOption('compass');
    await page.waitForFunction(()=>document.querySelector('.book-card .ph-compass'));
    const saved=(await api('/api/notes/get',{note_uid:secondUid})).data.note;
    assert.equal(saved.icon,'compass');
    assert.equal(saved.title,'第二主题');
    await page.screenshot({path:path.join(tmp,'bookshelf-icons.png'),fullPage:true});

    // Organize legacy notes: move to another role, restore it, then remove the empty shelf.
    const temporary=(await api('/api/bookshelves',{title:'临时角色'})).data.bookshelf;
    await page.locator('#bookshelfBack').click();
    await page.locator('#bookshelfBtn').click();
    await page.locator('.book-card').filter({hasText:'第二主题'}).waitFor();
    if(!(await secondCard.locator('.book-note-menu').evaluate(d=>d.open)))await secondCard.locator('.book-note-menu-summary').click();
    await secondCard.locator('.book-move-select').selectOption(temporary.bookshelf_uid);
    await page.getByRole('button',{name:'移动',exact:true}).click();
    await page.waitForFunction(uid=>document.querySelector('#bookshelfSelect').value===uid,temporary.bookshelf_uid);
    await page.waitForFunction(session=>state.session===session&&document.querySelector('#bThread').textContent.includes('现在使用这个书架的 agent 上下文'),temporary.session);
    assert.ok(!(await page.locator('#bThread').innerText()).includes('旧书架上下文不应跟着笔记移动'));
    assert.equal((await api('/api/session')).data.session,temporary.session);
    assert.equal((await api('/api/companion-profile?note_uid='+secondUid)).data.name,'');
    const restoredCard=page.locator('.book-card').filter({hasText:'第二主题'});
    if(!(await restoredCard.locator('.book-note-menu').evaluate(d=>d.open)))await restoredCard.locator('.book-note-menu-summary').click();
    await restoredCard.locator('.book-move-select').selectOption(shelves[0].bookshelf_uid);
    await page.getByRole('button',{name:'移动',exact:true}).click();
    await page.waitForFunction(uid=>document.querySelector('#bookshelfSelect').value===uid,shelves[0].bookshelf_uid);
    await page.waitForFunction(()=>document.querySelector('#bThread').textContent.includes('旧书架上下文不应跟着笔记移动'));
    assert.equal(await page.evaluate(()=>state.session),shelves[0].session);
    assert.equal((await api('/api/companion-profile?note_uid='+secondUid)).data.name,'共享角色');
    await page.locator('#bookshelfSelect').selectOption(temporary.bookshelf_uid);
    await page.locator('#bookshelfDelete').click();
    await page.getByRole('button',{name:'删除',exact:true}).click();
    await page.waitForFunction(uid=>![...document.querySelectorAll('#bookshelfSelect option')].some(o=>o.value===uid),temporary.bookshelf_uid);
    assert.equal((await api('/api/bookshelves')).data.bookshelves.some(s=>s.bookshelf_uid===temporary.bookshelf_uid),false);

    // Creating from another selected shelf sends the old live session, but the
    // server must normalize the first save to that shelf and the client must
    // adopt the returned identity/version before the next save.
    const crossShelf=(await api('/api/bookshelves',{title:'跨架目标角色'})).data.bookshelf;
    await page.evaluate(()=>document.dispatchEvent(new Event('alongside:bookshelf-changed')));
    await page.waitForFunction(uid=>[...document.querySelectorAll('#bookshelfSelect option')].some(o=>o.value===uid),crossShelf.bookshelf_uid);
    await page.locator('#bookshelfSelect').selectOption(crossShelf.bookshelf_uid);
    const createResult=await page.evaluate(uid=>toolNewNote('跨架新主题',{bookshelf_uid:uid}),crossShelf.bookshelf_uid);
    assert.match(createResult,/已创建/);
    await page.waitForFunction(uid=>state.bookshelfUid===uid&&!state.switchingWorkspace,crossShelf.bookshelf_uid);
    assert.equal(await page.evaluate(()=>state.noteVersion),1);
    assert.equal(await page.evaluate(()=>state.session),crossShelf.session);
    await page.waitForFunction(()=>document.querySelector("#bThread").textContent.includes("已切换到这个书架的陪伴上下文"));
    assert.ok(!(await page.locator("#bThread").innerText()).includes("旧书架上下文不应跟着笔记移动"),"旧书架上下文不应跟着笔记移动");
    await page.evaluate(()=>setEditorHTML('<h1>跨架新主题</h1><p>第二次保存必须使用首次创建返回的版本。</p>'));
    const secondSave=await page.evaluate(()=>toolSaveNote(null,true));
    assert.match(secondSave,/已更新/);
    assert.equal(await page.evaluate(()=>state.noteVersion),2);
    assert.equal((await api('/api/bookshelves/sessions?bookshelf_uid='+encodeURIComponent(shelves[0].bookshelf_uid))).data.sessions.some(s=>s.session===shelves[0].session&&s.message_count>0),true);
    assert.equal((await api('/api/bookshelves/sessions?bookshelf_uid='+encodeURIComponent(crossShelf.bookshelf_uid))).data.sessions.some(s=>s.session===crossShelf.session&&s.message_count===0),true);
    await page.locator('#bookshelfSelect').selectOption(shelves[0].bookshelf_uid);
    await page.locator('.book-card').filter({hasText:'第一主题'}).waitFor();

    // Switching tiles goes through the existing save/load and page identity chain.
    await page.locator('.book-open-control').filter({hasText:'第一主题'}).click();
    await page.waitForFunction(uid=>state.noteUid===uid&&!document.querySelector('#bookshelfView').hidden===false,firstUid);
    assert.equal(await page.evaluate(()=>state.noteUid),firstUid);
    assert.equal(await page.locator('#pmHost').isVisible(),true);

    // User-facing creation: cancel is inert; success opens only the new shelf's persona.
    await page.locator('#bookshelfBtn').click();
    const countBeforeCreate=(await api('/api/bookshelves')).data.bookshelves.length;
    await page.locator('#bookshelfCreate').click();
    assert.ok((await page.locator('.ask-confirm-dialog').innerText()).includes('新书架名称'));
    assert.ok(!(await page.locator('.ask-confirm-dialog').innerText()).includes('当前书架的新主题笔记标题'));
    await page.keyboard.press('Escape');
    assert.equal((await api('/api/bookshelves')).data.bookshelves.length,countBeforeCreate);
    assert.equal(await page.evaluate(()=>state.noteUid),firstUid);
    await page.locator('#bookshelfCreate').click();
    await page.locator('.ask-input-field').fill('新的独立书架');
    await page.locator('.ask-confirm-yes').click();
    await page.waitForFunction(()=>document.querySelector('#settings.open #settingsPersona.open')&&!state.switchingWorkspace);
    const newShelfUid=await page.evaluate(()=>state.bookshelfUid);
    const newNoteUid=await page.evaluate(()=>state.noteUid);
    assert.notEqual(newShelfUid,shelves[0].bookshelf_uid);
    assert.equal((await api('/api/bookshelves')).data.bookshelves.length,countBeforeCreate+1);
    assert.equal(await page.locator('#bookshelfView').isVisible(),false);
    await page.locator('#companionName').fill('新架陪伴者');
    await page.locator('#personaSave').click();
    await page.waitForFunction(()=>document.querySelector('#personaStatus').textContent.includes('已同步'));
    assert.equal((await api('/api/companion-profile?note_uid='+newNoteUid)).data.name,'新架陪伴者');
    assert.equal((await api('/api/companion-profile?note_uid='+firstUid)).data.name,'共享角色');
    await page.locator('#settingsBtn').click();
    if(realCfg){
      if(!(await page.locator('#bInput').isVisible()))await page.locator('#orb').click();
      await page.locator('#bInput').fill('只讨论，不修改笔记。请用一句话说出你的陪伴者名字。');
      await page.locator('#bSend').click();
      await page.waitForFunction(()=>!state.generating&&document.querySelector('#bThread .b-msg.ai'),null,{timeout:120000});
      const answer=await page.locator('#bThread .b-msg.ai').last().getAttribute('data-message-body');
      assert.ok(answer&&!/请求失败|返回为空/.test(answer));
      assert.ok(answer.includes('新架陪伴者'),answer);
      fs.writeFileSync(path.join(tmp,'real-companion-evidence.json'),JSON.stringify({model:realCfg.model,newShelfUid,newNoteUid,answer,originalName:(await api('/api/companion-profile?note_uid='+firstUid)).data.name},null,2));
    }
    // Restore the original shelf for the existing mobile-session checks.
    await page.locator('#bookshelfBtn').click();
    await page.locator('#bookshelfSelect').selectOption(shelves[0].bookshelf_uid);
    await page.locator('.book-open-control').filter({hasText:'第一主题'}).click();
    await page.waitForFunction(uid=>state.noteUid===uid&&document.querySelector('#bookshelfView').hidden,firstUid);

    await page.setViewportSize({width:390,height:844});
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    await page.locator('#bookshelfBtn').click();await page.locator('.book-card').first().waitFor();
    await page.locator('#bookshelfSessionsBtn').click();await page.locator('.bookshelf-session').first().waitFor();
    assert.equal(await page.locator('.bookshelf-session-continue').first().evaluate(button=>button.scrollWidth<=button.clientWidth+1),true);
    assert.equal(await page.locator('.bookshelf-session-delete').first().evaluate(button=>button.scrollWidth<=button.clientWidth+1),true);
    await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});
    await page.screenshot({path:path.join(tmp,'bookshelf-sessions-mobile.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('Evidence: '+tmp);
    console.log('PASS: bookshelf UI migration, note search/load/delete, tiles, icon metadata, shared role, navigation and responsive layout');
  }finally{
    await browser?.close();
    child.kill('SIGTERM');
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
