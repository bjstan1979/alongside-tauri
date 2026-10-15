'use strict';
/* i18n 回归（浏览器）：默认中文 → 切 English（偏好持久化）→ 静态文案/动态文案/html lang
   生效 → 刷新后保持 → 切回中文恢复。运行：npm run test:i18n */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-i18n-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='i18n-fixture';
  let child,browser,page;const errors=[];let failed=0;
  const check=(name,ok,extra)=>{console.log((ok?'  ✓ ':'  ✗ ')+name+(ok?'':' —— '+JSON.stringify(extra)));if(!ok)failed++;};
  const ui=()=>page.evaluate(()=>({
    lang:document.documentElement.lang,
    history:document.querySelector('#historyBtn')?.textContent.trim().replace(/\s+/g,' '),
    historyTitle:document.querySelector('#historyBtn')?.title,
    nextTitle:document.querySelector('#notePageNext')?.title,
    prevTitle:document.querySelector('#notePagePrevious')?.title,
    newNoteTitle:document.querySelector('#newNoteBtn')?.title,
    localeRowLabel:document.querySelector('#localeRow [data-i18n]')?.textContent,
    localePressed:{zh:document.querySelector('#localeZhBtn')?.getAttribute('aria-pressed'),en:document.querySelector('#localeEnBtn')?.getAttribute('aria-pressed')},
  }));
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await tb.launchBrowser();
    page=await browser.newPage({viewport:{width:1280,height:800}});page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);await page.waitForTimeout(600);
    let s=await ui();
    check('默认中文：来路按钮与 html lang', s.lang==='zh-CN'&&s.history==='来路 · 修改与对话', s);
    check('默认中文：翻页 title 为中文', s.nextTitle==='下一张空白页'||s.nextTitle==='下一页', s.nextTitle);
    /* 通过设置里的语言按钮切换（真实用户路径） */
    await page.evaluate(()=>{document.querySelector('#settingsBtn')?.click();});
    await page.waitForTimeout(300);
    await page.click('#localeEnBtn');await page.waitForTimeout(600);
    s=await ui();
    check('切 English：静态文案（来路→Provenance）', s.history==='Provenance · Edits and conversations', s);
    check('切 English：title（查看修改与对话）', s.historyTitle==='View this note’s edits and conversations', s.historyTitle);
    check('切 English：翻页动态 title（Next blank page）', s.nextTitle==='Next blank page'||s.nextTitle==='Next page', s.nextTitle);
    check('切 English：html lang=en-US', s.lang==='en-US', s.lang);
    check('切 English：语言行自身本地化 + 按钮态', s.localeRowLabel==='Language'&&s.localePressed.en==='true'&&s.localePressed.zh==='false', s);
    await page.locator('#guideSettings').click();await page.locator('#helpDialog').waitFor({state:'visible'});
    check('切 English：使用指南按书架结构呈现', (await page.locator('#helpTopics button').first().innerText())==='One bookshelf, one companion' && (await page.locator('#helpArticle').innerText()).includes('role boundary'));
    await page.locator('[data-close="helpDialog"]').click();await page.locator('#helpDialog').waitFor({state:'hidden'});
    /* 刷新后保持（偏好持久化） */
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);await page.waitForTimeout(600);
    s=await ui();
    check('刷新后保持 English', s.lang==='en-US'&&s.history==='Provenance · Edits and conversations', s);
    /* 切回中文 */
    await page.evaluate(()=>{document.querySelector('#settingsBtn')?.click();});
    await page.waitForTimeout(300);
    await page.click('#localeZhBtn');await page.waitForTimeout(600);
    s=await ui();
    check('切回中文：全部恢复', s.lang==='zh-CN'&&s.history==='来路 · 修改与对话'&&s.nextTitle.includes('下一'), s);
    console.log(failed?('FAILED: '+failed):'PASS i18n: locale switch, static/dynamic strings, persistence, round-trip');
    if(errors.length)console.log('pageerror:',errors.join(' | '));
    if(failed||errors.length)process.exitCode=1;
  }catch(e){console.error('FAIL',e.message);process.exitCode=1;}
  finally{try{await browser?.close();}catch{}try{child?.kill();}catch{}fs.rmSync(tmp,{recursive:true,force:true});}
})();
