'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),assert=require('node:assert/strict'),{spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const harness=require('./_harness');
(async()=>{
 /* 两阶段夹具：便携 CLI 目录必须在桥接启动前就位（桥接启动时扫描清单）。
   ALONGSIDE_DATA_DIR 指到夹具内 data/ 子目录，与旧手写语义一致。 */
 const dir=harness.fixtureDir({ kind:'full', prefix:'alongside-auth-ui-' });
 const portable=path.join(dir,'portable'),token='auth-ui-fixture',secret='synthetic-zhihu-ui-secret',master='synthetic-master-ui-password';
 for(const name of ['zhihu','rdt'])fs.mkdirSync(path.join(portable,'cli',name),{recursive:true});
 const z=path.join(portable,'cli','zhihu');fs.writeFileSync(path.join(z,'alongside-tool.json'),JSON.stringify({version:1,name:'Fixture Zhihu',runtime:'node',entry:'cli.cjs',args:[],auth:'zhihu'}));
 fs.writeFileSync(path.join(z,'cli.cjs'),`if(process.argv.includes('--verify'))console.log(JSON.stringify({ok:true,verification:process.env.ZHIHU_ACCESS_SECRET==='${secret}'?'valid':'invalid'}));else console.log(process.env.ZHIHU_ACCESS_SECRET);`);
 const rdt=path.join(portable,'cli','rdt');fs.writeFileSync(path.join(rdt,'alongside-tool.json'),JSON.stringify({version:1,name:'Fixture Reddit',runtime:'python',entry:'cli.py',args:[],auth:'rdt'}));
 fs.mkdirSync(path.join(rdt,'rdt_cli'));fs.writeFileSync(path.join(rdt,'rdt_cli','__init__.py'),'');fs.writeFileSync(path.join(rdt,'rdt_cli','auth.py'),'class Credential:\n @classmethod\n def from_dict(cls, value): return value\n');
 fs.writeFileSync(path.join(rdt,'cli.py'),"import json\nfrom rdt_cli import auth\nprint(json.dumps({'authenticated':auth.get_credential()['cookies']['reddit_session']=='synthetic-reddit-cookie'}))\n");
 const bridge=await harness.startBridge({ cwd:dir, token, stdio:'ignore', env:{PORTABLE_EXECUTABLE_DIR:portable,ALONGSIDE_DATA_DIR:path.join(dir,'data')} });
 const base=bridge.base, child=bridge.child;let browser;
 const api=async(p,b)=>{const r=await fetch(base+'/api/skills'+p,{method:b?'POST':'GET',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return {status:r.status,...await r.json()};};
 try{
 browser=await harness.launchBrowser();const page=await browser.newPage({viewport:{width:1280,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await tb(page,token);await page.goto(base);await tb.waitSettled(page);await page.evaluate(()=>toolSaveNote(null,true));const uid=await page.evaluate(()=>state.noteUid);
 const discovered=await api('/commands?note_uid='+uid);assert.equal(discovered.status,200);for(const name of ['Fixture Zhihu','Fixture Reddit'])assert.ok(discovered.templates.some(t=>t.name===name),'fixture manifest must be discovered: '+name);
 await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-commands')));
 // Discovered/configured tools are intentionally collapsed: exercise their visible summaries.
 await page.locator('#commandsBody summary').filter({hasText:/^发现的本机工具（/}).click();
 const expandConfigured=async()=>{const summary=page.locator('#commandsBody details:not([open]) > summary').filter({hasText:/^已配置命令（/});if(await summary.count())await summary.click();};
 /* 凭据库表单在独立的「工具凭据库」折叠区里（与「已配置命令」分开），需各自展开。 */
 const expandVault=async()=>{const summary=page.locator('#commandsBody details:not([open]) > summary').filter({hasText:/^工具凭据库/});if(await summary.count())await summary.click();};
 await page.getByRole('button',{name:'添加 Fixture Zhihu · 便携目录',exact:true}).click();await page.getByRole('button',{name:'添加 Fixture Reddit · 便携目录',exact:true}).click();await page.locator('#commandSave').click();await page.waitForFunction(()=>document.querySelectorAll('.command-card').length===2&&!document.querySelector('#commandSave').disabled);
 await expandConfigured();await expandVault();
 await page.getByLabel('工具凭据库主密码',{exact:true}).fill(master);await page.getByLabel('再次输入工具凭据库主密码',{exact:true}).fill(master);await page.getByRole('button',{name:'创建凭据库',exact:true}).click();await page.getByText('凭据库已解锁；闲置 15 分钟自动锁定。',{exact:true}).waitFor();
 const card=page.locator('.command-card').first();await page.getByLabel('知乎 Access Secret').fill('invalid');await card.getByRole('button',{name:'验证并保存',exact:true}).click();await card.getByText('认证未通过，原凭据已保留。',{exact:true}).waitFor();
 await page.getByLabel('知乎 Access Secret').fill(secret);await card.getByRole('button',{name:'验证并保存',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#commandsBody').textContent.includes('凭据已保存；上次验证'));await expandConfigured();await card.getByText(/凭据已保存；上次验证/).waitFor();assert.equal(await page.getByLabel('知乎 Access Secret').inputValue(),'');
 const config=await api('/commands?note_uid='+uid),tool=config.config.tools[0];assert.ok(!JSON.stringify(config).includes(secret));
 const pending=await api('/commands/run',{note_uid:uid,tool_id:tool.id,args:['query']});await api('/approve',{note_uid:uid,id:pending.id});const done=await api('/run?note_uid='+uid+'&id='+pending.id+'&wait_ms=10000');assert.equal(done.stdout.trim(),'[凭据已隐藏]');
 await page.getByLabel('导入 Reddit 凭据文件').setInputFiles({name:'credential.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({cookies:{reddit_session:'synthetic-reddit-cookie'}}))});await page.locator('.command-card').nth(1).getByRole('button',{name:'验证并保存',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.command-card')[1]?.textContent.includes('凭据已保存；上次验证'));await expandConfigured();await page.locator('.command-card').nth(1).getByText(/凭据已保存；上次验证/).waitFor();
 await page.evaluate(()=>document.body.dataset.theme='night');await page.setViewportSize({width:390,height:844});await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});await page.screenshot({path:path.join(dir,'auth-night-mobile.png'),fullPage:true});
 assert.ok(!await page.evaluate(s=>JSON.stringify(localStorage).includes(s),secret));assert.ok(!await page.evaluate(s=>JSON.stringify(localStorage).includes(s),master));
 /* 上一步已切到 390px 移动视口（截图用）：材料的折叠区在窄屏不可见，先回桌面宽度。 */
 await page.setViewportSize({width:1280,height:1000});
 await expandVault();
 await page.getByRole('button',{name:'锁定凭据库',exact:true}).click();await page.getByText('凭据库已锁定，请输入主密码。',{exact:true}).waitFor();assert.equal(await page.getByLabel('知乎 Access Secret').isDisabled(),true);
 await expandVault();await page.getByLabel('工具凭据库主密码',{exact:true}).fill(master);await page.getByRole('button',{name:'解锁凭据库',exact:true}).click();await page.getByText('凭据库已解锁；闲置 15 分钟自动锁定。',{exact:true}).waitFor();
 await page.locator('.command-card').first().getByRole('button',{name:'退出登录',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.command-card')?.textContent.includes('尚未配置凭据。'));await expandConfigured();await page.locator('.command-card').first().getByText('尚未配置凭据。',{exact:true}).waitFor();
 await expandVault();   /* 退出登录会重新渲染命令库，折叠区回到收起态 */
 await page.getByRole('button',{name:'忘记主密码 / 重置凭据库',exact:true}).click();
 await page.getByRole('button',{name:'删除工具凭据',exact:true}).click();
 /* 重置后命令库整体重渲染，凭据库折叠区收起，需要重新展开才能看到「创建凭据库」 */
 await page.waitForFunction(()=>document.querySelector('#commandsBody')?.textContent.includes('设置主密码'));
 await expandVault();
 await page.getByRole('button',{name:'创建凭据库',exact:true}).waitFor();
 assert.deepEqual(errors,[]);console.log('PASS auth UI: manifest discovery, master password, invalid/valid verification, Cookie file import, output redaction, lock/unlock, logout, reset, night mobile; '+dir);
 }finally{await browser?.close();if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
