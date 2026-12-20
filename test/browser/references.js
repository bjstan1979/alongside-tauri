"use strict";
/* 浏览器回归 · 资料区与导入（PDF/EPUB/ZIP/Word）（9 个套件）
   用法：node test/browser/references.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本；本域共享一个浏览器进程。
   套件 ← 原文件：
     references-drag       ← test/regression-references-drag.js
     references            ← test/regression-references.js
     reader-search         ← test/regression-reader-search.js
     reader-images         ← test/regression-reader-images.js
     zip-reference         ← test/regression-zip-reference.js
     pdf                   ← test/regression-pdf.js
     epub                  ← test/regression-epub.js
     word                  ← test/regression-word.js
     vendor-import         ← test/regression-vendor-import.js */
const { defineDomain } = require("../_domain");

defineDomain(module, { browser: true }, {

/* ═══ references-drag ═════════════════════════════════════════════ */
"references-drag": { origin: "regression-references-drag.js", run: (require, __dirname, __filename) => {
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
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-refdrag-' });
  fs.copyFileSync(path.join(__dirname,'references-google-fixture.cjs'),path.join(tmp,'openai-responses-fixture.cjs'));
  token='refdrag-isolated-token';
  bridge=await harness.startBridge({ cwd:tmp, token:'refdrag-isolated-token', stdio:['ignore','pipe','pipe'], nodeArgs:['--require',path.join(tmp,'openai-responses-fixture.cjs')] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  let browser,pass=0,fail=0;
  const check=(name,ok,detail='')=>{if(ok){pass++;console.log('  ✓ '+name);}else{fail++;console.error('  ✗ '+name+(detail?' —— '+detail:''));}};
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const OAUTH_REDIRECT=require('../alongside-openai-oauth.js').REDIRECT;
  try{
    await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));
    const login=await api('openai-oauth/login',{}),st=new URL(login.data.url).searchParams.get('state');
    assert.equal((await api('openai-oauth/complete',{callback:OAUTH_REDIRECT+'?state='+st+'&code=refdrag-code&client_id=dynamic_agent_client'})).status,200);
    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1520,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({provider:'openai-oauth',model:'gpt-5.5'}));});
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
}},

/* ═══ references ══════════════════════════════════════════════════ */
"references": { origin: "regression-references.js", run: (require, __dirname, __filename) => {
'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright');
const tb=require('./_tb'),{zip,epubEntries,PNG}=require('./reference-fixtures.cjs');
const harness=require('./_harness');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<180;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('Reference fixture condition timed out');}
(async()=>{
  /* 夹具/桥接走 harness：OpenAI Responses fixture 经 nodeArgs 预载进桥接进程（两阶段）。 */
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-references-' });
  fs.copyFileSync(path.join(__dirname,'references-google-fixture.cjs'),path.join(tmp,'openai-responses-fixture.cjs'));
  const token='reference-isolated-token';
  const bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'], nodeArgs:['--require',path.join(tmp,'openai-responses-fixture.cjs')] });
  const base=bridge.base, child=bridge.child;
  const h={ dir:tmp, close:async()=>{ if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;} fs.rmSync(tmp,{recursive:true,force:true}); } };
  let browser;
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const OAUTH_REDIRECT=require('../alongside-openai-oauth.js').REDIRECT;
  const check=s=>console.log('PASS: '+s);
  try{
    const login=await api('openai-oauth/login',{}),state=new URL(login.data.url).searchParams.get('state');
    assert.equal((await api('openai-oauth/complete',{callback:OAUTH_REDIRECT+'?state='+state+'&code=reference-code&client_id=dynamic_agent_client'})).status,200);
    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1520,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({provider:'openai-oauth',model:'gpt-5.5'}));});
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.addInitScript(()=>localStorage.setItem('alongside.epub.mode','text'));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<h1>共读笔记</h1><p>读书不是赶路，是把注意力交还给自己。</p>'));
    await page.evaluate(()=>toolSaveNote(null,true));const uid=await page.evaluate(()=>state.noteUid),before=await page.evaluate(()=>noteToMarkdown());
    const upload=async(name,mimeType,buffer)=>{await page.locator('#referenceFile').setInputFiles({name,mimeType,buffer});await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'));};
    await upload('散步.md','text/markdown',Buffer.from('# 散步\n\n在 **不着急** 的时候读。\n\n## 记下来\n\n- 一个问题\n- 一点自己的理解\n\n<script>window.referenceXSS=2</script>'));
    const bookEntries=epubEntries();bookEntries['OPS/second.xhtml']=bookEntries['OPS/second.xhtml'].replace('</body>',Array.from({length:240},(_,i)=>'<p>批次阅读补充 '+i+'</p>').join('')+'</body>');
    await upload('一起读.epub','application/epub+zip',zip(bookEntries));
    await upload('观察.png','image/png',Buffer.from(PNG,'base64'));
    const refs=(await api('references?note_uid='+uid)).data.references,book=refs.find(r=>r.kind==='epub'),picture=refs.find(r=>r.kind==='image');assert.equal(refs.length,3);assert.ok(refs.every(r=>!r.shared));
    assert.equal(await page.evaluate(()=>noteToMarkdown()),before);assert.ok(!fs.existsSync(path.join(tmp,'model-requests.jsonl')));
    assert.equal((await api('references/read?id='+book.id+'&note_uid='+uid+'&shared=1')).status,404);
    assert.equal((await api('references/image?id='+picture.id,undefined,'wrong')).status,401);
    check('upload does not change notes, call a model or expose unshared material');
    await page.locator('.reference-chip').filter({hasText:'在字里行间一起读'}).locator('.reference-remove').click();
    assert.equal(await page.locator('.reference-chip').filter({hasText:'在字里行间一起读'}).count(),0);
    assert.equal((await api('references?note_uid='+uid)).data.references.length,3);
    await page.locator('#referencesBtn').click();
    const bookRow=page.locator('.material-row').filter({hasText:'在字里行间一起读'});
    await bookRow.getByRole('button',{name:'在下一条消息引用'}).click();
    assert.equal(await page.locator('.reference-chip').filter({hasText:'在字里行间一起读'}).count(),1);
    await page.screenshot({path:path.join(tmp,'materials-list.png'),fullPage:true});
    await page.locator('#materialsClose').click();
    assert.equal(await page.locator('#materialsPanel').isVisible(),false);
    assert.equal(await page.locator('#materialsReopen').isVisible(),true);
    assert.equal(await page.locator('#materialsReopen').getAttribute('aria-expanded'),'false');
    await page.screenshot({path:path.join(tmp,'desktop-materials-collapsed.png'),fullPage:true});
    await page.locator('#materialsReopen').click();
    assert.equal(await page.locator('#materialsPanel').isVisible(),true);
    assert.equal(await page.locator('#materialsReopen').isVisible(),false);
    await page.locator('#materialsClose').click();
    check('collapsed sidebar keeps a visible right-edge reopen arrow');
    check('chat reference x only cancels this turn; library retains the source and can reselect it');
    await page.waitForFunction(()=>state.booted);
    if(await page.evaluate(()=>state.collapsed))await page.locator('#orb').click();
    await page.locator('.reference-open').filter({hasText:'在字里行间一起读'}).click();
    await page.waitForSelector('#readerContent [data-block="1"]');
    /* 2026-10-06 独立浮窗：阅读器自带关闭钮（×）；面板保持收起态不被抢占 */
    assert.equal(await page.locator('#readerClose').count(),1);
    assert.equal(await page.locator('#materialsPanel').isVisible(),false);
    await page.waitForFunction(()=>document.querySelector('#readerStatus').textContent==='全文已显示');
    assert.equal(await page.locator('#readerDocument option').count(),3);
    assert.equal(await page.locator('#readerDocument').inputValue(),book.id);
    assert.ok(await page.locator('#readerContent [data-chapter="1"][data-block="325"]').count());
    assert.equal(await page.evaluate(()=>window.referenceXSS),undefined);
    const select=async()=>page.evaluate(()=>{const n=document.querySelector('#readerContent [data-block="1"]'),r=document.createRange();r.selectNodeContents(n);const s=getSelection();s.removeAllRanges();s.addRange(r);});
    await select();assert.equal(await page.locator('#readerQuote').count(),0);
    assert.equal(await page.evaluate(()=>state.selection),null);
    assert.equal(await page.evaluate(()=>state.referenceQuote??null),null);
    check('EPUB spine order, inert publisher text; reader selection creates no chat quote and has no discussion button');
    await page.locator('#readerBack').click();
    /* 浮窗语义：readerBack=收起浮窗；面板保持此前状态（本流里是收起态） */
    await page.waitForFunction(()=>document.querySelector('#referenceReader').hidden);
    assert.equal(await page.locator('#materialsListView').isVisible(),false);
    await page.locator('#materialsReopen').click();   // 浮窗收起后按需展开面板继续操作
    await page.locator('.material-item').filter({hasText:'在字里行间一起读'}).click();
    await page.waitForSelector('#readerContent [data-block="1"]');
    check('full text has a direct back path to the library title list');
    await page.locator('#readerDocument').selectOption(picture.id);await page.waitForSelector('#readerContent img');
    await page.locator('#readerDocument').selectOption(refs.find(r=>r.kind==='md').id);
    await page.waitForSelector('#readerContent [data-chapter="1"]');
    await page.locator('#readerDocument').selectOption(book.id);
    await page.waitForSelector('#readerContent [data-chapter="1"][data-block="40"]');
    await page.waitForFunction(()=>document.querySelector('#readerStatus').textContent==='全文已显示');
    assert.equal(await page.evaluate(()=>noteToMarkdown()),before);assert.ok(!fs.existsSync(path.join(tmp,'model-requests.jsonl')));
    await page.locator('#readerContent [data-chapter="1"][data-block="40"]').scrollIntoViewIfNeeded();
    await until(async()=>((await api('references?note_uid='+uid)).data.references.find(r=>r.id===book.id).block)>5);
    const progress=(await api('references?note_uid='+uid)).data.references.find(r=>r.id===book.id);
    assert.equal(await page.locator('#readerDockBtn').getAttribute('aria-pressed'),'true');
    await page.locator('#materialsClose').click();
    assert.equal(await page.locator('#referenceReader').isVisible(),false);
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    assert.equal(await page.locator('#materialsReopen').isVisible(),true);
    await page.locator('#materialsReopen').click();await page.locator('.material-item').filter({hasText:'在字里行间一起读'}).click();
    await page.waitForFunction(()=>document.querySelector('#readerStatus').textContent==='全文已显示');
    assert.equal(await page.locator('#readerDocument').inputValue(),book.id);
    const visible=async(chapter,block)=>page.locator('#readerContent [data-chapter="'+chapter+'"][data-block="'+block+'"]').evaluate(n=>{const a=n.getBoundingClientRect(),b=document.querySelector('#readerContent').getBoundingClientRect();return a.bottom>b.top&&a.top<b.bottom;});
    assert.ok(await visible(progress.chapter,progress.block));
    assert.equal(await page.locator('#readerContent .reader-block').first().getAttribute('data-block'),'0');
    await page.screenshot({path:path.join(tmp,'desktop-reading.png'),fullPage:true});
    await page.locator('#materialsClose').click();check('reading position survives close, refresh and reopening without touching notes');
    await page.locator('#referencesBtn').click();
    for(const r of refs)await page.locator('.material-row').filter({hasText:r.title}).getByRole('button',{name:'在下一条消息引用'}).click();
    await page.locator('#materialsClose').click();
    const send=async text=>{
      await page.waitForFunction(()=>state.booted);
      if(!await page.locator('#bInput').isVisible()&&await page.locator('#orb').isVisible())await page.locator('#orb').click();
      await page.locator('#bInput').waitFor({state:'visible',timeout:10000});
      await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value,{},{timeout:30000});
    };
    await send('看看这些参考资料');assert.match(await page.locator('#bThread').innerText(),/图片内容已经收到/);
    const bodies=()=>fs.readFileSync(path.join(tmp,'model-requests.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(bodies()[0].input.some(item=>Array.isArray(item.content)&&item.content.some(p=>p.type==='input_image'&&p.image_url==='data:image/png;base64,'+PNG)));
    assert.ok(bodies()[0].input.some(item=>(item.role==='system'||item.role==='developer')&&JSON.stringify(item).includes(book.id)));
    await send('读取工具图片 '+picture.id);assert.match(await page.locator('#bThread').innerText(),/读取工具把真实图片/);
    assert.ok(bodies().some(b=>b.input.some(item=>item.type==='function_call_output'&&Array.isArray(item.output)&&item.output.some(p=>p.type==='input_image'&&p.image_url==='data:image/png;base64,'+PNG))));
    const messages=(await api('messages?session='+encodeURIComponent(await page.evaluate(()=>state.session)))).data.messages;
    assert.ok(!JSON.stringify(messages).includes(PNG));check('direct upload and READ images reach OpenAI Responses input_image parts, not text-only placeholders or history blobs');
    await send('阅读第二章 '+book.id);assert.match(await page.locator('#bThread').innerText(),/这一段谈的是相伴阅读/);
    const final=page.locator('.b-msg.ai').filter({hasText:'这一段谈的是相伴阅读'}).last();await final.locator('.reply-append button').click();
    await page.waitForFunction(()=>noteToMarkdown().includes('/#reference='));
    assert.match(await page.evaluate(()=>noteToMarkdown()),new RegExp(book.id));
    await page.evaluate(()=>toolSaveNote(null,true));await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    await page.locator('#pmHost a[href*="'+book.id+'"]').click();await page.waitForFunction(()=>document.querySelector('#readerStatus').textContent==='全文已显示');
    assert.ok(await visible(1,7));
    await page.locator('#readerStart').click();await page.waitForFunction(()=>document.querySelector('#readerContent').scrollTop===0);
    check('tool-read sources persist through reply collection and note reload, and return to exact chapter/paragraph');
    await page.locator('#readerClose').click(); // 从正文链接打开时面板已收起，先退出阅读再操作右栏聊天。
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();   // 面板可能已收起（浮窗不再联动面板）
    // Invalid EPUB must show a clear error without corrupting existing refs.
    await page.locator('#referenceFile').setInputFiles({name:'损坏.epub',mimeType:'application/epub+zip',buffer:Buffer.from('not a zip')});await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('完整'));
    assert.equal((await api('references?note_uid='+uid)).data.references.length,3);
    // API-side note and tenant boundaries, including guessed reference IDs.
    assert.equal((await api('references/read?id='+book.id+'&note_uid=other-note&shared=1')).status,404);
    assert.equal((await api('references/read?id='+book.id,undefined,'not-a-valid-token')).status,401);
    assert.equal((await fetch(base+'/alongside-references.js')).status,404);
    assert.deepEqual(errors,[]);check('invalid files, private routes, cross-note tools and cross-user reads are fenced');
    await page.evaluate(()=>document.body.dataset.theme='night');await page.locator('#pmHost a[href*="'+book.id+'"]').click();await page.waitForSelector('#readerContent .reader-block');
    assert.equal(await page.locator('#referenceReader').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(34, 37, 41)');
    await page.screenshot({path:path.join(tmp,'night-reading.png'),fullPage:true});
    await page.locator('#readerClose').click();
    const mobile=await browser.newPage({viewport:{width:390,height:844}});await tb(mobile,token);await mobile.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await mobile.addInitScript(()=>localStorage.setItem('alongside.epub.mode','text'));
    await mobile.goto(base,{waitUntil:'commit'});await tb.waitSettled(mobile);
    // The account now restores the desktop's open library on this fresh browser.
    if(await mobile.locator('#materialsClose').isVisible())await mobile.locator('#materialsClose').click();
    if(await mobile.locator('#minBtn').isVisible())await mobile.locator('#minBtn').click();
    /* 移动端正文与对话分页：先切到「笔记正文」，再点正文里的引用链接 */
    await mobile.locator('[data-workspace-view="note"]').click();
    await mobile.locator('#pmHost a[href*="'+book.id+'"]').click();await mobile.waitForSelector('#readerContent .reader-block');
    /* 独立浮窗（2026-10-06）：移动端铺满全屏，但正文不再被 hidden（浮窗覆盖其上） */
    assert.ok(await mobile.locator('.page').evaluate(n=>getComputedStyle(n).visibility==='visible'));
    await harness.assertNoHorizontalOverflow(mobile,{label:'no horizontal overflow'});
    await mobile.screenshot({path:path.join(tmp,'mobile-reading.png'),fullPage:true});await mobile.locator('#readerBack').click();
    await mobile.waitForFunction(()=>document.querySelector('#referenceReader').hidden);
    await mobile.screenshot({path:path.join(tmp,'mobile-materials-list.png'),fullPage:true});
    assert.ok(await mobile.locator('.page').isVisible());
    /* 折叠态右缘箭头回归检查：先收起面板再验 reopen 位置与展开 */
    if(await mobile.locator('#materialsClose').isVisible())await mobile.locator('#materialsClose').click();
    const handle=await mobile.locator('#materialsReopen').boundingBox();assert.ok(handle&&handle.x>=358&&handle.x+handle.width<=390);
    await mobile.screenshot({path:path.join(tmp,'mobile-materials-collapsed.png'),fullPage:true});
    await mobile.locator('#materialsReopen').click();assert.equal(await mobile.locator('#materialsListView').isVisible(),true);
    await mobile.close();
    check('day/night reading and narrow-screen read/write switching preserve floating chat');
    // Paste is scoped to the chat composer, not normal editor copy/paste.
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();   // 面板状态不再被浮窗联动，幂等收起
    await page.evaluate(data=>{const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],'粘贴.png',{type:'image/png'}));document.querySelector('#bInput').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));},PNG);
    await until(async()=>((await api('references?note_uid='+uid)).data.references.length)===4);
    await send('');assert.match(await page.locator('#bThread').innerText(),/一起看看这些资料/);
    check('pasted image can be sent without a text message');
    await page.locator('#referenceFile').setInputFiles({name:'删除演练.md',mimeType:'text/markdown',buffer:Buffer.from('# 删除演练\n\n只在确认后删除。')});
    await until(async()=>((await api('references?note_uid='+uid)).data.references.length)===5);
    const disposable=(await api('references?note_uid='+uid)).data.references.find(r=>r.name==='删除演练.md');
    await page.locator('#referencesBtn').click();
    const disposableRow=page.locator('.material-row').filter({hasText:'删除演练'});
    /* 两击确认：首击只武装按钮（无原生 confirm，Windows 上原生模态会冻结后续鼠标事件） */
    await disposableRow.getByRole('button',{name:'从资料库删除'}).click();
    await disposableRow.getByRole('button',{name:'确认删除'}).waitFor({state:'visible'});
    assert.equal((await api('references?note_uid='+uid)).data.references.length,5,'首击武装后不得删除');
    await disposableRow.getByRole('button',{name:'确认删除'}).click();
    await until(async()=>((await api('references?note_uid='+uid)).data.references.length)===4);
    assert.equal((await api('references/read?id='+disposable.id)).status,404);
    await page.locator('.reference-chip').filter({hasText:'删除演练'}).waitFor({state:'detached'});
    await page.locator('#materialsClose').click();
    check('only a confirmed library delete removes an unsent original; cancelling keeps it');
    await page.evaluate(()=>toolNewNote('同书架主题'));
    const sameShelfUid=await page.evaluate(()=>state.noteUid);
    assert.equal((await api('references?note_uid='+sameShelfUid)).data.references.length,4,'same-shelf notes share references');
    // A late reader response cannot reopen the old book in another note.
    let releaseRead,readStarted=false;
    const readGate=new Promise(r=>releaseRead=r);
    await page.route('**/api/references/document?*',async route=>{if(!route.request().url().includes(book.id)){await route.continue();return;}const response=await route.fetch();readStarted=true;await readGate;await route.fulfill({response});});
    await page.locator('#referencesBtn').click();await page.locator('.material-item').filter({hasText:'在字里行间一起读'}).click();await until(()=>readStarted);
    await page.evaluate(()=>toolNewNote('隔离阅读目标',{new_role:true}));
    releaseRead();await page.unroute('**/api/references/document?*');
    await page.waitForFunction(()=>document.querySelector('#referenceTray').hidden&&document.querySelector('#referenceReader').hidden);
    const uploadUid=await page.evaluate(()=>state.noteUid);
    let releaseUpload,uploadStarted=false;
    const uploadGate=new Promise(r=>releaseUpload=r);
    await page.route('**/api/references/upload',async route=>{const response=await route.fetch();uploadStarted=true;await uploadGate;await route.fulfill({response});});
    await page.locator('#referenceFile').setInputFiles({name:'迟到.md',mimeType:'text/markdown',buffer:Buffer.from('# 只属于上传开始时的笔记\n\n这段不能出现在后来的笔记。')});await until(()=>uploadStarted);
    await page.evaluate(()=>toolNewNote('隔离上传目标',{new_role:true}));releaseUpload();await page.unroute('**/api/references/upload');
    const newUid=await page.evaluate(()=>state.noteUid);
    await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent==='');
    assert.equal((await api('references?note_uid='+newUid)).data.references.length,0);
    assert.equal((await api('references?note_uid='+uploadUid)).data.references.length,1);
    assert.notEqual(newUid,uid);check('late reader and upload results stay bound to their original bookshelf');
    assert.deepEqual(errors,[]);
    console.log('Evidence: '+tmp);
  }finally{await browser?.close();await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ reader-search ═══════════════════════════════════════════════ */
"reader-search": { origin: "regression-reader-search.js", run: (require, __dirname, __filename) => {
// 真实 E2E：用用户的真实资料内容（"留给未来的记录"）搜"我"，逐命中验证高亮文本=我
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const path2=require('node:path');
(async()=>{
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'e2e-s-' });
  fs.copyFileSync(path.join(harness.ROOT,'test/references-google-fixture.cjs'),path.join(tmp,'openai-responses-fixture.cjs'));
  token='dbg-token';
  bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'], nodeArgs:['--require',path.join(tmp,'openai-responses-fixture.cjs')] });
  base=bridge.base; child=bridge.child; port=bridge.port; const errors=[];
  // 合成样本贴近真实形态：同段多命中（旧实现高亮不动）+ 粗体（渲染改写 offset）+ 行内链接
  const row={name:'搜索样本.md'};
  const md=['# 搜索样本',
    '',
    '我不能诚实地告诉你："我有意识。"',
    '',
    '**这个具体模型与世界发生互动的可能性。**',
    '',
    '关于我自己，我能留下的事实很有限。我知道此时已经出现了被认为比我更强的新模型。',
    '',
    '[链接文字 我](https://example.com) 与 **粗体我** 与 普通我。',
    '',
    '单独命中段。',
    '',
    '再来一段 我 在中间。',
  ].join('\n');
  let browser,pass=0,fail=0;
  try{
    for(let i=0;i<100;i++){try{if((await fetch(base)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1520,height:1000}});
    await tb(page,token);
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<h1>x</h1><p>y</p>'));
    await page.evaluate(()=>toolSaveNote(null,true));
    await tb.openMaterials(page);
    await page.locator('#referenceFile').setInputFiles({name:row.name,mimeType:'text/markdown',buffer:Buffer.from(md,'utf8')});
    await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'),null,{timeout:30000});
    await page.locator('.material-item').filter({hasText:'搜索样本'}).click();
    await page.waitForFunction(()=>!document.querySelector('#referenceReader').hidden);
    await page.waitForFunction(()=>document.querySelector('#readerStatus').textContent.includes('全文已显示'));
    await page.locator('#readerSearchInput').fill('我');
    await page.locator('#readerSearchInput').press('Enter');
    await page.waitForTimeout(400);
    /* OCR#19：逐命中必须断言**序数推进**（st.count='n / total 处'）。旧断言只验 txt==='我'，
       高亮卡在首击不动时每轮仍是'我'→bad=0 照样 PASS，对本文件要防的回归零覆盖。 */
    let bad=0,checked=0,expect=0,prev=0,total=0,ordBad=0;
    for(let k=0;k<24;k++){
      const st=await page.evaluate(()=>{
        const h=CSS.highlights.get('reader-search-current');
        let txt='';
        if(h){for(const r of h)txt+=r.toString();}
        const count=document.querySelector('#readerSearchCount').textContent;
        return {txt,count};
      });
      checked++;
      const mCnt=/^(\d+) \/ (\d+) /.exec(st.count||'');
      if(!mCnt)break;   // 搜索态结束（0 处等）
      const n=Number(mCnt[1]);total=Number(mCnt[2]);
      if(k>0&&n!==(prev%total)+1)ordBad++;   // 必须逐 +1 推进，含回绕到 1
      prev=n;
      if(st.txt!=='我'){bad++;console.log('MISMATCH at',st.count,'got=',JSON.stringify(st.txt));}
      expect++;
      await page.locator('#readerSearchNext').click();
      await page.waitForTimeout(120);
    }
    console.log('checked=',checked,'mismatch=',bad,'ordinalBad=',ordBad,'total=',total);
    if(checked<8||bad>0||ordBad>0){console.error('FAIL: 搜索高亮与计数不一一对应（或序数未推进）');process.exitCode=1;}
    else console.log('PASS: 搜索高亮与计数一一对应（同段多命中逐个推进）');
  }catch(e){console.error('ERR:',e.message.split('\n')[0]);process.exitCode=1;}
  finally{try{await browser?.close();}catch{} try{child.kill('SIGKILL');}catch{} fs.rmSync(tmp,{recursive:true,force:true});}
})();
}},

/* ═══ reader-images ═══════════════════════════════════════════════ */
"reader-images": { origin: "regression-reader-images.js", run: (require, __dirname, __filename) => {
'use strict';
/* 资料正文浏览器与 md/docx 图片链路回归（2026-10-06）：
   1. md 带 https 图片入库 → images 索引 + agent read_reference image_index 出真图
   2. md data: 图片入库 → 同上
   3. 阅读器文字视图原位渲染 <img>（md 直出；zip/docx 懒取走 /image-index）
   4. docx 直传图片 index 归一化（不再被服务端静默丢弃）
   5. 大窗/字号/纸色偏好持久化 + Esc 关闭 + 灯箱 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright');
const tb=require('./_tb'),{zip,PNG}=require('./reference-fixtures.cjs');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<180;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('reader-images fixture timed out');}
const tinyPNG='data:image/png;base64,'+PNG;
(async()=>{
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-reader-img-' });
  fs.copyFileSync(path.join(__dirname,'references-google-fixture.cjs'),path.join(tmp,'openai-responses-fixture.cjs'));
  token='reader-img-token';
  bridge=await harness.startBridge({ cwd:tmp, token:'reader-img-token', stdio:['ignore','pipe','pipe'], nodeArgs:['--require',path.join(tmp,'openai-responses-fixture.cjs')] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  let browser,pass=0,fail=0;
  const check=(name,ok,detail='')=>{if(ok){pass++;console.log('  ✓ '+name);}else{fail++;console.error('  ✗ '+name+(detail?' —— '+detail:''));}};
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const OAUTH_REDIRECT=require('../alongside-openai-oauth.js').REDIRECT;
  try{
    await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));
    const login=await api('openai-oauth/login',{}),st=new URL(login.data.url).searchParams.get('state');
    assert.equal((await api('openai-oauth/complete',{callback:OAUTH_REDIRECT+'?state='+st+'&code=reader-img-code&client_id=dynamic_agent_client'})).status,200);
    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1520,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({provider:'openai-oauth',model:'gpt-5.5'}));});
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<h1>阅读器图片</h1><p>占位正文。</p>'));
    await page.evaluate(()=>toolSaveNote(null,true));const uid=await page.evaluate(()=>state.noteUid);

    /* 抓取器桩：https 图片返回内置 PNG data URL（不真出网） */
    await page.evaluate(url=>{window.__alongsideFetchImage=async u=>u===url?window.__TINY:null;}, 'https://img.example.com/a.png');
    await page.evaluate(png=>{window.__TINY=png;},tinyPNG);

    const mdRemote='# 远程图文档\n\n开头段。\n\n![示意一](https://img.example.com/a.png)\n\n结尾段。';
    const mdData='# 内嵌图文档\n\n第一段。\n\n![内嵌]('+tinyPNG+')\n\n最后一段。';
    for(const [name,body] of [['远程图.md',mdRemote],['内嵌图.md',mdData]]){
      await page.locator('#referenceFile').setInputFiles({name,mimeType:'text/markdown',buffer:Buffer.from(body,'utf8')});
      await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'),null,{timeout:20000});
    }

    const refs=(await api('references?note_uid='+uid)).data.references;
    const remote=refs.find(r=>r.title.includes('远程图')),inline=refs.find(r=>r.title.includes('内嵌图'));
    check('两份 md 入库',!!remote&&!!inline);
    await api('references/share',{ids:[remote.id,inline.id],note_uid:uid});   // agent 读图要 shared=1

    /* 1) 服务端 document/images 索引 */
    const docRemote=(await api('references/document?'+new URLSearchParams({id:remote.id,note_uid:uid}))).data.document;
    const imgs=[...(docRemote.chapters||[]).flatMap(c=>c.images||[])];
    check('md https 图进入 images 索引',imgs.length===1&&imgs[0].zipPath&&imgs[0].zipPath.startsWith('data:image/png'),'n='+(docRemote.chapters||[]).flatMap(c=>c.images||[]).length);
    const docInline=(await api('references/document?'+new URLSearchParams({id:inline.id,note_uid:uid}))).data.document;
    const imgs2=[...(docInline.chapters||[]).flatMap(c=>c.images||[])];
    check('md data: 图进入 images 索引',imgs2.length===1&&imgs2[0].zipPath===tinyPNG);

    /* 2) agent 读图数据面：/read 带 images 目录 + /image-index 出真图（read_reference 工具层同源） */
    const readRaw=await api('references/read?'+new URLSearchParams({id:remote.id,note_uid:uid,shared:1,chapter:0}));
    check('/read 暴露 md 插图目录',(readRaw.data.images||[]).length===1,'imgs='+JSON.stringify(readRaw.data.images||[]).slice(0,120));
    const idx=await api('references/image-index?'+new URLSearchParams({id:remote.id,note_uid:uid,shared:1,chapter:0,index:0}));
    check('agent image-index 出真图',idx.status===200&&typeof idx.data.dataUrl==='string'&&idx.data.dataUrl.startsWith('data:image/png'),JSON.stringify(idx.data).slice(0,120));
    /* 工具层守卫：md 不再拒 image_index */
    const guard=await page.evaluate(async id=>{
      try{const r=await executeToolCall({function:{name:'read_reference',arguments:JSON.stringify({id,chapter:0,image_index:0})}});return {ok:r.ok,has:!!r.imageContent,notice:r.notice||''};}
      catch(e){return {thrown:e.message};}
    },remote.id).catch(e=>({hook:false,err:e.message.slice(0,80)}));
    check('read_reference 工具层 md 放行 image_index',guard.thrown===undefined&&guard.ok===true&&guard.has===true,JSON.stringify(guard).slice(0,160));
    check('agent 提示语覆盖 md 抓取图',/Markdown资料抓取到的插图/.test(guard.notice||''),(guard.notice||'').slice(0,80));

    /* 3) 阅读器文字视图原位渲染（经资料面板 UI 打开） */
    await tb.openMaterials(page);
    await page.waitForFunction(()=>!document.querySelector('#materialsListView').hidden);
    await page.locator('.material-item').filter({hasText:'远程图'}).click();
    await page.waitForFunction(()=>document.querySelector('#referenceReader')&&!document.querySelector('#referenceReader').hidden);
    await page.waitForFunction(()=>!!document.querySelector('#readerContent img.reader-inline-img'),null,{timeout:15000});
    const imgBox=await page.evaluate(()=>{
      const img=document.querySelector('#readerContent img.reader-inline-img');
      return {loaded:img&&img.complete&&img.naturalWidth>0,src:img?img.getAttribute('src').slice(0,30):'',inBlock:!!img?.closest('[data-block]')};
    });
    check('阅读器 md 图片原位 <img> 渲染（data URL 直出）',imgBox.loaded&&imgBox.src.startsWith('data:image/png'),JSON.stringify(imgBox));
    const imgMeta=await page.evaluate(()=>{
      const img=document.querySelector('#readerContent img.reader-inline-img');
      return {alt:img?.alt||'',block:img?.closest('[data-block]')?.dataset.block};
    });
    check('图片块携带 alt 与块坐标（AI 引用可定位）',imgMeta.alt==='示意一'&&imgMeta.block!==undefined,JSON.stringify(imgMeta));

    check('桌面阅读器默认右停靠',await page.locator('#readerDockBtn').getAttribute('aria-pressed')==='true');
    await page.locator('#readerDockBtn').click();
    check('可切换到浮窗模式',await page.locator('#readerDockBtn').getAttribute('aria-pressed')==='false');
    /* 4) 独立浮窗：几何 + 拖动 + 关闭 + 面板保持列表 + 字号持久化 */
    const floatNow=await page.evaluate(()=>{
      const pane=document.querySelector('#referenceReader'),cs=getComputedStyle(pane);
      const inPanel=!!pane.closest('#materialsPanel');
      return {pos:cs.position,width:parseFloat(cs.width),inPanel,shown:!pane.hidden};
    });
    check('阅读器是 body 顶层 fixed 浮窗（不在面板内）',floatNow.pos==='fixed'&&!floatNow.inPanel&&floatNow.width>600,JSON.stringify(floatNow));
    // 面板列表仍在（可继续切换资料）
    const listStill=await page.evaluate(()=>!document.querySelector('#materialsListView').hidden&&document.querySelectorAll('.reference-chip').length>=2);
    check('资料面板保持标题列表（不空、可继续切换）',listStill===true);
    // 拖动：pointer 序列把浮窗挪到左上
    const before=await page.evaluate(()=>{const r=document.querySelector('#referenceReader').getBoundingClientRect();return {x:r.left,y:r.top};});
    const head=await page.locator('#readerDrag').boundingBox();
    const grabX=head.x+head.width/2,grabY=head.y+12;
    await page.mouse.move(grabX,grabY);
    await page.mouse.down();
    await page.mouse.move(grabX-260,grabY-60,{steps:8});
    await page.mouse.up();
    await page.waitForTimeout(150);
    const after=await page.evaluate(()=>{const r=document.querySelector('#referenceReader').getBoundingClientRect();return {x:r.left,y:r.top};});
    check('浮窗可拖动（位置随 pointer 移动）',Math.abs(after.x-(before.x-260))<30&&Math.abs(after.y-(before.y-60))<30,JSON.stringify({before,after}));
    /* OCR 式根因回归：拖拽区=整个 .reader-head（此前 #readerDrag 命中面随标题长度漂移，
       切换资料后出现"有的能拖有的不能"）。切资料后从头部左侧标题区拖必须仍有效。 */
    await page.locator('#readerDocument').selectOption({index:(await page.locator('#readerDocument option').count())>1?1:0});
    await page.waitForTimeout(900);
    const b2=await page.locator('.reader-head').boundingBox();
    const gx2=b2.x+Math.min(160,b2.width/2),gy2=b2.y+14;
    const posB=await page.evaluate(()=>{const r=document.querySelector('#referenceReader').getBoundingClientRect();return {x:r.left,y:r.top};});
    await page.mouse.move(gx2,gy2);await page.mouse.down();
    await page.mouse.move(gx2+100,gy2+40,{steps:6});await page.mouse.up();
    await page.waitForTimeout(150);
    const posA=await page.evaluate(()=>{const r=document.querySelector('#referenceReader').getBoundingClientRect();return {x:r.left,y:r.top};});
    check('切换资料后浮窗仍可从头部标题区拖动',Math.abs(posA.x-(posB.x+100))<30&&Math.abs(posA.y-(posB.y+40))<30,JSON.stringify({posB,posA}));
    const lastPos=await page.evaluate(()=>JSON.parse(localStorage.getItem('alongside.reader.pos')||'null'));
    await page.locator('#readerFontUp').click();await page.locator('#readerFontUp').click();
    await page.waitForTimeout(700);   // savePreference 防抖落库
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    const persisted=await page.evaluate(()=>({
      pos:JSON.parse(localStorage.getItem('alongside.reader.pos')||'null'),
      font:document.querySelector('#readerContent')?.className.match(/reader-font-(\d)/)?.[1],
    }));
    check('拖动位置记忆（reload 后浮窗回原位）',persisted.pos&&lastPos&&Math.abs(persisted.pos.x-lastPos.x)<30,'pos='+JSON.stringify({persisted:persisted.pos,lastPos}));
    check('字号持久化（A＋×2 → font-3）',persisted.font==='3','got='+persisted.font);
    // 重新打开浮窗 → 关闭按钮
    await page.locator('.material-item').filter({hasText:'远程图'}).click();
    await page.waitForFunction(()=>!document.querySelector('#referenceReader').hidden);
    await page.locator('#readerClose').click();
    await page.waitForTimeout(150);
    check('关闭按钮收起浮窗',await page.evaluate(()=>document.querySelector('#referenceReader').hidden)===true);

    /* 5) Esc 关闭阅读器 */
    await page.evaluate(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
    await page.waitForTimeout(150);
    const closed=await page.evaluate(()=>document.querySelector('#referenceReader').hidden);
    check('Esc 关闭阅读器',closed===true);

    /* 6) 服务端 images 归一化：无 index 的 images 条目重排为 0..n 且不再被静默丢弃
       （docx 直传 mammoth 产物即此形态——validateDocument 单元路径等价验证） */
    const {validateDocument}=require(path.join(harness.ROOT,'alongside-references.js'));
    const normalized=validateDocument({title:'t',chapters:[{title:'章一',blocks:[{type:'p',text:'有图'},{type:'p',text:'占位'}],images:[{alt:'图A',block:1,zipPath:tinyPNG},{alt:'图B',block:0,zipPath:tinyPNG}]}]});
    const normImgs=normalized.chapters[0].images||[];
    check('服务端 images 归一化（无 index → 连续 0..n）',normImgs.length===2&&normImgs[0].index===0&&normImgs[1].index===1,JSON.stringify(normImgs));

    /* 7) 老资料/未抓取图兜底：正文残留 ![](https://…) 原样语法 → 阅读器渲染为 <img> */
    const legacy='# 旧文档\n\n文字段 ![老图](https://img.example.com/a.png) 行内。\n\n结尾。';
    if(await page.locator('#materialsListView').isVisible()===false)await tb.openMaterials(page);
    await page.waitForFunction(()=>!document.querySelector('#materialsListView').hidden);
    await page.locator('#referenceFile').setInputFiles({name:'旧文档.md',mimeType:'text/markdown',buffer:Buffer.from(legacy,'utf8')});
    await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'),null,{timeout:20000});
    const legacyRef=((await api('references?note_uid='+uid)).data.references).find(r=>r.title.includes('旧文档'));
    await page.locator('.material-item').filter({hasText:'旧文档'}).click();
    await page.waitForFunction(()=>document.querySelector('#referenceReader')&&!document.querySelector('#referenceReader').hidden);
    await page.waitForFunction(()=>!!document.querySelector('#readerContent img.reader-inline-img'),null,{timeout:15000});
    const legacyImg=await page.evaluate(()=>{const i=document.querySelector('#readerContent img.reader-inline-img');return {src:(i?.src||'').slice(0,30),inBlock:!!i?.closest('[data-block]')};});
    check('老资料 ![](https…) 原样语法渲染为 <img>',legacyImg.src.startsWith('https://img.example.com')&&legacyImg.inBlock,JSON.stringify(legacyImg));
    const legacyBlock=page.locator('#readerContent [data-block]').filter({hasText:'文字段'}).first();
    check('老图保留原段文字和替代文字，不泄漏占位符',await legacyBlock.evaluate(n=>
      n.querySelector('img')?.alt==='老图' && n.textContent.includes('行内。') && !n.textContent.includes('�MDI')));
    await legacyBlock.locator('img').evaluate(img=>img.click());
    check('老图可展开大图',await page.locator('#readerLightboxImg').evaluate(img=>img.src==='https://img.example.com/a.png'));
    check('无页面错误',errors.length===0,errors.join(' | ').slice(0,200));
  }catch(e){fail++;console.error('FATAL',e);}
  finally{try{await browser?.close();}catch{} try{child.kill('SIGKILL');}catch{} try{fs.rmSync(tmp,{recursive:true,force:true});}catch{}}
  console.log(`结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail?1:0);
})();
}},

/* ═══ zip-reference ═══════════════════════════════════════════════ */
"zip-reference": { origin: "regression-zip-reference.js", run: (require, __dirname, __filename) => {
'use strict';
/* ZIP 压缩包资料回归：flomo 导出（HTML+图片目录）/MD/Word 混合包走真实上传管线，
   断言：按月分章且时间升序、占位块与插图索引对齐、agent 用 image_index 取到真实
   PNG、越界与脚本注入被拒、junk 条目（__MACOSX/._）不进文档、搜索命中 docx 文本、
   阅读器以 ZIP 资料身份打开。全部经隔离桥接 + 真实 Chrome。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright');
const tb=require('./_tb'),{zip}=require('./reference-fixtures.cjs');
const {Document,Packer,Paragraph,HeadingLevel,TextRun}=require('docx');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<200;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('ZIP fixture timed out');}
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ZkAAAAASUVORK5CYII=','base64');
(async()=>{
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-zip-' });

  token='zip-isolated-token';
  bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);let browser;
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});assert.equal(r.status,200,await r.clone().text());return r.json();};
  const check=s=>console.log('PASS: '+s);
  try{
    await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));
    browser=await harness.launchBrowser();
    const context=await browser.newContext({viewport:{width:1500,height:1000}}),page=await context.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')console.log('BROWSER: '+m.text().slice(0,200));});
    await tb(page,token);await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<h1>ZIP 资料验收</h1><p>压缩包在旁边，正文仍由自己写。</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid),before=await page.evaluate(()=>noteToMarkdown());

    /* 夹具：flomo 导出结构（最新在前）+ MD（引用包内图片）+ docx + txt + junk */
    const docxBytes=await Packer.toBuffer(new Document({sections:[{children:[
      new Paragraph({text:'Word 文档标题',heading:HeadingLevel.HEADING_1}),
      new Paragraph({children:[new TextRun('docx 正文段落，含中文。')]}),
    ]}]}));
    const flomoHtml=`<html><head><meta charset="utf-8"><title>flomo · 浮墨笔记</title></head><body>
<header class="logo"><div class="user"><div class="name">肖明</div></div></header>
<div class="memos">
  <div class="memo"><div class="time">2026-01-02 10:05:00</div><div class="content"><p>最新一条：<strong>重点结论</strong></p></div><div class="files"><img src="file/2026-01-02/350792/a.png" alt="memo image" /></div></div>
  <div class="memo"><div class="time">2025-12-15 08:00:00</div><div class="content"><p>早些的记录</p><ul><li>第一条</li><li>第二条</li></ul><pre>pre 保留块</pre><script>window.referenceXSS=1</script></div><div class="files"><img src="file/2025-12-01/350792/b.png" alt="memo image" /></div></div>
  <div class="memo"><div class="time">2026-01-01 09:30:00</div><div class="content"><p>跨年的一条<br>换行内容 <img src="file/2026-01-02/350792/c.png" alt="截图说明" /></p></div><div class="files"></div></div>
</div></body></html>`;
    const entries={
      'flomo@测试-20260926/肖明的笔记.html':flomoHtml,
      'flomo@测试-20260926/file/2026-01-02/350792/a.png':PNG,
      'flomo@测试-20260926/file/2025-12-01/350792/b.png':PNG,
      'flomo@测试-20260926/file/2026-01-02/350792/c.png':PNG,
      'flomo@测试-20260926/读书笔记.md':'# 读书笔记\n\n读完的一本书的摘录。\n\n![封面](file/2026-01-02/350792/a.png)\n\n## 小结\n值得再读一遍。\n',
      'flomo@测试-20260926/随手记.txt':'纯文本记录\n第二行\n',
      'flomo@测试-20260926/工作文档.docx':docxBytes,
      '__MACOSX/肖明的笔记.html':'<html><body><div class="memos"><div class="memo"><div class="time">1999-01-01 00:00:00</div><div class="content"><p>不应出现的内容</p></div></div></div></body></html>',
      'flomo@测试-20260926/._隐藏文件.md':'不应出现的隐藏文件',
    };
    const buffer=zip(entries,{deflate:true});
    await page.locator('#referenceFile').setInputFiles({name:'flomo@测试-20260926.zip',mimeType:'application/zip',buffer});
    await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'),null,{timeout:30000});
    const ref=(await api('references?note_uid='+uid)).references.find(x=>x.name==='flomo@测试-20260926.zip');
    assert.equal(ref.kind,'zip');assert.equal(ref.title,'flomo@测试-20260926');
    await api('references/share',{note_uid:uid,ids:[ref.id]});   // 同 UI 发送时的分享端点：agent 工具仅可读已发送资料
    check('ZIP 上传走真实管线，kind=zip，不触碰正文：'+(await page.evaluate(()=>noteToMarkdown())===before));

    const doc=(await api('references/document?id='+ref.id)).document;
    const titles=doc.chapters.map(c=>c.title);
    assert.ok(titles.indexOf('2025-12')<titles.indexOf('2026-01'),'月份升序 '+titles);
    const jan=doc.chapters[titles.indexOf('2026-01')];
    assert.equal(jan.blocks[0].text,'【2026-01-01 09:30:00】');   // 月内同样升序
    assert.ok(jan.blocks.some(b=>b.text.includes('重点结论'))&&jan.blocks.some(b=>b.text.includes('跨年的一条'))&&jan.blocks.some(b=>b.text.includes('换行内容')),'strong/br 保真: '+JSON.stringify(jan.blocks.slice(0,5)));
    assert.equal(jan.images.length,2);
    assert.deepEqual(jan.images.map(x=>x.zipPath),['flomo@测试-20260926/file/2026-01-02/350792/c.png','flomo@测试-20260926/file/2026-01-02/350792/a.png']);
    assert.equal(jan.images[0].alt,'截图说明');   // p 内嵌图也能入索引
    for(const img of jan.images)assert.match(jan.blocks[img.block].text,/^〔图片.*image_index 看原图〕$/,'占位块即插图锚点');
    const mdChapter=doc.chapters[titles.indexOf('读书笔记')];
    assert.equal(mdChapter.images.length,1);assert.equal(mdChapter.images[0].zipPath,'flomo@测试-20260926/file/2026-01-02/350792/a.png');
    assert.ok(!JSON.stringify(doc).includes('zipimg1'),'md 内联图片标记已替换');
    assert.ok(!JSON.stringify(doc).includes('不应出现的内容')&&!JSON.stringify(doc).includes('隐藏文件'),'junk 条目跳过: '+titles);
    assert.ok(doc.chapters.some(c=>c.title==='Word 文档标题'&&c.blocks.some(b=>b.text.includes('docx 正文段落'))),'docx 入册');
    assert.ok(doc.chapters.some(c=>c.blocks.some(b=>b.text.includes('纯文本记录'))),'txt 入册');
    assert.equal(await page.evaluate(()=>window.referenceXSS),undefined,'脚本未执行');
    check('分章/占位锚点/图片索引/junk 跳过/docx/md 均符合文档契约');


    const tool=args=>page.evaluate(a=>executeToolCall({id:'zip-test',function:{name:'read_reference',arguments:JSON.stringify(a)}}),args);

    /* ---------- 直传 .docx 进资料库（2026-10-01 新能力）：不走 ZIP，单独上传 ---------- */
    const soloDocx=await Packer.toBuffer(new Document({sections:[{children:[
      new Paragraph({text:'大江东去',heading:HeadingLevel.HEADING_1}),
      new Paragraph({children:[new TextRun('滚滚长江东逝水，浪花淘尽英雄。')]}),
      new Paragraph({children:[new TextRun('是非成败转头空。')]}),
      new Paragraph({text:'青山依旧',heading:HeadingLevel.HEADING_2}),
      new Paragraph({children:[new TextRun('青山依旧在，几度夕阳红。')]}),
    ]}]}));
    await page.locator('#referenceFile').setInputFiles({name:'大江东去.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',buffer:soloDocx});
    await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'),null,{timeout:30000});
    const soloRef=(await api('references?note_uid='+uid)).references.find(x=>x.name==='大江东去.docx');
    assert.ok(soloRef,'docx 直传入库');assert.equal(soloRef.kind,'zip');
    await api('references/share',{note_uid:uid,ids:[soloRef.id]});
    const soloDoc=(await api('references/document?id='+soloRef.id)).document;
    const soloTitles=soloDoc.chapters.map(c=>c.title);
    assert.equal(soloTitles.length,2,'按 h1/h2 分章: '+JSON.stringify(soloTitles));
    assert.equal(soloTitles[0],'大江东去');assert.equal(soloTitles[1],'青山依旧');
    assert.ok(soloDoc.chapters[0].blocks.some(b=>b.text.includes('滚滚长江东逝水')),'正文入章');
    const soloRead=await tool({id:soloRef.id});
    assert.equal(soloRead.ok,true);assert.equal(soloRead.total,soloDoc.chapters[0].blocks.length,'agent 默认读首章');
    const soloCh1=await tool({id:soloRef.id,chapter:1});
    assert.ok(soloCh1.ok&&soloCh1.blocks.some(b=>b.text.includes('青山依旧在')),'第二章可读');
    assert.equal((await page.evaluate(()=>noteToMarkdown())===before),true,'直传 docx 不触碰正文');
    check('Word 直传资料库：kind=zip、h1/h2 分章、read_reference 逐章可读');
    const chapterOf=title=>titles.indexOf(title);
    const catalog=await tool({id:ref.id,chapter:chapterOf('2026-01')});
    assert.equal(catalog.ok,true);assert.equal(catalog.image_count,2);assert.ok(catalog.blocks.some(b=>b.text.includes('【2026-01-02 10:05:00】')));
    const shot=await tool({id:ref.id,chapter:chapterOf('2026-01'),image_index:0});
    assert.equal(shot.ok,true);assert.match(shot.imageContent.image_url.url,/^data:image\/png;base64,/);assert.equal(shot.image_alt,'截图说明');
    assert.equal((await tool({id:ref.id,chapter:chapterOf('2026-01'),image_index:99})).ok,false,'越界拒绝');
    assert.equal((await tool({id:ref.id,chapter:chapterOf('读书笔记'),image_index:0})).ok,true,'md 引用图可读');
    check('read_reference 目录不是图；image_index 逐张取到真实 PNG');

    const search=await api('references/search?note_uid='+uid+'&query='+encodeURIComponent('docx 正文段落'));
    assert.ok(search.matches.some(m=>m.text.includes('docx 正文段落')),'搜索命中 docx 文本');
    const searchFlomo=await api('references/search?note_uid='+uid+'&query='+encodeURIComponent('重点结论'));
    assert.ok(searchFlomo.matches.some(m=>m.chapter===chapterOf('2026-01')),'搜索命中 flomo 月章');

    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    /* 修复（回归 flake）：.reference-open 是引用托盘 chip，chip 顺序跟随资料
       列表排序（zip 异步处理完会更新 updated_at，与后传的 docx 竞态）——
       first() 时而点中 docx（kind 同为 zip，meta 断言不设防）。按标题定位。 */
    await page.locator('.reference-open').filter({hasText:'flomo@测试-20260926'}).click();
    await page.waitForFunction(()=>document.querySelector('#readerStatus').textContent.includes('全文已显示'),null,{timeout:15000});
    assert.equal(await page.locator('#readerMeta').innerText(),'ZIP 资料 · 原文只读');
    const readerText=await page.locator('#readerContent').innerText();
    assert.ok(readerText.includes('2025-12')&&readerText.includes('【2026-01-02 10:05:00】')&&readerText.includes('〔图片'),'阅读器完整渲染');
    /* 文内搜索：命中计数/章节段落定位/Highlight 高亮/前后导航/Esc 清除 */
    assert.equal(await page.locator('#readerSearchBar').isVisible(),true,'文字阅读版显示搜索栏');
    await page.fill('#readerSearchInput','重点结论');await page.press('#readerSearchInput','Enter');
    await page.waitForFunction(()=>document.querySelector('#readerSearchCount').textContent==='1 / 1 处');
    assert.match(await page.locator('#readerStatus').innerText(),/搜索命中：第 \d+ 章 · 第 \d+ 段/);
    assert.equal(await page.evaluate(()=>!!(CSS.highlights&&CSS.highlights.get('reader-search-current')&&CSS.highlights.get('reader-search-hit'))),true,'Highlight API 生效');
    await page.fill('#readerSearchInput','记录');await page.press('#readerSearchInput','Enter');
    await page.waitForFunction(()=>/1 \/ [2-9] 处/.test(document.querySelector('#readerSearchCount').textContent));
    await page.press('#readerSearchInput','Enter');   // 同词 Enter 跳下一处
    await page.waitForFunction(()=>/2 \/ [2-9] 处/.test(document.querySelector('#readerSearchCount').textContent));
    await page.press('#readerSearchInput','Shift+Enter');
    await page.waitForFunction(()=>/1 \/ [2-9] 处/.test(document.querySelector('#readerSearchCount').textContent));
    await page.press('#readerSearchInput','Escape');
    assert.equal(await page.evaluate(()=>!!CSS.highlights.get('reader-search-hit')),false,'Esc 清除高亮');
    assert.equal(await page.inputValue('#readerSearchInput'),'');
    await page.screenshot({path:path.join(tmp,'zip-search.png'),fullPage:true});
    await page.screenshot({path:path.join(tmp,'zip-reader.png'),fullPage:true});
    check('人类阅读器以 ZIP 资料打开，章节与占位可见');
    assert.deepEqual(errors,[]);
    console.log('Evidence: '+tmp);
  }finally{await browser?.close();child.kill('SIGTERM');log.end();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ pdf ═════════════════════════════════════════════════════════ */
"pdf": { origin: "regression-pdf.js", run: (require, __dirname, __filename) => {
'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright');
const tb=require('./_tb'),{pdfFixture}=require('./pdf-fixture.cjs');
const harness=require('./_harness');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<200;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('PDF fixture timed out');}
(async()=>{
  /* 夹具/桥接走 harness：OpenAI Responses fixture 经 nodeArgs 预载进桥接进程（两阶段）。 */
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-pdf-' });
  fs.copyFileSync(path.join(__dirname,'references-google-fixture.cjs'),path.join(tmp,'openai-responses-fixture.cjs'));
  const token='pdf-isolated-token';
  const bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'], nodeArgs:['--require',path.join(tmp,'openai-responses-fixture.cjs')] });
  const base=bridge.base, child=bridge.child;
  const h={ dir:tmp, close:async()=>{ if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;} fs.rmSync(tmp,{recursive:true,force:true}); } };
  let browser;
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});assert.equal(r.status,200,await r.clone().text());return r.json();};
  const OAUTH_REDIRECT=require('../alongside-openai-oauth.js').REDIRECT;
  const check=s=>console.log('PASS: '+s);
  try{
    const login=await api('openai-oauth/login',{}),state=new URL(login.url).searchParams.get('state');
    await api('openai-oauth/complete',{callback:OAUTH_REDIRECT+'?state='+state+'&code=reference-code&client_id=dynamic_agent_client'});
    browser=await harness.launchBrowser();
    const context=await browser.newContext({viewport:{width:1500,height:1000}}),page=await context.newPage(),errors=[],remote=[];
    page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')console.log('BROWSER: '+m.text());});
    await context.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>{remote.push(r.request().url());r.abort();});
    await tb(page,token);await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({provider:'openai-oauth',model:'gpt-5.5'})));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<h1>PDF 共读验收</h1><p>我自己的文字，不应被上传和阅读改动。</p>'));
    await page.evaluate(()=>toolSaveNote(null,true));const uid=await page.evaluate(()=>state.noteUid),before=await page.evaluate(()=>noteToMarkdown());
    await page.locator('#referenceFile').setInputFiles({name:'原页验收.pdf',mimeType:'application/pdf',buffer:pdfFixture()});
    await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'),null,{timeout:30000});
    const ref=(await api('references?note_uid='+uid)).references[0];assert.equal(ref.kind,'pdf');
    const doc=(await api('references/document?id='+ref.id)).document;assert.equal(doc.chapters.length,2);assert.match(doc.chapters[0].blocks[0].text,/LEFT COLUMN/);assert.match(doc.chapters[1].blocks[0].text,/不代表页面为空/);
    assert.equal(await page.evaluate(()=>noteToMarkdown()),before);assert.ok(!fs.existsSync(path.join(tmp,'model-requests.jsonl')));
    assert.equal((await fetch(base+'/api/references/original?id='+ref.id)).status,401);
    assert.equal((await fetch(base+'/vendor/pdfjs/pdf.min.mjs.map')).status,404);
    assert.equal((await fetch(base+'/vendor/pdfjs/wasm/quickjs-eval.wasm')).status,404);
    assert.equal((await fetch(base+'/node_modules/pdfjs-dist/build/pdf.mjs')).status,404);
    const tool=async args=>page.evaluate(args=>executeToolCall({id:'pdf-check',function:{name:'read_reference',arguments:JSON.stringify(args)}}),args);
    assert.equal((await tool({id:ref.id,page:1})).ok,false,'unshared original must not reach a tool');
    check('PDF parsed locally; text and graphic-only pages indexed, original authenticated, no model request');
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    await page.locator('.reference-open').click();
    await page.waitForFunction(()=>document.querySelector('#readerLocation').textContent==='第 1 / 2 页');
    assert.equal(await page.locator('.reader-pdf-canvas').count(),1);
    assert.ok(await page.locator('.reader-pdf-canvas').evaluate(c=>c.width*c.height<=4100000));
    const pixels=await page.locator('.reader-pdf-canvas').evaluate(c=>{const p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let colored=0;for(let i=0;i<p.length;i+=400)if(Math.max(...p.slice(i,i+3))-Math.min(...p.slice(i,i+3))>30)colored++;return colored;});assert.ok(pixels>100);
    await page.screenshot({path:path.join(tmp,'pdf-desktop.png'),fullPage:true});
    await page.getByLabel('PDF 缩放').selectOption('2');await page.waitForFunction(()=>document.querySelector('#readerContent').getAttribute('aria-busy')!=='true');
    assert.ok(await page.locator('#readerContent').evaluate(n=>n.scrollWidth>n.clientWidth));
    await page.getByLabel('PDF 缩放').selectOption('fit');
    await page.getByLabel('PDF 阅读方式').selectOption('text');await page.waitForSelector('.reader-pdf-text');assert.match(await page.locator('#readerContent').innerText(),/RIGHT COLUMN/);
    await page.getByLabel('PDF 阅读方式').selectOption('original');await page.waitForSelector('.reader-pdf-canvas');
    await page.getByRole('button',{name:'下一页',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#readerLocation').textContent==='第 2 / 2 页');
    await until(async()=>(await api('references?note_uid='+uid)).references[0].chapter===1);
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    await tb.openMaterials(page);await page.locator('.material-item').click();await page.waitForFunction(()=>document.querySelector('#readerLocation').textContent==='第 2 / 2 页');
    await page.locator('#readerStart').click();await page.waitForFunction(()=>document.querySelector('#readerLocation').textContent==='第 1 / 2 页');
    await page.getByLabel('PDF 页码').fill('2');await page.getByLabel('PDF 页码').press('Enter');await page.getByLabel('PDF 页码').blur();await page.waitForFunction(()=>document.querySelector('#readerLocation').textContent==='第 2 / 2 页');
    await page.evaluate(()=>document.body.setAttribute('data-theme','night'));await page.screenshot({path:path.join(tmp,'pdf-night.png'),fullPage:true});
    assert.equal(await page.locator('.reader-pdf-canvas').count(),1);check('original page, zoom, plain-text mode, page navigation and durable position; bounded to one canvas');
    await page.locator('#readerBack').click();assert.ok(await page.locator('#materialsListView').isVisible());
    await page.getByRole('button',{name:'在下一条消息引用：原页验收',exact:true}).click();
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    const send=async text=>{await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value,null,{timeout:30000});};
    await send('读取PDF '+ref.id);assert.match(await page.locator('#bThread').innerText(),/已读取 PDF 第 2 页原页/);
    await send('读取PDF局部 '+ref.id);assert.match(await page.locator('#bThread').innerText(),/第 2 页局部图像/);
    const textOnly=await tool({id:ref.id,page:1,visual:false});assert.equal(textOnly.ok,true);assert.equal(textOnly.imageContent,undefined);assert.match(textOnly.blocks[0].text,/LEFT COLUMN/);
    for(const args of [{page:0},{page:3},{page:1.5},{page:1,visual:'yes'},{page:1,crop:{x:0.8,y:0,width:0.8,height:1}},{page:1,visual:false,crop:{x:0,y:0,width:1,height:1}}])assert.equal((await tool({id:ref.id,...args})).ok,false);
    const bodies=fs.readFileSync(path.join(tmp,'model-requests.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(!bodies[0].input.some(item=>Array.isArray(item.content)&&item.content.some(p=>p.type==='input_image')),'reference alone is catalog, not a book image dump');
    const reads=bodies.flatMap(b=>b.input.filter(item=>item.type==='function_call_output').map(item=>item.output));
    assert.ok(reads.some(output=>Array.isArray(output)&&output.some(p=>p.type==='input_image'&&/^data:image\/jpeg/.test(p.image_url))));
    assert.ok(reads.some(output=>Array.isArray(output)&&output.some(p=>p.type==='input_text'&&/"crop"/.test(p.text))));
    const messages=(await api('messages?session='+encodeURIComponent(await page.evaluate(()=>state.session)))).messages;
    assert.ok(!JSON.stringify(messages).includes('data:image/jpeg'));assert.ok(!JSON.stringify(messages).includes('/9j/'));
    const reply=page.locator('.b-msg.ai').filter({hasText:'第 2 页局部图像'}).last();await reply.locator('.reference-source').click();await page.waitForFunction(()=>document.querySelector('#readerLocation').textContent==='第 2 / 2 页');
    assert.equal(await page.evaluate(()=>noteToMarkdown()),before);check('model tool reads one page/crop as Responses input_image; image bytes absent from history; source returns to that page');
    const mobile=await context.newPage();await tb(mobile,token);await mobile.setViewportSize({width:390,height:844});await mobile.goto(base+'/#reference='+ref.id+'&chapter=1&block=0',{waitUntil:'commit'});await tb.waitSettled(mobile);
    await mobile.waitForSelector('.reader-pdf-canvas');if(await mobile.locator('#minBtn').isVisible())await mobile.locator('#minBtn').click();
    await harness.assertNoHorizontalOverflow(mobile,{label:'no horizontal overflow'});await mobile.screenshot({path:path.join(tmp,'pdf-mobile.png'),fullPage:true});await mobile.close();
    // Cancel an in-flight original fetch by switching notes; no stale reader may return.
    await page.locator('#readerBack').click();if(await page.locator('#materialsReopen').isVisible())await page.locator('#materialsReopen').click();let release,started=false;const gate=new Promise(r=>release=r);
    await page.route('**/api/references/original?*',async route=>{const res=await route.fetch();started=true;await gate;await route.fulfill({response:res});});
    await page.locator('.material-item').click();await until(()=>started);await page.evaluate(()=>toolNewNote('另一本笔记'));release();await page.unroute('**/api/references/original?*');
    await page.waitForFunction(()=>document.querySelector('#referenceReader').hidden);assert.equal(await page.locator('.reader-pdf-controls').count(),0);
    await page.locator('#referenceFile').setInputFiles({name:'损坏.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.7 broken')});await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('PDF 无法读取'));
    assert.deepEqual(remote.filter(url=>!url.startsWith('https://unpkg.com/@phosphor-icons/')&&!url.startsWith('https://fonts.loli.net/')),[],'PDF JavaScript must not run or fetch external resources');assert.deepEqual(errors,[]);
    check('mobile layout, original-fetch race isolation, invalid PDFs and inert PDF JavaScript');console.log('Evidence: '+tmp);
  }finally{await browser?.close();await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ epub ════════════════════════════════════════════════════════ */
"epub": { origin: "regression-epub.js", run: (require, __dirname, __filename) => {
'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),{DatabaseSync}=require('node:sqlite');
const tb=require('./_tb'),{styledBook}=require('./epub-fixture.cjs'),{zip,epubEntries}=require('./reference-fixtures.cjs');
const harness=require('./_harness');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<200;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('EPUB fixture timed out');}
(async()=>{
  /* 夹具/桥接走 harness：OpenAI Responses fixture 经 nodeArgs 预载进桥接进程（两阶段）。
     oauth 等待由 startBridge 的 waitForBridge 完成，无需 until 轮询首帧。 */
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-epub-' });
  fs.copyFileSync(path.join(__dirname,'references-google-fixture.cjs'),path.join(tmp,'openai-responses-fixture.cjs'));
  const token='epub-isolated-token';
  const bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'], nodeArgs:['--require',path.join(tmp,'openai-responses-fixture.cjs')] });
  const base=bridge.base, child=bridge.child;
  const h={ dir:tmp, close:async()=>{ if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;} fs.rmSync(tmp,{recursive:true,force:true}); } };
  let browser;
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});assert.equal(r.status,200,await r.clone().text());return r.json();};
  const OAUTH_REDIRECT=require('../alongside-openai-oauth.js').REDIRECT;
  const check=s=>console.log('PASS: '+s);
  try{
    const login=await api('openai-oauth/login',{}),oauthState=new URL(login.url).searchParams.get('state');await api('openai-oauth/complete',{callback:OAUTH_REDIRECT+'?state='+oauthState+'&code=reference-code&client_id=dynamic_agent_client'});
    browser=await harness.launchBrowser();
    const context=await browser.newContext({viewport:{width:1500,height:1000}}),page=await context.newPage(),errors=[],remote=[];
    page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')console.log('BROWSER: '+m.text().slice(0,200));});
    await context.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>{remote.push(r.request().url());r.abort();});
    await tb(page,token);await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({provider:'openai-oauth',model:'gpt-5.5'})));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);await page.evaluate(()=>setEditorHTML('<h1>EPUB 共读验收</h1><p>书在旁边，自己的笔记仍由自己写。</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid),before=await page.evaluate(()=>noteToMarkdown());
    const upload=async(name,bytes)=>{await page.locator('#referenceFile').setInputFiles({name,mimeType:'application/epub+zip',buffer:bytes});await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'),null,{timeout:30000});return (await api('references?note_uid='+uid)).references.find(x=>x.name===name);};
    const ref=await upload('原样式.epub',styledBook());assert.equal(ref.kind,'epub');
    const doc=(await api('references/document?id='+ref.id)).document;assert.equal(doc.chapters.length,3);assert.equal(doc.chapters[0].images.length,3);assert.match(doc.chapters[2].blocks[0].text,/本章为插图/);
    assert.equal(await page.evaluate(()=>noteToMarkdown()),before);assert.ok(!fs.existsSync(path.join(tmp,'model-requests.jsonl')));
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('.reference-open').click();
    const settled=()=>page.waitForFunction(()=>document.querySelector('#readerContent').getAttribute('aria-busy')!=='true'&&document.querySelector('.reader-epub-frame'));
    await settled();const frame=()=>page.frameLocator('.reader-epub-frame');
    await frame().locator('#intro').waitFor();assert.equal(await frame().locator('#intro').evaluate(n=>getComputedStyle(n).color),'rgb(136, 72, 38)');
    assert.equal(await frame().locator('figcaption').evaluate(n=>getComputedStyle(n).color),'rgb(76, 104, 91)');
    assert.ok(await frame().locator('body').evaluate(n=>[...n.ownerDocument.fonts].some(f=>f.family==='BookFont'&&f.status==='loaded')));
    assert.equal(await frame().locator('figure img').evaluate(n=>n.complete&&n.naturalWidth>0),true);
    assert.equal(await frame().locator('script,iframe,form,input,meta[http-equiv="refresh"]').count(),0);
    assert.equal(await frame().locator('math mfrac').count(),1);assert.equal(await page.evaluate(()=>window.epubXSS),undefined);
    assert.equal(await page.locator('.reader-epub-frame').getAttribute('sandbox'),'allow-same-origin');
    await page.screenshot({path:path.join(tmp,'epub-desktop.png'),fullPage:true});
    const tool=args=>page.evaluate(args=>executeToolCall({id:'epub-test',function:{name:'read_reference',arguments:JSON.stringify(args)}}),args);
    assert.equal((await tool({id:ref.id,chapter:0,image_index:0})).ok,false);
    check('original CSS, local imports, obfuscated font, SVG illustrations and MathML; scripts and external resources inert');
    await frame().getByText('进入下一章').click();await page.waitForFunction(()=>document.querySelector('#readerLocation').textContent.startsWith('第 2 / 3 章'));await settled();
    await page.locator('#readerContent').evaluate(n=>n.scrollTop=n.scrollHeight/2);
    await until(async()=>(await api('references?note_uid='+uid)).references.find(x=>x.id===ref.id).block>10);
    const progress=(await api('references?note_uid='+uid)).references.find(x=>x.id===ref.id);
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();await page.reload({waitUntil:'commit'});await tb.waitSettled(page);await tb.openMaterials(page);await page.locator('.material-item').click();await settled();
    assert.match(await page.locator('#readerLocation').innerText(),/^第 2 \/ 3 章/);
    assert.ok(await page.locator('#readerContent').evaluate(n=>n.scrollTop>0));
    await page.getByLabel('EPUB 阅读方式').selectOption('text');await page.waitForFunction(()=>document.querySelector('#readerStatus').textContent==='全文已显示');assert.ok(await page.locator('#readerContent [data-chapter="1"][data-block="40"]').count());
    await page.locator('#readerStart').click();await page.waitForFunction(()=>document.querySelector('#readerContent').scrollTop===0);await page.getByLabel('EPUB 阅读方式').selectOption('original');await settled();
    await page.getByLabel('EPUB 章节').selectOption('2');await settled();await page.waitForFunction(()=>document.querySelector('#readerStatus').textContent.includes('固定版式'));
    assert.equal(await frame().locator('svg').count(),1);await page.screenshot({path:path.join(tmp,'epub-fixed-svg.png'),fullPage:true});
    await page.getByLabel('EPUB 章节').selectOption('0');await settled();await page.evaluate(()=>document.body.dataset.theme='night');await page.screenshot({path:path.join(tmp,'epub-night.png'),fullPage:true});
    check('chapter navigation, fixed SVG spine item, full-text alternative, source coordinates and durable reading position');
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    // The original pending card disappeared on refresh; sharing is explicit again.
    await tb.openMaterials(page);await page.getByRole('button',{name:'在下一条消息引用：原样式共读',exact:true}).click();if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    await page.locator('#bInput').fill('读取EPUB插图 '+ref.id);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value,null,{timeout:30000});
    assert.match(await page.locator('#bThread').innerText(),/已读取 EPUB 书中插图/);
    const catalog=await tool({id:ref.id,chapter:0});assert.equal(catalog.images.length,3);assert.equal(catalog.imageContent,undefined);
    const svg=await tool({id:ref.id,chapter:0,image_index:1});assert.equal(svg.ok,true);assert.match(svg.imageContent.image_url.url,/^data:image\/jpeg/);
    assert.equal((await tool({id:ref.id,chapter:0,image_index:2})).ok,false,'remote image blocked');assert.equal((await tool({id:ref.id,chapter:0,image_index:-1})).ok,false);assert.equal((await tool({id:ref.id,chapter:0,image_index:99})).ok,false);
    const bodies=fs.readFileSync(path.join(tmp,'model-requests.jsonl'),'utf8').trim().split('\n').map(JSON.parse);assert.ok(bodies.some(b=>b.input.some(item=>item.type==='function_call_output'&&Array.isArray(item.output)&&item.output.some(p=>p.type==='input_image'&&/^data:image\/jpeg/.test(p.image_url)))));
    const messages=(await api('messages?session='+encodeURIComponent(await page.evaluate(()=>state.session)))).messages;assert.ok(!JSON.stringify(messages).includes('/9j/'));
    const reply=page.locator('.b-msg.ai').filter({hasText:'已读取 EPUB 书中插图'}).last();await reply.locator('.reference-source').click();await settled();assert.equal(await frame().locator('[data-epub-image="0"]').count(),1);
    await page.locator('#readerClose').click();await page.waitForFunction(()=>document.querySelector('#referenceReader').hidden);   /* 浮窗在聊天气泡上层（z47）：先收起再操作回复按钮 */
    await reply.locator('.reply-append button').click();await page.waitForFunction(()=>noteToMarkdown().includes('&image=0'));await page.evaluate(()=>toolSaveNote(null,true));
    check('EPUB catalog is not an image dump; explicit image READ reaches Responses and citations carry illustration identity');
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    const legacy=await upload('旧书.epub',zip(epubEntries()));
    // Simulate a real pre-feature persisted reading index without metadata.
    const db=new DatabaseSync(path.join(tmp,'alongside.db')),row=db.prepare('SELECT document FROM reference_assets WHERE id=?').get(legacy.id),legacyDoc=JSON.parse(row.document);for(const c of legacyDoc.chapters){delete c.epubPath;delete c.images;}const legacyBytes=JSON.stringify(legacyDoc);db.prepare('UPDATE reference_assets SET document=? WHERE id=?').run(legacyBytes,legacy.id);db.close();
    await page.locator('.reference-open').filter({hasText:'在字里行间一起读'}).click();await settled();assert.match(await frame().locator('h1').innerText(),/第一章/);assert.equal(JSON.stringify((await api('references/document?id='+legacy.id)).document),legacyBytes);
    await page.getByLabel('EPUB 章节').selectOption('1');await settled();assert.match(await frame().locator('h1').innerText(),/第二章/);
    check('pre-feature EPUB renders without rewriting old chapter/block indexes');
    const mobile=await context.newPage();await tb(mobile,token);await mobile.setViewportSize({width:390,height:844});await mobile.goto(base+'/#reference='+ref.id+'&chapter=0&block=0&image=0',{waitUntil:'commit'});await tb.waitSettled(mobile);await mobile.waitForSelector('.reader-epub-frame');if(await mobile.locator('#minBtn').isVisible())await mobile.locator('#minBtn').click();await harness.assertNoHorizontalOverflow(mobile,{label:'no horizontal overflow'});await mobile.screenshot({path:path.join(tmp,'epub-mobile.png'),fullPage:true});await mobile.close();
    await page.locator('#readerBack').click();if(await page.locator('#materialsReopen').isVisible())await page.locator('#materialsReopen').click();let release,started=false;const gate=new Promise(r=>release=r);await page.route('**/api/references/original?*',async route=>{const res=await route.fetch();started=true;await gate;await route.fulfill({response:res});});await page.locator('.material-item').filter({hasText:'原样式共读'}).click();await until(()=>started);await page.evaluate(()=>toolNewNote('迟到隔离'));release();await page.unroute('**/api/references/original?*');await page.waitForFunction(()=>document.querySelector('#referenceReader').hidden);assert.equal(await page.locator('.reader-epub-frame').count(),0);
    assert.deepEqual(remote.filter(url=>!url.startsWith('https://unpkg.com/@phosphor-icons/')&&!url.startsWith('https://fonts.loli.net/')),[]);assert.deepEqual(errors,[]);
    check('mobile, malicious book network isolation, and late original fetch cannot reopen another note');console.log('Evidence: '+tmp);
  }finally{await browser?.close();await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ word ════════════════════════════════════════════════════════ */
"word": { origin: "regression-word.js", run: (require, __dirname, __filename) => {
"use strict";
/* Word .docx 导出回归：隔离桥接 + 真实 Chrome + 拦截 mermaid.render。
   断言导出管线送渲染的源码与编辑器预览同布局：
     - diagram 块装 mindmap 语法 + 默认 tree 布局 → 实时转 flowchart LR（树形），不是 mermaid 原生放射
     - radial 布局 → 保留 mermaid 原生 mindmap（放射）
     - 旧 mindmap 块（缩进大纲无关键字）→ 归一化补关键字后同样树形，不再整块降级成源码文本
     - 普通 flowchart 原样渲染
   另断言 docx Blob 已嵌入位图（体积阈值）。 */
/* Word .docx 导出回归：隔离桥接 + 真实 Chrome + 拦截 mermaid.render。
   夹具/桥接/浏览器经 test/_harness.js 统一供给（页面路径 /，token 注入与就绪等待同源）。 */
const harness = require("./_harness");
const fs = require("fs");
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? (pass++, console.log("  ✓ " + name)) : (fail++, console.error("  ✗ " + name + (detail ? " —— " + detail : ""))); };
let fixture = null;
(async () => {
  fixture = await harness.create({ token: "WORD_EXPORT_TOKEN", stdio: "ignore" });
  const page = await fixture.openPage({ path: "/", readyTimeout: 25000 });

  const seeded = await page.evaluate(async () => {
    /* 语料同款：markdown 围栏走真实载入管线（mdToNoteHTMLSafe → htmlToBlocks） */
    const md = [
      "Word 导出布局验证",
      "",
      "<!-- alongside-diagram-layout: tree -->",
      "```mermaid",
      "mindmap",
      "  root((中心主题))",
      "    分支一",
      "      叶子甲",
      "    分支二",
      "```",
      "",
      "<!-- alongside-diagram-layout: radial -->",
      "```mermaid",
      "mindmap",
      "  root((放射中心))",
      "    瓣一",
      "    瓣二",
      "```",
      "",
      "【思维导图（缩进即层级）】",
      "旧版导图",
      "  分支甲",
      "    子项",
      "  分支乙",
      "",
      "```mermaid",
      "graph TD",
      "  A[想法] --> B[行动]",
      "```",
      ""
    ].join("\n");
    if(!setEditorHTML(mdToNoteHTMLSafe(md))) throw new Error("setEditorHTML false");
    await new Promise(r => setTimeout(r, 450));
    if(!__alongsideBN.ready()) throw new Error("编辑器未就绪");
    const doc = __alongsideBN.getDocument();
    const types = doc.map(b => b.type);
    return { types, ids: doc.map(b => b.id), byRole: { treeId: doc[1].id, radialId: doc[2].id, legacyId: doc[3].id, flowId: doc[4].id } };
  });
  check("种子块解析为 diagram/mindmap", seeded.types.join(",") === "paragraph,diagram,diagram,mindmap,diagram", JSON.stringify(seeded.types));

  /* 拦截 mermaid.render：docx 导出经 renderMermaidSVGAsync → window.mermaid.render(id, code)，
     按渲染 id 里的 docx_ 前缀记录各块实际送渲染的源码。mermaid 已改按需加载：
     导入的 diagram 块预览渲染会触发首次拉取，等它就绪再包一层。 */
  await page.evaluate(async () => {
    for (let i = 0; i < 40 && !(window.mermaid && typeof window.mermaid.render === "function"); i++)
      await new Promise(r => setTimeout(r, 250));
    window.__docxCaptures = [];
    const orig = window.mermaid.render.bind(window.mermaid);
    window.mermaid.render = (id, code, ...rest) => {
      if(String(id).includes("docx_")) window.__docxCaptures.push({ id: String(id), code: String(code) });
      return orig(id, code, ...rest);
    };
  });
  const out = await page.evaluate(async () => {
    const blob = await __alongsidePM.docxExportBlocks(__alongsideBN.getDocument(), "布局验证");
    const buf = await blob.arrayBuffer();
    return { size: buf.byteLength, captures: window.__docxCaptures };
  });
  const firstCodeFor = blockId => { const c = out.captures.find(x => x.id.includes("docx_" + blockId)); return c ? c.code : ""; };
  const { treeId, radialId, legacyId, flowId } = seeded.byRole;
  check("diagram 块 mindmap 语法 + 默认 tree → flowchart LR（树形）", /^flowchart LR/.test(firstCodeFor(treeId)), JSON.stringify(firstCodeFor(treeId).slice(0, 80)));
  check("radial 布局保留 mermaid 原生 mindmap", /^mindmap(\s|$)/.test(firstCodeFor(radialId)), JSON.stringify(firstCodeFor(radialId).slice(0, 80)));
  check("旧 mindmap 块归一化后同样树形", /^flowchart LR/.test(firstCodeFor(legacyId)), JSON.stringify(firstCodeFor(legacyId).slice(0, 80)));
  check("普通 flowchart 原样渲染", firstCodeFor(flowId).startsWith("graph TD"), JSON.stringify(firstCodeFor(flowId).slice(0, 80)));
  check("四张图均渲染并嵌入 docx", out.captures.length === 4 && out.size > 30000, "captures=" + out.captures.length + " size=" + out.size);

  const degraded = await page.evaluate(async () => {
    const blocks = [
      { type: "paragraph", content: "坏图片前的内容" },
      { type: "image", props: { url: "/images/missing-ocr-image.png" } },
      { type: "image", props: { url: "data:image/png;base64,bm90IGEgcG5n" } },
      { type: "paragraph", content: "坏图片后的内容" },
    ];
    const blob = await __alongsidePM.docxExportBlocks(blocks.map((b, i) => ({ id: "ocr-image-" + i, children: [], ...b })), "坏图片降级");
    return blob.size;
  });
  check("404 与损坏图片不会中止真实文档导出", degraded > 1000, "size=" + degraded);

  const withoutBuffer = await page.evaluate(async () => {
    const previous=globalThis.Buffer;
    try{
      delete globalThis.Buffer;
      const blocks=[{id:'no-buffer',type:'paragraph',content:'无全局 Buffer 的真实导出',props:{},children:[]}];
      const one=await __alongsidePM.docxExportBlocks(blocks,'单页');
      const many=await __alongsidePM.docxExportPages([{blocks},{blocks:blocks.map(b=>({...b,id:'no-buffer-2'}))}],'多页');
      return {one:one instanceof Blob&&one.size>1000,many:many instanceof Blob&&many.size>1000};
    }finally{if(previous===undefined)delete globalThis.Buffer;else globalThis.Buffer=previous;}
  });
  check('P12/P13：无全局 Buffer 时单页与多页 DOCX 导出均成功',withoutBuffer.one&&withoutBuffer.many,JSON.stringify(withoutBuffer));

  await fixture.getBrowser().then(b => b.close());
  console.log(`\nWord 导出回归：${pass} 通过, ${fail} 失败`);
  process.exitCode = fail ? 1 : 0;
})().catch(e => { console.error("FATAL:", e); process.exitCode = 2; }).finally(async () => {
  try{ if(fixture) await fixture.close(); }catch(e){}
  setTimeout(() => process.exit(process.exitCode || 0), 300);
});
}},

/* ═══ vendor-import ═══════════════════════════════════════════════ */
"vendor-import": { origin: "regression-vendor-import.js", run: (require, __dirname, __filename) => {
"use strict";
/* Real Chrome / isolated bridge regression. Uses shipped bundles, never builds.
 * Real DOCX + real mammoth/turndown; only vendor response timing/failure and
 * convertToHtml completion timing are injected. Each scenario has fresh globals.
 * Run: node scripts/run-tests.cjs browser/references:vendor-import */
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), net = require('node:net');
const { spawn } = require("node:child_process");
const tb = require("./_tb");
const ROOT = path.join(__dirname, "..");
const harness=require('./_harness');
const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-harness-' });
const TOKEN = "VENDOR_IMPORT_REGRESSION_TOKEN";
const KEEP_ARTIFACTS = process.env.KEEP_ARTIFACTS === "1";
let bridge, browser, pass = 0, fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass++; console.log("PASS " + name); }
  else { fail++; console.error("FAIL " + name + " " + detail); }
};
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
async function snapshot(page) {
  return page.evaluate(() => ({
    html: workspaceHTML(), epoch: state.docEpoch,
    backups: Object.keys(localStorage).filter(k => k.startsWith("alongside.note.backup.")).sort()
      .map(k => ({ key: k, value: localStorage.getItem(k) })),
    toasts: window.__importToasts.slice()
  }));
}
async function seed(page, text) {
  const before = await snapshot(page);
  const ok = await page.evaluate(async text => {
    return await setEditorHTML(mdToNoteHTMLSafe(text), "vendor import regression");
  }, text);
  if (!ok) throw new Error("setEditorHTML returned false");
  await page.waitForFunction(() => __alongsideBN.ready());
  const after = await snapshot(page);
  check("setEditorHTML remount increments docEpoch", after.epoch > before.epoch,
    JSON.stringify({ before: before.epoch, after: after.epoch }));
  return after;
}
async function choose(page, docx) {
  await page.evaluate(() => { window.__importToasts.length = 0; document.querySelector("#loadDocxBtn").click(); });
  await page.locator(".ask-confirm-dialog").waitFor();
  const chooser = page.waitForEvent("filechooser", { timeout: 10000 });
  await page.locator(".ask-confirm-yes").click();
  await (await chooser).setFiles(docx);
}
async function waitToast(page, pattern) {
  await page.waitForFunction(source => window.__importToasts.some(t => new RegExp(source).test(t)), pattern, { timeout: 12000 });
}
(async () => {
  /* bridge/browser 在模块级声明（finally 也要用），这里只声明局部量 */
  let base, port, token, child;
  fs.writeFileSync(path.join(tmp, ".alongside-token"), TOKEN + "\n", { mode: 0o600 });
  bridge=await harness.startBridge({ cwd:tmp, token:'VENDOR_IMPORT_REGRESSION_TOKEN', stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  const url = `http://127.0.0.1:${port}/`;
  const ready = true;   /* startBridge 已用本夹具 token 校验就绪 */
  if (!ready) throw new Error("isolated bridge did not start");
  browser = await harness.launchBrowser();
  console.log("Browser: " + browser.version() + "; shipped bundle (no build), isolated bridge " + url);
  async function newPage() {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await context.newPage();
    await tb(page, TOKEN);
    await page.addInitScript(t => {
      localStorage.clear(); localStorage.setItem("alongside_bridge_token", t); localStorage.setItem("alongside.mode", "quiet");
      window.__importToasts = [];
      new MutationObserver(() => {
        const text = document.querySelector("#toast")?.textContent;
        if (text && window.__importToasts.at(-1) !== text) window.__importToasts.push(text);
      }).observe(document, { subtree: true, childList: true, characterData: true });
    }, TOKEN);
    await page.goto(url, { waitUntil: "commit", timeout: 15000 });
    await page.waitForFunction(() => window.pmView && window.__alongsidePM && window.__alongsideBN?.ready() && window.state?.booted,
      null, { timeout: 25000 });
    await tb.waitSettled(page);
    return { context, page };
  }
  const docx = path.join(tmp, "regression-import.docx");
  const setup = await newPage();
  try {
    await seed(setup.page, "Imported DOCX sentinel");
    const bytes = await setup.page.evaluate(async () => {
      const blocks = __alongsideBN.getDocument();
      return Array.from(new Uint8Array(await (await __alongsidePM.docxExportBlocks(blocks, "Import regression")).arrayBuffer()));
    });
    fs.writeFileSync(docx, Buffer.from(bytes));
    console.log("Real DOCX fixture: " + bytes.length + " bytes");
  } finally { await setup.context.close(); }

  for (const mode of ["network-switch", "convert-switch", "normal", "retry-404", "retry-no-global"]) {
    const { context, page } = await newPage();
    const gate = deferred(), entered = deferred();
    let requests = 0;
    try {
      await page.route("**/vendor/mammoth.browser.min.js", async route => {
        requests++;
        if (mode === "network-switch") { entered.resolve(); await gate.promise; }
        if (requests === 1 && mode === "retry-404") return route.fulfill({ status: 404, body: "not found" });
        if (requests === 1 && mode === "retry-no-global") return route.fulfill({ status: 200, contentType: "text/javascript", body: "/* loaded but no mammoth global */" });
        let body = fs.readFileSync(path.join(tmp, "vendor/mammoth.browser.min.js"), "utf8");
        if (mode === "convert-switch") body += `\n;(()=>{const original=window.mammoth.convertToHtml.bind(window.mammoth);window.__convertRelease=null;window.mammoth.convertToHtml=async (...args)=>{const result=await original(...args);window.__convertedResult=result;await new Promise(r=>window.__convertRelease=r);return result;};})();`;
        await route.fulfill({ status: 200, contentType: "text/javascript", body });
      });
      const original = await seed(page, "ORIGINAL_WORKSPACE_" + mode);
      await choose(page, docx);
      if (mode.startsWith("retry-")) {
        await waitToast(page, "Word.*失败");
        const failed = await snapshot(page);
        check(mode + " failed load leaves document and backups untouched", failed.html === original.html && failed.backups.length === original.backups.length, JSON.stringify(failed));
        check(mode + " failed script removed", await page.locator('script[src*="mammoth.browser.min.js"]').count() === 0);
        await choose(page, docx);
      }
      if (mode === "network-switch" || mode === "convert-switch") {
        if (mode === "network-switch") {
          await Promise.race([entered.promise, new Promise((_, reject) => setTimeout(() => reject(new Error("mammoth request not observed")), 10000))]);
        } else {
          await page.waitForFunction(() => typeof window.__convertRelease === "function", null, { timeout: 15000 });
          check("real mammoth converted DOCX before delayed completion", await page.evaluate(() => __convertedResult.value.includes("Imported DOCX sentinel")));
        }
        const replacement = await seed(page, "NEW_WORKSPACE_" + mode);
        gate.resolve();
        if (mode === "convert-switch") await page.evaluate(() => window.__convertRelease());
        await waitToast(page, "已取消导入|已读入");
        const after = await snapshot(page);
        check(mode + " preserves replacement workspace", after.html === replacement.html && after.epoch === replacement.epoch, JSON.stringify(after));
        check(mode + " shows cancellation, not success", after.toasts.some(t => t.includes("已取消导入")) && !after.toasts.some(t => t.includes("已读入")), JSON.stringify(after.toasts));
        check(mode + " creates no stale backup", JSON.stringify(after.backups) === JSON.stringify(original.backups));
        console.log("EVIDENCE " + mode + " " + JSON.stringify({ originalEpoch: original.epoch, replacementEpoch: replacement.epoch, finalEpoch: after.epoch, toasts: after.toasts }));
      } else {
        await waitToast(page, "已读入");
        const after = await snapshot(page);
        const added = after.backups.filter(b => !original.backups.some(old => old.key === b.key));
        check(mode + " imports actual DOCX into same workspace", after.html.includes("Imported DOCX sentinel") && !after.html.includes("ORIGINAL_WORKSPACE_"), after.html);
        check(mode + " backs up original HTML exactly", added.length === 1 && added[0].value === original.html, JSON.stringify(added));
        check(mode + " success toast reports local backup", after.toasts.some(t => t.includes("原内容已本地备份")), JSON.stringify(after.toasts));
        check(mode + " expected vendor request count", requests === (mode.startsWith("retry-") ? 2 : 1), String(requests));
        console.log("EVIDENCE " + mode + " " + JSON.stringify({ requests, backups: added.map(b => b.key), toasts: after.toasts }));
      }
    } catch (e) {
      check(mode + " completes browser scenario", false, e.stack);
      try { console.error("EVIDENCE " + mode + " " + JSON.stringify(await snapshot(page))); } catch {}
    } finally { gate.resolve(); await context.close(); }
  }
})().catch(e => { console.error("FATAL", e.stack); fail++; }).finally(async () => {
  if (browser) await browser.close();
  /* bridge 现在是 startBridge 返回的句柄：杀子进程并等它真的退出
     （不等就退出会留下活跃 handle，node 不会自然结束——实测会挂到外部 timeout）。 */
  try{
    const child=bridge?.child;
    if(child && child.exitCode===null && child.signalCode===null){
      const exited=new Promise(r=>child.once('exit',r));
      child.kill("SIGTERM");
      await Promise.race([exited,new Promise(r=>setTimeout(r,3000))]);
    }
  }catch{}
  fs.writeFileSync(path.join(tmp,'result.json'),JSON.stringify({pass,fail},null,2));
  if (KEEP_ARTIFACTS) console.log(`Vendor / Word import regression: ${pass} passed, ${fail} failed; artifacts: ${tmp}`);
  else { fs.rmSync(tmp, { recursive: true, force: true }); console.log(`Vendor / Word import regression: ${pass} passed, ${fail} failed`); }
  /* 独立脚本：显式退出，避免残留句柄把进程吊住 */
  process.exit(fail ? 1 : 0);
});
}},
});
