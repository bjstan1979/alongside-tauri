'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{DatabaseSync}=require('node:sqlite');
const {PNG}=require('./reference-fixtures.cjs');

test('bridge privacy, input validation, literal search and atomic note deletion',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-safety-')),root=path.resolve(__dirname,'..');
  for(const f of fs.readdirSync(root).filter(x=>/^alongside-.*\.js$/.test(x)))fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='safety-owner';let child,db;
  const start=async()=>{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:'',ALONGSIDE_HTTPS_PORT:'',ALONGSIDE_HTTP_DISABLED:'0'},stdio:'ignore'});
    for(let i=0;i<100;i++){try{await fetch(base);return;}catch{}await new Promise(r=>setTimeout(r,50));}throw Error('bridge startup failed');
  };
  const stop=async()=>{const exited=once(child,'exit');child.kill('SIGTERM');await exited;};
  t.after(async()=>{db?.close();if(child?.exitCode===null&&child?.signalCode===null)await stop();});
  await start();db=new DatabaseSync(path.join(tmp,'alongside.db'));
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')};};
  await t.test('null, primitive, arrays and invalid logs fail with 400',async()=>{
    for(const p of ['antigravity/complete','messages','notes/get','logs'])assert.equal((await api(p,null)).status,400,p);
    for(const value of [true,3,'hello',[]])assert.equal((await api('messages',value)).status,400);
    assert.equal((await api('logs',[null])).status,400);
    assert.equal((await api('logs',[{tag:'fixture',detail:'ok'}])).status,200);
  });
  await t.test('messages reject invalid roles, text and oversized metadata',async()=>{
    for(const body of [{role:'bogus',text:'x'},{role:'user',text:{}},{role:'user',text:'x'.repeat(1048577)}])assert.equal((await api('messages',body)).status,400);
    assert.equal((await api('messages',{role:'assistant',text:'x',meta:{data:'x'.repeat(65536)}})).status,413);
    const created=(await api('notes',{session:'default',title:'检索边界',content_md:'# 检索边界'})).data;
    const note_uid=created.note_uid,session=created.session;
    assert.equal((await api('messages',{session,role:'user',text:'find 100% literal_a'})).status,200);
    assert.equal((await api('messages',{session,role:'user',text:'ordinary'})).status,200);
    assert.equal((await api('notes/search',{q:'%',note_uid})).data.messages.length,1);
    assert.equal((await api('notes/search',{q:'_',note_uid})).data.messages.length,1);
    await api('messages',{session,role:'assistant',text:'归属测试：我的建议',meta:{kind:'response'}});
    await api('messages',{session,role:'user',text:'归属测试：我没有这样判断'});
    const hits=(await api('notes/search',{q:'归属测试',note_uid})).data.messages;
    assert.deepEqual(hits.map(m=>m.role),['user','assistant']);assert.ok(hits.every(m=>Number.isInteger(m.id)));
  });
  await t.test('empty/NULL member tokens never authenticate a tokenless request',async()=>{
    db.prepare("INSERT INTO users(name,token,disabled) VALUES('ghost-empty','',0)").run();
    db.prepare("INSERT INTO users(name,token,disabled) VALUES('ghost-null',NULL,0)").run();
    assert.equal((await fetch(base+'/api/notes')).status,401,'空令牌行不能让无令牌请求通过');
    assert.equal((await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})})).status,401,'MCP 同样拒绝');
  });

  await t.test('images require owner access, browser cookie is image-only and revocable',async()=>{
    const member=await api('users',{name:'alice'});assert.equal(member.status,200);const alice=member.data.token;
    const memberRow=db.prepare("SELECT token,token_sealed,token_algo FROM users WHERE name='alice'").get();
    assert.match(memberRow.token,/^[a-f0-9]{64}$/,'成员令牌只存 SHA-256');
    assert.equal(memberRow.token_algo,'sha256');
    assert.match(memberRow.token_sealed,/^enc:v1:/,'可查看令牌必须加密存储');
    assert.notEqual(memberRow.token,alice,'数据库不得出现令牌明文');
    assert.equal((await api('users/token',{member_id:member.data.member_id,version:1})).data.token,alice,'owner 仍可解密查看');
    const uploaded=await api('upload_image',{dataUrl:'data:image/png;base64,'+PNG},alice);assert.equal(uploaded.status,200);
    const url=uploaded.data.url,cookie=uploaded.cookie.split(';')[0];
    assert.match(url,/\/img-[0-9a-f-]{36}\.png$/);assert.match(uploaded.cookie,/HttpOnly/);assert.match(uploaded.cookie,/Path=\/images\//);
    assert.equal((await fetch(base+url)).status,401);
    assert.equal((await fetch(base+url,{headers:{'X-Alongside-Token':token}})).status,404);
    assert.equal((await fetch(base+url,{headers:{Cookie:cookie}})).status,200);
    assert.equal((await fetch(base+url,{method:'HEAD',headers:{Cookie:cookie}})).headers.get('cache-control'),'private, no-store');
    const ranged=await fetch(base+url,{headers:{Cookie:cookie,Range:'bytes=0-3'}});
    assert.equal(ranged.status,206,'媒体 Range 必须返回 206');
    assert.match(ranged.headers.get('content-range'),/^bytes 0-3\/\d+$/);
    assert.equal((await ranged.arrayBuffer()).byteLength,4);
    assert.equal(ranged.headers.get('accept-ranges'),'bytes');
    const badRange=await fetch(base+url,{headers:{Cookie:cookie,Range:'bytes=999999-'}});
    assert.equal(badRange.status,416,'越界 Range 必须 416');
    assert.match(badRange.headers.get('content-range'),/^bytes \*\/\d+$/);
    assert.equal((await fetch(base+'/api/messages',{headers:{Cookie:cookie}})).status,401);
    assert.equal((await fetch(base+url,{headers:{Cookie:cookie+'tamper'}})).status,401);
    db.prepare("UPDATE users SET disabled=1 WHERE name='alice'").run();
    assert.equal((await fetch(base+url,{headers:{Cookie:cookie}})).status,401);
    db.prepare("UPDATE users SET disabled=0,token='rotated' WHERE name='alice'").run();
    assert.equal((await fetch(base+url,{headers:{Cookie:cookie}})).status,401);
  });
  await t.test('delete rejects running jobs, rolls back failure, keeps shared sources and other owners',async()=>{
    db.exec(`INSERT INTO notes(user,note_uid,session,title,content_md) VALUES('owner','delete-me','session-delete','100% literal_a','body');
      INSERT INTO note_revisions(user,note_uid,seq,origin,actor,content_md) VALUES('owner','delete-me',1,'user','user','body');
      INSERT INTO note_agreements(user,note_uid) VALUES('owner','delete-me');
      INSERT INTO context_views VALUES('owner','delete-me','session-delete',1,0,'[]');
      INSERT INTO context_bindings VALUES('owner','session-delete','delete-me');
      INSERT INTO reference_assets(id,user,name,kind,mime,size,original) VALUES('unused','owner','a','md','text/plain',1,X'61'),('shared','owner','b','md','text/plain',1,X'62');
      INSERT INTO note_references(user,note_uid,bookshelf_uid,reference_id,shared)
        VALUES('owner','delete-me',(SELECT bookshelf_uid FROM notes WHERE user='owner' AND note_uid='delete-me'),'unused',0),
              ('owner','delete-me',(SELECT bookshelf_uid FROM notes WHERE user='owner' AND note_uid='delete-me'),'shared',1),
              ('alice','delete-me','alice-shelf','other-user',0);
      INSERT INTO planned_tasks(id,user,note_uid,title,instruction,reference_ids,model,effort,web,created_at,paused) VALUES('t','owner','delete-me','t','t','[]','model','',0,0,1);
      INSERT INTO task_runs(id,task_id,user,note_uid,status,due_at,created_at,task_config) VALUES('r','t','owner','delete-me','running',0,0,'{}');`);
    assert.equal((await api('notes?q='+encodeURIComponent('%'))).data.notes.length,1);
    assert.equal((await api('notes/delete',{note_uid:'delete-me'})).status,409);
    db.exec("UPDATE task_runs SET status='cancelled';CREATE TRIGGER deletion_failure BEFORE DELETE ON note_agreements BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
    assert.equal((await api('notes/delete',{note_uid:'delete-me'})).status,500);
    assert.equal(db.prepare("SELECT count(*) n FROM notes WHERE note_uid='delete-me'").get().n,1);
    assert.equal(db.prepare("SELECT count(*) n FROM note_revisions WHERE note_uid='delete-me'").get().n,1);
    db.exec('DROP TRIGGER deletion_failure');assert.equal((await api('notes/delete',{note_uid:'delete-me'})).status,200);
    for(const table of ['notes','note_revisions','note_agreements','planned_tasks','task_runs','context_views','context_bindings'])assert.equal(db.prepare('SELECT count(*) n FROM '+table+" WHERE user='owner' AND note_uid='delete-me'").get().n,0,table);
    assert.equal(db.prepare("SELECT count(*) n FROM note_references WHERE user='owner' AND reference_id IN ('unused','shared')").get().n,2,'note deletion preserves the shelf library');
    assert.equal(db.prepare("SELECT count(*) n FROM reference_assets WHERE id='unused'").get().n,1);
    assert.equal(db.prepare("SELECT count(*) n FROM reference_assets WHERE id='shared'").get().n,1);
    assert.equal(db.prepare("SELECT count(*) n FROM note_references WHERE user='alice'").get().n,1);
  });
  await t.test('legacy images are attributed once; later references cannot steal ownership',async()=>{
    await stop();fs.writeFileSync(path.join(tmp,'images','img-legacy.png'),Buffer.from(PNG,'base64'));
    db.exec("DELETE FROM image_migrations;INSERT INTO notes(user,note_uid,session,title,content_md) VALUES('owner','legacy','legacy','legacy','![](/images/img-legacy.png)');");
    await start();assert.equal((await fetch(base+'/images/img-legacy.png',{headers:{'X-Alongside-Token':token}})).status,200);
    assert.equal((await fetch(base+'/images/img-legacy.png',{headers:{'X-Alongside-Token':'rotated'}})).status,404);
    db.exec("INSERT INTO notes(user,note_uid,session,title,content_md) VALUES('alice','steal','steal','steal','![](/images/img-legacy.png)');");
    await stop();await start();assert.equal((await fetch(base+'/images/img-legacy.png',{headers:{'X-Alongside-Token':'rotated'}})).status,404);
  });
});
