"use strict";
// Real editor and bridge, disposable database, synthetic content only.
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process');
const {chromium}=require('playwright'),tb=require('./_tb');
const harness=require('./_harness');
const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-integrity-' });
fs.mkdirSync(tmp,{recursive:true});
const results={};
const assert=require('node:assert/strict');
const checks={
 table_link(v){assert.match(v.md,/IMPORTANT REFERENCE/);assert.match(v.after,/IMPORTANT REFERENCE/);},
 guard_marks(v){assert.equal(v.guardActive,true);assert.ok(!v.block.content.some(c=>c.styles?.bold));assert.deepEqual(v.buttons,require('../src/host/ui-structure.json').proposalBarActions.map(a=>a.label));},
 guard_steps(v){assert.equal(v.mixedUnchanged,true);assert.equal(v.allowedChanged,true);assert.equal(v.allowedBold,true);assert.equal(v.attributeBlocked,true);},
 nested_focus(v){assert.equal(v.cursor,'child-focus');assert.ok(!v.dimmed.includes('parent-focus'));assert.ok(v.dimmed.length>=1);},
 deleted_anchor(v){assert.equal(v.after.a,null);},
 anchor_typing(v){assert.equal(v.after.a.id,v.before.a.id);assert.equal(v.after.a.text,v.before.a.text);},
 replace_text_styles(v){assert.equal(v.error,null);assert.equal(v.after.content[0].styles.bold,true);assert.ok(v.after.content.some(c=>c.type==='link'&&c.href==='https://example.com'));assert.match(JSON.stringify(v.after),/VALUE/);},
 replace_text_ranges(v){assert.equal(v.error,null);assert.equal(v.text,'before NEW after');assert.equal(v.after.content.at(-1).styles.bold,true);assert.equal(v.after.children[0].content[0].text,'nested untouched');},
 self_load(v){assert.match(v.after,/NEW UNSAVED BODY/);assert.equal(v.clientVersion,v.serverVersion);assert.match(v.nextSave,/^已更新/);},
 roundtrip(v){assert.match(v.saved,/^已保存/);assert.match(v.loaded,/已加载到/);const doc=JSON.parse(v.after);assert.equal(doc.find(b=>b.type==='codeBlock').props.language,'python');assert.equal(doc.find(b=>b.type==='diagram').props.layout,'tree');assert.equal(doc.find(b=>b.type==='bulletListItem').children[0].content[0].styles.backgroundColor,'green');},
 long_proposal(v){assert.ok(v.allowedIds.includes(v.editedBlock));assert.equal(v.userEditAccepted,true);},
 structural_proposal(v){assert.ok(v.markAllowed);assert.ok(v.parentAllowed);},
 external_401(v){assert.equal(v.bridgeTokenPrompt,false);assert.match(v.error,/模型.*401/);},
 history_race(v){assert.equal(v.session,'fixture-note-b');assert.ok(!v.chat.includes('OLD NOTE A MESSAGE'));},
 malformed_url(v){assert.equal(v.exitCode,null);assert.equal(v.stillResponding,true);assert.match(v.response,/HTTP\/1.1 400/);assert.ok(!v.stderr.includes('ERR_INVALID_URL'));},
};
const record=(k,v)=>{results[k]=v;fs.writeFileSync(tmp+'/results.json',JSON.stringify(results,null,2));checks[k](v);console.log('PASS: '+k);};
(async()=>{
 const bridge=await harness.startBridge({ cwd:tmp, token:'isolated-review-only', stdio:['ignore','pipe','pipe'] });
 const child=bridge.child, base=bridge.base, port=bridge.port;
 let stderr='';child.stderr.on('data',b=>stderr+=b);
 let browser;
 try{
  browser=await harness.launchBrowser();
  const page=await browser.newPage();await tb(page,'isolated-review-only');
  await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
  await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
  let releaseCSS;
  const slowCSS=new Promise(resolve=>releaseCSS=resolve);
  const delayCSS=async route=>{await slowCSS;await route.abort().catch(()=>{});};
  await page.route(/https:\/\/(unpkg.com|fonts.loli.net)\//,delayCSS);
  try{
   await page.goto(base,{waitUntil:'commit'});
   await page.waitForFunction(()=>!!window.pmView && state.booted,null,{timeout:10000});
   console.log('PASS: editor boots while optional CDN styles remain pending');
  }finally{releaseCSS();await page.unroute(/https:\/\/(unpkg.com|fonts.loli.net)\//,delayCSS);}
  await tb.waitSettled(page);
  record('table_link',await page.evaluate(async()=>{
   await setEditorHTML('<h1>Table fixture</h1><p>tail</p>');
   const ed=__alongsideBN._editor;
   ed.insertBlocks([{id:'table-a',type:'table',content:{type:'tableContent',rows:[{cells:[[{type:'text',text:'label',styles:{}}],[{type:'text',text:'value',styles:{}}]]},{cells:[[{type:'text',text:'source',styles:{}}],[{type:'link',href:'https://example.com',content:[{type:'text',text:'IMPORTANT REFERENCE',styles:{}}]}]]}]}}],ed.document[0],'after');
   const md=noteToMarkdown(),before=JSON.stringify(__alongsideBN.getBlock('table-a'));
   const saved=await toolSaveNote(null,true), uid=state.noteUid;
   await commitWorkspace({session:'table-other',note_uid:createNoteUid(),id:null,version:null},'<h1>Other table fixture</h1><p>safe</p>');
   const reloaded=await toolLoadNote(uid);
   return {before,md,saved,reloaded,after:JSON.stringify(__alongsideBN.getDocument())};
  }));
  record('guard_marks',await page.evaluate(async()=>{
   await setEditorHTML('<h1>Guard fixture</h1><p>agent section</p><p>untouched paragraph</p>');
   await toolSaveNote(null,true);   /* 先落库原文，prepare 快照官方页才有「未改」基线 */
   const ed=__alongsideBN._editor,allowed=ed.document[1].id,blocked=ed.document[2].id;
   /* de3d049 起时序：prepare（冻结+快照官方页）→ agent 改动（守卫挂起窗口）→
      beginProposal（快照 agentSig + diff 装允许集）；review 关闭时 prepare 返回 null。 */
   await savePreference('review',true);
   try{ await prepareProposalMutation(); }catch(e){ throw new Error('prepare 失败: '+e.message); }
   await withGuardSuspended(()=>ed.updateBlock(allowed,{content:'agent changed section'}));
   await beginProposal({beforeSig:blocksSignature(),beforeHtml:workspaceHTML(),agentSig:blocksSignature(),summary:'fixture'});
   const v=ed._tiptapEditor.view;let pos;v.state.doc.descendants((n,p)=>{if(n.isText&&n.text==='untouched paragraph')pos=p;});
   const tr=v.state.tr.addMark(pos,pos+9,v.state.schema.marks.bold.create());
   const maps=tr.steps.map(s=>s.getMap().toString());v.dispatch(tr);
   await new Promise(r=>setTimeout(r,100));
   const result={allowed,blocked,guardActive:__alongsideEditGuard.active,maps,block:__alongsideBN.getBlock(blocked),buttons:Array.from(document.querySelectorAll('#proposalBar button'),b=>b.textContent)};
   confirmProposal('test_cleanup');await savePreference('review',false);return result;
  }));
  record('nested_focus',await page.evaluate(async()=>{
   await setEditorHTML('<h1>Focus fixture</h1><p>tail</p>');const ed=__alongsideBN._editor;
   ed.insertBlocks([{id:'parent-focus',type:'bulletListItem',content:'parent',children:[{id:'child-focus',type:'bulletListItem',content:'CHILD FOCUS'}]}],ed.document[0],'after');
   ed.setTextCursorPosition('child-focus','end');ed.focus();__alongsidePM.pmSetFocus(null,true);
   return {cursor:ed.getTextCursorPosition().block.id,parentDim:document.querySelector('[data-id="parent-focus"]').className,dimmed:Array.from(document.querySelectorAll('.focus-dim')).map(e=>e.dataset.id)};
  }));
  record('guard_steps',await page.evaluate(async()=>{
   await setEditorHTML('<h1>Guard steps</h1><p>allowed</p><p>protected</p>');
   const ed=__alongsideBN._editor,v=ed._tiptapEditor.view,allowed=ed.document[1].id,blocked=ed.document[2].id;
   __alongsideEditGuard.allowedIds=new Set([allowed]);__alongsideEditGuard.active=true;
   const textPos=(doc,text)=>{let pos;doc.descendants((n,p)=>{if(n.isText&&n.text.includes(text))pos=p;});return pos;};
   const before=v.state.doc;
   const bad=v.state.tr.insertText('x'.repeat(80),textPos(v.state.doc,'allowed'));
   bad.insertText('BAD',textPos(bad.doc,'protected'));
   v.dispatch(bad);const mixedUnchanged=v.state.doc.eq(before);
   const start=textPos(v.state.doc,'allowed');
   const good=v.state.tr.insertText('OK',start);
   good.addMark(start,start+2,v.state.schema.marks.bold.create());v.dispatch(good);
   const changed=ed.getBlock(allowed),allowedChanged=JSON.stringify(changed).includes('OK'),allowedBold=changed.content.some(c=>c.styles.bold);
   let bcPos;v.state.doc.descendants((n,p)=>{if(n.type.name==='blockContainer'&&n.attrs.id===blocked)bcPos=p;});
   const beforeAttr=v.state.doc;v.dispatch(v.state.tr.setNodeAttribute(bcPos,'id','forbidden-change'));
   const attributeBlocked=v.state.doc.eq(beforeAttr);
   __alongsideEditGuard.active=false;__alongsideEditGuard.allowedIds=null;
   return {mixedUnchanged,allowedChanged,allowedBold,attributeBlocked};
  }));
  record('anchor_typing',await page.evaluate(async()=>{
   await setEditorHTML('<h1>Anchor typing</h1><p>keep the anchor here</p>');const ed=__alongsideBN._editor,v=ed._tiptapEditor.view;
   let start;v.state.doc.descendants((n,p)=>{if(n.isText&&n.text==='keep the anchor here')start=p;});
   const plugin=v.state.plugins.find(p=>p.key.startsWith('alongsideAnchors'));
   v.dispatch(v.state.tr.setMeta(plugin,{a:{id:ed.document[1].id,pos:start+9},b:null}));
   const before=__alongsidePM.pmGetAnchorsDetail();v.dispatch(v.state.tr.insertText('prefix ',start));
   return {before,after:__alongsidePM.pmGetAnchorsDetail()};
  }));
  record('deleted_anchor',await page.evaluate(async()=>{
   await setEditorHTML('<h1>Anchor fixture</h1><p>delete this anchor</p><p>unrelated next</p>');const ed=__alongsideBN._editor,v=ed._tiptapEditor.view;
   const anchored=ed.document[1].id,next=ed.document[2].id;let pos;v.state.doc.descendants((n,p)=>{if(n.isText&&n.text==='delete this anchor')pos=p+2;});
   const plugin=v.state.plugins.find(p=>p.key.startsWith('alongsideAnchors'));
   v.dispatch(v.state.tr.setMeta(plugin,{a:{id:anchored,pos},b:null}));
   const before=__alongsidePM.pmGetAnchorsDetail();ed.removeBlocks([anchored]);
   return {anchored,next,before,after:__alongsidePM.pmGetAnchorsDetail()};
  }));
  record('replace_text_styles',await page.evaluate(async()=>{
   await setEditorHTML('<h1>Replace fixture</h1><p><strong>Keep bold</strong> and replace target with <a href="https://example.com">a link</a>.</p>');
   const b=__alongsideBN._editor.document[1];const before=JSON.stringify(b);
   const error=await __alongsidePM.applyWorkspaceOps(pmView,[{op:'replace_text',target_id:b.id,find_text:'target',text:'VALUE'}]);
   return {error,before,after:__alongsideBN.getBlock(b.id)};
  }));
  record('self_load',await page.evaluate(async()=>{
   await commitWorkspace({session:'self-load',note_uid:createNoteUid(),id:null,version:null},'<h1>Self load</h1><p>OLD BODY</p>');
   await toolSaveNote(null,true);
   __alongsideBN._editor.updateBlock(__alongsideBN._editor.document[1],{content:'NEW UNSAVED BODY'});
   const loaded=await toolLoadNote(state.noteUid),after=noteToMarkdown(),clientVersion=state.noteVersion;
   const note=(await (await apiFetch('/api/notes/get',{method:'POST',body:JSON.stringify({note_uid:state.noteUid})})).json()).note;
   const nextSave=await toolSaveNote(null,true);
   return {loaded,after,clientVersion,serverVersion:note.version,serverBody:note.content_md,nextSave};
  }));
  record('replace_text_ranges',await page.evaluate(async()=>{
   await setEditorHTML('<h1>Inline ranges</h1><p>fixture</p>');const ed=__alongsideBN._editor,id=ed.document[1].id;
   ed.updateBlock(id,{content:[{type:'text',text:'before te',styles:{italic:true}},{type:'text',text:'xt ',styles:{bold:true}},{type:'link',href:'https://example.com',content:[{type:'text',text:'LINK',styles:{}}]},{type:'text',text:' after',styles:{bold:true}}],children:[{type:'paragraph',content:'nested untouched'}]});
   const error=await __alongsidePM.applyWorkspaceOps(pmView,[{op:'replace_text',target_id:id,find_text:'text LINK',text:'NEW'}]);
   const after=ed.getBlock(id);return {error,after,text:after.content.map(c=>c.text || '').join('')};
  }));
  record('roundtrip',await page.evaluate(async()=>{
   await commitWorkspace({session:'roundtrip-a',note_uid:createNoteUid(),id:null,version:null},'<h1>Roundtrip fixture</h1><p>tail</p>');const ed=__alongsideBN._editor;
   ed.insertBlocks([
    {id:'code-r',type:'codeBlock',props:{language:'python'},content:'# this is a comment\nprint("safe")'},
    {id:'list-r',type:'bulletListItem',content:'parent',children:[{id:'hl-r',type:'bulletListItem',content:[{type:'text',text:'HIGHLIGHT CHILD',styles:{backgroundColor:'green'}}]}]},
    {id:'map-r',type:'diagram',props:{layout:'tree'},content:'mindmap\n root((Topic))\n  Child'}
   ],ed.document[0],'after');
   const before=JSON.stringify(ed.document),md=noteToMarkdown();
   const uid=state.noteUid,saved=await toolSaveNote(null,true);
   await commitWorkspace({session:'roundtrip-b',note_uid:createNoteUid(),id:null,version:null},'<h1>Other fixture</h1><p>other body</p>');
   const loaded=await toolLoadNote(uid);
   return {before,md,saved,loaded,after:JSON.stringify(__alongsideBN.getDocument())};
  }));
  record('long_proposal',await page.evaluate(async()=>{
   /* 用新笔记：同页已确认的旧提案会让 prepare 走 existing→hydrate 旧 beforeSig */
   await commitWorkspace({session:'long-fixture',note_uid:createNoteUid(),id:null,version:null},'<h1>Long fixture</h1><p>'+'甲'.repeat(410)+'原文</p>');
   await toolSaveNote(null,true);
   await savePreference('review',true);
   const ed=__alongsideBN._editor,b=ed.document[1];
   try{ await prepareProposalMutation(); }catch(e){ throw new Error('prepare 失败: '+e.message); }
   await withGuardSuspended(()=>ed.updateBlock(b.id,{content:'甲'.repeat(410)+'改文'}));
   await beginProposal({beforeHtml:workspaceHTML(),beforeSig:blocksSignature(),agentSig:blocksSignature(),summary:'edit after 400'});
   const ids=Array.from(__alongsideEditGuard.allowedIds||[]);
   if(!ids.length) throw new Error('allowedIds 为空');
   const v=ed._tiptapEditor.view;let pos;v.state.doc.descendants((n,p)=>{if(n.isText&&n.text.startsWith('甲'))pos=p+411;});
   v.dispatch(v.state.tr.insertText('用户续写',pos));
   const userEditAccepted=JSON.stringify(ed.getBlock(b.id)).includes('用户续写');
   confirmProposal('test_cleanup');await savePreference('review',false);return {editedBlock:b.id,allowedIds:ids,userEditAccepted};
  }));
  record('external_401',await page.evaluate(async()=>{
   const original=window.fetch;window.fetch=async()=>new Response('{}',{status:401});
   try{let error;try{await apiFetch('https://model-provider.invalid/v1/chat/completions');}catch(e){error=e.message;}
    const prompted=!!document.getElementById('tokModal');await new Promise(r=>setTimeout(r,100));document.getElementById('tokModal')?.remove();return {error,bridgeTokenPrompt:prompted};
   }finally{window.fetch=original;}
  }));
  record('structural_proposal',await page.evaluate(async()=>{
   await setEditorHTML('<h1>Structural signature</h1><p>format only</p>');const ed=__alongsideBN._editor;
   ed.insertBlocks([{id:'sig-parent',type:'bulletListItem',content:'parent',children:[{id:'sig-child',type:'bulletListItem',content:'old child'}]}],ed.document[1],'after');
   const beforeHtml=workspaceHTML(),beforeSig=blocksSignature(ed.document,true),id=ed.document[1].id;
   await toolSaveNote(null,true);   /* 结构基线先落库 */
   await savePreference('review',true);
   try{ await prepareProposalMutation(); }catch(e){ throw new Error('prepare 失败: '+e.message); }
   await withGuardSuspended(async()=>{
     ed.updateBlock(id,{content:[{type:'text',text:'format only',styles:{bold:true}}]});
     ed.updateBlock('sig-child',{content:'new child'});
   });
   await beginProposal({beforeHtml:workspaceHTML(),beforeSig:blocksSignature(ed.document,true),agentSig:blocksSignature(),summary:'structure'});
   const result={markAllowed:__alongsideEditGuard.allowedIds.has(id),parentAllowed:__alongsideEditGuard.allowedIds.has('sig-parent')};
   confirmProposal('test_cleanup');await savePreference('review',false);return result;
  }));
  record('history_race',await page.evaluate(async()=>{
   const original=apiFetch, session=state.session;let release,started;
   const ready=new Promise(r=>started=r),gate=new Promise(r=>release=r);
   apiFetch=async(u,o)=>{if(String(u).startsWith('/api/messages?')){started();await gate;return {ok:true,json:async()=>({messages:[{id:9999,role:'assistant',text:'OLD NOTE A MESSAGE',session,meta:'{"kind":"response"}'}]})};}return original(u,o);};
   try{
    const pending=restoreHistory();await ready;
    await commitWorkspace({session:'fixture-note-b',note_uid:'n-fixture-note-b',id:null,version:null,reason:'audit'},'<h1>Note B</h1><p>new note body</p>');
    clearBubbleThread('Note B only');release();await pending;
    return {session:state.session,chat:document.getElementById('bThread').innerText};
   }finally{apiFetch=original;}
  }));
  await browser.close();browser=null;
  let response='';
  await new Promise(resolve=>{const s=net.connect(port,'127.0.0.1',()=>s.write('GET http://[ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'));s.on('data',b=>response+=b);s.on('error',()=>resolve());s.on('close',resolve);s.setTimeout(3000,()=>{s.destroy();resolve();});});
  await new Promise(r=>setTimeout(r,150));
  record('malformed_url',{response,exitCode:child.exitCode,signal:child.signalCode,stillResponding:await fetch(base+'/').then(r=>r.ok).catch(()=>false),stderr});
 console.log('PASS: integrity regressions; evidence: '+tmp);
 }finally{if(browser)await browser.close();if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
