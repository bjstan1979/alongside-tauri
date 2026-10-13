'use strict';
/* 回归：审阅模式下 agent 修改后的“暂存待审”不得被当作保存失败（用户反馈：agent
   改完笔记要保存，保存前又要求等用户点“应用/撤销”，用户反应慢时 agent 反复
   save_note、每次都返回失败，回合空转）。
   事实基线：提案按笔记/页面独立持久化；暂存与 autosave 不得隐式应用。
   用户在整轮回复结束后逐页应用/撤销，重载仍能恢复待审内容。
   save_note 对待审草稿返回 ok:true 暂存说明，模型无需等待或重试。
   修复验证：
   A. 审阅模式 edit_workspace 结果带“暂存待审、无需 save_note”告知；
   B. 待审态 save_note 返回 ok:true + 暂存说明（不是错误），模型无需重试；
   C. 用户点「应用」后自动落盘（修订账本 + 数据库内容）；
   D. 直接模式（审阅关）不受影响：edit 后 save_note 正常落盘。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-review-staged-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='review-staged-fixture';
  let child,browser,page;const errors=[],toolResults=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  const stepsFor=text=>{
    if(text.includes('审阅改一段'))return [['edit_workspace',{reply:'已补一段',operations:[{op:'append',markdown:'审阅模式追加的段落。'}]}],['save_note',{}]];
    if(text.includes('直接改一段'))return [['edit_workspace',{reply:'直接模式也补一段',operations:[{op:'append',markdown:'直接模式追加的段落。'}]}],['save_note',{}]];
    return [];
  };
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await tb.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    let reqCount=0;
    await page.route('**/model/chat/completions',async route=>{
      reqCount++;
      const b=route.request().postDataJSON();
      for(const m of b.messages)if(m.role==='tool'&&m.content!=null){const c=String(m.content);if(!toolResults.includes(c))toolResults.push(c);}
      const text=b.messages.findLast(m=>m.role==='user')?.content||'';
      const steps=stepsFor(text);
      /* 按请求序号取步：续聊请求的历史投影会改写 tool_call_id，不能靠 id 去重 */
      const step=steps[reqCount-1]||null;
      const delta=step?{tool_calls:[{index:0,id:'rs-'+reqCount,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}:{content:'收到。'};
      if(b.stream)await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta,finish_reason:step?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});
      else await route.fulfill({json:{choices:[{message:{role:'assistant',...delta},finish_reason:step?'tool_calls':'stop'}]}});
    });
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await setEditorHTML('<h1>审阅流程</h1><p>原有正文。</p>');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid);
    const ask=async text=>{reqCount=0;toolResults.length=0;if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};

    /* A/B：审阅模式（默认开）——edit 带暂存告知；save_note 返回暂存说明而非错误；回合不空转 */
    await ask('审阅改一段');
    const editRes=JSON.parse(toolResults[0]);
    assert.equal(editRes.ok,true);
    assert.match(editRes.summary,/审阅模式/,'edit identifies review mode');
    assert.match(editRes.summary,/暂存/,'edit identifies staged draft');
    assert.match(editRes.summary,/尚未应用|未.*正式/,'edit must not claim approval');
    /* 2026-10-04 实录：审阅模式下工具结果声称“这就是笔记当前唯一内容”，模型在 10 小时后
       引用提案预览 id（页面已被用户删除），连续两次 edit_workspace 找不到目标块。
       审阅模式的块清单必须标明是提案预览，且不得使用“唯一内容”措辞。 */
    assert.ok(editRes.summary.includes('提案预览'),'审阅模式下块清单应标明是提案预览而非已落库内容');
    assert.ok(!editRes.summary.includes('这就是笔记当前唯一内容'),'审阅模式不得声称预览即唯一内容');
    assert.ok(await page.locator('#proposalBar.show').count()>=1,'提案条应出现等待用户');
    const saveRes=JSON.parse(toolResults.find(r=>r.includes('\"tool\":\"save_note\"')));
    assert.equal(saveRes.ok,true,'待审态 save_note 不是失败');
    assert.match(saveRes.summary,/暂存/,'save result identifies staged content');
    assert.match(saveRes.summary,/尚未|应用|撤销|待审/,'save result describes pending review, not approval');
    assert.ok(!JSON.stringify(saveRes).includes('请先应用或撤销当前修改，再保存笔记'),'不得再返回旧错误');
    assert.equal(reqCount,3,'edit+save+收尾共 3 次请求，无重试空转：'+reqCount);
    /* 提案已持久化，但正式正文在应用前不变 */
    let note=(await api('notes/get',{note_uid:uid})).note;
    assert.ok(!(note.content_md||'').includes('审阅模式追加的段落'),'应用前正式正文不得改变');
    const proposalResponse=await api('note-proposals?note_uid='+encodeURIComponent(uid));
    assert.equal(proposalResponse.status,200);
    assert.equal(proposalResponse.proposals.length,1,'save_note leaves one durable pending proposal');
    const staged=proposalResponse.proposals[0];
    assert.equal(staged.page_id,'page-1');
    assert.ok(staged.base.content_md.includes('原有正文'));
    assert.ok(!staged.base.content_md.includes('审阅模式追加的段落'));
    assert.ok(staged.draft.content_md.includes('审阅模式追加的段落'));
    await page.waitForTimeout(5500);
    assert.ok(!(await api('notes/get',{note_uid:uid})).note.content_md.includes('审阅模式追加的段落'),'autosave must not implicitly apply');
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    await page.locator('#proposalBar.show').waitFor();
    const reloaded=(await api('note-proposals?note_uid='+encodeURIComponent(uid))).proposals;
    assert.equal(reloaded.length,1);assert.equal(reloaded[0].proposal_id,staged.proposal_id);
    assert.deepEqual(reloaded[0].base,staged.base);
    assert.ok((await page.evaluate(()=>noteToMarkdown())).includes('审阅模式追加的段落'),'reload hydrates draft preview');
    /* C：用户点应用 → 自动入账 */
    await page.locator('#proposalBar .pb-apply').click();
    await page.waitForFunction(()=>!activeProposal,null,{timeout:15000});
    note=(await api('notes/get',{note_uid:uid})).note;
    assert.ok((note.content_md||'').includes('审阅模式追加的段落'),'应用后应自动落盘');
    assert.equal((await api('note-proposals?note_uid='+encodeURIComponent(uid))).proposals.length,0,'explicit apply removes pending proposal');

    /* D：直接模式不受影响 */
    await page.evaluate(async()=>{await savePreference('review',false);});
    await ask('直接改一段');
    const editRes2=JSON.parse(toolResults.find(r=>r.includes('直接模式也补一段')));const saveRes2=JSON.parse(toolResults.findLast(r=>r.includes('save_note')));
    assert.equal(editRes2.ok,true);assert.ok(!editRes2.summary.includes('审阅模式：本次修改已呈现'),'直接模式不带暂存告知');
    assert.equal(saveRes2.ok,true);
    note=(await api('notes/get',{note_uid:uid})).note;
    assert.ok((note.content_md||'').includes('直接模式追加的段落'),'直接模式 save_note 应正常落盘');

    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 审阅模式暂存契约——save_note 不再把待审当失败，应用即落盘，直接模式不受影响；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
