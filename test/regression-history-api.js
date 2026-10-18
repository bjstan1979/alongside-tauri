"use strict";
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite'),assert=require('node:assert/strict');
(async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-history-api-'));
  for(const f of require('./_server-files.js').ROOT_MODULES)fs.copyFileSync(path.join(__dirname,'..',f),path.join(tmp,f));
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const base='http://127.0.0.1:'+port,token='history-api-fixture';
  let child,db,count=0;
  const check=(name,ok)=>{assert.ok(ok,name);count++;console.log('PASS: '+name);};
  const api=async(url,body,auth=token)=>{if(url.startsWith('/api/note-revisions?'))url+='&limit=100';const r=await fetch(base+url,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,data:await r.json()};};
  const start=async()=>{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<80;i++){if(await api('/api/session').then(r=>r.status===200).catch(()=>false))return;await new Promise(r=>setTimeout(r,100));}throw new Error('test bridge did not start');
  };
  try{
    await start();
    const note=(await api('/api/notes',{title:'历史测试',session:'history-api',content_md:'# 历史测试\n现在的内容'})).data;
    const uid=note.note_uid,addRev=b=>api('/api/note-revisions',{note_uid:uid,origin:'user',...b});
    await addRev({content_md:'# 历史测试\n旧版本'});
    const first=(await api('/api/note-revisions?note_uid='+uid)).data.revisions[0];
    /* 单用户：旧版成员的消息仍留在库里（user≠owner），不得被收录为来源 */
    const other='not-a-valid-token';
    const legacyDb=new DatabaseSync(path.join(tmp,'alongside.db'));
    const foreign={id:Number(legacyDb.prepare("INSERT INTO messages(user,session,role,text) VALUES('legacy-member','history-api','assistant','别人的消息')").run().lastInsertRowid)};
    legacyDb.close();
    check('foreign message cannot become collection source',(await addRev({content_md:'不应写入',source_message_id:foreign.id})).status===400);
    const ids=[];
    for(let i=0;i<37;i++)ids.push((await api('/api/messages',{session:'history-api',turn_id:'same-turn',role:i%2?'assistant':'user',text:'完整消息'+i+'。'.repeat(1300)})).data.id);
    await api('/api/messages',{session:'different-session',turn_id:'same-turn',role:'assistant',text:'另一个会话不能混进来'});
    await addRev({origin:'agent',session:'history-api',turn_id:'same-turn',content_md:'# 历史测试\n修改后'});
    const rev=(await api('/api/note-revisions?note_uid='+uid)).data.revisions[0];
    const query='/api/note-revisions/conversation?id='+rev.id+'&note_uid='+uid;
    const page1=(await api(query)).data,page2=(await api(query+'&cursor='+page1.next_cursor)).data;
    check('complete turn paginates without lost or duplicate messages',page1.more && !page2.more && JSON.stringify([...page1.messages,...page2.messages].map(m=>m.id))===JSON.stringify(ids));
    check('UI conversation text is not truncated',page1.messages[0].text.length>1300);
    check('conversation endpoint enforces token and note scope',(await api(query,undefined,other)).status===401 && (await api(query.replace(uid,'missing'))).status===404);
    await addRev({content_md:'# 历史测试\n收录',source_message_id:ids[1]});
    const sourceRev=(await api('/api/note-revisions?note_uid='+uid)).data.revisions[0];
    check('collection remains user-owned and derives original session and turn',sourceRev.origin==='user' && sourceRev.source_message_id===ids[1] && sourceRev.session==='history-api' && sourceRev.turn_id==='same-turn');
    await addRev({content_md:'# 历史测试\n手写',session:'history-api'});
    const manual=(await api('/api/note-revisions?note_uid='+uid)).data.revisions[0];
    const near=(await api('/api/note-revisions/conversation?id='+manual.id+'&note_uid='+uid)).data;
    check('manual edits label temporal context as nearby not causal',near.kind==='nearby');
    check('legacy manual edit without captured session does not guess association',(await api('/api/note-revisions/conversation?id='+first.id+'&note_uid='+uid)).data.kind==='none');
    const payload={id:first.id,note_uid:uid,expected_version:note.version};
    check('restore refuses missing version and mismatched note',(await api('/api/note-revisions/restore',{...payload,expected_version:null})).status===409 && (await api('/api/note-revisions/restore',{...payload,note_uid:'missing'})).status===404);
    // A failing note write must roll back both added revisions, not leave a false restore event.
    db=new DatabaseSync(path.join(tmp,'alongside.db'));
    db.exec("CREATE TRIGGER fail_restore BEFORE UPDATE ON notes BEGIN SELECT RAISE(ABORT,'fixture restore failure'); END");
    const ledgerBefore=(await api('/api/note-revisions?note_uid='+uid)).data.revisions;
    check('failed restore returns an error',(await api('/api/note-revisions/restore',payload)).status===500);
    check('restore transaction rolls back revision writes',JSON.stringify((await api('/api/note-revisions?note_uid='+uid)).data.revisions)===JSON.stringify(ledgerBefore));
    db.exec('DROP TRIGGER fail_restore');db.close();db=null;
    const concurrent=await Promise.all([api('/api/note-revisions/restore',payload),api('/api/note-revisions/restore',payload)]);
    check('only one concurrent restore can commit',JSON.stringify(concurrent.map(r=>r.status).sort())==='[200,409]');
    const result=concurrent.find(r=>r.status===200).data;
    const ledger=(await api('/api/note-revisions?note_uid='+uid)).data.revisions;
    check('restore appends a user revision pointing at original version',ledger[0].origin==='user' && ledger[0].restored_from===first.id);
    check('old ledger entries remain and current version is backed up',ledger.length===ledgerBefore.length+2 && ledger.slice(2).every((r,i)=>r.id===ledgerBefore[i].id));
    const backup=(await api('/api/note-revisions/get?id='+ledger[1].id+'&note_uid='+uid)).data.revision;
    check('backup contains exact pre-restore saved text',backup.content_md==='# 历史测试\n现在的内容');
    check('restoring identical current content is a no-op',(await api('/api/note-revisions/restore',{...payload,expected_version:result.note.version})).data.unchanged===true);
    await new Promise(resolve=>{child.once('exit',resolve);child.kill();});await start();
    const persisted=(await api('/api/notes/get',{note_uid:uid})).data.note;
    check('schema migration is restart-safe and restore survives restart',persisted.content_md==='# 历史测试\n旧版本' && (await api('/api/note-revisions?note_uid='+uid)).data.revisions[0].restored_from===first.id);
    console.log(`${count} history API checks passed`);
  }finally{db?.close();child?.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
