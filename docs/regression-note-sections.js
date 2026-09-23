'use strict';
const {chromium}=require('playwright'),{spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const assert=require('node:assert/strict'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
(async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-sections-'));
 for(const f of ['alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-schedule.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-core.js','alongside-bridge.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'])fs.cpSync(path.join(__dirname,'..',f),path.join(tmp,f),{recursive:true});
 const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
 const base='http://127.0.0.1:'+port,token='sections-isolated';
 const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
 let browser;
 try{
  for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1050}}),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(12000);
  page.on('console',m=>{if(m.type()==='error')console.error('browser:',m.text());});
  await tb(page,token);await page.goto(base,{waitUntil:'commit'});try{await tb.waitSettled(page);}catch(e){console.log(errors,await page.locator('#pmHost').innerText());throw e;}
  if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
  await page.waitForFunction(()=>state.booted&&!state.systemReplacing&&!state.switchingWorkspace);
  await page.evaluate(()=>toolSaveNote(null,true));await tb.waitSettled(page);
  console.log('new',await page.evaluate(()=>toolNewNote('自由，也许是被理解')));
  console.log('types',await page.evaluate(()=>__alongsideBN.getDocument().map(b=>[b.type,b.props])));
  await page.locator('.note-section-heading').first().waitFor();
  assert.equal(await page.locator('.note-section-heading').count(),4);
  // Clicking section chrome must land in real editable content, never select its description.
  for(const key of ['thoughts','jottings','sources','questions']){
   for(const part of ['h2','p']){
    await page.locator(`[data-section="${key}"] ${part}`).click();
    assert.equal(await page.evaluate(key=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section===key);return e.getTextCursorPosition().block.id===s.children[0].id;},key),true);
    await page.keyboard.type('focus-test');
    assert.equal(await page.evaluate(key=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section===key);return s.children[0].content.map(x=>x.text||'').join('');},key),'focus-test');
    await page.evaluate(key=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section===key);e.updateBlock(s.children[0],{content:[]});},key);
   }
   await page.locator(`.note-section-heading[data-section="${key}"]`).click({position:{x:5,y:5}});
   assert.equal(await page.evaluate(key=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section===key);return e.getTextCursorPosition().block.id===s.children[0].id;},key),true,'section padding focuses its own body');
  }
  const focusOriginal=await page.evaluate(()=>{
   const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section==='thoughts'),original=s.children;
   e.updateBlock(s,{children:[{type:'paragraph',content:'First paragraph'},{type:'paragraph',content:'Second paragraph'}]});return original;
  });
  await page.getByText('Second paragraph',{exact:true}).click({position:{x:25,y:10}});
  await page.waitForFunction(()=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section==='thoughts');return e.getTextCursorPosition().block.id===s.children[1].id;});
  assert.equal(await page.evaluate(()=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section==='thoughts');return e.getTextCursorPosition().block.id===s.children[1].id;}),true,'body click must not jump to first paragraph');
  await page.keyboard.press('Home');await page.keyboard.press('Shift+End');
  assert.equal(await page.evaluate(()=>window.getSelection().toString()),'Second paragraph','native text selection remains usable');
  await page.evaluate(()=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section==='thoughts');e.updateBlock(s,{children:[{type:'divider'}]});});
  await page.locator('[data-section="thoughts"] h2').click();await page.keyboard.type('After media');
  assert.equal(await page.evaluate(()=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section==='thoughts');return s.children[1].content[0].text;}),'After media','non-text-only section gains an editable paragraph');
  await page.evaluate(children=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section==='thoughts');e.updateBlock(s,{children});},focusOriginal);
  const call=(name,args={})=>page.evaluate(({name,args})=>executeToolCall({function:{name,arguments:JSON.stringify(args)}}),{name,args});
  let r=await call('update_note_section',{section:'thoughts',markdown:'新的理解',reply:'留下一个想法'});assert.equal(r.ok,false);assert.match(r.error,/read_workspace/);
  await call('read_workspace');
  const before=await page.evaluate(()=>JSON.stringify(__alongsideBN.getDocument()));
  r=await call('update_note_section',{section:'thoughts',markdown:'长'.repeat(601),reply:'测试'});assert.equal(r.ok,false);assert.match(r.error,/容量/);
  assert.equal(await page.evaluate(()=>JSON.stringify(__alongsideBN.getDocument())),before);
  r=await call('edit_workspace',{operations:[{op:'append',markdown:'不应追加'}],reply:'test'});assert.equal(r.ok,false);
  r=await call('update_note_section',{section:'thoughts',markdown:'长'.repeat(601),capacity:9999,reply:'不能扩容'});assert.equal(r.ok,false);
  r=await call('update_note_section',{section:'questions',markdown:'- 一\n- 二\n- 三\n- 四',reply:'条数限制'});assert.equal(r.ok,false);
  r=await call('update_note_section',{section:'sources',markdown:'字'.repeat(121),reply:'单条限制'});assert.equal(r.ok,false);
  r=await page.evaluate(()=>executeToolCall({function:{name:'update_note_section',arguments:JSON.stringify({section:'thoughts',markdown:'不能写',reply:'test'})}},{readOnly:true}));assert.equal(r.ok,false);assert.match(r.error,/只读/);
  r=await call('update_note_section',{section:'thoughts',markdown:'自由不只是独处，也包括在关系里保留自己的声音。\n\n我还不能确定：我寻找的究竟是自由，还是被理解？',reply:'留下目前的理解'});assert.equal(r.ok,true,JSON.stringify(r));
  await page.locator('#proposalBar.show .pb-undo').click();
  await page.waitForFunction(()=>!activeProposal&&!state.systemReplacing);
  assert.equal(await page.evaluate(()=>JSON.stringify(__alongsideBN.getDocument())),before,'undo preserves section JSON and identities');
  await call('read_workspace');
  r=await call('update_note_section',{section:'thoughts',markdown:'自由不只是独处，也包括在关系里保留自己的声音。\n\n我还不能确定：我寻找的究竟是自由，还是被理解？',reply:'留下目前的理解'});assert.equal(r.ok,true,JSON.stringify(r));
  await page.locator('#proposalBar.show .pb-apply').click();
  await page.waitForFunction(()=>!activeProposal);
  await page.evaluate(()=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section==='jottings');e.updateBlock(s,{children:[{type:'paragraph',content:'那句话说出口的时候，我忽然犹豫了。\n我不想把这种犹豫也修饰得很流畅。'}]});});
  await page.evaluate(()=>{updateWatch();addAIMsg({body:'很长的讨论可以保留在这里。',meta:{kind:'response'},skipLog:true});});
  assert.equal(await page.locator('.reply-append').count(),0);
  const saved=await page.evaluate(()=>toolSaveNote(null,true));assert.doesNotMatch(saved,/失败|冲突/);
  console.log('saved',saved);
  for(const theme of ['paper','night']){await page.evaluate(t=>document.body.dataset.theme=t,theme);await page.screenshot({path:path.join(tmp,'sections-'+theme+'.png'),fullPage:true});}
  await page.waitForFunction(()=>document.querySelector('[data-section="thoughts"] .section-capacity').textContent.startsWith('46 /'));
  await page.getByRole('button',{name:'调整随手记容量',exact:true}).click();
  await page.locator('#sectionCapacityDialog input[name="capacity"]').fill('10');await page.getByRole('button',{name:'保存容量',exact:true}).click();
  await page.locator('[data-section="jottings"] .over').waitFor();
  assert.ok((await page.evaluate(()=>noteToMarkdown())).includes('不想把这种犹豫'));
  await call('read_workspace');r=await call('update_note_section',{section:'jottings',markdown:'未'.repeat(11),reply:'test'});assert.equal(r.ok,false);
  await page.locator('#noteIntent').click();
  await page.locator('#agreementForm [name="writing_now"]').fill('自由与被理解');
  await page.locator('#agreementForm [name="writing_intent"]').fill('想弄清我在关系里的需要，不急着下结论');
  await page.locator('#agreementForm [name="companion_role"]').fill('陪我理清思路');
  await page.locator('#agreementSave').click();await page.waitForFunction(()=>document.querySelector('#agreementStatus').textContent.includes('已保存'));await page.locator('#agreementClose').click();
  assert.match(await page.locator('#noteIntent').innerText(),/不急着下结论/);
  const snapshot=await page.evaluate(()=>JSON.stringify(__alongsideBN.getDocument()));
  await call('read_workspace');await page.evaluate(()=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section==='thoughts');e.updateBlock(s.children[0],{content:'用户正在修改的想法'});});
  r=await call('update_note_section',{section:'thoughts',markdown:'不该覆盖',reply:'test'});assert.equal(r.ok,false);assert.match(r.error,/读取最新/);
  // Structural containers cannot be deleted or turned into ordinary paragraphs.
  const structure=await page.evaluate(()=>JSON.stringify(__alongsideBN.getDocument()));
  await page.evaluate(()=>{const e=__alongsideBN._editor;e.removeBlocks([e.document.find(b=>b.type==='noteSection')]);});
  assert.equal(await page.evaluate(()=>JSON.stringify(__alongsideBN.getDocument())),structure);
  await page.evaluate(()=>toolSaveNote(null,true));await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
  assert.equal(await page.evaluate(()=>JSON.stringify(__alongsideBN.getDocument())),structure,'JSON survives reload');
  assert.match(await page.locator('#noteIntent').innerText(),/不急着下结论/);
  await page.locator('#referencesBtn').click();
  assert.equal(await page.locator('.bn-editor > .bn-block-group').first().evaluate(e=>getComputedStyle(e).display),'block');
  await page.locator('#materialsClose').click();
  for(const theme of ['paper','night']){await page.evaluate(t=>document.body.dataset.theme=t,theme);await page.screenshot({path:path.join(tmp,'verified-'+theme+'.png'),fullPage:true});}
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'mobile has no horizontal overflow');
  await page.screenshot({path:path.join(tmp,'sections-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1440,height:1050});
  // No conversion without confirmation; migration keeps raw children and IDs.
  await page.evaluate(async()=>{await setEditorHTML('<h1>旧笔记</h1><p>旧文字 '+ '保留'.repeat(220)+'</p><p><strong>自己的语气</strong></p>');updateWatch();await toolSaveNote(null,true);});
  const original=await page.evaluate(()=>__alongsideBN.getDocument());
  page.once('dialog',d=>d.dismiss());await page.locator('#convertSections').click();assert.equal(await page.locator('.note-section-heading').count(),0);
  page.once('dialog',d=>d.accept());await page.locator('#convertSections').click();await page.locator('.note-section-heading').first().waitFor();
  const converted=await page.evaluate(()=>__alongsideBN.getDocument());
  assert.deepEqual(converted.find(b=>b.props.section==='jottings').children,original.slice(1));
  await page.locator('[data-section="jottings"] .over').waitFor();
  assert.ok((await page.evaluate(()=>noteToMarkdown())).includes('自己的语气'));
  assert.ok((await page.evaluate(()=>workspaceHTML())).includes('自己的语气'));
  await page.evaluate(()=>toolSaveNote(null,true));await page.evaluate(()=>revisionChain);
  const oldRevision=await page.evaluate(async()=>{
    const {revisions}=await(await apiFetch('/api/note-revisions?note_uid='+state.noteUid+'&limit=30')).json();
    for(const r of revisions){const {revision}=await(await apiFetch('/api/note-revisions/get?id='+r.id+'&note_uid='+state.noteUid)).json();
      if(revision.content_md.includes('自己的语气')&&!revision.content_md.includes('## 随手记'))return r;
    }
  });assert.ok(oldRevision,'a recoverable pre-conversion version exists');
  await page.locator('#historyBtn').click();
  await page.locator('.revision-row').filter({hasText:'第 '+oldRevision.seq+' 版'}).first().click();
  await page.getByRole('button',{name:'恢复此版本',exact:true}).click();await page.getByRole('button',{name:'确认恢复',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('#revisionDialog').open);
  assert.deepEqual(await page.evaluate(()=>__alongsideBN.getDocument()),original,'restore recovers original structure and IDs');
  // Delayed parse cannot write into a later editor generation.
  await page.evaluate(()=>toolNewNote('异步目标 A'));await call('read_workspace');
  await page.evaluate(()=>{
    const prepare=__alongsideBN.prepareSectionWrite;
    __alongsideBN.prepareSectionWrite=async(...args)=>{const commit=await prepare(...args);await new Promise(r=>window.releaseSection=r);return commit;};
    window.realSectionPrepare=prepare;
    window.pendingSection=executeToolCall({function:{name:'update_note_section',arguments:JSON.stringify({section:'thoughts',markdown:'不能串入B',reply:'test'})}});
  });await page.waitForFunction(()=>typeof releaseSection==='function');
  await page.evaluate(()=>toolNewNote('异步目标 B'));
  const target=await page.evaluate(()=>JSON.stringify(__alongsideBN.getDocument()));
  const late=await page.evaluate(async()=>{__alongsideBN.prepareSectionWrite=realSectionPrepare;releaseSection();return pendingSection;});assert.equal(late.ok,false);
  assert.equal(await page.evaluate(()=>JSON.stringify(__alongsideBN.getDocument())),target);
  // Deleting the final content block leaves an editable blank within its section.
  await page.evaluate(()=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section==='questions'),uuid=crypto.randomUUID;try{crypto.randomUUID=undefined;e.removeBlocks(s.children);}finally{crypto.randomUUID=uuid;}});
  assert.equal(await page.evaluate(()=>__alongsideBN.getDocument().find(b=>b.props.section==='questions').children.length),1);
  assert.ok(await page.evaluate(()=>__alongsideBN.createSectionDocument('空旧稿',[__alongsideBN.getDocument()[0]]).blocks.filter(b=>b.type==='noteSection').every(b=>b.children.length===1)));
  // The image tool cannot put content outside sections and still uses review.
  let imageRequests=0;
  await page.route('**/api/image',route=>{imageRequests++;return route.fulfill({json:{url:'/fixture-image.png'}});});
  await page.route('**/fixture-image.png',route=>route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF9sAAAAASUVORK5CYII=','base64')}));
  await call('read_workspace');r=await call('insert_image',{anchor_text:'异步目标 B',prompt:'只应传给图像服务'});assert.equal(r.ok,false);assert.equal(imageRequests,0);
  await page.evaluate(()=>{const e=__alongsideBN._editor,s=e.document.find(b=>b.props.section==='thoughts');e.updateBlock(s.children[0],{content:'图片锚点'});});
  await call('read_workspace');const beforeImage=await page.evaluate(()=>JSON.stringify(__alongsideBN.getDocument()));
  r=await call('insert_image',{anchor_text:'图片锚点',prompt:'只应传给图像服务'});assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.pendingReview,true);
  assert.equal(await page.evaluate(()=>__alongsideBN.getDocument().find(b=>b.props.section==='thoughts').children.at(-1).type),'image');
  assert.ok(!(await page.evaluate(()=>noteToMarkdown())).includes('只应传给图像服务'));
  await page.locator('#proposalBar.show .pb-undo').click();await page.waitForFunction(()=>!activeProposal&&!state.systemReplacing);
  assert.equal(await page.evaluate(()=>JSON.stringify(__alongsideBN.getDocument())),beforeImage);
  console.log('errors',errors);assert.deepEqual(errors,[]);
  console.log('PASS sections; artifacts '+tmp);
 }finally{if(browser)await browser.close();child.kill('SIGTERM');}
})().catch(e=>{console.error(e);process.exitCode=1;});
