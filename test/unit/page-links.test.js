'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const {pageHref,parsePageHref,extractLinks}=require('../../alongside-page-links.js');
const {installPageLinks}=require('../../alongside-links-store.js');
const a='n-20260928-120000-aaaaaaaa',b='n-20260928-120000-bbbbbbbb',secret='n-20260928-120000-cccccccc';
test('page identities survive labels/order and ignore code or unsafe destinations',()=>{
 const href=pageHref(a,'p-one');assert.deepEqual(parsePageHref(href),{note_uid:a,page_id:'p-one'});
 assert.equal(parsePageHref('javascript:alert(1)'),null);assert.equal(parsePageHref('#alongside/'+a+'/%2e%2e%2fprivate'),null);
 assert.deepEqual(extractLinks('[renamed]('+href+') [again]('+href+')'),[{note_uid:a,page_id:'p-one'}]);
 assert.deepEqual(extractLinks('`[code]('+href+')`\n```md\n[x]('+href+')\n```\n[[Old title]]'),[{legacy:'Old title'}]);
});
test('page graph scans full page bodies, isolates users, handles duplicate titles/deletion and live drafts',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE notes(user TEXT,note_uid TEXT,bookshelf_uid TEXT,title TEXT,content_md TEXT);
  CREATE TABLE note_pages(user TEXT,note_uid TEXT,page_id TEXT,position INTEGER,title TEXT,content_md TEXT);
  CREATE TABLE bookshelves(user TEXT,bookshelf_uid TEXT,title TEXT);
  CREATE TABLE bookshelf_profiles(user TEXT,bookshelf_uid TEXT,name TEXT,persona TEXT);`);
 const note=db.prepare('INSERT INTO notes VALUES(?,?,?,?,?)'),page=db.prepare('INSERT INTO note_pages VALUES(?,?,?,?,?,?)');
 db.prepare('INSERT INTO bookshelves VALUES(?,?,?)').run('alice','bs-alpha','甲书架');db.prepare('INSERT INTO bookshelves VALUES(?,?,?)').run('alice','bs-beta','乙书架');db.prepare('INSERT INTO bookshelves VALUES(?,?,?)').run('bob','bs-bob','Bob shelf');
 db.prepare('INSERT INTO bookshelf_profiles VALUES(?,?,?,?)').run('alice','bs-alpha','甲角色','');db.prepare('INSERT INTO bookshelf_profiles VALUES(?,?,?,?)').run('alice','bs-beta','乙角色','');
 note.run('alice',a,'bs-alpha','A','');note.run('alice',b,'bs-beta','B','');note.run('bob',secret,'bs-bob','SECRET','[hidden]('+pageHref(a,'page-1')+')');
 page.run('alice',a,'a2',2,'A second','x'.repeat(1500)+' [B target]('+pageHref(b,'b2')+') [[B]]');page.run('alice',b,'b2',2,'B second','');
 const routes=new Map();installPageLinks({db,route:(m,p,h)=>routes.set(m+' '+p,h),json:(res,status,data)=>Object.assign(res,{status,data}),readBody:async req=>JSON.stringify(req)});
 async function call(method,path,body,user='alice'){const res={};await routes.get(method+' '+path.split('?')[0])({USER:user,u:new URL('http://local'+path),req:body,res});return res;}
 let result=await call('POST','/api/page-links',{note_uid:b,page_id:'b2'});assert.equal(result.status,200);assert.equal(result.data.incoming[0].page_id,'a2');assert.equal(result.data.incoming[0].bookshelf_title,'甲书架');assert.equal(result.data.incoming[0].agent_name,'甲角色');
 db.prepare('UPDATE note_pages SET title=?,position=7 WHERE note_uid=? AND page_id=?').run('Renamed',b,'b2');result=await call('POST','/api/page-links',{note_uid:a,page_id:'a2'});assert.equal(result.data.outgoing[0].title,'Renamed');assert.equal(result.data.outgoing[0].position,7);
 result=await call('POST','/api/page-links',{note_uid:a,page_id:'page-1',markdown:'[draft]('+pageHref(b,'b2')+')'});assert.equal(result.data.outgoing.length,1);assert.equal(result.data.incoming.length,0);
 assert.equal((await call('POST','/api/page-links',{note_uid:secret,page_id:'page-1'})).status,404);
 assert.ok(!(JSON.stringify((await call('GET','/api/page-links/targets')).data)).includes('SECRET'));
 result=await call('GET','/api/page-links/targets?note_uid='+a+'&scope=shelf&bookshelf_uid=bs-alpha');assert.deepEqual(result.data.targets.map(x=>x.note_uid),[]);
 result=await call('GET','/api/page-links/targets?note_uid='+a+'&scope=all&q=乙角色');assert.deepEqual(result.data.targets.map(x=>x.page_id),['page-1','b2']);assert.equal(result.data.targets[0].bookshelf_uid,'bs-beta');
 note.run('alice','n-20260928-120000-dddddddd','bs-alpha','B','');result=await call('POST','/api/page-links',{note_uid:a,page_id:'a2'});assert.ok(result.data.outgoing.find(x=>x.legacy==='B').ambiguous);
 db.prepare('DELETE FROM note_pages WHERE note_uid=? AND page_id=?').run(b,'b2');result=await call('POST','/api/page-links',{note_uid:a,page_id:'a2'});assert.ok(result.data.outgoing[0].missing);
 page.run('alice',b,'b2',2,'Restored','');result=await call('POST','/api/page-links',{note_uid:a,page_id:'a2'});assert.equal(result.data.outgoing[0].title,'Restored');assert.ok(!result.data.outgoing[0].missing);
 db.prepare('UPDATE notes SET bookshelf_uid=? WHERE user=? AND note_uid=?').run('bs-alpha','alice',b);result=await call('POST','/api/page-links',{note_uid:a,page_id:'a2'});
 assert.equal(result.data.outgoing[0].bookshelf_title,'甲书架');assert.equal(result.data.outgoing[0].agent_name,'甲角色');
 db.close();
});
test('legacy schemas without bookshelf tables keep page-link identity and old scopes',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE notes(user TEXT,note_uid TEXT,title TEXT,content_md TEXT); CREATE TABLE note_pages(user TEXT,note_uid TEXT,page_id TEXT,position INTEGER,title TEXT,content_md TEXT);');
 db.prepare('INSERT INTO notes VALUES(?,?,?,?)').run('alice',a,'A','');
 db.prepare('INSERT INTO note_pages VALUES(?,?,?,?,?,?)').run('alice',a,'a2',2,'A second','[A second]('+pageHref(a,'a2')+')');
 const routes=new Map();installPageLinks({db,route:(m,p,h)=>routes.set(m+' '+p,h),json:(res,status,data)=>Object.assign(res,{status,data}),readBody:async req=>JSON.stringify(req)});
 async function call(method,path,body){const res={};await routes.get(method+' '+path.split('?')[0])({USER:'alice',u:new URL('http://local'+path),req:body,res});return res;}
 const graph=await call('POST','/api/page-links',{note_uid:a,page_id:'a2'});
 assert.equal(graph.status,200);assert.equal(graph.data.outgoing[0].bookshelf_title,'');assert.equal(graph.data.outgoing[0].bookshelf_uid,'');
 const targets=await call('GET','/api/page-links/targets?note_uid='+a+'&scope=other');
 assert.equal(targets.status,200);assert.deepEqual(targets.data.targets.map(x=>x.page_id),[]);
 db.close();
});
