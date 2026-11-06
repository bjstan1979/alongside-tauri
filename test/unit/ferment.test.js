const assert = require("node:assert/strict");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const { installFerment } = require("../../src/../alongside-ferment.js");
/* 生产库存的是本地时间字符串（datetime('now','localtime')），测试种子与断言用同一口径 */
const pad = n => String(n).padStart(2, '0');
const iso = ms => { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
const addEvidence = (h, suffix='') => h.db.prepare("UPDATE notes SET content_md=content_md||? WHERE user='owner' AND note_uid='n-1'").run(suffix ? '\n'+suffix : '\n新增证据');

function memoryDb(){
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE notes(user TEXT,note_uid TEXT,session TEXT,title TEXT,content_md TEXT,updated_at TEXT,version INTEGER DEFAULT 1,current_page_id TEXT DEFAULT 'page-1');
    CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,user TEXT,session TEXT,role TEXT,text TEXT,meta TEXT,turn_id TEXT,status TEXT,client_id TEXT,created_at TEXT DEFAULT (datetime('now','localtime')));
    CREATE TABLE note_agreements(user TEXT,note_uid TEXT,writing_now TEXT,writing_intent TEXT,companion_role TEXT,preserve TEXT,next_step TEXT,version INTEGER DEFAULT 1);
    CREATE TABLE memories(user TEXT PRIMARY KEY,content TEXT);
    CREATE TABLE planned_tasks(id TEXT,user TEXT,note_uid TEXT);`);
  return db;
}
function harness({ clock = 1_750_000_000_000, semantic = null } = {}){
  const db = memoryDb();
  const iso0 = iso;
  db.prepare("INSERT INTO notes(user,note_uid,session,title,content_md,updated_at) VALUES('owner','n-1','s-1','红楼梦人物关系','mindmap 大纲：人物关系谱系。贾宝玉与林黛玉的初见。','" + iso0(clock - 5 * 60000) + "')").run();
  db.prepare("INSERT INTO notes(user,note_uid,session,title,content_md,updated_at) VALUES('owner','n-2','s-2','别的笔记','其他内容','" + iso0(clock - 5 * 60000) + "')").run();
  db.prepare("INSERT INTO notes(user,note_uid,session,title,content_md,updated_at) VALUES('alice','n-a3','s-a3','爱丽丝的','alice 内容','" + iso0(clock - 5 * 60000) + "')").run();
  db.prepare("INSERT INTO memories VALUES('owner','长期记忆：用户在写一部关于记忆的小说。')").run();
  const routes = new Map();
  const handlers = { route:(m,p,fn)=>routes.set(m + ' ' + p, fn), readBody: async req => JSON.stringify(req.__body ?? null), json:(res,code,data)=>data,
    generate: async (user, opts) => {
      if(JSON.parse(opts.messages.at(-1).content).phase==='search_plan')return {choices:[{message:{content:JSON.stringify({query:"记忆 关系 连续性"})}}]};
      handlers.generateCalls.push({ user, opts });
      const input = JSON.parse(opts.messages.at(-1).content);
      const quote = String(input.signals.note_slice || '').replace(/^……/,'').replace(/……$/,'').slice(0, 60);
      const association = { title: '联想' + handlers.generateCalls.length, body: '旧的初见与新的资料碰出了东西。', old_quote: quote, new_title: '一篇新论文', new_url: 'https://example.com/a' };
      const payload = { trace: '张力' + handlers.generateCalls.length + '：记忆的物证与虚构的边界', association };
      return { choices: [{ message: { content: JSON.stringify(payload) } }] };
    },
    connected: () => true, search: async q => { handlers.searchCalls.push(q); return 'TAVILY 摘录：记忆科学研究新进展……'; } };
  handlers.generateCalls = []; handlers.searchCalls = [];
  handlers.review=async()=>({choices:[{message:{content:'{"decision":"keep"}'}}]});
  let clockRef = { value: clock };
  const mod = installFerment({ db, route: handlers.route, readBody: handlers.readBody, json: handlers.json,
    generate: (...a) => { let phase=null; try{ phase=JSON.parse(a[1].messages.at(-1).content).phase; }catch{ /* 摘要等非 JSON 调用无 phase */ } return phase==='attribution_check'?handlers.review(...a):handlers.generate(...a); }, connected: (...a) => handlers.connected(...a), search: (...a) => handlers.search(...a), semantic,
    now: () => clockRef.value, interval: 0, offlineMs: 30 * 60000 });
  const call = async (method, path, { user = 'owner', query = '', body } = {}) => {
    const u = new URL('http://f' + path + (query ? '?' + query : ''));
    return routes.get(method + ' ' + path)({ USER: user, u, req: { __body: body }, res: { setHeader(){} } });
  };
  return { db, mod, handlers, call, clock: clockRef, tick: () => mod.tick() };
}

test('发酵问题可标记为后台持续追踪任务',async()=>{
  const h=harness();
  h.handlers.generate=async(user,opts)=>{h.handlers.generateCalls.push({user,opts});const input=JSON.parse(opts.messages.at(-1).content);const quote=String(input.signals.note_slice||'').replace(/^……/,'').replace(/……$/,'').slice(0,60);return {choices:[{message:{content:JSON.stringify({kind:'question',trace:'继续查',association:{title:'这是否成立？',body:'一个尚未解决的疑问。',old_quote:quote}})}}]};};
  await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});
  h.clock.value+=31*60000;await h.tick();
  const item=(await h.call('GET','/api/ferment',{query:'note_uid=n-1'})).queue[0];
  assert.equal(item.kind,'question');
  h.db.prepare("INSERT INTO planned_tasks VALUES('task-1','owner','n-1')").run();
  const tracked=await h.call('POST','/api/ferment/track',{body:{note_uid:'n-1',id:item.id,task_id:'task-1'}});
  assert.equal(tracked.ok,true);
  assert.equal((await h.call('GET','/api/ferment',{query:'note_uid=n-1'})).queue[0].tracked_task_id,'task-1');
  h.mod.close();h.db.close();
});

test('发酵：分页正文和陪伴者记忆变化会使证据游标失效',async()=>{
 const h=harness();h.db.exec("CREATE TABLE note_pages(user TEXT,note_uid TEXT,page_id TEXT,position INTEGER,content_md TEXT); CREATE TABLE companion_memories(user TEXT,note_uid TEXT,content TEXT,version INTEGER,updated_at TEXT);");
 h.db.prepare("INSERT INTO note_pages VALUES('owner','n-1','p-2',2,'第二页初始内容')").run();
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});h.clock.value+=31*60000;await h.tick();assert.equal(h.handlers.generateCalls.length,1);
 h.db.prepare("UPDATE note_pages SET content_md='第二页被编辑' WHERE page_id='p-2'").run();h.clock.value+=2*3600000;await h.tick();assert.equal(h.handlers.generateCalls.length,2,'页正文编辑触发新扫描');
 h.db.prepare("INSERT INTO companion_memories VALUES('owner','n-1','新的陪伴者记忆',2,'now')").run();h.clock.value+=2*3600000;await h.tick();assert.equal(h.handlers.generateCalls.length,3,'记忆变化触发新扫描');h.mod.close();h.db.close();
});

test('发酵：多页证据未全部轮转前不短路，完整扫描后才跳过',async()=>{
 const h=harness();h.db.exec('CREATE TABLE note_pages(user TEXT,note_uid TEXT,page_id TEXT,position INTEGER,content_md TEXT)');
 h.db.prepare("INSERT INTO note_pages VALUES('owner','n-1','p-2',2,'第二页')").run();h.db.prepare("INSERT INTO note_pages VALUES('owner','n-1','p-3',3,'第三页')").run();
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});
 for(let i=0;i<3;i++){h.clock.value+=31*60000+2*3600000;await h.tick();assert.equal(h.handlers.generateCalls.length,i+1,'尚未扫描完所有页面时仍运行模型');}
 h.clock.value+=31*60000+2*3600000;await h.tick();assert.equal(h.handlers.generateCalls.length,3);assert.equal(h.db.prepare('SELECT outcome FROM note_ferment_runs ORDER BY id DESC').get().outcome,'no_new_evidence');h.mod.close();h.db.close();
});

test('发酵：不同证据触发相同候选时按候选指纹去重',async()=>{
 const h=harness();h.handlers.generate=async(user,opts)=>{h.handlers.generateCalls.push({user,opts});const payload={trace:'保持同一联想',association:{title:'同一候选',body:'旧段中的关系仍然耐人寻味。',old_quote:'贾宝玉与林黛玉的初见。'}};return {choices:[{message:{content:JSON.stringify(payload)}}]};};
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});h.clock.value+=31*60000;await h.tick();
 addEvidence(h,'发生变化但联想仍指向相同引文的新增内容');h.clock.value+=2*3600000;await h.tick();
 assert.equal(h.db.prepare('SELECT count(*) AS n FROM note_ferment').get().n,1);assert.equal(h.db.prepare('SELECT outcome FROM note_ferment_runs ORDER BY id DESC').get().outcome,'duplicate_candidate');h.mod.close();h.db.close();
});

test('发酵：候选落库失败不推进证据游标，恢复后可重试',async()=>{
 const h=harness();await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});
 h.db.exec("CREATE TRIGGER reject_candidate BEFORE INSERT ON note_ferment BEGIN SELECT RAISE(ABORT,'candidate write rejected'); END");
 h.clock.value+=31*60000;await h.tick();const failed=h.db.prepare('SELECT evidence_cursor,evidence_windows,slice_cursor FROM note_ferment_config').get();assert.equal(failed.evidence_cursor,'');assert.equal(failed.evidence_windows,0);assert.equal(failed.slice_cursor,0);
 h.db.exec('DROP TRIGGER reject_candidate');h.clock.value+=2*3600000;await h.tick();assert.equal(h.db.prepare('SELECT outcome FROM note_ferment_runs ORDER BY id DESC').get().outcome,'generated');assert.equal(h.db.prepare('SELECT count(*) n FROM note_ferment').get().n,1);h.mod.close();h.db.close();
});

test('发酵：旧笔记结构缺少书架和可选记忆表时仍能读取证据',async()=>{
 const db=new DatabaseSync(':memory:');db.exec("CREATE TABLE notes(user TEXT,note_uid TEXT,session TEXT,title TEXT,content_md TEXT,updated_at TEXT); CREATE TABLE messages(id INTEGER PRIMARY KEY,user TEXT,session TEXT,role TEXT,text TEXT,created_at TEXT); CREATE TABLE note_agreements(user TEXT,note_uid TEXT,writing_now TEXT,writing_intent TEXT,companion_role TEXT,preserve TEXT,next_step TEXT,version INTEGER DEFAULT 1); INSERT INTO notes VALUES('owner','n-1','s-1','旧笔记','旧正文','2000-01-01');");
 const routes=new Map();let calls=0;const mod=installFerment({db,route:(m,p,f)=>routes.set(m+' '+p,f),readBody:async req=>req.__body,json:(res,code,data)=>data,generate:async()=>{calls++;return {choices:[{message:{content:'{"trace":"checked","association":null}'}}]};},connected:()=>true,now:()=>Date.now(),interval:0,offlineMs:0});
 await routes.get('POST /api/ferment')({USER:'owner',req:{__body:JSON.stringify({note_uid:'n-1',enabled:true,interval_hours:2,model:'m'})},res:{setHeader(){}}});await mod.tick();assert.equal(calls,1);mod.close();db.close();
});

test('发酵：旧配置表原地增加持久窗口游标', () => {
  const db=memoryDb(),routes=new Map();
  db.exec(`CREATE TABLE note_ferment_config(user TEXT NOT NULL,note_uid TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0,
    interval_hours INTEGER NOT NULL DEFAULT 6,web INTEGER NOT NULL DEFAULT 1,model TEXT NOT NULL DEFAULT '',effort TEXT NOT NULL DEFAULT '',
    trace TEXT NOT NULL DEFAULT '',last_cycle_at INTEGER,cycles_day TEXT NOT NULL DEFAULT '',cycles_count INTEGER NOT NULL DEFAULT 0,
    fail_count INTEGER NOT NULL DEFAULT 0,last_publish_at INTEGER,PRIMARY KEY(user,note_uid));
    INSERT INTO note_ferment_config(user,note_uid,enabled,trace) VALUES('owner','n-1',1,'原有痕迹');`);
  const mod=installFerment({db,route:(method,p,fn)=>routes.set(method+' '+p,fn),readBody:async()=>'',json:()=>{},interval:0});
  const row=db.prepare("SELECT trace,slice_cursor FROM note_ferment_config WHERE user='owner' AND note_uid='n-1'").get();
  assert.equal(row.trace,'原有痕迹');assert.equal(row.slice_cursor,0);
  mod.close();db.close();
});

test('发酵：默认关闭，开启需要合法配置', async () => {
  const h = harness();
  const st = await h.call('GET', '/api/ferment', { query: 'note_uid=n-1' });
  assert.equal(st.config, null);
  const bad1 = await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 5, model: 'm', web: true } });
  assert.match(bad1.error, /循环间隔/);
  const bad2 = await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: '', web: true } });
  assert.match(bad2.error, /模型配置/);
  await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'gpt-5.5', web: true } });
  const on = await h.call('GET', '/api/ferment', { query: 'note_uid=n-1' });
  assert.equal(on.config.enabled, true);
});

test('发酵：离线门槛与间隔门槛（间隔从上次循环起算）', async () => {
  const h = harness();
  await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'm', web: false } });
  await h.tick();                                  // 笔记 5 分钟前有活动 → 未离线
  assert.equal(h.handlers.generateCalls.length, 0, '未离线不循环');
  h.clock.value += 31 * 60000;                     // 过离线线，从未循环过 → 首次循环
  await h.tick();
  assert.equal(h.handlers.generateCalls.length, 1, '离线后首循环');
  h.clock.value += 1 * 3600000;                    // 距上次循环仅 1 小时 < 6h
  await h.tick();
  assert.equal(h.handlers.generateCalls.length, 1, '间隔不足不循环');
  h.clock.value += 6 * 3600000;
  addEvidence(h,'间隔后新增的用户证据');
  await h.tick();
  assert.equal(h.handlers.generateCalls.length, 2, '到间隔且出现新证据后再循环');
});

test('发酵：产出联想入队，old_quote 来自笔记原文，trace 延续', async () => {
  const h = harness();
  await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'm', web: false } });
  h.clock.value += 31 * 60000 + 6 * 3600000;
  await h.tick();
  const st = await h.call('GET', '/api/ferment', { query: 'note_uid=n-1' });
  assert.equal(st.queue.length, 1);
  assert.equal(st.queue[0].status, 'queued');
  const input = JSON.parse(h.handlers.generateCalls[0].opts.messages.at(-1).content);
  assert.ok(input.signals.note_slice.includes('贾宝玉'), '碰撞源含笔记旧段');
  assert.ok(st.queue[0].old_quote.includes('贾宝玉'), 'old_quote 原样取自笔记原文');
  h.clock.value += 6 * 3600000 + 31 * 60000;
  addEvidence(h,'第二轮新证据');
  await h.tick();
  const second = JSON.parse(h.handlers.generateCalls[1].opts.messages.at(-1).content);
  assert.match(second.last_trace, /张力1/, '第二次循环收到第一次的痕迹');
});

test('发酵：按页限量读取，跨天继续轮转到下一窗口', async () => {
  const h = harness();
  h.db.exec('CREATE TABLE note_pages(user TEXT,note_uid TEXT,page_id TEXT,position INTEGER,content_md TEXT)');
  h.db.prepare("UPDATE notes SET content_md=? WHERE user='owner' AND note_uid='n-1'").run('首页'+ '甲'.repeat(2600));
  h.db.prepare("INSERT INTO note_pages VALUES('owner','n-1','p-2',2,?)").run('第二页'+ '乙'.repeat(2600));
  h.db.prepare("INSERT INTO note_pages VALUES('owner','n-1','p-3',3,?)").run('第三页'+ '丙'.repeat(2600));
  await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'm', web: false } });
  const slices=[];
  for(let i=0;i<4;i++){
    h.clock.value += 6 * 3600000 + 31 * 60000;
    addEvidence(h,'分页轮转证据'+i);
    await h.tick();
    slices.push(JSON.parse(h.handlers.generateCalls.at(-1).opts.messages.at(-1).content).signals.note_slice);
  }
  assert.match(slices[0],/^首页甲/);assert.match(slices[1],/第二页乙/);assert.match(slices[2],/第三页丙/);
  assert.ok(slices.every(s=>s.length<=1204),'每轮只给模型一个至多 1200 字的页面窗口及省略标记');
  assert.ok(!slices[3].includes('首页'),'跨天后回到首页的下一个窗口，不重复从开头读');
  assert.equal(h.db.prepare("SELECT slice_cursor FROM note_ferment_config WHERE user='owner' AND note_uid='n-1'").get().slice_cursor,4);
  assert.equal(h.handlers.generateCalls.length,4);
});

test('发酵：每日配额 3 次、队列上限 5 条（旧的变 superseded）', async () => {
  const h = harness();
  await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'm', web: false } });
  for(let i = 0; i < 3; i++){ h.clock.value += 31 * 60000 + 6 * 3600000; addEvidence(h,'循环证据'+i); await h.tick(); }
  assert.equal(h.handlers.generateCalls.length, 3, '当日配额用满');
  h.clock.value += 1 * 3600000;
  await h.tick();
  assert.equal(h.handlers.generateCalls.length, 3, '同日不再循环（配额+间隔双门）');
  // 继续跨天：再跑 4 次（每天一条投递消耗队列）→ 共 7 条：队列上限生效、投递按日发生
  for(let i = 0; i < 4; i++){ h.clock.value += 31 * 60000 + 24 * 3600000; addEvidence(h,'跨天证据'+i); await h.tick(); }
  const total = h.db.prepare("SELECT count(*) n FROM note_ferment WHERE user='owner' AND note_uid='n-1'").get().n;
  assert.equal(total, 7, '7 次循环各产一条联想');
  const st = await h.call('GET', '/api/ferment', { query: 'note_uid=n-1' });
  const queued = st.queue.filter(x => x.status === 'queued').length;
  assert.ok(queued <= 5, '未投递的排队不超过 5 条');
  assert.ok(st.queue.filter(x => x.status === 'delivered').length >= 1, '每日投递在发生');
});

test('发酵：投递为系统事件、每日一条、必须离线', async () => {
  const h = harness();
  await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'm', web: false } });
  h.clock.value += 31 * 60000 + 6 * 3600000;
  await h.tick();
  assert.equal(h.db.prepare("SELECT count(*) n FROM messages WHERE meta LIKE '%ferment_event%'").get().n, 0, '刚循环完未投递（离线但未过发布间隔）');
  h.clock.value += 24 * 3600000 + 60000;
  addEvidence(h,'第二轮投递待办');
  await h.tick();
  const msg = h.db.prepare("SELECT text,session FROM messages WHERE meta LIKE '%ferment_event%'").get();
  assert.ok(msg, '离线到期后投递一条系统事件');
  assert.equal(msg.session, 's-1');
  assert.match(msg.text, /后台发酵/);
  const st = await h.call('GET', '/api/ferment', { query: 'note_uid=n-1' });
  assert.ok(st.queue.some(x => x.status === 'delivered'), '有联想被投递');
  assert.ok(st.queue.some(x => x.status === 'queued'), '同轮新循环的联想仍在排队');
  // 用户 11 分钟前回来发了消息（<30 分钟离线线）→ 即使投递间隔已满也不投递
  h.db.prepare("UPDATE note_ferment SET status='queued' WHERE status='delivered'").run();
  h.db.prepare("INSERT INTO messages(user,session,role,text,created_at) VALUES('owner','s-1','user','我回来了',?)").run(iso(h.clock.value + 23 * 3600000 + 50 * 60000));
  h.clock.value += 24 * 3600000 + 60000;
  await h.tick();
  assert.equal(h.db.prepare("SELECT count(*) n FROM messages WHERE meta LIKE '%ferment_event%'").get().n, 1, '用户 11 分钟前还在活动 → 不投递');
  h.clock.value += 3 * 3600000;   // 用户 3 小时无活动 → 满足离线，投递恢复
  await h.tick();
  assert.equal(h.db.prepare("SELECT count(*) n FROM messages WHERE meta LIKE '%ferment_event%'").get().n, 2, '离线恢复后继续投递');
});

test('发酵：模型没给 old_quote 就不入队（不强造联想），trace 仍延续', async () => {
  const h = harness();
  h.handlers.generate = async (user, opts) => {
    h.handlers.generateCalls.push({ user, opts });
    return { choices: [{ message: { content: JSON.stringify({ trace: '只有张力没有联想', association: { title: 't', body: 'b', old_quote: '' } }) } }] };
  };
  await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'm', web: false } });
  h.clock.value += 31 * 60000 + 6 * 3600000;
  await h.tick();
  const st = await h.call('GET', '/api/ferment', { query: 'note_uid=n-1' });
  assert.equal(st.queue.length, 0, '无据可依的联想不入队');
  h.clock.value += 31 * 60000 + 6 * 3600000;
  addEvidence(h,'无引文第二轮新证据');
  await h.tick();
  const input = JSON.parse(h.handlers.generateCalls[1].opts.messages.at(-1).content);
  assert.match(input.last_trace, /只有张力/, 'trace 仍延续');
});

test('发酵：杜撰的旧文引句不能作为原文入队', async () => {
  const h = harness();
  h.handlers.generate = async (user, opts) => {
    h.handlers.generateCalls.push({ user, opts });
    return { choices: [{ message: { content: JSON.stringify({ trace: '继续思考', association: { title: '看似可信', body: '把不存在的旧文当成证据。', old_quote: '这句话从未写在笔记或对话里' } }) } }] };
  };
  await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'm', web: false } });
  h.clock.value += 31 * 60000 + 6 * 3600000;
  await h.tick();
  assert.equal((await h.call('GET', '/api/ferment', { query: 'note_uid=n-1' })).queue.length, 0);
  assert.equal(h.db.prepare("SELECT trace FROM note_ferment_config WHERE user='owner' AND note_uid='n-1'").get().trace, '继续思考');
});

test('发酵：无网页碰撞或未检索到的 URL 不冒充新材料来源', async () => {
  const h = harness();
  await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'm', web: false } });
  h.clock.value += 31 * 60000 + 6 * 3600000;
  await h.tick();
  let item=(await h.call('GET', '/api/ferment', { query: 'note_uid=n-1' })).queue[0];
  assert.equal(item.new_title, '');assert.equal(item.new_url, '');
  await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'm', web: true } });
  h.clock.value += 31 * 60000 + 6 * 3600000;
  addEvidence(h,'网页标题校验新证据');
  await h.tick();
  item=(await h.call('GET', '/api/ferment', { query: 'note_uid=n-1' })).queue[0];
  assert.equal(item.new_title, '', '标题未出现在网页摘录中，不得作为新材料');
  assert.equal(item.new_url, '', 'URL 未出现在网页摘录中，不得作为来源');
  h.handlers.search = async () => JSON.stringify({results:[{title:'一篇新论文',url:'https://example.com/a',content:'论文摘录'}]});
  h.clock.value += 31 * 60000 + 6 * 3600000;
  addEvidence(h,'网页来源匹配新证据');
  await h.tick();
  item=(await h.call('GET', '/api/ferment', { query: 'note_uid=n-1' })).queue[0];
  assert.equal(item.new_title, '一篇新论文');assert.equal(item.new_url, 'https://example.com/a');
});

test('发酵：web 开启才搜索，查询词来自痕迹；关闭不搜索', async () => {
  const h = harness();
  await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'm', web: true } });
  h.clock.value += 31 * 60000 + 6 * 3600000;
  await h.tick();
  assert.equal(h.handlers.searchCalls.length, 1, 'web 开启时搜索一次');
  assert.ok(h.handlers.searchCalls[0].query.length >= 4);
});

test('发酵：按用户隔离，别人的笔记不可见不可配', async () => {
  const h = harness();
  const g = await h.call('GET', '/api/ferment', { user: 'alice', query: 'note_uid=n-1' });
  assert.match(g.error, /笔记不存在/);
  const p = await h.call('POST', '/api/ferment', { user: 'alice', body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'm', web: true } });
  assert.match(p.error, /笔记不存在/);
});

test('发酵：模型返回坏 JSON 不崩溃，失败退避后可重试', async () => {
  const h = harness();
  h.handlers.generate = async () => ({ choices: [{ message: { content: '这不是 JSON……<think>思考被剥掉</think>' } }] });
  await h.call('POST', '/api/ferment', { body: { note_uid: 'n-1', enabled: true, interval_hours: 6, model: 'm', web: false } });
  h.clock.value += 31 * 60000 + 6 * 3600000;
  await h.tick();
  const st = await h.call('GET', '/api/ferment', { query: 'note_uid=n-1' });
  assert.equal(st.queue.length, 0);
  h.mod.close();
});

test('发酵：每次结果分类并按笔记隔离，不泄露模型或异常原文', async () => {
  for(const [value,expected] of [
    [{trace:'继续思考',association:null},'no_association'],
    ['{broken','invalid_output'],
    [{trace:'继续',association:{title:'联想',body:' ',old_quote:'贾宝玉'}},'invalid_output'],
    [{trace:'继续',association:{title:'联想',body:'一个联系',old_quote:'杜撰的原文'}},'quote_rejected'],
    [new Error('secret token and private text'),'failed'],
    [undefined,'generated']
  ]){
    const h=harness();
    await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:6,model:'m',web:false}});
    if(value!==undefined)h.handlers.generate=async()=>{if(value instanceof Error)throw value;return {choices:[{message:{content:typeof value==='string'?value:JSON.stringify(value)}}]};};
    h.clock.value+=31*60000;await h.tick();
    const result=await h.call('GET','/api/ferment',{query:'note_uid=n-1'});
    assert.equal(result.runs[0].outcome,expected);
    assert.equal(result.queue.length,expected==='generated'?1:0);
    assert.equal(result.config.next_cycle_at,h.clock.value+6*3600000);
    assert.ok(!JSON.stringify(result).includes('secret token'));
    assert.equal((await h.call('GET','/api/ferment',{query:'note_uid=n-2'})).runs.length,0);
    assert.ok((await h.call('GET','/api/ferment',{user:'alice',query:'note_uid=n-1'})).error);
    h.mod.close();h.db.close();
  }
});

test('发酵：旧记录结果未知，停止后仍能查记录且不预告下次运行', async () => {
  const h=harness();
  await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:6,model:'m',web:false}});
  h.db.prepare("UPDATE note_ferment_config SET last_cycle_at=?,cycles_count=1,trace='旧痕迹' WHERE note_uid='n-1'").run(h.clock.value);
  let result=await h.call('GET','/api/ferment',{query:'note_uid=n-1'});
  assert.equal(result.runs[0].outcome,'unknown');
  await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:false}});
  result=await h.call('GET','/api/ferment',{query:'note_uid=n-1'});
  assert.equal(result.runs[0].outcome,'unknown');assert.equal(result.config.next_cycle_at,null);
  h.mod.close();h.db.close();
});

test('发酵：最早运行时间同时遵守活动、间隔和 UTC 日配额，等待者不挡住其他笔记', async () => {
  const h=harness({clock:Date.parse('2026-09-27T12:00:00Z')});
  for(const note_uid of ['n-1','n-2'])await h.call('POST','/api/ferment',{body:{note_uid,enabled:true,interval_hours:6,model:'m',web:false}});
  let result=await h.call('GET','/api/ferment',{query:'note_uid=n-1'});
  assert.equal(result.config.next_cycle_at,h.clock.value+25*60000);
  h.db.prepare("UPDATE notes SET updated_at=? WHERE note_uid='n-2'").run(iso(h.clock.value-3600000));
  await h.tick();
  assert.equal((await h.call('GET','/api/ferment',{query:'note_uid=n-1'})).runs.length,0);
  assert.equal((await h.call('GET','/api/ferment',{query:'note_uid=n-2'})).runs[0].outcome,'generated');
  h.db.exec("UPDATE note_ferment_config SET cycles_count=3,cycles_day='2026-09-27' WHERE note_uid='n-1'");
  result=await h.call('GET','/api/ferment',{query:'note_uid=n-1'});
  assert.equal(result.config.next_cycle_at,Date.parse('2026-09-28T00:00:00Z'));
  h.mod.close();h.db.close();
});

test('发酵：记录保留最近20次，运行中与连接状态可读', async () => {
  const h=harness();
  await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:6,model:'m',web:false}});
  let release;
  h.handlers.generate=async()=>new Promise(resolve=>{release=()=>resolve({choices:[{message:{content:'{"trace":"继续","association":null}'}}]});});
  h.clock.value+=31*60000;const pending=h.tick();
  assert.equal((await h.call('GET','/api/ferment',{query:'note_uid=n-1'})).config.running,true);
  release();await pending;
  h.handlers.generate=async()=>({choices:[{message:{content:'{"trace":"继续","association":null}'}}]});
  for(let i=0;i<22;i++){h.clock.value+=86400000;addEvidence(h,'历史记录证据'+i);await h.tick();}
  const result=await h.call('GET','/api/ferment',{query:'note_uid=n-1'});
  assert.equal(result.runs.length,20);assert.equal(result.config.running,false);
  assert.ok(result.runs.every(r=>r.outcome==='no_association'));
  assert.equal(h.db.prepare('SELECT count(*) n FROM note_ferment_runs').get().n,20);
  h.handlers.connected=()=>false;
  assert.equal((await h.call('GET','/api/ferment',{query:'note_uid=n-1'})).config.connected,false);
  h.mod.close();h.db.close();
});

test('发酵：格式符号可省略，回存真实原文；改词仍拒绝',async()=>{
test('发酵：嵌入层可用时语义碰撞源用对用户（u 未定义回归）', async () => {
  const seen=[];
  const h=harness({semantic:async(u,text)=>{seen.push({u,text});return [{note_title:'旧笔记',note_uid:'n-9',page:1,snippet:'相似片段'}];}});
  h.db.prepare("UPDATE notes SET content_md=? WHERE note_uid='n-1'").run('关于记忆的笔记正文，足以支撑语义查询。');
  await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:6,model:'m',web:false}});
  h.clock.value+=31*60000;
  await h.tick();
  assert.deepEqual(seen,[{u:'owner',text:'关于记忆的笔记正文，足以支撑语义查询。'}]);
  const result=await h.call('GET','/api/ferment',{query:'note_uid=n-1'});
  assert.ok(['generated','review','unknown'].includes(result.runs[0].outcome),'周期应跑完而非崩溃：'+result.runs[0].outcome);
  h.mod.close();h.db.close();
});

 const h=harness();h.db.prepare("UPDATE notes SET content_md=? WHERE note_uid='n-1'").run('我是**连续的陪伴者**：一起走过四季。');
 let quote='我是连续的陪伴者：一起走过四季。';h.handlers.generate=async()=>({choices:[{message:{content:JSON.stringify({trace:'继续',association:{title:'连续性',body:'一个问题',old_quote:quote}})}}]});
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});h.clock.value+=31*60000;await h.tick();
 assert.equal(h.db.prepare('SELECT old_quote FROM note_ferment').get().old_quote,'我是**连续的陪伴者**：一起走过四季。');
 quote='我是连续的陪伴者：永远走过四季。';h.clock.value+=2*3600000;addEvidence(h,'新证据触发第二次引用核验');await h.tick();assert.equal(h.db.prepare('SELECT outcome FROM note_ferment_runs ORDER BY id DESC').get().outcome,'quote_rejected');h.mod.close();h.db.close();
});

test('发酵：跨会话保留同伴来路，排除他人、其他同伴和排除轮次',async()=>{
 const h=harness();h.db.exec(`CREATE TABLE context_bindings(user TEXT,session TEXT,note_uid TEXT);CREATE TABLE context_excluded_turns(user TEXT,session TEXT,note_uid TEXT,turn_id TEXT);
 INSERT INTO context_bindings VALUES('owner','old','n-1'),('owner','other','n-2'),('alice','alice-old','n-1');
 INSERT INTO context_excluded_turns VALUES('owner','old','n-1','excluded');`);
 const put=h.db.prepare("INSERT INTO messages(user,session,role,text,turn_id) VALUES(?,?,'user',?,?)");
 put.run('owner','old','以前一起经历的事情','yes');put.run('owner','other','不能串入的另一位同伴','no');put.run('alice','alice-old','不能串入的用户','no');put.run('owner','old','主动排除的内容','excluded');put.run('owner','s-1','现在的消息','current');
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});h.clock.value=Date.now()+3600000;await h.tick();
 const history=JSON.parse(h.handlers.generateCalls[0].opts.messages.at(-1).content).signals.history;
 assert.deepEqual(history.map(r=>r.text).sort(),['以前一起经历的事情','现在的消息'].sort());h.mod.close();h.db.close();
});

test('发酵：搜索使用提炼词，独立摘要保留每条来源，不混配标题链接',async()=>{
 const h=harness(),original=h.handlers.generate;h.handlers.generate=async(u,o,...args)=>{if(JSON.parse(o.messages.at(-1).content).phase==='search_plan')return {choices:[{message:{content:'{"query":"人机关系 记忆 连续性"}'}}]};return original(u,o,...args);};
 h.handlers.search=async q=>{assert.equal(q.query,'人机关系 记忆 连续性');return JSON.stringify({results:[{title:'一篇新论文',url:'https://example.com/b',content:'甲'.repeat(4000)},{title:'另一篇',url:'https://example.com/a',content:'第二条有效内容'}]});};
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:true}});h.clock.value+=31*60000;await h.tick();
 const input=JSON.parse(h.handlers.generateCalls[0].opts.messages.at(-1).content);assert.equal(input.web_excerpt.sources[1].excerpt,'第二条有效内容');assert.equal(input.web_excerpt.sources[0].excerpt.length,900);
 const item=h.db.prepare('SELECT * FROM note_ferment').get();assert.equal(item.new_url,'');assert.equal(item.new_title,'');h.mod.close();h.db.close();
});

test('发酵：当前会话很长仍能取到旧会话；搜索规划失败不外发原话',async()=>{
 const h=harness();h.db.exec("CREATE TABLE context_bindings(user TEXT,session TEXT,note_uid TEXT);INSERT INTO context_bindings VALUES('owner','old','n-1')");
 const put=h.db.prepare("INSERT INTO messages(user,session,role,text,turn_id) VALUES('owner',?,'user',?,?)");put.run('old','有依据的旧经历','old');for(let i=0;i<50;i++)put.run('s-1','当前消息'+i,String(i));
 const original=h.handlers.generate;h.handlers.generate=async(u,o,...args)=>JSON.parse(o.messages.at(-1).content).phase==='search_plan'?{choices:[{message:{content:'{"query":"截断'}}]}:original(u,o,...args);
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:true}});h.clock.value=Date.now()+3600000;await h.tick();
 const input=JSON.parse(h.handlers.generateCalls[0].opts.messages.at(-1).content);assert.ok(input.signals.history.some(r=>r.text==='有依据的旧经历'));assert.equal(h.handlers.searchCalls.length,0);assert.equal(input.web_excerpt,null);h.mod.close();h.db.close();
});

test('发酵：选择来源编号后由服务器填入原句，网页编号保留同条来源',async()=>{
 const h=harness(),original=h.handlers.generate;
 h.db.prepare("UPDATE notes SET content_md=? WHERE note_uid='n-1'").run('**当时的约定**：下次重逢记得这件小事。');
 h.handlers.search=async()=>JSON.stringify({results:[{title:'真实标题',url:'https://example.com/source',content:'新材料'}]});
 h.handlers.generate=async(u,o,...rest)=>{
  const input=JSON.parse(o.messages.at(-1).content);if(input.phase==='search_plan')return original(u,o,...rest);
  assert.ok(input.quotes.every(q=>input.signals.note_slice.includes(q.text)));
  return {choices:[{message:{content:JSON.stringify({trace:'下次可以观察什么',association:{title:'记忆的细节',body:'一个具体的新观察（w1）。',old_source_id:input.quotes[0].id,web_source_id:'w1',old_quote:'模型偷偷改写的文本',new_url:'https://wrong.example'}})}}]};
 };
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:true}});h.clock.value+=31*60000;await h.tick();
 const item=h.db.prepare('SELECT * FROM note_ferment').get();assert.equal(item.old_quote,'**当时的约定**：下次重逢记得这件小事。');assert.equal(item.new_url,'https://example.com/source');assert.equal(item.new_title,'真实标题');assert.equal(item.body,'一个具体的新观察。');h.mod.close();h.db.close();
});

test('发酵：杜撰编号不能靠其他合法字段绕过，前轮联想进入去重材料',async()=>{
 const h=harness();await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});h.clock.value+=31*60000;await h.tick();
 const before=h.db.prepare('SELECT count(*) n FROM note_ferment').get().n;
 for(const field of ['old_source_id','web_source_id']){
  h.handlers.generate=async(u,o)=>{const input=JSON.parse(o.messages.at(-1).content);assert.equal(input.previous.length,1);return {choices:[{message:{content:JSON.stringify({trace:'检查边界',association:{title:'不能通过',body:'看似正常的内容',old_quote:input.quotes[0].text,old_source_id:input.quotes[0].id,[field]:'unknown'}})}}]};};
  h.clock.value+=2*3600000;await h.tick();assert.equal(h.db.prepare('SELECT count(*) n FROM note_ferment').get().n,before);
 }
 h.mod.close();h.db.close();
});

test('发酵：同一会话继承人格、专属记忆和完整角色历史，不混入其他同伴',async()=>{
 const h=harness();h.db.exec(`CREATE TABLE bookshelves(user TEXT,bookshelf_uid TEXT,title TEXT);
  CREATE TABLE bookshelf_profiles(user TEXT,bookshelf_uid TEXT,name TEXT,persona TEXT);
  CREATE TABLE bookshelf_memories(user TEXT,bookshelf_uid TEXT,content TEXT);
  ALTER TABLE notes ADD COLUMN bookshelf_uid TEXT;
  UPDATE notes SET bookshelf_uid='bs-1' WHERE user='owner';
  INSERT INTO bookshelves VALUES('owner','bs-1','当前同伴的书架'),('owner','bs-2','别的书架');
  INSERT INTO bookshelf_profiles VALUES('owner','bs-1','当前同伴','喜欢追问也尊重纠正'),('owner','bs-2','别的同伴','不可串入的人格');
  INSERT INTO bookshelf_memories VALUES('owner','bs-1','我们的专属相处约定'),('owner','bs-2','别的关系记忆');`);
 const put=h.db.prepare("INSERT INTO messages(user,session,role,text,turn_id,status,meta) VALUES('owner','s-1',?,?,?,'complete',json_object('kind','reply'))");
 put.run('user','最早的一次重要纠正','first');for(let i=0;i<45;i++)put.run(i%2?'user':'assistant','这段关系中的第'+i+'次交流','t'+i);
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});h.clock.value=Date.now()+3600000;await h.tick();
 const messages=h.handlers.generateCalls[0].opts.messages;assert.ok(messages.some(m=>m.role==='user'&&m.content.startsWith('最早的一次重要纠正')));assert.ok(messages.some(m=>m.role==='assistant'&&m.content==='这段关系中的第0次交流'));
 assert.ok(messages[0].content.includes(require('../../alongside-core.js').COMPANION_FOUNDATION));assert.match(messages[0].content,/当前同伴/);assert.match(messages[0].content,/我们的专属相处约定/);assert.doesNotMatch(JSON.stringify(messages),/不可串入的人格|别的关系记忆|用户在写一部关于记忆的小说/);h.mod.close();h.db.close();
});

test('发酵：迁移后按书架键位读取压缩视图并过滤撤回轮',async()=>{
 const h=harness();h.db.exec(`CREATE TABLE bookshelves(user TEXT,bookshelf_uid TEXT,title TEXT);
  CREATE TABLE context_scope_bindings(user TEXT,session TEXT,bookshelf_uid TEXT,PRIMARY KEY(user,session));
  CREATE TABLE context_views(user TEXT,note_uid TEXT,session TEXT,version INTEGER,last_id INTEGER,messages TEXT,PRIMARY KEY(user,note_uid,session));
  CREATE TABLE context_excluded_turns(user TEXT,note_uid TEXT,session TEXT,turn_id TEXT,created_at INTEGER,PRIMARY KEY(user,note_uid,session,turn_id));
  ALTER TABLE notes ADD COLUMN bookshelf_uid TEXT;UPDATE notes SET bookshelf_uid='bs-current' WHERE user='owner' AND note_uid='n-1';
  INSERT INTO bookshelves VALUES('owner','bs-current','当前同伴'),('owner','bs-other','别的同伴');
  INSERT INTO context_scope_bindings VALUES('owner','s-1','bs-current'),('owner','s-old','bs-current');`);
 const put=h.db.prepare("INSERT INTO messages(user,session,role,text,turn_id) VALUES('owner',?,'user',?,?)");
 put.run('s-1','已经进入摘要的旧原文','summarized');put.run('s-1','新的可见纠正','visible');put.run('s-1','用户明确撤回的内容','withdrawn');put.run('s-old','书架旧会话回响','old');
 h.db.prepare('INSERT INTO context_views VALUES(?,?,?,?,?,?)').run('owner','bs-current','s-1',4,1,JSON.stringify([{role:'user',content:'【较早的阅读与讨论记忆】当前同伴摘要'}]));
 h.db.prepare('INSERT INTO context_excluded_turns VALUES(?,?,?,?,?)').run('owner','bs-current','s-1','withdrawn',1);
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});h.clock.value=Date.now()+3600000;await h.tick();
 const all=JSON.stringify(h.handlers.generateCalls[0].opts.messages),signals=JSON.parse(h.handlers.generateCalls[0].opts.messages.at(-1).content).signals;
 assert.match(all,/当前同伴摘要/);assert.match(all,/新的可见纠正/);assert.match(all,/书架旧会话回响/);
 assert.doesNotMatch(all,/已经进入摘要的旧原文|用户明确撤回的内容/);
 assert.ok(signals.history.some(r=>r.text==='新的可见纠正'));assert.ok(signals.history.some(r=>r.text==='书架旧会话回响'));
 assert.ok(!signals.history.some(r=>r.text==='用户明确撤回的内容'));
 h.mod.close();h.db.close();
});

test('发酵：连续三次循环异常后熔断，重新保存配置后恢复',async()=>{
 const h=harness();let attempts=0;h.handlers.generate=async()=>{attempts++;throw Error('persistent provider failure');};
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});
 for(let i=0;i<3;i++){h.clock.value+=2*3600000+31*60000;await h.tick();}
 let config=h.db.prepare('SELECT * FROM note_ferment_config WHERE note_uid=?').get('n-1');
 assert.equal(config.enabled,0);assert.equal(config.fail_count,3);
 assert.equal(h.db.prepare('SELECT outcome FROM note_ferment_runs ORDER BY id DESC').get().outcome,'circuit_open');
 h.clock.value+=2*3600000+31*60000;await h.tick();assert.equal(attempts,3);
 h.handlers.generate=async()=>{attempts++;return {choices:[{message:{content:'{"trace":"继续","association":null}'}}]};};
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});
 config=h.db.prepare('SELECT * FROM note_ferment_config WHERE note_uid=?').get('n-1');assert.equal(config.enabled,1);assert.equal(config.fail_count,0);
 h.clock.value+=4*3600000+31*60000;await h.tick();assert.equal(attempts,4);
 h.mod.close();h.db.close();
});

test('发酵：作者归属由消息角色决定，核对可修正文措辞但不能改原文和角色',async()=>{
 const h=harness();h.db.prepare("INSERT INTO messages(user,session,role,text,turn_id) VALUES('owner','s-1','assistant','我把这个角色的行为解释为购买全能感。','a')").run();
 h.handlers.generate=async(u,o)=>{const input=JSON.parse(o.messages.at(-1).content),q=input.quotes.find(q=>q.speaker==='agent');assert.ok(q);assert.ok(input.quotes.some(q=>q.speaker==='unknown'));return {choices:[{message:{content:JSON.stringify({trace:'你是否仍有这个判断',association:{title:'你的判断',body:'你把这个角色解释为购买全能感。',old_source_id:q.id,source_role:'human'}})}}]};};
 h.handlers.review=async(u,o)=>{const input=JSON.parse(o.messages.at(-1).content);assert.equal(input.phase,'attribution_check');assert.match(JSON.stringify(input.quotes),/"speaker":"agent"/);return {choices:[{message:{content:JSON.stringify({decision:'revise',title:'当时我的分析',body:'我当时提出了购买全能感这个解释，这不是你已经认可的判断。',trace:'这个解释还有哪些可能性'})}}]};};
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});h.clock.value=Date.now()+3600000;await h.tick();
 const item=(await h.call('GET','/api/ferment',{query:'note_uid=n-1'})).queue[0];assert.equal(item.source_role,'agent');assert.match(item.source_ref,/^history:/);assert.equal(item.origin_session,'s-1');assert.equal(item.old_quote,'我把这个角色的行为解释为购买全能感。');assert.match(item.body,/我当时提出/);
 await h.tick();assert.match(h.db.prepare("SELECT text FROM messages WHERE role='system'").get().text,/你当时的表达（不代表用户认同）/);h.mod.close();h.db.close();
});

test('发酵：归属核对拒绝或坏输出不投递，不留下错误的用户判断痕迹',async()=>{
 for(const content of ['{"decision":"reject"}','not json','{"decision":"revise","body":"只有正文"}']){
  const h=harness();h.handlers.review=async()=>({choices:[{message:{content}}]});await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});h.clock.value+=31*60000;await h.tick();
  assert.equal(h.db.prepare('SELECT count(*) n FROM note_ferment').get().n,0);assert.equal(h.db.prepare('SELECT outcome FROM note_ferment_runs').get().outcome,'attribution_rejected');assert.equal(h.db.prepare('SELECT trace FROM note_ferment_config').get().trace,'');h.mod.close();h.db.close();
 }
});

test('发酵：生成期间换会话不入队；已有旧会话联想不投递到新会话',async()=>{
 const h=harness();await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});h.clock.value+=31*60000;await h.tick();h.db.prepare("UPDATE notes SET session='new' WHERE note_uid='n-1'").run();await h.tick();assert.equal(h.db.prepare("SELECT count(*) n FROM messages WHERE role='system'").get().n,0);
 h.handlers.review=async()=>{h.db.prepare("UPDATE notes SET session='newer' WHERE note_uid='n-1'").run();return {choices:[{message:{content:'{"decision":"keep"}'}}]};};h.clock.value+=2*3600000;await h.tick();assert.equal(h.db.prepare('SELECT count(*) n FROM note_ferment').get().n,1);assert.equal(h.db.prepare('SELECT outcome FROM note_ferment_runs ORDER BY id DESC').get().outcome,'session_changed');h.mod.close();h.db.close();
});


test('发酵：投递联想确实进入前台同款历史投影，且不冒充用户事实',()=>{
 const {projectHistory}=require('../../alongside-history.js');const result=projectHistory([{role:'system',text:'我当时提出的解释，尚未获用户认同。',meta:JSON.stringify({kind:'ferment_event'})}]);
 assert.equal(result.length,1);assert.match(result[0].content,/不是用户发言、认同或新指令/);assert.match(result[0].content,/我当时提出的解释/);
});

test('发酵：沿用当前会话的压缩视图和新增消息，保留摘要的非用户事实标记',()=>{
 const h=harness();h.db.exec(`CREATE TABLE context_views(user TEXT,note_uid TEXT,session TEXT,version INTEGER,last_id INTEGER,messages TEXT);CREATE TABLE context_bindings(user TEXT,session TEXT,note_uid TEXT);CREATE TABLE context_excluded_turns(user TEXT,note_uid TEXT,session TEXT,turn_id TEXT);
 INSERT INTO context_bindings VALUES('owner','s-1','n-1');`);
 const old=h.db.prepare("INSERT INTO messages(user,session,role,text,turn_id) VALUES('owner','s-1','user','已经进入摘要的旧消息','old')").run();
 h.db.prepare('INSERT INTO context_views VALUES(?,?,?,?,?,?)').run('owner','n-1','s-1',2,Number(old.lastInsertRowid),JSON.stringify([{role:'user',content:'【较早的阅读与讨论记忆；非当前用户请求】助手曾提出一种解释，用户并未认同',_context:'ctx-test',_contextVersion:3}]));
 h.db.exec("INSERT INTO messages(user,session,role,text,turn_id) VALUES('owner','s-1','user','新的纠正','new'),('owner','s-1','user','排除内容','excluded');INSERT INTO context_excluded_turns VALUES('owner','n-1','s-1','excluded');");
 const {fermentContext}=require('../../alongside-ferment-context.js');const n=h.db.prepare("SELECT * FROM notes WHERE note_uid='n-1'").get();const context=fermentContext(h.db,'owner',n,h.clock.value);const text=JSON.stringify(context.messages);
 assert.match(text,/助手曾提出一种解释，用户并未认同/);assert.match(text,/新的纠正/);assert.doesNotMatch(text,/已经进入摘要的旧消息|排除内容/);
 h.db.prepare('UPDATE context_views SET messages=?').run(JSON.stringify([{role:'user',content:'旧版不可靠摘要',_context:'ctx-test',_contextVersion:2}]));
 const rebuilt=JSON.stringify(fermentContext(h.db,'owner',n,h.clock.value).messages);assert.match(rebuilt,/已经进入摘要的旧消息/);assert.doesNotMatch(rebuilt,/旧版不可靠摘要|排除内容/);
 h.db.exec("UPDATE context_bindings SET note_uid='n-2'");assert.throws(()=>fermentContext(h.db,'owner',n,h.clock.value),/不属于当前陪伴者/);h.mod.close();h.db.close();
});

test('发酵：重复疑问没有新证据时暂不带回，原联想和思考痕迹保持不变',async()=>{
 const h=harness();await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});h.clock.value+=31*60000;await h.tick();
 const before=h.db.prepare('SELECT trace FROM note_ferment_config').get().trace;
 let reviewed=false;
 h.handlers.review=async()=>{reviewed=true;return {choices:[{message:{content:'{"decision":"reject","reason":"no_new_evidence"}'}}]};};
 h.clock.value+=2*3600000;await h.tick();assert.equal(h.db.prepare('SELECT count(*) n FROM note_ferment').get().n,1);assert.equal(h.db.prepare('SELECT outcome FROM note_ferment_runs ORDER BY id DESC').get().outcome,'no_new_evidence');assert.equal(reviewed,false);assert.equal(h.db.prepare('SELECT trace FROM note_ferment_config').get().trace,before);h.mod.close();h.db.close();
});

test('发酵：引语核对保留原始说话者，不能把后来多次助手复述当成人类从未说过',async()=>{
 const h=harness();const put=h.db.prepare("INSERT INTO messages(user,session,role,text,turn_id) VALUES('owner','s-1',?,?,?)");put.run('user','我说过“允许分歧存在”，但没有认可另一个产品主张。','human');for(let i=0;i<5;i++)put.run('assistant','我复述“允许分歧存在”，并提出“终极粘性”这个主张。','a'+i);
 h.handlers.generate=async(u,o)=>{const input=JSON.parse(o.messages.at(-1).content);return {choices:[{message:{content:JSON.stringify({trace:'查明观点归属',association:{title:'两句话',body:'我想到“允许分歧存在”和“终极粘性”的区别。',old_source_id:input.quotes[0].id}})}}]};};
 h.handlers.review=async(u,o)=>{const evidence=JSON.parse(o.messages.at(-1).content).known_quotations;assert.deepEqual([...new Set(evidence.find(e=>e.quote==='允许分歧存在').matches.map(m=>m.speaker))],['human','agent']);assert.ok(evidence.find(e=>e.quote==='终极粘性').matches.every(m=>m.speaker==='agent'));return {choices:[{message:{content:'{"decision":"keep"}'}}]};};
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});h.clock.value=Date.now()+3600000;await h.tick();assert.equal(h.db.prepare('SELECT outcome FROM note_ferment_runs').get().outcome,'generated');h.mod.close();h.db.close();
});

/* ── 条数上限防线：长会话发酵先整理再发送，不再被 transport messages>1000 拒绝 ── */
test('发酵：会话超过软上限先整理成段，归档入 chat: 作用域，发送数回到上限内',async()=>{
 const h=harness();
 const put=h.db.prepare("INSERT INTO messages(user,session,role,text,meta,turn_id) VALUES('owner','s-1',?,?,?,?)");
 /* 1000+ 条真实规模：约 500 轮 user/assistant 对话（assistant 需带 kind 标记才进投影） */
 for(let i=0;i<500;i++){put.run('user','第'+i+'轮我们聊了写作节奏的具体经历。',null,'t'+i);put.run('assistant','我当时回应：这个细节值得记下来，后来在 '+i+' 轮又提到过。',JSON.stringify({kind:'chat',epoch:1}),'t'+i);}
 const summaryCalls=[];
 h.handlers.generate=async(u,o)=>{
   const last=o.messages.at(-1).content;
   /* 摘要调用：SUMMARY_PROMPT 的用户片段模式 */
   if(o.messages.length===2&&/独立历史原文片段/.test(last)){summaryCalls.push(o.messages.length);
     return {choices:[{message:{content:'摘要：用户与陪伴者多轮讨论写作节奏、连续性与具体经历；保留各说话者归属。'}}]};}
   if(JSON.parse(last).phase==='attribution_check')return {choices:[{message:{content:'{"decision":"keep"}'}}]};
   const input=JSON.parse(last);
   /* 主调用发送条数必须已降到软上限内 */
   assert.ok(o.messages.length<=951,'发酵主调用消息数超软上限: '+o.messages.length+' roles='+o.messages.map(m=>m.role).slice(0,3).join(','));
   return {choices:[{message:{content:JSON.stringify({trace:'节奏与连续性',association:{title:'节奏的联想',body:'我注意到写作节奏与相处连续性的一个具体交点。',old_source_id:input.quotes[0].id}})}}]};
 };
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});
 h.clock.value=Date.now()+3600000;await h.tick();
 assert.equal(h.db.prepare('SELECT outcome FROM note_ferment_runs').get().outcome,'generated');
 assert.ok(summaryCalls.length>=1,'摘要整理被调用');
 /* 归档入 context_archives，scope 为 chat:s-1（与前台同表同作用域） */
 const arch=h.db.prepare("SELECT id,note_uid,scope FROM context_archives WHERE user='owner'").all();
 assert.ok(arch.length>=1,'归档已写入');
 assert.equal(arch[0].scope,'chat:s-1');
 /* 整理后回写 view：下一轮发酵不再重复整理同样的消息 */
 const vw=h.db.prepare("SELECT version,last_id,messages FROM context_views WHERE user='owner' AND session='s-1'").get();
 assert.ok(vw,'view 已回写');
 const lastId=h.db.prepare("SELECT max(id) m FROM messages WHERE user='owner' AND session='s-1'").get().m;
 assert.equal(vw.last_id,lastId,'last_id 推进到当前末尾');
 const stored=JSON.parse(vw.messages);
 assert.ok(stored.some(m=>m._context),'view 内含摘要块句柄（可回查、可再整理）');
 assert.ok(stored.length<=950,'view 消息数在软上限内: '+stored.length);
 h.mod.close();h.db.close();
});

test('发酵：摘要整理失败不静默丢弃，run 记 failed 且原始消息未动',async()=>{
 const h=harness();
 const put=h.db.prepare("INSERT INTO messages(user,session,role,text,meta,turn_id) VALUES('owner','s-1',?,?,?,?)");
 for(let i=0;i<500;i++){put.run('user','第'+i+'轮经历。',null,'t'+i);put.run('assistant','我的回应'+i+'。',JSON.stringify({kind:'chat',epoch:1}),'t'+i);}
 const before=h.db.prepare("SELECT COUNT(*) c FROM messages WHERE user='owner' AND session='s-1'").get().c;
 h.handlers.generate=async(u,o)=>{
   const last=o.messages.at(-1).content;
   if(o.messages.length===2&&/独立历史原文片段/.test(last))throw Object.assign(new Error('整理请求被拒'),{status:503});
   throw new Error('不应到达主调用（防线应先失败）');
 };
 await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});
 h.clock.value=Date.now()+3600000;await h.tick();
 const run=h.db.prepare('SELECT outcome FROM note_ferment_runs').get();
 assert.equal(run.outcome,'failed');
 /* 原始消息一条不少 */
 assert.equal(h.db.prepare("SELECT COUNT(*) c FROM messages WHERE user='owner' AND session='s-1'").get().c,before);
 /* 没有任何归档被写入（失败发生在 archive 之前，表甚至未建也成立） */
 const archTable=h.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='context_archives'").get();
 assert.equal(archTable?h.db.prepare("SELECT COUNT(*) c FROM context_archives WHERE user='owner'").get().c:0,0);
 h.mod.close();h.db.close();
});

test('发酵：前台输入活跃避让——检测输入暂停发酵，空闲60秒后恢复',async()=>{
  const h=harness();
  await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});
  // 离线时间已满足（31分钟），本应可以发酵
  h.clock.value+=31*60000;
  const t0=h.clock.value;

  // 1. 用户在前台输入（触发 /api/ferment/touch）
  const touchRes=await h.call('POST','/api/ferment/touch',{body:{action:'typing'}});
  assert.equal(touchRes.ok,true);
  assert.equal(touchRes.foreground_active,true);
  assert.equal(h.mod.isForegroundActive('owner',t0),true);

  // 2. 处于 60 秒冷却期内（如 10 秒后、59 秒后），调度避让暂停
  h.clock.value=t0+10*1000;
  await h.tick();
  assert.equal(h.handlers.generateCalls.length,0,'输入10秒后避让，不触发发酵');

  h.clock.value=t0+59*1000;
  await h.tick();
  assert.equal(h.handlers.generateCalls.length,0,'输入59秒后仍在冷却期，不触发发酵');

  // 3. 达到 60 秒空闲阈值后，避让解除，发酵恢复执行
  h.clock.value=t0+60*1000;
  assert.equal(h.mod.isForegroundActive('owner',h.clock.value),false);
  await h.tick();
  assert.equal(h.handlers.generateCalls.length,1,'空闲满60秒后恢复正常发酵');

  h.mod.close();h.db.close();
});

test('发酵：前台生成/发信中强制暂停，结束后空闲满60秒才恢复',async()=>{
  const h=harness();
  await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});
  h.clock.value+=31*60000;
  const t0=h.clock.value;

  // 1. 前台正在发信 / AI 生成回复中
  h.mod.setGenerating('owner',true);
  assert.equal(h.mod.isForegroundActive('owner',t0),true);

  // 哪怕时间跨越了60秒，只要生成未结束，依然强行避让
  h.clock.value=t0+70*1000;
  await h.tick();
  assert.equal(h.handlers.generateCalls.length,0,'生成进行中哪怕超过60秒也不允许发酵抢占');

  // 2. 生成结束，进入 60 秒静默冷却
  const tFinish=h.clock.value;
  h.mod.setGenerating('owner',false);

  h.clock.value=tFinish+30*1000;
  await h.tick();
  assert.equal(h.handlers.generateCalls.length,0,'生成结束后30秒仍在冷却，不触发发酵');

  // 3. 生成结束后满 60 秒空闲，恢复发酵
  h.clock.value=tFinish+60*1000;
  await h.tick();
  assert.equal(h.handlers.generateCalls.length,1,'生成结束且空闲60秒后恢复发酵');

  h.mod.close();h.db.close();
});

test('发酵：前台活跃避让期间不向会话投递联想事件',async()=>{
  const h=harness();
  await h.call('POST','/api/ferment',{body:{note_uid:'n-1',enabled:true,interval_hours:2,model:'m',web:false}});
  h.clock.value+=31*60000;

  // 插入一条待投递联想
  h.db.prepare("INSERT INTO note_ferment(id,user,note_uid,created_at,title,body,status,old_quote) VALUES('f-test','owner','n-1',?,'测试联想','内容','queued','原文')")
    .run(h.clock.value);

  // 用户刚在前台输入，避让生效
  h.mod.touch('owner',h.clock.value);
  await h.tick();

  const itemBefore=h.db.prepare("SELECT status FROM note_ferment WHERE id='f-test'").get();
  assert.equal(itemBefore.status,'queued','前台活跃时不投递联想');

  // 60秒空闲后投递
  h.clock.value+=60*1000;
  await h.tick();

  const itemAfter=h.db.prepare("SELECT status FROM note_ferment WHERE id='f-test'").get();
  assert.equal(itemAfter.status,'delivered','空闲60秒后联想成功投递');

  h.mod.close();h.db.close();
});
