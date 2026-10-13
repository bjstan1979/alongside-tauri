'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{DatabaseSync}=require('node:sqlite');
const {snapshot:backup,verify,prepare}=require('../alongside-backup-data.js');
const {createPages}=require('../alongside-pages.js'),{installProposals}=require('../alongside-proposals.js');
const doc=text=>({format:'alongside-blocknote',schema:1,blocks:[{id:'b-one',type:'paragraph',props:{},content:[{type:'text',text,styles:{}}],children:[]}]});
const snap=p=>({title:p.title,content_md:p.content_md,content_html:p.content_html??null,content_json:p.content_json??null});
async function server(t){
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-proposals-'));
  for(const file of fs.readdirSync(root).filter(f=>/^alongside-.*\.js$/.test(f)))fs.copyFileSync(path.join(root,file),path.join(tmp,file));
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const base='http://127.0.0.1:'+port,token='proposals-test';let child,errors='';
  const stop=async()=>{if(!child)return;const exited=once(child,'exit');child.kill('SIGTERM');await exited;child=null;};
  t.after(async()=>{await stop();fs.rmSync(tmp,{recursive:true,force:true});});
  const start=async()=>{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:'',ALONGSIDE_HTTP_DISABLED:'0',ALONGSIDE_HTTPS_PORT:''},stdio:['ignore','ignore','pipe']});
    child.stderr.on('data',x=>{errors=(errors+String(x)).slice(-8000);});
    for(let i=0;i<100;i++){if(await fetch(base+'/api/session',{headers:{'X-Alongside-Token':token}}).then(r=>r.status===200).catch(()=>false))return;await new Promise(r=>setTimeout(r,50));}
    throw Error('Server startup failed: '+errors);
  };
  const api=async(p,b,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:b===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});return {status:r.status,...await r.json()};};
  const withDB=fn=>{const db=new DatabaseSync(path.join(tmp,'alongside.db'));try{return fn(db);}finally{db.close();}};
  await start();return {api,stop,start,withDB,tmp};
}
test('real bridge: durable two-page proposals, CAS, target-only conflicts, isolation, revisions and backups',async t=>{
  const f=await server(t),{api,withDB}=f;
  const created=await api('notes',{title:'Book',session:'proposal-session',content_md:'Original',content_html:'<p>Original</p>',content_json:doc('Original')});
  assert.equal(created.status,200,JSON.stringify(created));const uid=created.note_uid;
  const get=async id=>(await api('note-pages?note_uid='+uid+'&page_id='+id)).note;
  let n=await get('page-1');const first=snap(n),v=n.version;
  const made=await api('note-pages',{action:'create',note_uid:uid,expected_version:v});assert.equal(made.status,200);const id=made.note.page_id,second=snap(made.note);
  const stage=(page,base,text,extra={})=>api('note-proposals',{action:'stage',note_uid:uid,page_id:page,base,draft:{...base,title:base.title+' draft',content_md:text,content_html:'<p>'+text+'</p>',content_json:doc(text)},metadata:{summary:'Agent draft',tool_name:'edit_workspace',turn_id:'turn-one',request_id:'request-one',beforeSig:[{id:'b-one',signature:'before',raw:doc('Original').blocks[0]}],agentSig:[{id:'b-one',signature:'after'}]},...extra});
  const action=(op,p,extra={})=>api('note-proposals/'+op,{note_uid:p.note_uid,page_id:p.page_id,proposal_id:p.proposal_id,expected_proposal_version:p.proposal_version,...extra});
  const a=await stage('page-1',first,'Draft one'),b=await stage(id,second,'Draft two');assert.equal(a.status,200);assert.equal(b.status,200);
  assert.deepEqual(a.proposal.metadata.beforeSig,[{id:'b-one',signature:'before',raw:doc('Original').blocks[0]}]);
  assert.deepEqual(a.proposal.metadata.agentSig,[{id:'b-one',signature:'after'}]);
  assert.equal(Object.hasOwn(a.proposal.metadata,'secret'),false);
  assert.equal(a.version,made.note.version);assert.equal((await get('page-1')).content_md,first.content_md);assert.equal((await get(id)).content_md,second.content_md);
  assert.equal(withDB(db=>db.prepare('SELECT count(*) n FROM note_revisions WHERE note_uid=?').get(uid).n),0);
  assert.equal((await api('note-proposals?note_uid='+uid)).proposals.length,2);
  await f.stop();await f.start();assert.deepEqual((await api('note-proposals?note_uid='+uid+'&page_id=page-1')).proposals,[a.proposal]);
  const advanced=await stage('page-1',{...first,content_md:'ignored replacement base'},'Latest draft',{proposal_id:a.proposal.proposal_id,expected_proposal_version:1});
  assert.equal(advanced.status,200);assert.equal(advanced.proposal.proposal_version,2);assert.deepEqual(advanced.proposal.base,a.proposal.base);
  assert.equal((await stage('page-1',first,'stale', {proposal_id:a.proposal.proposal_id,expected_proposal_version:1})).status,409);
  assert.equal((await action('discard',a.proposal)).status,409);assert.equal((await action('apply',a.proposal)).status,409);
  assert.equal((await stage('page-1',first,'overwrite')).status,409);
  assert.equal((await api('note-proposals?note_uid='+uid,undefined,'bad')).status,401);
  const other=await api('notes',{title:'Other',session:'other-session',content_md:'other'});
  assert.equal((await action('apply',b.proposal,{note_uid:other.note_uid})).status,404);
  assert.equal((await api('note-proposals?note_uid='+other.note_uid)).proposals.length,0);
  withDB(db=>db.prepare('INSERT INTO users(name,token) VALUES(?,?)').run('member','member-token'));
  assert.equal((await api('note-proposals',undefined,'member-token')).proposals.length,0);
  assert.equal((await api('note-proposals?note_uid='+uid,undefined,'member-token')).status,404);
  assert.equal((await api('note-proposals/apply',{note_uid:uid,page_id:'page-1',proposal_id:a.proposal.proposal_id,expected_proposal_version:2},'member-token')).status,404);
  // Another page and navigation version increments do not invalidate this page's original base.
  n=await get(id);assert.equal((await api('note-pages',{action:'open',note_uid:uid,page_id:'page-1',expected_version:n.version})).status,200);
  withDB(db=>{db.prepare('UPDATE note_pages SET content_md=? WHERE user=? AND note_uid=? AND page_id=?').run('Human changed page two','owner',uid,id);db.prepare('UPDATE notes SET version=version+1 WHERE note_uid=?').run(uid);});
  assert.equal((await action('apply',b.proposal)).status,409);assert.equal((await api('note-proposals?note_uid='+uid+'&page_id='+id)).proposals.length,1);
  const beforeApply=(await get('page-1')).version,applied=await action('apply',advanced.proposal);assert.equal(applied.status,200,JSON.stringify(applied));assert.equal(applied.note.content_md,'Latest draft');assert.equal(applied.note.version,beforeApply+1);
  const revs=withDB(db=>db.prepare('SELECT * FROM note_revisions WHERE note_uid=? ORDER BY seq').all(uid));
  assert.deepEqual(revs.map(r=>r.origin),['system','agent']);assert.equal(revs[0].page_id,'page-1');assert.equal(revs[0].content_md,first.content_md);
  assert.equal(revs[1].seq,applied.revision_seq);assert.equal(revs[1].tool_name,'edit_workspace');assert.equal(revs[1].turn_id,'turn-one');assert.equal(revs[1].request_id,'request-one');assert.deepEqual(JSON.parse(revs[1].content_json),doc('Latest draft'));
  const beforeDiscard=await get(id),discarded=await action('discard',b.proposal);assert.equal(discarded.status,200);assert.deepEqual(discarded.note,beforeDiscard);assert.equal(withDB(db=>db.prepare('SELECT count(*) n FROM note_revisions WHERE note_uid=?').get(uid).n),2);
  const stale=await stage(id,second,'Stale base');assert.equal(stale.status,409);
  const fresh=snap(await get(id));assert.equal((await stage(id,fresh,'bad',{draft:{...fresh,content_json:'not json'}})).status,400);
  assert.equal((await stage(id,fresh,'bad',{base:{...fresh,content_html:17}})).status,400);
  assert.equal((await stage(id,fresh,'bad',{draft:{...fresh,content_json:{format:'alongside-blocknote',schema:1,blocks:[]}}})).status,400);
  assert.equal((await stage(id,fresh,'bad',{metadata:{turn_id:22}})).status,400);
  assert.equal((await stage(id,fresh,'x'.repeat(4*1024*1024))).status,413); // request exceeds 8MB across representations
  assert.equal((await stage(id,fresh,'bad',{draft:{title:'small',content_md:'x'.repeat(4*1024*1024),content_html:null,content_json:null}})).status,413); // stored row exceeds 4MB below body limit
  const empty=await stage(id,fresh,'',{draft:{title:'',content_md:'',content_html:null,content_json:null}});assert.equal(empty.status,200);
  // Backup includes proposals; an old snapshot lacking the additive table stays verifiable after installing it in the recovered DB.
  const cfg={db:path.join(f.tmp,'alongside.db'),images:path.join(f.tmp,'images'),localDir:path.join(f.tmp,'backups'),owner:'fixture'};
  const record=await backup(cfg);assert.equal(record.counts.note_proposals,1);const dir=path.join(cfg.localDir,record.name);assert.equal(verify(dir).counts.note_proposals,1);
  const recovered=path.join(f.tmp,'recovered');assert.equal(prepare(dir,recovered).counts.note_proposals,1);
  // Simulate a transaction failure after pages.write: official content and draft both survive.
  withDB(db=>db.exec("CREATE TRIGGER proposal_failure BEFORE INSERT ON note_revisions WHEN NEW.origin='agent' BEGIN SELECT RAISE(ABORT,'injected'); END;"));
  assert.equal((await action('apply',empty.proposal)).status,500);assert.deepEqual(await get(id),beforeDiscard);assert.equal((await api('note-proposals?note_uid='+uid+'&page_id='+id)).proposals.length,1);
  withDB(db=>db.exec('DROP TRIGGER proposal_failure'));
  const emptyApplied=await action('apply',empty.proposal);assert.equal(emptyApplied.status,200);assert.equal(emptyApplied.note.words,0);
  const deleted=await stage(id,snap(await get(id)),'deleted target');assert.equal(deleted.status,200);
  n=await get(id);assert.equal((await api('note-pages/delete',{note_uid:uid,page_id:id,expected_version:n.version,origin:'user'})).status,200);
  assert.equal((await api('note-proposals?note_uid='+uid+'&page_id='+id)).status,404);assert.equal((await api('note-proposals?note_uid='+uid)).proposals.length,0);assert.equal((await action('apply',deleted.proposal)).status,404);
  assert.equal(withDB(db=>db.prepare('SELECT count(*) n FROM note_proposals WHERE note_uid=?').get(uid).n),0);
  const noteProposal=await stage('page-1',snap(await get('page-1')),'delete note draft');assert.equal(noteProposal.status,200);
  withDB(db=>db.prepare('DELETE FROM notes WHERE user=? AND note_uid=?').run('owner',uid));
  assert.equal(withDB(db=>db.prepare('SELECT count(*) n FROM note_proposals WHERE note_uid=?').get(uid).n),0);
  assert.equal((await api('note-proposals?note_uid='+uid)).status,404);
});

test('installer is additive; canonical documents, nested SAVEPOINT rollback and optional revision request_id',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`CREATE TABLE notes(id INTEGER PRIMARY KEY,user TEXT,note_uid TEXT,session TEXT,title TEXT,content_md TEXT,content_html TEXT,content_json TEXT,words INTEGER,version INTEGER,updated_at TEXT);
    CREATE TABLE note_revisions(user TEXT,note_uid TEXT,seq INTEGER,origin TEXT,actor TEXT,turn_id TEXT,tool_name TEXT,summary TEXT,content_md TEXT,content_len INTEGER,session TEXT,content_json TEXT);`);
  db.prepare('INSERT INTO notes VALUES(1,?,?,?,?,?,?,?,?,?,NULL)').run('owner','n-test','s','title','body',null,JSON.stringify(doc('body')),1,7);
  const pages=createPages(db),routes=new Map(),route=(method,url,fn)=>routes.set(method+' '+url,fn);
  const options={db,pages,route,readBody:async req=>JSON.stringify(req),json:(_,status,data)=>({status,...data})};installProposals(options);installProposals(options);
  // Different property order/JSON whitespace still compares as the canonical document.
  const canonical=doc('body');
  const reordered={blocks:canonical.blocks,schema:1,format:'alongside-blocknote'};
  const base={title:'title',content_md:'body',content_html:null,content_json:JSON.stringify(reordered,null,2)};
  const draft={...base,content_md:'draft',content_json:doc('draft')};
  const stage=await routes.get('POST /api/note-proposals')({USER:'owner',req:{action:'stage',note_uid:'n-test',page_id:'page-1',base,draft},res:{}});assert.equal(stage.status,200);
  db.exec('BEGIN');const applied=await routes.get('POST /api/note-proposals/apply')({USER:'owner',req:{note_uid:'n-test',page_id:'page-1',proposal_id:stage.proposal.proposal_id,expected_proposal_version:1},res:{}});assert.equal(applied.status,200);db.exec('ROLLBACK');
  assert.equal(db.prepare('SELECT version FROM notes').get().version,7);assert.equal(db.prepare('SELECT count(*) n FROM note_proposals').get().n,1);assert.equal(db.prepare('SELECT count(*) n FROM note_revisions').get().n,0);
  // Title-only apply still creates exactly one agent revision; the legacy
  // revision format intentionally cannot snapshot title or HTML.
  db.prepare('UPDATE note_proposals SET draft_json=?').run(JSON.stringify({...base,title:'renamed'}));
  const titleOnly=await routes.get('POST /api/note-proposals/apply')({USER:'owner',req:{note_uid:'n-test',page_id:'page-1',proposal_id:stage.proposal.proposal_id,expected_proposal_version:1},res:{}});
  assert.equal(titleOnly.status,200);assert.equal(titleOnly.note.title,'renamed');assert.equal(titleOnly.note.content_md,'body');
  assert.equal(db.prepare("SELECT count(*) n FROM note_revisions WHERE origin='agent'").get().n,1);
  db.exec('DELETE FROM note_revisions');db.prepare('UPDATE notes SET title=?,version=7').run('title');
  db.prepare('INSERT INTO note_proposals VALUES(?,?,?,?,?,?,?,?)').run('owner','n-test','page-1',stage.proposal.proposal_id,1,JSON.stringify(base),JSON.stringify(draft),'{}');
  // Stored-size check uses the preserved ORIGINAL base even when a subsequent caller supplies a smaller one.
  const large={...base,content_md:'x'.repeat(3*1024*1024)};
  db.prepare('UPDATE note_proposals SET base_json=?').run(JSON.stringify(large));
  const over=await routes.get('POST /api/note-proposals')({USER:'owner',req:{action:'stage',note_uid:'n-test',page_id:'page-1',proposal_id:stage.proposal.proposal_id,expected_proposal_version:1,base,draft:{...draft,content_md:'x'.repeat(2*1024*1024)}},res:{}});
  assert.equal(over.status,413);assert.equal(db.prepare('SELECT proposal_version FROM note_proposals').get().proposal_version,1);
  db.prepare('UPDATE note_proposals SET base_json=?').run(JSON.stringify(base));
  const insert=db.prepare('INSERT INTO note_proposals VALUES(?,?,?,?,?,?,?,?)');
  for(let i=0;i<999;i++)insert.run('owner','n-test','orphan-'+i,'id-'+i,1,JSON.stringify(base),JSON.stringify(draft),'{}');
  db.prepare('INSERT INTO note_pages VALUES(?,?,?,?,?,?,?,?,?)').run('owner','n-test','p-new',2,'title','body',null,JSON.stringify(doc('body')),1);
  const capped=await routes.get('POST /api/note-proposals')({USER:'owner',req:{action:'stage',note_uid:'n-test',page_id:'p-new',base,draft},res:{}});assert.equal(capped.status,413);
});

test('legacy backup without proposal table remains verifiable and restored schema installs additively',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-proposal-legacy-'));t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const file=path.join(tmp,'alongside.db'),db=new DatabaseSync(file);
  db.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY,user TEXT,note_uid TEXT,session TEXT,title TEXT,content_md TEXT,content_html TEXT,content_json TEXT,words INTEGER,version INTEGER,updated_at TEXT); CREATE TABLE note_revisions(user TEXT,note_uid TEXT,seq INTEGER,origin TEXT,actor TEXT,turn_id TEXT,tool_name TEXT,summary TEXT,content_md TEXT,content_len INTEGER,session TEXT,content_json TEXT);');db.close();
  const cfg={db:file,images:path.join(tmp,'images'),localDir:path.join(tmp,'backups'),owner:'fixture'},record=await backup(cfg),dir=path.join(cfg.localDir,record.name);
  assert.equal(Object.hasOwn(record.counts,'note_proposals'),false);assert.equal(verify(dir).counts.notes,0);
  const restored=path.join(tmp,'restored');prepare(dir,restored);const recovered=new DatabaseSync(path.join(restored,'alongside.db'));
  try{const pages=createPages(recovered);installProposals({db:recovered,pages,route:()=>{},readBody:()=>{},json:()=>{}});assert.equal(recovered.prepare('SELECT count(*) n FROM note_proposals').get().n,0);}finally{recovered.close();}
  assert.equal(verify(dir).counts.notes,0);
});
