'use strict';
// Isolated bridge database and real Chrome. Synthetic outcomes; no model calls.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict'),{chromium}=require('playwright'),tb=require('./_tb');
const harness=require('./_harness');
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
    await tb.openMaterials(page);await page.locator('#tasksTab').click();
    const section=page.locator('details').filter({has:page.locator('summary').filter({hasText:'后台发酵（离线认知循环）'})}).first();
    await section.locator('summary').first().click();
    await section.getByText('上次结果：已运行，结果原因未记录（旧版本记录）',{exact:true}).waitFor();
    for(const [outcome,label] of [['attribution_rejected','归属核对未通过'],['session_changed','会话已变化'],['generated','生成了联想'],['no_new_evidence','暂无新证据'],['duplicate_candidate','候选重复'],['no_association','暂无联想'], ['quote_rejected','引用校验未通过'],['invalid_output','模型返回格式不完整'],['failed','本次未能完成']]){
      db.prepare('INSERT INTO note_ferment_runs(user,note_uid,started_at,finished_at,outcome) VALUES(?,?,?,?,?)').run(user,uid,at,at,outcome);
      await section.getByRole('button',{name:'刷新状态',exact:true}).click();
      await section.locator('p').filter({hasText:'上次结果：'}).filter({hasText:label}).waitFor();
    }
    assert.match(await section.innerText(),/等待配置聊天模型/);
    await section.getByText('运行记录（最近 20 次）',{exact:true}).click();
    assert.equal(await section.locator('details p').count(),9);
    for(const [i,role,label]of [[1,'human','人类消息（转述不等于认同）'],[2,'agent','agent 的表达（不代表用户认同）'],[3,'unknown','笔记正文，作者不明'],[4,'','旧记录，作者未核实']]){
      db.prepare('INSERT INTO note_ferment(id,user,note_uid,created_at,title,body,old_quote,source_role) VALUES(?,?,?,?,?,?,?,?)').run('attribution-'+i,user,uid,at,'来源示例'+i,'一次联想','原文引用'+i,role);
      await section.getByRole('button',{name:'刷新状态',exact:true}).click();
      await section.getByText('原文来源：'+label+'\n原文引用'+i,{exact:true}).waitFor();
      const card=section.locator('section.task-item').filter({hasText:'来源示例'+i});
      await card.locator('h3').waitFor({state:'visible'});
      assert.match(await card.locator('h3').innerText(),new RegExp('来源示例'+i));
      await card.getByText('一次联想',{exact:true}).waitFor({state:'visible'});
      await card.getByRole('button',{name:'引用到对话',exact:true}).waitFor({state:'visible'});
      assert.ok(await card.evaluate(e=>e.getBoundingClientRect().height>80),'发酵联想卡片不可压成边框线');
    }
    const beforeMemory=db.prepare('SELECT m.content FROM notes n LEFT JOIN bookshelf_memories m ON m.user=n.user AND m.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?').get(user,uid)?.content||'';
    assert.equal(beforeMemory,'');
    await section.locator('.task-item').filter({hasText:'来源示例1'}).getByRole('button',{name:'引用到对话'}).click();
    /* 1.5.1 资料栏打开时会隐藏右侧对话列：先收起资料栏再看引用条。 */
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    await page.locator('#bRef.show').waitFor();
    const refText=await page.locator('#bRefText').innerText();
    assert.match(refText,/后台发酵 · 来源示例1/);assert.match(refText,/ferment_id=attribution-1/);
    assert.equal(await page.locator('#bInput').inputValue(),'');
    await page.locator('#bInput').fill('我想继续讨论这条观察。');
    await page.locator('#bSend').click();
    await page.waitForFunction(()=>document.querySelector('#bInput').value==='');
    let quotedMessage,quotedMeta;
    for(let i=0;i<100;i++){
      const latest=db.prepare("SELECT meta FROM messages WHERE user=? AND role='user' ORDER BY id DESC LIMIT 1").get(user);
      if(latest){try{const meta=JSON.parse(latest.meta||'{}');if(meta.reference_kind==='ferment'){quotedMessage=latest;quotedMeta=meta;break;}}catch{}}
      await new Promise(r=>setTimeout(r,50));
    }
    assert.ok(quotedMessage,'引用后的讨论应作为普通用户消息落库');
    assert.equal(quotedMeta.reference_kind,'ferment');assert.equal(quotedMeta.ferment_id,'attribution-1');
    const afterMemory=db.prepare('SELECT m.content FROM notes n LEFT JOIN bookshelf_memories m ON m.user=n.user AND m.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?').get(user,uid)?.content||'';
    assert.equal(afterMemory,'','引用发酵候选不应写入长期记忆');
    // 重新打开资料栏继续检查发酵状态（前面为了看引用条收起了它）。
    await tb.openMaterials(page);await page.locator('#tasksTab').click();
    if(await section.getByRole('button',{name:'刷新状态',exact:true}).isHidden())await section.locator('summary').first().click();
    // API fixture only for connected scheduling display; real backend outcomes verified above.
    await page.route('**/api/ferment?*',async route=>{const response=await route.fetch(),data=await response.json();data.config.connected=true;await route.fulfill({response,json:data});});
    await section.getByRole('button',{name:'刷新状态',exact:true}).click();
    await section.getByText(/下次最早运行：/).waitFor();
    await page.screenshot({path:path.join(tmp,'ferment-paper.png'),fullPage:true});
    await page.evaluate(()=>document.body.dataset.theme='night');await page.setViewportSize({width:390,height:844});
    await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});
    await page.screenshot({path:path.join(tmp,'ferment-night-mobile.png'),fullPage:true});
    assert.deepEqual(errors,[]);console.log('PASS: legacy unknown, nine outcomes, four attribution labels, refresh, history, offline account, next time, quote-to-chat without memory write and mobile layout; '+tmp);
  }finally{db?.close();await browser?.close();if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}log.end();}
})().catch(e=>{console.error(e);process.exitCode=1;});
