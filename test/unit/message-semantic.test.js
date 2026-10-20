'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {installEmbed}=require('../../alongside-embed');
function harness(t,{enabled=true,hook,failed=false,failureStatus=401,minimal=false,consent=true}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'message-embed-'));
  fs.writeFileSync(path.join(root,'embedding.json'),JSON.stringify({model:'test-model',key:enabled?'x'.repeat(24):''}));
  const keys=['ALONGSIDE_EMBED_API_KEY','ALONGSIDE_EMBED_KEY_FILE','ALONGSIDE_EMBED_MODEL'];
  const env=keys.map(k=>process.env[k]);keys.forEach(k=>delete process.env[k]);
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE notes(user TEXT,note_uid TEXT,bookshelf_uid TEXT,session TEXT);
    INSERT INTO notes VALUES('alice','n','shelf','s'),('alice','other','other','other-s'),('bob','b','b','s');`);
  if(!minimal)db.exec(`CREATE TABLE bookshelves(user TEXT,bookshelf_uid TEXT);
    INSERT INTO bookshelves VALUES('alice','shelf'),('alice','other'),('bob','b');
    CREATE TABLE context_scope_bindings(user TEXT,session TEXT,bookshelf_uid TEXT);
    INSERT INTO context_scope_bindings VALUES('alice','old','shelf'),('bob','bob-old','shelf');
    CREATE TABLE context_excluded_turns(user TEXT,note_uid TEXT,session TEXT,turn_id TEXT);`);
  if(!minimal)db.exec(`CREATE TABLE messages(id INTEGER PRIMARY KEY,user TEXT,session TEXT,role TEXT,text TEXT,turn_id TEXT,created_at TEXT,tool_calls_json TEXT,tool_name TEXT,tool_call_id TEXT);`);
  const routes=new Map(),calls=[];
  const api=installEmbed({db,root,interval:0,route:(m,p,f)=>{routes.set(p,f);routes.set(m+' '+p,f);},readBody:async r=>JSON.stringify(r),json:(r,status,data)=>({status,...data}),fetchImpl:async(u,o)=>{
    const b=JSON.parse(o.body);assert.ok(o.signal instanceof AbortSignal);assert.equal(o.signal.aborted,false);calls.push(b);if(hook)await hook(b,db);
    return {ok:!failed,status:failureStatus,json:async()=>({data:b.input.map(text=>({embedding:text.includes('orthogonal')?[0,1]:[1,0]}))})};
  }});
  keys.forEach((k,i)=>env[i]===undefined?delete process.env[k]:process.env[k]=env[i]);
  t.after(()=>{api.close();db.close();fs.rmSync(root,{recursive:true,force:true});});
  const add=(id,text='I remember planting roses in the garden.',opts={})=>db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,opts.user||'alice',opts.session||'s',opts.role||'user',text,opts.turn||'t'+id,'2025-01-02 03:04:05',opts.tool||null,null,null);
  // Route registrations include method here so GET and POST stay independently testable.
  const pref=(body={},user='alice',method='POST')=>routes.get(method+' /api/companion-history/semantic/preferences')({USER:user,req:body===null?null:Array.isArray(body)?body:{note_uid:'n',...body},u:new URL('http://local/?note_uid='+encodeURIComponent(body?.note_uid||'n')),res:{setHeader(){}}});
  const consented=new Set();
  const request=async(body={},reindex=false,user='alice')=>{
    const uid=body.note_uid||'n',key=user+'|'+uid;
    if(consent&&!consented.has(key)){await pref({note_uid:uid,enabled:true},user);consented.add(key);}
    return routes.get('/api/companion-history/semantic'+(reindex?'/reindex':''))({USER:user,req:{note_uid:'n',q:'garden memories',...body},res:{setHeader(){}}});
  };
  return {db,api,calls,add,request,pref};
}
test('owned shelf recall includes bound old sessions, user originals only, deduplicates and bounds chunks',async t=>{
  const h=harness(t);h.add(1,'  Original words about gardening and roses.  ');h.add(2,'Roses from the older conversation.',{session:'old'});
  h.add(3,undefined,{role:'assistant'});h.add(4,undefined,{role:'system'});h.add(5,undefined,{role:'tool'});h.add(6,undefined,{tool:'[]'});
  h.add(7,'ok');h.add(8,' '.repeat(30));h.add(9,'!'.repeat(30));
  h.add(10,undefined,{user:'bob'});h.add(11,undefined,{session:'other-s'});h.add(12,undefined,{session:'bob-old'});
  h.add(13,'roses '.repeat(1000));
  const out=await h.request();assert.equal(out.status,200);assert.deepEqual(out.results.map(r=>r.id).sort((a,b)=>a-b),[1,2,13]);
  assert.equal(out.results.find(r=>r.id===1).text,'  Original words about gardening and roses.  ');
  assert.equal(out.results[0].created_at,'2025-01-02 03:04:05');assert.equal(out.results[0].epistemic_status,'correctable_historical_clue');
  assert.ok(h.calls.flatMap(c=>c.input).every(s=>s.length<=800));assert.equal(h.db.prepare('SELECT count(*) n FROM message_embed_chunks WHERE message_id=13').get().n,4);
  assert.equal(out.indexing.partial,false);assert.equal((await h.request({},false,'bob')).status,404);
});
test('edits/model changes refresh; deletion trigger and excluded-turn search checks are live',async t=>{
  const h=harness(t);h.add(1);await h.request();h.db.prepare("UPDATE messages SET text='orthogonal edited gardening words' WHERE id=1").run();
  assert.deepEqual((await h.request()).results,[]);
  h.db.exec("UPDATE messages SET text='Roses are back in the garden now.'; UPDATE message_embed_meta SET model='old'; UPDATE message_embed_chunks SET model='old'");
  assert.equal((await h.request()).results.length,1);assert.equal(h.db.prepare('SELECT model FROM message_embed_meta').get().model,'test-model');
  h.db.exec("INSERT INTO context_excluded_turns VALUES('alice','n','s','t1')");assert.deepEqual((await h.request()).results,[]);
  h.db.exec('DELETE FROM messages');assert.equal(h.db.prepare('SELECT count(*) n FROM message_embed_meta').get().n,0);assert.equal(h.db.prepare('SELECT count(*) n FROM message_embed_chunks').get().n,0);
});
test('lazy indexing and rebuild remain bounded and clear only owned shelf',async t=>{
  const h=harness(t);for(let i=1;i<=25;i++)h.add(i);h.add(30,undefined,{session:'other-s'});
  await h.request({note_uid:'other'});const out=await h.request();assert.equal(out.indexing.indexed,12);assert.equal(out.indexing.remaining,13);assert.equal(out.indexing.partial,true);
  const rebuild=await h.request({},true);assert.equal(rebuild.indexing.indexed,12);assert.equal(rebuild.indexing.partial,true);
  const next=await h.request({continue:true},true);assert.equal(next.indexing.indexed,24);assert.equal(next.indexing.remaining,1);
  assert.equal((await h.request({continue:true},true)).indexing.partial,false);
  assert.equal((await h.request({continue:'yes'},true)).status,400);
  assert.equal(h.db.prepare("SELECT count(*) n FROM message_embed_meta WHERE bookshelf_uid='other'").get().n,1);
});
test('disabled and missing schema safely return explicit empty status',async t=>{
  const h=harness(t,{enabled:false,minimal:true});assert.equal((await h.request()).enabled,false);assert.equal((await h.request({},true)).enabled,false);assert.equal(h.calls.length,0);
  const m=harness(t,{minimal:true});assert.equal((await m.request()).reason,'message_schema_unavailable');
});
test('provider failure degrades without chat failure',async t=>{
  const h=harness(t,{failed:true});h.add(1);const out=await h.request();assert.equal(out.status,200);assert.equal(out.reason,'embedding_failed');assert.deepEqual(out.results,[]);assert.equal(out.indexing.remaining,1);
});
test('message provider 5xx is attempted once, with a bounded transport signal',async t=>{
  const h=harness(t,{failed:true,failureStatus:503});h.add(1);
  const out=await h.request();assert.equal(out.status,200);assert.equal(out.reason,'embedding_failed');assert.equal(h.calls.length,1);
});
test('ownership changes during provider await cannot commit or disclose',async t=>{
  const h=harness(t,{hook:async(b,db)=>db.exec("UPDATE notes SET bookshelf_uid='other' WHERE note_uid='n'")});h.add(1);
  assert.equal((await h.request()).status,404);assert.equal(h.db.prepare('SELECT count(*) n FROM message_embed_chunks').get().n,0);
});
test('edit/delete during await drops stale embedding, including query-time withdrawal',async t=>{
  let action='edit';const h=harness(t,{hook:async(b,db)=>{
    if(action==='edit'){db.exec("UPDATE messages SET text='changed live words from this garden.' WHERE id=1");action='';}
    else if(action==='exclude'&&b.input[0]==='garden memories')db.exec("INSERT INTO context_excluded_turns VALUES('alice','shelf','s','t1')");
    else if(action==='delete')db.exec('DELETE FROM messages');
  }});h.add(1);assert.deepEqual((await h.request()).results,[]);assert.equal(h.db.prepare('SELECT count(*) n FROM message_embed_meta').get().n,0);
  assert.equal((await h.request()).results.length,1);action='exclude';assert.deepEqual((await h.request()).results,[]);
  h.db.exec('DELETE FROM context_excluded_turns; UPDATE message_embed_meta SET model=\'old\'');action='delete';assert.deepEqual((await h.request()).results,[]);
});
test('consent defaults off despite configured key; boolean preferences are owned and disabling erases only shelf',async t=>{
  const h=harness(t,{consent:false});h.add(1);h.add(2,undefined,{session:'other-s'});
  const defaults=await h.pref({},'alice','GET');assert.equal(defaults.enabled,false);assert.equal(defaults.provider_enabled,true);
  for(const b of [null,[],{note_uid:123,enabled:true},{enabled:true,extra:1},{enabled:null},{note_uid:' ',enabled:true}])assert.equal((await h.pref(b)).status,400);
  assert.equal((await h.request()).reason,'not_opted_in');assert.equal((await h.request({},true)).reason,'not_opted_in');assert.equal(h.calls.length,0);
  assert.equal((await h.pref({enabled:'true'})).status,400);assert.equal((await h.pref({enabled:true},'bob')).status,404);
  await h.pref({enabled:true});assert.equal((await h.request()).results.length,1);
  await h.pref({note_uid:'other',enabled:true});await h.request({note_uid:'other'});
  await h.pref({enabled:false});assert.equal((await h.request()).reason,'not_opted_in');
  assert.equal(h.db.prepare("SELECT count(*) n FROM message_embed_chunks WHERE bookshelf_uid='shelf'").get().n,0);
  assert.equal(h.db.prepare("SELECT count(*) n FROM message_embed_meta WHERE bookshelf_uid='shelf'").get().n,0);
  assert.equal(h.db.prepare("SELECT count(*) n FROM message_embed_meta WHERE bookshelf_uid='other'").get().n,1);
});
test('withdrawing consent during provider await prevents writes and any subsequent query upload',async t=>{
  let h,withdraw=true;h=harness(t,{consent:false,hook:async()=>{if(withdraw){withdraw=false;await h.pref({enabled:false});}}});
  h.add(1);await h.pref({enabled:true});const out=await h.request();assert.equal(out.enabled,false);assert.equal(out.reason,'not_opted_in');assert.equal(h.calls.length,1);
  assert.equal(h.db.prepare('SELECT count(*) n FROM message_embed_chunks').get().n,0);
  assert.equal(h.db.prepare('SELECT count(*) n FROM message_embed_meta').get().n,0);
});
test('newest pending messages batch once, cap 32 chunks and continue without clearing',async t=>{
  const h=harness(t);for(let i=1;i<=12;i++)h.add(i,'roses '.repeat(600));
  const first=await h.request({},true);assert.equal(h.calls.length,1);assert.equal(h.calls[0].input.length,32);
  assert.equal(first.indexing.indexed,8);assert.equal(first.indexing.remaining,4);assert.equal(first.indexing.partial,true);
  assert.deepEqual(h.db.prepare('SELECT message_id FROM message_embed_meta ORDER BY message_id').all().map(r=>r.message_id),[5,6,7,8,9,10,11,12]);
  const next=await h.request({continue:true},true);assert.equal(h.calls.length,2);assert.equal(h.calls[1].input.length,16);assert.equal(next.indexing.indexed,12);assert.equal(next.indexing.partial,false);
});
test('small messages share one indexing HTTP call and one query HTTP call',async t=>{
  const h=harness(t);for(let i=1;i<=12;i++)h.add(i);await h.request();assert.deepEqual(h.calls.map(c=>c.input.length),[12,1]);
});
test('single gate prevents concurrent rebuild clearing and malformed dimensions are skipped',async t=>{
  let release,entered;const waiting=new Promise(r=>entered=r);let blocked=true;
  const h=harness(t,{hook:async()=>{if(blocked){entered();await new Promise(r=>release=r);blocked=false;}}});h.add(1);
  const first=h.request();await waiting;const second=await h.request({},true);assert.equal(second.reason,'indexing_busy');assert.equal(second.indexing.busy,true);release();await first;
  h.db.exec('UPDATE message_embed_chunks SET dim=3');assert.deepEqual((await h.request()).results,[]);
});
