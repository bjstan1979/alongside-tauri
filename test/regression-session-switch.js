'use strict';
/* 回归（交接单 P2-4）：生成期间收到 alongside:session-switched（outbox 409 路径），
   boot.js 监听器更新 state.session/workspaceGeneration 后调 restoreHistory({replace:true})，
   但其 current() 守卫在 state.generating===true 时否决清空渲染——生成结束后无补偿，
   新会话消息追加在旧线程上直到刷新。
   修复：beginGenerating 记 workspaceGeneration 起点，finishGenerating 时若已换代
   补跑 restoreHistory({replace:true})。
   验证：页面内模拟「开始生成 → 派发 session-switched（真实监听器跑）→ 结束生成」，
   断言 (a) 生成期间线程未被清空重建（守卫仍生效，与旧行为一致）；
   (b) finishGenerating 后线程被清空并渲染新会话历史。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-session-switch-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='session-switch-fixture';
  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    /* 笔记 A：旧会话。稍后服务端把 A 挪到新会话（restore/并发窗口的真实形态）。 */
    await page.evaluate(async()=>{await setEditorHTML('<h1>旧笔记</h1><p>旧正文。</p>');await toolSaveNote(null,true);});
    const noteA=await page.evaluate(()=>({uid:state.noteUid,session:state.session}));
    /* 旧线程里渲染一条 A 的历史，作为「未清空」探针 */
    await page.evaluate(()=>addUserMsg('旧会话探针消息',null,true,{},{}));
    const probeBefore=await page.evaluate(()=>document.querySelector('#bThread').textContent.includes('旧会话探针消息'));
    /* 场景：生成期间 outbox 409 → session-switched → 监听器 notes/get 校验通过
       （库内 A.session 已换）→ workspaceGeneration++ + setSession + replace 守卫否决 */
    const newSession='s-sw-'+Date.now();
    /* 直接改隔离库的 A.session（真实并发窗口形态；隔离实例无生产风险） */
    const {DatabaseSync}=require('node:sqlite');
    const db=new DatabaseSync(path.join(tmp,'alongside.db'),{timeout:10000});
    for(let i=0;i<20;i++){try{db.prepare('UPDATE notes SET session=? WHERE note_uid=?').run(newSession,noteA.uid);break;}catch(e){await new Promise(r=>setTimeout(r,200));}}
    db.close();
    await api('messages',{session:newSession,role:'user',text:'新会话的既有消息',client_id:'msg-cswb1000001',turn_id:'tswb1'});
    /* notes 保存接口（页面 toolSaveNote 同路径）会带 state.session——先改 state.session 再保存不现实；
       直接调用 /api/notes 的保存需要完整字段，改走最小可靠路径：page.evaluate 内 setSession 后保存。 */
    const mid=await page.evaluate(async({newSession})=>{
      beginGenerating();
      const epoch0=state.workspaceGeneration;
      window.dispatchEvent(new CustomEvent('alongside:session-switched',{detail:{session:newSession}}));
      await new Promise(r=>setTimeout(r,400));
      const duringGen={
        generating:state.generating,
        epochBumped:state.workspaceGeneration>epoch0,
        sessionNow:state.session,
        threadStillA:document.querySelector('#bThread').textContent.includes('旧会话探针消息')
      };
      finishGenerating();
      await new Promise(r=>setTimeout(r,500));
      const after={
        generating:state.generating,
        threadCleared:!document.querySelector('#bThread').textContent.includes('旧会话探针消息'),
        threadHasB:document.querySelector('#bThread').textContent.includes('新会话的既有消息')
      };
      return {duringGen,after};
    },{newSession});
    /* 新会话造一条服务端历史（补偿重建后应可见）——放生成前直插 */

    assert.equal(mid.duringGen.generating,true,'生成中');
    assert.equal(mid.duringGen.epochBumped,true,'workspaceGeneration 已推进');
    assert.equal(mid.duringGen.sessionNow,newSession,"state.session 已切换");
    assert.equal(mid.duringGen.threadStillA,true,'生成期间守卫生效：旧线程未被清空（与原行为一致）');
    assert.equal(mid.after.generating,false,'生成已结束');
    assert.equal(mid.after.threadCleared,true,'结束后补偿重建：旧线程已清空');
    assert.equal(mid.after.threadHasB,true,'新会话历史已渲染');
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 会话切换补偿——生成期间被换会话，结束后线程自动重建渲染新会话；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
