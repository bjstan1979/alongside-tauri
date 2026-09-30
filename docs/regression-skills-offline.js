'use strict';
/* 回归：技能库运行环境失联不再锁死切换入口。
   场景：Windows 上技能运行环境设为 WSL 后 WSL 被停用。旧版 GET /api/skills 直接触发
   environment('wsl') 异常 → 409，前端 catch 里只渲染错误文本、不渲染运行环境下拉，
   用户无法切回本机。期望：服务端降级为 200 + environment_error + runtimes 列表；
   前端渲染错误同时保留下拉，切到 native 即重新载入技能列表。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-skills-offline-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='skills-offline-fixture';
  let child,browser,page;const errors=[];
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.route('**/model/chat/completions',route=>route.fulfill({json:{choices:[{message:{role:'assistant',content:'好。'},finish_reason:'stop'}]}}));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    /* 模拟 WSL 失联：首次请求（未带 runtime 或 runtime=wsl）降级响应；runtime=native 恢复正常列表 */
    let asked=[];
    await page.route('**/api/skills?*',async route=>{
      const rt=new URL(route.request().url()).searchParams.get('runtime');asked.push(rt);
      if(rt==='native')return route.fulfill({json:{config:{runtime:'native',enabled:[]},skills:[{id:'demo',name:'演示技能',description:'本机技能示例',builtin:true}],runtime:'native',platform:'win32',skill_root:'C:\\skills',skill_roots:['C:\\skills'],portable_cli:'',workspace:'',runtimes:['native','wsl'],notice:'命令以当前系统用户权限运行。'}});
      return route.fulfill({json:{config:{runtime:'wsl',enabled:[]},skills:[],runtime:'wsl',platform:'win32',skill_root:'',skill_roots:[],portable_cli:'',workspace:'',runtimes:['native','wsl'],environment_error:'WSL 未运行或不可用（模拟失联）。',notice:'命令以当前系统用户权限运行。'}});
    });
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));await page.locator('#skillsTab').click();
    await page.waitForSelector('#skillRuntime');
    assert.match(await page.locator('#skillsBody').innerText(),/WSL 未运行或不可用/,'应显示环境错误而非把面板锁死');
    assert.deepEqual(await page.locator('#skillRuntime option').allTextContents(),['本机','WSL（Linux 技能）'],'失联时仍应提供运行环境切换（含本机）');
    await page.locator('#skillRuntime').selectOption('native');
    await page.waitForFunction(()=>!document.querySelector('#skillsBody').innerText.includes('WSL 未运行或不可用'));
    assert.match(await page.locator('#skillsBody').innerText(),/演示技能/,'切回本机后技能列表应重新载入');
    assert.ok(asked.includes('native'),'切换应带 runtime=native 重新请求');
    assert.deepEqual(errors,[], '页面无脚本错误');
    console.log('PASS: 技能库环境失联降级——错误可见、运行环境下拉仍在、可切回本机并载入列表；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.message);process.exit(1);});
