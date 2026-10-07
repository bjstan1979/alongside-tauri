'use strict';
/* apiFetch 中止语义回归：上游 signal 在流式响应 body 阶段仍然生效。
   背景：765f5ab 在 headers 到达后移除了上游 signal 的 abort 联动（防监听器积压），
   导致流式响应期间“停止生成”不再断开浏览器连接、服务端上游 SSE 不中止，
   用户只能等 60s 空闲超时；regression-antigravity 的 stop-test 因此间歇超时。
   修复：AbortSignal.any 合成 header-timeout 与上游 signal，全程有效、无手动监听器。 */
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');

test('apiFetch keeps upstream abort live through streaming body (real page)',async()=>{
  // 用真实 host bundle 在无头页里验证：SSE fetch 收到首块后 abort 上游 signal，
  // reader.read() 必须在短窗内 reject，且服务端感知断开（fixture-aborted 立即写盘）。
  const root=path.resolve(__dirname,'..');
  assert.ok(fs.existsSync(path.join(root,'alongside-host.js')),'host bundle missing');
  const {chromium}=require('playwright');
  const {spawn}=require('node:child_process'),net=require('node:net');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'apifetch-abort-'));
  for(const f of require('../docs/_server-files.js').ALL)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  fs.copyFileSync(path.join(root,'docs/antigravity-fixture.cjs'),path.join(tmp,'fixture.cjs'));
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const token='apifetch-abort';
  const child=spawn(process.execPath,['--require',path.join(tmp,'fixture.cjs'),path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  const base='http://127.0.0.1:'+port;
  try{
    for(let i=0;i<100;i++){ if(await fetch(base+'/alongside-notes.html').then(r=>r.ok).catch(()=>false)) break; await new Promise(r=>setTimeout(r,100)); }
    const tb=require('../docs/_tb.js');
    const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
    const page=await browser.newPage();
    try{
      await tb(page,token);
      await page.goto(base+'/alongside-notes.html',{waitUntil:'commit'});
      await new Promise(r=>setTimeout(r,1500));
      // 页面 UI 登录(与 regression-antigravity 相同链路;fixture 账号)
      await page.locator('#settingsBtn').click();
      await page.locator('[data-settings-view="model"]').click();
      await page.locator('#cfgProvider').waitFor({state:'visible'});
      await page.locator('#cfgProvider').selectOption('antigravity');
      await page.locator('#agLogin').click();
      await page.waitForFunction(()=>document.querySelector('#agAuthLink')?.hasAttribute('href'),null,{timeout:15000});
      const link=new URL(await page.locator('#agAuthLink').getAttribute('href'));
      await page.locator('#agCallback').fill('http://localhost:51121/oauth-callback?state='+link.searchParams.get('state')+'&code=fixture-code');
      await page.locator('#agComplete').click();
      await page.waitForFunction(()=>document.querySelector('#agModel')?.options?.length===2,null,{timeout:15000});
      await page.locator('#agModel').selectOption('gemini-test');
      await page.locator('#cfgSave').click();
      await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled,null,{timeout:15000});
      const result=await page.evaluate(async()=>{
        // 模拟 host 的 callRealAPI 形态：apiFetch(上游 signal) → SSE 首块 → abort 上游 signal
        const upstream=new AbortController();
        const res=await apiFetch('/api/antigravity/chat/completions',{method:'POST',signal:upstream.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({model:'gemini-test',messages:[{role:'user',content:'stop-test'}],stream:true})});
        const reader=res.body.getReader();
        await reader.read(); // 首块到达（headers 已结算——旧实现在此之后不再响应 abort）
        const t0=Date.now();
        setTimeout(()=>upstream.abort(new Error('user-stop')),150);
        try{ await reader.read(); return {aborted:false}; }
        catch(e){ return {aborted:true, ms:Date.now()-t0}; }
      });
      assert.ok(result.aborted,'reader.read() must reject after upstream abort (streaming body)');
      assert.ok(result.ms<5000,`abort must be prompt, took ${result.ms}ms`);
      // 服务端必须感知断开并中止上游（fixture stop 分支写 fixture-aborted）
      let wrote=false;
      for(let i=0;i<20&&!wrote;i++){ await new Promise(r=>setTimeout(r,250)); wrote=fs.existsSync(path.join(tmp,'fixture-aborted')); }
      assert.ok(wrote,'bridge must observe disconnect and abort upstream request');
    }finally{ await browser.close(); }
  }finally{
    if(child.exitCode===null&&child.signalCode===null){const {once}=require('node:events');const exited=once(child,'exit');child.kill('SIGTERM');await exited;}
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});
