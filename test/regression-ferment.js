'use strict';
// Isolated bridge database and real Chrome. Synthetic outcomes; no model calls.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-ferment-ui-'));
  for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(js|css|html)$/.test(f)).concat(['vendor','bn-assets']))fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const token='ferment-test-only',base='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:''},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  let browser,db;const errors=[];
  try{
    for(let i=0;i<200;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,50));}
    browser=await tb.launchBrowser();
    const page=await browser.newPage({viewport:{width:1200,height:950}});page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());await page.goto(base);await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<p>发酵界面测试</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid);
    db=new DatabaseSync(path.join(tmp,'alongside.db'));db.exec('PRAGMA busy_timeout=5000');
    const {user}=db.prepare('SELECT user FROM notes WHERE note_uid=?').get(uid);
    const at=Date.now();
    db.prepare('INSERT INTO note_ferment_config(user,note_uid,enabled,last_cycle_at,cycles_count) VALUES(?,?,1,?,1)').run(user,uid,at);
    await page.locator('#referencesBtn').click();await page.locator('#tasksTab').click();
    const section=page.locator('details').filter({has:page.locator('summary').filter({hasText:'后台发酵（离线认知循环）'})}).first();
    await section.locator('summary').first().click();
    await section.getByText('上次结果：已运行，结果原因未记录（旧版本记录）',{exact:true}).waitFor();
    for(const [outcome,label] of [['attribution_rejected','归属核对未通过'],['session_changed','会话已变化'],['generated','生成了联想'],['no_association','暂无联想'],['quote_rejected','引用校验未通过'],['invalid_output','模型返回格式不完整'],['failed','本次未能完成']]){
      db.prepare('INSERT INTO note_ferment_runs(user,note_uid,started_at,finished_at,outcome) VALUES(?,?,?,?,?)').run(user,uid,at,at,outcome);
      await section.getByRole('button',{name:'刷新状态',exact:true}).click();
      await section.locator('p').filter({hasText:'上次结果：'}).filter({hasText:label}).waitFor();
    }
    assert.match(await section.innerText(),/等待连接 Google/);
    await section.getByText('运行记录（最近 20 次）',{exact:true}).click();
    assert.equal(await section.locator('details p').count(),7);
    for(const [i,role,label]of [[1,'human','人类消息（转述不等于认同）'],[2,'agent','agent 的表达（不代表用户认同）'],[3,'unknown','笔记正文，作者不明'],[4,'','旧记录，作者未核实']]){
      db.prepare('INSERT INTO note_ferment(id,user,note_uid,created_at,title,body,old_quote,source_role) VALUES(?,?,?,?,?,?,?,?)').run('attribution-'+i,user,uid,at,'来源示例'+i,'一次联想','原文引用'+i,role);
      await section.getByRole('button',{name:'刷新状态',exact:true}).click();
      await section.getByText('原文来源：'+label+'\n原文引用'+i,{exact:true}).waitFor();
      const card=section.locator('section.task-item').filter({hasText:'来源示例'+i});
      await card.locator('h3').waitFor({state:'visible'});
      assert.match(await card.locator('h3').innerText(),new RegExp('来源示例'+i));
      await card.getByText('一次联想',{exact:true}).waitFor({state:'visible'});
      await card.getByRole('button',{name:'沉淀到记忆',exact:true}).waitFor({state:'visible'});
      assert.ok(await card.evaluate(e=>e.getBoundingClientRect().height>80),'发酵联想卡片不可压成边框线');
    }
    const beforeMemory=db.prepare('SELECT m.content FROM notes n LEFT JOIN bookshelf_memories m ON m.user=n.user AND m.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?').get(user,uid)?.content||'';
    assert.equal(beforeMemory,'');
    await section.locator('.task-item').filter({hasText:'来源示例1'}).getByRole('button',{name:'沉淀到记忆'}).click();
    await page.locator('#settings.open #settingsMemory.open #memoryEditor').waitFor();
    await page.waitForFunction(()=>{const el=document.querySelector('#memoryEditor');return el && !el.disabled && el.value.length>0;},null,{timeout:15000});   // 异步填充完毕（直取空值竞态）；options 必须走第三参，否则超时声明失效
    const draft=await page.locator('#memoryEditor').inputValue();
    assert.match(draft,/\[发酵联想\]/);assert.match(draft,/来源示例1——一次联想/);assert.match(draft,/ferment_id=attribution-1/);assert.match(draft,/这是陪伴者推断；用户确认保留，不等于用户事实。/);
    await page.locator('#memorySave').click();
    await page.waitForFunction(()=>document.querySelector('#memoryStatus').textContent==='已保存');
    const savedMemory=db.prepare('SELECT m.content FROM notes n JOIN bookshelf_memories m ON m.user=n.user AND m.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?').get(user,uid).content;
    assert.match(savedMemory,/ferment_id=attribution-1/);
    const memoryRevision=db.prepare(`SELECT origin,actor,summary FROM bookshelf_memory_revisions r
      JOIN notes n ON n.user=r.user AND n.bookshelf_uid=r.bookshelf_uid
      WHERE n.user=? AND n.note_uid=? ORDER BY r.version DESC LIMIT 1`).get(user,uid);
    assert.equal(memoryRevision.origin,'user');assert.equal(memoryRevision.actor,'你');assert.match(memoryRevision.summary,/沉淀发酵联想：来源示例1/);
    // API fixture only for connected scheduling display; real backend outcomes verified above.
    await page.route('**/api/ferment?*',async route=>{const response=await route.fetch(),data=await response.json();data.config.connected=true;await route.fulfill({response,json:data});});
    await section.getByRole('button',{name:'刷新状态',exact:true}).click();
    await section.getByText(/下次最早运行：/).waitFor();
    await page.screenshot({path:path.join(tmp,'ferment-paper.png'),fullPage:true});
    await page.evaluate(()=>document.body.dataset.theme='night');await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:path.join(tmp,'ferment-night-mobile.png'),fullPage:true});
    assert.deepEqual(errors,[]);console.log('PASS: legacy unknown, seven outcomes, four attribution labels, refresh, history, offline account, next time, memory distillation and mobile layout; '+tmp);
  }finally{db?.close();await browser?.close();if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}log.end();}
})().catch(e=>{console.error(e);process.exitCode=1;});
