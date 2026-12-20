"use strict";
/* 浏览器回归 · 编辑器、格式与往返（10 个套件）
   用法：node test/browser/editor.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本；本域共享一个浏览器进程。
   套件 ← 原文件：
     formatting            ← test/regression-formatting.js
     selection-ui          ← test/regression-selection-ui.js
     md-roundtrip          ← test/regression-md-roundtrip.js
     diagrams              ← test/regression-diagrams.js
     note-hand             ← test/regression-note-hand.js
     host-modules          ← test/regression-host-modules.js
     editor-adapter        ← test/regression-editor-adapter.js
     paragraph-history     ← paragraph-history.js
     history-ui            ← test/regression-history-ui.js */
const { defineDomain } = require("../_domain");

defineDomain(module, { browser: true }, {

"long-writing": { origin: "long-writing.js", run: (require) => {
const assert=require('node:assert/strict');
const harness=require('./_harness');
(async()=>{
  const h=await harness.create({page:true,token:'isolated-writing',seed:{guide:true},
    initScript:()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'synthetic',model:'fixture'}))});
  const page=h.page;
  page.setDefaultTimeout(10000);
  const tool=(name,args={})=>page.evaluate(({name,args})=>executeToolCall({function:{name,arguments:JSON.stringify(args)}}),{name,args});
  const openPanel=async()=>{
    if(await page.locator('#orb').isVisible()) await page.locator('#orb').click();
    await page.locator('#resumeThink').click();
  };
  try{
    await page.evaluate(async()=>{
      await toolNewNote('长稿验证');
      await savePreference('review',false);
      await setEditorHTML('<h1>开篇</h1><p>这座桥究竟是谁建的？</p><p>这座桥究竟是谁建的？</p>');
      await toolSaveNote(null,true);
      const e=__alongsideBN._editor;
      e.setTextCursorPosition(e.document[2],'end');pmView.focus();
    });
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.insertText('呢');
    const place=await page.evaluate(()=>({id:__alongsideBN._editor.getTextCursorPosition().block.id,offset:pmView.state.selection.$head.parentOffset}));
    assert.equal((await tool('new_page')).ok,true);
    await page.evaluate(async()=>{
      await setEditorHTML('<h1>结尾</h1><p>是村民们一起建的。</p>');
      await toolSaveNote(null,true);
    });
    await page.reload({waitUntil:'domcontentloaded'});
    await require('./_tb').waitSettled(page);
    await openPanel();
    await page.locator('.resume-place > button').click();
    await page.waitForFunction(()=>state.pageId==='page-1' && !state.turningPage && pmView.hasFocus());
    assert.deepEqual(await page.evaluate(()=>({id:__alongsideBN._editor.getTextCursorPosition().block.id,offset:pmView.state.selection.$head.parentOffset})),place);
    console.log('PASS exact caret after switching pages and reloading');
    // Advance only the deadline clock. Event dispatch, persistence and the
    // response still run on the actual browser and isolated SQLite bridge.
    const saved=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/notes' &&
      r.request().method()==='POST' && r.request().postDataJSON().content_md.includes('连写结束'),{timeout:3500});
    await page.evaluate(()=>{
      const clock=performance.now.bind(performance);
      try{
        pmView.dispatch(pmView.state.tr.insertText('连写开始'));
        performance.now=()=>clock()+30001;
        pmView.dispatch(pmView.state.tr.insertText('连写结束'));
      }finally{delete performance.now;}
    });
    assert.equal((await saved).status(),200);
    await page.waitForFunction(()=>document.querySelector('#autosave').dataset.sync==='synced');
    console.log('PASS sustained editing triggers a database checkpoint before idle');
    const probe=await page.evaluate(()=>{
      const e=__alongsideBN._editor;
      const blocks=Array.from({length:400},(_,i)=>({type:i%40?'paragraph':'heading',content:i+' 风过河岸。'.repeat(20)}));
      blocks[10]={type:'bulletListItem',content:'父项',children:[{type:'bulletListItem',content:'子项'}]};
      blocks[17]={type:'paragraph',content:[]};
      blocks[26]={type:'paragraph',content:[{type:'text',text:'加粗',styles:{bold:true}}]};
      blocks[75].content='长块开头'+'春🌸'.repeat(8000)+'长块结尾';
      blocks.at(-1).content='末段标记';
      e.replaceBlocks(e.document,blocks);
      const times=[];
      for(let i=0;i<10;i++){
        const t=performance.now();
        e.updateBlock(e.document[205],{content:'中途改动'+i});
        times.push(Math.round(performance.now()-t));
      }
      const doc=e.document;
      const local=JSON.parse(localStorage.getItem('alongside.current_note.v2'));
      return {times,html:local.html===e.blocksToHTMLLossy(doc),md:local.md===e.blocksToMarkdownLossy(doc).trim()+'\n',
        last:local.document.blocks[205].content[0].text,id:doc[1].id};
    });
    console.log(probe);
    assert.ok(probe.html && probe.md && probe.last==='中途改动9');
    let part=await tool('read_workspace');
    assert.ok(part.ok && part.next && part.result.includes('风过河岸'));
    const edit=operations=>tool('edit_workspace',{operations,reply:'校验'});
    assert.equal((await edit([{op:'replace_all',markdown:'不应写入'}])).ok,false);
    const firstChunk=part.result;
    let all=firstChunk;
    while(part.next!=null){
      part=await tool('read_workspace',{chunk:part.next});
      assert.equal(part.ok,true,part.error);
      assert.ok(part.result.length<24500 && !part.result.includes('�'));
      all+=part.result;
    }
    assert.ok(all.includes('长块开头') && all.includes('长块结尾') && all.includes('末段标记'));
    assert.equal((all.match(/🌸/gu)||[]).length,8000);
    assert.ok((await edit([{op:'replace',target_id:probe.id,markdown:'已校验首段'}])).ok);
    part=await tool('read_workspace');
    await page.evaluate(()=>__alongsideBN._editor.updateBlock(__alongsideBN.getDocument()[3],{content:'已变更'}));
    assert.equal((await tool('read_workspace',{chunk:part.next})).ok,false);
    console.log('PASS paged snapshot, hidden rewrite guard and stale continuation');
    const before=await page.evaluate(()=>[state.pageId,noteToMarkdown(),state.workspaceRevision]);
    const pieces=[];
    let offset=0;
    do{
      const r=await tool('read_page',{review:true,offset});
      assert.equal(r.ok,true,r.error);
      pieces.push(...r.sections);
      offset=r.next;
    }while(offset!=null);
    assert.equal(pieces.filter(p=>p.position===1).map(p=>p.text).join(''),before[1]);
    assert.ok(pieces.at(-1).text.includes('是村民们一起建的'));
    assert.deepEqual(await page.evaluate(()=>[state.pageId,noteToMarkdown(),state.workspaceRevision]),before);
    console.log('PASS live and saved pages read in order without turning');
    const seen=[];
    let partial=false;
    await page.route('**/api/chat/completions*',async route=>{
      const body=route.request().postDataJSON();
      const r=JSON.parse(body.messages.findLast(m=>m.role==='tool').content);
      seen.push({r,write:body.tools.some(t=>t.function.name==='edit_workspace')});
      const delta=partial?{content:'提前结束测试'}:r.next==null?{content:'审稿测试完成'}:{tool_calls:[{index:0,id:'review-'+seen.length,type:'function',function:{name:'read_page',arguments:JSON.stringify({review:true,offset:r.next})}}]};
      const finish_reason=delta.tool_calls?'tool_calls':'stop';
      if(body.stream)await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta,finish_reason}]})+'\n\ndata: [DONE]\n\n'});
      else await route.fulfill({json:{choices:[{message:{role:'assistant',...delta},finish_reason}]}});
    });
    await openPanel();
    await page.getByRole('button',{name:'整本审稿',exact:true}).click();
    await page.waitForFunction(()=>!state.generating && document.querySelector('#bThread').textContent.includes('审稿测试完成'));
    assert.ok(seen.length>=3 && seen.every(x=>x.r.review && !x.write));
    assert.ok((await page.locator('#bThread').innerText()).includes('已提供全部 2 页正文'));
    assert.deepEqual(await page.evaluate(()=>[state.pageId,noteToMarkdown(),state.workspaceRevision]),before);
    console.log('PASS read-only review tool loop and coverage');
    partial=true;
    await openPanel();
    await page.getByRole('button',{name:'整本审稿',exact:true}).click();
    await page.waitForFunction(()=>!state.generating && document.querySelector('#bThread').textContent.includes('提前结束测试'));
    assert.ok((await page.locator('#bThread').innerText()).includes('后文尚未读取'));
    console.log('PASS incomplete review is explicitly labeled');
    await openPanel();
    await page.getByRole('button',{name:'清除位置',exact:true}).click();
    assert.equal(await page.locator('.resume-place').count(),0);
    await page.locator('#resumeThink').click();
    await openPanel();
    await page.getByRole('button',{name:'整本审稿',exact:true}).waitFor();
    assert.equal(await page.locator('.resume-place').count(),0);
  }finally{await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ formatting ══════════════════════════════════════════════════ */
"formatting": { origin: "regression-formatting.js", run: (require, __dirname, __filename) => {
'use strict';
// Isolated bridge/editor with real Chrome; never modifies production notes.
const {chromium}=require('playwright'),{spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const assert=require('node:assert/strict'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
(async()=>{
 /* 夹具/桥接走 harness：host/pm bundle 用仓库预构建版（harness 符号链接），
    省掉每次的两次 esbuild。格式化套件测的是 src/host 层行为，与 bundle 内容一致。 */
 const harness=require('./_harness');
 const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-formatting-' });
 const token='formatting-isolated';
 const bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
 const base=bridge.base, child=bridge.child;
 let browser;
 try{
  for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  browser=await harness.launchBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000);
  await tb(page,token);await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
  // Isolated real-browser geometry/lifecycle control using the actual module.
  const boundary=await browser.newPage({viewport:{width:1440,height:960}});
  await boundary.setContent('<style>.bn-drag-handle-menu,.bn-color-picker-dropdown{position:fixed;width:180px;height:150px;translate:var(--bn-bubble-avoid,0px) 0}</style><div id="bubble" style="position:fixed;left:100px;top:100px;width:300px;height:300px"></div><div class="bn-drag-handle-menu" style="left:200px;top:120px"></div><div class="bn-color-picker-dropdown" style="left:1240px;top:120px"></div>');
  const sense=require('esbuild').buildSync({entryPoints:[path.join(__dirname,'../src/bn/drag-menu-boundary.js')],bundle:true,format:'iife',globalName:'Boundary',write:false}).outputFiles[0].text;
  await boundary.addScriptTag({content:sense});
  await boundary.evaluate(()=>window.dispose=Boundary.installDragMenuBoundarySense());
  await boundary.waitForFunction(()=>document.querySelector('.bn-drag-handle-menu').getBoundingClientRect().left===410);
  assert.equal(await boundary.locator('.bn-color-picker-dropdown').evaluate(n=>n.getBoundingClientRect().right),1420,'right submenu is not shifted offscreen by main menu');
  await boundary.evaluate(()=>{dispose();document.querySelector('#bubble').style.left='150px';window.dispose=Boundary.installDragMenuBoundarySense();});
  await boundary.waitForFunction(()=>document.querySelector('.bn-drag-handle-menu').getBoundingClientRect().left===460);
  await boundary.evaluate(()=>document.querySelector('#bubble').style.left='180px');
  await boundary.waitForFunction(()=>document.querySelector('.bn-drag-handle-menu').getBoundingClientRect().left===490);
  await boundary.evaluate(()=>{window.styleMutations=0;new MutationObserver(ms=>styleMutations+=ms.length).observe(document.querySelector('.bn-drag-handle-menu'),{attributes:true,attributeFilter:['style']});});
  await boundary.waitForTimeout(200);assert.equal(await boundary.evaluate(()=>styleMutations),0,'avoidance does not mutate observed menu style');
  await boundary.evaluate(()=>{document.querySelector('#bubble').style.left='200px';dispose();});
  await boundary.waitForTimeout(100);
  assert.equal(await boundary.locator('.bn-drag-handle-menu').evaluate(n=>n.getBoundingClientRect().left),200,'dispose cancels pending rAF and clears shift');
  await boundary.close();console.log('PASS: independent menu shifts, same-element reinstall observation, no style loop, dispose control');
  await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
  if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
  await page.evaluate(async()=>{
   await toolNewNote('列表与工具栏');
   await setEditorHTML('<h1>列表与工具栏</h1><p>第一段 <strong>保留重点</strong> 和 <a href="https://example.com">参考链接</a></p><p>第二段也变成列表</p><p>第三段保持原样</p>');
  });
  const select=async(first,last=first)=>page.evaluate(({first,last})=>{
   const ed=window.__alongsideBN._editor,v=ed._tiptapEditor.view,blocks=ed.document;
   let from,to;v.state.doc.descendants((n,pos)=>{if(n.type.name==='blockContainer'){if(n.attrs.id===blocks[first].id)from=pos+2;if(n.attrs.id===blocks[last].id)to=pos+2+n.firstChild.content.size;}});
   v.focus();v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,from,to)));document.dispatchEvent(new Event('selectionchange'));
  },{first,last});
  const doc=()=>page.evaluate(()=>__alongsideBN.getDocument());
  // Legacy command bridge remains supported; the duplicate topbar controls do not.
  const toggleList=method=>page.evaluate(method=>__alongsidePM[method](window.pmView),method);
  assert.equal(await page.locator('#hDrop, #fmtBar [data-cmd="bold"], #fmtBar [data-cmd="italic"], #fmtBar [data-cmd="underline"], #fmtBar [data-cmd="insertUnorderedList"], #fmtBar [data-cmd="insertOrderedList"]').count(),0);
  assert.equal(await page.locator('#fmtBar button[data-cmd]').count(),4);   /* 格式命令按钮计数；非命令按钮（如尾部面板开关）不计 */
  // Self-drawn discussion entry: a scroll inside grace must move with the
  // selection, and a fully clipped selection must hide it.
  await page.evaluate(()=>setEditorHTML('<h1>滚动选区</h1>'+Array.from({length:50},(_,i)=>'<p>滚动回归第'+i+'段内容</p>').join('')));
  /* d343ad9 双栏布局后滚动容器是 .workspace-note-column（.page 不再滚动） */
  const findScroller=()=>document.querySelector('.workspace-note-column')||document.querySelector('.page');
  await page.evaluate(sc=>{sc.scrollTop=0;},await page.evaluate("(()=>document.querySelector('.workspace-note-column')||document.querySelector('.page'))()"));
  await select(8);await page.locator('#selBtn').waitFor({state:'visible'});
  const grace=await page.evaluate(()=>{
    const entry=document.querySelector('#selBtn');
    const scroller=document.querySelector('.workspace-note-column')||document.querySelector('.page');
    const before=parseFloat(entry.style.top);scroller.scrollTop+=30;scroller.dispatchEvent(new Event('scroll'));
    const after=parseFloat(entry.style.top);scroller.scrollTop+=800;scroller.dispatchEvent(new Event('scroll'));
    return {before,after,hidden:entry.style.display==='none'};
  });
  assert.ok(Math.abs((grace.before-grace.after)-30)<2,'grace scroll repositions entry with selection: '+JSON.stringify(grace));
  assert.equal(grace.hidden,true,'clipped selection hides entry during grace');
  console.log('PASS: real-browser self-drawn selection grace reposition and clipping');
  await page.evaluate(()=>{document.querySelector('.page').scrollTop=0;setEditorHTML('<h1>列表与工具栏</h1><p>第一段 <strong>保留重点</strong> 和 <a href="https://example.com">参考链接</a></p><p>第二段也变成列表</p><p>第三段保持原样</p>');});
  const original=await doc();
  await page.getByRole('button',{name:'撤销修改',exact:true}).click();
  assert.deepEqual(await doc(),original,'empty history must not undo the loaded document');
  await select(3);await page.keyboard.press('ArrowRight');await page.keyboard.type('误输入');
  assert.ok(JSON.stringify(await doc()).includes('误输入'));
  await page.getByRole('button',{name:'撤销修改',exact:true}).click();
  assert.deepEqual(await doc(),original,'undo removes accidental typing');
  await select(3);await page.keyboard.press('Backspace');
  assert.notDeepEqual(await doc(),original);
  await page.getByRole('button',{name:'撤销修改',exact:true}).click();
  assert.deepEqual(await doc(),original,'undo restores accidentally deleted text');

  /* d343ad9 双栏布局：≤900px 时 .writing-tools 整体隐藏（功能收进 .topbar），只验桌面宽度不溢出 */
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:844});
    if(width>900) assert.ok(await page.locator('#undoEditBtn').isVisible());
    assert.ok(await page.locator('.writing-tools').evaluate(e=>{if(getComputedStyle(e).display==='none')return true;return e.scrollWidth<=e.clientWidth;}),'toolbar does not overflow: '+JSON.stringify(await page.evaluate(()=>{const w=document.querySelector('.writing-tools');return {sw:w.scrollWidth,cw:w.clientWidth,disp:getComputedStyle(w).display};})))
    if(width<=900) continue;   /* 窄屏 fmtBar 收进顶栏，本段的格式化交互按桌面布局验证 */
    await select(1);
    const range=await page.evaluate(()=>({from:pmView.state.selection.from,to:pmView.state.selection.to}));
    const beforeHighlight=await doc();
    await page.locator('#fmtBar > [data-cmd="hl-green"]').click();
    assert.deepEqual(await page.evaluate(()=>({from:pmView.state.selection.from,to:pmView.state.selection.to})),range,'direct highlight preserves selected range');
    assert.equal(await page.evaluate(()=>pmView.hasFocus()),true,'direct highlight preserves editor focus');
    assert.notDeepEqual(await doc(),beforeHighlight,'direct highlight formats selected text');
    await page.locator('#fmtBar > [data-cmd="hl-green"]').click();
    assert.deepEqual(await doc(),beforeHighlight,'second click removes highlight without reselecting');
    assert.equal(await page.locator('#fontPlus').isVisible(),true,'font control needs no disclosure');
  }
  await page.setViewportSize({width:1440,height:960});
  await select(1);
  await page.locator('.bn-formatting-toolbar').waitFor({state:'visible'});
  const initialSurface=await page.locator('.bn-formatting-toolbar').evaluate(e=>({background:getComputedStyle(e).backgroundColor,menu:getComputedStyle(e).getPropertyValue('--bn-colors-menu-background')}));
  console.log('Initial toolbar surface: '+JSON.stringify(initialSurface));
  await toggleList('pmToggleBulletList');
  console.log('Bullet result: '+(await doc())[1].type+'; errors: '+JSON.stringify(errors));
  assert.equal((await doc())[1].type,'bulletListItem');
  assert.deepEqual((await doc())[1].content,original[1].content);assert.equal((await doc())[1].id,original[1].id);
  assert.notEqual(initialSurface.background,'rgba(0, 0, 0, 0)');
  await toggleList('pmToggleBulletList');assert.equal((await doc())[1].type,'paragraph');
  await select(1,2);await toggleList('pmToggleOrderedList');
  let after=await doc();assert.deepEqual(after.slice(1,3).map(b=>b.type),['numberedListItem','numberedListItem']);assert.deepEqual(after[3],original[3]);assert.deepEqual(after[1].content,original[1].content);
  await page.locator('#fontPlus').click();
  const fontSize=await page.locator('#fontVal').innerText();
  await page.getByRole('button',{name:'撤销修改',exact:true}).click();
  assert.deepEqual((await doc()).slice(1,3),original.slice(1,3),'toolbar undo restores the most recent edit');
  assert.equal(await page.locator('#fontVal').innerText(),fontSize,'undo must not reset font size');
  await page.keyboard.press('Control+Shift+z');assert.deepEqual((await doc()).slice(1,3).map(b=>b.type),['numberedListItem','numberedListItem']);
  await select(1,2);await toggleList('pmToggleBulletList');assert.deepEqual((await doc()).slice(1,3).map(b=>b.type),['bulletListItem','bulletListItem']);
  await toggleList('pmToggleBulletList');assert.deepEqual((await doc()).slice(1,3),original.slice(1,3));
  console.log('PASS: list command bridge, mixed range conversion, toggle-off, marks/links/IDs, single-step undo and redo');
  await select(1,2);
  await page.evaluate(()=>{__alongsideEditGuard.allowedIds=new Set([__alongsideBN.getDocument()[1].id]);__alongsideEditGuard.active=true;});
  await toggleList('pmToggleOrderedList');assert.deepEqual((await doc()).slice(1,3),original.slice(1,3),'mixed protected range must be rejected atomically');
  await select(1);await toggleList('pmToggleOrderedList');assert.equal((await doc())[1].type,'numberedListItem');
  const guarded=await doc();
  await page.getByRole('button',{name:'撤销修改',exact:true}).click();
  assert.deepEqual(await doc(),guarded,'toolbar undo must not bypass the proposal guard');

  await page.evaluate(()=>__alongsideEditGuard.active=false);
  await toggleList('pmToggleOrderedList');assert.equal((await doc())[1].type,'paragraph');
  console.log('PASS: list transactions respect the existing proposal edit guard');
  await page.evaluate(()=>{const ed=__alongsideBN._editor;ed.updateBlock(ed.document[1],{children:[{id:'nested-format',type:'bulletListItem',content:'嵌套文字'}]});});
  await select(1);await toggleList('pmToggleOrderedList');assert.equal((await doc())[1].children[0].id,'nested-format');
  await page.evaluate(()=>toolSaveNote(null,true));
  const saved=await doc();await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.deepEqual(await doc(),saved);
  console.log('PASS: nested children and formatted lists persist through save and reload');
  for(const [name,type]of [['Bullet List','bulletListItem'],['Numbered List','numberedListItem']]){
   await select(1);await page.locator('.bn-formatting-toolbar button').first().click();
   await page.locator('.bn-select, .bn-toolbar-select').getByRole('menuitem',{name,exact:true}).click();
   assert.equal((await doc())[1].type,type);
   assert.deepEqual((await doc())[1].content,original[1].content);
  }
  console.log('PASS: native BlockNote dropdown offers working bullet and numbered lists without topbar duplicates');
  for(const theme of ['paper','night']){
   await page.evaluate(t=>document.body.dataset.theme=t,theme);await select(1);
   const bar=page.locator('.bn-formatting-toolbar');await bar.waitFor({state:'visible'});
   await page.waitForFunction(()=>{let e=document.querySelector('.bn-formatting-toolbar');if(!e)return false;for(;e;e=e.parentElement)if(Number(getComputedStyle(e).opacity)<.99)return false;return true;});
   const barColor=await bar.evaluate(e=>getComputedStyle(e).backgroundColor);assert.notEqual(barColor,'rgba(0, 0, 0, 0)');
   const textColor=await bar.locator('button').first().evaluate(e=>getComputedStyle(e).color);
   /* paper 的 ink 在 Riso 改版（6687dee 后续）定为 #23262b；旧值 rgb(45,38,32) 已过期 */
   const expectedText=theme==='paper'?'rgb(35, 38, 43)':'rgb(236, 234, 228)';
   assert.equal(textColor,expectedText,'portal controls keep theme-readable text on the menu surface');
   await page.screenshot({path:path.join(tmp,'formatting-'+theme+'.png')});
   // The block-type dropdown has its own surface; the opaque bar cannot cover it.
   await bar.locator('button').first().click();
   const typeMenu=page.locator('.bn-select, .bn-toolbar-select');await typeMenu.waitFor({state:'visible'});
   await page.waitForFunction(()=>{let e=document.querySelector('.bn-select, .bn-toolbar-select');if(!e)return false;for(;e;e=e.parentElement)if(Number(getComputedStyle(e).opacity)<.99)return false;return true;});
   const menuSurface=await typeMenu.evaluate(e=>({background:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color,classes:e.className,items:[...e.querySelectorAll('[role="menuitem"]')].map(i=>({text:i.textContent,color:getComputedStyle(i).color}))}));
   console.log('Block-type menu '+theme+': '+JSON.stringify(menuSurface));
   await page.screenshot({path:path.join(tmp,'block-type-'+theme+'.png')});
   assert.equal(menuSurface.background,barColor,'block-type dropdown matches the opaque toolbar surface');
   assert.equal(menuSurface.color,textColor,'block-type dropdown text stays readable');
   assert.ok(menuSurface.items.length>2);assert.ok(menuSurface.items.every(i=>i.color===textColor));
   // Force an actual overlap with both host discussion buttons; hit-testing must
   // still reach the menu, not merely report a larger child z-index.
   await typeMenu.evaluate(menu=>{
    const target=[...menu.querySelectorAll('[role="menuitem"]')].find(n=>n.textContent==='Heading 2'),r=target.getBoundingClientRect();
    window.savedSelectionStyles=[...document.querySelectorAll('.sel-btn')].map(n=>[n,n.getAttribute('style')]);
    for(const [n]of window.savedSelectionStyles)Object.assign(n.style,{display:'flex',left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px',animation:'none'});
   });
   const headingHit=await typeMenu.evaluate(menu=>{const target=[...menu.querySelectorAll('[role="menuitem"]')].find(n=>n.textContent==='Heading 2'),r=target.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {ok:target.contains(hit),hit:hit?.outerHTML?.slice(0,250),stack:[menu,...function*(){let n=menu;while(n.parentElement){n=n.parentElement;yield n;}}()].map(n=>({tag:n.tagName,cls:n.className,z:getComputedStyle(n).zIndex,position:getComputedStyle(n).position,transform:getComputedStyle(n).transform})).slice(0,8)};});
   assert.ok(headingHit.ok,'heading option stays above discussion buttons: '+JSON.stringify(headingHit));
   await page.screenshot({path:path.join(tmp,'heading-overlap-'+theme+'.png')});
   await typeMenu.getByRole('menuitem',{name:theme==='paper'?'Paragraph':'Heading 2',exact:true}).click();
   await page.evaluate(()=>{for(const[n,s]of window.savedSelectionStyles){if(s===null)n.removeAttribute('style');else n.setAttribute('style',s);}delete window.savedSelectionStyles;});
   assert.equal((await doc())[1].type,theme==='paper'?'paragraph':'heading','dropdown selection still changes the block type');
   await typeMenu.waitFor({state:'hidden'});
   await page.evaluate(()=>{const ed=__alongsideBN._editor;ed.setTextCursorPosition(ed.document.at(-1),'end');ed.focus();});
   await page.keyboard.press('Enter');await page.keyboard.type('/');
   const menu=page.locator('.bn-suggestion-menu');await menu.waitFor({state:'visible'});
   assert.equal(await menu.evaluate(e=>getComputedStyle(e).backgroundColor),barColor,'formatting toolbar matches slash menu surface');
   await page.keyboard.press('Escape');await page.keyboard.press('Backspace');
   await page.locator('#pmHost .bn-block-content').nth(1).hover();
   await page.locator('[data-test="dragHandle"]').click();
   const handleMenu=page.locator('.bn-drag-handle-menu');await handleMenu.waitFor({state:'visible'});
   await page.waitForFunction(()=>{const e=document.querySelector('.bn-drag-handle-menu');return e&&Number(getComputedStyle(e).opacity)>.99;});
   const handleSurface=await handleMenu.evaluate(e=>({background:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color,items:[...e.querySelectorAll('button')].map(b=>({text:b.textContent,color:getComputedStyle(b).color}))}));
   assert.equal(handleSurface.background,barColor,'six-dot block menu has the same opaque surface');
   assert.ok(handleSurface.items.some(i=>i.text==='Colors'));
   /* d343ad9 双栏布局后 #bubble 是 shell 内的固定栏（position:relative + inset:auto!important），
      不再是可自由摆放的浮层——拖拽菜单与气泡不可能重叠，避让断言只保留「还原位置」稳定性。 */
   {
    await page.waitForTimeout(400);   /* floating-ui 开菜单后可能翻转重定位，等稳定 */
    const natural=await handleMenu.evaluate(e=>e.getBoundingClientRect().left);
    await page.waitForFunction(x=>{const m=document.querySelector('.bn-drag-handle-menu');return m&&Math.abs(m.getBoundingClientRect().left-x)<=2;},natural,{timeout:5000});
    await page.screenshot({path:path.join(tmp,'drag-menu-stable-'+theme+'.png')});
    /* floating-ui 自身可能因固定浮层重摆菜单（对照实验证实与本功能无关）；
       本功能的契约是：不真正重叠时模块零位移（变量为空、translate 为 0） */
    const idle=await handleMenu.evaluate(e=>({shift:getComputedStyle(e).getPropertyValue('--bn-bubble-avoid'),translate:getComputedStyle(e).translate}));
    assert.equal(parseFloat(idle.shift),0,'不重叠时菜单独立位移必须为零');
    assert.equal(idle.translate,'0px','不重叠时菜单不得被本功能平移');

   }
   await handleMenu.locator('.bn-menu-item').filter({hasText:/Colors/i}).hover();
   const colorMenu=page.locator('.bn-color-picker-dropdown');await colorMenu.waitFor({state:'visible'});
   await page.waitForFunction(()=>{const e=document.querySelector('.bn-color-picker-dropdown');return e&&Number(getComputedStyle(e).opacity)>.99;});
   const colorSurface=await colorMenu.evaluate(e=>({background:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color,option:getComputedStyle(e.querySelector('[data-test="background-color-yellow"]')).color}));
   assert.equal(colorSurface.background,barColor,'block color submenu has the same opaque surface');
   assert.equal(colorSurface.option,textColor,'block color options stay readable on the menu surface');
   await page.screenshot({path:path.join(tmp,'block-colors-'+theme+'.png')});
   await colorMenu.locator('[data-test="background-color-yellow"]').click();
   assert.equal((await doc())[1].props.backgroundColor,'yellow','choosing a block color still applies it');
   await page.evaluate(()=>{const ed=__alongsideBN._editor;ed.updateBlock(ed.document[1],{props:{backgroundColor:'default'}});});
  }
  console.log('PASS: toolbar, block-type dropdown and six-dot color menus are opaque in day/night; color selection works');
  await page.setViewportSize({width:390,height:844});await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
  /* d343ad9 移动端是 tab 切换：先切到「笔记正文」视图，pmHost 才在 DOM 里可见 */
  await page.locator('[data-workspace-view="note"]').click();
  await tb.waitSettled(page);
  if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
  await page.evaluate(()=>document.body.dataset.theme='paper');await select(1);
  assert.equal(await page.locator('.bn-formatting-toolbar').count(),0,'mobile selection uses the system menu');
  assert.equal(await page.locator('#selBtn').isVisible(),false);
  await page.screenshot({path:path.join(tmp,'native-selection-mobile.png')});
  await page.keyboard.press('Escape');
  await page.locator('#pmHost .bn-block-content').nth(1).hover();
  await page.locator('[data-test="dragHandle"]').click();
  const mobileHandleMenu=page.locator('.bn-drag-handle-menu');await mobileHandleMenu.waitFor({state:'visible'});
  assert.equal(await mobileHandleMenu.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(251, 251, 249)');
  await mobileHandleMenu.locator('.bn-menu-item').filter({hasText:/Colors/i}).hover();
  const mobileColors=page.locator('.bn-color-picker-dropdown');await mobileColors.waitFor({state:'visible'});
  await page.waitForFunction(()=>{const e=document.querySelector('.bn-color-picker-dropdown');return e&&Number(getComputedStyle(e).opacity)>.99;});
  assert.equal(await mobileColors.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(251, 251, 249)');
  await page.screenshot({path:path.join(tmp,'block-colors-mobile.png')});
  await mobileColors.locator('[data-test="background-color-yellow"]').click();
  assert.equal((await doc())[1].props.backgroundColor,'yellow');
  console.log('PASS: narrow-screen selection has no formatting popup; six-dot color menu remains usable');
  assert.deepEqual(errors,[]);console.log('Screenshots: '+tmp);
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ selection-ui ════════════════════════════════════════════════ */
"selection-ui": { origin: "regression-selection-ui.js", run: (require, __dirname, __filename) => {
'use strict';
// Isolated bridge/editor with real Chrome; never modifies production notes.
const {chromium}=require('playwright'),{spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const assert=require('node:assert/strict'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
(async()=>{
  let bridge, base, port, token, child;
 const harness=require('./_harness');
 const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-selection-ui-' });
token='formatting-isolated';
 bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
 base=bridge.base; child=bridge.child; port=bridge.port;
 let browser;
 try{

  browser=await harness.launchBrowser();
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
  await page.route('**/api/chat/completions*',async route=>{requests.push(route.request().postDataJSON());await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:'我们先一起读这句。'},finish_reason:null}]})+'\n\ndata: [DONE]\n\n'});});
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
}},

/* ═══ md-roundtrip ════════════════════════════════════════════════ */
"md-roundtrip": { origin: "regression-md-roundtrip.js", run: (require, __dirname, __filename) => {
"use strict";
/* Markdown 往返黄金语料性质测试（P1-4，见 docs/project-assessment-2026-09.md）。
   管线：md --mdToNoteHTMLSafe--> 工作区 HTML --setEditorHTML--> BN 块 --docToMarkdown--> md。
   每条语料断言三层不变量：
     A. 忠实：app 方言的语料一次往返后 md1 === md0（foreign 语料豁免，见 corpus 注记）
     B. 幂等：md1 === md2 === md3（三轮导出-重导计数恒定）
     C. 结构：相邻两次导入的块结构（id 按文档序归一后）逐键相等（AlongsideCore.equal）
   外加黄金层：每条语料的 md1 必须等于语料文件里锁定的 golden——BlockNote 升级或
   序列化改动导致输出漂移时门禁变红，强制人工重验后 --bless 重锁。
   用法：node scripts/run-tests.cjs browser/editor:md-roundtrip [-- --bless]
   --bless：以当前输出重写语料文件的 golden 字段（审查 diff 后再提交，不得盲锁）。
   已知 md 不承载的属性（语料不做要求，见 README「Markdown 不承载全部编辑器属性」）：
   下划线、块背景色、对齐、列宽。隔离桥接 + 系统 Chrome，不接触生产数据。 */
const { chromium } = require("playwright");
const tb = require("./_tb");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const CORPUS = path.join(__dirname, "md-roundtrip-corpus.json");
const BLESS = process.argv.includes("--bless");
const harness = require('./_harness');
const tmp = harness.fixtureDir({ kind:'full', prefix:'alongside-md-roundtrip-' });
const TOKEN = "MD_ROUNDTRIP_TOKEN";
/* 端口/令牌/就绪统一交给 harness（原来手写 22900+rand 段并自己写 token 文件） */
let boot = null;
const bootBridge = () => harness.startBridge({ cwd: tmp, token: TOKEN, stdio: "ignore" });
let pass = 0, fail = 0, blessed = 0;
const problems = [];
function check(name, ok, detail = ""){
  if(ok){ pass++; console.log("  ✓ " + name); }
  else { fail++; console.error("  ✗ " + name + (detail ? " —— " + detail : "")); problems.push(name + (detail ? "： " + detail : "")); }
}
/* BASE/bridge 由 IIFE 内的 startBridge 得到（CJS 不允许顶层 await） */
let BASE = "", bridge = null;
const waitBridge = async () => {
  boot = await bootBridge();
  BASE = boot.base;
  bridge = boot.child;
};
const firstDiff = (a, b) => {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while(i < n && a[i] === b[i]) i++;
  const show = s => JSON.stringify(s.slice(Math.max(0, i - 30), i + 40));
  const cc = x => i < x.length ? "U+" + x.codePointAt(i).toString(16) : "EOF(len " + x.length + ")";
  return `首个差异@${i}：got[${cc(a)}] want[${cc(b)}] 上下文 got=${show(a)} want=${show(b)}`;
};
(async () => {
  await waitBridge();
  const corpus = JSON.parse(fs.readFileSync(CORPUS, "utf8"));
  const browser = await harness.launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await require("./_tb").hostHarness(page);
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(String(e.message || e)));
  await page.addInitScript(t => {
    try{ localStorage.clear(); localStorage.setItem("alongside_bridge_token", t); localStorage.setItem("alongside.mode", "quiet"); }catch(e){}
  }, TOKEN);
  await page.goto(BASE + "/", { waitUntil: "commit", timeout: 15000 });
  await page.waitForFunction(() => !!(window.pmView && window.__alongsidePM && window.__alongsideBN && window.__alongsideBN.ready()), null, { timeout: 20000 });

  for(const c of corpus.cases){
    console.log("▸ " + c.name);
    const r = await page.evaluate(async c => {
      const PM = window.__alongsidePM, BN = window.__alongsideBN;
      const setDoc = async html => {
        if(!setEditorHTML(html)) throw new Error("setEditorHTML 返回 false");
        await new Promise(r2 => setTimeout(r2, 450));
        /* 硬重挂后文档可能尚未稳定：连续两次采样一致才继续，防读取时序抖动 */
        let last = null;
        for(let k = 0; k < 10; k++){
          const cur = JSON.stringify(BN.getDocument());
          if(cur === last) break;
          last = cur;
          await new Promise(r2 => setTimeout(r2, 120));
        }
        if(!BN.ready()) throw new Error("替换后编辑器未就绪");
      };
      /* 块 id 按文档序归一：md 不携带 id，导入必然重新生成 uuid，结构比较只看形状 */
      const norm = blocks => {
        let i = 0;
        const walk = bs => (bs || []).map(b => {
          const out = { ...b, id: "n" + (i++) };
          if(b.children && b.children.length) out.children = walk(b.children);
          return out;
        });
        return walk(blocks);
      };
      const types = bs => (bs || []).map(b => b.type + (b.children && b.children.length ? "(" + types(b.children) + ")" : ""));
      /* md 语料走载入管线（mdToNoteHTMLSafe）；html 语料直接注入真实样式，
         用于固定点盲区（如 ~~文字~~ 字面量与 strike 样式往返同形，只有样式种子能区分） */
      const seed = c.html != null ? c.html : mdToNoteHTMLSafe(c.md);
      await setDoc(seed);
      const doc0 = BN.getDocument();
      const md1 = PM.docToMarkdown();
      await setDoc(mdToNoteHTMLSafe(md1));
      const doc1 = BN.getDocument();
      const md2 = PM.docToMarkdown();
      await setDoc(mdToNoteHTMLSafe(md2));
      const doc2 = BN.getDocument();
      const md3 = PM.docToMarkdown();
      return { types0: types(doc0), types1: types(doc1), md1, md2, md3,
        idem: md1 === md2 && md2 === md3,
        struct: window.AlongsideCore ? AlongsideCore.equal(norm(doc1), norm(doc2)) : JSON.stringify(norm(doc1)) === JSON.stringify(norm(doc2)),
        struct0: window.AlongsideCore ? AlongsideCore.equal(norm(doc0), norm(doc1)) : JSON.stringify(norm(doc0)) === JSON.stringify(norm(doc1)),
        n0: JSON.stringify(norm(doc0)), n1: JSON.stringify(norm(doc1)) };
    }, c);
    const canonical = r.md1;
    const golden = c.golden == null ? canonical : c.golden;
    if(!BLESS && c.md != null) check("忠实（md1===md0）", c.foreign || r.md1 === c.md, c.foreign ? "foreign 语料豁免" : firstDiff(r.md1, c.md));
    check("幂等（md1===md2===md3）", r.idem, firstDiff(r.md2, r.md3));
    check("结构等价（doc1≡doc2）", r.struct);
    if(c.html != null) check("样式保真（doc0≡doc1）", r.struct0, r.struct0 ? "" : firstDiff(r.n0, r.n1) + " | md1=" + JSON.stringify(r.md1));
    if(!BLESS) check("黄金锁定（md1===golden）", canonical === golden, canonical === golden ? "" : firstDiff(canonical, golden));
    if(BLESS){
      c.golden = canonical;
      blessed++;
      console.log("    bless → " + JSON.stringify(canonical));
      console.log("    块形 " + r.types0 + "  ⇒  " + r.types1);
    } else if(canonical !== golden){
      console.log("    got  md1=" + JSON.stringify(canonical));
      console.log("    want golden=" + JSON.stringify(golden));
      console.log("    块形 " + r.types0 + "  ⇒  " + r.types1);
    }
    if(pageErrors.length){ check("无页面错误", false, pageErrors.join(" | ")); pageErrors.length = 0; }
  }
  await browser.close();
  if(BLESS){
    if(problems.length){
      console.error(`\nBLESS 中止：${problems.length} 项结构性不变量（幂等/结构）未过，禁止带病锁定黄金。先修序列化再 bless。`);
      problems.forEach(p => console.error("  ✗ " + p));
      process.exitCode = 1;
    } else {
      fs.writeFileSync(CORPUS, JSON.stringify(corpus, null, 2) + "\n");
      console.log(`\n已重锁 ${blessed} 条语料黄金 → ${path.relative(ROOT, CORPUS)}。请人工审查 diff：bless 只记录现状，不证明现状正确。`);
    }
  } else {
    console.log(`\nmd 往返黄金语料：${pass} 项断言，${fail} 失败（语料 ${corpus.cases.length} 条 × 忠实/幂等/结构/黄金）`);
    process.exitCode = fail ? 1 : 0;
  }
})().catch(e => { console.error("FATAL:", e); process.exitCode = 1; }).finally(() => { try{ bridge.kill("SIGTERM"); }catch(e){} });
}},

/* ═══ diagrams ════════════════════════════════════════════════════ */
"diagrams": { origin: "regression-diagrams.js", run: (require, __dirname, __filename) => {
"use strict";
// Isolated Chrome + bridge + database. No production note writes or model calls.
const { chromium } = require("playwright"),tb=require("./_tb");
const { spawn } = require("node:child_process");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), net = require("node:net");
const assert = require("node:assert/strict");
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";
const sample = `mindmap
  root((红楼梦的那些事))
    人物与相遇
      宝黛初见
      木石前盟
    大观园日常
      海棠诗社
      刘姥姥进园
    阅读与追问
      从一次相遇理解人物关系的变化与故事的发展
      留给下次讨论`;
(async () => {
  let bridge, base, port, token, child;
  const root = path.resolve(__dirname, "..");
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-harness-' });
  token="isolated-diagram-test";
  bridge=await harness.startBridge({ cwd:tmp, token:'isolated-diagram-test', stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  let browser;
  try {
    for (let i = 0; i < 80; i++) {
      if (await fetch(base + "/alongside-notes.html").then(r => r.ok).catch(() => false)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    browser = await harness.launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1050 }, colorScheme: "light" });
    page.setDefaultTimeout(15000);
    // Local-only test: vendor render and system Chinese fallback must suffice.
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await require("./_tb")(page, token);
    await page.addInitScript(() => { localStorage.setItem("alongside.mode", "quiet"); localStorage.setItem("alongside.theme", "paper"); });
    await page.goto(base + "/alongside-notes.html", { waitUntil: "commit" });
    await require("./_tb").waitSettled(page);
    await page.evaluate(async code => {
      await setEditorHTML('<h1>红楼梦的那些事</h1><p>把散落的阅读印象，慢慢连成自己的理解。</p>');
      const ed = __alongsideBN._editor;
      ed.insertBlocks([{ id: 'map-test', type: 'diagram', content: code }], ed.document.at(-1), 'after');
    }, sample);
    const map = page.locator('.bn-diagram-block[data-block-id="map-test"]');
    const waitMap = async (tone = "light", tree = false) => {
      await map.locator(`svg[data-alongside-mindmap="${tone}"] .node${tree ? '.am-root' : '.section-root'}`).waitFor();
    };
    const source = () => page.evaluate(() => __alongsideBN.getBlock('map-test').content.map(c => c.text || '').join(''));
    await waitMap('light', true);
    assert.equal(await page.evaluate(() => __alongsideBN.getBlock('map-test').props.layout), 'tree');
    await map.getByRole('button', { name: '放射', exact: true }).click();
    await waitMap();
    assert.match(await page.evaluate(() => noteToMarkdown()), /alongside-diagram-layout: radial/);
    assert.match(await page.evaluate(() => workspaceHTML()), /data-layout="radial"/);
    assert.equal(await map.locator('svg g.node').count(), 10);
    const paints = await map.locator('svg g.node').evaluateAll(nodes => nodes.map(n => ({ depth: n.dataset.mapDepth, branch: n.dataset.mapBranch, fill: n.querySelector(':scope > path, :scope > circle, :scope > rect').style.fill })));
    assert.equal(paints[0].depth, '0');
    assert.equal(paints[0].fill, 'rgb(52, 75, 67)');
    assert.notEqual(paints[1].fill, paints[2].fill);
    assert.equal(paints[1].branch, paints[2].branch);
    assert.equal(await source(), sample);
    await map.screenshot({ path: path.join(tmp, 'radial-light.png') });
    console.log('PASS: offline radial rendering, dark centre, branch lineage and depth hierarchy');

    await map.getByRole('button', { name: '树形', exact: true }).click();
    await waitMap('light', true);
    assert.equal(await map.locator('svg g.node').count(), 10);
    assert.equal(await map.locator('svg path[marker-end]').count(), 0);
    assert.equal(await source(), sample);
    const wrapped = await map.locator('svg foreignObject').evaluateAll(els => els.some(e => Number(e.getAttribute('height')) > 30 && e.textContent.includes('从一次相遇')));
    assert.equal(wrapped, true, 'long Chinese node wraps before layout');
    await map.screenshot({ path: path.join(tmp, 'tree-light.png') });
    console.log('PASS: tree layout, no arrows, long Chinese wrapping, source unchanged');

    await page.evaluate(() => document.body.dataset.theme = 'night');
    await waitMap('dark', true);
    await map.screenshot({ path: path.join(tmp, 'tree-night.png') });
    await map.locator('svg').click({ position: { x: 20, y: 20 } });
    assert.equal(await page.locator('#lightbox svg').getAttribute('data-alongside-mindmap'), 'dark');
    assert.equal(await page.locator('#lightbox svg').evaluate(s => getComputedStyle(s).backgroundColor), 'rgb(37, 35, 30)');
    await page.locator('#lightbox').click({ position: { x: 2, y: 2 } });
    const exported = await page.evaluate(() => buildPrettyExportHTML().html);
    const exportPage = await browser.newPage();
    await exportPage.setContent(exported);
    assert.equal(await exportPage.locator('svg[data-alongside-mindmap="dark"]').count(), 1);
    assert.equal(await exportPage.locator('svg .am-root > rect').evaluate(s => getComputedStyle(s).fill), 'rgb(59, 81, 71)');
    await exportPage.close();
    await map.getByRole('button', { name: '放射', exact: true }).click();
    await waitMap('dark');
    await map.screenshot({ path: path.join(tmp, 'radial-night.png') });
    const positions = await map.locator('svg g.node').evaluateAll(ns => ns.map(n => n.getAttribute('transform')));
    assert.equal(await source(), sample);
    console.log('PASS: live night switch, both layouts, lightbox and standalone HTML preserve theme');

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => document.body.dataset.theme = 'paper');
    await waitMap('light');
    assert.deepEqual(await map.locator('svg g.node').evaluateAll(ns => ns.map(n => n.getAttribute('transform'))), positions, 'theme changes must not shuffle the radial layout');
    await page.evaluate(() => delete document.body.dataset.theme);
    await waitMap('dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await waitMap('light');
    console.log('PASS: explicit theme overrides OS; auto responds to OS changes');

    await map.getByRole('button', { name: '分栏', exact: true }).click();
    assert.equal(await map.locator('.bn-diagram-source').isVisible(), true);
    await page.setViewportSize({ width: 390, height: 844 });
    /* 窄屏是「笔记正文／对话」页签：先切到笔记视图，图表块才在布局里 */
    await page.locator('[data-workspace-view="note"]').click();
    await tb.waitSettled(page);
    assert.equal(await map.locator('.bn-diagram-body').evaluate(e => getComputedStyle(e).flexDirection), 'column');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await map.screenshot({ path: path.join(tmp, 'mobile-split.png') });
    /* 窄屏仅用于该截图；后续源码编辑/预览断言回到桌面视口（窄屏下预览区被折叠） */
    await page.setViewportSize({ width: 1200, height: 900 });
    await map.getByRole('button', { name: '源码', exact: true }).click();
    const codeInput = map.locator('.bn-diagram-source');
    await codeInput.click();
    // Place a deterministic native editor cursor; Ctrl+End is a document-level
    // shortcut, not a reliable way to choose the end of this source block.
    await page.evaluate(() => { __alongsideBN._editor.setTextCursorPosition('map-test', 'end'); __alongsideBN._editor.focus(); });
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('    新的阅读线索');
    assert.equal(await source(), sample + '\n    新的阅读线索', 'source editing appends a new node without flattening indentation');
    await map.getByRole('button', { name: '预览', exact: true }).click();
    await waitMap();
    assert.ok((await source()).includes('\n    新的阅读线索'));
    await page.evaluate(async () => { const html = workspaceHTML(); await setEditorHTML(html); });
    await page.locator('.bn-diagram-preview svg[data-alongside-mindmap]').waitFor();
    assert.ok(await page.locator('.bn-diagram-preview svg').textContent().then(s => s.includes('新的阅读线索')));
    const saved = await page.evaluate(() => toolSaveNote(null, true));
    assert.ok(!saved.includes('失败'), saved);
    await page.reload({ waitUntil: 'commit' });
    await require('./_tb').waitSettled(page);
    await page.locator('.bn-diagram-preview svg[data-alongside-mindmap]').waitFor();
    assert.equal(await page.evaluate(() => __alongsideBN.getDocument().find(b => b.type === 'diagram').content.map(c => c.text || '').join('')), sample + '\n    新的阅读线索');
    assert.equal(await page.evaluate(() => __alongsideBN.getDocument().find(b => b.type === 'diagram').props.layout), 'radial');
    console.log('PASS: mobile split, real source Enter/edit, HTML roundtrip and save/reload preserve source');

    // Concurrent normal diagram and map must not share mutable Mermaid config.
    await page.evaluate(() => {
      const ed = __alongsideBN._editor;
      ed.insertBlocks([
        { id: 'normal-test', type: 'diagram', content: 'flowchart LR\n A[开始] --> B[结束]' },
        { id: 'bad-test', type: 'diagram', content: 'mindmap\n第一个根\n第二个根' },
        { id: 'good-test', type: 'diagram', content: 'mindmap\n root((继续绘制))\n   正常分支' },
      ], ed.document.at(-1), 'after');
    });
    const normal = page.locator('[data-block-id="normal-test"]');
    await normal.locator('svg path[marker-end]').waitFor({ state: 'attached' });
    assert.equal(await normal.locator('svg[data-alongside-mindmap]').count(), 0);
    const bad = page.locator('[data-block-id="bad-test"]');
    await bad.getByRole('alert').waitFor();
    assert.equal(await bad.locator('svg').count(), 0);
    await page.locator('[data-block-id="good-test"] svg[data-alongside-mindmap]').waitFor();
    await page.evaluate(() => __alongsideBN.updateBlock('bad-test', { content: 'mindmap\n root((已修正))\n   恢复' }));
    await bad.locator('svg[data-alongside-mindmap]').waitFor();
    await page.evaluate(() => __alongsideBN.updateBlock('bad-test', { content: 'mindmap\n第一个根\n再次出错' }));
    await bad.getByRole('alert').waitFor();
    assert.equal(await bad.locator('svg').count(), 0, 'never show stale successful SVG for broken source');
    await page.evaluate(() => __alongsideBN.updateBlock('bad-test', { content: 'mindmap\n root((原生样式))\n   child:::custom', props: { layout: 'tree' } }));
    await bad.locator('svg .section-root').waitFor();
    assert.ok((await bad.getByRole('status').innerText()).includes('放射预览'));
    assert.deepEqual(errors, []);
    console.log('PASS: normal arrows unaffected, queue survives errors, stale SVG cleared, unsupported tree is explicit');
    console.log('Screenshots: ' + tmp);
  } finally {
    if (browser) await browser.close();
    child.kill('SIGTERM');
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
}},

/* ═══ note-hand ═══════════════════════════════════════════════════ */
"note-hand": { origin: "regression-note-hand.js", run: (require, __dirname, __filename) => {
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
}},

/* ═══ host-modules ════════════════════════════════════════════════ */
"host-modules": { origin: "regression-host-modules.js", run: (require, __dirname, __filename) => {
'use strict';
// Exercise the shipped IIFE without the opt-in legacy test bindings.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require('playwright'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
const root = path.resolve(__dirname, '..');
const harness=require('./_harness');
const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-host-modules-' });
const check = label => console.log('PASS: ' + label);
async function until(fn) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for fixture');
}
(async () => {
  let bridge, base, port, token, child;
  token='host-modules-isolated-fixture';
  bridge=await harness.startBridge({ cwd:tmp, token:'host-modules-isolated-fixture', stdio:['ignore','pipe','pipe'] });
  child=bridge.child; base=bridge.base; port=bridge.port;
  const log = fs.createWriteStream(path.join(tmp, 'bridge.log'));
  child.stdout.pipe(log); child.stderr.pipe(log);
  let browser;
  try {
    await until(() => fetch(base).then(r => r.ok).catch(() => false));
    for (const [file, type] of [['alongside-host.js', /javascript/], ['alongside-host.css', /css/]]) {
      const response = await fetch(base + '/' + file);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), type);
      assert.equal(await response.text(), fs.readFileSync(path.join(root, file), 'utf8'));
      const cached = await fetch(base + '/' + file, { headers: { 'If-None-Match': response.headers.get('etag') } });
      assert.equal(cached.status, 304);
    }
    for (const file of ['src/host/state.js', 'src/entry-host.js', '.alongside-token', '.alongside-openai-oauth.json', 'alongside.db']) {
      assert.equal((await fetch(base + '/' + file)).status, 404);
    }
    check('shipped host assets are served and cacheable; source and credentials stay private');
    browser = await harness.launchBrowser();
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    await page.addInitScript(t => {
      localStorage.setItem('alongside_bridge_token', t);
      localStorage.setItem('alongside.mode', 'quiet');
      if (!localStorage.getItem('alongside.current_note.v2')) {
        localStorage.setItem('alongside.current_note.v2', JSON.stringify({ schema: 2,
          noteUid: 'n-20260922-120000-abcd1234', session: 's-host-modules',
          html: '<h1>拆分之后，写作依旧</h1><p>正文与并肩对话保持各自的位置。</p>' }));
      }
    }, token);
    const ready = async () => {
      await page.waitForFunction(() => window.__alongsideBN?.ready() && document.querySelector('#noteName').textContent === '拆分之后，写作依旧');
      await page.waitForFunction(() => !document.querySelector('#tokModal'));
    };
    await page.goto(base, { waitUntil: 'domcontentloaded' }); await ready();
    assert.deepEqual(await page.evaluate(() => [typeof state, typeof apiFetch, typeof toolSaveNote, typeof window.__ALONGSIDE_TEST_HOOK__]),
      ['undefined', 'undefined', 'undefined', 'undefined']);
    check('normal startup needs no host globals or regression hook');
    await page.locator('#settingsBtn').click();
    await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});
    await page.locator('#cfgThinking').selectOption('high');
    await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    assert.equal((await fetch(base+'/api/model-config',{headers:{'X-Alongside-Token':token}}).then(r=>r.json())).config.reasoning_effort,'high');
    assert.equal(await page.evaluate(()=>localStorage.getItem('alongside.cfg')),null);
    await page.locator('.page').click({position:{x:10,y:10}});
    await page.locator('.document-actions summary').click();
    await page.locator('#pmHost').click({position:{x:40,y:160}});
    assert.equal(await page.locator('.document-actions').evaluate(e => e.open), false);
    await page.locator('#bInput').fill('拆分后仍然可以聊天');
    await page.locator('#bSend').click();
    await page.waitForFunction(() => document.querySelector('#bThread').textContent.includes('还没有接入真实模型'));
    check('settings, outside-click dismissal, and chat retain live cross-module wiring');
    // Use only the existing editor contract, not a host implementation detail.
    await page.evaluate(() => {
      const editor = window.__alongsideBN._editor;
      editor.updateBlock(editor.document[1], { content: '模块拆分后保存的正文。' });
    });
    await page.waitForFunction(() => document.querySelector('#autosave').dataset.sync === 'synced');
    const rows = await fetch(base + '/api/notes', { headers: { 'X-Alongside-Token': token } }).then(r => r.json());
    assert.ok(rows.notes.some(n => n.title === '拆分之后，写作依旧'));
    await page.reload({ waitUntil: 'domcontentloaded' }); await ready();
    assert.ok(await page.locator('#pmHost').textContent().then(t => t.includes('模块拆分后保存的正文')));
    check('editor edits save through host services and survive a cold reload');
    for (const [name, width, height, theme] of [['desktop', 1440, 960, 'paper'], ['night', 1440, 960, 'night'], ['mobile', 390, 844, 'paper']]) {
      await page.setViewportSize({ width, height });
      // A fresh mobile launch uses its own clamped initial bubble placement.
      await page.reload({ waitUntil: 'domcontentloaded' }); await ready();
      await page.locator('#settingsBtn').click();
      await page.locator('[data-settings-view="theme"]').click();
      await page.locator('#themeGrid [data-theme-set="' + theme + '"]').click();
      await page.locator('#bInput').click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name + ' horizontal overflow');
      await page.screenshot({ path: path.join(tmp, name + '.png'), fullPage: true });
    }
    assert.deepEqual(errors, []);
    await context.close();
    const offline = await browser.newContext();
    const filePage = await offline.newPage();
    await filePage.route(/^https?:/, route => route.abort());
    filePage.on('pageerror', e => errors.push(e.message));
    await filePage.goto('file://' + path.join(tmp, 'alongside-notes.html'), { waitUntil: 'domcontentloaded' });
    await filePage.waitForFunction(() => window.__alongsideBN?.ready());
    assert.equal(await filePage.evaluate(() => typeof state), 'undefined');
    assert.deepEqual(errors, []);
    await offline.close();
    check('file:// startup works offline with the same shipped script and styles');
    console.log('Evidence: ' + tmp);
  } finally {
    await browser?.close();
    child.kill('SIGTERM');
    if (child.exitCode === null) await new Promise(resolve => child.once('exit', resolve));
    log.end();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
}},

/* ═══ editor-adapter ══════════════════════════════════════════════ */
"editor-adapter": { origin: "regression-editor-adapter.js", run: (require, __dirname, __filename) => {
'use strict';
/* Static guard: editor globals belong only to the adapter (and the PM publishing contract). */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const host = path.join(root, 'src', 'host');
const migrated = ['workspace','workspace-editor','workspace-draft','workspace-persistence','workspace-controller','notes','note-pages','selection','word','export','formatting','proposals','appearance','tools','generation','prompts','guide','revisions','backlinks','boot','messages'];
const globalAccess = /window\.(?:__alongsidePM|__alongsideBN|pmView)\b/;
for (const name of migrated) {
  const file = path.join(host, name + '.js');
  assert.equal(fs.existsSync(file), true, `${name} module must exist`);
  const source = fs.readFileSync(file, 'utf8');
  assert.match(source, /editor-adapter\.js/, `${name} must use editor-adapter`);
  assert.equal(globalAccess.test(source), false, `${name} directly accesses an editor global`);
}
const adapter = fs.readFileSync(path.join(host, 'editor-adapter.js'), 'utf8');
for (const method of ['ready','getView','getBN','getPM','getDocument','getTitle','docToHTML','docToMarkdown','replaceDocument','setEditorHTML','settle','focus','undo','resetHistory','captureSelection']) {
  assert.match(adapter, new RegExp(`export function ${method}\\b`), `adapter missing ${method}`);
}
const island = fs.readFileSync(path.join(root, 'src', 'bn', 'island.jsx'), 'utf8');
assert.match(island, /window\.__alongsidePM/);
assert.match(island, /window\.__alongsideBN/);
console.log('PASS: editor globals are confined to the adapter and island publishing contract');
}},

"paragraph-history": { origin: "paragraph-history.js", run: (require) => {
  const assert=require('node:assert/strict');
  const path=require('node:path');
  const harness=require('./_harness'),tb=require('./_tb');
  (async()=>{
    const token='paragraph-history-test';
    const fixture=await harness.create({token});
    try{
      const browser=await fixture.getBrowser(), out=fixture.artifacts('alongside-paragraph-');
      const page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});
      page.setDefaultTimeout(10000);
      const errors=[],requests=[];
      page.on('pageerror',e=>errors.push(e.message));
      await tb(page,token);
      await page.route('**/api/chat/completions*',route=>{
        requests.push(route.request().postDataJSON());
        return route.fulfill({json:{choices:[{message:{role:'assistant',content:'这里保留了你的疑问。'},finish_reason:'stop'}]}});
      });
      await page.goto(fixture.base,{waitUntil:'domcontentloaded'});
      await tb.waitSettled(page);
      const first='我总以为，选择越多就越自由。', second='选项多了，我就更自由了吗？', last='谁替我决定了有哪些选项？';
      const {uid,blockId}=await page.evaluate(async text=>{
        await toolNewNote('关于自由');
        await setEditorHTML('<h1>关于自由</h1><p>'+text+'</p><p>另一段不应该混进来。</p>','开始写');
        await toolSaveNote(null,true);
        await revisionChain;
        await refreshRevisionSeq();
        await saveModelConfig({base:location.origin+'/fixture',key:'fake',model:'fixture'});
        return {uid:state.noteUid,blockId:__alongsideBN.getDocument()[1].id};
      },first);
      const edit=async(id,text)=>{
        await page.evaluate(({id,text})=>__alongsideBN.updateBlock(id,{content:text}),{id,text});
        await page.locator('#pmHost [data-id="'+id+'"]').getByText(text,{exact:true}).first().waitFor();
        await page.evaluate(async()=>{await flushPendingUserRevision();await revisionChain;});
      };
      await edit(blockId,second);
      await edit(blockId,last);
      // Move this paragraph out of the three most recent edits.
      const otherId=await page.evaluate(()=>__alongsideBN.getDocument()[2].id);
      for(const text of ['另一个话题。','另一个话题，先放一放。','下一节再说。',last])await edit(otherId,text);
      await page.evaluate(async()=>{await toolSaveNote(null,true);await revisionChain;});
      const rows=(await fixture.api('note-revisions?note_uid='+uid+'&block_id='+blockId+'&page_id=page-1')).revisions;
      assert.ok(rows.length>=2,'actual edits must produce stable block history');
      const before=await page.evaluate(()=>workspaceHTML());
      const focus=()=>page.evaluate(id=>{
        const editor=__alongsideBN._editor;
        editor.setTextCursorPosition(id,'start');
        const v=window.pmView;
        v.focus();
        const pos=v.state.selection.from;
        v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc,pos,pos+6)));
        document.dispatchEvent(new Event('selectionchange'));
      },blockId);
      await focus();
      await page.locator('#selHistoryBtn').click();
      const comparison=page.locator('.paragraph-comparison');
      await comparison.waitFor();
      assert.equal(await page.locator('#revisionList [aria-current] strong').innerText(),'修改了这段 · #'+rows[0].seq);
      assert.equal(await page.locator('#revisionList [aria-current] .paragraph-excerpt').innerText(),last);
      assert.match(await page.locator('.revision-foot').innerText(),/整页/);
      const texts=()=>comparison.locator('.paragraph-text').allTextContents();
      assert.deepEqual(await texts(),[second,last]);
      assert.equal(await page.evaluate(()=>state.selection),null);
      await page.locator('#revisionList .revision-row strong').nth(1).click();
      await page.waitForFunction(t=>document.querySelector('.paragraph-text')?.textContent===t,first);
      assert.deepEqual(await texts(),[first,second,last]);
      assert.equal(requests.length,0);
      const reason='我把结论改成问题，想先弄清谁在决定选项。';
      const reasonBox=page.locator('.paragraph-reason');
      const reasonEditor=page.locator('.reason-editor');
      await reasonBox.getByText('我为什么这样改').click();
      await reasonEditor.locator('textarea').fill('还没写完');
      await page.keyboard.press('Escape');
      await reasonEditor.getByText('放弃未保存的理由').waitFor();
      assert.equal(await reasonEditor.locator('textarea').inputValue(),'还没写完');
      await reasonEditor.locator('textarea').fill('我还没有想清楚。');
      await reasonEditor.getByText('保存理由').click();
      await reasonBox.getByText('我还没有想清楚。').waitFor();
      await reasonBox.getByText('编辑理由').click();
      await reasonEditor.locator('textarea').fill(reason);
      await reasonEditor.getByText('保存理由').click();
      await reasonBox.getByText(reason).waitFor();
      assert.equal(await page.locator('#revisionList .reason-mark').count(),1);
      assert.equal(requests.length,0);
      await page.screenshot({path:path.join(out,'desktop.png')});
      await page.setViewportSize({width:390,height:844});
      await comparison.waitFor();
      assert.ok(await page.locator('#revisionDetail').evaluate(n=>n.scrollWidth<=n.clientWidth));
      await page.screenshot({path:path.join(out,'mobile.png')});
      await page.getByRole('button',{name:'从这段接着想'}).click();
      await page.locator('.resume-preview').waitFor();
      assert.equal(await page.locator('.resume-preview').innerText(),second);
      assert.equal(requests.length,0);
      await page.locator('#bInput').fill('没写完');
      await page.getByRole('button',{name:'看看变化',exact:true}).click();
      assert.equal(await page.locator('#bInput').inputValue(),'没写完');
      assert.equal(requests.length,0);
      await page.locator('#bInput').fill('');
      await page.getByRole('button',{name:'看看变化',exact:true}).click();
      await page.waitForFunction(()=>!state.generating&&document.querySelector('#bThread').textContent.includes('保留了你的疑问'));
      assert.equal(requests.length,1);
      assert.ok(!JSON.stringify(requests).includes(reason),'private reasons never enter the model request');
      const req=requests[0];
      const evidence=JSON.parse(JSON.parse(req.messages.filter(m=>m.role==='tool').at(-1).content).result);
      assert.deepEqual([evidence.修改前.text,evidence.所选版本.text,evidence.现在.text],[first,second,last]);
      assert.equal(evidence.所选版本.seq,rows[1].seq);
      assert.deepEqual(evidence.关联回合摘录,[]);
      assert.ok(!req.tools.some(x=>['edit_workspace','update_memory','update_note_agreement'].includes(x.function.name)));
      assert.equal(await page.evaluate(()=>workspaceHTML()),before);
      await page.setViewportSize({width:1440,height:960});
      await page.reload({waitUntil:'domcontentloaded'});
      await tb.waitSettled(page);
      const shelf=await page.evaluate(()=>state.bookshelfUid);
      const otherNote=await fixture.api('notes',{title:'另一种选择',content_md:'我也可以停下。',bookshelf_uid:shelf});
      const otherReason='我想把停下来的权利也算进去。';
      const doc={schema:1,format:'alongside-blocknote',blocks:[{id:blockId,type:'paragraph',props:{},children:[],
        content:[{type:'text',text:'我也可以停下。',styles:{}}]}]};
      await fixture.api('note-revisions',{note_uid:otherNote.note_uid,origin:'user',content_md:'我也可以停下。',content_json:doc,
        blocks:{added:[{id:blockId,type:'paragraph',after:'我也可以停下。'}]}});
      const otherRow=(await fixture.api('note-revisions?note_uid='+otherNote.note_uid)).revisions[0];
      await fixture.api('revision-reasons',{id:otherRow.id,note_uid:otherNote.note_uid,page_id:'page-1',block_id:blockId,
        reason:otherReason,expected_version:''});
      await page.locator('#resumeThink').click();
      await page.getByText('回看我的理由',{exact:true}).click();
      const review=page.locator('.reason-review');
      await review.getByText(reason).waitFor();
      assert.equal(await review.locator('article').count(),1);
      await review.getByText('另一种选择',{exact:false}).first().click();
      await review.getByText(otherReason).waitFor();
      await review.locator('article').filter({hasText:reason}).getByText('对照原文').click();
      await review.getByText(first,{exact:true}).waitFor();
      await review.getByText(second,{exact:true}).waitFor();
      await page.screenshot({path:path.join(out,'review.png')});
      await page.setViewportSize({width:390,height:844});
      assert.ok(await review.evaluate(n=>n.scrollWidth<=n.clientWidth));
      await page.screenshot({path:path.join(out,'review-mobile.png')});
      await page.setViewportSize({width:1440,height:960});
      await review.locator('input[type=search]').fill('停下来');
      assert.equal(await review.locator('article').count(),1);
      await review.getByText(otherReason).waitFor();
      await review.getByText('编辑理由').click();
      await reasonEditor.locator('textarea').fill('想先停下来，再想想。');
      await reasonEditor.getByText('保存理由').click();
      await review.getByText('想先停下来，再想想。').waitFor();
      await review.getByText('删除理由').click();
      await reasonEditor.getByText('确认删除理由').click();
      await review.getByText('没有匹配的理由。').waitFor();
      assert.equal((await fixture.api('revision-reasons?note_uid='+otherNote.note_uid)).reasons.length,0);
      await review.getByText('关闭').click();
      await page.locator('#resumeThink').click();
      assert.equal(await page.evaluate(()=>state.noteUid),uid);
      assert.equal(requests.length,1);
      await page.locator('#bThread .resume-source').click();
      await comparison.waitFor();
      assert.deepEqual(await texts(),[first,second,last]);
      await reasonBox.getByText(reason).waitFor();
      await reasonBox.getByText('编辑理由').click();
      await reasonEditor.locator('textarea').fill('未保存的本地修改');
      const serverReason=(await fixture.api('revision-reasons?note_uid='+uid)).reasons[0];
      await fixture.api('revision-reasons',{id:serverReason.id,note_uid:uid,page_id:'page-1',block_id:blockId,
        reason:'另一窗口已保存',expected_version:serverReason.version});
      await reasonEditor.getByText('保存理由').click();
      await reasonEditor.getByText(/其他窗口已经改过/).waitFor();
      assert.equal(await reasonEditor.locator('textarea').inputValue(),'未保存的本地修改');
      await reasonEditor.getByText('取消').click();
      await reasonEditor.getByText('放弃未保存的理由').click();
      await page.locator('#revisionClose').click();
      await page.locator('#bThread .resume-source').click();
      await reasonBox.getByText('另一窗口已保存').waitFor();
      await reasonBox.getByText('删除理由').click();
      await reasonEditor.getByText('取消').click();
      await reasonBox.getByText('另一窗口已保存').waitFor();
      await reasonBox.getByText('删除理由').click();
      await reasonEditor.getByText('确认删除理由').click();
      await reasonBox.getByText('我为什么这样改').waitFor();
      assert.equal(await page.locator('#revisionList .reason-mark').count(),0);
      await page.keyboard.press('Escape');
      await focus();
      const ticket=await page.evaluate(id=>{
        const rect=document.querySelector('#pmHost [data-id="'+id+'"] .bn-inline-content').getBoundingClientRect();
        return __alongsidePageLinksMenu.capture(rect.left+5,rect.top+8);
      },blockId);
      assert.ok(ticket);
      await page.evaluate(token=>__alongsidePageLinksMenu.run(token,'history'),ticket);
      await comparison.waitFor();
      assert.deepEqual(await texts(),[second,last]);
      await page.keyboard.press('Escape');
      await page.evaluate(token=>__alongsidePageLinksMenu.run(token,'history'),ticket);
      assert.equal(await page.locator('#revisionDialog').isVisible(),false,'one-shot ticket');
      const editorLine=page.locator('#pmHost [data-id="'+blockId+'"] .bn-inline-content').first();
      await editorLine.click({button:'right',position:{x:4,y:9}});
      await page.getByRole('menuitem',{name:'查看这段的来路'}).click();
      await comparison.waitFor();
      assert.deepEqual(await texts(),[second,last]);
      await page.keyboard.press('Escape');
      await page.setViewportSize({width:390,height:844});
      await page.locator('[data-workspace-view="note"]').click();
      await editorLine.click({position:{x:4,y:9}});
      await page.locator('.document-actions > summary').click();
      await page.locator('#historyBtn').click();
      await page.locator('#revisionDetail .revision-choose').click();
      await page.getByRole('button',{name:'查看光标所在段落的来路'}).click();
      await comparison.waitFor();
      assert.deepEqual(await texts(),[second,last]);
      await page.locator('#revisionClose').click();
      await page.setViewportSize({width:1440,height:960});
      await page.locator('#resumeThink').click();
      await page.locator('#resumePanel').getByRole('button',{name:'查看更早的修改'}).click();
      await page.locator('#revisionList .revision-row').nth(4).click();
      await page.getByRole('button',{name:'从这版接着想'}).click();
      await page.locator('.resume-preview').waitFor();
      assert.ok((await page.locator('#resumePanel').innerText()).includes('选中的版本 · #'+rows[0].seq));
      assert.equal(requests.length,1);
      await page.locator('#resumeThink').click();
      await edit(blockId,'我可以任意挑选，但谁定了这些选项？');
      // Reopen immediately, before the pending edit would normally be saved.
      await page.evaluate(({blockId,last})=>{
        __alongsideBN.updateBlock(blockId,{content:last});
        document.querySelector('#resumeThink').click();
      },{blockId,last});
      const trace=page.locator('.voice-trace');
      await trace.getByText(last,{exact:true}).waitFor();
      assert.match(await trace.innerText(),/又用回了这句/);
      assert.equal(requests.length,1);
      await page.screenshot({path:path.join(out,'voice.png')});
      await trace.locator('button').filter({hasText:/^查看来路 #/}).last().click();
      await comparison.waitFor();
      assert.deepEqual(await texts(),['我可以任意挑选，但谁定了这些选项？',last]);
      await page.keyboard.press('Escape');
      await page.setViewportSize({width:390,height:844});
      await trace.getByText(last,{exact:true}).waitFor();
      assert.ok(await page.locator('#resumePanel').evaluate(n=>n.scrollWidth<=n.clientWidth),'mobile voice trace fits');
      await page.setViewportSize({width:1440,height:960});
      await trace.getByText('从这句接着想').click();
      await page.locator('.resume-preview').waitFor();
      assert.equal(requests.length,1);
      await page.getByRole('button',{name:'听听自己的声音',exact:true}).click();
      await page.waitForFunction(()=>!state.generating && document.querySelectorAll('#bThread .resume-source').length===3);
      assert.equal(requests.length,2);
      const pair=requests.at(-1).messages.slice(-2).map(m=>JSON.parse(JSON.parse(m.content).result));
      assert.equal(pair[0].修改前.text,last);
      assert.equal(pair[1].所选版本.text,last);
      assert.ok(!JSON.stringify(requests.at(-1)).includes(reason));
      await page.locator('#resumeThink').click();
      await trace.waitFor();
      await trace.getByText('从这句接着想').click();
      await page.locator('.resume-preview').waitFor();
      await edit(blockId,'我想再听一听不同的回答。');
      await page.getByRole('button',{name:'听听自己的声音',exact:true}).click();
      await page.locator('.resume-choice').first().waitFor();
      assert.equal(await trace.count(),0,'stale voice trace is removed before sending');
      assert.equal(requests.length,2);
      await page.evaluate(()=>toolNewNote('另一篇笔记'));
      assert.equal(await page.locator('#resumePanel').isVisible(),false,'voice trace cannot cross notes');
      assert.equal(requests.length,2);
      assert.deepEqual(errors,[]);
      console.log('PASS: paragraph comparison, exact revisions beyond the recent list, local preview, read-only tools, reload, mobile and desktop entry');
    }finally{await fixture.close();}
  })().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ history-ui ══════════════════════════════════════════════════ */
"history-ui": { origin: "regression-history-ui.js", run: (require, __dirname, __filename) => {
"use strict";
// Real Chrome + isolated bridge/database. No model calls or production data.
const { chromium } = require("playwright"),tb=require("./_tb");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const net = require("node:net");
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";
(async () => {
  let bridge, base, port, token, child;
  const root = path.resolve(__dirname, "..");
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-harness-' });
  token="isolated-history-ui-test";
  bridge=await harness.startBridge({ cwd:tmp, token:'isolated-history-ui-test', stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  let browser;
  try{
    for(let i=0;i<80;i++){
      if(await fetch(base + "/alongside-notes.html").then(r=>r.ok).catch(()=>false)) break;
      await new Promise(r=>setTimeout(r,100));
    }
    browser = await harness.launchBrowser();
    const page = await browser.newPage({ viewport:{width:1440,height:960} });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", e=>errors.push(e.message));
    await require("./_tb")(page, token);
    await page.addInitScript(()=>localStorage.setItem("alongside.mode","quiet"));
    await page.goto(base + "/alongside-notes.html",{waitUntil:"commit"});
    await require("./_tb").waitSettled(page);
    /* 「来路」在双栏工作区里收进「笔记与写作」菜单：统一从菜单打开，贴近用户真实路径。 */
    const openHistory=async()=>{
      if(!await page.locator('.document-actions').evaluate(el=>el.open))await page.locator('.document-actions > summary').click();
      await page.locator('#historyBtn').click();
    };
    await page.evaluate(async () => { await toolNewNote("写作的来路"); await revisionChain; });
    const original = await page.evaluate(()=>workspaceHTML());
    const uid = await page.evaluate(()=>state.noteUid);
    const post = async (url, data) => {
      const res = await fetch(base + url, { method:"POST", headers:{"X-Alongside-Token":token,"Content-Type":"application/json"}, body:JSON.stringify(data) });
      const body=await res.json();assert.equal(res.ok,true,JSON.stringify(body));return body;
    };
    const get=async(url,auth=token)=>{const res=await fetch(base+url,{headers:{"X-Alongside-Token":auth}});return {status:res.status,data:await res.json()};};
    await post("/api/messages", {session:"history-test",role:"user",text:"之前我们讨论过读书会的形式。",turn_id:"earlier-turn"});
    await post("/api/messages", {session:"history-test",role:"user",text:"把读书会的想法整理成行动。",turn_id:"history-turn"});
    const longReply="先把卡片交换，再从彼此的阅读里找到线索。".repeat(85)+"完整消息的末尾";
    const sourceMessage=await post("/api/messages", {session:"history-test",role:"assistant",text:longReply,turn_id:"history-turn"});
    await post("/api/messages", {session:"history-test",role:"user",text:"之后我们再确认场地。",turn_id:"later-turn"});
    const shared="每个人先写下自己的想法，我们再一起讨论。".repeat(45);
    const before="# 写作的来路\n\n读书会定在周四晚上，每人准备三张卡片。\n\n会上逐个汇报，不留讨论时间。\n\n"+shared+"\n最后请小林确认场地。";
    const after="# 写作的来路\n\n读书会定在周五晚上，每人准备两张卡片。\n\n先用十分钟交换卡片，再一起讨论。\n\n"+shared+'\n最后请小陈确认场地。\n<img src=x onerror="window.historyXss=1">';
    for(let i=0;i<32;i++) await post("/api/note-revisions", {note_uid:uid,origin:i===31?"agent":"user",content_md:i===31?after:i===30?before:"# 写作的来路\n版本 "+i,summary:i===31?"整理读书会计划":"草稿 "+i,turn_id:i===31?"history-turn":null,blocks:{changed:[{id:"block-1",type:"paragraph",before:"只有400字的摘要",after:"摘要无法覆盖完整的改动"}]}});
    // 「来路」在双栏工作区里收进「笔记与写作」菜单，走用户真实路径打开。
    await openHistory();
    await page.waitForFunction(()=>document.querySelector("#revisionDetail").textContent.includes("把读书会的想法整理成行动。"));
    assert.equal(await page.locator('.revision-row').first().getAttribute('aria-current'),'true');
    assert.ok((await page.locator('#revisionDialog .revision-head').innerText()).includes('你们一起走过的记录'));
    assert.equal(await page.locator('.revision-row strong').first().innerText(),'整理读书会计划');
    assert.equal(await page.locator('.revision-conversation').isVisible(),false);
    await page.screenshot({path:path.join(tmp,'history-entry-desktop.png')});
    assert.equal(await page.locator('.revision-preview').isVisible(),true);
    assert.equal(await page.locator('.revision-preview h1').innerText(),'写作的来路');
    assert.equal(await page.locator('.revision-preview [contenteditable]').count(),0);
    assert.equal(await page.locator('.revision-diff').count(),0);
    await page.getByRole('button',{name:'相关对话',exact:true}).click();
    assert.equal(await page.locator('.revision-body').isVisible(),false);
    await page.getByRole('button',{name:'展开完整消息',exact:true}).click();
    assert.ok((await page.locator('.revision-conversation').innerText()).includes('完整消息的末尾'));
    let surroundingRequests=0;
    page.on('request',req=>{if(/\/api\/note-revisions\/conversation\?.*&direction=(before|after)&/.test(req.url()))surroundingRequests++;});
    await page.getByRole('button',{name:'查看前后讨论',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.revision-conversation').textContent.includes('之后我们再确认场地。'));
    const displayed=await page.locator('.revision-message').evaluateAll(nodes=>nodes.map(n=>n.dataset.messageId));
    assert.equal(new Set(displayed).size,displayed.length);
    const loadedRequests=surroundingRequests;
    const collapse=page.getByRole('button',{name:'收起前后讨论',exact:true});
    assert.equal(await collapse.getAttribute('aria-expanded'),'true');
    await collapse.click();
    const conversation=page.locator('.revision-conversation');
    assert.ok(!(await conversation.innerText()).includes('之前我们讨论过读书会的形式。'));
    assert.ok(!(await conversation.innerText()).includes('之后我们再确认场地。'));
    assert.ok((await conversation.innerText()).includes('完整消息的末尾'));
    assert.equal(await page.getByRole('button',{name:'查看前后讨论',exact:true}).getAttribute('aria-expanded'),'false');
    await page.getByRole('button',{name:'查看前后讨论',exact:true}).press('Enter');
    assert.ok((await conversation.innerText()).includes('之前我们讨论过读书会的形式。'));
    assert.ok((await conversation.innerText()).includes('之后我们再确认场地。'));
    assert.equal(surroundingRequests,loadedRequests,'reopening reuses loaded discussion');
    assert.deepEqual(await page.locator('.revision-message').evaluateAll(nodes=>nodes.map(n=>n.dataset.messageId)),displayed,'toggle preserves message DOM and order');
    console.log('PASS: surrounding discussion toggles with keyboard, preserves full message and reuses loaded content');
    await page.locator('.revision-conversation').evaluate(e=>e.scrollTop=0);
    await page.screenshot({path:path.join(tmp,'history-version-desktop.png')});
    console.log('PASS: default formatted read-only version; full conversation and nonduplicated surrounding discussion');
    await page.getByRole('button',{name:'改了哪里',exact:true}).click();
    assert.equal(await page.locator("#revisionDetail img").count(),0);
    assert.equal(await page.evaluate(()=>window.historyXss),undefined);
    assert.equal(await page.evaluate(()=>workspaceHTML()),original);
    const detailText=await page.locator("#revisionDetail").innerText();
    for(const redundant of ["这次改了什么","− 删去的文字","+ 新增的文字","其余文字未改动","对比来自完整笔记"])
      assert.ok(!detailText.includes(redundant),"no repeated diff explanation: "+redundant);
    const textDiff=await page.locator(".revision-diff").evaluate(e=>{
      const parts=Array.from(e.querySelectorAll("[data-diff-kind]"),n=>({kind:n.dataset.diffKind,text:n.textContent}));
      return {before:parts.filter(p=>p.kind!=="insert").map(p=>p.text).join(""),after:parts.filter(p=>p.kind!=="delete").map(p=>p.text).join(""),
        deleted:e.querySelector("del")?.textContent,inserted:e.querySelector("ins")?.textContent,
        strike:getComputedStyle(e.querySelector("del")).textDecorationLine,underline:getComputedStyle(e.querySelector("ins")).textDecorationLine};
    });
    assert.equal(textDiff.before,before);assert.equal(textDiff.after,after);
    assert.equal(textDiff.deleted,"四");assert.equal(textDiff.inserted,"五");
    assert.equal(textDiff.strike,"line-through");assert.equal(textDiff.underline,"underline");
    assert.ok(await page.locator(".revision-unchanged:not([open])").count());
    await page.locator(".revision-unchanged summary").first().click();
    assert.ok(await page.locator(".revision-unchanged[open]").count());
    await page.locator(".revision-unchanged summary").first().click();
    await page.screenshot({path:path.join(tmp,"history-desktop.png")});
    console.log("PASS: full-snapshot inline Chinese diff, deletion strike, addition underline, unchanged context folding, linked conversation, XSS safety, read-only document");
    const edgeCases=await page.evaluate(()=>{
      const render=(before,after)=>{const box=document.createElement("div");renderRevisionDiff(box,before,after);return box;};
      const baseline=render(null,"首个版本"),same=render("相同内容","相同内容"),large=render("甲".repeat(30000),"乙".repeat(30000));
      return {baseline:baseline.textContent.includes("首个留存版本") && !baseline.querySelector("del,ins"),
        same:same.textContent.includes("文字相同") && !same.querySelector("del,ins"),
        large:large.textContent.includes("按整段标记") && large.querySelector(".revision-diff del").textContent.length===30000 && large.querySelector(".revision-diff ins").textContent.length===30000};
    });
    assert.deepEqual(edgeCases,{baseline:true,same:true,large:true});
    console.log("PASS: first snapshot, unchanged snapshot and bounded large rewrites have honest lossless displays");
    await page.getByRole("button",{name:"查看更早的修改"}).click();
    assert.ok(await page.locator(".revision-row").count()>30);
    console.log("PASS: older revisions pagination");
    /* 段落来路（块传记）：openRevisionHistory('block-1') 等价于正文右键
       「查看这段的来路」——只列涉及该块的修订，从旧到新，可一键回整篇 */
    await page.evaluate(()=>openRevisionHistory("block-1"));
    await page.waitForFunction(()=>document.querySelector("#revisionList").textContent.includes("这段的来路"));
    await page.waitForFunction(()=>document.querySelectorAll('#revisionList .revision-row').length>=2);
    assert.ok((await page.locator('.revision-row strong').first().innerText()).includes('修改了这段'));
    assert.ok(await page.locator('.revision-row').nth(1).getAttribute('aria-current')==='true','自动选中最新一条块修订');
    await page.waitForFunction(()=>document.querySelector("#revisionDetail").textContent.length>40);
    await page.getByRole('button',{name:'← 查看整篇来路'}).click();
    await page.waitForFunction(()=>document.querySelector("#revisionList").textContent.includes("修改记录 · 从新到旧"));
    console.log("PASS: block provenance view filters to the block biography and returns to full history");
    await page.keyboard.press("Escape");
    /* 模态 dialog 关闭后页面才解除 inert，焦点恢复发生在下一帧：等待落点稳定。 */
    await page.waitForFunction(()=>["historyBtn","documentActionsSummary"].includes(document.activeElement.id));
    // Deliberately reverse detail response order; late selection must not win.
    let release, started;
    const pending = new Promise(r=>started=r);
    const gate = new Promise(r=>release=r);
    let intercepted = false;
    await page.route("**/api/note-revisions/get?**", async route=>{
      if(!intercepted){ intercepted=true; started(); await gate; }
      await route.continue();
    });
    await openHistory();
    await pending;
    await page.locator(".revision-row").nth(1).click();
    await page.waitForFunction(()=>document.querySelector(".revision-preview")?.textContent.includes("周四晚上"));
    assert.equal(await page.locator('.revision-conversation').isVisible(),false);
    assert.equal(await page.locator('.revision-mobile-tab').isVisible(),false);
    release();
    await page.unrouteAll({behavior:"wait"});
    assert.ok((await page.locator(".revision-preview").innerText()).includes("周四晚上"));
    console.log("PASS: stale detail response cannot overwrite newer selection; Escape restores focus");
    await page.locator(".revision-row").first().click();
    await page.waitForFunction(()=>document.querySelector(".revision-preview")?.textContent.includes("周五晚上"));
    await page.waitForFunction(()=>document.querySelector('#revisionDetail').classList.contains('has-conversation'));
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'← 选择其他修改',exact:true}).click();
    assert.equal(await page.locator('#revisionList').isVisible(),true);
    assert.equal(await page.locator('#revisionDetail').isVisible(),false);
    await page.locator('.revision-row').first().click();
    await page.waitForFunction(()=>document.querySelector('#revisionDetail').classList.contains('has-conversation'));
    assert.equal(await page.locator('#revisionList').isVisible(),false);
    assert.equal(await page.locator('.revision-preview').isVisible(),true);
    await page.screenshot({path:path.join(tmp,"history-mobile.png")});
    assert.ok(await page.locator("#revisionDialog").evaluate(e=>e.scrollWidth<=e.clientWidth));
    assert.ok(await page.locator("#revisionDetail").evaluate(e=>e.scrollWidth<=e.clientWidth));
    await page.getByRole('button',{name:'相关对话',exact:true}).click();
    assert.equal(await page.locator('.revision-conversation').isVisible(),true);
    assert.equal(await page.locator('.revision-body').isVisible(),false);
    await page.getByRole('button',{name:'查看前后讨论',exact:true}).click();
    await page.getByRole('button',{name:'收起前后讨论',exact:true}).click();
    assert.ok(!(await page.locator('.revision-conversation').innerText()).includes('之后我们再确认场地。'));
    assert.ok((await page.locator('.revision-conversation').innerText()).includes('把读书会的想法整理成行动。'));
    console.log('PASS: mobile discussion collapses back to the original turn');
    await page.screenshot({path:path.join(tmp,'history-mobile-conversation.png')});
    await page.getByRole('button',{name:'改了哪里',exact:true}).click();
    await page.setViewportSize({width:1440,height:960});
    await page.evaluate(()=>document.body.dataset.theme="night");
    await page.screenshot({path:path.join(tmp,"history-night.png")});
    const colors=await page.locator(".revision-diff").evaluate(e=>({deleted:getComputedStyle(e.querySelector("del")).color,inserted:getComputedStyle(e.querySelector("ins")).color}));
    assert.equal(colors.deleted,"rgb(243, 164, 155)");assert.equal(colors.inserted,"rgb(133, 217, 177)");
    // Restore is explicit, preserves the current saved content, and appends a revision.
    const revisions=(await get('/api/note-revisions?note_uid='+uid+'&limit=100')).data.revisions;
    const target=revisions.find(r=>r.summary==='整理读书会计划');
    const noteBefore=(await post('/api/notes/get',{note_uid:uid})).note;
    const requestRestore=async(payload,auth=token)=>{const res=await fetch(base+'/api/note-revisions/restore',{method:'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:JSON.stringify(payload)});return {status:res.status,data:await res.json()};};
    assert.equal((await requestRestore({id:target.id,note_uid:uid,expected_version:noteBefore.version-1})).status,409);
    const another={token:'not-a-valid-token'};
    assert.equal((await requestRestore({id:target.id,note_uid:uid,expected_version:noteBefore.version},another.token)).status,401);
    assert.equal((await get('/api/note-revisions/conversation?id='+target.id+'&note_uid='+uid,another.token)).status,401);
    await page.getByRole('button',{name:'恢复此版本',exact:true}).click();
    assert.ok(await page.locator('.revision-restore-confirm').evaluate(e=>e.matches(':modal')));
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'取消');
    assert.equal((await post('/api/notes/get',{note_uid:uid})).note.version,noteBefore.version);
    await page.screenshot({path:path.join(tmp,'restore-confirm.png')});
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!document.querySelector('.revision-restore-confirm'));
    assert.ok(await page.locator('#revisionDialog').evaluate(e=>e.open));
    await page.getByRole('button',{name:'恢复此版本',exact:true}).click();
    await page.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await page.evaluate(()=>workspaceHTML()),original);
    await page.route('**/api/notes',route=>route.request().method()==='POST'?route.fulfill({status:409,json:{error:'fixture conflict'}}):route.continue());
    await page.getByRole('button',{name:'恢复此版本',exact:true}).click();
    await page.getByRole('button',{name:'确认恢复',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.revision-restore-confirm')?.textContent.includes('保存冲突'));
    assert.equal(await page.evaluate(()=>workspaceHTML()),original);
    await page.unroute('**/api/notes');
    await page.getByRole('button',{name:'取消',exact:true}).click();
    await page.getByRole('button',{name:'恢复此版本',exact:true}).click();
    await page.getByRole('button',{name:'确认恢复',exact:true}).click();
    await page.waitForFunction(()=>!revisionDialog.open && !state.restoringRevision);
    assert.ok((await page.evaluate(()=>noteToMarkdown())).includes('周五晚上'));
    const restored=(await post('/api/notes/get',{note_uid:uid})).note;
    assert.equal(restored.content_md,after);
    const ledger=(await get('/api/note-revisions?note_uid='+uid+'&limit=100')).data.revisions;
    assert.equal(ledger[0].restored_from,target.id);assert.equal(ledger[0].origin,'user');
    assert.ok(ledger.length>revisions.length);
    const backup=(await get('/api/note-revisions/get?id='+ledger[1].id+'&note_uid='+uid)).data.revision;
    assert.equal(backup.content_md,noteBefore.content_md);
    assert.equal((await get('/api/note-revisions/get?id='+target.id+'&note_uid='+uid)).data.revision.content_md,after);
    console.log('PASS: restore cancellation, CAS and tenant isolation; explicit restore preserves original and appends user revision');
    // Collection keeps user authorship while linking the exact original assistant message.
    await page.evaluate(async()=>{
      await toolNewNote('收录的来路');
      window.historySource=addAIMsg({body:'值得收录的一段回应。',meta:{kind:'response'}});
      window.historySourceId=(await window.historySource._sourcePromise).id;
    });
    await page.locator('.reply-append button').last().click();
    await page.waitForFunction(()=>document.querySelector('.reply-append button')?.getAttribute('aria-label')==='已加入，查看原文');
    const collectedUid=await page.evaluate(()=>state.noteUid),sourceId=await page.evaluate(()=>window.historySourceId);
    await page.evaluate(()=>revisionChain);
    const collected=(await get('/api/note-revisions?note_uid='+collectedUid)).data.revisions;
    assert.equal(collected[0].source_message_id,sourceId);assert.equal(collected[0].origin,'user');
    await openHistory();
    await page.waitForFunction(()=>document.querySelector('.revision-message.is-source'));
    await page.getByRole('button',{name:'相关对话',exact:true}).click();
    assert.equal(await page.locator('.revision-message.is-source').getAttribute('data-message-id'),String(sourceId));
    assert.ok((await page.locator('.revision-message.is-source').innerText()).includes('值得收录的一段回应。'));
    console.log('PASS: collected reply remains user revision and links exact assistant message');
    await page.evaluate(()=>document.body.dataset.theme="paper");
    await page.setViewportSize({width:390,height:844});
    await page.keyboard.press("Escape");
    assert.ok(await page.locator(".topbar").evaluate(e=>e.scrollWidth<=e.clientWidth));
    await page.locator(".document-actions summary").click();
    assert.equal(await page.locator("#saveMdBtn").isVisible(),true);
    await page.locator(".document-actions summary").click();
    await page.screenshot({path:path.join(tmp,"workspace-mobile.png")});
    await page.setViewportSize({width:1440,height:960});
    await page.evaluate(()=>document.body.dataset.theme="night");
    await page.screenshot({path:path.join(tmp,"workspace-night.png")});
    // Mobile detail failures keep an exit to the list and an explicit retry.
    await page.setViewportSize({width:375,height:812});
    await page.route('**/api/note-revisions/get?**',route=>route.fulfill({status:503,json:{error:'fixture unavailable'}}));
    await openHistory();
    await page.getByRole('button',{name:'重新读取这次修改',exact:true}).waitFor();
    await page.getByRole('button',{name:'← 选择其他修改',exact:true}).click();
    assert.equal(await page.locator('#revisionList').isVisible(),true);
    await page.unroute('**/api/note-revisions/get?**');
    await page.locator('.revision-row').first().click();
    await page.locator('.revision-preview').waitFor();
    await page.keyboard.press('Escape');
    await page.route('**/api/note-revisions?**',route=>route.fulfill({json:{revisions:[]}}));
    await openHistory();
    await page.getByText('还没有修改记录。你和并肩对正文的修改，会自动留在这里。',{exact:true}).waitFor();
    assert.equal(await page.locator('#revisionList').isVisible(),true);
    assert.equal(await page.locator('.revision-row').count(),0);
    await page.keyboard.press('Escape');
    await page.unroute('**/api/note-revisions?**');
    console.log('PASS: mobile failed detail remains navigable; empty history explains what will appear');
    // Phase 2: 关键转折筛选、正文演变滑块与讨论脉络（未二次压缩记忆）
    await page.setViewportSize({width:1280,height:860});
    await openHistory();
    await page.locator('.revision-filter-bar').waitFor();
    assert.equal(await page.locator('.revision-filter-btn').count(),3);
    await page.locator('.revision-scrubber').waitFor();
    const labelBefore = await page.locator('.revision-scrubber-label').innerText();
    await page.locator('.revision-scrubber-step').first().click();
    await page.waitForFunction(prev=>document.querySelector('.revision-scrubber-label')?.textContent!==prev,labelBefore);
    await page.locator('.revision-filter-btn[data-filter="milestones"]').click();
    await page.locator('.rev-badge').first().waitFor();
    await page.route('**/api/context?**',route=>route.fulfill({json:{epoch:1,version:1,last_id:10,history:[{role:'user',_context:'archive_root',_contextPaged:true},{role:'user',_context:'arch_test_1',_contextVersion:3,content:'[历史记忆]\n\n想法变迁与正文转向：原构想仅做列表 → 讨论后改为时间滑块配关联对话。'}],messages:[]}}));
    await page.locator('.revision-filter-btn[data-filter="evolution"]').click();
    await page.locator('.is-evolution-seg').first().waitFor();
    await page.locator('.evolution-pivot-block').waitFor();
    assert.ok((await page.locator('.evolution-pivot-block').innerText()).includes('想法变迁与正文转向'));
    assert.ok(await page.locator('#revisionDetail').evaluate(e=>e.scrollWidth<=e.clientWidth));
    await page.route('**/api/context/read?**',route=>{
      const params=new URL(route.request().url()).searchParams;
      const root=params.get('id')==='archive_root';
      const body=JSON.stringify([root?{role:'user',_context:'early',content:'早期讨论摘要'}:{role:'user',content:'早期的原话'}]);
      const offset=Number(params.get('offset')),next=offset?null:10;
      return route.fulfill({json:{text:body.slice(offset,next??body.length),next,source_spans:[{start:1,end:body.length-1}]}});
    });
    if(await page.locator('.revision-choose').isVisible()) await page.locator('.revision-choose').click();
    await page.locator('.evolution-more').click();
    await page.locator('.evolution-more:not(:disabled)').click();
    await page.locator('.evolution-archive .is-evolution-seg').click();
    await page.getByText('回查压缩前原话',{exact:true}).click();
    await page.getByText('继续读取原话',{exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.evolution-raw-text')?.textContent==='user · 早期的原话');
    await page.unroute('**/api/context/read?**');
    await page.unroute('**/api/context?**');
    await page.keyboard.press('Escape');
    console.log('PASS: milestone filter, time-lapse scrubber, and non-recompressed discussion evolution view');
    assert.deepEqual(errors,[]);
    console.log("PASS: mobile layout, export access, night theme, no browser errors");
    console.log("Screenshots: " + tmp);
  }finally{ if(browser) await browser.close(); child.kill(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
}},
});
