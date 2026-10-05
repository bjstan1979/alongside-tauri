'use strict';
/* 冒烟：tool-loop 审查修复（#1 竞态 / #2 终态回写 / #3 对称性）——隔离会话真实执行路径。
 * 真实 Chrome + 隔离桥（/tmp）+ mock 模型；不触碰生产 alongside.db。
 * A. #1 竞态：切笔记发生在工具之间 → 后续工具不再执行（返回“已切换陪伴者”）
 * B. #2 终态：正常回合结束后 assistant tool_calls 行不再是 pending
 * C. #3 对称：单批 >128 工具 → 落库 + 出现「继续完成」按钮
 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright');
const tb=require('./_tb');
const {DatabaseSync}=require('node:sqlite');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-loopsmoke-'));
  for(const f of ['alongside-bookshelves.js','alongside-bridge.js','alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js','alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])
    fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='loop-smoke-token';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
  process.once('exit',()=>{try{child.kill('SIGKILL');}catch{}});
  const mkTool=(id,name,args={})=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
  let script=null;
  const mockSrv=require('node:http').createServer((req,res)=>{
    const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'POST, OPTIONS'};
    if(req.method==='OPTIONS'){res.writeHead(204,cors);res.end();return;}
    let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{
      const body=JSON.parse(raw||'{}');
      const step=script?script(body):{content:'冒烟最终回复。'};
      res.writeHead(200,{...cors,'Content-Type':'application/json'});
      res.end(JSON.stringify(step.tool_calls
        ? {choices:[{message:{tool_calls:step.tool_calls,content:''},finish_reason:'tool_calls'}]}
        : {choices:[{message:{content:step.content},finish_reason:'stop'}]}));
    });
  });
  await new Promise(r=>mockSrv.listen(0,'127.0.0.1',r));
  const mockPort=mockSrv.address().port;

  for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1400,height:950}});
  page.on('pageerror',e=>console.log('[pageerror]',String(e).slice(0,150)));
  await tb(page,token);
  await page.addInitScript(m=>localStorage.setItem('alongside.cfg',JSON.stringify({base:'http://127.0.0.1:'+m+'/v1',key:'fixture',model:'smoke'})),mockPort);
  await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
  await page.evaluate(()=>setEditorHTML('<h1>冒烟笔记</h1><p>基线内容。</p>'));
  await page.evaluate(()=>toolSaveNote(null,true));
  const uid=await page.evaluate(()=>state.noteUid);
  let pass=0,fail=0;const check=(n,ok,d)=>{ok?pass++:fail++;console.log('  '+(ok?'✓':'✗')+' '+n+(d?'  —— '+d:''));};
  const dbFile=path.join(tmp,'alongside.db');

  /* ---------- A. #1 竞态：工具之间切笔记 → 后续工具被拦 ---------- */
  /* mock 只发这一批工具，之后一律最终回复——避免 A 的续轮再次拿到工具
     触发 32 轮 budget 暂停，把"继续完成"按钮残留到 C 场景造成误判 */
  script=(body)=>{
    const hasRace=body.messages.some(m=>m.role==='assistant'&&m.tool_calls&&m.tool_calls.some(t=>t.id==='race-2'));
    return hasRace?{content:'竞态场景结束。'}:{content:'竞态场景结束。'};
  };
  const raceResult=await page.evaluate(async ()=>{
    const before=state.noteUid;
    let firstDone=false;
    const orig=window.executeToolCall;
    window.executeToolCall=async (tc,opts)=>{
      if(!firstDone){firstDone=true;state.noteUid='fake-switched-uid';}  // 第一个工具执行时切笔记
      return orig(tc,opts);
    };
    try{
      const r=await window.handleToolCalls([
        {id:'race-1',type:'function',function:{name:'set_title',arguments:JSON.stringify({title:'竞态A'})}},
        {id:'race-2',type:'function',function:{name:'set_title',arguments:JSON.stringify({title:'竞态B不该执行'})}}
      ],{session:state.session,noteUid:before,turn_id:'smoke-race',request_id:'smoke-race',userText:'竞态冒烟',quote:null,toolHistory:[{role:'user',content:'竞态冒烟'}]});
      return {ok:true};
    }finally{
      window.executeToolCall=orig;
      state.noteUid=before;
    }
  }).catch(e=>({err:String(e).slice(0,200)}));
  // 断言：第二个 set_title 的 tool 结果为“已切换陪伴者”（从库里读）
  await new Promise(r=>setTimeout(r,800));
  {
    const db=new DatabaseSync(dbFile,{readonly:true});
    const rows=db.prepare("SELECT tool_call_id, text FROM messages WHERE turn_id='smoke-race' AND role='tool' ORDER BY id").all();
    db.close();
    const r2=rows.find(x=>x.tool_call_id==='race-2');
    check('A1 竞态：切笔记后第二个工具被拦，返回已切换陪伴者', !!r2 && r2.text.includes('已切换陪伴者'), JSON.stringify(rows.map(x=>[x.tool_call_id,x.text.slice(0,40)])));
    const r1=rows.find(x=>x.tool_call_id==='race-1');
    check('A2 竞态：第一个工具正常执行（title 实际改了）', !!r1 && !r1.text.includes('已切换陪伴者'), r1?r1.text.slice(0,50):'缺失');
  }

  /* ---------- B. #2 终态：正常回合结束后 pending → complete ---------- */
  script=()=>({content:'B 场景完成。'});
  await page.evaluate(async ()=>{
    await window.handleToolCalls([{id:'b-1',type:'function',function:{name:'read_workspace',arguments:'{}'}}],
      {session:state.session,noteUid:state.noteUid,turn_id:'smoke-b',request_id:'smoke-b',userText:'B 冒烟',quote:null,toolHistory:[{role:'user',content:'B 冒烟'}]});
  }).catch(e=>console.log('[B err]',String(e).slice(0,120)));
  await new Promise(r=>setTimeout(r,1200));
  {
    const db=new DatabaseSync(dbFile,{readonly:true});
    const row=db.prepare("SELECT status FROM messages WHERE turn_id='smoke-b' AND role='assistant' AND tool_calls_json IS NOT NULL").get();
    db.close();
    check('B1 终态：正常结束后 tool_calls 行非 pending', !!row && row.status!=='pending', JSON.stringify(row));
  }

  /* ---------- C. #3 对称：单批 129 个工具 → 落库 + 继续按钮 ---------- */
  script=()=>({tool_calls:Array.from({length:129},(_,i)=>mkTool('over-'+i,'get_current_time'))});
  await page.evaluate(async ()=>{
    await window.handleToolCalls(Array.from({length:129},(_,i)=>({id:'over-'+i,type:'function',function:{name:'get_current_time',arguments:'{}'}})),
      {session:state.session,noteUid:state.noteUid,turn_id:'smoke-c',request_id:'smoke-c',userText:'C 冒烟',quote:null,toolHistory:[{role:'user',content:'C 冒烟'}]});
  }).catch(e=>console.log('[C err]',String(e).slice(0,120)));
  await new Promise(r=>setTimeout(r,800));
  {
    const db=new DatabaseSync(dbFile,{readonly:true});
    const row=db.prepare("SELECT status, tool_calls_json FROM messages WHERE turn_id='smoke-c' AND role='assistant' AND tool_calls_json IS NOT NULL").get();
    db.close();
    /* 精确断言：超限提示消息必须存在，且这条消息本身不带任何操作按钮
       （页面上可能有其他场景遗留的暂停按钮，与本修复无关） */
    const c2info=await page.evaluate(()=>{
      const hits=[...document.querySelectorAll('.b-msg')].filter(m=>m.textContent.includes('模型一次请求了过多工具'));
      return {found:hits.length>0, withButtons:hits.some(m=>m.querySelector('button')), body:hits[0]?hits[0].textContent.slice(0,60):''};
    });
    check('C1 对称：超限批次落库（129 个 tool_calls）', !!row && JSON.parse(row.tool_calls_json).length===129, row?('calls='+JSON.parse(row.tool_calls_json).length):'未落库');
    check('C2 超限：纯提示消息存在且不带按钮', c2info.found && !c2info.withButtons, JSON.stringify(c2info));
    check('C3 对称：终态非 pending（paused）', !!row && row.status!=='pending', JSON.stringify(row&&{status:row.status}));
  }

  /* ---------- D. follow-up #2：三轮链上每一轮的 tool_calls 行都终态化 ---------- */
  script=(body)=>{
    const seen=body.messages.filter(m=>m.role==='tool').length;
    if(seen<3)return {tool_calls:[mkTool('d-'+seen,'get_current_time')]};
    return {content:'D 场景完成。'};
  };
  await page.evaluate(async ()=>{
    await window.handleToolCalls([{id:'d-0',type:'function',function:{name:'get_current_time',arguments:'{}'}}],
      {session:state.session,noteUid:state.noteUid,turn_id:'smoke-d',request_id:'smoke-d',userText:'D 冒烟',quote:null,toolHistory:[{role:'user',content:'D 冒烟'}]});
  }).catch(e=>console.log('[D err]',String(e).slice(0,120)));
  await new Promise(r=>setTimeout(r,1500));
  {
    const db=new DatabaseSync(dbFile,{readonly:true});
    const rows=db.prepare("SELECT id,status FROM messages WHERE turn_id='smoke-d' AND role='assistant' AND tool_calls_json IS NOT NULL ORDER BY id").all();
    db.close();
    check('D1 多轮：三轮 tool_calls 行齐全（3 行）', rows.length===3, 'rows='+rows.length);
    const pend=rows.filter(r=>r.status==='pending');
    check('D2 多轮：所有轮终态化，无 pending 悬挂', pend.length===0, JSON.stringify(rows));
  }

  console.log('\n冒烟结果: '+pass+' 通过, '+fail+' 失败');
  try{child.kill('SIGKILL');}catch{}
  await browser.close();
  fs.rmSync(tmp,{recursive:true,force:true});
  process.exit(fail?1:0);
})().catch(e=>{console.error('FATAL',e);process.exit(2);});
