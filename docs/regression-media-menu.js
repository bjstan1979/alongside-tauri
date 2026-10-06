'use strict';
/* 回归：媒体块右键操作菜单（2026-10-01 用户报告无法对图片做任何操作）
 * 根因：右键菜单入口 pmCaptureLinkSelection 只认文本块——媒体块上返回
 * null 且不 preventDefault，浏览器原生菜单也不接管；BN side menu（拖拽
 * 句柄）未挂载。修复：pmCaptureMediaAt 探测媒体块 → mediaMenu 提供块操作。
 * 断言：右键图片出现 5 项块菜单；上移/剪切动作真实生效（块位置/删除）。
 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright');
const tb=require('./_tb.js');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
/* 200x140 纯色 PNG：1x1 测试图渲染高度不足，右键坐标会落到块外（伪失败） */
const PNG='data:image/png;base64,'+fs.readFileSync(path.join(__dirname,'_media-menu-img.b64'),'utf8').trim();
let pass=0,fail=0;const check=(n,ok,d)=>{ok?pass++:fail++;console.log('  '+(ok?'✓':'✗')+' '+n+(d?'  —— '+d:''));};
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-mmenu-'));
  for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)))fs.cpSync(path.join(root,f),path.join(tmp,f));
  for(const d of ['vendor','bn-assets'])fs.cpSync(path.join(root,d),path.join(tmp,d),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const token='media-menu-test';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
  process.once('exit',()=>{try{child.kill('SIGKILL');}catch{}});
  for(let i=0;i<100;i++){if(await fetch('http://127.0.0.1:'+port+'/').then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1400,height:950}});
  page.on('pageerror',e=>console.log('[pageerror]',String(e).slice(0,150)));
  await tb(page,token);
  await page.goto('http://127.0.0.1:'+port+'/',{waitUntil:'commit'});
  await page.waitForFunction(()=>!!(window.__alongsideBN&&window.__alongsideBN.ready()&&window.pmView),null,{timeout:20000});
  await page.waitForTimeout(500);
  await page.evaluate(png=>{
    const doc=window.__alongsideBN.getDocument();
    window.__alongsideBN.insertBlocks([{type:'image',props:{url:png,caption:''}}],doc[doc.length-1],'after');
  },PNG);
  await page.waitForTimeout(600);
  const imgBox=await page.locator('#pmHost img').first().boundingBox();
  const yIn=Math.max(4,Math.min(10,imgBox.height/2));
  /* 1) 右键图片 → 5 项媒体块菜单 */
  await page.mouse.click(imgBox.x+imgBox.width/2,imgBox.y+yIn,{button:'right'});
  await page.waitForTimeout(400);
  const items=await page.evaluate(()=>[...document.querySelectorAll('.page-link-context button')].map(b=>b.textContent));
  check('右键图片出现媒体块菜单（6 项：来路+5 动作）',items.length===6&&items.some(x=>x.includes('查看这段的来路'))&&items.some(x=>x.includes('复制 图片'))&&items.some(x=>x.includes('上移'))&&items.some(x=>x.includes('删除')),JSON.stringify(items));
  /* 2) 上移：块位置前移 */
  await page.evaluate(()=>{const bs=[...document.querySelectorAll('.page-link-context button')];bs.find(b=>b.textContent.includes('上移'))?.click();});
  await page.waitForTimeout(500);
  const idx=await page.evaluate(()=>window.__alongsideBN.getDocument().findIndex(b=>b.type==='image'));
  /* OCR#16 修复后的正确契约：i===1 的块上移到 idx 0（旧断言 idx===1 固化了「原地不动」缺陷） */
  check('上移后图片块位置前移',idx===0,'idx='+idx);
  /* 3) 剪切：块删除 + 剪贴板含 markdown */
  const box2=await page.locator('#pmHost img').first().boundingBox();
  await page.mouse.click(box2.x+box2.width/2,box2.y+Math.max(4,Math.min(10,box2.height/2)),{button:'right'});
  await page.waitForTimeout(300);
  await page.evaluate(()=>{const bs=[...document.querySelectorAll('.page-link-context button')];bs.find(b=>b.textContent.includes('剪切'))?.click();});
  await page.waitForTimeout(600);
  const cnt=await page.evaluate(()=>window.__alongsideBN.getDocument().filter(b=>b.type==='image').length);
  let clip='';
  try{await page.context().grantPermissions(['clipboard-read','clipboard-write']);clip=await page.evaluate(()=>navigator.clipboard.readText());}catch(e){clip='(读取失败)';}
  check('剪切后图片块已删除',cnt===0,'count='+cnt);
  check('剪贴板写入图片 markdown',clip.startsWith('![]('),String(clip).slice(0,40));
  /* 4) BN side menu（拖拽句柄）挂载：悬停块左侧应出现 */
  const box3=await page.evaluate(png=>{
    const doc=window.__alongsideBN.getDocument();
    window.__alongsideBN.insertBlocks([{type:'image',props:{url:png,caption:''}}],doc[doc.length-1],'after');
    return true;
  },PNG).catch(()=>null);
  if(box3!==null){
    await page.waitForTimeout(400);
    const box4=await page.locator('#pmHost img').last().boundingBox();
    if(!box4){ check('§4 悬停目标图存在',false,'boundingBox() 为 null——图片未挂载'); }
    else await page.mouse.move(box4.x-14,box4.y+Math.max(4,Math.min(10,box4.height/2)));
    await page.waitForTimeout(500);
    const side=await page.evaluate(()=>({
      handle:!!document.querySelector('.bn-side-menu [data-testid],.bn-side-menu > div')||!!document.querySelector('.bn-side-menu'),
      dragHandle:!!document.querySelector('[data-block-type-drag-handle],.bn-drag-handle'),
    }));
    check('悬停块左侧出现 BN side menu（拖拽句柄载体）',side.handle||side.dragHandle,JSON.stringify(side));
  }
  /* 5) 桌面协议：__alongsideMediaMenu capture/run 冒烟（Electron 原生菜单的页面侧半边） */
  {
    const proto=await page.evaluate(()=>{
      const doc=window.__alongsideBN.getDocument();
      const img=doc.find(b=>b.type==='image');
      if(!img)return {skip:true};
      const box=document.querySelector('#pmHost img').getBoundingClientRect();
      const token=window.__alongsideMediaMenu.capture(box.x+box.width/2,box.y+Math.max(4,Math.min(10,box.height/2)));
      return {skip:false,tokenOk:/^[a-f0-9]{32}$/.test(token||''),before:doc.filter(b=>b.type==='image').length};
    });
    if(proto.skip)check('桌面协议：工作区有图',false);
    else{
      await page.evaluate(t=>window.__alongsideMediaMenu.run(t,'copy'),proto.token);   /* OCR#7：删掉恒假的 tokenOk 三元——两支都取 proto.token */
      const clip=await page.evaluate(()=>navigator.clipboard.readText().catch(()=>''));
      /* OCR#6：cut 必须走真实产品路径 __alongsideMediaMenu.run(token,'cut')——
         此前由测试自己 deleteBlock 冒充，断言验证的是测试本身 */
      const token2=await page.evaluate(()=>{const b=document.querySelector('#pmHost img').getBoundingClientRect();return window.__alongsideMediaMenu.capture(b.x+b.width/2,b.y+Math.max(4,Math.min(10,b.height/2)));});
      await page.evaluate(t=>window.__alongsideMediaMenu.run(t,'cut'),token2);   /* run 为一次性令牌（与 runMenu 同口径）：每次动作前重新 capture */
      await page.waitForTimeout(300);
      const after=await page.evaluate(()=>window.__alongsideBN.getDocument().filter(b=>b.type==='image').length);
      check('桌面协议 capture 出令牌',proto.tokenOk);
      check('桌面协议 copy→剪贴板 markdown',clip.startsWith('![]('),String(clip).slice(0,30));
      check('桌面协议 cut→块删除（真实产品路径，'+proto.before+'→'+after+'）',after===proto.before-1);
    }
  }
  console.log('\n结果: '+pass+' 通过, '+fail+' 失败');
  try{child.kill('SIGKILL');}catch{}
  await browser.close();fs.rmSync(tmp,{recursive:true,force:true});
  process.exit(fail?1:0);
})().catch(e=>{console.error('FATAL',e);process.exit(2);});
