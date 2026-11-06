'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/unit/ 前的目录 */
const {test}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const context=require('../../alongside-context');
test('context memo remains correct after primitive, nested and schema mutations',()=>{
 const m={role:'user',content:'tiny'},tools=[];
 context.plan([m],tools,512,50000);m.content='字'.repeat(40000);
 assert.throws(()=>context.plan([m],tools,512,50000),e=>e.status===413);
 const call={role:'assistant',tool_calls:[{id:'x',function:{name:'x',arguments:'{}'}}]};
 const history=[call,{role:'tool',tool_call_id:'x',content:'ok'}];
 context.plan(history,tools,512,50000);call.tool_calls[0].function.arguments='字'.repeat(40000);
 assert.throws(()=>context.plan(history,tools,512,50000),e=>e.status===413);
 context.plan([{role:'user',content:'tiny'}],tools,512,50000);tools.push({description:'字'.repeat(40000)});
 assert.throws(()=>context.plan([{role:'user',content:'tiny'}],tools,512,50000),e=>e.status===413);
});
test('OpenAI OAuth client-body errors retain status and balance foreground lifecycle',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());const routes=new Map(),activity=[];
 class HttpError extends Error{constructor(status){super('client body');this.status=status;}}class ProviderError extends Error{}
 let error;
 require('../../alongside-bridge-routes-companion')({db,route:(m,p,h)=>routes.set(m+' '+p,h),HttpError,ProviderError,tasks:{foreground:n=>activity.push(n)},readBody:async()=>{throw error;}});
 const {EventEmitter}=require('node:events'),res=new EventEmitter();
 for(const candidate of [new HttpError(400),new HttpError(408),new HttpError(413),new SyntaxError('invalid JSON')]){
  error=candidate;await assert.rejects(routes.get('POST /api/openai-oauth/chat/completions')({res,req:{},USER:'alice'}),e=>e===candidate);
  assert.ok(routes.get('POST /api/antigravity/chat/completions'),'legacy route remains an alias');
  assert.equal(res.listenerCount('close'),0);
 }
 assert.deepEqual(activity,[1,-1,1,-1,1,-1,1,-1]);
});
test('vendor loader deduplicates, validates globals, times out and retries',async t=>{
 const scripts=[];const oldWindow=global.window,oldDocument=global.document;
 global.window={};global.document={createElement:()=>({remove(){this.removed=true;}}),head:{append:s=>scripts.push(s)}};
 t.after(()=>{global.window=oldWindow;global.document=oldDocument;});
 const source=fs.readFileSync(path.join(HERE,'../src/host/vendor.js'),'utf8');
 const {loadVendor}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 const valid=v=>typeof v?.ready==='function';
 const first=loadVendor('fixture','fixture.js',valid,50),same=loadVendor('fixture','fixture.js',valid,50);
 assert.equal(first,same);scripts.at(-1).onload();await assert.rejects(first,/初始化失败/);assert.ok(scripts.at(-1).removed);
 const timed=loadVendor('fixture','fixture.js',valid,10);await assert.rejects(timed,/超时/);assert.ok(scripts.at(-1).removed);
 const retry=loadVendor('fixture','fixture.js',valid,50);window.fixture={ready(){}};scripts.at(-1).onload();assert.equal(await retry,window.fixture);
 assert.equal(await loadVendor('fixture','fixture.js',valid),window.fixture);assert.equal(scripts.length,3);
});
test('notes aggregate only returned ids with tenant scope, limit and empty-search handling',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE messages(user TEXT,client_id TEXT);
 CREATE TABLE notes(id INTEGER,note_uid TEXT,bookshelf_uid TEXT,session TEXT,title TEXT,icon TEXT,words INTEGER,content_md TEXT,created_at TEXT,updated_at TEXT,user TEXT);
 CREATE TABLE note_pages(user TEXT,note_uid TEXT,words INTEGER,content_md TEXT);
 INSERT INTO notes VALUES(1,'a','s','s','match','note',10,'match','now','z','alice'),(2,'b','s','s','other','note',20,'other','now','a','alice');
 INSERT INTO note_pages VALUES('alice','a',3,'extra'),('alice','a',4,'extra'),('bob','a',99,'extra'),('alice','b',50,'other');`);
 const queries=[],routes=new Map(),wrapped={exec:sql=>db.exec(sql),prepare(sql){queries.push(sql);return db.prepare(sql);}};
 require('../../alongside-bridge-routes-notes')({db:wrapped,route:(m,p,h)=>routes.set(m+' '+p,h),json:(_r,status,data)=>({status,data}),clampLimit:(n,d,max)=>Math.min(max,Number(n)||d),literalLike:q=>'%'+q+'%'});
 const request=query=>routes.get('GET /api/notes')({u:new URL('http://test/api/notes'+query),USER:'alice'});
 const limited=await request('?limit=1');assert.equal(limited.data.notes.length,1);assert.equal(limited.data.notes[0].words,17);assert.equal(limited.data.notes[0].page_count,3);
 assert.match(queries.at(-1),/note_uid IN \(\?\)/);
 const filtered=await request('?q=other');assert.equal(filtered.data.notes[0].words,70);assert.equal(filtered.data.notes[0].page_count,2);
 queries.length=0;assert.deepEqual((await request('?q=absent')).data.notes,[]);assert.equal(queries.length,1);
});
test('note/ref cache invalidates equal-count reindex and external vector UPDATE',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'embed-cache-review-')),file=path.join(root,'db');
 const db=new DatabaseSync(file);t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
 fs.writeFileSync(path.join(root,'embedding.json'),JSON.stringify({base:'https://fixture/v1',model:'fixture',key:'x'.repeat(30)}));
 db.exec(`CREATE TABLE notes(user TEXT,note_uid TEXT,title TEXT,content_json TEXT,content_md TEXT,updated_at TEXT);
 CREATE TABLE note_pages(user TEXT,note_uid TEXT,page_id TEXT,title TEXT,position INTEGER,content_json TEXT,content_md TEXT);
 CREATE TABLE reference_assets(user TEXT,id TEXT,name TEXT,document TEXT);
 CREATE TABLE note_references(user TEXT,reference_id TEXT,shared INTEGER,bookshelf_uid TEXT);
 INSERT INTO notes VALUES('alice','n','note',NULL,'beta','now');
 INSERT INTO reference_assets VALUES('alice','r','ref','{"chapters":[{"blocks":[{"text":"beta"}]}]}');
 INSERT INTO note_references VALUES('alice','r',1,'s');`);
 const embed=require('../../alongside-embed').installEmbed({db,root,route(){},readBody(){},json(){},interval:0,fetchImpl:async(_url,opts)=>({ok:true,json:async()=>({data:JSON.parse(opts.body).input.map(text=>({embedding:text==='alpha'?[1,0]:[0,1]}))})})});
 await embed.reindex('alice','n');await embed.reindexReference('alice','r');
 assert.equal((await embed.semantic('alice','beta')).length,1);assert.equal((await embed.semanticReferences('alice','beta')).length,1);
 db.exec(`UPDATE notes SET content_md='alpha';UPDATE reference_assets SET document='{"chapters":[{"blocks":[{"text":"alpha"}]}]}';`);
 await embed.reindex('alice','n');await embed.reindexReference('alice','r');
 assert.equal((await embed.semantic('alice','alpha')).length,1);assert.equal((await embed.semanticReferences('alice','alpha')).length,1);
 const external=new DatabaseSync(file),vec=Buffer.from(new Float32Array([0,1]).buffer);
 external.prepare('UPDATE note_embed_chunks SET vec=?').run(vec);external.prepare('UPDATE ref_embed_chunks SET vec=?').run(vec);external.close();
 assert.equal((await embed.semantic('alice','beta')).length,1);assert.equal((await embed.semanticReferences('alice','beta')).length,1);
});
