'use strict';
// Riso Companion Zine: verify the warm visual system and the three-region
// composition (paper, companion margin, materials supplement) in real Chrome.
const assert = require('node:assert/strict');
const path = require('node:path');
const harness = require('./_harness');

(async () => {
  /* 共享夹具：符号链接静态资源 + bind 探测端口 + token 校验就绪 + 自动清理。 */
  const h = await harness.create({ token: 'riso-ui-fixture' });
  const tmp = h.artifacts('alongside-riso-ui-');
  const api = h.api;
  let page;
  try {
    await api('notes', { title: '深夜情感', session: 'riso-ui-primary', content_md: '# 深夜情感\n\n我想把那些没有说完整的话，慢慢写成自己的声音。' });
    const shelves = await api('bookshelves'), shelf = shelves.bookshelves[0];
    await api('notes', { title: '共读金瓶梅', session: 'riso-ui-second', content_md: '# 共读金瓶梅\n\n资料、讨论和正文放在同一位陪伴者身边。', bookshelf_uid: shelf.bookshelf_uid, icon: 'compass' });
    page = await h.openPage();
    await page.waitForTimeout(600);
    const errors = page.errors;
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
    await page.locator('#skillsTab').click({trial:true});
    check(await page.locator('#bubble').isHidden(),'mobile full-screen supplement reclaims the viewport');
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    await page.screenshot({path:path.join(tmp,'riso-mobile.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('PASS riso UI: warm workspace, right companion margin, left yield to materials, night/bookshelf/mobile');
  }finally{
    await h.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1});

function check(ok,message){assert(ok,message)}
