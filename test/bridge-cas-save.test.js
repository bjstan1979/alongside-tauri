'use strict';
/* H2：POST /api/notes 条件更新命中 0 行时必须回滚并 409。
   复现多进程/多连接下的真实竞态：另一个进程在 bridge 读完快照之后、
   事务内 UPDATE 之前把 notes.version 推进了，于是外层 WHERE version=? 落空。
   用 note_pages 的 AFTER UPDATE 触发器在本进程内推进 notes.version，
   模拟那个“别人先提交”的瞬间。之所以打在 note_pages 上：保存第 2 页时
   pages.write() 先 UPDATE note_pages（触发器推进 version），再执行条件
   UPDATE notes WHERE version=?——两者不同表，触发器的推进必然让后者落空。 */
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{DatabaseSync}=require('node:sqlite');

test('save route rolls back and returns 409 when the conditional version update misses',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-cas-')),root=path.resolve(__dirname,'..');
  for(const f of fs.readdirSync(root).filter(x=>/^alongside-.*\.js$/.test(x)))fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='cas-owner';let child,db;
  const start=async()=>{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:'',ALONGSIDE_HTTPS_PORT:'',ALONGSIDE_HTTP_DISABLED:'0'},stdio:'ignore'});
    for(let i=0;i<100;i++){try{await fetch(base);return;}catch{}await new Promise(r=>setTimeout(r,50));}throw Error('bridge startup failed');
  };
  const stop=async()=>{const exited=once(child,'exit');child.kill('SIGTERM');await exited;};
  t.after(async()=>{db?.close();if(child?.exitCode===null&&child?.signalCode===null)await stop();});
  await start();db=new DatabaseSync(path.join(tmp,'alongside.db'));
  const post=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};};

  // 建一篇两页笔记：第 1 页 + 一个附加页。
  const created=(await post('notes',{session:'default',title:'竞态笔记',content_md:'v1'})).data;
  const note_uid=created.note_uid,id=created.id,session=created.session;
  const opened=await post('note-pages',{note_uid,action:'create',expected_version:created.version});
  assert.equal(opened.status,200,JSON.stringify(opened.data));
  const page2=opened.data.note.page_id;
  assert.notEqual(page2,'page-1');

  const before=db.prepare('SELECT version FROM notes WHERE id=?').get(id);
  // 触发器：保存第 2 页时 pages.write() 更新 note_pages → 推进 notes.version。
  db.exec(`CREATE TRIGGER race_bump AFTER UPDATE ON note_pages WHEN NEW.note_uid='${note_uid}' BEGIN
    UPDATE notes SET version=version+1 WHERE id=${id};
  END;`);

  // 带快照里的 expected_version 保存第 2 页。
  const res=await post('notes',{id,note_uid,session,page_id:page2,expected_version:before.version,
    title:'竞态笔记',content_md:'来自败者的内容'});

  assert.equal(res.status,409,'CAS 未命中必须是 409，不能是 200');
  assert.equal(res.data.error,'note changed');
  assert.equal(res.data.updated,undefined,'不能返回 updated:true');
  assert.equal(res.data.note_uid,note_uid);
  assert.equal(res.data.id,id);
  // 409 必须带可用的当前 version：不是事务内的临时值，而是回滚后的已提交值。
  // 本夹具里推进 version 的是我们自己的事务（随回滚消失），所以已提交值仍等于快照值；
  // 真实多进程竞态下这里会是别处提交的新版本。两种情形都必须是“可重试”的值。
  assert.ok(Number.isInteger(res.data.version),'409 必须带 version，实际 '+JSON.stringify(res.data));
  assert.equal(res.data.version,before.version,'409 必须报回滚后的已提交 version');

  db.exec('DROP TRIGGER race_bump');
  // 关键回归：pages 的写入必须被回滚，不能留下“以为保存成功”的孤儿内容。
  const after=db.prepare('SELECT version FROM notes WHERE id=?').get(id);
  assert.equal(after.version,before.version,'回滚后 version 不得变化');
  const p2=db.prepare('SELECT content_md FROM note_pages WHERE user=? AND note_uid=? AND page_id=?').get('owner',note_uid,page2);
  assert.notEqual(p2.content_md,'来自败者的内容','note_pages 写入必须一并回滚');

  // 拿到 409 里的 version 重新保存必须成功（客户端的恢复路径畅通）。
  const retry=await post('notes',{id,note_uid,session,page_id:page2,expected_version:res.data.version,
    title:'竞态笔记',content_md:'v2'});
  assert.equal(retry.status,200,JSON.stringify(retry.data));
  assert.equal(retry.data.version,res.data.version+1);
  assert.equal(retry.data.updated,true);
  const saved=db.prepare('SELECT content_md FROM note_pages WHERE user=? AND note_uid=? AND page_id=?').get('owner',note_uid,page2);
  assert.equal(saved.content_md,'v2','重试成功后内容应落库');
});
