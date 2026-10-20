'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {createContextStore,installContext}=require('../../alongside-context-store.js');
const original=[{role:'user',content:'原文 😀',extra:{precise:'1.000',empty:[]}},
  {role:'assistant',content:null,tool_calls:[{id:'call',type:'function',function:{name:'read',arguments:'{}'},extra_content:{signature:'opaque'}}]},
  {role:'tool',tool_call_id:'call',content:[{type:'text',text:'exact source'}]}];
const summary=(id,content='摘要')=>({role:'user',content,_context:id,_contextVersion:3,extra:{unicode:'中文',empty:null}});
const body=(db,id)=>db.prepare('SELECT body FROM context_archives WHERE id=?').get(id).body;
function fixture(t){const db=new DatabaseSync(':memory:');t.after(()=>db.close());return {db,store:createContextStore(db)};}
const invalid=(fn,status=400)=>assert.throws(fn,e=>e.status===status);

test('paging repeatedly flattens exact summaries, deduplicates by existing hash and retains every original archive',t=>{
  const {db,store}=fixture(t),archive=m=>store.archive('alice','note','chat:s',m);
  const child=archive(original),sourceBody=JSON.stringify(original);
  const a=summary(child,'first'),b={...summary(child,'second'),role:'assistant'},c=summary(child,'third');
  const root=store.archive('alice','note','chat:s',[a],{paging:true});
  const second=store.archive('alice','note','chat:s',[b],{paging:true,previous:root});
  const third=store.archive('alice','note','chat:s',[c],{paging:true,previous:second});
  assert.equal(body(db,third),JSON.stringify([a,b,c]));
  assert.equal(body(db,child),sourceBody);assert.equal(body(db,root),JSON.stringify([a]));
  assert.equal(body(db,second),JSON.stringify([a,b]));
  assert.equal(store.archive('alice','note','chat:s',[b],{paging:true,previous:root}),second);
  assert.equal(store.archive('alice','note','chat:s',[a,b,c],{paging:true}),third);
  assert.equal(db.prepare('SELECT count(*) n FROM context_archives').get().n,4);
  assert.equal(db.prepare('SELECT count(*) n FROM context_paging_roots').get().n,3);
  assert.equal(third,'ctx-'+crypto.createHash('sha256').update(JSON.stringify(['alice','note','chat:s',JSON.stringify([a,b,c]),0])).digest('hex'));
  invalid(()=>store.archive('alice','note','chat:s',[summary(second)],{paging:true}));
  assert.deepEqual(original,JSON.parse(sourceBody));
});

test('paging requires valid nonrevoked owned children and tagged previous roots in the same scope',t=>{
  const {db,store}=fixture(t),child=store.archive('alice','note','chat:s',original),s=summary(child);
  const root=store.archive('alice','note','chat:s',[s],{paging:true});
  for(const [user,uid,scope] of [['bob','note','chat:s'],['alice','other','chat:s'],['alice','note','task:s']]){
    invalid(()=>store.archive(user,uid,scope,[s],{paging:true}));
    invalid(()=>store.archive(user,uid,scope,[s],{paging:true,previous:root}),404);
  }
  invalid(()=>store.archive('alice','note','chat:s',[s],{paging:true,previous:child}),404);
  invalid(()=>store.archive('alice','note','chat:s',[s],{paging:true,previous:'missing'}),404);
  for(const m of [summary(''),summary(' '),summary('missing'),{...s,_contextVersion:2},{role:'user',content:'locator'}])
    invalid(()=>store.archive('alice','note','chat:s',[m],{paging:true}));
  for(const options of [null,true,[],{paging:1},{paging:'true'},{previous:root},{paging:true,previous:0},{paging:true,previous:''}])
    invalid(()=>store.archive('alice','note','chat:s',[s],options));
  invalid(()=>store.archive('alice','note','chat:s',[],{paging:true}));
  db.prepare('INSERT INTO context_revoked_archives VALUES(?)').run(root);
  invalid(()=>store.archive('alice','note','chat:s',[s],{paging:true,previous:root}),404);
  db.prepare('INSERT INTO context_revoked_archives VALUES(?)').run(child);
  invalid(()=>store.archive('alice','note','chat:s',[s],{paging:true}));
  assert.equal(db.prepare('SELECT count(*) n FROM context_archives').get().n,2);
});

test('normal archives remain exact and untagged, including dedup promotion for paging',t=>{
  const {db,store}=fixture(t),child=store.archive('alice','note','chat:s',original);
  assert.equal(store.archive('alice','note','chat:s',original,{paging:false,previous:null}),child);
  const s=summary(child),normal=store.archive('alice','note','chat:s',[s]);
  assert.equal(db.prepare('SELECT count(*) n FROM context_paging_roots').get().n,0);
  invalid(()=>store.archive('alice','note','chat:s',[s],{paging:true,previous:normal}),404);
  assert.equal(store.archive('alice','note','chat:s',[s],{paging:true}),normal);
  assert.equal(db.prepare('SELECT count(*) n FROM context_paging_roots').get().n,1);
  assert.equal(body(db,child),JSON.stringify(original));
});

test('partial pages expose intersecting summary source IDs even when the JSON header is outside the page',t=>{
  const {db,store}=fixture(t),child=store.archive('alice','note','chat:s',original);
  const messages=[summary(child,'中😀'.repeat(9000)),{...summary(child,'last'),role:'assistant'}];
  const root=store.archive('alice','note','chat:s',messages,{paging:true});
  const partial=store.read('alice','note','chat:s',root,12000);
  assert.equal(partial.source_spans.length,1);assert.equal(partial.source_spans[0]._context,child);
  assert.equal(partial.source_spans[0]._contextVersion,3);assert.equal(partial.source_spans[0].message_index,0);
  let text='',offset=0;do{const page=store.read('alice','note','chat:s',root,offset);text+=page.text;offset=page.next;}while(offset!==null);
  assert.equal(text,JSON.stringify(messages));
  const end=store.read('alice','note','chat:s',root,body(db,root).length);assert.equal(end.text,'');assert.deepEqual(end.source_spans,[]);
  invalid(()=>store.read('alice','note','chat:s',root,0.5));
  assert.deepEqual(JSON.parse(store.read('alice','note','chat:s',partial.source_spans[0]._context).text),original);
});

test('flattened body limit and quota failures leave prior archives and root tags intact',t=>{
  const {db,store}=fixture(t),child=store.archive('alice','note','chat:s',original);
  const root=store.archive('alice','note','chat:s',[summary(child,'x'.repeat(5*1024*1024))],{paging:true});
  invalid(()=>store.archive('alice','note','chat:s',[summary(child,'y'.repeat(4*1024*1024))],{paging:true,previous:root}),413);
  // Synthetic quota occupancy in an isolated database; no user data is accessed.
  db.prepare('INSERT INTO context_archives VALUES(?,?,?,?,?,?)').run('quota','alice','other','task:s','x'.repeat(251*1024*1024),0);
  assert.throws(()=>store.archive('alice','note','chat:s',[summary(child)],{paging:true,previous:root}),e=>e.status===413&&/256MB.*未删除原文/.test(e.message));
  assert.equal(db.prepare('SELECT count(*) n FROM context_paging_roots').get().n,1);
  assert.equal(body(db,child),JSON.stringify(original));assert.ok(body(db,root).includes(child));
});

test('archive route validates options, permits shelf-owned legacy aliases, and preserves epoch and view CAS guards',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());const routes=new Map();
  db.exec(`CREATE TABLE notes(user TEXT,note_uid TEXT,bookshelf_uid TEXT,session TEXT);
    INSERT INTO notes VALUES('alice','old','shelf','s'),('alice','current','shelf','s'),('alice','foreign','elsewhere','s'),('bob','bobnote','shelf','s');
    CREATE TABLE bookshelves(user TEXT,bookshelf_uid TEXT,session TEXT);INSERT INTO bookshelves VALUES('alice','shelf','s');
    CREATE TABLE state(key TEXT,value TEXT);
    CREATE TABLE messages(id INTEGER PRIMARY KEY,user TEXT,session TEXT,role TEXT,text TEXT,turn_id TEXT);
    INSERT INTO messages VALUES(1,'alice','s','user','untouched','turn');`);
  const store=installContext({db,route:(m,p,f)=>routes.set(m+' '+p,f),readBody:async b=>JSON.stringify(b),json:(_r,status,data)=>({status,data})});
  const api=(path,body)=>routes.get('POST /api/context'+path)({USER:'alice',req:{note_uid:'current',session:'s',...body},res:{setHeader(){}}});
  const child=store.archive('alice','old','chat:s',original),s=summary(child);
  const legacy=store.archive('alice','old','chat:s',[s],{paging:true});
  const response=await api('/archive',{messages:[s],paging:true,previous:legacy});assert.equal(response.status,200);
  assert.equal(body(db,response.data.id),JSON.stringify([s,s]));
  for(const options of [{paging:'true'},{paging:null},{previous:0},{previous:false},{previous:''},{previous:legacy}])assert.equal((await api('/archive',{messages:[s],...options})).status,400);
  const foreign=store.archive('alice','foreign','chat:s',original),bob=store.archive('bob','bobnote','chat:s',original);
  for(const id of [foreign,bob])assert.equal((await api('/archive',{messages:[summary(id)],paging:true})).status,400);
  assert.equal((await api('/archive',{messages:original})).status,200);
  const view={version:0,last_id:1,messages:[s]};assert.equal((await api('/view',view)).status,200);assert.equal((await api('/view',view)).status,409);
  for(const marker of [{...s,_contextPaged:false},{...s,_contextPaged:'true'},{...s,_contextPaged:true}])assert.equal((await api('/view',{version:1,last_id:1,messages:[marker]})).status,400);
  const marker={role:'user',content:'history index',_context:response.data.id,_contextVersion:3,_contextPaged:true};
  assert.equal((await api('/view',{version:1,last_id:1,messages:[marker,marker]})).status,400);
  assert.equal((await api('/view',{version:1,last_id:1,messages:[marker]})).status,200);
  store.invalidate('alice','shelf','s');
  assert.equal((await api('/archive',{messages:[s],paging:true,previous:response.data.id,expected_epoch:0})).status,409);
  assert.equal((await api('/archive',{messages:[s],paging:true,previous:response.data.id,expected_epoch:1})).status,404);
  assert.equal((await api('/archive',{messages:original,expected_epoch:1})).status,200);
  assert.equal(db.prepare('SELECT text FROM messages WHERE id=1').get().text,'untouched');
});
