'use strict';
/* 资料库拖拽入库回归（2026-10-06，弃用 browser-companion 后的替代入库路径）：
   往 #materialsListView 派发带 File 的 drop，验证 md 入库、不支持的文件被跳过、
   chrome-extension:// Origin 不再被 CORS 放行。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright');
const tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<180;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('drag fixture condition timed out');}
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-refdrag-'));
  for(const f of require('./_server-files.js').ALL)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  fs.copyFileSync(path.join(__dirname,'references-google-fixture.cjs'),path.join(tmp,'google-fixture.cjs'));
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='refdrag-isolated-token';
  const child=spawn(process.execPath,['--require',path.join(tmp,'google-fixture.cjs'),path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  let browser,pass=0,fail=0;
  const check=(name,ok,detail='')=>{if(ok){pass++;console.log('  ✓ '+name);}else{fail++;console.error('  ✗ '+name+(detail?' —— '+detail:''));}};
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  try{
    await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));
    const login=await api('antigravity/login',{}),st=new URL(login.data.url).searchParams.get('state');
    assert.equal((await api('antigravity/complete',{callback:'http://localhost:51121/oauth-callback?state='+st+'&code=refdrag-code'})).status,200);
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1520,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({provider:'antigravity',model:'gemini-3.8-flash'}));});
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<h1>拖拽入库</h1><p>正文占位。</p>'));
    await page.evaluate(()=>toolSaveNote(null,true));const uid=await page.evaluate(()=>state.noteUid);
    await page.locator('#referencesBtn').click();
    await page.waitForFunction(()=>!document.querySelector('#materialsListView').hidden);

    /* 1) 拖一个 WebLink 风格的 md + 一个不支持的 .exe：md 入库、exe 被跳过并提示 */
    const drop=await page.evaluate(()=>{
      const md=new File(['# WebLink 网页标题\n\n正文第一段，足够长可以被读出。\n\n## 小节\n- 要点一\n- 要点二'],'WeLink 网页.md',{type:'text/markdown'});
      const exe=new File([new Uint8Array([77,90])],'装不上.exe',{type:'application/octet-stream'});
      const dt=new DataTransfer();dt.items.add(md);dt.items.add(exe);
      const view=document.querySelector('#materialsListView');
      view.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt}));
      const armed=view.classList.contains('reference-drag');
      view.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
      /* drop 处理器同步渲染「已跳过」toast——dispatch 返回后立即可读 */
      const toastText=document.querySelector('#toast')?.textContent||'';
      view.dispatchEvent(new DragEvent('dragleave',{bubbles:true,cancelable:true}));
      return {armed,toastText};
    });
    check('拖入时面板出现虚线提示态',drop.armed===true);
    await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'),null,{timeout:20000});
    const refs=(await api('references?note_uid='+uid)).data.references;
    check('md 拖拽入库（WebLink 工作流）',refs.length===1&&refs[0].kind==='md'&&/WebLink/.test(refs[0].title),JSON.stringify(refs.map(r=>({k:r.kind,t:r.title}))));
    check('不支持的文件被跳过（不整批中止）',refs.length===1,'count='+refs.length);
    check('跳过文件有提示',drop.toastText.includes('已跳过')&&drop.toastText.includes('装不上.exe'),drop.toastText.slice(0,80));

    /* 2) 弃用验证：chrome-extension:// Origin 的 API 请求必须 403（不再 CORS 放行） */
    const extStatus=(await fetch(base+'/api/references?note_uid='+uid,{headers:{'X-Alongside-Token':token,Origin:'chrome-extension://abcdefghijklmnopabcdefghijklmnop'}})).status;
    check('chrome-extension:// Origin 不再放行',extStatus===403,'status='+extStatus);
    check('无页面错误',errors.length===0,errors.join(' | '));
  }catch(e){fail++;console.error('FATAL',e);}
  finally{try{await browser?.close();}catch{} try{child.kill('SIGKILL');}catch{} try{fs.rmSync(tmp,{recursive:true,force:true});}catch{}}
  console.log(`结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail?1:0);
})();
