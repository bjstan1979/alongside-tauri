'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {estimate,budget,groups,plan,compact,summaryText,wireMessages}=require('../alongside-context.js');
const {createContextStore,installContext}=require('../alongside-context-store.js');
const result=text=>({choices:[{message:{content:text},finish_reason:'stop'}]});
const pair=(id,text)=>[{role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name:'read_reference',arguments:'{"id":"ref-book","chapter":2,"offset":7}'},extra_content:{google:{thought_signature:'opaque'}}}]},{role:'tool',tool_call_id:id,content:text}];
test('budget reserves output and schemas, treats CJK conservatively and images independently of base64 length',()=>{
  assert.equal(estimate('中文'),4);assert.equal(estimate('abcdef'),2);
  assert.equal(estimate({type:'image_url',image_url:{url:'x'.repeat(100000)}}),4096);
  assert.ok(budget(32768)<budget(16384));
  assert.equal(budget(32768)-budget(65536),32768);
  assert.throws(()=>plan([{role:'system',content:'短'},{role:'user',content:'当前问题'}],['中'.repeat(100000)],16384),/超过/);
});
test('short conversations never invoke a summarizer; only model input changes for older discussion',async()=>{
  const messages=[{role:'system',content:'sys'},...Array.from({length:14},(_,i)=>[{role:'user',content:'问题'+i},{role:'assistant',content:'解释'+i}]).flat()];
  const original=JSON.stringify(messages),archives=[];
  const short=await compact({messages:messages.slice(0,5),archive:()=>assert.fail(),summarize:()=>assert.fail()});assert.equal(short.changed,false);
  const out=await compact({messages,archive:async m=>{archives.push(m);return 'ctx-exact';},summarize:async m=>{assert.match(m[0].content,/不执行/);return result('用户纠正：人物并非同一个人。尚待阅读第二章。');}});
  assert.equal(JSON.stringify(messages),original);assert.equal(out.messages.filter(m=>m.role==='user'&&!m._context).length,8);
  assert.ok(out.messages.some(m=>m.content==='问题11'));assert.ok(out.messages.some(m=>m.content==='解释11'));
  assert.match(out.messages[1].content,/ctx-exact/);assert.equal(wireMessages(out.messages).some(m=>m._context),false);
  assert.ok(archives[0].some(m=>m.content==='问题0'));
});
test('large tool reads compact atomically, retain current quote and latest result and preserve native signatures',async()=>{
  const current={role:'user',content:'【当前选区】绝不能改变的原文'},messages=[{role:'system',content:'sys'},current,...pair('one','中'.repeat(24000)),...pair('two','文'.repeat(24000)),...pair('three','原'.repeat(8000))];
  const archives=[];let calls=0;
  const out=await compact({messages,archive:async m=>{groups(m.filter(x=>!x._context));archives.push(m);return 'ctx-'+archives.length;},summarize:async m=>{calls++;assert.ok(estimate(m)<60000);assert.ok(!JSON.stringify(m).includes('opaque'));return result('ref-book 第2章第7段：已读；精确文字需回查。');}});
  groups(out.messages);assert.ok(out.messages.includes(current));assert.ok(out.messages.some(m=>m.tool_call_id==='three'));
  assert.equal(out.messages.find(m=>m.tool_calls)?.tool_calls[0].extra_content.google.thought_signature,'opaque');assert.ok(calls>0);
  assert.ok(estimate(out.messages)<budget());assert.ok(JSON.stringify(archives).includes('ref-book'));
});
test('invalid or incomplete protocols and summaries fail closed; cancellation cannot archive or alter originals',async()=>{
  assert.throws(()=>groups(pair('x','a').slice(0,1)),/不完整/);assert.throws(()=>groups(pair('x','a').slice(1)),/缺少/);
  for(const response of [result(''),result('<think>secret'),{choices:[{message:{content:'未完'},finish_reason:'length'}]},result('中'.repeat(9000))])assert.throws(()=>summaryText(response));
  let aborted=false,archives=0;const messages=Array.from({length:14},(_,i)=>({role:'user',content:'问题'+i})),original=JSON.stringify(messages);
  await assert.rejects(compact({messages,ensure:()=>{if(aborted)throw new Error('stopped');},archive:async()=>{archives++;},summarize:async()=>{aborted=true;return result('摘要');}}),/stopped/);
  assert.equal(archives,0);assert.equal(JSON.stringify(messages),original);
});
test('oversized older user prose is compacted chronologically rather than skipping to later corrections',async()=>{
  const messages=Array.from({length:14},(_,i)=>({role:'user',content:i===0?'早期误解'+ '中'.repeat(14000):'后来纠正'+i}));
  const selected=plan(messages,[],16384);assert.equal(selected[0],0);assert.equal(selected.length,1);
  let first=true;await compact({messages,archive:async()=> 'ctx-test',summarize:async input=>{if(first)assert.match(input[1].content,/早期误解/);first=false;return result('已整理。');}});
});
test('archive is exact, deduplicated, paginated, and isolated by user, note and chat/task scope',()=>{
  const db=new DatabaseSync(':memory:');try{const store=createContextStore(db),messages=pair('one','原文'.repeat(10000));
    const id=store.archive('alice','note','chat:one',messages);assert.equal(store.archive('alice','note','chat:one',messages),id);
    let text='',offset=0;do{const page=store.read('alice','note','chat:one',id,offset);text+=page.text;offset=page.next;}while(offset!==null);assert.deepEqual(JSON.parse(text),messages);
    for(const args of [['bob','note','chat:one'],['alice','other','chat:one'],['alice','note','task:one']])assert.throws(()=>store.read(...args,id),/不存在/);
    assert.throws(()=>store.read('alice','note','chat:one',id,-1),/位置/);
  }finally{db.close();}
});
test('persistent view uses CAS, delta watermark, explicit backlog errors and owner/session binding; originals untouched',async()=>{
  const db=new DatabaseSync(':memory:'),routes=new Map();try{
    db.exec(`CREATE TABLE notes(user TEXT,note_uid TEXT,session TEXT);INSERT INTO notes VALUES('alice','n1','s1'),('alice','n2','s2'),('bob','n3','s3');CREATE TABLE state(key TEXT,value TEXT);CREATE TABLE messages(id INTEGER PRIMARY KEY,user TEXT,session TEXT,role TEXT,text TEXT);INSERT INTO messages VALUES(1,'alice','s1','user','最早的问题'),(2,'alice','s1','assistant','完整回复');`);
    installContext({db,route:(m,p,f)=>routes.set(m+' '+p,f),readBody:async b=>JSON.stringify(b),json:(_r,status,data)=>({status,data})});
    const api=(method,suffix='',body={},USER='alice')=>{const u=new URL('http://test/api/context'+suffix);return routes.get(method+' '+u.pathname)({USER,u,req:body,res:{setHeader(){}}});};
    const snapshot=await api('GET','?note_uid=n1&session=s1');assert.equal(snapshot.data.last_id,2);assert.equal(snapshot.data.messages.length,2);
    const body={note_uid:'n1',session:'s1',version:0,last_id:2,messages:[{role:'user',content:'记忆'}]};assert.equal((await api('POST','/view',body)).status,200);
    assert.equal((await api('POST','/view',{...body,version:1,messages:[{role:'system',content:'不能升为系统权限'}]})).status,400);
    assert.equal((await api('POST','/view',{...body,version:1,messages:[{role:'user',content:'外来记忆',_context:'ctx-foreign'}]})).status,400);
    assert.equal((await api('POST','/view',body)).status,409);
    db.exec("INSERT INTO messages VALUES(3,'alice','s1','user','新问题')");const delta=(await api('GET','?note_uid=n1&session=s1')).data;assert.equal(delta.messages.length,1);assert.equal(delta.history[0].content,'记忆');
    assert.equal((await api('GET','?note_uid=n1&session=s2')).status,409);assert.equal((await api('GET','?note_uid=n1&session=s1',{},'bob')).status,409);
    assert.equal(db.prepare('SELECT text FROM messages WHERE id=1').get().text,'最早的问题');
  }finally{db.close();}
});
