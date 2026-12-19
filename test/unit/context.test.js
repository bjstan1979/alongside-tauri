'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {estimate,budget,groups,plan,compact,summaryText,wireMessages,wireEstimate,clearSummaryCache}=require('../../alongside-context.js');
const {createContextStore,installContext}=require('../../alongside-context-store.js');
const smallOutput=1000000-32768-100000;
const result=text=>({choices:[{message:{content:text},finish_reason:'stop'}]});
const pair=(id,text)=>[{role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name:'read_reference',arguments:'{"id":"ref-book","chapter":2,"offset":7}'},provider_metadata:{openai:{call_id:'opaque'}}}]},{role:'tool',tool_call_id:id,content:text}];
test('budget reserves output and schemas, treats CJK conservatively and images independently of base64 length',()=>{
  assert.equal(estimate('中文'),4);assert.equal(estimate('abcdef'),2);
  assert.equal(estimate({type:'image_url',image_url:{url:'x'.repeat(100000)}}),4096);
  assert.ok(budget(32768)<budget(16384));
  assert.equal(budget(32768)-budget(65536),32768);
  assert.throws(()=>plan([{role:'system',content:'短'},{role:'user',content:'当前问题'}],['中'.repeat(500000)],16384),/超过/);
});
test('contextWindow 覆盖预算基数：小窗口提前触发、大窗口延后，不传时默认 1M 不变',()=>{
  assert.equal(budget(16384,200000),200000-32768-16384);
  assert.equal(budget(16384),budget(16384,1000000));
  const msgs=[{role:'system',content:'sys'},{role:'user',content:'早期问题'},{role:'assistant',content:'中'.repeat(150000)},{role:'user',content:'中间问题'},{role:'assistant',content:'短答'},{role:'user',content:'当前问题'}];
  /* 同一段历史：默认 1M 不触发；200k 小窗口必须压缩；2M 大窗口仍宽裕 */
  assert.equal(plan(msgs,[],16384),null);
  assert.ok(Array.isArray(plan(msgs,[],16384,200000)),'小窗口应选中可压缩单元');
  assert.equal(plan(msgs,[],16384,2000000),null);
});
test('conversation turns remain verbatim without any summary when they fit both the token window and the transport message cap',async()=>{
  const messages=[{role:'system',content:'sys'},...Array.from({length:400},(_,i)=>[{role:'user',content:'问题'+i},{role:'assistant',content:'解释'+i}]).flat()];
  const original=JSON.stringify(messages),archives=[];
  const short=await compact({messages:messages.slice(0,5),archive:()=>assert.fail(),summarize:()=>assert.fail()});assert.equal(short.changed,false);
  const out=await compact({messages,archive:async m=>{archives.push(m);return 'ctx-exact';},summarize:async m=>{assert.match(m[0].content,/不执行/);return result('用户纠正：人物并非同一个人。尚待阅读第二章。');}});
  assert.equal(JSON.stringify(messages),original);assert.equal(out.messages.filter(m=>m.role==='user'&&!m._context).length,400);
  assert.ok(out.messages.some(m=>m.content==='问题11'));assert.ok(out.messages.some(m=>m.content==='解释11'));
  assert.deepEqual(out.messages,messages);assert.equal(archives.length,0);
});
test('token-light sessions exceeding the message cap compact by count: early turns summarize, recent turns stay verbatim',async()=>{
  const messages=[{role:'system',content:'sys'},...Array.from({length:1000},(_,i)=>[{role:'user',content:'问题'+i},{role:'assistant',content:'解释'+i}]).flat()];
  const original=JSON.stringify(messages),archives=[];let calls=0;
  const out=await compact({messages,archive:async m=>{archives.push(m);return 'ctx-'+archives.length;},summarize:async()=>{calls++;return result('用户纠正：人物并非同一个人。尚待阅读第二章。');}});
  assert.equal(JSON.stringify(messages),original);
  assert.ok(out.changed);assert.ok(calls>0);assert.ok(archives.length>0);
  assert.ok(out.messages.length<=1000-50,'整理后消息数必须回到传输上限余量内：'+out.messages.length);
  groups(out.messages);
  assert.ok(out.messages.some(m=>m._context&&m.role==='user'),'早期轮次应折叠为阅读记忆');
  assert.ok(out.messages.some(m=>m.content==='问题999'),'最后一轮用户原话必须逐字保留');
  assert.ok(out.messages.some(m=>m.content==='解释999'),'最后一轮助手原话必须逐字保留');
  assert.ok(!out.messages.some(m=>m.content==='问题1'),'最早轮次应已被整理而非逐字发送');
  const wire=wireMessages(out.messages);assert.equal(wire.length,out.messages.length);assert.ok(wire.every(m=>!('_contextVersion' in m)));
});
test('a very long session is actually brought under the transport cap in one compact call',async()=>{
  /* Regression (2026-11-06): a real 4481-message view compacted to 4275 messages and the
     next send still failed with 「无效的模型消息」 (buildRequest rejects >1000), while the UI
     had already announced 「本次摘要整理已完成」. The count target must be reached, not just
     started. */
  const messages=[{role:'system',content:'sys'},...Array.from({length:2600},(_,i)=>[{role:'user',content:'问题'+i},{role:'assistant',content:'解释'+i}]).flat()];
  assert.ok(messages.length>1000,'precondition: over the transport cap');
  let calls=0;
  const out=await compact({messages,maxOutput:16384,archive:async()=>'ctx-big',summarize:async()=>{calls++;return result('整理后的记忆。');}});
  assert.ok(out.changed);
  assert.ok(out.messages.length<=1000,'must end under the transport cap, got '+out.messages.length);
  assert.ok(calls>1,'a big backlog needs more than one summary round');
  groups(out.messages);
  assert.ok(out.messages.some(m=>m._context&&m.role==='user'));
  assert.ok(out.messages.some(m=>m.content==='问题2599'),'the newest turn stays verbatim');
});

test('count pressure without eligible early units fails closed instead of truncating silently',async()=>{
  // All messages live inside the last two turns（如近两轮巨型工具扇出）：无可整理单元。
  const messages=[{role:'system',content:'sys'},{role:'user',content:'当前问题A'},...Array.from({length:479},(_,i)=>({role:'assistant',content:'答'+i})),{role:'user',content:'当前问题B'},...Array.from({length:479},(_,i)=>({role:'assistant',content:'答b'+i}))];
  assert.ok(messages.length>950);
  await assert.rejects(compact({messages,archive:async()=>'ctx-x',summarize:async()=>result('摘要')}),/消息数已超过整理阈值|翻篇/);
});
test('large tool reads compact atomically, retain current quote and latest result and preserve provider-neutral tool metadata',async()=>{
  const current={role:'user',content:'【当前选区】绝不能改变的原文'},messages=[{role:'system',content:'sys'},current,...pair('one','中'.repeat(24000)),...pair('two','文'.repeat(24000)),...pair('three','原'.repeat(8000))];
  const archives=[];let calls=0;
  const out=await compact({messages,maxOutput:smallOutput,archive:async m=>{groups(m.filter(x=>!x._context));archives.push(m);return 'ctx-'+archives.length;},summarize:async m=>{calls++;assert.ok(estimate(m)<210000);assert.ok(!JSON.stringify(m).includes('thought_signature'));return result('ref-book 第2章第7段：已读；精确文字需回查。');}});
  groups(out.messages);assert.ok(out.messages.includes(current));assert.ok(out.messages.some(m=>m.tool_call_id==='three'));
  assert.equal(out.messages.find(m=>m.tool_calls)?.tool_calls[0].provider_metadata.openai.call_id,'opaque');assert.ok(calls>0);
  assert.ok(estimate(out.messages)<budget());assert.ok(JSON.stringify(archives).includes('ref-book'));
});
test('invalid or incomplete protocols and summaries fail closed; cancellation cannot archive or alter originals',async()=>{
  assert.throws(()=>groups(pair('x','a').slice(0,1)),/不完整/);assert.throws(()=>groups(pair('x','a').slice(1)),/缺少/);
  for(const response of [result(''),result('<think>secret'),{choices:[{message:{content:'未完'},finish_reason:'length'}]},result('中'.repeat(21000))])assert.throws(()=>summaryText(response));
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
test('window downgrade recovers loaded recent history, including its latest tool, without mutating or re-summarizing memories',async()=>{
  for(const history of [
    [{role:'user',content:'旧问题'},{role:'assistant',content:'旧回复'.repeat(40000)}],
    [{role:'user',content:'旧问题一'},{role:'assistant',content:'旧回复'.repeat(40000)},
      {role:'user',content:'旧问题二'},...pair('historical-last','历史工具结果')],
    [{role:'user',content:'旧问题'},...pair('historical-big','旧结果'.repeat(40000))]
  ]){
    const memory={role:'user',content:'IMMUTABLE',_context:'ctx-existing',_contextVersion:3};
    const messages=[{role:'system',content:'sys'},memory,...history],before=JSON.stringify(messages),archives=[];
    const options={messages,historyOnly:true,ratio:0.8,budget:500000,
      archive:async selected=>{groups(selected);archives.push(selected);return 'ctx-recovered';},
      summarize:async input=>{assert.ok(!JSON.stringify(input).includes('IMMUTABLE'));return result('历史整理');}};
    const fits=await compact({...options,window:1000000,archive:()=>assert.fail(),summarize:()=>assert.fail()});
    assert.equal(fits.changed,false);assert.deepEqual(fits.messages,messages);
    assert.ok(estimate(wireMessages(messages))>budget(16384,270000));
    const out=await compact({...options,window:270000});
    assert.equal(archives.length,1);assert.deepEqual(archives[0],history);
    assert.equal(JSON.stringify(messages),before);assert.ok(out.messages.includes(memory));
    assert.ok(estimate(wireMessages(out.messages))<=budget(16384,270000));groups(out.messages);
    assert.equal(plan(out.messages,[],16384,270000,1000,0.8,500000,{historyOnly:true}),null);
    const again=await compact({...options,messages:out.messages,window:270000,archive:()=>assert.fail(),summarize:()=>assert.fail()});
    assert.equal(again.changed,false);
  }
});
test('hard overflow fallback archives only history before the current request and never the active tool turn',async()=>{
  const history=[{role:'user',content:'旧问题'},{role:'assistant',content:'旧回复'.repeat(40000)}];
  const current=[{role:'user',content:'当前请求'},...pair('active','当前工具结果')];
  const messages=[{role:'system',content:'sys'},...history,...current],before=JSON.stringify(messages);let archived;
  const out=await compact({messages,window:270000,ratio:0.8,budget:500000,
    archive:async selected=>{archived=selected;return 'ctx-history';},summarize:async()=>result('旧讨论')});
  assert.deepEqual(archived,history);assert.deepEqual(out.messages.slice(-current.length),current);
  assert.equal(JSON.stringify(messages),before);groups(out.messages);
  for(const active of [
    [{role:'user',content:'当前请求'.repeat(40000)}],
    [{role:'user',content:'当前请求'},{role:'assistant',content:'当前回复'.repeat(40000)}],
    [{role:'user',content:'当前请求'},...pair('active-big','当前结果'.repeat(40000))]
  ]){
    const oversized=[{role:'system',content:'sys'},...active],original=JSON.stringify(oversized);
    await assert.rejects(compact({messages:oversized,window:270000,ratio:0.8,budget:500000,
      archive:()=>assert.fail('current turn must not be archived'),summarize:()=>assert.fail('no historical fallback candidates')}),e=>e.status===413);
    assert.equal(JSON.stringify(oversized),original);
  }
});
test('soft token pressure alone does not relax recent-history or historical latest-tool retention',()=>{
  const messages=[{role:'system',content:'sys'},{role:'user',content:'旧问题'},...pair('latest','旧结果'.repeat(30000))];
  assert.ok(estimate(wireMessages(messages))>budget(16384,270000)*0.8);
  assert.ok(estimate(wireMessages(messages))<budget(16384,270000));
  assert.equal(plan(messages,[],16384,270000,1000,0.8,500000,{historyOnly:true}),null);
  assert.equal(plan([],[],16384,270000,1000,0.8,500000,{historyOnly:true}),null);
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
    // Excluding a turn appended after the saved view must retain the compacted
    // projection and watermark; the blocked row is filtered from the delta.
    assert.equal(isolated.version,2);assert.deepEqual(isolated.history,[{role:'user',content:'记忆'}]);assert.equal(isolated.messages.length,0);
    assert.equal(isolated.last_id,2);
    assert.equal(db.prepare('SELECT text FROM messages WHERE id=3').get().text,'新问题');
    assert.equal((await api('POST','/view',{...body,version:1})).status,409);
    // Excluding a turn already represented by the view still invalidates it.
    db.exec("INSERT INTO messages VALUES(4,'alice','s1','user','旧问题','old-turn')");
    assert.equal((await api('POST','/view',{...body,version:2,last_id:4,messages:[]})).status,200);
    assert.equal((await api('POST','/exclude-turn',{note_uid:'n1',session:'s1',turn_id:'old-turn'})).status,200);
    const rebuilt=(await api('GET','?note_uid=n1&session=s1')).data;
    assert.equal(rebuilt.last_id,2);assert.deepEqual(rebuilt.history,[]);assert.equal(rebuilt.messages.length,2);
  }finally{db.close();}
});

test('bookshelf context preserves legacy note-scoped views, archives and exclusions',async()=>{
  const db=new DatabaseSync(':memory:'),routes=new Map();try{
    db.exec(`CREATE TABLE notes(user TEXT,note_uid TEXT,bookshelf_uid TEXT,session TEXT);
      INSERT INTO notes VALUES('alice','old-note','shelf','s'),('alice','current-note','shelf','s');
      CREATE TABLE bookshelves(user TEXT,bookshelf_uid TEXT,session TEXT);
      INSERT INTO bookshelves VALUES('alice','shelf','s');
      CREATE TABLE state(key TEXT,value TEXT);
      CREATE TABLE messages(id INTEGER PRIMARY KEY,user TEXT,session TEXT,role TEXT,text TEXT,turn_id TEXT);
      INSERT INTO messages VALUES(1,'alice','s','user','withdrawn legacy turn','old'),(2,'alice','s','user','current turn','current');`);
    installContext({db,route:(m,p,f)=>routes.set(m+' '+p,f),readBody:async b=>JSON.stringify(b),json:(_r,status,data)=>({status,data})});
    db.exec(`INSERT INTO context_bindings VALUES('alice','s','old-note');
      INSERT INTO context_views VALUES('alice','old-note','s',7,1,'[{"role":"user","content":"legacy summary"}]');
      INSERT INTO context_excluded_turns VALUES('alice','old-note','s','old',0);
      INSERT INTO context_turn_controls VALUES('alice','old-note','s','old',1,1,4,0);
      INSERT INTO context_archive_epochs VALUES('alice','old-note','chat:s',4);`);
    const archiveBody=[{role:'user',content:'legacy archive body'}];
    const archiveId='ctx-legacy-'+require('node:crypto').createHash('sha256').update(JSON.stringify(archiveBody)).digest('hex');
    db.prepare('INSERT INTO context_archives VALUES(?,?,?,?,?,?)').run(archiveId,'alice','old-note','chat:s',JSON.stringify(archiveBody),1);
    const api=async(method,suffix='',body={})=>{
      const u=new URL('http://test/api/context'+suffix);
      return routes.get(method+' '+u.pathname)({USER:'alice',u,req:body,res:{setHeader(){}}});
    };
    const loaded=await api('GET','?note_uid=current-note&session=s');
    assert.equal(loaded.data.version,7);
    assert.equal(loaded.data.epoch,4);
    assert.deepEqual(loaded.data.history.map(m=>m.content),['legacy summary']);
    assert.deepEqual(loaded.data.messages.map(m=>m.text),['current turn']);
    const turns=await api('GET','/turns?note_uid=current-note&session=s');
    assert.equal(turns.data.epoch,4);
    assert.deepEqual(turns.data.turns.map(t=>t.turn_id),['old']);
    const view=await api('POST','/view',{note_uid:'current-note',session:'s',version:7,last_id:2,expected_epoch:4,messages:[{role:'user',content:'shelf summary',_context:archiveId,_contextVersion:3}]});
    assert.equal(view.status,200);
    const read=await api('GET',`/read?note_uid=current-note&session=s&id=${archiveId}&offset=0`);
    assert.equal(read.status,200);
    assert.ok(read.data.text.includes('legacy archive body'));
  }finally{db.close();}
});

test('summary fragments always retain speaker and tool origin across long-message boundaries',()=>{
 const {summaryChunks}=require('../../alongside-context.js');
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
   /* readable 与 source_spans 覆盖同一批消息，且不得把整份归档展开（否则分页失效）。 */
   assert.equal(page.readable.length,page.source_spans.length);
   assert.deepEqual(page.readable.map(r=>r.message_index),page.source_spans.map(s=>s.message_index));
   assert.equal(page.readable[0].message_index,0);assert.equal(page.readable[0].role,'assistant');
   assert.equal(page.readable[0].content_clipped,true);assert.ok(page.readable[0].content.length<=12000);
   assert.ok(page.readable[0].content_length>20000);assert.equal(page.readable[0].starts_here,false);
   assert.ok(!JSON.stringify(page.readable).includes('我没这样说'),'同页 readable 不得泄出窗口外消息正文');
   assert.ok(JSON.stringify(page.readable).length<=13000,'readable 必须受分页预算约束');
   /* 按坐标翻到第二条消息：它的 readable 正文必须可以取回（分页内精确定位） */
   const spans=store.read('u','n','chat:s',id,page.total-12000).source_spans;
   const last=spans.find(s=>s.message_index===1);
   assert.ok(last,'总存在包含末条消息的页');
   const tail=store.read('u','n','chat:s',id,last.start-1);
   assert.equal(tail.readable.at(-1).content,'我没这样说');assert.equal(tail.readable.at(-1).starts_here,true);
   /* 可读视图必须保留回查链与工具协议字段，否则“旧记忆编号可继续回查”会断。 */
   const withMeta=store.archive('u','n','chat:s',[{role:'user',content:'旧时讨论',_context:'ctx-old','_contextVersion':3},{role:'assistant',content:null,tool_calls:[{id:'call-1',type:'function',function:{name:'read_reference',arguments:'{}'}}]},{role:'tool',tool_call_id:'call-1',content:'工具结果'}]);
   const meta=store.read('u','n','chat:s',withMeta).readable;
   const nested=meta.find(r=>r._context==='ctx-old');
   assert.ok(nested,'readable 必须回传 _context 句柄');assert.equal(nested._contextVersion,3);
   assert.deepEqual(meta.find(r=>r.message_index===1).tool_calls,[{id:'call-1',type:'function',function:{name:'read_reference',arguments:'{}'}}]);
   const toolRow=meta.find(r=>r.message_index===2);
   assert.equal(toolRow.tool_call_id,'call-1');assert.equal(toolRow.content,'工具结果');
 }finally{db.close();}
});

test('successful segment summaries are cached by source and namespace, while failures are not',async()=>{
 clearSummaryCache();
 const messages=[{role:'system',content:'sys'},...Array.from({length:100},(_,i)=>({role:i%2?'assistant':'user',content:'历史'+i}))];
 let calls=0,archives=0;
 const run=namespace=>compact({messages,maxOutput:1000000,maxMessages:100,summaryBudget:false,historyOnly:true,maxCalls:12,summaryCacheNamespace:namespace,archive:async()=>{archives++;return 'ctx-'+archives;},summarize:async()=>{calls++;return result('可复用摘要');}});
 const first=await run('model-a');assert.equal(calls,1);assert.equal(first.changed,true);
 const second=await run('model-a');assert.equal(calls,1,'同一来源与配置应命中缓存');
 assert.equal(second.changed,true);assert.equal(archives,2,'缓存只复用摘要，不复用本轮 archive');
 await run('model-b');assert.equal(calls,2,'压缩配置变化不得命中旧缓存');
 clearSummaryCache();let failedCalls=0;
 const failing={messages,maxOutput:1000000,maxMessages:100,summaryBudget:false,historyOnly:true,maxCalls:12,summaryCacheNamespace:'failed',archive:async()=>{},summarize:async()=>{failedCalls++;throw Object.assign(new Error('nope'),{retryable:false});}};
 await assert.rejects(compact(failing),/nope/);await assert.rejects(compact(failing),/nope/);assert.equal(failedCalls,2,'失败结果不得进入成功缓存');
});

test('truncated or reasoning-only summaries use reasoning-capable output budgets and retry once and never archive partial prose',async()=>{
 const messages=[{role:'user',content:'问题'},...pair('big','中'.repeat(60000)),...pair('latest','最新')];
 for(const first of [{choices:[{message:{content:'未完摘要'},finish_reason:'length'}]},{choices:[{message:{content:'',reasoning_content:'思考'},finish_reason:'stop'}]}]){
  const budgets=[],diagnostics=[];let archives=0;
  const out=await compact({messages,maxOutput:smallOutput,archive:async()=>{archives++;assert.equal(budgets.length,2);return 'ctx-valid';},onSummaryError:d=>diagnostics.push(d),summarize:async(_m,{maxTokens,noThinking})=>{budgets.push(maxTokens);if(budgets.length===2)assert.equal(noThinking,true,'重试轮必须关闭思考');return budgets.length===1?first:result('助手提出的观点，用户未确认。');}});
  assert.deepEqual(budgets,[8192,32768]);assert.equal(out.calls,2);assert.equal(archives,1);assert.equal(diagnostics.length,1);assert.ok(!JSON.stringify(out.messages).includes('未完摘要'));
 }
});
test('one over-long segment must not discard the summaries already paid for',async()=>{
  /* Real incident (2026-11-07): a 24-segment compaction reached 22/24, then two segments
     returned summaries above the length cap. The old code threw on the first failure, so
     ALL 22 finished summaries were dropped and nothing was archived — the user paid for
     22 model calls and got zero progress, then had to pay again on retry. */
  const messages=[{role:'system',content:'sys'},...Array.from({length:900},(_,i)=>[{role:'user',content:'第'+i+'轮'+ '中'.repeat(4000)},{role:'assistant',content:'回应'+i+'乙'.repeat(2000)}]).flat()];
  let calls=0, archives=0;
  const out=await compact({messages,mode:'segments',archive:async()=>{archives++;return 'ctx-'+archives;},concurrency:1,maxCalls:24,maxRounds:1,summaryBudget:false,
    summarize:async()=>{calls++; return calls>=5
      ? {choices:[{message:{content:'中'.repeat(21000)},finish_reason:'stop'}]}   // over the length cap
      : {choices:[{message:{content:'摘要正文'+calls},finish_reason:'stop'}]};},
    ensure:()=>{},onProgress:()=>{},onSummaryError:()=>{}});
  assert.ok(archives>=1,'已完成的工作必须归档，不能整轮丢弃');
  const mem=out.messages.find(m=>m._context);
  assert.ok(mem,'压缩必须推进');
  const kept=(mem.content.match(/摘要正文\d+/g)||[]);
  assert.ok(kept.length>=4,'先前成功的摘要必须保留，实际保留 '+kept.length+' 段');
  assert.ok(mem.content.includes('未通过完整性检查'),'失败段要有占位说明，不能静默丢掉原文');
});

test('persistent summary failure is bounded, preserves originals, and reports a specific reason',async()=>{
 const messages=[{role:'user',content:'问题'},...pair('big','中'.repeat(60000)),...pair('latest','最新')],before=JSON.stringify(messages);let calls=0;
 /* segments 模式：一段正文被截断不再作废整轮（旧行为会把已完成的其他段一起丢掉），
    改为用占位记忆推进，且绝不把半截摘要写进记忆。session 模式仍整体失败（见下一个用例）。 */
 const degradedTrunc=await compact({messages,maxOutput:smallOutput,archive:async m=>'ctx-trunc',summarize:async()=>{calls++;return {choices:[{message:{content:''},finish_reason:'length'}]};}});
 assert.equal(calls,2,'截断段仍重试一次');
 const truncMem=degradedTrunc.messages.find(m=>m._context==='ctx-trunc');
 assert.ok(truncMem,'截断段也要推进压缩，否则每轮都重付同一批摘要');
 assert.ok(truncMem.content.includes('未通过完整性检查'),'占位记忆要说明该段没有整理成记忆');
 assert.equal(JSON.stringify(messages),before,'原始消息不得被改动');
 /* 2026-10-06：segments 模式 blocked 段降级为占位记忆（原文仍在 archives），不再整轮失败 */
 calls=0;const degraded=await compact({messages,maxOutput:smallOutput,archive:async m=>'ctx-degraded',summarize:async()=>{calls++;return {choices:[{message:{content:''},finish_reason:'content_filter'}]};}});
 assert.equal(calls,1);   // blocked 段不再重试第二次
 const mem=degraded.messages.find(m=>m._context==='ctx-degraded');
 assert.ok(mem&&mem.content.includes('模型服务的内容安全机制未能整理'),'blocked 段应有占位记忆');
 assert.ok(degraded.changed,'降级后压缩仍应推进');
});

test('summary provider rejection is scoped to summary and never suggests retrying refused content',async()=>{
 for(const response of [{error:{code:'CONTENT_BLOCKED'}},{choices:[{message:{refusal:'refused'},finish_reason:'stop'}]},{choices:[{message:{content:''},finish_reason:'SAFETY'}]}]){
  assert.throws(()=>summaryText(response),e=>e.code==='SUMMARY_BLOCKED'&&!e.retryable&&!e.message.includes('请重试'));
 }
 const messages=[{role:'user',content:'当前请求'},...pair('big','中'.repeat(60000)),...pair('latest','最新')];let count=0;
 /* segments：provider 拒绝 → 段级降级占位，不抛出、不卡会话 */
 const scoped=await compact({messages,maxOutput:smallOutput,archive:async m=>'ctx-scoped',summarize:async()=>{count++;throw Object.assign(new Error('provider rejection'),{code:'CONTENT_BLOCKED'});}});
 assert.equal(count,1);
 assert.ok(scoped.messages.some(m=>m._context==='ctx-scoped'&&m.content.includes('未能整理成记忆')));
});

test('session compaction preserves identity and complete role-labelled context while archiving only selected messages',async()=>{
 const messages=[{role:'system',content:'当前身份：小岚；长期记忆：用户喜欢天文。'},
   {role:'user',content:'我问的是月亮，不是太阳。'},...pair('earlier','资料'.repeat(30000)),
   {role:'assistant',content:'我刚才混淆了两个天体。'},...pair('latest','最新资料'),{role:'user',content:'请继续'}];
 const before=JSON.stringify(messages);let input,archived;
 const out=await compact({messages,mode:'session',maxOutput:smallOutput,archive:async m=>{archived=m;return 'ctx-self';},summarize:async m=>{input=m;return result('用户问月亮；我曾混淆太阳，现已更正。');}});
 assert.deepEqual(input.slice(0,-1),wireMessages(messages));assert.equal(input.at(-1).role,'system');
 assert.match(input.at(-1).content,/ALONGSIDE_SESSION_SUMMARY_V1/);assert.match(input.at(-1).content,/不是用户新发言/);
  assert.match(input.at(-1).content,/想法变迁与正文转向/);assert.match(input.at(-1).content,/不重复整理或再次压缩已有摘要/);assert.match(input.at(-1).content,/不推断用户心理/);
 const targets=JSON.parse(input.at(-1).content.split('\n').at(-1));assert.deepEqual(archived,targets.map(t=>messages[t.message_index]));
 const memory=out.messages.find(m=>m._context);assert.equal(memory.role,'assistant');assert.match(memory.content,/“我”指助手/);
 assert.ok(out.messages.some(m=>m.content==='请继续'));assert.ok(out.messages.some(m=>m.tool_call_id==='latest'));
 assert.equal(JSON.stringify(messages),before);groups(out.messages);
});
test('session summaries stay verbatim as context, never selected again; conservatively oversized sessions are submitted intact',async()=>{
 const old={role:'assistant',content:'先前整理',_context:'ctx-old',_contextVersion:3};
 const messages=[{role:'system',content:'同一陪伴者'},old,{role:'user',content:'当前任务'},...pair('big','中'.repeat(60000)),...pair('last','最新')];
 const out=await compact({messages,mode:'session',maxOutput:smallOutput,archive:async m=>{assert.ok(!m.includes(old));return 'ctx-new';},summarize:async m=>{assert.ok(m.some(x=>x.content==='先前整理'));return result('新整理');}});
 assert.ok(out.messages.includes(old));
 const oversized=[{role:'system',content:'身份与长期记忆'}, {role:'user',content:'当前任务'},...pair('too-big','中'.repeat(500000)),...pair('last','最新')];
 let attempts=0;
 const recovered=await compact({messages:oversized,mode:'session',archive:async()=> 'ctx-recovered',summarize:async input=>{attempts++;assert.deepEqual(input.slice(0,-1),wireMessages(oversized));return result('完整历史整理成功');}});
 assert.equal(attempts,1);assert.ok(recovered.changed);
 attempts=0;const providerError=Object.assign(new Error('provider context length exceeded'),{status:400});
 await assert.rejects(compact({messages:oversized,mode:'session',archive:()=>assert.fail('failed requests must not archive'),summarize:async input=>{attempts++;assert.deepEqual(input.slice(0,-1),wireMessages(oversized));throw providerError;}}),e=>e===providerError);
 assert.equal(attempts,1);
 let count=0;await assert.rejects(compact({messages,mode:'session',maxOutput:smallOutput,archive:()=>assert.fail(),summarize:async()=>{count++;return {choices:[{message:{content:''},finish_reason:'content_filter'}]};}}),e=>e.code==='SUMMARY_BLOCKED');assert.equal(count,1);
});

test('summary diagnostics retain structured transport evidence without response prose',async()=>{
 const {readSummaryResponse}=require('../../alongside-context');
 const privateText='PRIVATE USER TEXT AND SECRET sk-private';
 for(const [status,body,signal] of [
  [400,{error:{code:'1301',type:'moderation',message:'敏感内容 '+privateText}},'error'],
  [200,{error:{code:'CONTENT_BLOCKED',message:privateText}},'error'],
  [200,{choices:[{finish_reason:'SAFETY',message:{content:privateText}}]},'finish_reason'],
  [200,{choices:[{finish_reason:'stop',message:{refusal:privateText}}]},'refusal']]){
  let caught;try{summaryText(await readSummaryResponse(new Response(JSON.stringify(body),{status,headers:{'x-request-id':'req-example-123'}})));}catch(e){caught=e;}
  assert.equal(caught.code,'SUMMARY_BLOCKED');const d=caught.summaryDiagnostic;
  assert.equal(d.http_status,status);assert.equal(d.request_id,'req-example-123');assert.equal(d.blocked_signal,signal);
  assert.equal(d.stage,status===400?'http_error':'response_json');assert.ok(!JSON.stringify(d).includes(privateText));
 }
 await assert.rejects(readSummaryResponse(new Response('sensitive content '+privateText,{status:403})),e=>e.summaryDiagnostic.blocked_signal==='http_body_keyword'&&!JSON.stringify(e.summaryDiagnostic).includes(privateText));
 await assert.rejects(readSummaryResponse(new Response('<html>'+privateText,{status:502})),e=>e.summaryDiagnostic.http_status===502&&e.summaryDiagnostic.response_format==='non_json');
 await assert.rejects(readSummaryResponse(new Response(privateText,{status:200})),e=>e.summaryDiagnostic.stage==='response_json'&&!JSON.stringify(e.summaryDiagnostic).includes(privateText));
});

test('summary diagnostics keep the upstream status, not only the bridge-mapped one',async()=>{
  /* Regression (2026-11-07): 「整理失败（HTTP 502）」 was all the user saw because the bridge
     maps every upstream failure to 502. Keep the real upstream code in the diagnostic. */
  const {readSummaryResponse}=require('../../alongside-context');
  const res=new Response(JSON.stringify({error:'兼容接口服务端故障（HTTP 503），稍后重试。',status:502,upstream_status:503}),{status:502});
  await assert.rejects(()=>readSummaryResponse(res),e=>{
    assert.equal(e.summaryDiagnostic.http_status,502);
    assert.equal(e.summaryDiagnostic.upstream_status,503,'upstream code must survive');
    return true;
  });
});

test('compaction records HTTP refusal metadata once without archive or retry',async()=>{
 const {readSummaryResponse}=require('../../alongside-context');const logs=[];let calls=0;
 /* 2026-10-06：segments 模式 blocked 段降级——诊断仍上报（onSummaryError），不重试、不 archive，
    但用占位记忆推进压缩而非抛出卡死会话；session 模式仍抛 SUMMARY_BLOCKED（见上）。 */
 const out=await compact({messages:[{role:'user',content:'task'},...pair('old','中'.repeat(60000)),...pair('new','recent')],maxOutput:smallOutput,
 archive:async m=>'ctx-http',onSummaryError:d=>logs.push(d),summarize:async()=>{calls++;return readSummaryResponse(new Response(JSON.stringify({error:{code:'CONTENT_BLOCKED'}}),{status:400,headers:{'x-request-id':'req-test'}}));}});
 assert.equal(calls,1);assert.equal(logs.length,1);assert.equal(logs[0].http_status,400);assert.equal(logs[0].provider_code,'CONTENT_BLOCKED');assert.equal(logs[0].request_id,'req-test');
 const mem=out.messages.find(m=>m._context==='ctx-http');
 assert.ok(mem&&mem.content.includes('未能整理成记忆'),'blocked 段应有占位记忆');
 assert.ok(out.changed);
});

test('whole-turn withdrawal revokes archives, invalidates views, restores roles, and preserves independent blocking',async()=>{
 const db=new DatabaseSync(':memory:'),routes=new Map();let busy=false;
 try{
  db.exec(`CREATE TABLE notes(user TEXT,note_uid TEXT,session TEXT);INSERT INTO notes VALUES('alice','n','s');CREATE TABLE state(key TEXT,value TEXT);CREATE TABLE messages(id INTEGER PRIMARY KEY,user TEXT,session TEXT,role TEXT,text TEXT,turn_id TEXT);INSERT INTO messages VALUES(1,'alice','s','user','withdraw me','t'),(2,'alice','s','assistant','tool call','t'),(3,'alice','s','tool','tool result','t'),(4,'alice','s','assistant','answer','t'),(5,'alice','s','user','keep me','keep');`);
  const store=installContext({db,route:(m,p,f)=>routes.set(m+' '+p,f),readBody:async b=>JSON.stringify(b),json:(_r,status,data)=>({status,data}),isBusy:()=>busy});
  const api=(method,suffix,body={},USER='alice')=>{const u=new URL('http://test/api/context'+suffix);return routes.get(method+' '+u.pathname)({USER,u,req:body,res:{setHeader(){}}});};
  const scope={note_uid:'n',session:'s'},arch=store.archive('alice','n','chat:s',[{role:'user',content:'withdraw me'}]);
  assert.equal((await api('POST','/view',{...scope,version:0,last_id:5,messages:[{role:'assistant',content:'summary of withdraw me',_context:arch,_contextVersion:3}]})).status,200);
  busy=true;assert.equal((await api('POST','/turn',{...scope,turn_id:'t',withdrawn:true,expected_version:0})).status,409);busy=false;
  assert.equal((await api('POST','/turn',{...scope,turn_id:'t',withdrawn:true,expected_version:0},'bob')).status,409);
  assert.equal((await api('POST','/turn',{...scope,turn_id:'t',withdrawn:true,expected_version:0})).status,200);
  let loaded=(await api('GET','?note_uid=n&session=s')).data;
  assert.equal(loaded.epoch,1);assert.deepEqual(loaded.history,[]);assert.deepEqual(loaded.messages.map(m=>m.text),['keep me']);
  assert.throws(()=>store.read('alice','n','chat:s',arch),/不存在/);
  assert.equal((await api('POST','/archive',{...scope,expected_epoch:0,messages:[{role:'user',content:'stale archive'}]})).status,409);
  assert.equal((await api('POST','/view',{...scope,version:loaded.version,expected_epoch:0,last_id:5,messages:[{role:'user',content:'stale summary'}]})).status,409);
  assert.equal((await api('POST','/turn',{...scope,turn_id:'t',withdrawn:false,expected_version:0})).status,409);
  assert.equal((await api('POST','/turn',{...scope,turn_id:'t',withdrawn:false,expected_version:1})).status,200);
  loaded=(await api('GET','?note_uid=n&session=s')).data;assert.equal(loaded.messages.length,5);assert.deepEqual(loaded.history,[]);
  const newArchive=store.archive('alice','n','chat:s',[{role:'user',content:'withdraw me'}]);assert.notEqual(arch,newArchive);assert.ok(store.read('alice','n','chat:s',newArchive).text.includes('withdraw me'));
  await api('POST','/exclude-turn',{...scope,turn_id:'t'});
  await api('POST','/turn',{...scope,turn_id:'t',withdrawn:true,expected_version:2});
  const restored=await api('POST','/turn',{...scope,turn_id:'t',withdrawn:false,expected_version:3});assert.equal(restored.data.blocked,true);
  assert.deepEqual((await api('GET','?note_uid=n&session=s')).data.messages.map(m=>m.text),['keep me']);
  assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n,5);
  createContextStore(db);assert.equal(db.prepare('SELECT blocked FROM context_turn_controls WHERE turn_id=?').get('t').blocked,1);
 }finally{db.close();}
});

test('blocked segments degrade instead of voiding the whole round, and parallel summarization keeps order and call budget',async()=>{
 /* Windows 事故（2026-10-15）：长篇共读+亲密关系会话的某个分段被压缩模型稳定判为
    内容拦截（HTTP 422 CONTENT_BLOCKED）。旧实现第二次 catch 里 `!e.retryable` 直接抛，
    整轮归档作废 → backlog 一点都不缩 → 每轮重新整理同一段又被拒，前后台永久停在
    “正在整理阅读记忆”。降级必须让该段用占位记忆顶替、其余段照常归档。 */
 const blocked=()=>Object.assign(new Error('模型服务触发内容安全拦截，本轮未完成。'),{status:422,code:'CONTENT_BLOCKED',retrySafe:false});
 const messages=[{role:'system',content:'身份'},{role:'user',content:'早期'+'中'.repeat(60000)},...pair('p1','甲'.repeat(60000)),...pair('p2','乙'.repeat(60000)),{role:'user',content:'当前问题'}];
 const archived=[];
 const out=await compact({messages,maxOutput:2048,window:100000,budget:20000,historyOnly:true,maxCalls:12,concurrency:1,
   archive:async selected=>{archived.push(selected.length);return 'ctx-blocked-'+archived.length;},
   summarize:async()=>{throw blocked();}});
 assert.ok(archived.length>=1,'blocked segments must still archive so the backlog shrinks');
 const memory=out.messages.find(m=>m._context);
 assert.match(memory.content,/内容安全机制未能整理成记忆/,'blocked segment must be replaced by an explicit placeholder');
 assert.ok(out.changed);
 /* 每一轮的摘要都必须是占位记忆，不能把被拒原文当成“已整理”的正文留在上下文里。 */
 for(const m of out.messages.filter(x=>x._context))assert.match(m.content,/内容安全机制未能整理成记忆/);
 /* session 模式没有独立归档可供回查，被拦的段不能伪装成“已整理”：必须仍然抛出。 */
 await assert.rejects(compact({messages,mode:'session',maxOutput:2048,window:100000,archive:()=>assert.fail('session blocked must not archive'),summarize:async()=>{throw blocked();}}),e=>e.code==='SUMMARY_BLOCKED');

 /* 有界并发：结果按段序回填，且并发度受配置上限约束。
    真实事故里单个分段上限 100KB、5 段就要 100+ 秒，因此这里构造多段负载。 */
 const segs=[{role:'system',content:'身份'},...pair('s1','一'.repeat(60000)),...pair('s2','二'.repeat(60000)),...pair('s3','三'.repeat(60000)),...pair('s4','四'.repeat(60000)),{role:'user',content:'当前'}];
 const order=[];let concurrent=0,peak=0,segments=0;
 const run=async concurrency=>{concurrent=0;peak=0;order.length=0;segments=0;
   const res=await compact({messages:segs,maxOutput:2048,window:100000,budget:500000,historyOnly:true,maxCalls:12,concurrency,
     archive:async()=>'ctx-par',
     summarize:async(input)=>{segments++;concurrent++;peak=Math.max(peak,concurrent);
       /* 确定性桩：摘要内容只由输入片段决定，便于比较串行/并发的段序是否一致。 */
       const tag=(input[1].content.match(/片段 (\d+)/)?.[1])||'x';
       await new Promise(r=>setTimeout(r,5));concurrent--;order.push(tag);return result('段'+tag+'记忆');}});
   return {peak,mem:res.messages.filter(m=>m._context).map(m=>m.content).join('\n')};};
 const four=await run(4);
 assert.ok(four.peak<=4,'并发度不得超过配置上限');
 assert.ok(four.peak>=1,'至少进行一次段整理');
 /* 段序回填：并发下的摘要顺序必须与串行一致（同一批输入结果相同）。 */
 const serial=await run(1);
 assert.equal(four.mem,serial.mem,'并发与串行必须产出相同的段顺序');
 /* 任一并发段失败时整轮不得归档；已启动的兄弟请求可以完成，但其结果不能泄漏到下一轮。 */
 let active=0,peakFailure=0,archivedOnFailure=0;
 await assert.rejects(compact({messages:segs,maxOutput:2048,window:100000,budget:500000,historyOnly:true,maxCalls:12,concurrency:4,
   archive:async()=>{archivedOnFailure++;},
   summarize:async(input)=>{active++;peakFailure=Math.max(peakFailure,active);await new Promise(r=>setTimeout(r,3));active--;if(input[1].content.includes('片段 2'))throw Object.assign(new Error('provider failed'),{retryable:false});return result('ok');}}),/provider failed/);
 assert.equal(archivedOnFailure,0,'并发摘要失败时必须阻止归档');
 assert.ok(peakFailure>1,'失败测试必须覆盖并发中的兄弟请求');
});

test('hysteresis prevents consecutive-turn re-compaction under both token pressure and count pressure',async()=>{
  /* Token pressure: once triggered above 90%, compact must push usage well below trigger
     (to targetRatio ~65%) so several subsequent turns do not immediately re-trigger compaction. */
  const win=200000, maxOut=16384, lim=budget(maxOut,win); // ~150,848
  const turn=(i,chars=4500)=>[{role:'user',content:'第'+i+'轮问题'+'甲'.repeat(chars)},{role:'assistant',content:'第'+i+'轮回复'+'乙'.repeat(chars)}];
  let msgs=[{role:'system',content:'sys'}];
  for(let i=0;i<8;i++)msgs.push(...turn(i)); // ~145k tokens > 0.9*lim (~135.7k)
  assert.ok(estimate(wireMessages(msgs))>lim*0.9,'precondition: above trigger threshold');
  const first=await compact({messages:msgs,window:win,maxOutput:maxOut,ratio:0.9,budget:100000,
    archive:async()=>'ctx-hyst-1',summarize:async()=>result('精简记忆。')});
  assert.ok(first.changed);
  const afterFirst=estimate(wireMessages(first.messages));
  assert.ok(afterFirst<=lim*0.72,'must leave wide headroom below 90% trigger, got '+(afterFirst/lim).toFixed(2));
  /* Adding two more normal turns must NOT re-trigger compaction. */
  const nextTurns=[...first.messages,...turn(8,1500),...turn(9,1500)];
  assert.equal(plan(nextTurns,[],maxOut,win,1000,0.9,100000),null,'subsequent turns should not re-trigger compaction');

  /* Count pressure: triggering above 950 messages must drop to ~70% (<=665), not 949. */
  const countMsgs=[{role:'system',content:'sys'},...Array.from({length:480},(_,i)=>[{role:'user',content:'q'+i},{role:'assistant',content:'a'+i}]).flat()];
  assert.ok(countMsgs.length>950);
  const countOut=await compact({messages:countMsgs,archive:async()=>'ctx-hyst-cnt',summarize:async()=>result('条数记忆。')});
  assert.ok(countOut.changed);
  assert.ok(countOut.messages.length<=700,'count hysteresis must leave headroom, got '+countOut.messages.length);
  const afterMore=[...countOut.messages,{role:'user',content:'q480'},{role:'assistant',content:'a480'}];
  assert.equal(plan(afterMore,[]),null,'next turn after count compaction must not re-trigger');
});

test('small older tool calls do not starve token compaction under token pressure',async()=>{
  /* Regression: a single tiny older tool call previously caused plan() to select ONLY that
     tool call and ignore bulky earlier prose turns, leaving token usage above the trigger. */
  const win=200000, maxOut=16384;
  const msgs=[
    {role:'system',content:'sys'},
    {role:'user',content:'早期长文'+'甲'.repeat(35000)},
    {role:'assistant',content:'早期长答'+'乙'.repeat(35000)},
    ...pair('tiny-old','小结果'),
    {role:'user',content:'近轮1'},{role:'assistant',content:'近答1'},
    ...pair('latest','最新工具'),
    {role:'user',content:'当前问题'}
  ];
  const indices=plan(msgs,[],maxOut,win,1000,0.9,100000);
  assert.ok(Array.isArray(indices)&&indices.length>2,'must fall through from tiny olderTool to earlier prose units');
  assert.ok(indices.includes(1),'earlier bulky prose turn must be included when olderTools is tiny');
  const out=await compact({messages:msgs,window:win,maxOutput:maxOut,ratio:0.9,budget:100000,archive:async()=>'ctx-fallthrough',summarize:async()=>result('精简记忆。')});
  assert.ok(estimate(wireMessages(out.messages))<=budget(maxOut,win)*0.75,'must compact down to healthy headroom');
});

test('compact 在条数与 token 同时超限时，条数达标但 token 仍超限不会提前返回', async () => {
  const win = 50000, maxOut = 4096, lim = budget(maxOut, win);
  const msgs = [{ role: 'system', content: 'sys' }];
  for (let i = 0; i < 6; i++) msgs.push({ role: 'user', content: 'u' + i }, { role: 'assistant', content: 'a' + i });
  msgs.push({ role: 'user', content: '大'.repeat(6000) }, { role: 'assistant', content: '答'.repeat(6000) });
  msgs.push({ role: 'user', content: 'recent1' }, { role: 'assistant', content: 'recentA1' }, { role: 'user', content: 'latest' });
  const res = await compact({
    messages: msgs,
    maxOutput: maxOut,
    window: win,
    maxMessages: 60,
    summaryBudget: false,
    archive: async () => 'ctx-count-and-token',
    summarize: async () => result('short'),
  });
  const after = res.messages.reduce((n, m) => n + wireEstimate(m), 0);
  assert.ok(after <= lim, 'after tokens should be within budget: ' + after + ' <= ' + lim);
});
