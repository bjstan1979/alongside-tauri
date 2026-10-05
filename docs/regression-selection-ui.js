'use strict';
// Isolated bridge/editor with real Chrome; never modifies production notes.
const {chromium}=require('playwright'),{spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const assert=require('node:assert/strict'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
(async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-selection-ui-'));
 for(const f of ['alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js','alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js', 'alongside-bookshelves.js', 'alongside-bridge.js', 'alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(__dirname,'..',f),path.join(tmp,f),{recursive:true});
 const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
 const base='http://127.0.0.1:'+port,token='formatting-isolated';
 const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
 let browser;
 try{
  for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await tb(page,token);await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');window.alongsideDesktop={selectionMenu:true};});
  await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);
  await page.evaluate(async()=>{await toolNewNote('选区菜单');await setEditorHTML('<h1>选区菜单</h1><p>这是一句需要一起讨论的话。</p><p>另一句不能被串入引用。</p>');});
  const select=async(text='这是一句需要一起讨论的话。')=>page.evaluate(text=>{
   const v=window.pmView;let at;v.state.doc.descendants((n,pos)=>{if(n.isText&&n.text===text)at=pos;});
   v.focus();v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,at,at+text.length)));
   document.dispatchEvent(new Event('selectionchange'));
   const r=v.coordsAtPos(at+2);return {x:Math.round(r.left+2),y:Math.round((r.top+r.bottom)/2)};
  },text);
  const capture=async()=>{const point=await select();return page.evaluate(p=>__alongsideSelectionMenu.capture(p.x,p.y),point);};
  let ticket=await capture();assert.match(ticket,/^[a-f0-9]{32}$/);
  await page.waitForTimeout(180);
  assert.equal(await page.locator('#selBtn').isVisible(),false);
  await page.locator('.bn-formatting-toolbar').waitFor({state:'visible'});
  await page.evaluate(t=>__alongsideSelectionMenu.run(t,'chat'),ticket);
  assert.equal(await page.locator('#bRefText').innerText(),'这是一句需要一起讨论的话。');
  assert.ok(await page.evaluate(()=>discussionQuote.ids.length>0));
  assert.equal(await page.locator('#bInput').inputValue(),'');
  await page.locator('#bRefX').click();
  ticket=await capture();await select('另一句不能被串入引用。');
  await page.evaluate(t=>__alongsideSelectionMenu.run(t,'chat'),ticket);
  assert.equal(await page.locator('#bRef').evaluate(e=>e.classList.contains('show')),false,'stale selection cannot become a quotation');
  assert.equal(await page.evaluate(()=>__alongsideSelectionMenu.capture(1,1)),null,'outside editor has no discussion actions');
  ticket=await capture();await page.locator('#bInput').fill('尚未发送的草稿');
  await page.evaluate(t=>__alongsideSelectionMenu.run(t,'unclear'),ticket);
  assert.equal(await page.locator('#bInput').inputValue(),'尚未发送的草稿');
  await page.locator('#bInput').fill('');
  const before=await page.evaluate(()=>workspaceHTML()),requests=[];
  await page.route('**/selection-model/chat/completions',async route=>{requests.push(route.request().postDataJSON());await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:'我们先一起读这句。'},finish_reason:null}]})+'\n\ndata: [DONE]\n\n'});});
  await page.evaluate(async()=>await saveModelConfig({base:location.origin+'/selection-model',key:'mock',model:'fixture'}));
  ticket=await capture();await page.evaluate(t=>__alongsideSelectionMenu.run(t,'unclear'),ticket);
  await page.waitForFunction(()=>!state.generating&&document.querySelector('#bThread').textContent.includes('我们先一起读这句。')).catch(async e=>{console.log('DEBUG',ticket,requests.length,await page.evaluate(()=>({generating:state.generating,ref:state.selection,draft:document.querySelector('#bInput').value,thread:document.querySelector('#bThread').textContent,toast:document.querySelector('#toast')?.textContent})));throw e;});
  assert.ok(requests[0].messages.at(-1).content.includes('这是一句需要一起讨论的话。'));
  assert.ok(requests.every(r=>r.tools.every(t=>!['edit_workspace','save_note','delete_note'].includes(t.function.name))));
  assert.equal(await page.evaluate(()=>workspaceHTML()),before);
  // Responsive unmount/remount must not alter editor content or selection text.
  await page.setViewportSize({width:390,height:844});await select();await page.waitForTimeout(200);
  assert.equal(await page.locator('.bn-formatting-toolbar').count(),0);assert.equal(await page.locator('#selBtn').isVisible(),false);
  await page.screenshot({path:path.join(tmp,'mobile-selection.png')});
  assert.equal(await page.evaluate(()=>workspaceHTML()),before);
  await page.setViewportSize({width:1440,height:960});await select();await page.locator('.bn-formatting-toolbar').waitFor({state:'visible'});
  await page.screenshot({path:path.join(tmp,'desktop-selection.png')});
  // Touch landscape remains native even above the narrow-screen breakpoint.
  const touch=await browser.newPage({viewport:{width:900,height:500},isMobile:true,hasTouch:true});await tb(touch,token);
  await touch.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
  await touch.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(touch);
  await touch.evaluate(()=>{const v=pmView;v.focus();v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,3,6)));document.dispatchEvent(new Event('selectionchange'));});
  await touch.waitForTimeout(200);assert.equal(await touch.locator('.bn-formatting-toolbar').count(),0);assert.equal(await touch.locator('#selBtn').isVisible(),false);
  assert.deepEqual(errors,[]);
  console.log('PASS: desktop discussion tickets, stale-selection guard, read-only unclear action, mobile/landscape toolbar suppression and desktop restoration; '+tmp);
 }finally{await browser?.close();child.kill('SIGTERM');}
})().catch(e=>{console.error(e);process.exitCode=1;});
