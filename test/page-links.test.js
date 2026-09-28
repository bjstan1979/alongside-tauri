'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const {pageHref,parsePageHref,extractLinks}=require('../alongside-page-links.js');
const {installPageLinks}=require('../alongside-links-store.js');
const a='n-20260928-120000-aaaaaaaa',b='n-20260928-120000-bbbbbbbb',secret='n-20260928-120000-cccccccc';
test('page identities survive labels/order and ignore code or unsafe destinations',()=>{
 const href=pageHref(a,'p-one');assert.deepEqual(parsePageHref(href),{note_uid:a,page_id:'p-one'});
 assert.equal(parsePageHref('javascript:alert(1)'),null);assert.equal(parsePageHref('#alongside/'+a+'/%2e%2e%2fprivate'),null);
 assert.deepEqual(extractLinks('[renamed]('+href+') [again]('+href+')'),[{note_uid:a,page_id:'p-one'}]);
 assert.deepEqual(extractLinks('`[code]('+href+')`\n```md\n[x]('+href+')\n```\n[[Old title]]'),[{legacy:'Old title'}]);
});
test('page graph scans full page bodies, isolates users, handles duplicate titles/deletion and live drafts',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE notes(user TEXT,note_uid TEXT,title TEXT,content_md TEXT); CREATE TABLE note_pages(user TEXT,note_uid TEXT,page_id TEXT,position INTEGER,title TEXT,content_md TEXT);');
 const note=db.prepare('INSERT INTO notes VALUES(?,?,?,?)'),page=db.prepare('INSERT INTO note_pages VALUES(?,?,?,?,?,?)');
 note.run('alice',a,'A','');note.run('alice',b,'B','');note.run('bob',secret,'SECRET','[hidden]('+pageHref(a,'page-1')+')');
 page.run('alice',a,'a2',2,'A second','x'.repeat(1500)+' [B target]('+pageHref(b,'b2')+') [[B]]');page.run('alice',b,'b2',2,'B second','');
 const routes=new Map();installPageLinks({db,route:(m,p,h)=>routes.set(m+' '+p,h),json:(res,status,data)=>Object.assign(res,{status,data}),readBody:async req=>JSON.stringify(req)});
 async function call(method,path,body,user='alice'){const res={};await routes.get(method+' '+path.split('?')[0])({USER:user,u:new URL('http://local'+path),req:body,res});return res;}
 let result=await call('POST','/api/page-links',{note_uid:b,page_id:'b2'});assert.equal(result.status,200);assert.equal(result.data.incoming[0].page_id,'a2');
 db.prepare('UPDATE note_pages SET title=?,position=7 WHERE note_uid=? AND page_id=?').run('Renamed',b,'b2');result=await call('POST','/api/page-links',{note_uid:a,page_id:'a2'});assert.equal(result.data.outgoing[0].title,'Renamed');assert.equal(result.data.outgoing[0].position,7);
 result=await call('POST','/api/page-links',{note_uid:a,page_id:'page-1',markdown:'[draft]('+pageHref(b,'b2')+')'});assert.equal(result.data.outgoing.length,1);assert.equal(result.data.incoming.length,0);
 assert.equal((await call('POST','/api/page-links',{note_uid:secret,page_id:'page-1'})).status,404);
 assert.ok(!(JSON.stringify((await call('GET','/api/page-links/targets')).data)).includes('SECRET'));
 note.run('alice','n-20260928-120000-dddddddd','B','');result=await call('POST','/api/page-links',{note_uid:a,page_id:'a2'});assert.ok(result.data.outgoing.find(x=>x.legacy==='B').ambiguous);
 db.prepare('DELETE FROM note_pages WHERE note_uid=? AND page_id=?').run(b,'b2');result=await call('POST','/api/page-links',{note_uid:a,page_id:'a2'});assert.ok(result.data.outgoing[0].missing);
 page.run('alice',b,'b2',2,'Restored','');result=await call('POST','/api/page-links',{note_uid:a,page_id:'a2'});assert.equal(result.data.outgoing[0].title,'Restored');assert.ok(!result.data.outgoing[0].missing);
 db.close();
});
