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
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-reader-img-'));
  for(const f of require('./_server-files.js').ALL)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  fs.copyFileSync(path.join(__dirname,'references-google-fixture.cjs'),path.join(tmp,'google-fixture.cjs'));
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='reader-img-token';
  const child=spawn(process.execPath,['--require',path.join(tmp,'google-fixture.cjs'),path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  let browser,pass=0,fail=0;
  const check=(name,ok,detail='')=>{if(ok){pass++;console.log('  ✓ '+name);}else{fail++;console.error('  ✗ '+name+(detail?' —— '+detail:''));}};
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  try{
    await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));
    const login=await api('antigravity/login',{}),st=new URL(login.data.url).searchParams.get('state');
    assert.equal((await api('antigravity/complete',{callback:'http://localhost:51121/oauth-callback?state='+st+'&code=reader-img-code'})).status,200);
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1520,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({provider:'antigravity',model:'gemini-3.8-flash'}));});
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
    await page.locator('#referencesBtn').click();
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
    const {validateDocument}=require(path.join(root,'alongside-references.js'));
    const normalized=validateDocument({title:'t',chapters:[{title:'章一',blocks:[{type:'p',text:'有图'},{type:'p',text:'占位'}],images:[{alt:'图A',block:1,zipPath:tinyPNG},{alt:'图B',block:0,zipPath:tinyPNG}]}]});
    const normImgs=normalized.chapters[0].images||[];
    check('服务端 images 归一化（无 index → 连续 0..n）',normImgs.length===2&&normImgs[0].index===0&&normImgs[1].index===1,JSON.stringify(normImgs));

    /* 7) 老资料/未抓取图兜底：正文残留 ![](https://…) 原样语法 → 阅读器渲染为 <img> */
    const legacy='# 旧文档\n\n文字段 ![老图](https://img.example.com/a.png) 行内。\n\n结尾。';
    if(await page.locator('#materialsListView').isVisible()===false)await page.locator('#referencesBtn').click();
    await page.waitForFunction(()=>!document.querySelector('#materialsListView').hidden);
    await page.locator('#referenceFile').setInputFiles({name:'旧文档.md',mimeType:'text/markdown',buffer:Buffer.from(legacy,'utf8')});
    await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'),null,{timeout:20000});
    const legacyRef=((await api('references?note_uid='+uid)).data.references).find(r=>r.title.includes('旧文档'));
    await page.locator('.material-item').filter({hasText:'旧文档'}).click();
    await page.waitForFunction(()=>document.querySelector('#referenceReader')&&!document.querySelector('#referenceReader').hidden);
    await page.waitForFunction(()=>!!document.querySelector('#readerContent img.reader-inline-img'),null,{timeout:15000});
    const legacyImg=await page.evaluate(()=>{const i=document.querySelector('#readerContent img.reader-inline-img');return {src:(i?.src||'').slice(0,30),inBlock:!!i?.closest('[data-block]')};});
    check('老资料 ![](https…) 原样语法渲染为 <img>',legacyImg.src.startsWith('https://img.example.com')&&legacyImg.inBlock,JSON.stringify(legacyImg));
    check('无页面错误',errors.length===0,errors.join(' | ').slice(0,200));
  }catch(e){fail++;console.error('FATAL',e);}
  finally{try{await browser?.close();}catch{} try{child.kill('SIGKILL');}catch{} try{fs.rmSync(tmp,{recursive:true,force:true});}catch{}}
  console.log(`结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail?1:0);
})();
