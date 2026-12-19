"use strict";
/* 浏览器回归 · 数据完整性、持久化与配置（5 个套件）
   用法：node test/browser/data.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本；本域共享一个浏览器进程。
   套件 ← 原文件：
     data-integrity        ← test/regression-data-integrity.js
     persistence           ← test/regression-persistence.js
     model-config          ← test/regression-model-config.js
     antigravity           ← test/regression-antigravity.js
     bookshelves           ← test/regression-bookshelves.js */
const { defineDomain } = require("../_domain");

defineDomain(module, { browser: true }, {

/* ═══ data-integrity ══════════════════════════════════════════════ */
"data-integrity": { origin: "regression-data-integrity.js", run: (require, __dirname, __filename) => {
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
 proposal_visual_highlights(v){assert.equal(v.shown.addBlocks,1);assert.equal(v.shown.modBlocks,1);assert.deepEqual(v.shown.delBlocks,['这段话一会儿会被删除。']);assert.deepEqual(v.shown.inlineDel,['天气很好','公园']);assert.deepEqual(v.shown.inlineIns,['阳光明媚','湖边']);assert.deepEqual(v.shown.reasons,['收紧表达','删除冗余','补充总结']);assert.deepEqual(v.shown.chips,['新增 1','修改 1','删除 1']);assert.deepEqual(v.shown.buttons,require('../src/host/ui-structure.json').proposalBarActions.map(a=>a.label));assert.equal(v.hiddenTotal,0);assert.equal(v.reshownAdd,1);assert.equal(v.navPos,'1/3');assert.deepEqual(v.afterPartialChips,['已逐项确认']);assert.equal(v.afterApplyTotal,0);assert.ok(v.finalMd.includes('今天阳光明媚，适合去湖边散步。'));assert.ok(v.finalMd.includes('这段话一会儿会被删除。'));assert.ok(!v.finalMd.includes('AI 新补充的一段总结。'));assert.ok(!v.finalMd.includes('天气很好'));},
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
  record('proposal_visual_highlights',await page.evaluate(async()=>{
   if(activeProposal) await undoProposal();
   await setEditorHTML('<h1>测试文章</h1><p>今天天气很好，适合去公园散步。</p><p>这段话一会儿会被删除。</p><p>结尾保持不变。</p>');
   await toolSaveNote(null,true);
   await savePreference('review',true);
   await prepareProposalMutation();
   const ed=__alongsideBN._editor, modId=ed.document[1].id, delId=ed.document[2].id, tailId=ed.document[3].id;
   let addId=null;
   await withGuardSuspended(()=>{
    ed.updateBlock(modId,{content:'今天阳光明媚，适合去湖边散步。'});
    ed.removeBlocks([delId]);
    const inserted=ed.insertBlocks([{type:'paragraph',content:'AI 新补充的一段总结。'}],tailId,'after');
    addId=inserted[0]?.id||ed.document.at(-1)?.id;
   });
   await beginProposal({
    beforeSig:blocksSignature(),beforeHtml:workspaceHTML(),agentSig:blocksSignature(),summary:'highlight',
    blockReasons:{[modId]:'收紧表达',[delId]:'删除冗余',[addId]:'补充总结'}
   });
   await new Promise(r=>setTimeout(r,120));
   const snap=()=>({
    addBlocks:document.querySelectorAll('#pmHost .proposal-block-add').length,
    modBlocks:document.querySelectorAll('#pmHost .proposal-block-mod').length,
    delBlocks:Array.from(document.querySelectorAll('#pmHost .proposal-del-block .proposal-del-body'),e=>e.textContent),
    inlineIns:Array.from(document.querySelectorAll('#pmHost .proposal-ins'),e=>e.textContent),
    inlineDel:Array.from(document.querySelectorAll('#pmHost .proposal-del'),e=>e.textContent),
    reasons:Array.from(document.querySelectorAll('#pmHost .proposal-hunk-reason'),e=>e.textContent),
    chips:Array.from(document.querySelectorAll('#proposalBar .pb-chip'),e=>e.textContent),
    buttons:Array.from(document.querySelectorAll('#proposalBar button'),e=>e.textContent),
   });
   const shown=snap();
   document.querySelector('#proposalBar .pb-toggle-hl').click();
   await new Promise(r=>setTimeout(r,60));
   const hid=snap(), hiddenTotal=hid.addBlocks+hid.modBlocks+hid.delBlocks.length;
   document.querySelector('#proposalBar .pb-toggle-hl').click();
   await new Promise(r=>setTimeout(r,60));
   const reshownAdd=snap().addBlocks;
   document.querySelectorAll('#proposalBar .pb-nav')[1]?.click();
   const navPos=document.querySelector('#proposalBar .pb-nav-pos')?.textContent||null;
   /* 逐项决策：退回删除（恢复原文）+ 退回新增 + 留用修改 */
   document.querySelector('#pmHost .proposal-del-block .ph-reject').click();
   await new Promise(r=>setTimeout(r,120));
   document.querySelector('#pmHost .proposal-block-add .ph-reject').click();
   await new Promise(r=>setTimeout(r,120));
   document.querySelector('#pmHost .proposal-block-mod .ph-accept').click();
   await new Promise(r=>setTimeout(r,120));
   const afterPartialChips=Array.from(document.querySelectorAll('#proposalBar .pb-chip'),e=>e.textContent);
   await applyProposal();
   await new Promise(r=>setTimeout(r,120));
   const after=snap(), afterApplyTotal=after.addBlocks+after.modBlocks+after.delBlocks.length;
   const finalMd=noteToMarkdown();
   await savePreference('review',false);
   return {shown,hiddenTotal,reshownAdd,navPos,afterPartialChips,afterApplyTotal,finalMd};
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
}},

/* ═══ persistence ═════════════════════════════════════════════════ */
"persistence": { origin: "regression-persistence.js", run: (require, __dirname, __filename) => {
'use strict';
// Real Chrome + an isolated bridge/SQLite. Never connects to the production DB.
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const tb=require('./_tb');
const harness=require('./_harness');
const token='persistence-fixture';
const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-persistence-' });
const results=[];
const check=(name,fn)=>{fn();results.push(name);fs.writeFileSync(path.join(tmp,'results.json'),JSON.stringify(results,null,2));console.log('PASS: '+name);};
(async()=>{
  const bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
  const base=bridge.base;
  const port=bridge.port;
  const api=async(url,body)=>{const r=await fetch(base+url,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,data:await r.json()};};
  let browser;
  try{
    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    page.on('pageerror',e=>fs.appendFileSync(path.join(tmp,'browser-errors.log'),e.stack+'\n'));
    await tb(page,token);await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    assert.equal(await page.locator('#newNoteBtn').count(),1); assert.equal(await page.locator('#archiveNoteBtn').count(),1);
    await page.evaluate(async()=>{await setEditorHTML('<h1>手动存档测试</h1><p>不等自动保存</p>');clearTimeout(dbSaveTimer);});
    let releaseSave,saveArrived;
    const arrived=new Promise(r=>saveArrived=r),held=new Promise(r=>releaseSave=r);
    const holdSave=async route=>{saveArrived();await held;await route.continue();};
    await page.route('**/api/notes',holdSave);
    /* 238b7c6 起存档按钮收进 document-actions 折叠菜单（折叠内容不在 a11y 树），
       先展开再点；按钮的可见文本是「立即保存」。 */
    const actions=page.locator('.document-actions > summary');
    if(await actions.count() && !await page.locator('.document-actions').evaluate(d=>d.open)) await actions.click();
    await page.getByRole('button',{name:/立即保存|笔记存档/}).click();await arrived;
    assert.equal(await page.locator('#archiveNoteBtn').isDisabled(),true);
    releaseSave();await page.waitForFunction(()=>!document.querySelector('#archiveNoteBtn').disabled&&saveStatus.phase==='synced');
    await page.unroute('**/api/notes',holdSave);
    const manualUid=await page.evaluate(()=>state.noteUid);
    const manualSaved=(await api('/api/notes/get',{note_uid:manualUid})).data.note;
    check('manual archive immediately persists structured note through the save queue',()=>{assert.match(manualSaved.content_md,/不等自动保存/);assert.ok(manualSaved.content_json);});
    for(const [status,phase] of [[503,'error'],[409,'conflict']]){
      const fail=route=>route.fulfill({status,contentType:'application/json',body:'{}'});
      await page.route('**/api/notes',fail);
      /* 折叠菜单可能被上一轮的 waitForFunction/重渲染收起，每次点击前确保展开 */
      if(!await page.locator('.document-actions').evaluate(d=>d.open)) await page.locator('.document-actions > summary').click();
      await page.locator('#archiveNoteBtn').click();
      await page.waitForFunction(p=>!document.querySelector('#archiveNoteBtn').disabled&&saveStatus.phase===p,phase);
      await page.unroute('**/api/notes',fail);
    }
    check('manual archive exposes failure and version conflict and always releases its button',()=>{});
    if(!await page.locator('.document-actions').evaluate(d=>d.open)) await page.locator('.document-actions > summary').click();
    await page.locator('#archiveNoteBtn').click();await page.waitForFunction(()=>saveStatus.phase==='synced');
    const snapshotCounts=await page.evaluate(()=>{
      const pm=__alongsidePM,original=pm.docToMarkdown;let calls=0;
      pm.docToMarkdown=(...args)=>{calls++;return original(...args);};
      try{const e=__alongsideBN._editor;e.updateBlock(e.document[0],{content:'同一事务共用快照'});return calls;}
      finally{pm.docToMarkdown=original;}
    });
    check('editing serializes Markdown once for both local save and revision capture',()=>assert.equal(snapshotCounts,1));
    await page.evaluate(async()=>{
      const old={format:'alongside-blocknote',schema:1,blocks:[{id:'retired-section',type:'noteSection',props:{section:'thoughts',capacity:600,items:0,itemCapacity:0},children:[{id:'retained-child',type:'paragraph',props:{textColor:'default',backgroundColor:'default',textAlignment:'left'},content:[{type:'text',text:'区块里的原话仍然保留',styles:{bold:true}}],children:[]}]}]};
      await setEditorHTML('',undefined,old);await toolSaveNote(null,true);
      clearTimeout(dbSaveTimer);window.removeEventListener('beforeunload',flushBeforeUnload);
      const envelope=JSON.parse(localStorage.getItem('alongside.current_note.v2'));envelope.document=old;
      localStorage.setItem('alongside.current_note.v2',JSON.stringify(envelope));
    });
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    const retired=await page.evaluate(()=>({doc:workspaceDocument(),phase:saveStatus.phase}));
    check('retired section browser draft opens as ordinary editable blocks without a false conflict',()=>{
      assert.equal(retired.doc.blocks[0].type,'heading');assert.equal(retired.doc.blocks[1].id,'retained-child');
      assert.equal(retired.doc.blocks[1].content[0].styles.bold,true);assert.notEqual(retired.phase,'conflict');
    });
    await page.getByText('区块里的原话仍然保留',{exact:true}).click({position:{x:20,y:8}});
    await page.keyboard.press('End');await page.keyboard.type(' unrestricted');
    assert.match(await page.locator('#pmHost').innerText(),/unrestricted/);
    const rich=await page.evaluate(async()=>{
      await setEditorHTML('<h1>结构完整性</h1><p>正文</p>');
      const ed=__alongsideBN._editor;
      ed.updateBlock(ed.document[1],{props:{textAlignment:'right',backgroundColor:'blue'},content:[{type:'text',text:'多种格式',styles:{bold:true,italic:true,textColor:'red'}},{type:'link',href:'https://example.com',content:[{type:'text',text:'链接',styles:{underline:true}}]}],children:[{type:'checkListItem',props:{checked:true},content:'子项'}]});
      ed.insertBlocks([
        {type:'heading',props:{level:3,isToggleable:true},content:'折叠标题'},
        {type:'codeBlock',props:{language:'python'},content:'# literal\nprint("中文")'},
        {type:'table',content:{type:'tableContent',columnWidths:[130,220],headerRows:1,rows:[{cells:[['表头1'],['表头2']]},{cells:[[{type:'text',text:'高亮',styles:{backgroundColor:'green'}}],[{type:'link',href:'https://example.com',content:'表格链接'}]]}]}},
        {type:'diagram',props:{layout:'tree',caption:'保留图注'},content:'mindmap\n  root((中心))\n    分支'},
        {type:'mindmap',props:{title:'自定名称'},content:'中心\n  子项'},
        {type:'image',props:{url:'/images/missing-fixture.png',previewWidth:200,caption:'图片注释',textAlignment:'center'}},
        {type:'divider'},
        {type:'paragraph',content:'文末'}
      ],ed.document[1],'after');
      await new Promise(r=>setTimeout(r,50));
      clearTimeout(dbSaveTimer);
      const before=workspaceDocument(),saved=await toolSaveNote(null,true),uid=state.noteUid;
      await writeRevision({origin:'user',summary:'结构基线'});
      const md=noteToMarkdown();
      await commitWorkspace({session:'other',note_uid:createNoteUid()},'<h1>其他笔记</h1><p>另一份</p>');
      const loaded=await toolLoadNote(uid);
      return {uid,before,after:workspaceDocument(),saved,loaded,md,version:state.noteVersion,status:document.querySelector('#autosave').textContent};
    });
    check('rich JSON roundtrip retains IDs, nesting, table widths, links, alignment and component props',()=>{assert.match(rich.saved,/^已/);assert.match(rich.loaded,/已加载/);assert.deepEqual(rich.after,rich.before);assert.match(rich.status,/本地已保存.*数据库已同步/);});
    let row=(await api('/api/notes/get',{note_uid:rich.uid})).data.note;
    check('database stores versioned JSON and Markdown projection',()=>{assert.deepEqual(JSON.parse(row.content_json),rich.before);assert.equal(row.content_md,rich.md);});
    await page.evaluate(()=>{clearTimeout(dbSaveTimer);window.removeEventListener('beforeunload',flushBeforeUnload);});
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    check('hard refresh hydrates JSON without false conflict',()=>{});
    const refreshed=await page.evaluate(()=>({doc:workspaceDocument(),text:bThread.textContent,status:saveStatus.phase}));
    assert.deepEqual(refreshed.doc,rich.before);assert.ok(!refreshed.text.includes('两个不同'));assert.equal(refreshed.status,'synced');
    row=(await api('/api/notes/get',{note_uid:rich.uid})).data.note;
    const oldWrite=await api('/api/notes',{note_uid:row.note_uid,id:row.id,expected_version:row.version,title:row.title,session:row.session,content_md:'LOSSY OLD CLIENT'});
    const invalid=await api('/api/notes',{note_uid:row.note_uid,expected_version:row.version,title:row.title,content_md:'INVALID',content_json:{schema:999,format:'alongside-blocknote',blocks:[]}});
    check('old clients and unsupported JSON cannot downgrade or overwrite structured notes',()=>{assert.equal(oldWrite.status,409);assert.equal(invalid.status,400);});
    const versions=await page.evaluate(async()=>{
      const ed=__alongsideBN._editor,id=ed.document[1].id;
      const beforeMd=noteToMarkdown();ed.updateBlock(id,{props:{textAlignment:'center'}});
      await new Promise(r=>setTimeout(r,30));await flushPendingUserRevision();await revisionChain;
      const afterMd=noteToMarkdown();await toolSaveNote(null,true);clearTimeout(dbSaveTimer);
      return {beforeMd,afterMd,doc:workspaceDocument()};
    });
    const revs=(await api('/api/note-revisions?note_uid='+rich.uid+'&limit=100')).data.revisions;
    const baseline=revs.find(r=>r.summary==='结构基线');
    const latest=(await api('/api/note-revisions/get?id='+revs[0].id+'&note_uid='+rich.uid)).data.revision;
    check('format-only edits create structural history despite identical Markdown',()=>{assert.equal(versions.beforeMd,versions.afterMd);assert.ok(baseline);assert.ok(latest.seq>baseline.seq);assert.deepEqual(JSON.parse(latest.content_json),versions.doc);});
    row=(await api('/api/notes/get',{note_uid:rich.uid})).data.note;
    const restored=await api('/api/note-revisions/restore',{id:baseline.id,note_uid:rich.uid,expected_version:row.version});
    check('history restore atomically restores JSON including layout-only edits',()=>{assert.equal(restored.status,200);assert.deepEqual(JSON.parse(restored.data.note.content_json),rich.before);assert.ok(!restored.data.unchanged);});
    await page.evaluate(async n=>{await commitWorkspace({...n,skipRevision:true},noteHTML(n));},restored.data.note);
    assert.deepEqual(await page.evaluate(()=>workspaceDocument()),rich.before);
    // Delay a real database save while a newer edit is made. The acknowledgement
    // must not label that newer draft synced, or replace its local envelope.
    let release,started;
    const gate=new Promise(r=>release=r),seen=new Promise(r=>started=r);
    const delayed=async route=>{if(route.request().method()!=='POST')return route.continue();started();await gate;await route.continue();};
    await page.route('**/api/notes',delayed);
    await page.evaluate(()=>{window.pendingSave=toolSaveNote(null,true);});await seen;
    assert.equal(await page.locator('#autosave').getAttribute('data-sync'),'syncing');
    await page.evaluate(()=>{const ed=__alongsideBN._editor;ed.updateBlock(ed.document[1],{content:'NEWER LOCAL DRAFT'});});
    release();await page.evaluate(()=>pendingSave);await page.unroute('**/api/notes',delayed);
    check('late save acknowledgement preserves newer local draft and leaves it unsynced',()=>{});
    assert.equal(await page.locator('#autosave').getAttribute('data-sync'),'local');
    assert.match(await page.evaluate(()=>JSON.stringify(readCurrentNoteEnvelope().document)),/NEWER LOCAL DRAFT/);
    const reject=route=>route.fulfill({status:503,contentType:'application/json',body:'{"error":"fixture offline"}'});
    await page.route('**/api/notes',reject);
    await page.evaluate(()=>toolSaveNote(null,true));
    check('failed database save keeps local draft and exposes retry',()=>{});
    assert.match(await page.locator('#autosave').textContent(),/本地已保存.*数据库同步失败/);assert.ok(await page.locator('#saveRetry').isVisible());
    await page.unroute('**/api/notes',reject);await page.getByRole('button',{name:'重试同步'}).click();
    await page.waitForFunction(()=>saveStatus.phase==='synced');
    check('retry actually writes the latest draft and clears error status',()=>{});
    assert.match((await api('/api/notes/get',{note_uid:rich.uid})).data.note.content_json,/NEWER LOCAL DRAFT/);
    const quota=await page.evaluate(async()=>{
      const original=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v){if(k===CURRENT_NOTE_KEY)throw new DOMException('quota fixture','QuotaExceededError');return original.call(this,k,v);};
      const result=await toolSaveNote(null,true),label=document.querySelector('#autosave').textContent;
      Storage.prototype.setItem=original;persistCurrentWorkspace();return {result,label};
    });
    check('local quota failure is honest and does not prevent database sync',()=>{assert.match(quota.result,/^已更新/);assert.match(quota.label,/本地未保存.*数据库已同步/);});
    const conflict=route=>route.fulfill({status:409,contentType:'application/json',body:'{"error":"fixture conflict"}'});
    await page.route('**/api/notes',conflict);await page.evaluate(()=>toolSaveNote(null,true));
    const protectedUnload=await page.evaluate(()=>({phase:saveStatus.phase,sent:flushBeforeUnload()}));
    await page.unroute('**/api/notes',conflict);
    check('conflict is distinct and unload cannot silently overwrite the database',()=>{assert.equal(protectedUnload.phase,'conflict');assert.equal(protectedUnload.sent,false);});
    await page.evaluate(()=>toolSaveNote(null,true));
    // Compatibility: a note with only Markdown lazily upgrades after opening.
    const legacy=(await api('/api/notes',{title:'旧笔记',session:'legacy-fixture',content_md:'# 旧笔记\n\n旧正文',content_html:'<h1>WRONG HTML</h1>'})).data;
    const legacyLoad=await page.evaluate(uid=>toolLoadNote(uid),legacy.note_uid);
    await page.evaluate(()=>toolSaveNote(null,true));
    const upgraded=(await api('/api/notes/get',{note_uid:legacy.note_uid})).data.note;
    check('legacy Markdown imports once and upgrades on save',()=>{assert.match(legacyLoad,/已加载/);assert.match(upgraded.content_json,/旧正文/);assert.ok(!upgraded.content_json.includes('WRONG HTML'));});
    // Out-of-order note loads: only the latest intent can win.
    const b=(await api('/api/notes',{title:'B',session:'s-b',content_md:'# B\n\nB BODY'})).data;
    let releaseLoad,loadStarted;const loadGate=new Promise(r=>releaseLoad=r),loadSeen=new Promise(r=>loadStarted=r);
    const hold=async route=>{const body=route.request().postDataJSON();if(body.note_uid===rich.uid){loadStarted();await loadGate;}await route.continue();};
    await page.route('**/api/notes/get',hold);
    await page.evaluate(uid=>{window.oldLoad=toolLoadNote(uid);},rich.uid);await loadSeen;
    await page.evaluate(uid=>toolLoadNote(uid),b.note_uid);releaseLoad();
    const oldResult=await page.evaluate(()=>oldLoad);await page.unroute('**/api/notes/get',hold);
    check('out-of-order navigation cannot replace the latest selected note',()=>{assert.match(oldResult,/已取消/);});
    assert.equal(await page.evaluate(()=>state.noteUid),b.note_uid);
    await page.evaluate(()=>sessionPointerChain);
    const pointerBefore=(await api('/api/session')).data;
    await api('/api/session',{action:'new',activate:false});
    check('planning a new session does not activate a different workspace',()=>{});
    assert.deepEqual((await api('/api/session')).data,pointerBefore);
    let releaseNew,newStarted;const newGate=new Promise(r=>releaseNew=r),newSeen=new Promise(r=>newStarted=r);
    const holdNew=async route=>{if(route.request().method()==='POST'&&route.request().postDataJSON().action==='new'){newStarted();await newGate;}await route.continue();};
    await page.route('**/api/session',holdNew);
    await page.evaluate(()=>{window.staleNew=toolNewNote('不应创建',{new_role:true});});await newSeen;
    await page.evaluate(()=>{const ed=__alongsideBN._editor;ed.updateBlock(ed.document[1],{content:'continued writing'});});
    releaseNew();const canceled=await page.evaluate(()=>staleNew);
    await page.unroute('**/api/session',holdNew);await page.evaluate(()=>sessionPointerChain);
    check('editing during session allocation cancels navigation without changing server pointer',()=>{assert.match(canceled,/已取消/);});
    assert.equal(await page.evaluate(()=>state.noteUid),b.note_uid);
    assert.equal((await api('/api/session')).data.note_uid,b.note_uid);
    // Delayed second hydration response is scoped, not just its first request.
    const isolation=await page.evaluate(async()=>{
      state.agentReadSeq=0;
      const original=apiFetch;let release,started;
      const gate=new Promise(r=>release=r),seen=new Promise(r=>started=r);
      apiFetch=async(url,...args)=>{
        if(String(url).includes('/api/note-revisions?')&&String(url).includes('since_seq=')){
          started();await gate;
          return new Response(JSON.stringify({revisions:[{seq:999,origin:'user',blocks_json:JSON.stringify({'改':[{id:'STALE-A',type:'paragraph'}]})}]}),{status:200});
        }return original(url,...args);
      };
      const pending=refreshRevisionSeq();await seen;
      await commitWorkspace({session:'s-isolated',note_uid:createNoteUid()},'<h1>隔离笔记</h1><p>新正文</p>');
      release();await pending;apiFetch=original;
      return {events:state.unreadBlockEvents,seq:state.revisionSeq};
    });
    check('revision hydration second await cannot leak events into a new workspace',()=>{assert.ok(!JSON.stringify(isolation.events).includes('STALE-A'));assert.equal(isolation.seq,0);});
    const conflictBase=await page.evaluate(async()=>{
      await toolSaveNote(null,true);const doc=workspaceDocument();
      /* 冲突检测比较 Markdown：只改 props（textAlignment）不会改变 md，
         不会再被判定为「本地草稿与库不同」。这里真改正文，且只写 localStorage 不同步库。 */
      const ed=__alongsideBN._editor;ed.updateBlock(ed.document[1],{content:'仅本地草稿的正文改动'});
      await new Promise(r=>setTimeout(r,30));persistCurrentWorkspace();clearTimeout(dbSaveTimer);
      window.removeEventListener('beforeunload',flushBeforeUnload);return doc;
    });
    /* 让库侧也变化（外部写入不同正文），才能构成「本地草稿 vs 库版本」的真实冲突；
       只改本地时启动逻辑会静默采用本地草稿（localDirty && !serverDirty）。 */
    /* 结构化笔记保存必须带 content_json（CAS 保护）；冲突检测只比较 Markdown，
       所以沿用原 content_json、只换 content_md 就能模拟「另一端改了库」。 */
    const dbSide=(await api('/api/notes/get',{note_uid:await page.evaluate(()=>state.noteUid)})).data;
    const dbWrite=dbSide?.note?await api('/api/notes',{note_uid:dbSide.note.note_uid,title:dbSide.note.title,content_md:'# 数据库侧改动\n\n来自另一端的写入',content_json:dbSide.note.content_json,expected_version:dbSide.note.version}):null;
    assert.equal(dbWrite?.status,200,'fixture: external db write must succeed, got '+JSON.stringify(dbWrite?.data).slice(0,160));
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    await page.getByRole('button',{name:'用数据库版本',exact:true}).waitFor();
    const conflicting=await page.evaluate(async()=>({blocked:await toolSaveNote(null,true),beacon:flushBeforeUnload(),phase:saveStatus.phase}));
    check('two-sided Markdown startup changes require explicit choice and block all automatic writes',()=>{assert.match(conflicting.blocked,/保存冲突/);assert.equal(conflicting.beacon,false);assert.equal(conflicting.phase,'conflict');});
    await page.getByRole('button',{name:'用数据库版本',exact:true}).click();
    await page.waitForFunction(()=>!state.workspaceConflict && saveStatus.phase==='synced');
    assert.deepEqual(await page.evaluate(()=>workspaceDocument()),conflictBase);
    /* Same Markdown, genuinely different structured props: exercise both choices. */
    for(const choice of ['用数据库版本','保留本地草稿']){
      const jsonOnly=await page.evaluate(async()=>{
        await setEditorHTML('<h1>JSON-only 格式冲突</h1><p>正文保持不变</p>');
        await toolSaveNote(null,true);
        const before=workspaceDocument(),md=__alongsidePM.docToMarkdown();
        const ed=__alongsideBN._editor;
        ed.updateBlock(ed.document[1],{props:{textAlignment:'right'}});
        await new Promise(r=>setTimeout(r,30));
        persistCurrentWorkspace();clearTimeout(dbSaveTimer);
        window.removeEventListener('beforeunload',flushBeforeUnload);
        return {before,after:workspaceDocument(),md,afterMd:__alongsidePM.docToMarkdown(),uid:state.noteUid};
      });
      assert.equal(jsonOnly.afterMd,jsonOnly.md,'fixture must change JSON only, not Markdown');
      assert.notDeepEqual(jsonOnly.after,jsonOnly.before,'fixture must change structured props');
      const beforeReload=(await api('/api/notes/get',{note_uid:jsonOnly.uid})).data.note;
      await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
      await page.getByRole('button',{name:choice,exact:true}).waitFor({timeout:5000});
      const blocked=await page.evaluate(async()=>({save:await toolSaveNote(null,true),beacon:flushBeforeUnload(),phase:saveStatus.phase,doc:workspaceDocument()}));
      const stillStored=(await api('/api/notes/get',{note_uid:jsonOnly.uid})).data.note;
      check('JSON-only conflict blocks writes before explicit choice: '+choice,()=>{
        assert.match(blocked.save,/保存冲突/);assert.equal(blocked.beacon,false);assert.equal(blocked.phase,'conflict');
        assert.deepEqual(blocked.doc,jsonOnly.after);assert.equal(stillStored.version,beforeReload.version);
        assert.deepEqual(stillStored.content_json,beforeReload.content_json);
      });
      await page.getByRole('button',{name:choice,exact:true}).click();
      if(choice==='保留本地草稿')await page.evaluate(()=>toolSaveNote(null,true));
      await page.waitForFunction(()=>!state.workspaceConflict&&saveStatus.phase==='synced');
      const expected=choice==='用数据库版本'?jsonOnly.before:jsonOnly.after;
      assert.deepEqual(await page.evaluate(()=>workspaceDocument()),expected);
      const saved=(await api('/api/notes/get',{note_uid:jsonOnly.uid})).data.note;
      assert.deepEqual(typeof saved.content_json==='string'?JSON.parse(saved.content_json):saved.content_json,expected);
      await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
      const restored=await page.evaluate(()=>workspaceDocument());
      check('JSON-only explicit choice survives reload: '+choice,()=>assert.deepEqual(restored,expected));
    }
    const invalidDoc={schema:1,format:'alongside-blocknote',blocks:[{id:'bad',type:'paragraph',props:{unknown:'must not disappear'},content:[],children:[]}]};
    const broken=(await api('/api/notes',{title:'不兼容文档',session:'invalid-doc',content_md:'# 不兼容文档',content_json:invalidDoc})).data;
    const rejected=await page.evaluate(async uid=>{const before=workspaceDocument(),oldUid=state.noteUid;const result=await toolLoadNote(uid);return {before,after:workspaceDocument(),oldUid,uid:state.noteUid,result};},broken.note_uid);
    check('schema-incompatible JSON is rejected before unmounting the current document',()=>{assert.deepEqual(rejected.after,rejected.before);assert.equal(rejected.uid,rejected.oldUid);assert.match(rejected.result,/加载失败/);});
    const failScreenshot=route=>route.fulfill({status:503,contentType:'application/json',body:'{}'});
    await page.route('**/api/notes',failScreenshot);await page.evaluate(()=>toolSaveNote(null,true));
    await page.screenshot({path:path.join(tmp,'save-desktop.png')});
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:path.join(tmp,'save-mobile.png')});
    await page.evaluate(()=>applyTheme('night'));
    await page.screenshot({path:path.join(tmp,'save-mobile-night.png')});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    console.log('PASS: persistence, identity and sync regressions; evidence: '+tmp);
  }finally{await browser?.close();await bridge.stop();fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
}},

/* ═══ model-config ════════════════════════════════════════════════ */
"model-config": { origin: "regression-model-config.js", run: (require, __dirname, __filename) => {
'use strict';
// Real Chrome, isolated SQLite, synthetic credentials, no model requests.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process'),net=require('node:net');
const assert=require('node:assert/strict'),{chromium}=require('playwright'),tb=require('./_tb');
const {DatabaseSync}=require('node:sqlite');
(async()=>{
  let bridge, base, port, token, child, browser;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-model-config-' });

  const api=(method='GET',body,auth=token)=>fetch(base+'/api/model-config',{method,headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const start=async()=>{
    token='model-config-owner-fixture';
    bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore' });
    base=bridge.base; child=bridge.child; port=bridge.port;
    for(let i=0;i<100;i++){if(await api().then(r=>r.ok).catch(()=>false))return;await new Promise(r=>setTimeout(r,50));}throw Error('bridge startup failed');
  };
  const stop=()=>new Promise(resolve=>{child.once('exit',resolve);child.kill();});
  const legacy={provider:'openai',base:'https://model.invalid/v1',key:'synthetic-main-key',model:'main-fixture',reasoning_effort:'high',tavilyKey:'synthetic-tavily-key',anysearchKey:'synthetic-anysearch-key',compression:{enabled:true,provider:'openai',base:'https://summary.invalid/v1',key:'synthetic-summary-key',model:'summary-fixture',reasoning_effort:'low'}};
  try{
    await start();
    if(process.platform!=='win32')for(const file of ['alongside.db','alongside.db-wal','alongside.db-shm'])assert.equal(fs.statSync(path.join(tmp,file)).mode&0o777,0o600);
    assert.equal((await api('GET',undefined,'wrong')).status,401);
    assert.equal((await api('POST',{config:[],expected_version:0})).status,400);
    browser=await harness.launchBrowser();
    const errors=[];
    async function pageFor(auth,seed,viewport){
      const context=await browser.newContext(viewport?{viewport}:{});const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
      await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
      await page.route('**/api/guide',async r=>{const response=await r.fetch();await r.fulfill({response,json:{...await response.json(),welcomed:1}});});
      await page.goto(base,{waitUntil:'domcontentloaded'});
      await page.evaluate(async ({auth,seed})=>{localStorage.clear();localStorage.setItem('alongside.mode','quiet');if(auth)localStorage.setItem('alongside_bridge_token',auth);if(seed){localStorage.setItem('alongside.cfg',JSON.stringify(seed));localStorage.setItem('alongside.theme','sepia');localStorage.setItem('alongside.fontsize','15.5');}},{auth,seed});
      await page.reload({waitUntil:'domcontentloaded'});
      return page;
    }
    const ready=p=>p.waitForFunction(()=>window.__alongsideBN?.ready());
    const form=async p=>{await ready(p);await p.locator('#settingsBtn').click();await p.locator('[data-settings-view="model"]').click();await p.locator('#cfgProvider').waitFor({state:'visible'});await p.locator('#cfgProvider').waitFor({state:'visible'});};
    const page=await pageFor(token,legacy);await form(page);
    assert.equal(await page.locator('#cfgModel').inputValue(),legacy.model);
    assert.equal(await page.locator('body').getAttribute('data-theme'),'sepia');
    assert.equal(await page.evaluate(()=>localStorage.getItem('alongside.theme')),null);
    const migrated=(await (await api()).json()).config;
    assert.equal(migrated.key,'');assert.equal(migrated.key_set,true);
    assert.equal(migrated.tavilyKey,'');assert.equal(migrated.tavilyKey_set,true);
    assert.equal(migrated.anysearchKey,'');assert.equal(migrated.anysearchKey_set,true);
    assert.equal(migrated.compression.key,'');assert.equal(migrated.compression.key_set,true);
    assert.equal(await page.evaluate(()=>localStorage.getItem('alongside.cfg')),null);
    console.log('PASS legacy config migrated once, including compression credentials');
    await page.locator('#cfgModel').fill('saved-model');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    await page.waitForFunction(()=>document.querySelector('#settingsHome').classList.contains('open'));
    const saved=await (await api()).json();assert.equal(saved.config.model,'saved-model');
    const db=new DatabaseSync(path.join(tmp,'alongside.db'));assert.equal(JSON.parse(db.prepare('SELECT config FROM model_configs WHERE user=?').get('owner').config).model,'saved-model');db.close();
    assert.equal((await api('POST',{config:{model:'stale'},expected_version:1})).status,409);
    await page.evaluate(()=>localStorage.clear());await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('#tokInput').fill(token);await page.locator('#tokSave').click();await page.waitForFunction(()=>!document.querySelector('#tokModal'));await form(page);
    assert.equal(await page.locator('#cfgModel').inputValue(),'saved-model');assert.equal(await page.locator('#cfgKey').inputValue(),'');assert.equal(await page.locator('#cfgSummaryKey').inputValue(),'');
    assert.match(await page.locator('#cfgKey').getAttribute('placeholder'),/已保存/);assert.match(await page.locator('#cfgSummaryKey').getAttribute('placeholder'),/已保存/);
    assert.equal(await page.locator('#cfgTavilyKey').inputValue(),'');
    assert.match(await page.locator('#cfgTavilyKey').getAttribute('placeholder'),/已保存/);
    await page.locator('#cfgTavilyKey').fill('updated-tavily-key');await page.locator('#cfgSaveSearch').click();await page.waitForFunction(()=>!document.querySelector('#cfgSaveSearch').disabled);const updatedSearch=(await(await api()).json()).config;assert.equal(updatedSearch.tavilyKey,'');assert.equal(updatedSearch.tavilyKey_set,true);
    await page.locator('#cfgCheckEnvironment').click();await page.waitForFunction(()=>!document.querySelector('#cfgCheckEnvironment').disabled);assert.match(await page.locator('#cfgEnvironmentStatus').innerText(),/Tavily/);
    console.log('PASS clear browser storage restores model and both search keys; independent search key save and environment check');
    await page.route('**/api/model-config',r=>r.request().method()==='POST'?r.fulfill({status:503,json:{error:'unavailable'}}):r.continue());
    await page.locator('#cfgModel').fill('failed-draft');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    assert.equal(await page.locator('#cfgModel').inputValue(),'failed-draft');assert.equal(await page.locator('#settingsModel').evaluate(e=>e.classList.contains('open')),true);assert.equal((await (await api()).json()).config.model,'saved-model');
    await page.unroute('**/api/model-config');
    assert.equal((await api('GET',undefined,'not-a-valid-token')).status,401,'错误令牌读不到模型配置');
    console.log('PASS failed saves retain drafts; wrong token rejected');
    const prefs=(body,auth=token)=>fetch(base+'/api/preferences',{method:body?'POST':'GET',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
    const waitPref=async(key,value,auth=token)=>{for(let i=0;i<100;i++){const data=await(await prefs(undefined,auth)).json();if(JSON.stringify(data.preferences[key])===JSON.stringify(value))return;await new Promise(r=>setTimeout(r,30));}throw Error('preference not saved: '+key);};
    assert.equal((await prefs(undefined,'wrong')).status,401);
    for(const patch of [{theme:'invalid'},{fontsize:999},{focus:'yes'},{unknown:true},{bubblePos:{x:'oops'}}])assert.equal((await prefs({patch})).status,400);
    // Settings are changed through the normal UI, without test instrumentation.
    await page.locator('#settingsBtn').click();await page.locator('#settingsBtn').click();
    await page.locator('[data-settings-view="theme"]').click();
    await page.locator('[data-theme-set="night"]').click();await waitPref('theme','night');
    await page.locator('#settingsBtn').click();
    await page.locator('#fontPlus').click();await page.locator('#fontPlus').click();await waitPref('fontsize',16.5);
    await page.locator('.document-actions > summary').click();   /* 专注开关收在「笔记与写作」菜单里 */
    await page.locator('#focusBtn').click();await waitPref('focus',true);
    await page.locator('#settingsBtn').click();await page.locator('#reviewToggle').click();await waitPref('review',false);
    await page.locator('#settingsBtn').click();await tb.openMaterials(page);await waitPref('materialsOpen',true);
    /* 双栏里资料栏宽度来自分栏：用中缝的键盘入口，宽度偏好不再单独落库。 */
    const panelBefore=await page.locator('#materialsPanel').evaluate(e=>e.offsetWidth);
    await page.locator('#workspaceDivider').press('ArrowRight');
    assert.ok((await page.locator('#materialsPanel').evaluate(e=>e.offsetWidth))<panelBefore,'中缝调宽应同时收窄资料栏');
    await prefs({patch:{epubMode:'text',bubblePos:{x:90,y:140,w:350,h:410,collapsed:true}}});
    const ownerPrefs=(await(await prefs()).json()).preferences;
    await prefs({patch:{bubblePos:{...ownerPrefs.bubblePos,collapsed:false}}});
    const mobilePrefs=await pageFor(token,undefined,{width:390,height:844});await ready(mobilePrefs);
    assert.equal(await mobilePrefs.locator('#materialsPanel').isVisible(),true);
    assert.equal(await mobilePrefs.locator('#bubble').isVisible(),false);
    assert.equal((await(await prefs()).json()).preferences.bubblePos.collapsed,false,'responsive restoration must not rewrite the account preference');
    await mobilePrefs.context().close();await prefs({patch:{bubblePos:ownerPrefs.bubblePos}});

    const prefKeys=['alongside.theme','alongside.fontsize','alongside.focus','alongside.review','alongside.materials.open','alongside.materials.width','alongside.epub.mode','alongside.bubblePos'];
    assert.deepEqual(await page.evaluate(keys=>keys.map(k=>localStorage.getItem(k)),prefKeys),prefKeys.map(()=>null));
    await page.evaluate(()=>localStorage.clear());await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('#tokInput').fill(token);await page.locator('#tokSave').click();await page.waitForFunction(()=>!document.querySelector('#tokModal'));await ready(page);
    assert.equal(await page.locator('body').getAttribute('data-theme'),'night');assert.equal(await page.locator('#fontVal').textContent(),'16.5');assert.equal(await page.locator('#focusBtn').evaluate(e=>e.classList.contains('on')),true);
    assert.equal(await page.locator('#materialsPanel').isVisible(),true);assert.equal(await page.locator('#orb').isVisible(),false,'双栏里对话常驻右栏，浮动球隐藏');
    await page.locator('#settingsBtn').click();assert.equal(await page.locator('#reviewToggle').getAttribute('aria-pressed'),'false');
    await page.locator('[data-settings-view="theme"]').click();
    await page.route('**/api/preferences',r=>r.request().method()==='POST'?r.fulfill({status:503,json:{error:'unavailable'}}):r.continue());
    await page.locator('[data-theme-set="paper"]').click();await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('偏好保存失败'));
    assert.equal(await page.locator('body').getAttribute('data-theme'),'night');assert.equal((await(await prefs()).json()).preferences.theme,'night');await page.unroute('**/api/preferences');
    console.log('PASS account preferences saved by UI; cleared storage login restores appearance/layout; failed save rolls back');
    await prefs({patch:{theme:'sepia'},initialize:true});assert.equal((await(await prefs()).json()).preferences.theme,'night');
    await Promise.all([prefs({patch:{theme:'night'}}),prefs({patch:{fontsize:16.5}})]);assert.equal((await(await prefs()).json()).preferences.fontsize,16.5);
    console.log('PASS preference migration and independent field updates preserve existing settings');
    await stop();await start();
    const restarted=(await (await api()).json()).config;assert.equal(restarted.key,'');assert.equal(restarted.key_set,true);assert.equal(restarted.anysearchKey,'');assert.equal(restarted.anysearchKey_set,true);
    assert.deepEqual((await(await prefs()).json()).preferences,ownerPrefs);
    const fresh=await pageFor(token,{...legacy,model:'obsolete-local'});await form(fresh);assert.equal(await fresh.locator('#cfgModel').inputValue(),'saved-model');
    assert.equal(await fresh.locator('body').getAttribute('data-theme'),'night');
    assert.equal(await fresh.evaluate(()=>localStorage.getItem('alongside.cfg')),null);
    assert.deepEqual(errors,[]);console.log('PASS server restart and fresh browser restore DB config; obsolete local config cannot overwrite it');
  }finally{await browser?.close();if(child?.exitCode===null)await stop();fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ antigravity ═════════════════════════════════════════════════ */
"antigravity": { origin: "regression-antigravity.js", run: (require, __dirname, __filename) => {
'use strict';
const {chromium}=require('playwright'),{spawn}=require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<150;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('test condition timed out');}
(async()=>{
  /* 两阶段夹具：fixture.cjs 经 nodeArgs 预载进桥接进程（harness startBridge）。 */
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-antigravity-browser-' });
  fs.copyFileSync(path.join(__dirname,'antigravity-fixture.cjs'),path.join(tmp,'fixture.cjs'));
  const token='openai-isolated-bridge';
  const bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'], nodeArgs:['--require',path.join(tmp,'fixture.cjs')] });
  const base=bridge.base, child=bridge.child;
  let logs='',browser;child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
  const api=async(name,body,auth=token)=>{const r=await fetch(base+'/api/'+name,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const OAUTH_REDIRECT=require('../alongside-openai-oauth.js').REDIRECT;
  const inputTextOf=item=>Array.isArray(item?.content)?item.content.map(part=>part?.text||'').join(''):'';
  try{
    await until(()=>fetch(base+'/alongside-notes.html').then(r=>r.ok).catch(()=>false));
    assert.equal((await api('openai-oauth/status',undefined,'wrong')).status,401);
    assert.equal((await api('antigravity/status',undefined,'wrong')).status,401,'legacy alias remains protected');
    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    await page.goto(base+'/alongside-notes.html',{waitUntil:'commit'});await tb.waitSettled(page);
    const settings=async()=>{await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});};
    await settings();await page.locator('#cfgBase').fill('https://api.example.test/v1');await page.locator('#cfgKey').fill('old-api-key');await page.locator('#cfgModel').fill('old-model');
    await page.locator('#cfgProvider').selectOption('openai-oauth');await page.locator('#agLogin').click();
    await page.waitForFunction(()=>document.querySelector('#agAuthLink').hasAttribute('href'));
    const link=new URL(await page.locator('#agAuthLink').getAttribute('href'));
    assert.equal(link.origin+link.pathname,'https://auth.openai.com/api/accounts/authorize');
    assert.equal(link.searchParams.get('client_id'),'dynamic_agent_client');
    assert.equal(link.searchParams.get('code_challenge_method'),'S256');
    assert.equal(link.searchParams.get('redirect_uri'),OAUTH_REDIRECT);
    assert.match(link.searchParams.get('scope')||'',/chatgpt\.tokens\.use\.direct/);
    /* 单用户改造后 /api/users 已移除（成员管理接口不存在），『另一个成员的 OAuth
       回调被拒』不再可达；对应契约改为『非 owner 令牌一律 401』。 */
    const callback=OAUTH_REDIRECT+'?state='+link.searchParams.get('state')+'&code=fixture-code&client_id=dynamic_agent_client';
    assert.equal((await api('openai-oauth/complete',{callback},'not-the-owner-token')).status,401,
      'OpenAI OAuth callback must reject a non-owner token');
    await page.locator('#agCallback').fill(callback);await page.locator('#agComplete').click();
    await page.waitForFunction(()=>document.querySelector('#agModel').options.length===2);
    assert.ok((await page.locator('#agStatus').innerText()).includes('已连接 ChatGPT'));
    assert.equal(await page.locator('#agCallback').inputValue(),'');
    await page.locator('#agModel').selectOption('gpt-5.5');assert.equal(await page.locator('#cfgThinking').inputValue(),'');
    await page.locator('#cfgThinking').selectOption('high');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    const config=await page.evaluate(()=>cfg());assert.equal(config.provider,'openai-oauth');assert.equal(config.openaiModel,'old-model');assert.equal(config.key,'');assert.equal(config.key_set,true);
    await page.evaluate(()=>{
      const original=document.createElement;
      /* 2026-10-08 锁定语义：beginGenerating 的 isEditable 切换会让 PM 内部 renderHTML
         先消耗一次 createElement（重绘可编辑属性）——wrapper 需跳过编辑器域调用，
         只对 host 层（聊天/工具栏）的 DOM 创建抛错，保持「beautify UI 失败」的测试意图。 */
      document.createElement=function(...args){
        const stack=new Error().stack;
        if(/alongside-pm\.js|BlockNote|ProseMirror/.test(stack))return original.apply(this,args);
        document.createElement=original;
        throw new Error('fixture beautify UI failure');
      };
      document.querySelector('#beautifyBtn').click();
    });
    await page.waitForFunction(()=>!state.generating&&!bSend.disabled&&state.activeTurn===null&&state.activeRequest===null);
    assert.equal(await page.locator('#bSend').getAttribute('aria-label'),'发送','beautify exception always releases generation state');
    // 设置面板保存后按设计保持打开（见 regression-protection.js 的同款处理）；它是右上角同宽的 z-index 更高面板，
    // 会几何覆盖聊天气泡输入区，必须显式关闭后才能点到 #bInput。
    await page.locator('#settingsBtn').click();
    await page.locator('#bInput').click();
    const idle=()=>page.waitForFunction(()=>!state.generating&&!bSend.disabled);
    const ask=async text=>{await page.locator('#bInput').fill(text);await page.locator('#bSend').click();};
    await ask('读取笔记并回复');await idle();
    assert.ok((await page.locator('#bThread').innerText()).includes('ChatGPT 工具续接成功'));
    const reasoningText = await page.locator('#bThread .b-msg.ai').last().evaluate(e => e._reasoning || '');
    assert.ok(reasoningText.includes('OpenAI 返回的续轮思考摘要'));
    const hist=await page.evaluate(()=>fetchHistory());assert.ok(!JSON.stringify(hist).includes('fixture-thought-signature'));
    assert.ok(!JSON.stringify(hist).includes('思考摘要'));
    const nativeRequests=fs.readFileSync(path.join(tmp,'fixture-requests.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(nativeRequests.length>=2);
    assert.ok(nativeRequests.every(r=>r.store===false&&r.stream===true&&Array.isArray(r.input)));
    assert.ok(nativeRequests.every(r=>r.reasoning?.effort==='high'));
    assert.ok(nativeRequests.every(r=>!('temperature' in r)&&!('max_output_tokens' in r)));
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.equal(await page.evaluate(()=>cfg().provider),'openai-oauth');
    assert.equal(await page.evaluate(()=>cfg().reasoning_effort),'high');
    await ask('再次回复');await idle();assert.ok((await page.locator('#bThread .b-msg.ai').last().innerText()).includes('ChatGPT 工具续接成功'));
    await ask('quota-test');await idle();assert.ok((await page.locator('#bThread').innerText()).includes('额度不足'));assert.equal(await page.locator('#tokModal').count(),0);
    await ask('truncated-test');await idle();assert.ok((await page.locator('#bThread').innerText()).includes('提前结束'));
    await ask('safety-test');await idle();assert.ok((await page.locator('#bThread').innerText()).includes('隔离'));
    await ask('继续普通讨论');await idle();assert.ok((await page.locator('#bThread .b-msg.ai').last().innerText()).includes('ChatGPT 工具续接成功'));
    const afterSafety=JSON.parse(fs.readFileSync(path.join(tmp,'fixture-requests.jsonl'),'utf8').trim().split('\n').at(-1));assert.ok(!JSON.stringify(afterSafety.input).includes('safety-test'));
    await ask('stop-test');await page.waitForFunction(()=>document.querySelector('#bThread').textContent.includes('等待停止测试'));
    await page.locator('#bSend').click();await idle();await until(()=>fs.existsSync(path.join(tmp,'fixture-aborted')));
    // Actual image bridge, OAuth adapter, filesystem and editor; no CLI involved.
    assert.equal((await api('image',{prompt:'x'},'not-the-owner-token')).status,401,'image endpoint rejects non-owner token');
    assert.equal((await api('image',{prompt:'x',aspect_ratio:'bad'})).status,400);
    assert.equal((await api('image',{prompt:'quota-test'})).status,429);
    await page.evaluate(async()=>{await setEditorHTML('<h1>图片测试</h1><p>图片锚点</p>','image fixture');await toolSaveNote(null,true);});
    const callImage=prompt=>page.evaluate(async prompt=>executeToolCall({id:'image-call',function:{name:'insert_image',arguments:JSON.stringify({anchor_text:'图片锚点',prompt,aspect_ratio:'16:9'})}}),prompt);
    const imagePrompt='生成一张插画：暖白色背景，低饱和色彩，细腻的光影和安静的阅读氛围。此段仅作为生图输入，不应出现在笔记正文或图片说明中。';
    const result=await callImage(imagePrompt);assert.equal(result.ok,true);
    const imageUrl=await page.evaluate(()=>window.__alongsideBN.getDocument().find(b=>b.type==='image').props.url);
    assert.match(imageUrl,/^\/images\/img-.*\.png$/);assert.equal((await fetch(base+imageUrl)).status,401);
    await page.waitForFunction(()=>[...document.querySelectorAll('#pmHost img')].some(i=>i.complete&&i.naturalWidth>0));
    const assertNoPrompt=async()=>{
      const image=await page.evaluate(url=>window.__alongsideBN.getDocument().find(b=>b.type==='image'&&b.props.url===url),imageUrl);
      assert.equal(image.props.caption,'');
      assert.ok(!(await page.locator('#pmHost').innerText()).includes(imagePrompt));
      assert.ok(!(await page.evaluate(()=>noteToMarkdown())).includes(imagePrompt));
      assert.ok(!(await page.evaluate(()=>buildPrettyExportHTML().html)).includes(imagePrompt));
    };
    await assertNoPrompt();
    await page.screenshot({path:path.join(tmp,'image-without-prompt.png'),fullPage:true});
    await page.evaluate(()=>toolSaveNote(null,true));await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    assert.ok(await page.evaluate(url=>window.__alongsideBN.getDocument().some(b=>b.type==='image'&&b.props.url===url),imageUrl));
    await assertNoPrompt();
    // Captions deliberately added by the writer still survive saving/reloading.
    await page.evaluate(url=>{
      const editor=window.__alongsideBN._editor;
      editor.updateBlock(editor.document.find(b=>b.type==='image'&&b.props.url===url),{props:{caption:'读者自己填写的简短图注'}});
    },imageUrl);
    await page.evaluate(()=>toolSaveNote(null,true));await page.reload({waitUntil:'commit'});await tb.waitSettled(page);
    assert.equal(await page.evaluate(url=>window.__alongsideBN.getDocument().find(b=>b.type==='image'&&b.props.url===url).props.caption,imageUrl),'读者自己填写的简短图注');
    const countImages=()=>page.evaluate(()=>window.__alongsideBN.getDocument().filter(b=>b.type==='image').length);
    const beforeCount=await countImages();
    await page.evaluate(()=>{beginGenerating();window.pendingImage=TOOL_REGISTRY.insert_image.run({anchor_text:'图片锚点',prompt:'image-wait-stop'});});
    await until(()=>fs.readFileSync(path.join(tmp,'fixture-requests.jsonl'),'utf8').includes('image-wait-stop'));
    await page.locator('#bSend').click();const stopped=await page.evaluate(async()=>{const r=await pendingImage;finishGenerating();return r;});
    assert.equal(stopped.ok,false);assert.equal(await countImages(),beforeCount);await until(()=>fs.existsSync(path.join(tmp,'fixture-image-aborted')));
    await page.evaluate(()=>{window.lateImage=TOOL_REGISTRY.insert_image.run({anchor_text:'图片锚点',prompt:'image-wait-switch'});});
    await until(()=>fs.readFileSync(path.join(tmp,'fixture-requests.jsonl'),'utf8').includes('image-wait-switch'));
    await page.evaluate(()=>state.workspaceGeneration++);
    const stale=await page.evaluate(()=>lateImage);assert.equal(stale.ok,false);assert.ok(stale.error.includes('工作区已切换'));assert.equal(await countImages(),beforeCount);
    const allBodies=fs.readFileSync(path.join(tmp,'fixture-requests.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    const imageBodies=allBodies.filter(r=>r.tools?.some(t=>t.type==='image_generation'));
    assert.ok(imageBodies.length>=3);
    /* Also exercise the default 1:1 path here; the 16:9 insert_image path is asserted separately. */
    assert.ok(imageBodies.every(r=>r.tools[0].model==='chatgpt-image-latest'&&['1024x1024','1536x1024'].includes(r.tools[0].size)));
    assert.ok(imageBodies.some(r=>r.input.some(item=>inputTextOf(item)===imagePrompt)),'full prompt still reaches the Responses image tool');
    console.log('PASS: image prompt is model input only, absent from captions/exports/reload; writer captions remain supported');
    console.log('PASS: ChatGPT image_generation, exact tool/ratio, OAuth isolation, disk-backed insertion/reload, stop and stale-workspace fence');
    const compatibleRequests=[];
    await page.route('**/api/chat/completions*',async route=>{
      compatibleRequests.push(JSON.parse(route.request().postData()));
      await route.fulfill({status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify({choices:[{message:{content:'effort fixture'},finish_reason:'stop'}]})});
    });
    await page.evaluate(async()=>{
      const original=cfg();
      try{for(const reasoning_effort of ['', 'low','medium','high']){
        await saveModelConfig({...original,provider:'openai',model:'old-model',reasoning_effort});
        await callRealAPI('思考参数测试',null,null,{noTools:true});
      }}finally{await saveModelConfig(original);}
    });
    assert.equal(compatibleRequests.length,4);assert.ok(!('reasoning_effort' in compatibleRequests[0]));
    assert.deepEqual(compatibleRequests.slice(1).map(r=>r.reasoning_effort),['low','medium','high']);
    await settings();assert.equal(await page.locator('#cfgThinking').inputValue(),'high');
    await page.locator('#cfgProvider').selectOption('openai');assert.equal(await page.locator('#cfgModel').inputValue(),'old-model');
    await page.locator('#cfgProvider').selectOption('openai-oauth');await page.waitForFunction(()=>document.querySelector('#agStatus').textContent.includes('已连接'));
    await page.screenshot({path:path.join(tmp,'chatgpt-settings-desktop.png')});
    await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'chatgpt-settings-mobile.png')});
    assert.ok(await page.locator('#agLogin').isVisible());
    await page.locator('#cfgThinking').selectOption('');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    assert.deepEqual(await page.evaluate(()=>modelThinkingParams(cfg())),{});
    await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});
    await page.waitForFunction(()=>document.querySelector('#agStatus').textContent.includes('已连接'));
    console.log('PASS: thinking effort UI persistence, Responses tool continuation, compatible request parameters and default omission');
    /* 单用户：没有「另一个成员」可查；改为断言非 owner 令牌读不到状态（401） */
    assert.equal((await api('openai-oauth/status',undefined,'not-the-owner-token')).status,401);
    for(const url of ['/.alongside-openai-oauth.json','/alongside-openai-oauth.js'])assert.equal((await fetch(base+url)).status,404);
    assert.ok(!JSON.stringify(await page.evaluate(()=>({...localStorage}))).includes('DO-NOT-LEAK'));
    assert.ok(!logs.includes('DO-NOT-LEAK'));
    await page.locator('#agLogout').click();await page.waitForFunction(()=>document.querySelector('#agStatus').textContent==='尚未连接 ChatGPT。');
    assert.equal((await api('openai-oauth/chat/completions',{model:'gpt-5.5',messages:[{role:'user',content:'hi'}]})).status,409);
    assert.equal((await api('image',{prompt:'after logout'})).status,409);
    assert.deepEqual(errors,[]);
    console.log('PASS: ChatGPT OAuth UI, account isolation, Responses tool continuation/history, quota/error/stop, provider switching, credentials boundary');
    console.log('Artifacts: '+tmp);
  }catch(err){console.error(logs);throw err;}
  finally{await browser?.close();if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ bookshelves ═════════════════════════════════════════════════ */
"bookshelves": { origin: "regression-bookshelves.js", run: (require, __dirname, __filename) => {
'use strict';
// Real isolated Chrome + SQLite. Verifies the actual bookshelf work surface.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),assert=require('node:assert/strict');
const tb=require('./_tb');
const harness=require('./_harness');
const token='bookshelf-ui-fixture';
(async()=>{
  /* 夹具/桥接/清理走 harness。 */
  const realCfg=process.env.ALONGSIDE_BOOKSHELF_REAL==='1'?tb.modelCfg():null;
  const h=await harness.create({ token, nodeArgs:tb.realBridgeArgs(realCfg), stdio:'ignore' });
  const tmp=h.dir, base=h.base, child=h.child;
  const api=async(url,body)=>{
    const r=await fetch(base+url,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,data:await r.json()};
  };
  let browser;
  try{
    for(let i=0;i<100;i++){if(await api('/api/session').then(r=>r.status===200).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await harness.launchBrowser();
    const page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    if(realCfg){
      assert.equal((await api('/api/model-config',{expected_version:0,config:{...realCfg,max_tokens:512}})).status,200);
    }else await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.goto(base,{waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await setEditorHTML('<h1>第一主题</h1><p>书架界面测试。</p>');await toolSaveNote(null,true);});
    const firstUid=await page.evaluate(()=>state.noteUid);
    const initialShelf=(await api('/api/bookshelves')).data.bookshelves[0];
    const disposable=(await api('/api/notes',{title:'待删除笔记',session:'disposable-session',content_md:'# 待删除笔记',bookshelf_uid:initialShelf.bookshelf_uid})).data;
    await page.locator('#bookshelfBtn').click();
    await page.locator('.shelf-card').first().waitFor();
    assert.equal(await page.locator('#bookshelfView').getAttribute('data-view'),'shelves');
    assert.equal(await page.locator('#bookshelfCreate').isVisible(),true);
    assert.equal(await page.locator('#bookshelfNewNote').isVisible(),false);
    assert.equal(await page.locator('#bookshelfGrid').isVisible(),false);
    await page.locator('.shelf-open-control').first().click();
    await page.locator('.book-card').filter({hasText:'第一主题'}).waitFor();
    assert.equal(await page.locator('#bookshelfView').getAttribute('data-view'),'notes');
    assert.equal(await page.locator('#bookshelfCreate').isVisible(),false);
    assert.equal(await page.locator('#bookshelfNewNote').isVisible(),true);
    assert.equal(await page.locator('.book-card').count(),2);
    assert.equal(await page.locator('#bookshelfBtn').getAttribute('title'),'书架笔记：查看 / 加载 / 删除');
    assert.equal(await page.locator('.book-card').filter({hasText:'第一主题'}).locator('.book-icon .ph-notebook').count(),1);
    assert.ok(page.url().endsWith('#bookshelf'));
    assert.equal(await page.locator('#pmHost').isVisible(),false);
    await page.locator('#bookshelfFilter').fill('不存在');
    await page.waitForFunction(()=>document.querySelector('.bookshelf-empty')?.textContent.includes('没有匹配笔记'));
    await page.locator('#bookshelfFilter').fill('第一主题');
    await page.locator('.book-card').filter({hasText:'第一主题'}).waitFor();
    assert.equal(await page.locator('.book-note-delete:enabled').count(),1);
    const beforeDeleteCount=await page.locator('.book-card').count();
    await page.locator('#bookshelfFilter').fill('待删除笔记');
    const disposableCard=page.locator('.book-card').filter({hasText:'待删除笔记'});
    await disposableCard.waitFor();
    await disposableCard.locator('.book-note-menu-summary').click();
    await disposableCard.locator('.book-note-delete').click();
    assert.equal(await disposableCard.locator('.book-note-delete').innerText(),'确认删除');
    await disposableCard.locator('.book-note-delete').click();
    await page.waitForFunction(()=>document.querySelector('.bookshelf-empty')?.textContent.includes('没有匹配笔记'));
    assert.equal((await api('/api/notes/get',{note_uid:disposable.note_uid})).status,404);
    await page.locator('#bookshelfFilter').fill('');
    await page.locator('.book-card').filter({hasText:'第一主题'}).waitFor();
    assert.equal(await page.locator('.book-card').count(),beforeDeleteCount);
    await page.screenshot({path:path.join(tmp,'bookshelf-desktop.png'),fullPage:true});

    // Current-card close keeps the editor identity untouched.
    await page.locator('.book-open-control').filter({hasText:'第一主题'}).click();
    await page.waitForFunction(()=>document.querySelector('#bookshelfView').hidden);
    assert.equal(await page.evaluate(()=>state.noteUid),firstUid);
    assert.equal(await page.locator('#pmHost').isVisible(),true);

    // A shelf note joins the same role and returns to the normal pages workspace.
    await page.locator('#bookshelfBtn').click();
    await page.locator('.shelf-open-control').first().click();
    await page.locator('#bookshelfNewNote').click();
    await page.locator('.ask-input-field').fill('第二主题');
    await page.locator('.ask-confirm-yes').click();
    await page.waitForFunction(()=>document.querySelector('#bookshelfView').hidden&&!state.switchingWorkspace);
    const secondUid=await page.evaluate(()=>state.noteUid);
    assert.notEqual(secondUid,firstUid);
    const immediateShelf=await page.evaluate(()=>executeToolCall({id:'bookshelf-immediate',function:{name:'read_bookshelf',arguments:'{}'}}));
    assert.ok(immediateShelf.ok,JSON.stringify(immediateShelf));
    assert.ok(immediateShelf.notes.some(n=>n.note_uid===secondUid),'read_bookshelf must bypass its previously opened stale catalog cache');
    assert.match(await page.locator('#noteName').innerText(),/第一主题|第二主题/);
    const shelves=(await api('/api/bookshelves')).data.bookshelves;
    assert.equal(shelves.length,1);
    assert.equal(shelves[0].notes.length,2);
    assert.deepEqual(shelves[0].notes.map(n=>n.note_uid).sort(),[firstUid,secondUid].sort());
    assert.equal(await page.evaluate(()=>state.bookshelfUid),shelves[0].bookshelf_uid);

    // Observe what a chat actually receives after a note changes shelves.
    const marker='周二学陶艺，喜欢海蓝釉';
    let outgoing;
    if(!realCfg){
      await page.evaluate(()=>saveModelConfig({base:location.origin+'/model',key:'fixture',model:'fixture'}));
      await page.route('**/api/chat/completions*',async route=>{
        outgoing=route.request().postDataJSON().messages[0].content;
        await route.fulfill({contentType:'text/event-stream',body:'data: {"choices":[{"delta":{"content":"收到。"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'});
      });
      const saved=await api('/api/companion-memory',{note_uid:firstUid,content:marker,expected_version:0});
      assert.equal(saved.status,200);
    }
    const checkShelfPrompt=async expected=>{
      if(realCfg)return;
      outgoing=null;
      await page.evaluate(()=>callRealAPI('聊聊周末',null,()=>{}));
      assert.ok(outgoing);
      assert.equal(outgoing.includes(marker),expected);
      assert.equal(outgoing.includes('同一书架人格'),expected);
      assert.doesNotMatch(outgoing,/每本笔记是一段独立关系/);
      assert.match(outgoing,/其他书架的聊天不属于你的亲身经历/);
    };

    // Shelf-level identity is shared, not reset by a topic navigation.
    await api('/api/companion-profile',{note_uid:firstUid,name:'共享角色',persona:'同一书架人格',expected_version:0});
    await api('/api/messages',{session:shelves[0].session,role:'user',text:'旧书架上下文不应跟着笔记移动',turn_id:'shelf-move-context'});
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    await page.waitForFunction(()=>document.querySelector('#bThread').textContent.includes('旧书架上下文不应跟着笔记移动'));
    assert.equal(await page.evaluate(()=>state.bookshelfUid),shelves[0].bookshelf_uid);
    assert.equal((await api('/api/companion-profile?note_uid='+secondUid)).data.name,'共享角色');
    await checkShelfPrompt(true);

    // The shelf session picker previews and restores an earlier shelf thread.
    const pickerNote=(await api('/api/notes/get',{note_uid:secondUid})).data.note;
    const renewed='s-ui-picker-renewed-0001';
    assert.equal((await api('/api/session',{action:'restart',note_uid:secondUid,session:pickerNote.session,expected_version:pickerNote.version,next_session:renewed})).status,200);
    await api('/api/messages',{session:renewed,role:'user',text:'手动开的新会话',turn_id:'picker-new'});
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    await page.waitForFunction(session=>state.session===session,renewed);
    await page.locator('#bookshelfBtn').click();
    await page.locator('.shelf-open-control').first().click();
    await page.locator('#bookshelfSessionsBtn').click();
    await page.locator('.bookshelf-session').filter({hasText:'旧书架上下文不应跟着笔记移动'}).waitFor();
    assert.ok((await page.locator('.bookshelf-session').filter({hasText:'手动开的新会话'}).innerText()).includes('当前'));
    assert.equal(await page.locator('.bookshelf-session').filter({hasText:'手动开的新会话'}).locator('.bookshelf-session-delete').isDisabled(),true);
    await page.locator('.bookshelf-session').filter({hasText:'旧书架上下文不应跟着笔记移动'}).locator('.bookshelf-session-continue').click();
    await page.waitForFunction(session=>state.session===session&&document.querySelector('#bThread').textContent.includes('旧书架上下文不应跟着笔记移动'),shelves[0].session);
    assert.equal((await api('/api/bookshelves/sessions?bookshelf_uid='+shelves[0].bookshelf_uid)).data.sessions.some(s=>s.session===renewed&&!s.current),true);
    await page.locator('.bookshelf-session').filter({hasText:'旧书架上下文不应跟着笔记移动'}).waitFor();
    assert.equal(await page.locator('.bookshelf-session-continue').first().evaluate(button=>button.scrollWidth<=button.clientWidth+1),true);
    assert.equal(await page.locator('.bookshelf-session-delete').first().evaluate(button=>button.scrollWidth<=button.clientWidth+1),true);
    const renewedRow=page.locator('.bookshelf-session').filter({hasText:'手动开的新会话'});
    await renewedRow.locator('.bookshelf-session-delete').click();
    assert.equal(await renewedRow.locator('.bookshelf-session-delete').innerText(),'确认删除');
    await renewedRow.locator('.bookshelf-session-delete').click();
    await renewedRow.waitFor({state:'detached'});
    assert.equal((await api('/api/bookshelves/sessions?bookshelf_uid='+shelves[0].bookshelf_uid)).data.sessions.some(s=>s.session===renewed),false);
    assert.equal((await api('/api/bookshelves/sessions?bookshelf_uid='+shelves[0].bookshelf_uid)).data.sessions.some(s=>s.session===shelves[0].session&&s.current),true);
    await page.screenshot({path:path.join(tmp,'bookshelf-sessions.png'),fullPage:true});

    // Metadata icon editing updates the tile and database without changing note content.
    await page.locator('#bookshelfSessionsClose').click();
    const secondCard=page.locator('.book-card').filter({hasText:'第二主题'});
    if(!(await secondCard.locator('.book-note-menu').evaluate(d=>d.open)))await secondCard.locator('.book-note-menu-summary').click();
    await secondCard.locator('.book-icon-select:not(.book-move-select)').selectOption('compass');
    await page.waitForFunction(()=>document.querySelector('.book-card .ph-compass'));
    const saved=(await api('/api/notes/get',{note_uid:secondUid})).data.note;
    assert.equal(saved.icon,'compass');
    assert.equal(saved.note_title,'第二主题');
    await page.screenshot({path:path.join(tmp,'bookshelf-icons.png'),fullPage:true});

    // Organize legacy notes: move to another role, restore it, then remove the empty shelf.
    const temporary=(await api('/api/bookshelves',{title:'临时角色'})).data.bookshelf;
    await page.locator('#bookshelfBack').click();
    assert.equal(await page.locator('#bookshelfView').getAttribute('data-view'),'shelves');
    await page.locator('#bookshelfBack').click();
    await page.waitForFunction(()=>document.querySelector('#bookshelfView').hidden);
    await page.locator('#bookshelfBtn').click();
    await page.locator('.shelf-card').filter({hasText:'共享角色'}).locator('.shelf-open-control').click();
    await page.locator('.book-card').filter({hasText:'第二主题'}).waitFor();
    if(!(await secondCard.locator('.book-note-menu').evaluate(d=>d.open)))await secondCard.locator('.book-note-menu-summary').click();
    await secondCard.locator('.book-move-select').selectOption(temporary.bookshelf_uid);
    await page.getByRole('button',{name:'移动',exact:true}).click();
    await page.waitForFunction(uid=>document.querySelector('#bookshelfSelect').value===uid,temporary.bookshelf_uid);
    await page.waitForFunction(session=>state.session===session&&document.querySelector('#bThread').textContent.includes('现在使用这个书架的 agent 上下文'),temporary.session);
    assert.ok(!(await page.locator('#bThread').innerText()).includes('旧书架上下文不应跟着笔记移动'));
    assert.equal((await api('/api/session')).data.session,temporary.session);
    assert.equal((await api('/api/companion-profile?note_uid='+secondUid)).data.name,'');
    await checkShelfPrompt(false);
    const restoredCard=page.locator('.book-card').filter({hasText:'第二主题'});
    if(!(await restoredCard.locator('.book-note-menu').evaluate(d=>d.open)))await restoredCard.locator('.book-note-menu-summary').click();
    await restoredCard.locator('.book-move-select').selectOption(shelves[0].bookshelf_uid);
    await page.getByRole('button',{name:'移动',exact:true}).click();
    await page.waitForFunction(uid=>document.querySelector('#bookshelfSelect').value===uid,shelves[0].bookshelf_uid);
    await page.waitForFunction(()=>document.querySelector('#bThread').textContent.includes('旧书架上下文不应跟着笔记移动'));
    assert.equal(await page.evaluate(()=>state.session),shelves[0].session);
    assert.equal((await api('/api/companion-profile?note_uid='+secondUid)).data.name,'共享角色');
    await checkShelfPrompt(true);
    await page.locator('#bookshelfSelect').selectOption(temporary.bookshelf_uid);
    await page.locator('#bookshelfDelete').click();
    await page.getByRole('button',{name:'删除',exact:true}).click();
    await page.waitForFunction(uid=>![...document.querySelectorAll('#bookshelfSelect option')].some(o=>o.value===uid),temporary.bookshelf_uid);
    assert.equal(await page.locator('#bookshelfView').getAttribute('data-view'),'shelves');
    assert.equal((await api('/api/bookshelves')).data.bookshelves.some(s=>s.bookshelf_uid===temporary.bookshelf_uid),false);

    // Creating from another selected shelf sends the old live session, but the
    // server must normalize the first save to that shelf and the client must
    // adopt the returned identity/version before the next save.
    const crossShelf=(await api('/api/bookshelves',{title:'跨架目标角色'})).data.bookshelf;
    await page.evaluate(()=>document.dispatchEvent(new Event('alongside:bookshelf-changed')));
    await page.locator('.shelf-card').filter({hasText:'跨架目标角色'}).locator('.shelf-open-control').click();
    const createResult=await page.evaluate(uid=>toolNewNote('跨架新主题',{bookshelf_uid:uid}),crossShelf.bookshelf_uid);
    assert.match(createResult,/已创建/);
    await page.waitForFunction(uid=>state.bookshelfUid===uid&&!state.switchingWorkspace,crossShelf.bookshelf_uid);
    assert.equal(await page.evaluate(()=>state.noteVersion),1);
    assert.equal(await page.evaluate(()=>state.session),crossShelf.session);
    await page.waitForFunction(()=>document.querySelector("#bThread").textContent.includes("已切换到这个书架的陪伴上下文"));
    assert.ok(!(await page.locator("#bThread").innerText()).includes("旧书架上下文不应跟着笔记移动"),"旧书架上下文不应跟着笔记移动");
    await page.evaluate(()=>setEditorHTML('<h1>跨架新主题</h1><p>第二次保存必须使用首次创建返回的版本。</p>'));
    const secondSave=await page.evaluate(()=>toolSaveNote(null,true));
    assert.match(secondSave,/已更新/);
    assert.equal(await page.evaluate(()=>state.noteVersion),2);
    assert.equal((await api('/api/bookshelves/sessions?bookshelf_uid='+encodeURIComponent(shelves[0].bookshelf_uid))).data.sessions.some(s=>s.session===shelves[0].session&&s.message_count>0),true);
    assert.equal((await api('/api/bookshelves/sessions?bookshelf_uid='+encodeURIComponent(crossShelf.bookshelf_uid))).data.sessions.some(s=>s.session===crossShelf.session&&s.message_count===0),true);
    await page.locator('#bookshelfSelect').selectOption(shelves[0].bookshelf_uid);
    await page.locator('.book-card').filter({hasText:'第一主题'}).waitFor();

    // Switching tiles goes through the existing save/load and page identity chain.
    await page.locator('.book-open-control').filter({hasText:'第一主题'}).click();
    await page.waitForFunction(uid=>state.noteUid===uid&&!document.querySelector('#bookshelfView').hidden===false,firstUid);
    assert.equal(await page.evaluate(()=>state.noteUid),firstUid);
    assert.equal(await page.locator('#pmHost').isVisible(),true);

    // User-facing creation: cancel is inert; success opens only the new shelf's persona.
    await page.locator('#bookshelfBtn').click();
    const countBeforeCreate=(await api('/api/bookshelves')).data.bookshelves.length;
    await page.locator('#bookshelfCreate').click();
    assert.ok((await page.locator('.ask-confirm-dialog').innerText()).includes('新书架名称'));
    assert.ok(!(await page.locator('.ask-confirm-dialog').innerText()).includes('当前书架的新主题笔记标题'));
    await page.keyboard.press('Escape');
    assert.equal((await api('/api/bookshelves')).data.bookshelves.length,countBeforeCreate);
    assert.equal(await page.evaluate(()=>state.noteUid),firstUid);
    await page.locator('#bookshelfCreate').click();
    await page.locator('.ask-input-field').fill('新的独立书架');
    await page.locator('.ask-confirm-yes').click();
    await page.waitForFunction(()=>document.querySelector('#settings.open #settingsPersona.open')&&!state.switchingWorkspace);
    const newShelfUid=await page.evaluate(()=>state.bookshelfUid);
    const newNoteUid=await page.evaluate(()=>state.noteUid);
    assert.notEqual(newShelfUid,shelves[0].bookshelf_uid);
    assert.equal((await api('/api/bookshelves')).data.bookshelves.length,countBeforeCreate+1);
    assert.equal(await page.locator('#bookshelfView').isVisible(),false);
    await page.locator('#companionName').fill('新架陪伴者');
    await page.locator('#personaSave').click();
    await page.waitForFunction(()=>document.querySelector('#personaStatus').textContent.includes('已同步'));
    assert.equal((await api('/api/companion-profile?note_uid='+newNoteUid)).data.name,'新架陪伴者');
    assert.equal((await api('/api/companion-profile?note_uid='+firstUid)).data.name,'共享角色');
    await page.locator('#settingsBtn').click();
    if(realCfg){
      if(!(await page.locator('#bInput').isVisible()))await page.locator('#orb').click();
      await page.locator('#bInput').fill('只讨论，不修改笔记。请用一句话说出你的陪伴者名字。');
      await page.locator('#bSend').click();
      await page.waitForFunction(()=>!state.generating&&document.querySelector('#bThread .b-msg.ai'),null,{timeout:120000});
      const answer=await page.locator('#bThread .b-msg.ai').last().getAttribute('data-message-body');
      assert.ok(answer&&!/请求失败|返回为空/.test(answer));
      assert.ok(answer.includes('新架陪伴者'),answer);
      fs.writeFileSync(path.join(tmp,'real-companion-evidence.json'),JSON.stringify({model:realCfg.model,newShelfUid,newNoteUid,answer,originalName:(await api('/api/companion-profile?note_uid='+firstUid)).data.name},null,2));
    }
    // Restore the original shelf for the existing mobile-session checks.
    await page.locator('#bookshelfBtn').click();
    await page.locator('.shelf-card').filter({hasText:'共享角色'}).locator('.shelf-open-control').click();
    await page.locator('.book-open-control').filter({hasText:'第一主题'}).click();
    await page.waitForFunction(uid=>state.noteUid===uid&&document.querySelector('#bookshelfView').hidden,firstUid);

    await page.setViewportSize({width:390,height:844});
    await page.reload({waitUntil:'domcontentloaded'});await tb.waitSettled(page);
    await page.locator('#bookshelfBtn').click();await page.locator('.shelf-card').first().waitFor();
    await page.locator('.shelf-open-control').first().click();await page.locator('.book-card').first().waitFor();
    await page.locator('#bookshelfSessionsBtn').click();await page.locator('.bookshelf-session').first().waitFor();
    assert.equal(await page.locator('.bookshelf-session-continue').first().evaluate(button=>button.scrollWidth<=button.clientWidth+1),true);
    assert.equal(await page.locator('.bookshelf-session-delete').first().evaluate(button=>button.scrollWidth<=button.clientWidth+1),true);
    await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});
    await page.screenshot({path:path.join(tmp,'bookshelf-sessions-mobile.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('Evidence: '+tmp);
    console.log('PASS: bookshelf UI migration, note search/load/delete, tiles, icon metadata, shared role, navigation and responsive layout');
  }finally{
    await browser?.close();
    await h.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
}},
});
