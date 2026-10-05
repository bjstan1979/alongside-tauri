'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-page-links-'));
 for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(js|css|html)$/.test(f)).concat(['vendor','bn-assets']))fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
 const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='links-fixture';
 let child,browser;const errors=[];
 async function api(route,body){const r=await fetch(base+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});assert.equal(r.status,200);return r.json();}
 try{
 child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
 for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await delay(100);}
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});const p=await browser.newPage({viewport:{width:1280,height:900}});await tb(p,token);p.on('pageerror',e=>errors.push(e.message));await p.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(p);await p.locator('#tailBtn').click();/*尾部面板默认收起,开启后再测*/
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
 await p.setViewportSize({width:390,height:844});await p.evaluate(()=>document.body.dataset.theme='night');await p.locator('#backlinks .bl-add').click();await p.locator('.page-link-dialog').waitFor();const beforeCancel=await p.evaluate(()=>noteToMarkdown());await p.screenshot({path:path.join(tmp,'picker-mobile-night.png')});await p.getByRole('button',{name:'取消',exact:true}).click();
 assert.equal(await p.evaluate(()=>noteToMarkdown()),beforeCancel);
 assert.deepEqual(errors,[]);console.log('PASS right-click, selected/unselected insertion, same-bookshelf/cross-bookshelf exact page, shelf grouping, move-stable fragment, incoming source pages, rename, reload, stale tickets, legacy full-body references, mobile night; '+tmp);
 }finally{await browser?.close();if(child?.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}}
})().catch(e=>{console.error(e);process.exitCode=1;});
