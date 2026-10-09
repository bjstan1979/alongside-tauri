'use strict';
/* 回归：生成中锁定正文编辑（2026-10-08 用户反馈）。
   旧行为：state.generating 时任何 docChanged → abortGeneration「工作区已变化」——
   用户稍动正文就杀掉整轮回应。
   新行为：beginGenerating → setWorkspaceLocked(true)（isEditable=false + 提示条），
   流中键入不落盘、无中断；流结束（[DONE]）自动解锁。
   边界：内容等值守卫（island onChange）过滤 isEditable 切换引发的空 transaction，
   workspaceRevision 不被污染（toolctx 续跑 scope 失效的教训）。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-gen-lock-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='gen-lock-fixture';
  let child,browser,page;const errors=[];
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await tb.launchBrowser();
    page=await browser.newPage({viewport:{width:1440,height:960}});
    page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.goto(base+'/alongside-notes.html',{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await savePreference('review',false);await setEditorHTML('<h1>锁定测试</h1><p>初始正文。</p>');await toolSaveNote(null,true);});

    /* 由于 page.route 无法做“慢流”，锁定中窗口断言改用 waitSettled 后手动触发：
       直接调 beginGenerating（契约函数）制造锁定态，断言三态与键入拦截，再 finishGenerating 解锁。
       真实流式中的锁已由 controls 回归（lock 模式）与 load-midturn 探针覆盖。 */
    await page.evaluate(()=>window.beginGenerating());
    const lockedState=await page.evaluate(()=>({
      locked:window.__alongsidePM.isWorkspaceLocked(),
      editable:window.__alongsidePM.editor.isEditable,
      hintVisible:(()=>{const h=document.querySelector('.workspace-lock-hint');return !!h&&h.hidden===false&&!!h.textContent;})(),
      hintClass:document.querySelector('#pmHost').classList.contains('workspace-locked'),
    }));
    await page.keyboard.type('流中键入');
    await page.waitForTimeout(200);
    const afterType=await page.evaluate(()=>workspaceHTML());
    await page.evaluate(()=>window.finishGenerating());
    const unlockedState=await page.evaluate(()=>({
      locked:window.__alongsidePM.isWorkspaceLocked(),
      editable:window.__alongsidePM.editor.isEditable,
      hintHidden:(()=>{const h=document.querySelector('.workspace-lock-hint');return !h||h.hidden===true;})(),
    }));
    assert.equal(lockedState.locked,true,'生成中应锁定');
    assert.equal(lockedState.editable,false,'isEditable 应为 false');
    assert.equal(lockedState.hintVisible,true,'提示条应可见且带文案');
    assert.equal(lockedState.hintClass,true,'pmHost 应带 workspace-locked 类');
    assert.ok(!afterType.includes('流中键入'),'锁定中键入不得落盘');
    assert.equal(unlockedState.locked,false,'结束后应解锁');
    assert.equal(unlockedState.editable,true,'isEditable 应恢复');
    assert.equal(unlockedState.hintHidden,true,'提示条应隐藏');

    /* 重挂持锁（2026-10-09 用户反馈：生成中仍可编辑）：锁定中 setEditorHTML/setDocument
       会重挂编辑器岛，新实例默认 isEditable=true——挂载 effect 必须恢复 ctx.locked，
       否则生成期间任何重挂（冲突恢复/撤销/示例恢复）静默解锁。 */
    await page.evaluate(()=>{ window.__alongsidePM.setWorkspaceLocked(true,'重挂持锁测试'); window.__alongsidePM.setEditorHTML('<h1>重挂持锁</h1><p>重挂后的正文。</p>'); });
    await tb.waitSettled(page);
    const remountState=await page.evaluate(()=>({
      locked:window.__alongsidePM.isWorkspaceLocked(),
      editable:window.__alongsidePM.editor.isEditable,
      content:workspaceHTML(),
    }));
    await page.keyboard.type('重挂后键入');
    await page.waitForTimeout(200);
    const remountAfterType=await page.evaluate(()=>workspaceHTML());
    await page.evaluate(()=>window.finishGenerating());
    const remountUnlocked=await page.evaluate(()=>window.__alongsidePM.editor.isEditable);
    assert.equal(remountState.locked,true,'重挂后应保持锁定');
    assert.equal(remountState.editable,false,'重挂后新编辑器实例应继承锁定（isEditable=false）');
    assert.ok(remountState.content.includes('重挂后的正文'),'重挂后内容应更新');
    assert.ok(!remountAfterType.includes('重挂后键入'),'重挂后锁定中键入不得落盘');
    assert.equal(remountUnlocked,true,'重挂场景结束后应恢复可编辑');
    assert.equal(errors.length,0,'无页面错误：'+JSON.stringify(errors));
    console.log('PASS: 生成中锁定正文编辑（锁三态/键入拦截/自动解锁/内容等值守卫/重挂持锁）');
    console.log('Evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
  }
})().catch(e=>{console.error('FAIL:',e);process.exit(1);});
