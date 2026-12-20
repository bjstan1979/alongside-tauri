'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/unit/ 前的目录 */
const {test}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {installTasks,reportDocument,publicIPv4,publicText,resolvePublicIPv4}=require('../../alongside-tasks.js');
const {installReferences}=require('../../alongside-references.js');
const {PNG}=require('../reference-fixtures.cjs');
const final=text=>({choices:[{message:{role:'assistant',content:text},finish_reason:'stop'}]});
const calls=(...names)=>({choices:[{message:{role:'assistant',content:null,tool_calls:names.map((n,i)=>({id:'call-'+i,type:'function',function:{name:typeof n==='string'?n:n.name,arguments:JSON.stringify(n.args||{})},provider_metadata:{openai:{call_id:'preserve-me'}}}))},finish_reason:'tool_calls'}]});
test('agent task CRUD is note-scoped, CAS checked, and wake authorization cannot be self-granted',async t=>{
  const f=fixture(t,{mainSession:true});
  const agent=(action,options={},scope={})=>f.api('POST','tasks/agent',{action,options,note_uid:'alice-note',session:'alice-session',...scope});
  const created=await agent('create',{title:'委派',instruction:'问题背景明确',model:'gpt-5.5',due_at:null});assert.equal(created.status,200,JSON.stringify(created));
  let task=(await agent('list')).data.tasks[0];assert.equal(task.created_by,'agent');assert.equal(task.execution_mode,'background');
  /* 完成回报 = 派单的自然回执：默认开启、不需要授权（与「陪伴者定时唤醒」不是一回事） */
  assert.equal(task.notify,1);assert.equal(created.data.notify,1);
  /* id 类型错用必须给出可行动的 404（实测模型拿任务编号去 cancel/get 连续三轮失败） */
  const wrongTypeGet=await agent('get',{id:task.id});assert.equal(wrongTypeGet.status,404);assert.match(wrongTypeGet.data.error,/运行ID/);assert.match(wrongTypeGet.data.error,/archive 或 pause/);
  const wrongTypeCancel=await agent('cancel',{id:task.id});assert.equal(wrongTypeCancel.status,404);assert.match(wrongTypeCancel.data.error,/运行ID/);
  assert.equal((await agent('edit',{id:task.id,expected_version:999,title:'冲突'})).status,409);
  assert.equal((await agent('edit',{id:task.id,expected_version:task.version,title:'新安排',schedule:{kind:'daily',time:'09:00',timezone:'Asia/Shanghai'}})).status,200);
  task=(await agent('list')).data.tasks[0];assert.equal(task.version,2);assert.equal(task.schedule.kind,'daily');
  await agent('create',{title:'立即执行',instruction:'问题背景明确',model:'gpt-5.5'});   // 省略 due_at：立即入队产生运行记录
  const runs=(await agent('list')).data.runs;assert.ok(runs.length,'省略 due_at 的 create 应立即入队产生运行记录');
  /* id 类型错用（反向）：拿运行ID当任务编号，404 也必须指明类型 */
  const wrongTypeArchive=await agent('archive',{id:runs[0].id});assert.equal(wrongTypeArchive.status,404);assert.match(wrongTypeArchive.data.error,/任务编号/);
  assert.equal((await agent('list',{}, {note_uid:'bob-note',session:'bob-session'})).status,409);
  assert.equal((await agent('create',{title:'唤醒',instruction:'继续想',model:'gpt-5.5',execution_mode:'wake'})).status,403);
  /* 误解修正（2026-10-16）：完成回报不是陪伴者自主定时唤醒，不要求本篇授权 */
  const reported=await agent('create',{title:'回报唤醒',instruction:'查资料',model:'gpt-5.5',notify:true,due_at:null});
  assert.equal(reported.status,200,JSON.stringify(reported));
  const readBack=async()=>(await agent('list')).data.tasks.find(x=>x.id===reported.data.id);
  assert.equal((await readBack()).notify,1);
  assert.equal((await agent('edit',{id:reported.data.id,expected_version:1,notify:false})).status,200);
  assert.equal((await readBack()).notify,0,'显式关闭完成回报必须被尊重');
  assert.equal((await f.api('POST','tasks/preferences',{note_uid:'alice-note',allow_ai_wake:true})).status,200);
  assert.equal((await agent('create',{title:'唤醒',instruction:'继续想',model:'gpt-5.5',execution_mode:'wake',due_at:null})).status,200);
});
test('background completion is delivered once to original session without a model turn or full report',async t=>{
  let calls=0;const f=fixture(t,{mainSession:true,generate:async()=>{calls++;return final('报告'.repeat(3000));}});
  const a=await f.create();await f.worker.tick();await f.worker.tick();assert.equal(calls,1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM messages').get().n,0);
  const b={note_uid:'alice-note',session:'alice-session',client_id:'window-a',action:'acquire'};
  await f.api('POST','tasks/foreground',b);await f.api('POST','tasks/foreground',b);
  const rows=f.db.prepare('SELECT * FROM messages').all();assert.equal(rows.length,1);assert.equal(rows[0].role,'system');assert.equal(rows[0].session,'alice-session');assert.ok(rows[0].text.length<1600);
  assert.equal(JSON.parse(rows[0].text).run_id,a.data.run_id);assert.equal(calls,1);
  assert.equal((await f.api('GET','tasks/replies?note_uid=alice-note&session=bob-session')).status,409);
});
test('wake retains main memory, identity and tools while forbidding recursion and waiting for foreground',async t=>{
  let requests=0;const f=fixture(t,{mainSession:true,generate:async(_u,b)=>{
    requests++;assert.ok(b.messages[0].content.includes(require('../../alongside-core.js').COMPANION_FOUNDATION));assert.equal(b.messages[0].content.split('【用户意图与陪伴方式').length,2);assert.doesNotMatch(b.messages[0].content,/不可串入/);assert.ok(b.messages[0].content.includes('知微'));assert.ok(b.messages[0].content.includes('长期偏好原文'));
    assert.ok(b.messages.some(m=>m.content?.split('\n【历史消息')[0]==='以前讨论的原始想法'));assert.ok(b.messages.some(m=>m.content?.split('\n【历史消息')[0]==='原来的回答'));
    assert.ok(!b.messages.some(m=>m.content?.startsWith('已隔离的内容')));
    assert.ok(b.tools.some(t=>t.function.name==='task_status'));assert.ok(!b.tools.some(t=>['task_manage','edit_workspace'].includes(t.function.name)));
    return final('沿着刚才的想法继续，而不是研究报告。');
  }});
  f.db.exec(`INSERT INTO companion_profiles VALUES('alice','other-note','不可串入名字','不可串入人格'),('alice','alice-note','知微','温和具体');INSERT INTO memories VALUES('alice','不可串入全局记忆');INSERT INTO companion_memories VALUES('alice','other-note','不可串入记忆'),('alice','alice-note','长期偏好原文');
    INSERT INTO messages(user,session,role,text,meta,turn_id) VALUES('alice','alice-session','user','以前讨论的原始想法','{}','u1'),('alice','alice-session','assistant','原来的回答','{"kind":"response"}','u1'),('alice','alice-session','user','已隔离的内容','{}','blocked');
    INSERT INTO context_excluded_turns VALUES('alice','alice-note','alice-session','blocked',0);`);
  const a=await f.create({execution_mode:'wake'}),lease={note_uid:'alice-note',session:'alice-session',client_id:'window-a'};
  await f.api('POST','tasks/foreground',{...lease,action:'acquire'});await f.worker.tick();assert.equal(requests,0);
  await f.api('POST','tasks/foreground',{...lease,action:'release'});await f.worker.tick();assert.equal(requests,1);
  const run=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(run.status,'completed',run.error);assert.equal(run.reference_id,null);
  const reply=(await f.api('GET','tasks/replies?note_uid=alice-note&session=alice-session')).data.messages;assert.equal(reply.length,1);assert.equal(JSON.parse(reply[0].meta).kind,'task_wake');
  assert.equal(f.db.prepare('SELECT count(*) n FROM task_notifications').get().n,0);
  assert.equal(f.db.prepare('SELECT content_md FROM notes WHERE user=?').get('alice').content_md,'固定正文');
});
test('completion wake is durable, single-shot and reads the report without recursively creating work',async t=>{
  let requests=0;const f=fixture(t,{mainSession:true,generate:async(_u,b)=>{requests++;return final(b.messages[0].content.includes('原主会话')?'主会话接回结果':'独立研究成果');}});
  const a=await f.create({notify:true});await f.worker.tick();assert.equal(requests,1);
  f.restart();await f.worker.tick();assert.equal(requests,2);await f.worker.tick();assert.equal(requests,2);
  const runs=(await f.api('GET','tasks?note_uid=alice-note')).data.runs;assert.equal(runs.length,2);assert.ok(runs.every(r=>r.status==='completed'),JSON.stringify(runs));
  const wake=f.db.prepare("SELECT * FROM task_runs WHERE id<>?").get(a.data.run_id);const config=JSON.parse(wake.task_config);
  assert.equal(config.execution_mode,'wake');assert.equal(config.notify,0);assert.equal(config.callback,true);assert.equal(config.parent_run_id,a.data.run_id);
  assert.equal(f.db.prepare('SELECT count(*) n FROM reference_assets').get().n,1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM messages WHERE role='assistant'").get().n,1);
});
test('completion callback needs no wake authorization and never consumes the timer budget',async t=>{
  let calls=0;const f=fixture(t,{mainSession:true,generate:async()=>{calls++;return final('回报');}});
  const agent=(action,options={})=>f.api('POST','tasks/agent',{action,options,note_uid:'alice-note',session:'alice-session'});
  /* 本篇从未开启「允许陪伴者为本篇安排定时唤醒」，完成回报仍必须送达原会话 */
  assert.equal((await f.api('GET','tasks/preferences?note_uid=alice-note')).data.allow_ai_wake,false);
  const a=await agent('create',{title:'派单',instruction:'查资料',model:'gpt-5.5'});
  assert.equal(a.status,200,JSON.stringify(a));assert.equal(a.data.notify,1);
  await f.worker.tick();assert.equal(calls,1,'后台执行者各一次模型调用');
  await f.worker.tick();assert.equal(calls,2,'完成后唤醒陪伴者读成果并回应');
  const wake=f.db.prepare('SELECT * FROM task_runs WHERE id<>?').get(a.data.run_id),config=JSON.parse(wake.task_config);
  assert.equal(config.callback,true);assert.equal(wake.dispatch_actor,'agent');assert.equal(wake.status,'completed',wake.error);
  const reply=(await f.api('GET','tasks/replies?note_uid=alice-note&session=alice-session')).data.messages;
  assert.equal(reply.length,1);assert.equal(JSON.parse(reply[0].meta).kind,'task_wake');
  /* 连派多单：不被 24 小时 6 次定时唤醒额度拦住，也不因授权关闭而失败 */
  for(let i=0;i<7;i++){await agent('create',{title:'派单'+i,instruction:'查资料',model:'gpt-5.5'});await f.worker.tick();await f.worker.tick();}
  assert.equal(f.db.prepare("SELECT count(*) n FROM task_runs WHERE status='failed'").get().n,0);
  assert.equal(calls,16);
  assert.equal((await f.api('GET','tasks/preferences?note_uid=alice-note')).data.allow_ai_wake,false,'完成回报不会自行开启授权');
});
test('foreground cannot race an active wake; busy heartbeats and expired leases behave explicitly',async t=>{
  let entered,release;const ready=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
  const f=fixture(t,{mainSession:true,generate:async()=>{entered();await wait;return final('完成');}});
  await f.create({execution_mode:'wake'});const b={note_uid:'alice-note',session:'alice-session',client_id:'window-a'};
  await f.api('POST','tasks/foreground',{...b,action:'heartbeat',busy:true});await f.worker.tick();
  assert.equal(f.db.prepare('SELECT status FROM task_runs').get().status,'queued');f.advance(90001);
  const running=f.worker.tick();await ready;assert.equal((await f.api('POST','tasks/foreground',{...b,action:'acquire'})).status,409);
  release();await running;assert.equal((await f.api('POST','tasks/foreground',{...b,action:'acquire'})).status,200);
});
test('editing a running task leaves immutable run options and future schedule separate',async t=>{
  let entered,release;const ready=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
  const f=fixture(t,{generate:async()=>{entered();await wait;return final('旧配置成果');}}),a=await f.create();
  const running=f.worker.tick();await ready;const old=(await f.api('GET','tasks?note_uid=alice-note')).data.tasks[0];
  const edited=await f.api('POST','tasks/edit',{...old,web:false,title:'新配置',expected_version:old.version,due_at:null});assert.equal(edited.status,200);
  release();await running;assert.equal((await f.api('GET','tasks/run?id='+a.data.run_id)).data.task.title,'研究');assert.equal((await f.api('GET','tasks?note_uid=alice-note')).data.tasks[0].title,'新配置');
});
test('wake evidence and native tool signatures persist in the original session',async t=>{
  const f=fixture(t,{mainSession:true,generate:async(_u,b)=>b.messages.some(m=>m.role==='tool')?final('依据正文继续想'):calls('read_note')});
  const a=await f.create({execution_mode:'wake'});await f.worker.tick();assert.equal((await f.api('GET','tasks/run?id='+a.data.run_id)).data.status,'completed');
  const rows=f.db.prepare('SELECT * FROM messages ORDER BY id').all(),project=require('../../alongside-history').projectHistory(rows);
  assert.deepEqual(project.map(m=>m.role),['user','assistant','tool','assistant']);
  assert.equal(project[1].tool_calls[0].provider_metadata.openai.call_id,'preserve-me');assert.match(project[2].content,/固定正文/);
});
test('wake page draft is replaced within a run and committed only with successful original-session reply',async t=>{
  let round=0;const writes=[];
  const f=fixture(t,{mainSession:true,writeWake:(task,run,text)=>writes.push({task,run,text}),generate:async()=>{
    if(++round===1)return calls({name:'write_wake_page',args:{text:'第一稿'}});
    if(round===2){assert.equal(writes.length,0);return calls({name:'write_wake_page',args:{text:'精炼后的想法'}});}
    return final('想法已留在专属页。');
  }});
  const a=await f.create({execution_mode:'wake'});await f.worker.tick();assert.equal((await f.api('GET','tasks/run?id='+a.data.run_id)).data.status,'completed');
  assert.equal(writes.length,1);assert.equal(writes[0].text,'精炼后的想法');assert.equal(writes[0].task.origin_session,'alice-session');
  await f.worker.tick();assert.equal(writes.length,1);
});
test('unsuccessful wake does not publish staged writing; independent workers cannot use the write tool',async t=>{
  let writes=0,round=0;const f=fixture(t,{mainSession:true,writeWake:()=>writes++,generate:async()=>++round===1?calls({name:'write_wake_page',args:{text:'未完成'}}):Promise.reject(new Error('upstream failure'))});
  await f.create({execution_mode:'wake'});await f.worker.tick();assert.equal(writes,0);assert.equal(f.db.prepare('SELECT count(*) n FROM messages').get().n,0);
  const g=fixture(t,{writeWake:()=>writes++,generate:async(_u,b)=>{assert.ok(!b.tools.some(t=>t.function.name==='write_wake_page'));return b.messages.some(m=>m.role==='tool')?final('普通报告'):calls({name:'write_wake_page',args:{text:'越界'}});}});
  await g.create();await g.worker.tick();assert.equal(writes,0);
});
test('wake can withdraw its staged writing without cancelling the conversation',async t=>{
  let round=0,writes=0;const f=fixture(t,{mainSession:true,writeWake:()=>writes++,generate:async()=>++round<3?calls({name:'write_wake_page',args:{text:round===1?'暂存想法':''}}):final('这次不留笔记。')});
  const a=await f.create({execution_mode:'wake'});await f.worker.tick();assert.equal(writes,0);assert.equal((await f.api('GET','tasks/run?id='+a.data.run_id)).data.status,'completed');
});
test('wake attempts are bounded and revoking AI permission blocks queued autonomous wake',async t=>{
  let count=0;const f=fixture(t,{mainSession:true,generate:async()=>{count++;return final('回应');}});
  await f.api('POST','tasks/preferences',{note_uid:'alice-note',allow_ai_wake:true});
  const a=await f.create({execution_mode:'wake',created_by:'agent'});
  await f.api('POST','tasks/preferences',{note_uid:'alice-note',allow_ai_wake:false});await f.worker.tick();assert.equal(count,0);
  assert.equal((await f.api('GET','tasks/run?id='+a.data.run_id)).data.status,'failed');
  for(let i=0;i<7;i++){await f.create({execution_mode:'wake'});await f.worker.tick();}assert.equal(count,6);
  const rows=f.db.prepare("SELECT * FROM task_runs WHERE status='failed'").all();assert.equal(rows.length,2);assert.match(rows[1].error,/24小时/);
});
test('page publication failure rolls back both writing and original-session completion',async t=>{
  /* 新契约：writeWake 自持事务、先于任务事务提交；夹具模拟生产实现（内部 BEGIN/ROLLBACK），
     断言写失败时笔记不被污染、完成消息也绝不发布。 */
  let f,round=0;f=fixture(t,{mainSession:true,writeWake:()=>{f.db.exec('BEGIN');try{f.db.exec("UPDATE notes SET content_md='should rollback' WHERE user='alice'");throw Object.assign(new Error('write failure'),{status:409});}catch(e){f.db.exec('ROLLBACK');throw e;}},generate:async()=>++round===1?calls({name:'write_wake_page',args:{text:'草稿'}}):final('即将提交')});
  await f.create({execution_mode:'wake'});await f.worker.tick();assert.equal(f.db.prepare("SELECT content_md FROM notes WHERE user='alice'").get().content_md,'固定正文');assert.equal(f.db.prepare('SELECT count(*) n FROM messages').get().n,0);
});
test('viewing the dedicated page postpones a wake even without active typing',async t=>{
  let requests=0;const f=fixture(t,{mainSession:true,generate:async()=>{requests++;return final('回应');}});
  f.db.exec("ALTER TABLE notes ADD COLUMN wake_page_id TEXT;UPDATE notes SET wake_page_id='own-page' WHERE user='alice'");
  await f.create({execution_mode:'wake'});const b={note_uid:'alice-note',session:'alice-session',client_id:'window-a',action:'heartbeat',busy:false};
  await f.api('POST','tasks/foreground',{...b,page_id:'own-page'});await f.worker.tick();assert.equal(requests,0);
  await f.api('POST','tasks/foreground',{...b,page_id:'page-1'});await f.worker.tick();assert.equal(requests,1);
});
test('an uncertain report followed by confirmed success updates the durable event without duplicate deliveries',async t=>{
  let fail=true;const f=fixture(t,{mainSession:true,generate:async()=>{if(fail)throw new Error('uncertain');return final('恢复成功');}}),a=await f.create();await f.worker.tick();
  const b={note_uid:'alice-note',session:'alice-session',client_id:'window-a',action:'acquire'};await f.api('POST','tasks/foreground',b);assert.match(f.db.prepare('SELECT text FROM messages').get().text,/awaiting_confirmation/);
  fail=false;await f.api('POST','tasks/resume',{id:a.data.run_id,confirm:true});await f.worker.tick();await f.api('POST','tasks/foreground',b);await f.api('POST','tasks/foreground',b);
  assert.equal(f.db.prepare('SELECT count(*) n FROM messages').get().n,2);assert.match(f.db.prepare('SELECT text FROM messages ORDER BY id DESC LIMIT 1').get().text,/completed/);
});
test('background memory compaction counts calls, archives exact originals and rereads within the run only',async t=>{
  let f,normal=0,summaries=0,handle;
  f=fixture(t,{generate:async(_u,b)=>{
    if(b.messages[0].content.startsWith('ALONGSIDE_CONTEXT_SUMMARY_V2')){summaries++;assert.equal(b.tools,undefined);return final('读过的固定笔记很长，关键句：原始证据甲。需要精确引用时回查。');}
    normal++;
    if(normal<=2){const r=calls(...Array(7).fill('read_note'));r.choices[0].message.content='中'.repeat(90000);return r;}
    if(normal===3){const memory=b.messages.find(m=>m.content?.includes?.('【原始记录回查】'));assert.ok(memory);handle=/id:"([^"]+)"/.exec(memory.content)[1];assert.ok(b.messages.every(m=>!m._context));return calls({name:'read_context',args:{id:handle}});}
    assert.ok(b.messages.some(m=>m.role==='tool'&&m.content.includes('原始证据甲')));return final('有来源的结论');
  }});
  const original='原始证据甲。'+'中'.repeat(23990);f.db.prepare("UPDATE notes SET content_md=? WHERE user='alice'").run(original);
  const a=await f.create();await f.worker.tick();const run=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(run.status,'completed',run.error);assert.ok(summaries>=1);assert.equal(run.round_count,normal+summaries);
  const archive=f.db.prepare('SELECT body,scope FROM context_archives WHERE id=?').get(handle);assert.equal(archive.scope,'task:'+a.data.run_id);assert.ok(archive.body.includes(original));
  assert.equal(f.db.prepare("SELECT content_md FROM notes WHERE user='alice'").get().content_md,original);
});
test('uncertain summarizer response requires confirmation and does not replay on worker restart',async t=>{
  let f,summaryCalls=0;
  f=fixture(t,{generate:async(_u,b)=>{
    if(b.messages[0].content.startsWith('ALONGSIDE_CONTEXT_SUMMARY_V2')){summaryCalls++;throw new Error('connection lost after request');}
    const r=calls(...Array(7).fill('read_note'));r.choices[0].message.content='中'.repeat(90000);return r;
  }});f.db.prepare("UPDATE notes SET content_md=? WHERE user='alice'").run('中'.repeat(24000));
  const a=await f.create();await f.worker.tick();const before=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(before.status,'awaiting_confirmation');assert.equal(before.phase,'model_pending');assert.equal(before.round_count,3);
  f.restart();await f.worker.tick();assert.equal(summaryCalls,1);
  const cp=JSON.parse(f.db.prepare('SELECT checkpoint FROM task_runs WHERE id=?').get(a.data.run_id).checkpoint);assert.equal(cp.messages.filter(m=>m.role==='tool').length,14);
});
function fixture(t,options={}){
  const db=new DatabaseSync(':memory:'),routes=new Map();let clock=1_800_000_000_000,worker;
  db.exec(`CREATE TABLE state(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE notes(note_uid TEXT,user TEXT,bookshelf_uid TEXT,title TEXT,content_md TEXT,version INTEGER);
    INSERT INTO notes VALUES('alice-note','alice','alice-shelf','原笔记','固定正文',3),('bob-note','bob','bob-shelf','私密','不能读取',1);
    CREATE TABLE companion_profiles(user TEXT,note_uid TEXT,name TEXT,persona TEXT);
    CREATE TABLE note_agreements(user TEXT,note_uid TEXT,audience TEXT,intent TEXT,preserve TEXT,next_step TEXT);`);
  const shared={db,route:(m,p,h)=>routes.set(m+' '+p,h),readBody:async req=>JSON.stringify(req),json:(res,status,data)=>({status,data})};
  if(options.mainSession)db.exec(`ALTER TABLE notes ADD COLUMN session TEXT;UPDATE notes SET session=user||'-session';
    CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,user TEXT,session TEXT,role TEXT,text TEXT,quote TEXT,meta TEXT,turn_id TEXT,tool_call_id TEXT,tool_name TEXT,tool_calls_json TEXT,status TEXT,client_id TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE UNIQUE INDEX message_client ON messages(user,client_id);
    CREATE TABLE memories(user TEXT,content TEXT);
    CREATE TABLE companion_memories(user TEXT,note_uid TEXT,content TEXT);`);
  installReferences({...shared,root:options.root});
  const boot=()=>worker=installTasks({...shared,root:options.root,indexReference:options.indexReference,now:()=>clock,interval:0,retryDelay:1,connected:()=>true,generate:async()=>final('# 研究成果\n\n**结论**'),...options});boot();
  t.after(()=>{worker.close();db.close();});
  const api=(method,path,body={},USER='alice')=>{const u=new URL('http://test/api/'+path);return routes.get(method+' '+u.pathname)({USER,u,req:body,res:{setHeader(){}}});};
  const create=(extra={})=>api('POST','tasks',{note_uid:'alice-note',title:'研究',instruction:'请研究',reference_ids:[],model:'gpt-5.5',effort:'high',web:false,...extra});
  const upload=async(image=false)=>(await api('POST','references/upload',{note_uid:'alice-note',name:image?'图.png':'书.md',kind:image?'image':'md',mime:image?'image/png':'text/markdown',data:image?PNG:Buffer.from('原文').toString('base64'),document:image?undefined:{title:'资料',chapters:[{title:'第一章',blocks:[{type:'p',text:'稳定资料'}]}]}})).data.reference.id;
  return {db,api,create,upload,get worker(){return worker;},advance:ms=>clock+=ms,restart(){worker.close();boot();}};
}
test('externalized image originals and task reports stay on disk and are indexed',async t=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-task-refs-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const indexed=[];let f,round=0,imageId;
  f=fixture(t,{root,indexReference:(id,user,doc)=>indexed.push({id,user,doc}),generate:async(_u,b)=>{
    if(!round++)return calls({name:'read_reference',args:{id:imageId}});
    const tool=b.messages.filter(x=>x.role==='tool').at(-1);
    const image=(Array.isArray(tool.content)?tool.content:[]).find(part=>part.type==='image_url');
    assert.equal(image?.image_url?.url,'data:image/png;base64,'+PNG);
    return final('# 报告\n\n外置原件');
  }});
  imageId=await f.upload(true);
  const a=await f.create({reference_ids:[imageId]});await f.worker.tick();
  const run=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.match(run.report,/外置原件/);
  const report=f.db.prepare('SELECT * FROM reference_assets WHERE origin_task_run=?').get(a.data.run_id);
  assert.ok(report,'任务报告应入库');
  assert.equal(report.original.length,0,'报告原件不再写回 BLOB');
  assert.equal(report.original_path,report.id);
  assert.match(fs.readFileSync(path.join(root,'references',report.id),'utf8'),/^# 报告[\s\S]*外置原件/);
  assert.ok(indexed.some(x=>x.id===report.id&&x.doc&&x.doc.title),'报告应同步写入 FTS 索引');
});

test('stream previews do not rewrite full checkpoints, while active note protection covers cancellation unwind',async t=>{
  let f,release,entered;
  const ready=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
  f=fixture(t,{generate:async(_user,_body,{onChunk,signal})=>{
    const before=f.db.prepare('SELECT n FROM checkpoint_writes').get().n;
    for(let i=0;i<20;i++){f.advance(701);await onChunk({choices:[{delta:{content:'片段'}}]});}
    assert.equal(f.db.prepare('SELECT n FROM checkpoint_writes').get().n,before);
    assert.equal(f.db.prepare('SELECT report FROM task_runs').get().report,'片段'.repeat(20));
    assert.equal(f.db.prepare('SELECT phase FROM task_runs').get().phase,'model_pending');
    entered();await wait;signal.throwIfAborted();return final('完成');
  }});
  f.db.exec('CREATE TABLE checkpoint_writes(n INTEGER);INSERT INTO checkpoint_writes VALUES(0);CREATE TRIGGER count_checkpoint AFTER UPDATE OF checkpoint ON task_runs BEGIN UPDATE checkpoint_writes SET n=n+1;END;');
  const a=await f.create();const running=f.worker.tick();await ready;
  assert.equal(f.worker.hasActiveNote('alice','alice-note'),true);
  assert.equal(f.worker.hasActiveNote('bob','alice-note'),false);
  await f.api('POST','tasks/cancel',{id:a.data.run_id});
  assert.equal(f.worker.hasActiveNote('alice','alice-note'),true,'still protected while awaiting in-flight request');
  release();await running;assert.equal(f.worker.hasActiveNote('alice','alice-note'),false);
});
test('background task receives frozen intent and deliverable priority over chat role and persona',async t=>{
  let seen=false;
  const f=fixture(t,{generate:async(_u,b)=>{
    const sys=b.messages[0].content;
    assert.ok(sys.startsWith(require('../../alongside-core.js').COMPANION_FOUNDATION));
    assert.ok(sys.includes('【用户意图与陪伴方式'));
    assert.ok(sys.includes('认识选择的代价'));
    assert.ok(sys.includes('【本篇陪伴方式：先听我说】'));
    assert.ok(sys.includes('用户明确安排的任务指令优先于聊天陪伴方式'));
    assert.ok(sys.includes('独立的后台研究执行者'));
    assert.ok(!sys.includes('无论如何直接改正文'));
    assert.ok(!sys.includes('知微'));
    assert.ok(sys.includes(require('../../alongside-core.js').COMPANION_FOUNDATION));
    seen=true;return final('任务报告');
  }});
  for(const field of ['writing_now','writing_intent','companion_role'])f.db.exec('ALTER TABLE note_agreements ADD COLUMN '+field+" TEXT DEFAULT ''");
  f.db.prepare('INSERT INTO note_agreements(user,note_uid,writing_now,writing_intent,companion_role) VALUES(?,?,?,?,?)').run('alice','alice-note','自由与独处','认识选择的代价','先听我说');
  f.db.prepare('INSERT INTO companion_profiles VALUES(?,?,?,?)').run('alice','alice-note','知微','无论如何直接改正文');
  const task=await f.create();await f.api('POST','tasks/run',{id:task.data.id});await f.worker.tick();
  assert.ok(seen);assert.equal(f.db.prepare('SELECT status FROM task_runs').get().status,'completed');
  assert.equal(f.db.prepare('SELECT content_md FROM notes WHERE user=?').get('alice').content_md,'固定正文');
});
test('draft, owner-scoped queue, duplicate prevention, foreground priority and independent report',async t=>{
  const f=fixture(t),a=await f.create({due_at:null});assert.equal(a.status,200);assert.equal(a.data.run_id,null);
  assert.equal((await f.api('GET','tasks?note_uid=alice-note',{},'bob')).status,404);
  assert.equal((await f.api('POST','tasks/run',{id:a.data.id},'bob')).status,404);
  const run=await f.api('POST','tasks/run',{id:a.data.id}),rid=run.data.run_id;
  assert.equal((await f.api('POST','tasks/run',{id:a.data.id})).status,409);
  assert.equal((await f.api('POST','tasks/archive',{id:a.data.id})).status,409);
  for(const route of ['cancel','seen'])assert.equal((await f.api('POST','tasks/'+route,{id:rid},'bob')).status,404);
  assert.equal((await f.api('GET','tasks/run?id='+rid,{},'bob')).status,404);
  f.worker.foreground(1);await f.worker.tick();assert.equal(f.db.prepare('SELECT status FROM task_runs').get().status,'queued');
  f.worker.foreground(-1);await f.worker.tick();
  const r=(await f.api('GET','tasks/run?id='+rid)).data;assert.equal(r.status,'completed');assert.equal(r.snapshot.version,3);assert.ok(r.reference_id);
  assert.equal(f.db.prepare('SELECT content_md FROM notes WHERE user=?').get('alice').content_md,'固定正文');
  assert.equal(f.db.prepare('SELECT snapshot FROM task_runs').get().snapshot,null);
  const refs=(await f.api('GET','references?note_uid=alice-note')).data.references;assert.equal(refs[0].origin_task_run,rid);assert.equal(refs[0].origin_task_id,a.data.id);assert.equal(refs[0].origin_task_title,'研究');
  await f.api('DELETE','references',{note_uid:'alice-note',id:r.reference_id});assert.equal((await f.api('GET','references/read?id='+r.reference_id)).status,200);
  await f.api('POST','tasks/archive',{id:a.data.id});assert.equal((await f.api('POST','tasks/run',{id:a.data.id})).status,409);
  await f.api('POST','tasks/archive',{id:a.data.id,archived:false});assert.equal((await f.api('POST','tasks/run',{id:a.data.id})).status,200);
});
test('frozen note, selected-only material, real image parts, call IDs and read-only tools',async t=>{
  let f,refs,round=0;
  f=fixture(t,{generate:async(_u,b)=>{
    assert.equal(b.model,'gpt-5.5');assert.equal(b.reasoning_effort,'high');assert.ok(b.tools.every(x=>!['search_web','extract_web','edit_block'].includes(x.function.name)));
    if(!round++){
      f.db.prepare('UPDATE notes SET content_md=?,version=4 WHERE user=?').run('编辑后的正文','alice');
      await f.api('DELETE','references',{note_uid:'alice-note',id:refs[0]});
      return calls('read_note',{name:'read_reference',args:{id:refs[0]}},{name:'read_reference',args:{id:refs[1]}},{name:'read_reference',args:{id:refs[2]}},'edit_block','search_web');
    }
    const out=b.messages.filter(x=>x.role==='tool');assert.equal(JSON.parse(out[0].content).content_md,'固定正文');assert.equal(JSON.parse(out[1].content).blocks[0].text,'稳定资料');assert.equal(out[2].content[1].image_url.url,'data:image/png;base64,'+PNG);
    assert.match(out[3].content,/未授权/);assert.match(out[4].content,/不允许/);assert.match(out[5].content,/不允许/);
    assert.equal(b.messages.find(x=>x.tool_calls).tool_calls[0].provider_metadata.openai.call_id,'preserve-me');return final('报告');
  }});
  refs=[await f.upload(),await f.upload(true),await f.upload()];const a=await f.create({reference_ids:refs.slice(0,2)});await f.worker.tick();
  const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.status,'completed');assert.match(r.report,new RegExp(refs[0]));assert.ok(!r.report.includes(PNG));
  assert.equal((await f.api('GET','references/read?id='+refs[0])).status,200,'removed task input stays readable for source links');
  assert.equal(f.db.prepare('SELECT shared FROM note_references WHERE reference_id=?').get(refs[1]).shared,0,'explicit job permission does not grant chat permission');
});
test('scheduling, restart and suspension never replay missed or interrupted calls',async t=>{
  let calls=0;const f=fixture(t,{generate:async()=>{calls++;return final('完成');}});
  const future=await f.create({due_at:1_800_000_010_000});f.restart();await f.worker.tick();assert.equal(calls,0);
  f.advance(10000);await f.worker.tick();assert.equal(calls,1);
  const running=await f.create(),queued=await f.create(),late=await f.create({due_at:1_800_000_011_000});
  f.db.prepare("UPDATE task_runs SET status='running',snapshot='secret snapshot' WHERE id=?").run(running.data.run_id);f.advance(2000);f.restart();await f.worker.tick();assert.equal(calls,1);
  for(const [rid,status]of [[running.data.run_id,'interrupted'],[queued.data.run_id,'missed'],[late.data.run_id,'missed']])assert.equal((await f.api('GET','tasks/run?id='+rid)).data.status,status);
  assert.equal(f.db.prepare('SELECT snapshot FROM task_runs WHERE id=?').get(running.data.run_id).snapshot,null);
  const slept=await f.create({due_at:1_800_000_020_000});f.advance(130000);await f.worker.tick();assert.equal((await f.api('GET','tasks/run?id='+slept.data.run_id)).data.status,'missed');assert.equal(calls,1);
});
test('cancellation aborts in-flight model, retains partial output, and does not create a report',async t=>{
  let started;const ready=new Promise(r=>started=r);
  const f=fixture(t,{generate:async(_u,_b,{signal,onChunk})=>{await onChunk({choices:[{delta:{content:'部分结果'}}]});started();return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}});
  const a=await f.create(),work=f.worker.tick();await ready;await f.worker.tick();await f.api('POST','tasks/cancel',{id:a.data.run_id});await work;
  const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.status,'cancelled');assert.equal(r.report,'部分结果');assert.equal(r.reference_id,null);
});
test('bounded tool loops, truncated output, vanished notes, time limit, authorization and input limits',async t=>{
  for(const [name,options,setup,pattern]of [
    ['rounds',{generate:async()=>calls('read_note')},null,/9轮/],
    ['tools',{generate:async()=>calls(...Array(17).fill('read_note'))},null,/16次/],
    ['length',{generate:async()=>({choices:[{message:{content:'部分'},finish_reason:'length'}]})},null,/截断/],
    ['note',{},f=>f.db.exec("DELETE FROM notes WHERE user='alice'"),/笔记不存在/],
    ['timeout',{maxMs:10,generate:async(_u,_b,{signal})=>new Promise((_,reject)=>{const keep=setTimeout(()=>reject(new Error('timeout test failed')),500);signal.addEventListener('abort',()=>{clearTimeout(keep);reject(signal.reason);},{once:true});})},null,/时限/],
    ['oversize',{generate:async()=>final('x'.repeat(120001))},null,/上限/],
    ['malformed',{generate:async()=>final({not:'text'})},null,/格式/],
  ])await t.test(name,async t=>{const f=fixture(t,options),a=await f.create();setup?.(f);await f.worker.tick();const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.status,'failed');assert.match(r.error,pattern);assert.equal(r.reference_id,null);});
  const f=fixture(t,{connected:()=>false});assert.equal((await f.create()).status,400);
  const g=fixture(t);for(const extra of [{reference_ids:['foreign']},{due_at:-1},{due_at:'invalid'},{web:'yes'},{instruction:'x'.repeat(6001)},{reference_ids:Array(9).fill('x')}])assert.notEqual((await g.create(extra)).status,200);
});
test('public-web reads are opt-in, record evidence and preserve failed extraction status',async t=>{
  let round=0;const f=fixture(t,{search:async()=>'搜索摘要',extract:async url=>{if(url.includes('fail'))throw new Error('private raw error');return {url,text:'公开正文'};},generate:async(_u,b)=>{
    if(!round++)return calls({name:'search_web',args:{query:'公开资料'}},{name:'extract_web',args:{url:'https://example.com/ok'}},{name:'extract_web',args:{url:'https://example.com/fail'}});
    const out=b.messages.filter(m=>m.role==='tool');assert.match(out[0].content,/搜索片段不等于完整原文/);assert.match(out[1].content,/公开正文/);assert.ok(!out[2].content.includes('private raw error'));return final('调研');
  }});const a=await f.create({web:true});await f.worker.tick();const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.status,'completed');assert.match(r.report,/已提取网页/);assert.match(r.report,/读取失败/);
});
test('definitive search content refusal is a recoverable tool result, not a paid-request replay',async t=>{
  let searches=0,rounds=0;
  const f=fixture(t,{search:async()=>{searches++;throw Object.assign(new Error('搜索服务拒绝内容'),{code:'CONTENT_BLOCKED',status:422});},generate:async()=>++rounds<=2?calls({name:'search_web',args:{query:'fixture'}}):final('本次搜索没有完成，未取得新资料。')});
  const a=await f.create({web:true});await f.worker.tick();const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(searches,1);assert.equal(r.status,'completed');assert.match(r.report,/没有完成/);
});
test('public extraction rejects private/reserved addresses; reports preserve Markdown and stable blocks',async()=>{
  for(const ip of ['127.0.0.1','10.1.2.3','192.168.0.70','169.254.169.254','172.16.0.1','0.0.0.0','100.64.0.1','198.18.0.1','224.0.0.1','255.255.255.255','203.0.113.1'])assert.equal(publicIPv4(ip),false,ip);
  assert.equal(publicIPv4('8.8.8.8'),true);const signal=new AbortController().signal;
  for(const url of ['http://127.0.0.1','http://2130706433','http://[::1]','http://user:pass@example.com','file:///etc/passwd','http://localhost:8787'])await assert.rejects(publicText(url,signal));
  const d=reportDocument('报告','# 标题\n\n```js\n\nconst a=1;\n```\n\n|A|B|\n|-|-|\n|1|2|');assert.equal(d.chapters[0].blocks.length,3);assert.match(d.chapters[0].blocks[1].text,/```js\n\nconst/);
});
test('TUN fake DNS is replaced with checked public addresses, never granted a private-network exception',async()=>{
  const signal=new AbortController().signal,lookup=async()=>[{address:'198.18.7.13',family:4}];let fetched=0;
  const fetchDNS=async url=>{fetched++;assert.ok(url.startsWith('https://dns.google/resolve?type=A&name='));return {ok:true,json:async()=>({Answer:[{type:5,data:'alias.example.com'},{type:1,data:'8.8.8.8'}]})};};
  assert.deepEqual(await resolvePublicIPv4('example.com',signal,{lookup,fetchDNS}),[{address:'8.8.8.8',family:4}]);assert.equal(fetched,1);
  for(const host of ['198.18.7.13','localhost','book.local','router.lan'])await assert.rejects(resolvePublicIPv4(host,signal,{lookup,fetchDNS}));assert.equal(fetched,1);
  for(const address of ['127.0.0.1','10.0.0.1','198.18.0.1'])await assert.rejects(resolvePublicIPv4('evil.example.com',signal,{lookup,fetchDNS:async()=>({ok:true,json:async()=>({Answer:[{type:1,data:address}]})})}));
  await assert.rejects(resolvePublicIPv4('evil.example.com',signal,{lookup:async()=>[{address:'192.168.0.1',family:4}],fetchDNS}));assert.equal(fetched,1);
});
test('uncertain model continuation preserves frozen input, completed tool output and cumulative budgets',async t=>{
  let requests=0;const f=fixture(t,{generate:async(_u,b)=>{
    requests++;if(requests===1)return calls('read_note');if(requests===2)throw new Error('socket lost');
    assert.equal(JSON.parse(b.messages.find(m=>m.role==='tool').content).content_md,'固定正文');
    assert.equal(b.messages.find(m=>m.tool_calls).tool_calls[0].provider_metadata.openai.call_id,'preserve-me');return final('已续完');
  }}),a=await f.create();await f.worker.tick();
  let r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.status,'awaiting_confirmation');assert.equal(r.recoverable,true);assert.equal(r.tool_count,1);assert.equal(r.checkpoint,undefined);
  f.db.exec("UPDATE notes SET content_md='现在的新正文' WHERE user='alice'");f.restart();await f.worker.tick();assert.equal(requests,2);
  assert.equal((await f.api('POST','tasks/resume',{id:r.id})).status,409);
  assert.equal((await f.api('POST','tasks/resume',{id:r.id,confirm:true},'bob')).status,404);
  assert.equal((await f.api('POST','tasks/resume',{id:r.id,confirm:true})).status,200);await f.worker.tick();
  r=(await f.api('GET','tasks/run?id='+r.id)).data;assert.equal(r.status,'completed');assert.equal(r.round_count,3);assert.equal(r.tool_count,1);assert.equal(r.recoverable,false);
});
test('Tavily 确定性错误作为工具失败返回，不会让任务反复卡在等待确认',async t=>{
  let model=0,searches=0;
  const f=fixture(t,{search:async()=>{searches++;throw Object.assign(new Error('日期范围无效'),{code:'SEARCH_FAILED',status:502});},generate:async()=>++model===1?calls({name:'search_web',args:{query:'2026-10-18 新闻'}}):final('搜索未完成，以下说明失败原因。')});
  const a=await f.create({web:true});await f.worker.tick();
  const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(searches,1);
  assert.equal(r.status,'completed');
  /* Exactly one failure record per failed call: the old code logged the same failure
     twice (once in the catch branch, once in the shared tool log), which is what made a
     real run show a wall of duplicated "search_web · 未完成" rows. */
  const failed=r.events.filter(e=>e.label==='search_web'&&e.ok===false);
  assert.equal(failed.length,1,'one log row per failed search_web call');
  assert.equal(failed[0].code,'SEARCH_FAILED');
});

test('restart at a safe checkpoint resumes automatically; pending paid search needs consent',async t=>{
  let searches=0,model=0;const f=fixture(t,{search:async()=>{searches++;if(searches===1)throw new Error('lost');return '摘要';},generate:async()=>++model===1?calls({name:'search_web',args:{query:'研究'}}):final('完成')});
  const a=await f.create({web:true});await f.worker.tick();let r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.phase,'search_pending');assert.equal(r.status,'awaiting_confirmation');
  // Crash exactly before a read-only stage begins; saved messages/pending cursor are authoritative.
  f.db.prepare("UPDATE task_runs SET status='running',phase='tools' WHERE id=?").run(r.id);f.restart();await f.worker.tick();
  r=(await f.api('GET','tasks/run?id='+r.id)).data;assert.equal(r.status,'completed');assert.equal(searches,2);assert.equal(model,2);
});
test('only explicitly safe rejections retry; retries bounded and cancelled requests never return',async t=>{
  let count=0;const f=fixture(t,{generate:async()=>{count++;const e=new Error('quota');e.status=429;e.retrySafe=true;throw e;}}),a=await f.create();
  for(let i=0;i<4;i++){await f.worker.tick();f.advance(10);}
  let r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(count,3);assert.equal(r.retry_count,2);assert.equal(r.round_count,3);assert.equal(r.status,'failed');
  await f.api('POST','tasks/cancel',{id:r.id});f.restart();await f.worker.tick();assert.equal(count,3);assert.equal((await f.api('POST','tasks/resume',{id:r.id,confirm:true})).status,409);
});
test('editing uses optimistic versioning and freezes earlier definitions and scheduling',async t=>{
  const f=fixture(t),a=await f.create({due_at:1_800_000_100_000});let task=(await f.api('GET','tasks?note_uid=alice-note')).data.tasks[0];
  const body={...task,web:false,title:'新标题',expected_version:task.version,due_at:null};
  assert.equal((await f.api('POST','tasks/edit',body,'bob')).status,404);
  assert.equal((await f.api('POST','tasks/edit',body)).status,200);assert.equal((await f.api('POST','tasks/edit',body)).status,409);
  const old=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(old.status,'cancelled');assert.equal(old.task.title,'研究');
  await f.api('POST','tasks/run',{id:a.data.id});await f.worker.tick();assert.equal((await f.api('GET','tasks?note_uid=alice-note')).data.tasks[0].title,'新标题');
  task=(await f.api('GET','tasks?note_uid=alice-note')).data.tasks[0];assert.equal((await f.api('POST','tasks/pause',{id:task.id,expected_version:task.version})).status,200);
  assert.equal((await f.api('POST','tasks/run',{id:task.id})).status,409);assert.equal((await f.api('POST','tasks/pause',{id:task.id,expected_version:task.version,paused:false})).status,409);
});
test('offline recurrence skips, catches up once, or asks; pause and stop disable future cycles',async t=>{
  for(const policy of ['skip','catch_up','ask'])await t.test(policy,async t=>{
    let generated=0;const f=fixture(t,{generate:async()=>{generated++;return final('周期成果');}}),a=await f.create({schedule:{kind:'daily',time:'09:00',timezone:'Asia/Shanghai',missed:policy}});
    assert.equal(a.data.run_id,null);f.advance(8*86400000);f.restart();await f.worker.tick();await f.worker.tick();
    let data=(await f.api('GET','tasks?note_uid=alice-note')).data;assert.equal(data.runs.length,1);assert.equal(generated,policy==='catch_up'?1:0);assert.equal(data.runs[0].status,{skip:'missed',catch_up:'completed',ask:'awaiting_confirmation'}[policy]);
    if(policy==='ask'){await f.api('POST','tasks/resume',{id:data.runs[0].id});await f.worker.tick();assert.equal(generated,1);}
    await f.api('POST','tasks/pause',{id:a.data.id,expected_version:data.tasks[0].version});f.advance(8*86400000);f.restart();await f.worker.tick();assert.equal((await f.api('GET','tasks?note_uid=alice-note')).data.runs.length,1);
    data=(await f.api('GET','tasks?note_uid=alice-note')).data;await f.api('POST','tasks/pause',{id:a.data.id,expected_version:data.tasks[0].version,paused:false});await f.worker.tick();assert.equal((await f.api('GET','tasks?note_uid=alice-note')).data.runs.length,1);
    const queued=await f.api('POST','tasks/run',{id:a.data.id});await f.api('POST','tasks/cancel',{id:queued.data.run_id});f.advance(8*86400000);await f.worker.tick();data=(await f.api('GET','tasks?note_uid=alice-note')).data;assert.equal(data.tasks[0].paused,1);assert.equal(data.runs.length,2);
  });
});
test('periodic previous report is explicit, follow-up inherits only selected owned sources, ancestry stays immutable',async t=>{
  let round=0;const f=fixture(t,{generate:async(_u,b)=>{
    if(b.messages[0].content.includes('这是周期任务')){if(!b.messages.some(m=>m.role==='tool'))return calls('read_previous');assert.match(b.messages.find(m=>m.role==='tool').content,/成果1/);return final('新增成果2');}
    return final('成果'+(++round));
  }}),input=await f.upload(),a=await f.create({reference_ids:[input],schedule:{kind:'daily',time:'09:00',timezone:'UTC'}});
  const one=await f.api('POST','tasks/run',{id:a.data.id});await f.worker.tick();const first=(await f.api('GET','tasks/run?id='+one.data.run_id)).data;
  const two=await f.api('POST','tasks/run',{id:a.data.id});await f.worker.tick();const second=(await f.api('GET','tasks/run?id='+two.data.run_id)).data;assert.equal(second.previous_run_id,first.id);assert.match(second.report,/上次周期成果/);assert.doesNotMatch(second.report,/未读取上次/);
  await f.api('DELETE','references',{note_uid:'alice-note',id:input});
  const child=await f.create({parent_run_id:first.id,reference_ids:[first.reference_id,input],title:'后续研究'});assert.equal(child.status,200);await f.worker.tick();
  const result=(await f.api('GET','tasks/run?id='+child.data.run_id)).data;assert.equal(result.status,'completed');assert.equal(result.task.parent_run_id,first.id);assert.ok(result.related.some(r=>r.id===first.id));
  assert.ok((await f.api('GET','tasks/run?id='+first.id)).data.related.some(r=>r.id===result.id));assert.equal((await f.api('GET','tasks/run?id='+first.id)).data.report,first.report);
  assert.notEqual((await f.create({parent_run_id:first.id,reference_ids:[]})).status,200);
  assert.equal((await f.api('POST','tasks',{note_uid:'bob-note',title:'窃取',instruction:'读',reference_ids:[first.reference_id],parent_run_id:first.id,model:'gpt-5.5',web:false},'bob')).status,404);
});
test('pause during a model request preserves checkpoint and requires confirmation; expired checkpoint cannot resume',async t=>{
  let start;const ready=new Promise(r=>start=r),f=fixture(t,{generate:async(_u,_b,{signal})=>{start();return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}}),a=await f.create(),work=f.worker.tick();await ready;
  await f.api('POST','tasks/pause',{id:a.data.id,expected_version:1});await work;
  let r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.status,'paused');assert.ok(r.recoverable);
  await f.api('POST','tasks/pause',{id:a.data.id,expected_version:2,paused:false});r=(await f.api('GET','tasks/run?id='+r.id)).data;assert.equal(r.status,'awaiting_confirmation');
  f.advance(8*86400000);await f.worker.tick();r=(await f.api('GET','tasks/run?id='+r.id)).data;assert.equal(r.recoverable,false);assert.equal((await f.api('POST','tasks/resume',{id:r.id,confirm:true})).status,409);
});
test('legacy run definitions are frozen during migration before a task can be edited',async t=>{
  const f=fixture(t),a=await f.create();await f.worker.tick();f.db.exec('UPDATE task_runs SET task_config=NULL');f.restart();
  const task=(await f.api('GET','tasks?note_uid=alice-note')).data.tasks[0];assert.equal((await f.api('POST','tasks/edit',{...task,web:false,title:'新名称',expected_version:task.version,due_at:null})).status,200);
  assert.equal((await f.api('GET','tasks/run?id='+a.data.run_id)).data.task.title,'研究');
});
test('crash during model request never auto-replays; explicit continue re-arms an exhausted budget',async t=>{
  let requests=0;const f=fixture(t,{generate:async()=>{requests++;throw new Error('connection lost');}}),a=await f.create({max_rounds:1});await f.worker.tick();
  f.db.prepare("UPDATE task_runs SET status='running' WHERE id=?").run(a.data.run_id);f.restart();await f.worker.tick();assert.equal(requests,1);
  let r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.status,'awaiting_confirmation');
  /* 未确认计费仍需 confirm；预算耗尽不再 409 死循环——显式继续=重新授予预算窗口 */
  assert.equal((await f.api('POST','tasks/resume',{id:r.id})).status,409);
  assert.equal((await f.api('POST','tasks/resume',{id:r.id,confirm:true})).status,200);await f.worker.tick();assert.equal(requests,2);
  r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(r.status,'awaiting_confirmation');assert.equal(r.elapsed_ms,0);
  assert.ok(r.events.some(e=>e.kind==='resume'&&/续期/.test(e.label)),JSON.stringify(r.events));
});
test('hitting the model-request cap fails loudly; explicit continue re-arms a fresh window and completes',async t=>{
  let requests=0;const f=fixture(t,{generate:async()=>{requests++;return requests===1?calls('read_note'):final('续跑完成');}}),a=await f.create({max_rounds:1});
  await f.worker.tick();
  let r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(r.status,'failed');assert.match(r.error,/1轮模型调用上限/);
  assert.equal((await f.api('POST','tasks/resume',{id:r.id,confirm:true})).status,200);
  await f.worker.tick();r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(r.status,'completed',r.error);assert.equal(r.round_count,1);
  assert.ok(r.events.some(e=>e.kind==='resume'),JSON.stringify(r.events));
});
test('tool-call cap is configurable per task and explicit continue re-arms it; ranges are validated',async t=>{
  let requests=0;const f=fixture(t,{generate:async()=>{requests++;return requests<3?calls('read_note'):final('完成');}});
  assert.equal((await f.create({max_rounds:25})).status,400);assert.equal((await f.create({max_tools:65})).status,400);
  assert.equal((await f.create({budget_ms:1800001})).status,400,'超过30分钟应拒绝');
  const survey=await f.create({budget_ms:1800000,max_rounds:24,max_tools:64});
  assert.equal(survey.status,200,'调研档（30分钟/24轮/64工具）应可创建');
  await f.api('POST','tasks/cancel',{id:survey.data.run_id});   // 隔离：调研档不占用后续 tick 的执行槽（cancel 按运行 ID）
  const a=await f.create({max_tools:1});await f.worker.tick();
  let r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(r.status,'failed');assert.match(r.error,/已达到1次工具调用上限/);
  assert.equal((await f.api('POST','tasks/resume',{id:r.id,confirm:true})).status,200);await f.worker.tick();
  r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;assert.equal(r.status,'completed',r.error);
  const ok=await f.create({max_tools:32,max_rounds:24});await f.worker.tick();
  const task=(await f.api('GET','tasks?note_uid=alice-note')).data.tasks.find(x=>x.id===ok.data.id);
  assert.equal(task.max_tools,32);assert.equal(task.max_rounds,24);
  const surveyTask=(await f.api('GET','tasks?note_uid=alice-note')).data.tasks.find(x=>x.id===survey.data.id);
  assert.equal(surveyTask.budget_ms,1800000);assert.equal(surveyTask.max_rounds,24);assert.equal(surveyTask.max_tools,64);
});
test('an expired paused execution is not turned into a fresh automatic run by catch-up policy',async t=>{
  let calls=0;const f=fixture(t,{generate:async()=>{calls++;throw new Error('lost');}}),a=await f.create({schedule:{kind:'once',missed:'catch_up'}});await f.worker.tick();await f.api('POST','tasks/pause',{id:a.data.id,expected_version:1});
  f.advance(8*86400000);await f.worker.tick();await f.api('POST','tasks/pause',{id:a.data.id,expected_version:2,paused:false});await f.worker.tick();assert.equal(calls,1);assert.equal((await f.api('GET','tasks/run?id='+a.data.run_id)).data.status,'interrupted');
});
test('scheduler capacity failures pause the task with an actionable reason instead of spinning',async t=>{
  const f=fixture(t),a=await f.create({schedule:{kind:'daily',time:'09:00',timezone:'UTC',missed:'catch_up'}});
  const insert=f.db.prepare("INSERT INTO task_runs(id,task_id,user,note_uid,status,due_at,created_at) VALUES(?,?,'alice','alice-note','completed',0,0)");for(let i=0;i<1000;i++)insert.run('old-'+i,a.data.id);
  f.advance(2*86400000);await f.worker.tick();const task=(await f.api('GET','tasks?note_uid=alice-note')).data.tasks[0];assert.equal(task.paused,1);assert.match(task.pause_reason,/1000/);assert.equal(f.db.prepare('SELECT count(*) n FROM task_runs').get().n,1000);
});

test('archived-session wake continues its original history after a fresh conversation, foreground remains strict',async t=>{
  const f=fixture(t,{mainSession:true,generate:async()=>final('旧会话的定时回应')});
  const a=await f.create({execution_mode:'wake'});
  f.db.exec("INSERT OR IGNORE INTO context_bindings VALUES('alice','alice-session','alice-note');UPDATE notes SET session='fresh-session' WHERE user='alice' AND note_uid='alice-note'");
  assert.equal((await f.api('POST','tasks/foreground',{note_uid:'alice-note',session:'alice-session',client_id:'old-window',action:'acquire'})).status,409);
  await f.worker.tick();assert.equal((await f.api('GET','tasks/run?id='+a.data.run_id)).data.status,'completed');
  assert.equal(f.db.prepare("SELECT count(*) n FROM messages WHERE session='fresh-session'").get().n,0);
  assert.equal(f.db.prepare("SELECT text FROM messages WHERE role='assistant' AND session='alice-session'").get().text,'旧会话的定时回应');
});

test('archived shelf-session wake supports internal status and shelf-keyed context',async t=>{
  let round=0;
  const f=fixture(t,{mainSession:true,generate:async()=>{
    ++round;
    if(round===1)return calls({name:'task_status',args:{action:'list'}});
    if(round===2)return calls({name:'read_context',args:{id:'ctx-shelf'}});
    return final('旧会话唤醒完成');
  }});
  f.db.exec(`CREATE TABLE bookshelves(user TEXT,bookshelf_uid TEXT,title TEXT);
    INSERT INTO bookshelves VALUES('alice','alice-shelf','当前同伴');
    INSERT OR IGNORE INTO context_scope_bindings VALUES('alice','alice-session','alice-shelf');
    INSERT INTO context_archives(id,user,note_uid,scope,body,created_at) VALUES('ctx-shelf','alice','alice-shelf','chat:alice-session','[]',1);`);
  const a=await f.create({execution_mode:'wake'});
  f.db.prepare("UPDATE notes SET session='fresh-session' WHERE user='alice' AND note_uid='alice-note'").run();
  await f.worker.tick();
  const run=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(run.status,'completed',run.error);
  assert.equal(f.db.prepare("SELECT text FROM messages WHERE role='assistant' AND session='alice-session' AND text<>'' ORDER BY id DESC").get().text,'旧会话唤醒完成');
});

test('wake uses bounded role-labelled segment summaries with the raised output budget',async t=>{
  let summaries=0;
  const f=fixture(t,{mainSession:true,generate:async(_u,b)=>{
    if(b.messages[0]?.content?.startsWith('ALONGSIDE_CONTEXT_SUMMARY_V2')){
      summaries++;assert.equal(b.messages.length,2);assert.equal(b.tools,undefined);assert.ok([8192,32768].includes(b.max_tokens),'summary budget raised for reasoning models, got '+b.max_tokens);
      const records=JSON.parse(b.messages[1].content.slice(b.messages[1].content.indexOf('\n')+1)).records;
      assert.ok(records.every(r=>r.role&&Number.isInteger(r.message_index)));
      return final('用户明确喜欢观星；助手建议尚未确认。');
    }
    assert.match(b.messages[0].content,/星河/);assert.match(b.messages[0].content,/喜欢观星/);
    assert.ok(b.messages.some(m=>m.content?.includes('模型整理的摘要，不是用户原话')));
    return final('继续讨论未确认的安排。');
  }});
  f.db.exec("INSERT INTO companion_profiles VALUES('alice','alice-note','星河','简短具体');INSERT INTO companion_memories VALUES('alice','alice-note','用户明确说喜欢观星');");
  const insert=f.db.prepare("INSERT INTO messages(user,session,role,text,meta) VALUES('alice','alice-session',?,?,?)");
  for(let i=0;i<7;i++){
    insert.run('user','用户原话'+i+'甲'.repeat(31000),'{}');
    insert.run('assistant','助手建议'+i+'乙'.repeat(31000),JSON.stringify({kind:'response'}));
  }
  const a=await f.create({execution_mode:'wake',max_output_tokens:16384});await f.worker.tick();
  const run=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(run.status,'completed',run.error);assert.ok(summaries>0);
});
test('independent background workers never see command tools',async t=>{
  const f=fixture(t,{wakeCommands:{list:()=>[{id:'mmx'}],run:async()=>({id:'x'}),status:()=>({})},generate:async(_u,b)=>{
    const names=b.tools.map(x=>x.function.name);
    assert.ok(!names.includes('run_command'),'background worker must not see run_command');
    assert.ok(!names.includes('command_status'),'background worker must not see command_status');
    return b.messages.some(m=>m.role==='tool')?final('报告'):calls({name:'read_note',args:{}});
  }});
  await f.create();await f.worker.tick();
});
test('write_wake_page audio guard rejects malformed entries without staging',async t=>{
  let round=0;const writes=[];const seen=[];
  const f=fixture(t,{mainSession:true,writeWake:(task,run,text,at,audio)=>writes.push({text,audio}),generate:async(_u,b)=>{
    const toolMsg=b.messages.findLast(m=>m.role==='tool');if(toolMsg)seen.push(JSON.parse(toolMsg.content));
    if(++round===1)return calls({name:'write_wake_page',args:{text:'x',audio:[{run_id:'run-1',name:'../evil.wav'}]}});
    if(round===2)return calls({name:'write_wake_page',args:{text:'修复后的想法。',audio:[{run_id:'run-1',name:'ok.wav'}]}});
    if(round===3)return calls({name:'write_wake_page',args:{text:'修复后的想法。',audio:[{run_id:'run-1',name:'ok.wav'}]}});
    return final('ok');
  }});
  const a=await f.create({execution_mode:'wake'});await f.worker.tick();
  const run=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(run.status,'completed');
  assert.match(seen[0].error,/audio/,'path traversal rejected as readable tool error');
  assert.equal(writes.length,1,'only the valid staging reaches writeWake');
  assert.deepEqual(writes[0].audio,[{run_id:'run-1',name:'ok.wav'}]);
});
test('wake page write re-checks authoritative run status after awaits (cross-await abort race)',async t=>{
  /* 2026-10-09 外部报告#2：ensure 只看进程内 signal；/cancel、/pause 的权威动作是
     先 UPDATE task_runs.status 再 abort。若权威状态已停而 signal 未感知（或停止在
     writeWake 的 await 边界之间到达），落笔前必须以 DB 状态为准拒绝写入。
     这里用「直接 UPDATE status='paused'、不 abort」模拟 signal 失明的场景。 */
  let round=0;const writes=[];
  const f=fixture(t,{mainSession:true,writeWake:(task,run,text)=>writes.push({text}),generate:async()=>{
    if(++round===1)return calls({name:'write_wake_page',args:{text:'停之前产出的草稿。'}});
    /* 第二轮（final 前）模拟「权威状态已停、signal 未感知」：直接改 DB，不触发 abort。
       修复前：落笔前的守卫只看 signal → 照写不误；修复后：DB 状态检查拦截。 */
    f.db.prepare("UPDATE task_runs SET status='paused' WHERE id=?").run(a.data.run_id);
    return final('这轮不该被写入。');
  }});
  const a=await f.create({execution_mode:'wake'});await f.worker.tick();
  assert.equal(writes.length,0,'已暂停的任务不得写入唤醒页');
  const run=f.db.prepare('SELECT status FROM task_runs WHERE id=?').get(a.data.run_id);
  assert.equal(run.status,'paused','暂停状态不得被覆盖');
});
test('production writeWake keeps stop re-checks at every await boundary (source guard)',async t=>{
  /* 生产 writeWake 在 alongside-wake-writer.js（bridge 与独立 worker 共用），
     fixture 会替换它，因此用源码结构守住跨 await 中止检查。 */
  const src=require('node:fs').readFileSync(require('node:path').join(HERE,'..','alongside-wake-writer.js'),'utf8');
  const checks=(src.match(/stopIfCancelled\(\)/g)||[]).length;
  assert.ok(checks>=3,'writeWake 应在入口/查重后/BEGIN 内各有一次 stopIfCancelled（实测 '+checks+' 次）');
  assert.match(src,/wakeStatus\(\)\s*!==\s*'running'/,'停止判据必须是 DB 权威 status');
  assert.match(src,/status:\s*409/,'中止错误应带 409 语义');
});

test('background task releases lease after 429 retry so another worker can pick it up', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE notes(user TEXT,note_uid TEXT,bookshelf_uid TEXT,title TEXT,content_md TEXT,version INTEGER,session TEXT)');
  db.exec('CREATE TABLE note_agreements(user TEXT,note_uid TEXT)');
  db.exec('CREATE TABLE model_configs(user TEXT,config TEXT)');
  db.prepare('INSERT INTO notes VALUES(?,?,?,?,?,?,?)').run('u1', 'n1', 's1', 'T', 'hello', 1, 'sess1');
  let nowVal = 1_700_000_000_000;
  const routes = new Map();
  const route = (m, p, fn) => routes.set(m + ' ' + p, fn);
  const json = (_res, status, data) => ({ status, data });
  const readBody = async req => req._b;
  const worker1 = installTasks({
    db, route, json, readBody, now: () => nowVal, interval: 0, leaseOwner: 'pid-1001',
    connected: () => true,
    generate: async () => { const e = new Error('429'); e.status = 429; e.retrySafe = true; throw e; },
  });
  const created = await routes.get('POST /api/tasks')({
    USER: 'u1',
    req: { _b: JSON.stringify({ note_uid: 'n1', title: 't', instruction: 'do it', model: 'm1', web: false, reference_ids: [] }) },
    res: { setHeader() {} },
    u: new URL('http://x/api/tasks'),
  });
  await worker1.tick();
  const mid = db.prepare('SELECT status,lease_owner,lease_until FROM task_runs WHERE id=?').get(created.data.run_id);
  assert.equal(mid.status, 'retrying');
  assert.equal(mid.lease_owner, null);
  assert.equal(mid.lease_until, null);
  nowVal += 10_000;
  let worker2Calls = 0;
  const worker2 = installTasks({
    db, route: () => {}, json, readBody, now: () => nowVal, interval: 0, leaseOwner: 'pid-2002',
    connected: () => true,
    generate: async () => { worker2Calls++; return final('done'); },
  });
  await worker2.tick();
  assert.equal(worker2Calls, 1, 'worker2 must immediately claim the retrying task after worker1 released lease');
});

test('search_web argument errors preserve code/query and extract_web failures log once without duplication',async t=>{
  let round=0;
  const f=fixture(t,{
    search:async()=>{throw new Error('should not invoke upstream search on invalid args');},
    extract:async()=>{throw new Error('private raw error');},
    generate:async()=>!round++
      ?calls({name:'search_web',args:{query:'今日新闻',include_domains:['https://bad.example']}},{name:'extract_web',args:{url:'https://example.com/fail'}})
      :final('已记录失败原因。')
  });
  const a=await f.create({web:true});await f.worker.tick();
  const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(r.status,'completed');
  const searchFail=r.events.filter(e=>e.label==='search_web'&&e.ok===false);
  assert.equal(searchFail.length,1);
  assert.equal(searchFail[0].code,'INVALID_SEARCH_ARGUMENTS');
  assert.equal(searchFail[0].query,'今日新闻');
  const extractFails=r.events.filter(e=>e.ok===false&&(e.label==='extract_web'||e.label==='网页读取失败'));
  assert.equal(extractFails.length,1,'single failure event for failed extract_web');
  assert.equal(extractFails[0].label,'网页读取失败');
  assert.equal(extractFails[0].url,'https://example.com/fail');
});

test('deleting tasks is restricted to archived owned tasks, cleans runs and preserves saved references',async t=>{
  const f=fixture(t,{mainSession:true,generate:async()=>final('归档前的报告')});
  const a=await f.create();await f.worker.tick();
  const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(r.status,'completed');assert.ok(r.reference_id);
  // Active (unarchived) task cannot be deleted; other users get 404; agent action cannot delete
  assert.equal((await f.api('POST','tasks/delete',{id:a.data.id})).status,409);
  assert.equal((await f.api('POST','tasks/delete',{id:a.data.id},'bob')).status,404);
  assert.equal((await f.api('POST','tasks/agent',{note_uid:'alice-note',session:'alice-session',action:'delete',options:{id:a.data.id}})).status,400);
  // Archive then delete
  assert.equal((await f.api('POST','tasks/archive',{id:a.data.id})).status,200);
  assert.equal((await f.api('POST','tasks/delete',{id:a.data.id})).status,200);
  const list=(await f.api('GET','tasks?note_uid=alice-note')).data;
  assert.equal(list.tasks.length,0);assert.equal(list.runs.length,0);
  // Reference report remains readable and its origin_task_run is cleared
  const ref=f.db.prepare('SELECT id,origin_task_run FROM reference_assets WHERE user=? AND id=?').get('alice',r.reference_id);
  assert.ok(ref,'saved reference asset is preserved');
  assert.equal(ref.origin_task_run,null,'origin_task_run is cleared to avoid dangling 404');
});

test('extract_web logs Tavily 400 as a single failure and records the reason for direct reads',async t=>{
  let round=0,direct=0;
  const web=require('../../alongside-bridge-web')({db:{prepare:()=>({get:()=>({config:'{"tavilyKey":"dummy"}'})})}});
  t.mock.method(global,'fetch',async(_url,opts)=>new Response('{}',{status:opts.body.includes('/bad')?400:503}));
  const f=fixture(t,{
    extract:(url,signal,user)=>web.webExtractText(url,signal,user,async()=>{direct++;return {url,text:'正文'};}),
    generate:async()=>round++?final('完成'):calls(...['bad','good'].map(path=>({name:'extract_web',args:{url:'https://example.com/'+path}})))
  });
  const a=await f.create({web:true});await f.worker.tick();
  const r=(await f.api('GET','tasks/run?id='+a.data.run_id)).data;
  assert.equal(direct,1);
  assert.deepEqual(r.events.filter(e=>e.kind==='source').map(e=>[e.ok,e.code||e.fallbackReason]),[[false,'SEARCH_ARGUMENT'],[true,'SEARCH_FAILED']]);
});
