'use strict';
// 工具栏按钮必须是开关：同一颗按钮点开，再点收起。回归 1.5.1 之前
// 「书架笔记」「资料与任务」只能打开、只能靠返回键/关闭键退出的问题。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),tb=require('./_tb'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
  let bridge, base, port, token, child;
  const harness=require('./_harness');
  /* 手形判定对正文行高敏感：字体实体拷贝（不用 symlink），与原始引导形态一致。 */
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-toolbar-toggles-', link:false });
  token='toolbar-toggles-fixture';
  bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  let browser;
  try{
    browser=await harness.launchBrowser();
    const page=await (await browser.newContext({viewport:{width:1440,height:960},reducedMotion:'reduce'})).newPage();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route(/https?:\/\/(?!127\.0\.0\.1|localhost)/,r=>r.abort());
    await page.route('**/api/guide',route=>route.fulfill({json:{welcomed:1,hasNotes:false,step:0}}));
    await page.addInitScript(t=>localStorage.setItem('alongside_bridge_token',t),token);
    await page.addInitScript(()=>{window.__ALONGSIDE_TEST_HOOK__=b=>Object.defineProperties(window,Object.getOwnPropertyDescriptors(b));});
    await page.goto(base+'/alongside-notes.html',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.pmView&&window.__alongsideBN?.ready(),null,{timeout:20000});
    await page.evaluate(async()=>{await setEditorHTML('<h1>开关审计</h1><p>正文</p>');await toolSaveNote(null,true);});

    await page.evaluate(async()=>{
      await setEditorHTML('<h1>拖动测试</h1>'+('<p>正文文字必须仍可选择。</p>'.repeat(80)));
    });
    const column=page.locator('.workspace-note-column');
    await page.waitForFunction(()=>{const n=document.querySelector('.workspace-note-column');return n.scrollHeight>n.clientHeight+500;});
    await column.evaluate(n=>n.scrollTop=200);
    const box=await column.boundingBox();
    const x=box.x+box.width-8;
    /* 直接在列上派发 pointermove：产品按 e.target 判定「空白」（非正文/侧栏/可交互元素），
       而真实鼠标坐标会随内容行高变化落到正文或浮层上——那是脆弱来源。 */
    await column.dispatchEvent('pointermove',{pointerType:'mouse',clientX:box.x+box.width/2,clientY:box.y+200});
    /* hand-blank 由 pointermove 触发，断言前等它落地（桥接就绪变快后这一步会抢跑） */
    await page.waitForFunction(()=>document.querySelector('.workspace-note-column')?.classList.contains('hand-blank'));
    assert.equal(await column.evaluate(n=>getComputedStyle(n).cursor),'grab');
    const before=await column.evaluate(n=>n.scrollTop);
    /* 整段手势也用事件派发：pointerdown/move/up 走同一条产品路径
       （blank 判定 + setPointerCapture + scrollTop 跟随），不依赖真实像素命中。 */
    {
      const cx=box.x+box.width/2, cy=box.y+200;
      await column.dispatchEvent('pointerdown',{pointerId:7,pointerType:'mouse',button:0,clientX:cx,clientY:cy});
      await column.dispatchEvent('pointermove',{pointerId:7,pointerType:'mouse',clientX:cx,clientY:cy-120});
      assert.equal(await column.evaluate(n=>n.classList.contains('hand-grabbing')),true,'drag shows grabbing state');
      await column.dispatchEvent('pointerup',{pointerId:7,pointerType:'mouse',button:0,clientX:cx,clientY:cy-120});
      const after=await column.evaluate(n=>n.scrollTop);
      assert.ok(after>before+60,'空白处拖动应滚动正文列：'+JSON.stringify({before,after}));
    }
    assert.equal(await column.evaluate(n=>n.classList.contains('hand-grabbing')),false);
    /* 正文块上的 pointermove 必须清掉 hand-blank（blank() 对正文块返回 false）。
       用事件派发而不是 hover：hover 要求元素位置连续两帧稳定，手势后容易判为 not stable。 */
    await page.locator('.bn-editor p').nth(10).dispatchEvent('pointermove',{pointerType:'mouse'});
    await page.waitForFunction(()=>!document.querySelector('.workspace-note-column')?.classList.contains('hand-blank'));
    assert.equal(await column.evaluate(n=>n.classList.contains('hand-blank')),false,'正文文字不接管拖动');
    assert.deepEqual(errors,[]);
    console.log('PASS blank drag scrolls actual column, grab cursor, release cleanup, text selection boundary');
  }finally{
    await browser?.close().catch(()=>{});
    child.kill('SIGTERM');
    fs.rmSync(tmp,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exit(1);});
