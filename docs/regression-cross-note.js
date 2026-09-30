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
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-cross-note-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='cross-note-fixture';
  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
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
