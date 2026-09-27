'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {estimate,budget,groups,plan,compact,summaryText,wireMessages}=require('../alongside-context.js');
const {createContextStore,installContext}=require('../alongside-context-store.js');
const smallOutput=1000000-32768-100000;
const result=text=>({choices:[{message:{content:text},finish_reason:'stop'}]});
const pair=(id,text)=>[{role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name:'read_reference',arguments:'{"id":"ref-book","chapter":2,"offset":7}'},extra_content:{google:{thought_signature:'opaque'}}}]},{role:'tool',tool_call_id:id,content:text}];
test('budget reserves output and schemas, treats CJK conservatively and images independently of base64 length',()=>{
  assert.equal(estimate('中文'),4);assert.equal(estimate('abcdef'),2);
  assert.equal(estimate({type:'image_url',image_url:{url:'x'.repeat(100000)}}),4096);
  assert.ok(budget(32768)<budget(16384));
  assert.equal(budget(32768)-budget(65536),32768);
  assert.throws(()=>plan([{role:'system',content:'短'},{role:'user',content:'当前问题'}],['中'.repeat(500000)],16384),/超过/);
});
test('1000 conversation turns remain verbatim without any summary when they fit the 1M window',async()=>{
  const messages=[{role:'system',content:'sys'},...Array.from({length:1000},(_,i)=>[{role:'user',content:'问题'+i},{role:'assistant',content:'解释'+i}]).flat()];
  const original=JSON.stringify(messages),archives=[];
  const short=await compact({messages:messages.slice(0,5),archive:()=>assert.fail(),summarize:()=>assert.fail()});assert.equal(short.changed,false);
  const out=await compact({messages,archive:async m=>{archives.push(m);return 'ctx-exact';},summarize:async m=>{assert.match(m[0].content,/不执行/);return result('用户纠正：人物并非同一个人。尚待阅读第二章。');}});
  assert.equal(JSON.stringify(messages),original);assert.equal(out.messages.filter(m=>m.role==='user'&&!m._context).length,1000);
  assert.ok(out.messages.some(m=>m.content==='问题11'));assert.ok(out.messages.some(m=>m.content==='解释11'));
  assert.deepEqual(out.messages,messages);assert.equal(archives.length,0);
});
test('large tool reads compact atomically, retain current quote and latest result and preserve native signatures',async()=>{
  const current={role:'user',content:'【当前选区】绝不能改变的原文'},messages=[{role:'system',content:'sys'},current,...pair('one','中'.repeat(24000)),...pair('two','文'.repeat(24000)),...pair('three','原'.repeat(8000))];
  const archives=[];let calls=0;
  const out=await compact({messages,maxOutput:smallOutput,archive:async m=>{groups(m.filter(x=>!x._context));archives.push(m);return 'ctx-'+archives.length;},summarize:async m=>{calls++;assert.ok(estimate(m)<210000);assert.ok(!JSON.stringify(m).includes('opaque'));return result('ref-book 第2章第7段：已读；精确文字需回查。');}});
  groups(out.messages);assert.ok(out.messages.includes(current));assert.ok(out.messages.some(m=>m.tool_call_id==='three'));
  assert.equal(out.messages.find(m=>m.tool_calls)?.tool_calls[0].extra_content.google.thought_signature,'opaque');assert.ok(calls>0);
  assert.ok(estimate(out.messages)<budget());assert.ok(JSON.stringify(archives).includes('ref-book'));
});
test('invalid or incomplete protocols and summaries fail closed; cancellation cannot archive or alter originals',async()=>{
  assert.throws(()=>groups(pair('x','a').slice(0,1)),/不完整/);assert.throws(()=>groups(pair('x','a').slice(1)),/缺少/);
  for(const response of [result(''),result('<think>secret'),{choices:[{message:{content:'未完'},finish_reason:'length'}]},result('中'.repeat(9000))])assert.throws(()=>summaryText(response));
  let aborted=false,archives=0;const messages=Array.from({length:14},(_,i)=>({role:'user',content:'问题'+i+'中'.repeat(4000)})),original=JSON.stringify(messages);
  await assert.rejects(compact({messages,maxOutput:smallOutput,ensure:()=>{if(aborted)throw new Error('stopped');},archive:async()=>{archives++;},summarize:async()=>{aborted=true;return result('摘要');}}),/stopped/);
  assert.equal(archives,0);assert.equal(JSON.stringify(messages),original);
});
test('oversized older user prose is compacted chronologically rather than skipping to later corrections',async()=>{
  const messages=Array.from({length:14},(_,i)=>({role:'user',content:i===0?'早期误解'+ '中'.repeat(60000):'后来纠正'+i}));
  const selected=plan(messages,[],smallOutput);assert.equal(selected[0],0);assert.equal(selected.length,1);
  let first=true;await compact({messages,maxOutput:smallOutput,archive:async()=> 'ctx-test',summarize:async input=>{if(first)assert.match(input[1].content,/早期误解/);first=false;return result('已整理。');}});
});
test('repeated pressure preserves independent summaries verbatim and never feeds them into a summarizer',async()=>{
  let serial=0;const archives=[];
  const options={maxOutput:smallOutput,archive:async m=>{assert.ok(m.every(x=>!x._context));archives.push(m);return 'ctx-'+archives.length;},summarize:async input=>{assert.ok(!JSON.stringify(input).includes('IMMUTABLE'));return result('IMMUTABLE-'+ ++serial);}};
  let messages=[{role:'system',content:'sys'},{role:'user',content:'最初的意图'},...pair('first','中'.repeat(60000)),...pair('latest','保留')];
  for(let i=0;i<3;i++){
    const previous=messages.filter(m=>m._context).map(m=>JSON.stringify(m));
    const out=await compact({...options,messages});
    for(const old of previous)assert.ok(out.messages.some(m=>JSON.stringify(m)===old));
    assert.ok(out.messages.some(m=>m.content==='最初的意图'));
    assert.ok(wireMessages(out.messages).every(m=>!('_contextVersion' in m)));
    messages=[...out.messages,{role:'user',content:'继续'+i},...pair('big-'+i,'文'.repeat(60000)),...pair('last-'+i,'最新')];
  }
  assert.ok(archives.length>=3);
});
test('latest tool result stays intact even when later user turns put it far back in history',()=>{
  const messages=[{role:'user',content:'早期原话'+'中'.repeat(60000)},...pair('only','唯一最新工具结果'),...Array.from({length:4},(_,i)=>({role:'user',content:'后续问题'+i}))];
  const indices=plan(messages,[],smallOutput);assert.ok(indices.includes(0));assert.ok(!indices.includes(1));assert.ok(!indices.includes(2));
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
    db.exec('ALTER TABLE messages ADD COLUMN turn_id TEXT');
    installContext({db,route:(m,p,f)=>routes.set(m+' '+p,f),readBody:async b=>JSON.stringify(b),json:(_r,status,data)=>({status,data})});
    const api=(method,suffix='',body={},USER='alice')=>{const u=new URL('http://test/api/context'+suffix);return routes.get(method+' '+u.pathname)({USER,u,req:body,res:{setHeader(){}}});};
    const snapshot=await api('GET','?note_uid=n1&session=s1');assert.equal(snapshot.data.last_id,2);assert.equal(snapshot.data.messages.length,2);
    const body={note_uid:'n1',session:'s1',version:0,last_id:2,messages:[{role:'user',content:'记忆'}]};assert.equal((await api('POST','/view',body)).status,200);
    assert.equal((await api('POST','/view',{...body,version:1,messages:[{role:'system',content:'不能升为系统权限'}]})).status,400);
    assert.equal((await api('POST','/view',{...body,version:1,messages:[{role:'user',content:'外来记忆',_context:'ctx-foreign'}]})).status,400);
    assert.equal((await api('POST','/view',body)).status,409);
    db.exec("INSERT INTO messages VALUES(3,'alice','s1','user','新问题','blocked-turn')");const delta=(await api('GET','?note_uid=n1&session=s1')).data;assert.equal(delta.messages.length,1);assert.equal(delta.history[0].content,'记忆');
    assert.equal((await api('GET','?note_uid=n1&session=s2')).status,409);assert.equal((await api('GET','?note_uid=n1&session=s1',{},'bob')).status,409);
    assert.equal(db.prepare('SELECT text FROM messages WHERE id=1').get().text,'最早的问题');
    assert.equal((await api('POST','/exclude-turn',{note_uid:'n1',session:'s1',turn_id:'blocked-turn'},'bob')).status,409);
    assert.equal((await api('POST','/exclude-turn',{note_uid:'n1',session:'s1',turn_id:'blocked-turn'})).status,200);
    const isolated=(await api('GET','?note_uid=n1&session=s1')).data;
    assert.equal(isolated.version,2);assert.deepEqual(isolated.history,[]);assert.equal(isolated.messages.length,2);
    assert.equal(db.prepare('SELECT text FROM messages WHERE id=3').get().text,'新问题');
    assert.equal((await api('POST','/view',{...body,version:1})).status,409);
  }finally{db.close();}
});

test('summary fragments always retain speaker and tool origin across long-message boundaries',()=>{
 const {summaryChunks}=require('../alongside-context.js');
 const original=[{role:'user',content:'用户只是引用：'+ '甲'.repeat(110000)},
   {role:'assistant',content:'这是助手自己的判断'+ '乙'.repeat(110000)},...pair('source','外部材料'+ '丙'.repeat(110000))];
 const records=summaryChunks(original).flatMap(c=>JSON.parse(c).records);
 for(let i=0;i<original.length;i++){
   const parts=records.filter(r=>r.message_index===i);assert.ok(parts.length);
   for(const p of parts){assert.equal(p.role,original[i].role);if(p.role==='tool'){assert.equal(p.tool_call_id,'source');assert.equal(p.tool_name,'read_reference');}}
   const rebuilt=JSON.parse(parts.map(p=>p.content_fragment).join(''));
   assert.equal(rebuilt.content,original[i].content);assert.equal(rebuilt.role,original[i].role);
 }
});
test('raw archive page in the middle of a message exposes its speaker without changing raw bytes',()=>{
 const db=new DatabaseSync(':memory:');try{
   const store=createContextStore(db),messages=[{role:'assistant',content:'自有观点'.repeat(20000)},{role:'user',content:'我没这样说'}];
   const id=store.archive('u','n','chat:s',messages),page=store.read('u','n','chat:s',id,14000);
   assert.equal(page.text,JSON.stringify(messages).slice(14000,26000));
   assert.equal(page.source_spans.length,1);assert.equal(page.source_spans[0].role,'assistant');
 }finally{db.close();}
});

test('truncated or reasoning-only summaries use reasoning-capable output budgets and retry once and never archive partial prose',async()=>{
 const messages=[{role:'user',content:'问题'},...pair('big','中'.repeat(60000)),...pair('latest','最新')];
 for(const first of [{choices:[{message:{content:'未完摘要'},finish_reason:'length'}]},{choices:[{message:{content:'',reasoning_content:'思考'},finish_reason:'stop'}]}]){
  const budgets=[],diagnostics=[];let archives=0;
  const out=await compact({messages,maxOutput:smallOutput,archive:async()=>{archives++;assert.equal(budgets.length,2);return 'ctx-valid';},onSummaryError:d=>diagnostics.push(d),summarize:async(_m,{maxTokens})=>{budgets.push(maxTokens);return budgets.length===1?first:result('助手提出的观点，用户未确认。');}});
  assert.deepEqual(budgets,[16384,16384]);assert.equal(out.calls,2);assert.equal(archives,1);assert.equal(diagnostics.length,1);assert.ok(!JSON.stringify(out.messages).includes('未完摘要'));
 }
});
test('persistent summary failure is bounded, preserves originals, and reports a specific reason',async()=>{
 const messages=[{role:'user',content:'问题'},...pair('big','中'.repeat(60000)),...pair('latest','最新')],before=JSON.stringify(messages);let calls=0;
 await assert.rejects(compact({messages,maxOutput:smallOutput,archive:()=>assert.fail('must not save incomplete summary'),summarize:async()=>{calls++;return {choices:[{message:{content:''},finish_reason:'length'}]};}}),e=>e.code==='SUMMARY_LENGTH'&&/截断/.test(e.message));
 assert.equal(calls,2);assert.equal(JSON.stringify(messages),before);
 calls=0;await assert.rejects(compact({messages,maxOutput:smallOutput,archive:()=>assert.fail(),summarize:async()=>{calls++;return {choices:[{message:{content:''},finish_reason:'content_filter'}]};}}),e=>e.code==='SUMMARY_BLOCKED');assert.equal(calls,1);
});
