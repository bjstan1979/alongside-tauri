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
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-load-midturn-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='load-midturn-fixture';
  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await tb.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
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
    await page.route('**/model/chat/completions',async route=>{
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
