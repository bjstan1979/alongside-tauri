'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {DatabaseSync}=require('node:sqlite');

async function freePort(){
  return new Promise(resolve=>{
    const server=net.createServer();
    server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});
  });
}

test('bookshelves migrate note roles once and share identity across notes',async t=>{
  const root=path.resolve(__dirname,'..');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-bookshelf-unit-'));
  t.after(()=>{try{fs.rmSync(tmp,{recursive:true,force:true})}catch{}});
  for(const file of fs.readdirSync(root).filter(f=>/^alongside-.*\.js$/.test(f)))fs.copyFileSync(path.join(root,file),path.join(tmp,file));
  const port=await freePort(),base='http://127.0.0.1:'+port,token='bookshelf-unit';
  let child=null,errTail=[];
  const start=async()=>{
    errTail=[];
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','ignore','pipe']});
    child.stderr.on('data',data=>{errTail.push(String(data));if(errTail.length>12)errTail.shift();});
    for(let i=0;i<100;i++){
      if(await fetch(base+'/api/session',{headers:{'X-Alongside-Token':token}}).then(r=>r.status===200).catch(()=>false))return;
      await new Promise(r=>setTimeout(r,50));
    }
    throw new Error('bridge failed to start: '+errTail.join(''));
  };
  const stop=async()=>{
    if(!child)return;
    const exited=once(child,'exit');child.kill('SIGTERM');await exited;child=null;
  };
  const api=async(route,body)=>{
    const r=await fetch(base+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:r.status,data:await r.json()};
  };
  t.after(()=>stop());
  await start();
  let created=await api('notes',{title:'旧主题',session:'old-session',content_md:'# 旧主题'});
  assert.equal(created.status,200);
  const legacyUid=created.data.note_uid;
  await api('companion-profile',{note_uid:legacyUid,name:'旧角色',persona:'旧人格',expected_version:0});
  await api('companion-memory',{note_uid:legacyUid,content:'旧角色记忆',expected_version:0});
  await stop();

  // Rebuild the pre-bookshelf shape, then restart through the additive migration.
  const db=new DatabaseSync(path.join(tmp,'alongside.db'));
  db.exec("DROP TRIGGER IF EXISTS notes_bookshelf_uid_immutable; DELETE FROM bookshelf_profiles; DELETE FROM bookshelf_memories; DELETE FROM bookshelves; UPDATE notes SET bookshelf_uid=NULL, icon='notebook';");
  db.prepare('INSERT INTO companion_profiles(user,note_uid,name,persona,version) VALUES (?,?,?,?,2)').run('owner',legacyUid,'旧角色','旧人格');
  db.prepare('INSERT INTO companion_memories(user,note_uid,content,version) VALUES (?,?,?,2)').run('owner',legacyUid,'旧角色记忆');
  db.close();
  await start();

  let shelves=await api('bookshelves');
  assert.equal(shelves.status,200);
  assert.equal(shelves.data.bookshelves.length,1);
  const shelf=shelves.data.bookshelves[0];
  assert.equal(shelf.agent_name,'旧角色');
  assert.equal(shelf.notes.length,1);
  assert.equal(shelf.notes[0].note_uid,legacyUid);
  assert.equal(shelf.notes[0].page_count,1);

  created=await api('notes',{title:'新主题',session:'new-session',content_md:'# 新主题',bookshelf_uid:shelf.bookshelf_uid,icon:'lightbulb'});
  assert.equal(created.status,200);
  const newUid=created.data.note_uid;
  assert.equal(created.data.bookshelf_uid,shelf.bookshelf_uid);
  let profile=await api('companion-profile?note_uid='+newUid);
  assert.equal(profile.data.name,'旧角色');
  assert.equal(profile.data.version,2);
  let memory=await api('companion-memory?note_uid='+newUid);
  assert.equal(memory.data.content,'旧角色记忆');

  let icon=await api('bookshelves/note-icon',{note_uid:newUid,icon:'compass'});
  assert.equal(icon.status,200);
  assert.equal(icon.data.note.icon,'compass');
  assert.equal((await api('bookshelves/note-icon',{note_uid:newUid,icon:'emoji'})).status,400);
  assert.equal((await api('notes',{title:'越权',session:'bad',content_md:'x',bookshelf_uid:'bs-00000000-000000-abcdabcd'})).status,404);

  created=await api('bookshelves',{title:'临时角色'});
  assert.equal(created.status,200);
  const temporary=created.data.bookshelf;
  let moved=await api('bookshelves/move-note',{note_uid:newUid,target_bookshelf_uid:temporary.bookshelf_uid});
  assert.equal(moved.status,200);
  profile=await api('companion-profile?note_uid='+newUid);
  assert.equal(profile.data.name,'');
  moved=await api('bookshelves/move-note',{note_uid:newUid,target_bookshelf_uid:shelf.bookshelf_uid});
  assert.equal(moved.status,200);
  profile=await api('companion-profile?note_uid='+newUid);
  assert.equal(profile.data.name,'旧角色');
  const deleted=await api('bookshelves/delete',{bookshelf_uid:temporary.bookshelf_uid,expected_version:temporary.version});
  assert.equal(deleted.status,200);
  shelves=await api('bookshelves');
  assert.equal(shelves.data.bookshelves.some(s=>s.bookshelf_uid===temporary.bookshelf_uid),false);

  // A second restart must not duplicate shelves or overwrite the shelf profile.
  await stop();await start();
  shelves=await api('bookshelves');
  assert.equal(shelves.data.bookshelves.length,1);
  assert.equal(shelves.data.bookshelves[0].notes.length,2);
  profile=await api('companion-profile?note_uid='+newUid);
  assert.equal(profile.data.name,'旧角色');
  memory=await api('companion-memory?note_uid='+newUid);
  assert.equal(memory.data.content,'旧角色记忆');
});
