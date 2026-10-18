'use strict';
/* Local drafts are compared against the last synchronized Markdown baseline,
   not treated as a second source of truth. The server wins when only it moved;
   an unsaved local draft wins and autosaves when only it moved; both-moved is
   the only case that asks the user. */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict');
const tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-draft-base-'));
  for(const f of require('./_server-files.js').ALL)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const base='http://127.0.0.1:'+port,token='draft-base-fixture';let child,browser,page;
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data;};
  const until=async(fn,ms=15000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return;}catch{}await new Promise(r=>setTimeout(r,75));}throw Error('condition timeout');};
  const ready=async()=>{await page.waitForFunction(()=>window.__alongsideBN?.ready()&&!document.querySelector('#tokModal'));await tb.waitSettled(page);};
  const reload=async()=>{await page.reload({waitUntil:'domcontentloaded'});await ready();};
  const text=()=>page.locator('#pmHost').innerText();
  const blockDoc=(doc,title,body)=>{const d=typeof doc==='string'?JSON.parse(doc):JSON.parse(JSON.stringify(doc));const blocks=d.blocks||[];const head=blocks.find(b=>b.type==='heading')||blocks[0];const para=blocks.find(b=>b!==head&&b.type==='paragraph')||blocks[1];if(head)head.content=[{type:'text',text:title,styles:{}}];if(para)para.content=[{type:'text',text:body,styles:{}}];return d;};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));
    browser=await tb.launchBrowser();page=await browser.newPage({viewport:{width:1280,height:900}});page.on('pageerror',e=>console.error('PAGEERROR',e.message));page.on('console',m=>{if(m.type()==='error')console.error('CONSOLE',m.text());});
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
