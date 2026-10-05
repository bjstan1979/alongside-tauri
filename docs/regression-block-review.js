'use strict';
// 逐块审阅回归：提案条「逐块」→ 每条 agent 变更单独还原（改/增/删），其余保留 →
// 整体应用后落库内容与账本归因正确。
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const net = require('node:net');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
(async () => {
  const root = path.resolve(__dirname, '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-blockreview-'));
  for(const f of ['alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js','alongside-voice.js',
'alongside-skill-worker.js','alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js','alongside-bookshelves.js','alongside-bridge.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-md.js','alongside-pm.js','alongside-pm.css','bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port = await new Promise(r => { const s = net.createServer(); s.listen(0,'127.0.0.1',()=>{ const p=s.address().port; s.close(()=>r(p)); }); });
  const base = 'http://127.0.0.1:'+port, token = 'blockreview-isolated-owner';
  const child = spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:''},stdio:['ignore','pipe','pipe']});
  const log = fs.createWriteStream(path.join(tmp,'bridge.log')); child.stdout.pipe(log); child.stderr.pipe(log);
  const api = async(route,data)=>fetch(base+route,{method:data===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  let browser;
  try{
    await new Promise((resolve,reject)=>{const end=Date.now()+15000;const t=setInterval(async()=>{try{if((await fetch(base+'/api/embed/status')).status===401){clearInterval(t);resolve();}}catch{}if(Date.now()>end){clearInterval(t);reject(new Error('fixture timeout'));}},50);});
    browser = await chromium.launch({ executablePath:'/usr/bin/google-chrome', headless:true });
    const page = await browser.newPage({ viewport:{width:1440,height:960}, reducedMotion:'reduce' });
    const errors = []; page.on('pageerror', e=>errors.push(e.message));
    await require('./_tb')(page, token);
    await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    await page.goto(base+'/alongside-notes.html',{waitUntil:'commit'});
    await require('./_tb').waitSettled(page);
    await page.evaluate(async()=>{ await setEditorHTML('<h1>逐块审阅</h1><p>段落甲。</p><p>段落乙。</p>'); await toolSaveNote(null,true); });
    const uid = await page.evaluate(()=>state.noteUid);
    /* 模拟一轮 agent 修改：改甲、增丙、删乙——与 edit_workspace 同一条提案建立路径 */
    const made = await page.evaluate(()=>{
      const preTop = window.__alongsideBN.getDocument();
      const beforeSig = blocksSignature(preTop, true);
      const snapshotBefore = workspaceHTML();
      const doc = window.__alongsideBN.getDocument();
      const jia = doc.find(b=>(b.content?.[0]?.text||'')==='段落甲。');
      const yi = doc.find(b=>(b.content?.[0]?.text||'')==='段落乙。');
      window.__alongsideBN._editor.updateBlock(jia, { content: [{ type:'text', text:'段落甲被并肩改写了。', styles:{} }] });
      window.__alongsideBN.insertBlocks([{ type:'paragraph', content:[{ type:'text', text:'并肩新增的段落丙。', styles:{} }] }], jia, 'after');
      window.__alongsideBN.deleteBlock(yi.id);
      beginProposal({ beforeHtml: snapshotBefore, turnId:'t1', requestId:'r1',
        agentSig: blocksSignature(), beforeSig, summary:'逐块审阅演练' });
      return { ok: !!activeProposal };
    });
    assert.ok(made.ok,'提案应已建立');
    /* 逐块弹层：三条目（改/增/删）各带「还原此段」 */
    await page.locator('#proposalBar .pb-blocks').click();
    await page.waitForFunction(()=>!!document.getElementById('blockReviewDialog'));
    const rows = await page.locator('#blockReviewDialog .br-row').count();
    assert.equal(rows,3,'应列出改/增/删三条：'+rows);
    /* 还原「改」与「增」，保留「删」 */
    const rowsAll = page.locator('#blockReviewDialog .br-row');
    for(let i=0;i<rows;i++){
      const kind=(await rowsAll.nth(i).locator('.br-kind').innerText());
      if(kind.startsWith('改')||kind.startsWith('新增'))await rowsAll.nth(i).locator('.br-revert').click();
    }
    await page.waitForFunction(()=>document.querySelectorAll('#blockReviewDialog .br-row.br-done').length===2);
    await page.locator('#blockReviewDialog .br-close').click();
    await page.waitForFunction(()=>!document.getElementById('blockReviewDialog'));
    /* 还原后正文：甲回到原文、丙消失、乙仍不在（删除保留中） */
    const midDoc = await page.evaluate(()=>window.__alongsideBN.getDocument().map(b=>b.content?.[0]?.text||'').join('|'));
    assert.ok(midDoc.includes('段落甲。'),'还原「改」应回到原文：'+midDoc);
    assert.ok(!midDoc.includes('段落丙'),'还原「增」应移除新块：'+midDoc);
    assert.ok(!midDoc.includes('段落乙。'),'未还原的删除应保持：'+midDoc);
    /* 还原「删」也做一遍：重新打开弹层，还原删除条目 */
    await page.locator('#proposalBar .pb-blocks').click();
    await page.waitForFunction(()=>!!document.getElementById('blockReviewDialog'));
    await page.locator('#blockReviewDialog .br-row').last().locator('.br-revert').click();
    await page.waitForFunction(()=>document.querySelectorAll('#blockReviewDialog .br-row.br-done').length>=1);
    await page.locator('#blockReviewDialog .br-close').click();
    const endDoc = await page.evaluate(()=>window.__alongsideBN.getDocument().map(b=>b.content?.[0]?.text||'').join('|'));
    assert.ok(endDoc.includes('段落乙。'),'还原「删」应把原文插回：'+endDoc);
    assert.ok(!endDoc.includes('并肩新增的段落丙'),'整体应等于提案前内容：'+endDoc);
    /* 全部还原后应用：内容与提案前一致 → 修订去重不产生假账；落盘内容不变 */
    await page.locator('#proposalBar .pb-apply').click();
    await page.waitForFunction(()=>typeof saveStatus==='object'?saveStatus.phase==='synced':true,null,{polling:100,timeout:8000}).catch(()=>{});
    await page.waitForTimeout(600);
    const note=(await (await api('/api/notes/get',{note_uid:uid})).json()).note;
    assert.ok((note.content_md||'').includes('段落乙。'),'应用后应落盘');
    assert.ok(!(note.content_md||'').includes('并肩新增的段落丙'),'丙不应落盘：'+note.content_md);
    /* 再来一轮：只保留「改」，其余还原 → 应用后只有甲的改写入账 */
    const made2 = await page.evaluate(()=>{
      const preTop = window.__alongsideBN.getDocument();
      const beforeSig = blocksSignature(preTop, true);
      const snapshotBefore = workspaceHTML();
      const doc = window.__alongsideBN.getDocument();
      const jia = doc.find(b=>(b.content?.[0]?.text||'')==='段落甲。');
      const yi = doc.find(b=>(b.content?.[0]?.text||'')==='段落乙。');
      window.__alongsideBN._editor.updateBlock(jia, { content: [{ type:'text', text:'甲二轮改写。', styles:{} }] });
      window.__alongsideBN.insertBlocks([{ type:'paragraph', content:[{ type:'text', text:'二轮新增丁。', styles:{} }] }], jia, 'after');
      window.__alongsideBN.deleteBlock(yi.id);
      beginProposal({ beforeHtml: snapshotBefore, turnId:'t2', requestId:'r2',
        agentSig: blocksSignature(), beforeSig, summary:'二轮演练' });
      return { ok: !!activeProposal };
    });
    assert.ok(made2.ok);
    await page.locator('#proposalBar .pb-blocks').click();
    await page.waitForFunction(()=>!!document.getElementById('blockReviewDialog'));
    const rows2 = page.locator('#blockReviewDialog .br-row');
    const n2 = await rows2.count();
    for(let i=0;i<n2;i++){
      const kind=(await rows2.nth(i).locator('.br-kind').innerText());
      if(kind.startsWith('新增')||kind.startsWith('删除'))await rows2.nth(i).locator('.br-revert').click();
    }
    await page.waitForFunction(()=>document.querySelectorAll('#blockReviewDialog .br-row.br-done').length===2);
    await page.locator('#blockReviewDialog .br-close').click();
    await page.locator('#proposalBar .pb-apply').click();
    await page.waitForTimeout(800);
    const note2=(await (await api('/api/note-revisions?note_uid='+uid+'&limit=10')).json());
    const lastAgent=(note2.revisions||[]).find(r=>r.origin==='agent');
    assert.ok(lastAgent,'应有 agent 修订入账');
    const noteNow=(await (await api('/api/notes/get',{note_uid:uid})).json()).note;
    assert.ok((noteNow.content_md||'').includes('甲二轮改写'),'保留的改写应落盘：'+noteNow.content_md);
    assert.ok((noteNow.content_md||'').includes('段落乙。'),'被还原的删除不应落盘：'+noteNow.content_md);
    assert.ok(!(noteNow.content_md||'').includes('二轮新增丁'),'被还原的新增不应落盘：'+noteNow.content_md);
    assert.deepEqual(errors,[],'页面无脚本报错');
    console.log('PASS: per-block review reverts 改/增/删 independently; apply records only kept changes');
    await page.screenshot({ path: path.join(tmp,'block-review.png') });
  }finally{
    try{ if(browser) await browser.close(); }catch{}
    try{ child.kill('SIGKILL'); }catch{}
  }
  console.log('ALL PASS');
})().catch(e=>{ console.error('FAIL', e); process.exit(1); });
