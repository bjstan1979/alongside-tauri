'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {installTasks,reportDocument,publicIPv4,publicText,resolvePublicIPv4}=require('../alongside-tasks.js');
const {installReferences}=require('../alongside-references.js');
const {PNG}=require('../docs/reference-fixtures.cjs');
const final=text=>({choices:[{message:{role:'assistant',content:text},finish_reason:'stop'}]});
const calls=(...names)=>({choices:[{message:{role:'assistant',content:null,tool_calls:names.map((n,i)=>({id:'call-'+i,type:'function',function:{name:typeof n==='string'?n:n.name,arguments:JSON.stringify(n.args||{})},extra_content:{google:{thought_signature:'preserve-me'}}}))},finish_reason:'tool_calls'}]});
function fixture(t,options={}){
  const db=new DatabaseSync(':memory:'),routes=new Map();let clock=1_800_000_000_000,worker;
  db.exec(`CREATE TABLE notes(note_uid TEXT,user TEXT,title TEXT,content_md TEXT,version INTEGER);
    INSERT INTO notes VALUES('alice-note','alice','原笔记','固定正文',3),('bob-note','bob','私密','不能读取',1);
    CREATE TABLE companion_profiles(user TEXT,name TEXT,persona TEXT);
    CREATE TABLE note_agreements(user TEXT,note_uid TEXT,audience TEXT,intent TEXT,preserve TEXT,next_step TEXT);`);
  const shared={db,route:(m,p,h)=>routes.set(m+' '+p,h),readBody:async req=>JSON.stringify(req),json:(res,status,data)=>({status,data})};
  installReferences(shared);
  const boot=()=>worker=installTasks({...shared,now:()=>clock,interval:0,connected:()=>true,generate:async()=>final('# 研究成果\n\n**结论**'),...options});boot();
  t.after(()=>{worker.close();db.close();});
  const api=(method,path,body={},USER='alice')=>{const u=new URL('http://test/api/'+path);return routes.get(method+' '+u.pathname)({USER,u,req:body,res:{setHeader(){}}});};
  const create=(extra={})=>api('POST','tasks',{note_uid:'alice-note',title:'研究',instruction:'请研究',reference_ids:[],model:'gemini-test',effort:'high',web:false,...extra});
  const upload=async(image=false)=>(await api('POST','references/upload',{note_uid:'alice-note',name:image?'图.png':'书.md',kind:image?'image':'md',mime:image?'image/png':'text/markdown',data:image?PNG:Buffer.from('原文').toString('base64'),document:image?undefined:{title:'资料',chapters:[{title:'第一章',blocks:[{type:'p',text:'稳定资料'}]}]}})).data.reference.id;
  return {db,api,create,upload,get worker(){return worker;},advance:ms=>clock+=ms,restart(){worker.close();boot();}};
}
test('draft, owner-scoped queue, duplicate prevention, foreground priority and independent report',async t=>{
  const f=fixture(t),a=await f.create({due_at:null});assert.equal(a.status,200);assert.equal(a.data.run_id,null);
  assert.equal((await f.api('GET','tasks?note_uid=alice-note',{},'bob')).status,404);
  assert.equal((await f.api('POST','tasks/run',{id:a.data.id},'bob')).status,404);
  const run=await f.api('POST','tasks/run',{id:a.data.id}),rid=run.data.run_id;
  assert.equal((await f.api('POST','tasks/run',{id:a.data.id})).status,409);
  assert.equal((await f.api('POST','tasks/archive',{id:a.data.id})).status,409);
  for(const route of ['cancel','seen'])assert.equal((await f.api('POST','tasks/'+route,{id:rid},'bob')).status,404);
  assert.equal((await f.api('GET','tasks/run?id='+rid,{},'bob')).status,404);
  f.worker.foreground(1);await f.worker.tick();assert.equal(f.db.prepare('SELECT status FROM task_runs').get().status,'queued');
  f.worker.foreground(-1);await f.worker.tick();
  const r=(await f.api('GET','tasks/run?id='+rid)).data;assert.equal(r.status,'completed');assert.equal(r.snapshot.version,3);assert.ok(r.reference_id);
  assert.equal(f.db.prepare('SELECT content_md FROM notes WHERE user=?').get('alice').content_md,'固定正文');
  assert.equal(f.db.prepare('SELECT snapshot FROM task_runs').get().snapshot,null);
  const refs=(await f.api('GET','references?note_uid=alice-note')).data.references;assert.equal(refs[0].origin_task_run,rid);
  await f.api('DELETE','references',{note_uid:'alice-note',id:r.reference_id});assert.equal((await f.api('GET','references/read?id='+r.reference_id)).status,200);
  await f.api('POST','tasks/archive',{id:a.data.id});assert.equal((await f.api('POST','tasks/run',{id:a.data.id})).status,409);
  await f.api('POST','tasks/archive',{id:a.data.id,archived:false});assert.equal((await f.api('POST','tasks/run',{id:a.data.id})).status,200);
});
test('frozen note, selected-only material, real image parts, thought signatures and read-only tools',async t=>{
  let f,refs,round=0;
  f=fixture(t,{generate:async(_u,b)=>{
    assert.equal(b.model,'gemini-test');assert.equal(b.reasoning_effort,'high');assert.ok(b.tools.every(x=>!['search_web','extract_web','edit_block'].includes(x.function.name)));
    if(!round++){
      f.db.prepare('UPDATE notes SET content_md=?,version=4 WHERE user=?').run('编辑后的正文','alice');
      await f.api('DELETE','references',{note_uid:'alice-note',id:refs[0]});
      return calls('read_note',{name:'read_reference',args:{id:refs[0]}},{name:'read_reference',args:{id:refs[1]}},{name:'read_reference',args:{id:refs[2]}},'edit_block','search_web');
    }
    const out=b.messages.filter(x=>x.role==='tool');assert.equal(JSON.parse(out[0].content).content_md,'固定正文');assert.equal(JSON.parse(out[1].content).blocks[0].text,'稳定资料');assert.equal(out[2].content[1].image_url.url,'data:image/png;base64,'+PNG);
    assert.match(out[3].content,/未授权/);assert.match(out[4].content,/不允许/);assert.match(out[5].content,/不允许/);
    assert.equal(b.messages.find(x=>x.tool_calls).tool_calls[0].extra_content.google.thought_signature,'preserve-me');return final('报告');
  }});
  refs=[await f.upload(),await f.upload(true),await f.upload()];const a=await f.create({reference_ids:refs.slice(0,2)});await f.worker.tick();
  const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.status,'completed');assert.match(r.report,new RegExp(refs[0]));assert.ok(!r.report.includes(PNG));
  assert.equal((await f.api('GET','references/read?id='+refs[0])).status,200,'removed task input stays readable for source links');
  assert.equal(f.db.prepare('SELECT shared FROM note_references WHERE reference_id=?').get(refs[1]).shared,0,'explicit job permission does not grant chat permission');
});
test('scheduling, restart and suspension never replay missed or interrupted calls',async t=>{
  let calls=0;const f=fixture(t,{generate:async()=>{calls++;return final('完成');}});
  const future=await f.create({due_at:1_800_000_010_000});f.restart();await f.worker.tick();assert.equal(calls,0);
  f.advance(10000);await f.worker.tick();assert.equal(calls,1);
  const running=await f.create(),queued=await f.create(),late=await f.create({due_at:1_800_000_011_000});
  f.db.prepare("UPDATE task_runs SET status='running',snapshot='secret snapshot' WHERE id=?").run(running.data.run_id);f.advance(2000);f.restart();await f.worker.tick();assert.equal(calls,1);
  for(const [rid,status]of [[running.data.run_id,'interrupted'],[queued.data.run_id,'missed'],[late.data.run_id,'missed']])assert.equal((await f.api('GET','tasks/run?id='+rid)).data.status,status);
  assert.equal(f.db.prepare('SELECT snapshot FROM task_runs WHERE id=?').get(running.data.run_id).snapshot,null);
  const slept=await f.create({due_at:1_800_000_020_000});f.advance(130000);await f.worker.tick();assert.equal((await f.api('GET','tasks/run?id='+slept.data.run_id)).data.status,'missed');assert.equal(calls,1);
});
test('cancellation aborts in-flight model, retains partial output, and does not create a report',async t=>{
  let started;const ready=new Promise(r=>started=r);
  const f=fixture(t,{generate:async(_u,_b,{signal,onChunk})=>{await onChunk({choices:[{delta:{content:'部分结果'}}]});started();return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}});
  const a=await f.create(),work=f.worker.tick();await ready;await f.worker.tick();await f.api('POST','tasks/cancel',{id:a.data.run_id});await work;
  const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.status,'cancelled');assert.equal(r.report,'部分结果');assert.equal(r.reference_id,null);
});
test('bounded tool loops, truncated output, vanished notes, time limit, authorization and input limits',async t=>{
  for(const [name,options,setup,pattern]of [
    ['rounds',{generate:async()=>calls('read_note')},null,/9轮/],
    ['tools',{generate:async()=>calls(...Array(17).fill('read_note'))},null,/16次/],
    ['length',{generate:async()=>({choices:[{message:{content:'部分'},finish_reason:'length'}]})},null,/截断/],
    ['note',{},f=>f.db.exec("DELETE FROM notes WHERE user='alice'"),/笔记不存在/],
    ['timeout',{maxMs:10,generate:async(_u,_b,{signal})=>new Promise((_,reject)=>{const keep=setTimeout(()=>reject(new Error('timeout test failed')),500);signal.addEventListener('abort',()=>{clearTimeout(keep);reject(signal.reason);},{once:true});})},null,/时限/],
    ['oversize',{generate:async()=>final('x'.repeat(120001))},null,/上限/],
    ['malformed',{generate:async()=>final({not:'text'})},null,/格式/],
  ])await t.test(name,async t=>{const f=fixture(t,options),a=await f.create();setup?.(f);await f.worker.tick();const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.status,'failed');assert.match(r.error,pattern);assert.equal(r.reference_id,null);});
  const f=fixture(t,{connected:()=>false});assert.equal((await f.create()).status,400);
  const g=fixture(t);for(const extra of [{reference_ids:['foreign']},{due_at:-1},{due_at:'invalid'},{web:'yes'},{instruction:'x'.repeat(6001)},{reference_ids:Array(9).fill('x')}])assert.notEqual((await g.create(extra)).status,200);
});
test('public-web reads are opt-in, record evidence and preserve failed extraction status',async t=>{
  let round=0;const f=fixture(t,{search:async()=>'搜索摘要',extract:async url=>{if(url.includes('fail'))throw new Error('private raw error');return {url,text:'公开正文'};},generate:async(_u,b)=>{
    if(!round++)return calls({name:'search_web',args:{query:'公开资料'}},{name:'extract_web',args:{url:'https://example.com/ok'}},{name:'extract_web',args:{url:'https://example.com/fail'}});
    const out=b.messages.filter(m=>m.role==='tool');assert.match(out[0].content,/仅搜索摘要/);assert.match(out[1].content,/公开正文/);assert.ok(!out[2].content.includes('private raw error'));return final('调研');
  }});const a=await f.create({web:true});await f.worker.tick();const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.status,'completed');assert.match(r.report,/已提取网页/);assert.match(r.report,/读取失败/);
});
test('public extraction rejects private/reserved addresses; reports preserve Markdown and stable blocks',async()=>{
  for(const ip of ['127.0.0.1','10.1.2.3','192.168.0.70','169.254.169.254','172.16.0.1','0.0.0.0','100.64.0.1','198.18.0.1','224.0.0.1','255.255.255.255','203.0.113.1'])assert.equal(publicIPv4(ip),false,ip);
  assert.equal(publicIPv4('8.8.8.8'),true);const signal=new AbortController().signal;
  for(const url of ['http://127.0.0.1','http://2130706433','http://[::1]','http://user:pass@example.com','file:///etc/passwd','http://localhost:8787'])await assert.rejects(publicText(url,signal));
  const d=reportDocument('报告','# 标题\n\n```js\n\nconst a=1;\n```\n\n|A|B|\n|-|-|\n|1|2|');assert.equal(d.chapters[0].blocks.length,3);assert.match(d.chapters[0].blocks[1].text,/```js\n\nconst/);
});
test('TUN fake DNS is replaced with checked public addresses, never granted a private-network exception',async()=>{
  const signal=new AbortController().signal,lookup=async()=>[{address:'198.18.7.13',family:4}];let fetched=0;
  const fetchDNS=async url=>{fetched++;assert.ok(url.startsWith('https://dns.google/resolve?type=A&name='));return {ok:true,json:async()=>({Answer:[{type:5,data:'alias.example.com'},{type:1,data:'8.8.8.8'}]})};};
  assert.deepEqual(await resolvePublicIPv4('example.com',signal,{lookup,fetchDNS}),[{address:'8.8.8.8',family:4}]);assert.equal(fetched,1);
  for(const host of ['198.18.7.13','localhost','book.local','router.lan'])await assert.rejects(resolvePublicIPv4(host,signal,{lookup,fetchDNS}));assert.equal(fetched,1);
  for(const address of ['127.0.0.1','10.0.0.1','198.18.0.1'])await assert.rejects(resolvePublicIPv4('evil.example.com',signal,{lookup,fetchDNS:async()=>({ok:true,json:async()=>({Answer:[{type:1,data:address}]})})}));
  await assert.rejects(resolvePublicIPv4('evil.example.com',signal,{lookup:async()=>[{address:'192.168.0.1',family:4}],fetchDNS}));assert.equal(fetched,1);
});
