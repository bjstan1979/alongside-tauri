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
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-foreign-envelope-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='foreign-envelope-fixture';
  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.route('**/model/chat/completions',route=>route.fulfill({json:{choices:[{message:{role:'assistant',content:'好。'},finish_reason:'stop'}]}}));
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
