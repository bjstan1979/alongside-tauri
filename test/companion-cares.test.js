'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {DatabaseSync}=require('node:sqlite');

test('authorized cares: real bridge/SQLite isolation, CAS, privacy and validation',async t=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-cares-'));
  for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.js$/.test(f)))fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const base='http://127.0.0.1:'+port,token='cares-owner';
  let child,logs='',db;
  t.after(async()=>{db?.close();if(child&&child.exitCode===null){const done=once(child,'exit');child.kill();await done;}fs.rmSync(tmp,{recursive:true,force:true});});
  child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:''},stdio:['ignore','ignore','pipe']});
  child.stderr.on('data',x=>{logs+=x;});
  const api=async(url,body,auth=token,raw=false)=>{
    const r=await fetch(base+'/api/'+url,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:raw?body:JSON.stringify(body)});
    return {status:r.status,data:await r.json()};
  };
  for(let i=0;;i++){
    if(await api('session').then(r=>r.status===200).catch(()=>false))break;
    assert.ok(i<100,'bridge startup: '+logs);await new Promise(r=>setTimeout(r,50));
  }
  db=new DatabaseSync(path.join(tmp,'alongside.db'));
  const make=async(title,auth=token,shelf)=>{const r=await api('notes',{title,session:'input-'+title,content_md:'# '+title,...(shelf?{bookshelf_uid:shelf}:{})},auth);assert.equal(r.status,200);return r.data;};
  const a=await make('A'),b=await make('B'),same=await make('A topic',token,a.bookshelf_uid);
  const other=(await api('users',{name:'care_other'})).data.token,c=await make('C',other);
  const read=(n,auth=token)=>api('companion-cares?note_uid='+n.note_uid,undefined,auth);
  const put=(n,version,extra={},auth=token)=>api('companion-cares',{note_uid:n.note_uid,action:'upsert',expected_version:version,confirmed:true,title:'关心面试',...extra},auth);
  const del=(n,version,uid,auth=token)=>api('companion-cares',{note_uid:n.note_uid,action:'delete',expected_version:version,care_uid:uid},auth);
  assert.equal((await read(a)).data.version,0);assert.deepEqual((await read(a)).data.cares,[]);
  assert.equal((await read(a,other)).status,404);assert.equal((await put(a,0,{},other)).status,404);
  await api('companion-memory',{note_uid:a.note_uid,content:'unchanged incumbent',expected_version:0});
  const memoryBefore=db.prepare('SELECT * FROM bookshelf_memories').all(),revisionsBefore=db.prepare('SELECT * FROM bookshelf_memory_revisions').all();
  for(const confirmed of [undefined,false,'true',1,null])assert.equal((await put(a,0,{confirmed})).status,400);
  const msg=async(n,auth=token,extra={})=>{const r=await api('messages',{session:n.session,role:'user',text:'面试',turn_id:'turn-'+n.session,...extra},auth);assert.equal(r.status,200);return r.data.id;};
  const source=await msg(a),foreign=await msg(b),otherSource=await msg(c,other);
  const invalidSources=['tool','system','assistant'].map(role=>Number(db.prepare('INSERT INTO messages(user,session,role,text,tool_calls_json) VALUES(?,?,?,?,?)')
    .run('owner',a.session,role,role==='assistant'?'tool call':'hidden',role==='assistant'?'[]':null).lastInsertRowid));
  invalidSources.push(Number(db.prepare("INSERT INTO messages(user,session,role,text) VALUES(?,?,'user','')").run('owner',a.session).lastInsertRowid));
  for(const id of [foreign,otherSource,999999,...invalidSources])assert.equal((await put(a,0,{source_message_id:id})).status,400);
  const historical='historical-a';
  db.prepare('INSERT INTO context_scope_bindings(user,session,bookshelf_uid) VALUES(?,?,?)').run('owner',historical,a.bookshelf_uid);
  const history=Number(db.prepare("INSERT INTO messages(user,session,role,text,turn_id) VALUES(?,?,'user',?,?)").run('owner',historical,'archived interview','turn-'+historical).lastInsertRowid);
  let saved=await put(a,0,{description:'d',next_step:'n',source_message_id:history,last_mentioned_at:'2026-01-02T03:04:05.000Z'});
  assert.equal(saved.status,200);assert.equal(saved.data.version,1);const uid=saved.data.care_uid;
  assert.equal(saved.data.cares[0].source_message_id,history);assert.ok(saved.data.cares[0].confirmed_at);
  assert.deepEqual((await read(same)).data.cares,saved.data.cares);assert.deepEqual((await read(b)).data.cares,[]);
  assert.equal((await put(a,0,{care_uid:uid})).status,409);
  assert.equal((await put(b,0,{care_uid:uid,source_message_id:source})).status,400);
  assert.equal((await del(b,0,uid)).status,404);assert.equal((await del(a,1,uid,other)).status,404);
  // Shelf and topical exclusions both prohibit source attribution, including
  // an existing care whose source was excluded after initial confirmation.
  const exclude=db.prepare('INSERT INTO context_excluded_turns(user,note_uid,session,turn_id,created_at) VALUES(?,?,?,?,?)');
  exclude.run('owner',same.note_uid,historical,'turn-'+historical,Date.now());
  assert.equal((await put(a,1,{care_uid:uid})).status,400);
  db.prepare('DELETE FROM context_excluded_turns').run();
  exclude.run('owner',a.bookshelf_uid,a.session,'turn-'+a.session,Date.now());
  assert.equal((await put(a,1,{source_message_id:source})).status,400);
  db.prepare('DELETE FROM context_excluded_turns').run();
  for(const extra of [{source_message_id:String(source)},{source_message_id:{}},{title:{}},{title:''},{title:' '.repeat(3)},
    {title:'x'.repeat(201)},{description:'x'.repeat(2001)},{next_step:'x'.repeat(1001)},{description:null},{next_step:[]},
    {status:'unknown'},{status:{}},{expected_version:'1'},{expected_version:1.5},{expected_version:-1},{expected_version:Number.MAX_SAFE_INTEGER},
    {care_uid:{}},{care_uid:'bad'},{last_mentioned_at:{}},{last_mentioned_at:'2026-02-30T00:00:00.000Z'},
    {last_mentioned_at:'bad'},{tool_name:'model'},{bookshelf_uid:b.bookshelf_uid},{changes:{title:'danger'}}]){
    assert.equal((await put(a,1,extra)).status,400,JSON.stringify(extra));
  }
  for(const raw of ['null','[]','1','"text"','{','{"__proto__":{"x":1}}','{"constructor":{"prototype":{}}}'])assert.equal((await api('companion-cares',raw,token,true)).status,400);
  assert.equal((await api('companion-cares',' '.repeat(32769),token,true)).status,413);
  assert.equal((await api('companion-cares?note_uid=bad')).status,400);
  // Two independently submitted writes using one snapshot cannot both commit.
  const race=await Promise.all([put(a,1,{care_uid:uid,status:'paused'}),put(a,1,{care_uid:uid,status:'resolved'})]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  assert.equal((await put(a,2,{care_uid:uid,source_message_id:source})).status,200);
  saved=await put(a,3,{care_uid:uid,title:'x'.repeat(200),description:'x'.repeat(2000),next_step:'x'.repeat(1000),source_message_id:null,last_mentioned_at:null,status:'resolved'});
  assert.equal(saved.status,200);assert.equal(saved.data.version,4);assert.equal(saved.data.cares[0].source_message_id,null);
  assert.equal((await del(a,3,uid)).status,409);assert.equal((await del(a,4,uid)).status,200);
  assert.equal(db.prepare('SELECT count(*) n FROM bookshelf_cares').get().n,0);
  assert.equal((await read(a)).data.version,5);assert.equal((await put(a,0)).status,409);assert.equal((await del(a,5,uid)).status,404);
  let version=5;
  for(let i=0;i<30;i++){const r=await put(a,version,{title:'care '+i});assert.equal(r.status,200);version=r.data.version;}
  assert.equal((await read(a)).data.cares.length,30);assert.equal((await put(a,version)).status,400);
  const first=(await read(a)).data.cares[0];
  assert.equal((await put(a,version,{care_uid:first.care_uid,status:'paused'})).status,200);version++;
  assert.equal((await del(a,version,first.care_uid)).status,200);version++;
  assert.equal((await put(a,version)).status,200);
  assert.deepEqual(db.prepare('SELECT * FROM bookshelf_memories').all(),memoryBefore);
  assert.deepEqual(db.prepare('SELECT * FROM bookshelf_memory_revisions').all(),revisionsBefore);
  // Additive ensure is idempotent and leaves cares/memory intact.
  const before=db.prepare('SELECT * FROM bookshelf_cares').all();
  require('../alongside-bookshelves').ensureBookshelves(db);
  assert.deepEqual(db.prepare('SELECT * FROM bookshelf_cares').all(),before);
  // Move notes out first, then the actual shelf delete erases all private rows
  // and the metadata ledger, without touching another shelf/user.
  const keep=await put(c,0,{},other);assert.equal(keep.status,200);
  for(const n of [a,same])assert.equal((await api('bookshelves/move-note',{note_uid:n.note_uid,target_bookshelf_uid:b.bookshelf_uid})).status,200);
  const shelf=db.prepare('SELECT version FROM bookshelves WHERE bookshelf_uid=?').get(a.bookshelf_uid);
  assert.equal((await api('bookshelves/delete',{bookshelf_uid:a.bookshelf_uid,expected_version:shelf.version})).status,200);
  for(const table of ['bookshelf_cares','bookshelf_care_versions'])assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE bookshelf_uid=?`).get(a.bookshelf_uid).n,0);
  assert.equal((await read(c,other)).data.cares.length,1);
  console.log('PASS real HTTP + SQLite: confirmation, source scope/exclusions, CAS race, boundaries, cap, hard delete, additive migration, memory preservation, shelf cleanup');
});
