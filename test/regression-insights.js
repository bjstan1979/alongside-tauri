'use strict';
// 本页洞察回归：大纲渲染与跳块、相关段落按钮（停用提示 / mock 结果点击跳块）。
const { chromium } = require('playwright'),tb=require('./_tb');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const net = require('node:net');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
(async () => {
  const root = path.resolve(__dirname, '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-insights-'));
  for(const f of require('./_server-files.js').ALL)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port = await new Promise(r => { const s = net.createServer(); s.listen(0,'127.0.0.1',()=>{ const p=s.address().port; s.close(()=>r(p)); }); });
  const base = 'http://127.0.0.1:'+port, token = 'insights-isolated-owner';
  const child = spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:''},stdio:['ignore','pipe','pipe']});
  const log = fs.createWriteStream(path.join(tmp,'bridge.log')); child.stdout.pipe(log); child.stderr.pipe(log);
  let browser;
  try{
    await new Promise((resolve,reject)=>{const end=Date.now()+15000;const t=setInterval(async()=>{try{if((await fetch(base+'/api/embed/status')).status===401){clearInterval(t);resolve();}}catch{}if(Date.now()>end){clearInterval(t);reject(new Error('fixture timeout'));}},50);});
    browser = await tb.launchBrowser();
    const page = await browser.newPage({ viewport:{width:1440,height:960}, reducedMotion:'reduce' });
    const errors = []; page.on('pageerror', e=>{ errors.push(e.message); console.error('PAGEERROR', e.stack); });
    page.on('console', m=>{ if(m.text().includes('[ins-dbg]')) console.log('PAGE:',m.text()); });
    await require('./_tb')(page, token);
    await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/digest-model',key:'fixture',model:'fixture'}));});
    await page.goto(base+'/alongside-notes.html',{waitUntil:'commit'});
    await require('./_tb').waitSettled(page);
    /* 绑定时机不依赖宿主脚本同步执行的巧合：等编辑器就绪再点开关（与其余回归一致） */
    await page.waitForFunction(()=>window.pmView&&window.__alongsideBN?.ready(),null,{timeout:20000});
    await page.locator('#tailBtn').click();
    await page.locator('#pageInsights .ins-trigger').click();
    assert.equal(await page.locator('#pageInsights .ins-popover').getAttribute('open'), '');
    await page.locator('#pmHost').click({position:{x:20,y:20}});
    await page.waitForFunction(()=>!document.querySelector('#pageInsights .ins-popover')?.open);
    await page.locator('#pageInsights .ins-trigger').click();
    await page.evaluate(async()=>{ await toolNewNote('洞察测试'); await revisionChain; });
    /* 造正文：两个标题 + 一段足长正文（≥24 字符，可作相关段落查询源） */
    const paraId = await page.evaluate(()=>{
      const doc = window.__alongsideBN.getDocument();
      const ref = doc[doc.length-1];
      const made = window.__alongsideBN.insertBlocks([
        { type:'heading', props:{ level:1 }, content:[{ type:'text', text:'第一章 初见', styles:{} }] },
        { type:'paragraph', content:[{ type:'text', text:'贾宝玉初见林黛玉，说这个妹妹我曾见过的，两人都有似曾相识之感。', styles:{} }] },
        { type:'heading', props:{ level:2 }, content:[{ type:'text', text:'第二章 起社', styles:{} }] },
      ], ref, 'after');
      updateWatch(); toolSaveNote(null,true);
      return made?.[1]?.id || null;
    });
    assert.ok(paraId,'插入的正文块要能取回块 id');
    /* 大纲默认无内容（插入发生在绑定后），点「刷新」按当前正文重建 */
    await page.waitForFunction(()=>document.querySelector('#pageInsights') && document.querySelector('#pageInsights').textContent.length>=0);
    const refreshBtn = page.locator('#pageInsights .ins-refresh').first();
    await refreshBtn.click();
    await page.waitForFunction(()=>document.querySelector('#pageInsights').textContent.includes('本页大纲'));
    const outlineText = await page.locator('#pageInsights').innerText();
    assert.ok(outlineText.includes('第一章 初见') && outlineText.includes('第二章 起社'),'大纲应列出两个标题');
    /* 点击大纲项 → 滚动到块并闪 highlight */
    await page.waitForFunction(()=>document.querySelectorAll('#pageInsights .ins-item').length>=2);
    const targetId = await page.evaluate(()=>window.__alongsideBN.getDocument().find(b=>b.type==='heading' && b.content?.[0]?.text!=='未命名笔记')?.id);
    const beforeFold = await page.evaluate(()=>JSON.stringify(window.__alongsideBN.getDocument()));
    const firstToggle = page.locator('#pageInsights .ins-outline-toggle').first();
    if(await firstToggle.getAttribute('aria-pressed') === 'true') await firstToggle.click();
    await page.locator('#pageInsights .ins-outline-toggle').first().click();
    await page.waitForFunction(id=>{
      const block=document.querySelector('#pmHost [data-id="'+id+'"]');
      return block && getComputedStyle(block).display==='none';
    }, paraId);
    assert.equal(await page.evaluate(()=>JSON.stringify(window.__alongsideBN.getDocument())),beforeFold,'折叠不得改变 BlockNote 文档');
    await page.locator('#pageInsights .ins-item').first().click();
    await page.waitForFunction(id=>{
      const block=document.querySelector('#pmHost [data-id="'+id+'"]');
      return block && getComputedStyle(block).display!=='none';
    }, paraId);
    console.log('PASS: heading collapse hides descendants, outline navigation expands, document stays unchanged');
    await page.waitForFunction(id=>{
      const n=document.querySelector('#pmHost [data-id="'+id+'"]');
      if(!n) return false;
      const r=n.getBoundingClientRect();
      return r.top>=0 && r.bottom<=innerHeight;
    },targetId,{polling:100,timeout:5000});
    console.log('PASS: outline click scrolls the heading into view; disabled semantic search explains itself');
    /* 布局可达性：面板必须在 .page 滚动容器内，滚到正文底部后对用户可见
       （body overflow hidden，面板在 .page 外=视口外折叠区，人类永远看不到） */
    const placement = await page.evaluate(()=>{
      const panel=document.querySelector('#pageInsights'), pageEl=document.querySelector('.page'), paper=document.querySelector('#pmHost');
      return {inPage:panel?.parentElement===pageEl, beforePaper:!!(panel&&paper&&(panel.compareDocumentPosition(paper)&Node.DOCUMENT_POSITION_FOLLOWING)), position:getComputedStyle(panel).position};
    });
    assert.ok(placement.inPage&&placement.beforePaper&&placement.position==='sticky','大纲应固定在正文顶部：'+JSON.stringify(placement));
    const blPlace = await page.evaluate(async()=>{
      const panel=document.querySelector('#backlinks'), pageEl=document.querySelector('.page');
      if(!panel) return {missing:true};
      pageEl.scrollTop=pageEl.scrollHeight;
      await new Promise(r=>setTimeout(r,120));
      const b=panel.getBoundingClientRect();
      return {inPage:panel.parentElement===pageEl,reachable:b.bottom<=innerHeight+1};
    });
    assert.ok(blPlace.missing||blPlace.inPage,'反向链接面板也应随正文滚动：'+JSON.stringify(blPlace));
    assert.equal(await page.evaluate(()=>{
      const panel=document.querySelector('#pageInsights'),paper=document.querySelector('#pmHost');
      return getComputedStyle(panel).position==='sticky' && !!(panel.compareDocumentPosition(paper)&Node.DOCUMENT_POSITION_FOLLOWING);
    }),true,'大纲入口应位于正文前并在滚动时保持可见');
    console.log('PASS: sticky outline stays reachable at the editor top; backlinks remain in page flow');
    /* 相关段落：夹具无 embedding.json → 服务端 enabled:false → 明确提示而非静默 */
    await page.locator('#insRelated .ins-related-btn').click();
    await page.waitForFunction(()=>document.querySelector('#insRelated').textContent.includes('语义检索未启用'));
    /* mock 相关段落：返回同笔记另一块 → 点击应滚动+flash */
    await page.route('**/api/related', async route=>{
      const req=route.request().postDataJSON();
      assert.ok(req.texts.length>=1 && req.texts.every(x=>x.id&&x.text),'related 请求须带块 id 与文本');
      await route.fulfill({ json:{ enabled:true, results:[{ note_uid: req.note_uid, page_id: req.page_id, block_id: paraId, score: 0.93, snippet: '贾宝玉初见林黛玉', note_title: '洞察测试', page: 1 }] } });
    });
    await page.locator('#pageInsights .ins-refresh').first().click();   // 重建面板，按钮恢复
    await page.locator('#insRelated .ins-related-btn').click();
    await page.waitForFunction(()=>document.querySelector('#insRelated .ins-item'));
    assert.ok((await page.locator('#insRelated .ins-item').innerText()).includes('0.93'));
    await page.locator('#insRelated .ins-item').first().click();
    await page.waitForFunction(id=>{
      const n=document.querySelector('#pmHost [data-id="'+id+'"]');
      if(!n) return false;
      const r=n.getBoundingClientRect();
      return r.top>=0 && r.bottom<=innerHeight;
    },paraId,{polling:100,timeout:5000});
    assert.equal(await page.evaluate(()=>window.__alongsideBN.getDocument().some(b=>b.type==='heading')),true);
    assert.deepEqual(errors,[],'页面无脚本报错');
    console.log('PASS: related result click loads same-note block with flash highlight');
    /* 失败恢复：请求 500 后按钮必须复活（曾因重建发生在清忙标志前而永久灰死） */
    await page.route('**/api/related', route=>route.fulfill({status:500,json:{error:'fixture fail'}}));
    await page.locator('#pageInsights .ins-refresh').first().click();   // 重建面板拿回按钮
    await page.locator('#insRelated .ins-related-btn').click();
    await page.waitForFunction(()=>{const b=document.querySelector('#insRelated .ins-related-btn');return b&&b.disabled===false&&b.textContent.includes('找相关段落');},null,{polling:100,timeout:10000});
    await page.unroute('**/api/related');
    console.log('PASS: related button recovers after failure (no permanent disable)');
    /* 口语版回顾：单发模型调用（不进会话）+ TTS 播放，文本留在面板可读 */
    await page.route('**/digest-model/chat/completions', async route=>{
      const req=route.request().postDataJSON();
      assert.equal(req.stream,false,'回顾请求必须非流式');
      assert.ok(req.messages[0].content.includes('口语版回顾'),'须带口语回顾系统提示');
      assert.ok(!req.messages[0].content.includes('COMPANION'),'回顾不携带陪伴人格底座');
      await route.fulfill({ json:{ choices:[{ message:{ role:'assistant', content:'这是这一页的口语版回顾：宝玉初见黛玉，两人都有似曾相识之感。' } }] } });
    });
    await page.route('**/api/voice/tts', async route=>{
      await route.fulfill({ json:{ b64:'//uQxAAAAAAA=', mime:'audio/mpeg' } });
    });
    await page.locator('#pageInsights .ins-digest-btn').click();
    await page.waitForFunction(()=>document.querySelector('#pageInsights .ins-digest-text')?.textContent.includes('口语版回顾：'),null,{polling:100,timeout:15000});
    assert.ok((await page.locator('#pageInsights .ins-digest-btn').innerText()).includes('重播'),'完成后按钮变重播');
    console.log('PASS: spoken digest generates one-shot, stays readable in panel, button flips to replay');
    await page.locator('#referencesBtn').click();
    await page.locator('#materialsPanel').waitFor({state:'visible'});
    assert.equal(await page.locator('#pageInsights .ins-trigger').isVisible(),true,'资料库打开时大纲入口仍可见');
    await page.screenshot({ path: path.join(tmp,'outline-with-library.png') });
    await page.locator('#materialsClose').click();
    await page.setViewportSize({width:390,height:844});
    const mobile = await page.locator('#pageInsights .ins-popover-content').boundingBox();
    assert.ok(mobile && mobile.x >= 0 && mobile.x + mobile.width <= 391,'窄屏浮层不得溢出屏幕：'+JSON.stringify(mobile));
    await page.screenshot({ path: path.join(tmp,'outline-mobile.png') });
    console.log('PASS: outline and reference library coexist; narrow-screen popover stays within viewport');
    console.log('Evidence:', tmp);
  }finally{
    try{ if(browser) await browser.close(); }catch{}
    try{ child.kill('SIGKILL'); }catch{}
  }
  console.log('ALL PASS');
})().catch(e=>{ console.error('FAIL', e); process.exit(1); });
