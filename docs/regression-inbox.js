'use strict';
// 随手记收件箱回归：捕捉/清单/归档 API 与用户隔离 + 资料面板新 tab 的 UI 冒烟。
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const net = require('node:net');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
(async () => {
  const root = path.resolve(__dirname, '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-inbox-'));
  for(const f of ['alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js','alongside-voice.js',
'alongside-skill-worker.js','alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js','alongside-bookshelves.js','alongside-bridge.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-md.js','alongside-pm.js','alongside-pm.css','bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port = await new Promise(r => { const s = net.createServer(); s.listen(0,'127.0.0.1',()=>{ const p=s.address().port; s.close(()=>r(p)); }); });
  const base = 'http://127.0.0.1:'+port, token = 'inbox-isolated-owner';
  const child = spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:''},stdio:['ignore','pipe','pipe']});
  const log = fs.createWriteStream(path.join(tmp,'bridge.log')); child.stdout.pipe(log); child.stderr.pipe(log);
  const api = async(route,data,auth=token)=>fetch(base+route,{method:data===undefined?'GET':'POST',headers:auth?{'X-Alongside-Token':auth,'Content-Type':'application/json'}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  let browser;
  try{
    await new Promise((resolve,reject)=>{const end=Date.now()+15000;const t=setInterval(async()=>{try{if((await fetch(base+'/api/inbox',{headers:{'X-Alongside-Token':token}})).status===200){clearInterval(t);resolve();}}catch{}if(Date.now()>end){clearInterval(t);reject(new Error('fixture timeout'));}},50);});
    assert.equal((await api('/api/inbox',undefined,'')).status,401,'无令牌必须 401');
    const cap=async(text,auth)=>(await api('/api/inbox',{text},auth)).json();
    const a1=await cap('想到：宝玉出门要带手炉');
    assert.ok(a1.id>0);
    await cap('第二个念头');
    assert.equal((await api('/api/inbox',{text:''})).status,400,'空内容拒绝');
    assert.equal((await api('/api/inbox',{text:'x'.repeat(2001)})).status,400,'超长拒绝');
    let list=(await (await api('/api/inbox')).json()).items;
    assert.equal(list.length,2);
    assert.ok(list[0].text.includes('第二个念头'),'新条目在前');
    const other=(await (await api('/api/users',{name:'inbox_reader'})).json()).token;
    assert.equal(((await (await api('/api/inbox',undefined,other)).json()).items).length,0,'他人不可见');
    assert.equal((await api('/api/inbox/archive',{id:a1.id},other)).status,404,'他人不可归档');
    assert.deepEqual(await(await api('/api/inbox/archive',{id:a1.id})).json(),{ok:true});
    assert.equal((await api('/api/inbox/archive',{id:a1.id})).status,404,'重复归档 404');
    list=(await (await api('/api/inbox')).json()).items;
    assert.equal(list.length,1);
    const archived=(await (await api('/api/inbox?status=archived')).json()).items;
    assert.equal(archived.length,1,'归档清单可查');
    console.log('PASS: capture/list/archive API with per-user isolation');
    browser = await chromium.launch({ executablePath:'/usr/bin/google-chrome', headless:true });
    const page = await browser.newPage({ viewport:{width:1440,height:960}, reducedMotion:'reduce' });
    const errors = []; page.on('pageerror', e=>errors.push(e.message));
    await require('./_tb')(page, token);
    await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    await page.goto(base+'/alongside-notes.html',{waitUntil:'commit'});
    await require('./_tb').waitSettled(page);
    assert.ok(await page.evaluate(()=>!!TOOL_REGISTRY.read_inbox),'read_inbox 工具应已注册');
    await page.locator('#materialsReopen').click();
    await page.locator('#inboxTab').click();
    await page.waitForFunction(()=>!document.querySelector('#inboxListView').hidden);
    await page.locator('#inboxBody .inbox-input').fill('面板里随手记的一条');
    await page.locator('#inboxBody .inbox-send').click();
    await page.waitForFunction(()=>document.querySelector('#inboxBody')?.textContent.includes('面板里随手记的一条'),null,{polling:100,timeout:8000});
    while(await page.locator('#inboxBody .inbox-item').count()){   // 逐条归档至清空
      await page.locator('#inboxBody .inbox-item button').last().click();
      await page.waitForFunction(n=>document.querySelectorAll('#inboxBody .inbox-item').length<n,await page.locator('#inboxBody .inbox-item').count(),{polling:100,timeout:8000});
    }
    await page.waitForFunction(()=>document.querySelector('#inboxBody')?.textContent.includes('收件箱是空的'),null,{polling:100,timeout:10000});
    assert.deepEqual(errors,[],'页面无脚本报错');
    console.log('PASS: inbox tab capture and archive from the materials panel');
    await page.screenshot({ path: path.join(tmp,'inbox.png') });
  }finally{
    try{ if(browser) await browser.close(); }catch{}
    try{ child.kill('SIGKILL'); }catch{}
  }
  console.log('ALL PASS');
})().catch(e=>{ console.error('FAIL', e); process.exit(1); });
