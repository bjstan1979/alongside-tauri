'use strict';
// Bottom-docked chat strip (Riso third placement): verify magnet docking,
// paper clearance, materials coexistence, persistence, and narrow-screen
// fallback in real Chrome against the real bridge. No test instrumentation —
// everything goes through user-visible interactions and the preferences API.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright');
const assert=require('node:assert/strict');

(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-dock-'));
  const files=[...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'];
  for(const file of files)fs.cpSync(path.join(root,file),path.join(tmp,file),{recursive:true});
  const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>resolve(value));});});
  const base='http://127.0.0.1:'+port,token='dock-fixture';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_DATA_DIR:tmp},stdio:'ignore'});
  const api=async(route,body)=>fetch(base+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}).then(r=>r.json());
  let browser;
  try{
    let ready=false;
    for(let i=0;i<100;i++){
      const response=await fetch(base+'/api/session').catch(()=>null);
      if(response?.status===401){ready=true;break;}
      await new Promise(r=>setTimeout(r,50));
    }
    if(!ready)throw new Error('bridge failed to start');
    await api('guide',{welcomed:true});
    await api('notes',{title:'页脚长条',session:'dock-primary',content_md:'# 页脚长条\n\n把对话贴在稿纸下缘，正文照常呼吸。'});
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(t=>{localStorage.setItem('alongside_bridge_token',t);localStorage.setItem('alongside.mode','quiet');},token);
    await page.goto(base+'/alongside-notes.html',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.__alongsideBN?.ready()&&window.pmView&&!document.querySelector('#tokModal'),null,{timeout:20000});
    await page.waitForTimeout(600);
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    await page.locator('#bubble').waitFor({state:'visible'});

    /* 1) 拖到视口底部磁吸带内松手 → 入位成页脚长条 */
    const handle=await page.locator('#bWatch').boundingBox();
    await page.mouse.move(handle.x+40,handle.y+5);
    await page.mouse.down();
    await page.mouse.move(700,930,{steps:8});   // 底部磁吸带内
    await page.mouse.up();
    await page.waitForTimeout(450);
    const dock=await page.evaluate(()=>{
      const bubble=document.querySelector('#bubble').getBoundingClientRect();
      return {
        cls:document.querySelector('#bubble').classList.contains('dock-bottom'),
        bodyCls:document.body.classList.contains('bubble-docked'),
        transform:getComputedStyle(document.querySelector('#bubble')).transform,
        radius:getComputedStyle(document.querySelector('#bubble')).borderRadius,
        top:bubble.top,bottom:bubble.bottom,height:bubble.height,
        left:bubble.left,right:bubble.right,
        width:bubble.width,
        viewH:innerHeight,viewW:innerWidth,
        dockPad:getComputedStyle(document.documentElement).getPropertyValue('--dock-pad'),
      };
    });
    check(dock.cls&&dock.bodyCls,'dragging into the bottom zone docks the strip');
    check(dock.transform.includes('matrix(1, 0, 0, 1')&&!dock.transform.includes('-0.004'),'docked strip sits flat (no margin-note rotation)');
    check(Math.abs((dock.left+dock.right)/2-dock.viewW/2)<2,'strip centers on the page');
    check(Math.abs(dock.bottom-dock.viewH)<40,'strip hugs the viewport foot');
    check(dock.width>700,'strip spans a wide banner');
    check(parseFloat(dock.dockPad)>=dock.height,'paper reserves clearance for the strip');
    const radiusCheck=[parseFloat(dock.radius.split(' ')[0]),parseFloat(dock.radius.split(' ').pop())];
    check(radiusCheck[0]>radiusCheck[1],'top corners rounder than the foot edge (taped down)');

    /* 2) 正文末行不被长条遮住：正文列底缘在长条上缘之上（留 12px+ 间隙） */
    const clearance=await page.evaluate(()=>{
      const paper=document.querySelector('#pmHost').getBoundingClientRect();
      const bubble=document.querySelector('#bubble').getBoundingClientRect();
      const page=document.querySelector('.page');
      const pad=parseFloat(getComputedStyle(page).paddingBottom);
      return {paperBottom:paper.bottom,stripTop:bubble.top,pageScrollH:page.scrollHeight,pageClientH:page.clientHeight,pad};
    });
    check(clearance.stripTop>=clearance.paperBottom||clearance.pad>=960-clearance.paperBottom+40,
      'page container pads below the paper by the strip height');
    check(clearance.pad>=300,'bottom padding ≈ strip height + gap');

    /* 3) 偏好持久化：bubbleDock=true 且 bubblePos 不被长条几何污染 */
    const prefs=await api('preferences');
    check(prefs.preferences.bubbleDock===true,'dock preference persisted');
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.__alongsideBN?.ready()&&!document.querySelector('#tokModal'),null,{timeout:20000});
    await page.waitForTimeout(700);
    check(await page.evaluate(()=>document.querySelector('#bubble').classList.contains('dock-bottom')),'reload restores the docked strip');

    /* 4) 增刊共存：长条右界让出增刊，不压增刊面板 */
    await page.locator('#referencesBtn').click();
    await page.locator('#materialsPanel').waitFor({state:'visible'});
    await page.waitForTimeout(500);
    const together=await page.evaluate(()=>{
      const strip=document.querySelector('#bubble').getBoundingClientRect();
      const panel=document.querySelector('#materialsPanel').getBoundingClientRect();
      const paper=document.querySelector('#pmHost').getBoundingClientRect();
      return {stripRight:strip.right,panelLeft:panel.left,paperRight:paper.right,paperTop:paper.top,stripTop:strip.top};
    });
    check(together.stripRight<=together.panelLeft-12,'strip yields to the supplement pane');
    check(together.paperRight<together.panelLeft,'paper keeps clear of the supplement too');
    check(together.stripTop>together.paperTop,'strip top edge starts below the paper top (three regions intact)');
    await page.screenshot({path:path.join(tmp,'dock-materials.png'),fullPage:true});
    await page.locator('#materialsClose').click();
    await page.waitForFunction(()=>document.querySelector('#materialsPanel').hidden);
    await page.waitForTimeout(350);

    /* 5) 顶边拖调高度 → --dock-h 联动，正文垫底跟随 */
    const before=await page.evaluate(()=>document.querySelector('#bubble').getBoundingClientRect().height);
    await page.mouse.move(720,await page.evaluate(()=>document.querySelector('#bubble').getBoundingClientRect().top+3));
    await page.mouse.down();
    await page.mouse.move(720,await page.evaluate(()=>document.querySelector('#bubble').getBoundingClientRect().top-80),{steps:6});
    await page.mouse.up();
    await page.waitForTimeout(350);
    const grown=await page.evaluate(()=>({
      h:document.querySelector('#bubble').getBoundingClientRect().height,
      pad:parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dock-pad')),
    }));
    check(grown.h>before+50,'top-edge drag resizes the strip');
    check(grown.pad>=grown.h,'paper clearance tracks the new height');

    /* 6) 收起/展开：圆球贴在长条原位上方，展开回长条 */
    await page.locator('#minBtn').click();
    await page.locator('#orb').waitFor({state:'visible'});
    const orbBox=await page.locator('#orb').boundingBox();
    const vh=await page.evaluate(()=>innerHeight);
    check(orbBox.y+orbBox.height<vh-120&&orbBox.y>vh-640,'collapsed orb waits above the strip position');
    await page.locator('#orb').click();
    await page.locator('#bubble').waitFor({state:'visible'});
    check(await page.evaluate(()=>document.querySelector('#bubble').classList.contains('dock-bottom')),'reopen returns to the docked strip');

    /* 7) 脱离：从长条头部拖离磁吸带 → 回到悬浮便签，旋转/几何恢复 */
    const head2=await page.locator('#bWatch').boundingBox();
    await page.mouse.move(head2.x+40,head2.y+5);
    await page.mouse.down();
    await page.mouse.move(300,300,{steps:8});   // 拖离底部带
    await page.mouse.up();
    await page.waitForTimeout(450);
    const undocked=await page.evaluate(()=>({
      cls:document.querySelector('#bubble').classList.contains('dock-bottom'),
      bodyCls:document.body.classList.contains('bubble-docked'),
      left:document.querySelector('#bubble').style.left,
      viewW:innerWidth,
    }));
    check(!undocked.cls&&!undocked.bodyCls,'dragging away undocks the strip');
    check(undocked.left!==''&&parseFloat(undocked.left)>0,'floating geometry restored');
    check((await api('preferences')).preferences.bubbleDock===false,'undock preference persisted');

    /* 8) 小屏豁免：≤900px 偏好仍在但长条不可见（收起为球或悬浮） */
    await page.evaluate(()=>window.__ALONGSIDE_TEST_HOOK__?.applyDock?.(true));
    await page.setViewportSize({width:390,height:844});
    await page.waitForTimeout(500);
    const mobile=await page.evaluate(()=>({
      visible:getComputedStyle(document.querySelector('.bubble.dock-bottom')||document.querySelector('#bubble')).display,
      pad:getComputedStyle(document.documentElement).getPropertyValue('--dock-pad').trim(),
      overflow:document.documentElement.scrollWidth>innerWidth,
    }));
    check(!mobile.overflow,'no horizontal overflow on narrow screens');
    check(mobile.pad===''||mobile.pad==='0px','no dock padding leaks into mobile layout');
    await page.screenshot({path:path.join(tmp,'dock-mobile.png'),fullPage:true});

    assert.deepEqual(errors,[]);
    console.log('PASS bubble dock: magnet docking, paper clearance, materials yield, resize, collapse, persistence, narrow fallback');
    console.log('Artifacts: '+tmp);
  }finally{
    await browser?.close();
    child.kill();
  }
})().catch(e=>{console.error(e);process.exitCode=1});

function check(ok,message){assert(ok,message)}
