'use strict';
// Real Chrome + isolated SQLite + synthetic tool-calling model.
// Proves the companion can discover pages/targets and execute one-receiver page moves.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),assert=require('node:assert/strict');
const tb=require('./_tb');
const root=path.resolve(__dirname,'..');
(async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-page-move-'));
  for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)))fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  for(const dir of ['vendor','bn-assets'])fs.cpSync(path.join(root,dir),path.join(tmp,dir),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='page-move-fixture';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  const api=async(route,body)=>{const r=await fetch(base+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  let browser;
  try{
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
    const page=await (await browser.newContext({viewport:{width:1280,height:900},reducedMotion:'reduce'})).newPage();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'fixture'})));
    const requests=[];
    await page.route('**/model/chat/completions',async route=>{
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
    assert.deepEqual(receiverPages.map(p=>p.title),['新接收笔记','移动二']);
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
