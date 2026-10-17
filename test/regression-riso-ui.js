'use strict';
// Riso Companion Zine: verify the warm visual system and the three-region
// composition (paper, companion margin, materials supplement) in real Chrome.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const assert=require('node:assert/strict');

(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-riso-ui-'));
  const files=[...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'];
  for(const file of files)fs.cpSync(path.join(root,file),path.join(tmp,file),{recursive:true});
  const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>resolve(value));});});
  const base='http://127.0.0.1:'+port,token='riso-ui-fixture';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_DATA_DIR:tmp},stdio:'ignore'});
  const api=async(route,body)=>fetch(base+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}).then(r=>r.json());
  let browser;
  try{
    let bridgeReady=false;
    for(let i=0;i<100;i++){
      const response=await fetch(base+'/api/session').catch(()=>null);
      if(response?.status===401){bridgeReady=true;break;}
      await new Promise(r=>setTimeout(r,50));
    }
    if(!bridgeReady)throw new Error('Riso UI bridge failed to start');
    await api('guide',{welcomed:true});
    await api('notes',{title:'深夜情感',session:'riso-ui-primary',content_md:'# 深夜情感\n\n我想把那些没有说完整的话，慢慢写成自己的声音。'});
    const shelves=await api('bookshelves'),shelf=shelves.bookshelves[0];
    await api('notes',{title:'共读金瓶梅',session:'riso-ui-second',content_md:'# 共读金瓶梅\n\n资料、讨论和正文放在同一位陪伴者身边。',bookshelf_uid:shelf.bookshelf_uid,icon:'compass'});
    browser=await tb.launchBrowser();
    const page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(t=>{localStorage.setItem('alongside_bridge_token',t);localStorage.setItem('alongside.mode','quiet');},token);
    await page.goto(base+'/alongside-notes.html',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.__alongsideBN?.ready()&&window.pmView&&!document.querySelector('#tokModal'),null,{timeout:20000});
    await page.waitForTimeout(600);
    const favicon=await page.evaluate(()=>document.querySelector('link[rel="icon"]')?.getAttribute('href')||'');
    check(favicon.includes("fill='%23b34831'")&&favicon.includes("rotate(22 24 24)")
      &&favicon.includes("x='17.4'")&&favicon.includes("x='25.7'")
      &&!favicon.includes('<ellipse'),'web favicon matches the Riso brand mark');
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    await page.locator('#bInput').fill('我在写，但不知道这句话该往哪里走。');
    const facts=await page.evaluate(()=>{
      const read=selector=>{const element=document.querySelector(selector),rect=element.getBoundingClientRect(),style=getComputedStyle(element);return {left:rect.left,right:rect.right,background:style.backgroundColor,color:style.color,radius:style.borderRadius,shadow:style.boxShadow};};
      return {body:read('body'),paper:read('#pmHost'),bubble:read('#bubble')};
    });
    check(facts.body.background.includes('244, 244, 241'),'paper ground uses the ink-and-paper palette');
    check(facts.paper.background.includes('251, 251, 249'),'note surface uses paper white');
    check(await page.locator('.workspace-shell').evaluate(el=>getComputedStyle(el).display==='grid'),'desktop workspace is a two-column grid');
    check(await page.locator('#bubble').evaluate(el=>getComputedStyle(el).position==='relative'),'conversation is in the workspace rail');
    await page.screenshot({path:path.join(tmp,'riso-day.png'),fullPage:true});

    const noteBefore=await page.evaluate(()=>document.querySelector('.workspace-note-column').getBoundingClientRect().width);
    await page.locator('#referencesBtn').click();
    await page.locator('#materialsPanel').waitFor({state:'visible'});
    await page.waitForTimeout(450);
    const open=await page.evaluate(()=>Object.fromEntries(['#pmHost','#materialsPanel'].map(selector=>{const rect=document.querySelector(selector).getBoundingClientRect();return [selector,{left:rect.left,right:rect.right}];})));
    const noteOpen=await page.evaluate(()=>({width:document.querySelector('.workspace-note-column').getBoundingClientRect().width,padding:getComputedStyle(document.querySelector('.page')).padding,margin:getComputedStyle(document.querySelector('.page')).marginRight}));
    check(noteOpen.width===noteBefore,'opening materials leaves the note column width untouched');
    check(noteOpen.margin==='0px'&&noteOpen.padding==='52px 24px 80px','opening materials leaves note padding untouched');
    check(open['#materialsPanel'].left>=open['#pmHost'].right,'materials drawer takes over the conversation rail, not the note');
    check(open['#materialsPanel'].right<=await page.evaluate(()=>innerWidth),'materials drawer stays within the viewport');
    await page.screenshot({path:path.join(tmp,'riso-materials.png'),fullPage:true});
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    await page.waitForFunction(()=>document.querySelector('#materialsPanel').hidden);
    await page.waitForTimeout(350);
    assert.ok(await page.evaluate(()=>document.querySelector('#bubble').getBoundingClientRect().left>0),'conversation rail returns after closing materials');

    await page.evaluate(()=>document.body.dataset.theme='night');await page.waitForTimeout(250);
    const night=await page.evaluate(()=>({
      bg:getComputedStyle(document.body).backgroundColor,
      ink:getComputedStyle(document.body).color,
      paper:getComputedStyle(document.querySelector('#pmHost')).backgroundColor,
      accent:getComputedStyle(document.querySelector('.brand-mark')).backgroundColor
    }));
    check(night.bg.includes('23, 24, 27')&&night.ink.includes('236, 234, 228')
      &&night.paper.includes('34, 37, 41')&&night.accent.includes('228, 118, 95'),'night oil palette');
    await page.screenshot({path:path.join(tmp,'riso-night.png'),fullPage:true});
    await page.evaluate(()=>{document.body.removeAttribute('data-theme');if(document.querySelector('#bookshelfView').hidden)document.querySelector('#bookshelfBtn').click();});
    await page.locator('.book-card').nth(1).waitFor();
    const card=await page.evaluate(()=>getComputedStyle(document.querySelector('.book-card')).boxShadow);
    check(card.includes('4px 4px 12px'),'bookshelf cards use printed offset');
    await page.screenshot({path:path.join(tmp,'riso-bookshelf.png'),fullPage:true});

    await page.setViewportSize({width:390,height:844});await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.__alongsideBN?.ready()&&!document.querySelector('#tokModal'),null,{timeout:20000});await page.waitForTimeout(500);
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no mobile horizontal overflow');
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));
    await page.locator('#materialsPanel').waitFor({state:'visible'});
    await page.locator('#companionTools > summary').click();
    await page.locator('#skillsTab').click({trial:true});
    check(await page.locator('#bubble').isHidden(),'mobile full-screen supplement reclaims the viewport');
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    await page.screenshot({path:path.join(tmp,'riso-mobile.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('PASS riso UI: warm workspace, right companion margin, left yield to materials, night/bookshelf/mobile');
    console.log('Artifacts: '+tmp);
  }finally{
    await browser?.close();
    child.kill();
  }
})().catch(e=>{console.error(e);process.exitCode=1});

function check(ok,message){assert(ok,message)}
