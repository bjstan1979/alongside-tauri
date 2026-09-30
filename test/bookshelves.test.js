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
  assert.equal(shelf.title,'旧角色');
  assert.equal(shelf.notes.length,1);
  assert.equal(shelf.notes[0].note_uid,legacyUid);
  assert.equal(shelf.notes[0].page_count,1);

  created=await api('notes',{title:'新主题',session:'new-session',content_md:'# 新主题',bookshelf_uid:shelf.bookshelf_uid,icon:'lightbulb'});
  assert.equal(created.status,200);
  const newUid=created.data.note_uid;
  assert.equal(created.data.bookshelf_uid,shelf.bookshelf_uid);
  assert.equal(created.data.session,shelf.session);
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

  // A topical note follows the explicitly selected shelf. The source shelf's
  // conversation must stay there rather than being rewritten onto the target.
  await api('messages',{session:shelf.session,role:'user',text:'源书架上下文不能被跨架建题搬走',turn_id:'cross-shelf-new'});
  const foreignTargetShelf=(await api('bookshelves',{title:'跨架目标角色'})).data.bookshelf;
  const crossNote=await api('notes',{title:'跨架新主题',session:shelf.session,content_md:'# 跨架新主题',bookshelf_uid:foreignTargetShelf.bookshelf_uid});
  assert.equal(crossNote.status,200,JSON.stringify(crossNote.data));
  assert.equal(crossNote.data.bookshelf_uid,foreignTargetShelf.bookshelf_uid);
  assert.equal(crossNote.data.session,foreignTargetShelf.session);
  let crossDb=new DatabaseSync(path.join(tmp,'alongside.db'));
  assert.equal(crossDb.prepare('SELECT count(*) n FROM messages WHERE user=? AND session=?').get('owner',shelf.session).n,1);
  assert.equal(crossDb.prepare('SELECT count(*) n FROM messages WHERE user=? AND session=?').get('owner',foreignTargetShelf.session).n,0);
  crossDb.close();
  assert.equal((await api('bookshelves/update',{bookshelf_uid:foreignTargetShelf.bookshelf_uid,expected_version:foreignTargetShelf.version,title:'跨架目标角色改名'})).status,200);
  assert.equal((await api('notes/delete',{note_uid:crossNote.data.note_uid})).status,200);
  assert.equal((await api('bookshelves/delete',{bookshelf_uid:foreignTargetShelf.bookshelf_uid,expected_version:foreignTargetShelf.version+1})).status,200);

  created=await api('bookshelves',{title:'临时角色'});
  assert.equal(created.status,200);
  const temporary=created.data.bookshelf;
  // An old empty shelf may predate the session column; moving a note in must mint one.
  const nullSessionDb=new DatabaseSync(path.join(tmp,'alongside.db'));
  nullSessionDb.prepare('UPDATE bookshelves SET session=NULL WHERE user=? AND bookshelf_uid=?').run('owner',temporary.bookshelf_uid);
  nullSessionDb.close();
  let moved=await api('bookshelves/move-note',{note_uid:newUid,target_bookshelf_uid:temporary.bookshelf_uid});
  assert.equal(moved.status,200);
  assert.match(moved.data.note.session,/^s-/);
  assert.equal(moved.data.note.session,(await api('bookshelves')).data.bookshelves.find(s=>s.bookshelf_uid===temporary.bookshelf_uid).session);
  profile=await api('companion-profile?note_uid='+newUid);
  assert.equal(profile.data.name,'');
  moved=await api('bookshelves/move-note',{note_uid:newUid,target_bookshelf_uid:shelf.bookshelf_uid});
  assert.equal(moved.status,200);
  profile=await api('companion-profile?note_uid='+newUid);
  assert.equal(profile.data.name,'旧角色');
  const disposableShelf=(await api('bookshelves',{title:'待清理角色'})).data.bookshelf;
  const shelfCleanupDb=new DatabaseSync(path.join(tmp,'alongside.db'));
  shelfCleanupDb.prepare("INSERT INTO reference_assets(id,user,name,kind,mime,size,original,retained) VALUES(?,?,?,?,?,?,X'00',0)").run('shelf-disposable','owner','未共享','md','text/plain',1);
  shelfCleanupDb.prepare("INSERT INTO reference_assets(id,user,name,kind,mime,size,original,retained) VALUES(?,?,?,?,?,?,X'00',1)").run('shelf-retained','owner','已保留','md','text/plain',1);
  shelfCleanupDb.prepare('INSERT INTO note_references(user,note_uid,bookshelf_uid,reference_id) VALUES(?,?,?,?)').run('owner','legacyUid',disposableShelf.bookshelf_uid,'shelf-disposable');
  shelfCleanupDb.prepare('INSERT INTO note_references(user,note_uid,bookshelf_uid,reference_id) VALUES(?,?,?,?)').run('owner','legacyUid',disposableShelf.bookshelf_uid,'shelf-retained');
  shelfCleanupDb.close();
  assert.equal((await api('bookshelves/delete',{bookshelf_uid:disposableShelf.bookshelf_uid,expected_version:disposableShelf.version})).status,200);
  const cleanupAfter=new DatabaseSync(path.join(tmp,'alongside.db'));
  assert.deepEqual(cleanupAfter.prepare("SELECT id FROM reference_assets WHERE id LIKE 'shelf-%' ORDER BY id").all().map(row=>({id:row.id})),[{id:'shelf-retained'}]);
  assert.equal(cleanupAfter.prepare('SELECT count(*) n FROM note_references WHERE bookshelf_uid=?').get(disposableShelf.bookshelf_uid).n,0);
  cleanupAfter.close();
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

  // Reproduce the bad v1 convergence: all note pointers were moved to a sparse
  // session owned by a newly updated topic, while the rich agent conversation
  // remained in the old session. The repair must choose by durable history.
  for(let i=0;i<12;i++)await api('messages',{session:shelf.session,role:i%2?'assistant':'user',text:'主历史 '+i,turn_id:'rich-'+i});
  await stop();
  const badConvergence=new DatabaseSync(path.join(tmp,'alongside.db'));
  const sparseSession='s-sparse-recent-000001';
  const run=(sql,...args)=>badConvergence.prepare(sql).run(...args);
  run('INSERT OR IGNORE INTO context_bindings(user,session,note_uid) VALUES(?,?,?)','owner',shelf.session,legacyUid);
  run('INSERT OR IGNORE INTO context_bindings(user,session,note_uid) VALUES(?,?,?)','owner',sparseSession,newUid);
  run('INSERT OR IGNORE INTO context_scope_bindings(user,session,bookshelf_uid) VALUES(?,?,?)','owner',sparseSession,shelf.bookshelf_uid);
  run("UPDATE bookshelves SET title='新主题',session=? WHERE user='owner' AND bookshelf_uid=?",sparseSession,shelf.bookshelf_uid);
  run("UPDATE notes SET session=?,updated_at=datetime('now','localtime') WHERE user='owner' AND bookshelf_uid=?",sparseSession,shelf.bookshelf_uid);
  run('DELETE FROM bookshelf_session_owners');
  run('DELETE FROM bookshelf_title_markers');
  run("UPDATE notes SET updated_at=datetime('now','+1 hour') WHERE user='owner' AND note_uid=?",newUid);
  run("INSERT INTO messages(user,session,role,text,turn_id) VALUES('owner',?,'user','sparse','sparse')",sparseSession);
  badConvergence.close();
  await start();
  let repaired=(await api('bookshelves')).data.bookshelves.find(s=>s.bookshelf_uid===shelf.bookshelf_uid);
  assert.equal(repaired.title,'旧角色');
  assert.equal(repaired.session,shelf.session);
  assert.ok(repaired.notes.every(n=>n.session===shelf.session));
  const repairedMessages=await api('messages?session='+encodeURIComponent(shelf.session)+'&limit=500&turns=100');
  assert.equal(repairedMessages.status,200);
  assert.equal(repairedMessages.data.messages.length,14);
  assert.ok(repairedMessages.data.messages.some(m=>m.text==='sparse'));
  assert.ok(repairedMessages.data.messages.some(m=>m.text==='源书架上下文不能被跨架建题搬走'));

  // An explicit shelf-level restart is user intent and must survive restarts.
  let restartNote=(await api('notes/get',{note_uid:legacyUid})).data.note;
  const manualSession='s-manual-restart-000001';
  const restarted=await api('session',{action:'restart',note_uid:legacyUid,session:restartNote.session,expected_version:restartNote.version,next_session:manualSession});
  assert.equal(restarted.status,200,JSON.stringify(restarted.data));
  assert.equal((await api('messages',{session:manualSession,role:'user',text:'手动新会话',turn_id:'manual-1'})).status,200);
  await stop();await start();
  repaired=(await api('bookshelves')).data.bookshelves.find(s=>s.bookshelf_uid===shelf.bookshelf_uid);
  assert.equal(repaired.session,manualSession);
  assert.ok(repaired.notes.every(n=>n.session===manualSession));

  // The shelf session picker exposes both legacy and manually renewed threads.
  const listed=await api('bookshelves/sessions?bookshelf_uid='+encodeURIComponent(shelf.bookshelf_uid));
  assert.equal(listed.status,200,JSON.stringify(listed.data));
  const listedSessions=listed.data.sessions;
  assert.ok(listedSessions.some(s=>s.session===manualSession&&s.current&&s.preview==='手动新会话'));
  assert.ok(listedSessions.some(s=>s.session===shelf.session&&!s.current&&s.message_count===14));
  let selected=await api('bookshelves/session',{bookshelf_uid:shelf.bookshelf_uid,session:shelf.session,expected_version:listed.data.bookshelf.version});
  assert.equal(selected.status,200,JSON.stringify(selected.data));
  assert.equal(selected.data.bookshelf.session,shelf.session);
  assert.ok(selected.data.notes.every(n=>n.session===shelf.session));
  assert.equal((await api('messages?session='+encodeURIComponent(manualSession)+'&limit=20&turns=20')).data.messages.length,1);
  selected=await api('bookshelves/session',{bookshelf_uid:shelf.bookshelf_uid,session:manualSession,expected_version:selected.data.bookshelf.version});
  assert.equal(selected.status,200,JSON.stringify(selected.data));
  assert.ok(selected.data.notes.every(n=>n.session===manualSession));
  const staleWrite=await api('messages',{session:shelf.session,role:'user',text:'陈旧客户端不应写回旧会话',turn_id:'stale-after-rekey'});
  assert.equal(staleWrite.status,409,JSON.stringify(staleWrite.data));
  assert.equal(staleWrite.data.session,manualSession);
  assert.equal((await api('messages?session='+encodeURIComponent(shelf.session)+'&limit=20&turns=20')).status,200);
  const foreignShelf=(await api('bookshelves',{title:'其它角色'})).data.bookshelf;
  assert.equal((await api('bookshelves/session',{bookshelf_uid:shelf.bookshelf_uid,session:foreignShelf.session,expected_version:selected.data.bookshelf.version})).status,409);
  assert.equal((await api('bookshelves/session/delete',{bookshelf_uid:shelf.bookshelf_uid,session:manualSession,expected_version:selected.data.bookshelf.version})).status,409);
  assert.equal((await api('bookshelves/session/delete',{bookshelf_uid:shelf.bookshelf_uid,session:foreignShelf.session,expected_version:selected.data.bookshelf.version})).status,409);
  const archiveSeedDb=new DatabaseSync(path.join(tmp,'alongside.db'));
  archiveSeedDb.prepare('INSERT INTO context_archives(id,user,note_uid,scope,body,created_at) VALUES(?,?,?,?,?,?)')
    .run('ctx-bookshelf-session-delete','owner',shelf.bookshelf_uid,'chat:'+shelf.session,'[]',1);
  archiveSeedDb.prepare('INSERT INTO context_archive_epochs(user,note_uid,scope,version) VALUES(?,?,?,?)')
    .run('owner',shelf.bookshelf_uid,'chat:'+shelf.session,1);
  archiveSeedDb.close();
  const deletedHistory=await api('bookshelves/session/delete',{bookshelf_uid:shelf.bookshelf_uid,session:shelf.session,expected_version:selected.data.bookshelf.version});
  assert.equal(deletedHistory.status,200,JSON.stringify(deletedHistory.data));
  assert.equal(deletedHistory.data.sessions.some(s=>s.session===shelf.session),false);
  assert.equal(deletedHistory.data.sessions.some(s=>s.session===manualSession&&s.current),true);
  const sessionCleanupDb=new DatabaseSync(path.join(tmp,'alongside.db'));
  assert.equal(sessionCleanupDb.prepare('SELECT count(*) n FROM messages WHERE user=? AND session=?').get('owner',shelf.session).n,0);
  assert.equal(sessionCleanupDb.prepare('SELECT count(*) n FROM context_scope_bindings WHERE user=? AND session=?').get('owner',shelf.session).n,0);
  assert.equal(sessionCleanupDb.prepare("SELECT count(*) n FROM context_archives WHERE user=? AND scope=?").get('owner','chat:'+shelf.session).n,0);
  assert.equal(sessionCleanupDb.prepare("SELECT count(*) n FROM context_archive_epochs WHERE user=? AND scope=?").get('owner','chat:'+shelf.session).n,0);
  sessionCleanupDb.close();
  assert.equal((await api('bookshelves/delete',{bookshelf_uid:foreignShelf.bookshelf_uid,expected_version:foreignShelf.version})).status,200);

  const makeSource=async(title,pages)=>{
    const source=await api('notes',{title,session:'source-'+title,content_md:'# '+title,bookshelf_uid:shelf.bookshelf_uid});
    let version=source.data.version;const ids=[];
    for(const pageTitle of pages){
      const created=await api('note-pages',{note_uid:source.data.note_uid,expected_version:version,action:'create'});
      assert.equal(created.status,200,JSON.stringify(created.data));
      version=created.data.note.version;ids.push(created.data.note.page_id);
      const saved=await api('notes',{note_uid:source.data.note_uid,expected_version:version,page_id:created.data.note.page_id,session:'source-'+title,title:pageTitle,content_md:'# '+pageTitle+'\n\n'+pageTitle+'正文',content_json:{format:'alongside-blocknote',schema:1,blocks:[{id:'block-'+pageTitle,type:'paragraph',props:{textColor:'default',backgroundColor:'default',textAlignment:'left'},content:[{type:'text',text:pageTitle+'正文',styles:{}}],children:[]}]}});
      assert.equal(saved.status,200,JSON.stringify(saved.data));
      version=saved.data.version;
    }
    return {uid:source.data.note_uid,version,page_ids:ids};
  };

  // Multiple selected pages merge into one newly-created same-shelf receiver.
  const first=await makeSource('页面源一',['转移一','转移二']);
  let moveNew=await api('note-pages/move-to-note',{note_uid:first.uid,expected_version:first.version,page_ids:first.page_ids,target_title:'新建接收笔记',turn_id:'move-turn'});
  assert.equal(moveNew.status,200,JSON.stringify(moveNew.data));
  assert.deepEqual(moveNew.data.note.pages.map(p=>p.page_id),['page-1']);
  assert.deepEqual(moveNew.data.target.pages.map(p=>p.title),['新建接收笔记','转移二']);
  assert.equal(moveNew.data.target.note_uid&&moveNew.data.target.bookshelf_uid,shelf.bookshelf_uid);
  assert.equal(moveNew.data.target.version,1);
  assert.match(moveNew.data.target.content_md,/转移一正文/);
  assert.equal(moveNew.data.moved[0].target_page_id,'page-1');
  assert.equal(moveNew.data.moved[1].target_page_id,first.page_ids[1]);
  let targetRevisions=await api('note-revisions?note_uid='+moveNew.data.target.note_uid+'&limit=20');
  assert.equal(targetRevisions.data.revisions.filter(r=>r.tool_name==='move_pages_to_note').length,2);
  let sourceRevisions=await api('note-revisions?note_uid='+first.uid+'&limit=30');
  assert.ok(sourceRevisions.data.revisions.some(r=>r.tool_name==='move_pages_to_note'));

  // The same tool appends another batch to an existing receiver with target CAS.
  const second=await makeSource('页面源二',['追加一','追加二']);
  let target=(await api('notes/get',{note_uid:moveNew.data.target.note_uid})).data.note;
  const stale=await api('note-pages/move-to-note',{note_uid:second.uid,expected_version:second.version,page_ids:second.page_ids,target_note_uid:target.note_uid,target_expected_version:target.version+1,target_title:'不应使用'});
  assert.equal(stale.status,409);
  const moveExisting=await api('note-pages/move-to-note',{note_uid:second.uid,expected_version:second.version,page_ids:second.page_ids,target_note_uid:target.note_uid,target_expected_version:target.version});
  assert.equal(moveExisting.status,200,JSON.stringify(moveExisting.data));
  assert.deepEqual(moveExisting.data.target.pages.map(p=>p.title),['新建接收笔记','转移二','追加一','追加二']);
  assert.equal(moveExisting.data.target.version,target.version+1);
  assert.equal(moveExisting.data.target.bookshelf_uid,shelf.bookshelf_uid);

  // Cross-shelf receivers are rejected before any source page changes.
  const otherShelf=(await api('bookshelves',{title:'其它书架'})).data.bookshelf;
  const otherTarget=(await api('notes',{title:'其它书架目标',session:'other-target',content_md:'# 其它书架目标',bookshelf_uid:otherShelf.bookshelf_uid})).data;
  const third=await makeSource('页面源三',['跨架页']);
  const crossShelf=await api('note-pages/move-to-note',{note_uid:third.uid,expected_version:third.version,page_ids:third.page_ids,target_note_uid:otherTarget.note_uid,target_expected_version:otherTarget.version});
  assert.equal(crossShelf.status,409);
  assert.deepEqual((await api('note-pages?note_uid='+third.uid)).data.pages.map(p=>p.page_id),['page-1',...third.page_ids]);

  // A mid-batch failure rolls back source removal, target creation, and all copies.
  const rollback=await makeSource('回滚源',['回滚一','FAIL-EXTRACTION']);
  const rollbackDb=new DatabaseSync(path.join(tmp,'alongside.db'));
  rollbackDb.exec("CREATE TRIGGER fail_page_move BEFORE INSERT ON note_pages WHEN NEW.title='FAIL-EXTRACTION' BEGIN SELECT RAISE(ABORT,'fixture move failure'); END;");
  rollbackDb.close();
  const failed=await api('note-pages/move-to-note',{note_uid:rollback.uid,expected_version:rollback.version,page_ids:rollback.page_ids,target_title:'回滚接收'});
  assert.equal(failed.status,500);
  const rollbackAfter=await api('note-pages?note_uid='+rollback.uid);
  assert.deepEqual(rollbackAfter.data.pages.map(p=>p.page_id),['page-1',...rollback.page_ids]);
  const cleanupDb=new DatabaseSync(path.join(tmp,'alongside.db'));
  cleanupDb.exec('DROP TRIGGER fail_page_move');
  cleanupDb.close();
});
