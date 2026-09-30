'use strict';
/* 回归：连续翻页时翻页箭头不得漂进正文区（用户报告：上下翻页箭头在连续翻页时漂移到正文区）。
   根因（三层，最终都在时间线上钉死）：
   1) turnNotePage 的入场动画 animate([{transform:'translateY(12px)'}…]) 默认 composite:replace，
      动画的 180ms 内抹掉 #pmHost 的 CSS translateX(var(--paper-shift))（气泡让位平移，实测 -190px）——
      纸面右弹 ~190px，箭头在动画中贴上弹开位置；动画结束纸面弹回，箭头无人纠正。
   2) 重挂瞬间内容清空，#pmHost 出现无过渡解释的瞬时变宽（right 1036→1226），旧 position() 直读直写。
   3) 入场动画期 .page 高度塌缩，垂直中心按塌缩高度计算，留下 mid 偏差。
   修复：动画关键帧并入当前实际 transform 做底；突变闸挂起无解释的瞬跳（CSS transition 属合法
   平移照常跟随）；动画 finished 后补一次定位。
   验证：连点（动画期内再翻）、稳定单翻、回翻三种节奏，箭头水平 gap=8px、垂直居中全程成立。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-page-rail-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='page-rail-fixture';
  let child,browser,page;const errors=[];
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await setEditorHTML('<h1>短页</h1><p>一行。</p>');await toolSaveNote(null,true);});
    const snap=async()=>page.evaluate(()=>{const p=document.querySelector('#pmHost').getBoundingClientRect(),n=document.querySelector('.note-page-nav').getBoundingClientRect();return {gap:Math.round(n.left-p.right),mid:Math.round((n.top+n.bottom)/2-(p.top+p.bottom)/2)};});
    const settle=async()=>page.waitForFunction(()=>{try{return !state.turningPage}catch(e){return false}},{timeout:8000});
    assert.deepEqual(await snap(),{gap:8,mid:0},'起始态箭头应贴正文右缘 8px 且垂直居中');
    /* 连点：入场动画未结束就翻下一页（用户所述“连续翻页”） */
    for(let k=0;k<3;k++){await page.locator('#notePageNext').click({force:true}).catch(()=>{});await page.waitForTimeout(120);}
    await settle();await new Promise(r=>setTimeout(r,800));
    assert.deepEqual(await snap(),{gap:8,mid:0},'连点翻页后箭头不得漂移');
    /* 稳定单翻 */
    await page.locator('#notePageNext').click({force:true});await settle();await new Promise(r=>setTimeout(r,500));
    assert.deepEqual(await snap(),{gap:8,mid:0},'稳定单翻后箭头不得漂移');
    /* 回翻 */
    await page.locator('#notePagePrevious').click({force:true});await settle();await new Promise(r=>setTimeout(r,500));
    assert.deepEqual(await snap(),{gap:8,mid:0},'回翻后箭头不得漂移');
    /* 翻页后页面高度剧变（长内容/图片到达） */
    await page.evaluate(()=>{document.querySelector('.page').style.height='2800px';});
    await new Promise(r=>setTimeout(r,600));
    assert.deepEqual(await snap(),{gap:8,mid:0},'翻页后高度剧变箭头须重新居中');
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 连续翻页（连点/单翻/回翻/变高）箭头全程贴住正文右缘；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
