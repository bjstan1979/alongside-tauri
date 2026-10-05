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
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-zip-'));
  for(const f of ['alongside-bookshelves.js', 'alongside-bridge.js', 'alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js','alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='zip-isolated-token';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);let browser;
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});assert.equal(r.status,200,await r.clone().text());return r.json();};
  const check=s=>console.log('PASS: '+s);
  try{
    await until(()=>fetch(base).then(r=>r.ok).catch(()=>false));
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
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
