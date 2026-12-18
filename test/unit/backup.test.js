'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/unit/ 前的目录 */
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {SCHEMA_VERSION,snapshot,verify,prepare,mounted,prune,records,copyNAS}=require('../../alongside-backup-data.js');
const {installProtection}=require('../../alongside-protection.js');
test('a successful state write clears an old disk error in the persisted status immediately',async()=>{
  const f=fixture(),routes=new Map();let service;
  const paths={localDir:path.join(f.root,'.alongside-backups'),nasDir:'',nasMount:'',nasSource:''};
  const configuration=require('node:crypto').createHash('sha256').update(JSON.stringify(paths)).digest('hex');
  const statusFile=path.join(f.root,'.alongside-backup-state.json');
  fs.writeFileSync(statusFile,JSON.stringify({configuration,stateError:'previous disk failure'}));
  const worker=new (require('node:events').EventEmitter)();worker.send=()=>{};worker.kill=()=>{};
  try{
    service=installProtection({db:f.db,root:f.root,env:{},forkWorker:()=>worker,route:(m,p,h)=>routes.set(m+' '+p,h),readBody:async b=>JSON.stringify(b),json:()=>{}});
    await routes.get('POST /api/backups/run')({USER:'owner',res:{}});
    assert.equal(JSON.parse(fs.readFileSync(statusFile)).stateError,undefined);
  }finally{service?.close();f.close();}
});
function fixture(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-backup-test-'));
  const cfg={owner:'test-owner',localDir:path.join(root,'snapshots'),db:path.join(root,'alongside.db'),images:path.join(root,'images'),references:path.join(root,'references')};
  fs.mkdirSync(cfg.images);fs.writeFileSync(path.join(cfg.images,'drawing.png'),'image-data');
  fs.mkdirSync(cfg.references,{mode:0o700});fs.writeFileSync(path.join(cfg.references,'ref-11111111-1111-1111-1111-111111111111'),'reference-original',{mode:0o600});
  const db=new DatabaseSync(cfg.db);db.exec(`PRAGMA journal_mode=WAL;CREATE TABLE notes(user TEXT,note_uid TEXT,content TEXT);INSERT INTO notes VALUES('owner','n1','未进入旧主文件的正文');CREATE TABLE users(token TEXT PRIMARY KEY,name TEXT);INSERT INTO users VALUES('do-not-leak-secret','alice');CREATE TABLE planned_tasks(paused INTEGER,pause_reason TEXT,version INTEGER);INSERT INTO planned_tasks VALUES(0,'',1);CREATE TABLE task_runs(status TEXT,error TEXT);INSERT INTO task_runs VALUES('queued',''),('running',''),('completed','');`);
  return {root,cfg,db,close(){db.close();fs.rmSync(root,{recursive:true,force:true});}};
}
test('online WAL snapshot is complete, credential-free, verified and deduplicated; source is untouched',async()=>{
  const f=fixture();try{
    f.db.exec('CREATE TABLE model_configs(user TEXT PRIMARY KEY,config TEXT);CREATE TABLE user_preferences(user TEXT PRIMARY KEY,preferences TEXT);');
    f.db.prepare('INSERT INTO model_configs VALUES(?,?)').run('owner',JSON.stringify({model:'model-fixture',key:'main-secret-no-export',tavilyKey:'tavily-secret-no-export',anysearchKey:'anysearch-secret-no-export',compression:{key:'summary-secret-no-export',model:'summary-fixture'}}));
    f.db.exec("CREATE TABLE tool_vaults(user TEXT,salt TEXT,check_blob TEXT);CREATE TABLE tool_credentials(user TEXT,tool_id TEXT,binding TEXT,blob TEXT,verified_at INTEGER);INSERT INTO tool_vaults VALUES('owner','salt','encrypted-check');INSERT INTO tool_credentials VALUES('owner','tool','binding','encrypted-tool-secret',1);");
    f.db.prepare('INSERT INTO user_preferences VALUES(?,?)').run('owner',JSON.stringify({theme:'night',fontsize:18}));
    const r=await snapshot(f.cfg),dir=path.join(f.cfg.localDir,r.name),m=verify(dir);
    const copy=new DatabaseSync(path.join(dir,'alongside.db'),{readOnly:true});
    try{
      assert.deepEqual(JSON.parse(copy.prepare('SELECT config FROM model_configs').get().config),{model:'model-fixture',compression:{model:'summary-fixture'}});
      assert.equal(copy.prepare('SELECT count(*) n FROM tool_credentials').get().n,0);assert.equal(copy.prepare('SELECT count(*) n FROM tool_vaults').get().n,0);
      assert.deepEqual(JSON.parse(copy.prepare('SELECT preferences FROM user_preferences').get().preferences),{theme:'night',fontsize:18});
    }finally{copy.close();}
    for(const secret of ['main-secret-no-export','summary-secret-no-export'])assert.equal(fs.readFileSync(path.join(dir,'alongside.db')).includes(Buffer.from(secret)),false);
    assert.equal(JSON.parse(f.db.prepare('SELECT config FROM model_configs').get().config).key,'main-secret-no-export');

    assert.equal(m.counts.notes,1);assert.equal(m.files.length,3);
    assert.equal(fs.readFileSync(path.join(dir,'references','ref-11111111-1111-1111-1111-111111111111'),'utf8'),'reference-original');
    assert.equal(fs.readFileSync(path.join(dir,'alongside.db')).includes(Buffer.from('do-not-leak-secret')),false);
    assert.equal(f.db.prepare('SELECT token FROM users').get().token,'do-not-leak-secret');
    assert.equal(f.db.prepare('SELECT paused FROM planned_tasks').get().paused,0);
    const r2=await snapshot(f.cfg);assert.equal(r2.unchanged,true);assert.equal(r2.name,r.name);
    const manifestPath=path.join(dir,'manifest.json'),manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
    delete manifest.schemaVersion;fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n');
    const r3=await snapshot(f.cfg);assert.equal(r3.unchanged,false);assert.equal(verify(path.join(f.cfg.localDir,r3.name)).schemaVersion,0);
    f.db.exec("INSERT INTO notes VALUES('owner','n2','第二篇')");assert.notEqual((await snapshot(f.cfg)).name,r.name);
    assert.equal(fs.statSync(path.join(dir,'alongside.db')).mode&0o777,0o600);
    fs.writeFileSync(path.join(dir,'images','drawing.png'),'corrupted');assert.throws(()=>verify(dir),/校验/);
  }finally{f.close();}
});
test('recovery prepares a new isolated copy with paused tasks, preserves source, refuses overwrite and unsafe files',async()=>{
  const f=fixture();try{
    const r=await snapshot(f.cfg),src=path.join(f.cfg.localDir,r.name),dest=path.join(f.root,'rehearsal');
    assert.equal(prepare(src,dest).tasksPaused,true);verify(src);
    const db=new DatabaseSync(path.join(dest,'alongside.db'),{readOnly:true});try{
      assert.equal(db.prepare('SELECT paused FROM planned_tasks').get().paused,1);
      assert.deepEqual(db.prepare('SELECT status FROM task_runs').all().map(r=>r.status),['paused','paused','completed']);
      assert.equal(db.prepare('SELECT count(*) n FROM users').get().n,0);
    }finally{db.close();}
    assert.throws(()=>prepare(src,dest),/新目录/);
    fs.symlinkSync(f.cfg.db,path.join(f.cfg.images,'secret.db'));await assert.rejects(snapshot(f.cfg),/普通文件/);
    fs.unlinkSync(path.join(f.cfg.images,'secret.db'));fs.writeFileSync(path.join(src,'unexpected'),'x');assert.throws(()=>verify(src),/清单外/);
  }finally{f.close();}
});
test('NAS requires exact mount and source; failure never creates an unmounted destination or loses local backup',async()=>{
  const f=fixture();try{
    const cfg={...f.cfg,nasMount:path.join(f.root,'nas'),nasDir:path.join(f.root,'nas','copies'),nasSource:'//example/share'};
    assert.throws(()=>mounted(cfg,''),/未挂载/);assert.equal(fs.existsSync(cfg.nasDir),false);
    mounted(cfg,`42 1 0:50 / ${cfg.nasMount} rw - cifs //example/share rw`);
    assert.throws(()=>mounted(cfg,`42 1 0:50 / ${cfg.nasMount} rw - cifs //other/share rw`),/来源/);
    const r=await snapshot(cfg);assert.throws(()=>copyNAS(cfg,r),/未挂载/);verify(path.join(cfg.localDir,r.name));assert.equal(fs.existsSync(cfg.nasDir),false);
  }finally{f.close();}
});
test('a damaged latest copy never prevents creating a fresh verified backup of unchanged data',async()=>{
  const f=fixture();try{
    const first=await snapshot(f.cfg),dir=path.join(f.cfg.localDir,first.name);
    fs.writeFileSync(path.join(dir,'images','drawing.png'),'damaged');
    const next=await snapshot(f.cfg);assert.notEqual(next.name,first.name);verify(path.join(f.cfg.localDir,next.name));assert.ok(fs.existsSync(dir));
  }finally{f.close();}
});
test('retention touches only owned valid snapshots and keeps manual/partial/corrupt data; lock rejects concurrent work',async()=>{
  const f=fixture();try{
    const r=await snapshot(f.cfg),src=path.join(f.cfg.localDir,r.name);
    for(let i=0;i<26;i++){
      const dir=path.join(f.cfg.localDir,'snapshot-'+(1000+i)+'-abcdef');fs.cpSync(src,dir,{recursive:true});
      const p=path.join(dir,'manifest.json'),m=JSON.parse(fs.readFileSync(p));m.createdAt=1000+i;fs.writeFileSync(p,JSON.stringify(m));
    }
    fs.mkdirSync(path.join(f.cfg.localDir,'.partial-keep'));fs.writeFileSync(path.join(f.cfg.localDir,'manual.tar.gz'),'manual');
    const bad=path.join(f.cfg.localDir,'snapshot-999-abcdef');fs.mkdirSync(bad);fs.writeFileSync(path.join(bad,'manifest.json'),'broken');
    prune(f.cfg.localDir,f.cfg.owner);assert.equal(records(f.cfg.localDir,f.cfg.owner).length,24);
    assert.equal(fs.readFileSync(path.join(f.cfg.localDir,'manual.tar.gz'),'utf8'),'manual');assert.ok(fs.existsSync(bad));assert.ok(fs.existsSync(path.join(f.cfg.localDir,'.partial-keep')));
    const lock=path.join(f.cfg.localDir,'.backup.lock');fs.writeFileSync(lock,String(process.pid));await assert.rejects(snapshot(f.cfg),/正在运行/);fs.unlinkSync(lock);
  }finally{f.close();}
});
test('backup APIs are owner-only, guide is account-scoped and practice UID must be owned',async()=>{
  const f=fixture(),routes=new Map();let service;
  try{
    service=installProtection({db:f.db,root:f.root,env:{},route:(m,p,h)=>routes.set(m+' '+p,h),readBody:async b=>JSON.stringify(b),json:(r,status,data)=>{r.status=status;r.data=data;}});
    const api=async(m,p,b={},USER='owner')=>{const res={};await routes.get(m+' '+p)({req:b,res,USER});return res;};
    for(const [m,p] of [['GET','/api/backups'],['POST','/api/backups/run'],['POST','/api/backups/config']])assert.equal((await api(m,p,{},'alice')).status,403);
    assert.equal((await api('POST','/api/guide',{practice_uid:'n1'},'alice')).status,400);
    assert.equal((await api('POST','/api/guide',{welcomed:true,practice_uid:'n1',step:1})).status,200);
    assert.equal((await api('GET','/api/guide')).data.step,1);
    assert.equal((await api('GET','/api/guide',{},'alice')).data.welcomed,0);
    assert.equal((await api('POST','/api/guide',{step:99})).status,400);
    assert.equal((await api('GET','/api/backups')).data.enabled,false);
  }finally{service?.close();f.close();}
});
test('automatic checks are opt-in, hourly, deduplicated and catch up once after restart',async()=>{
  const f=fixture(),routes=new Map();let service,clock=Date.now();
  fs.copyFileSync(path.join(HERE,'../alongside-backup-data.js'),path.join(f.root,'alongside-backup-data.js'));
  const install=()=>service=installProtection({db:f.db,root:f.root,env:{},now:()=>clock,intervalMs:20,startupMs:10,route:(m,p,h)=>routes.set(m+' '+p,h),readBody:async b=>JSON.stringify(b),json:(r,status,data)=>Object.assign(r,{status,data})});
  const api=async(m,p,b={})=>{const res={};await routes.get(m+' '+p)({req:b,res,USER:'owner'});return res.data;};
  const wait=async fn=>{for(let i=0;i<200;i++){if(await fn())return;await new Promise(r=>setTimeout(r,20));}throw Error('worker timeout');};
  try{
    install();await new Promise(r=>setTimeout(r,50));assert.equal((await api('GET','/api/backups')).lastAttempt,undefined);
    await api('POST','/api/backups/config',{enabled:true});await wait(async()=>{const s=await api('GET','/api/backups');return s.local&&!s.running;});
    const first=await api('GET','/api/backups');clock+=3600001;
    await wait(async()=>{const s=await api('GET','/api/backups');return s.checkedAt===clock&&!s.running;});
    assert.equal((await api('GET','/api/backups')).local.name,first.local.name);
    service.close();clock+=5*86400000;install();await wait(async()=>{const s=await api('GET','/api/backups');return s.checkedAt===clock&&!s.running;});
    const recovered=await api('GET','/api/backups');assert.equal(recovered.records.length,1);assert.equal(recovered.enabled,true);
    await new Promise(r=>setTimeout(r,80));assert.equal((await api('GET','/api/backups')).lastAttempt,recovered.lastAttempt);
  }finally{service?.close();f.close();}
});
test('stuck NAS cannot stall later local jobs; obsolete worker events cannot overwrite current status',async()=>{
  const {EventEmitter}=require('node:events'),f=fixture(),routes=new Map(),workers=[];
  const forkWorker=()=>{const worker=new EventEmitter();worker.send=cfg=>{worker.config=cfg;};worker.kill=()=>{};workers.push(worker);return worker;};
  const service=installProtection({db:f.db,root:f.root,env:{ALONGSIDE_BACKUP_NAS_DIR:'/missing/nas'},timeoutMs:60,forkWorker,route:(m,p,h)=>routes.set(m+' '+p,h),readBody:async b=>JSON.stringify(b),json:(r,status,data)=>Object.assign(r,{status,data})});
  const api=async(m,p)=>{const res={};await routes.get(m+' '+p)({req:{},res,USER:'owner'});return res.data;};
  try{
    await api('POST','/api/backups/run');assert.equal(workers[0].config.nasDue,true);
    workers[0].emit('message',{kind:'local',record:{name:'first'},records:[]});
    await new Promise(r=>setTimeout(r,80));assert.equal((await api('GET','/api/backups')).running,false);assert.match((await api('GET','/api/backups')).nasError,/超时/);
    await api('POST','/api/backups/run');assert.equal(workers[1].config.nasDue,false);
    workers[0].emit('message',{kind:'error',error:'stale'});workers[0].emit('exit');assert.equal((await api('GET','/api/backups')).running,true);
    workers[1].emit('message',{kind:'local',record:{name:'second'},records:[]});workers[1].emit('exit');
    const status=await api('GET','/api/backups');assert.equal(status.local.name,'second');assert.equal(status.error,'');
  }finally{service.close();f.close();}
});

test('Windows NAS 挂载目录校验不区分盘符大小写', () => {
  /* z:\ 与 Z:\alongside-backup 属于同一盘符，不应报“NAS 目录必须在挂载盘符内” */
  assert.throws(
    () => mounted({ nasMount: 'z:\\', nasDir: 'Z:\\alongside-backup', nasSource: '\\\\nas\\share', platform: 'win32' }),
    err => !/必须在挂载盘符内/.test(err.message),
  );
});

test("备份在途期间切换 NAS 配置后，旧 worker 不得污染新配置的 NAS 成功状态", async () => {
  const { EventEmitter } = require("node:events");
  const { DatabaseSync } = require("node:sqlite");
  const { installProtection } = require("../../alongside-protection.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-prot-r3-"));
  const db = new DatabaseSync(":memory:");
  const routes = new Map(), workers = [];
  const prot = installProtection({
    db, route: (m, p, h) => routes.set(m + " " + p, h),
    readBody: async req => req.body || "",
    json: (res, status, data) => { res.status = status; res.data = data; },
    root: dir, now: () => 1700000000000, intervalMs: 600000, startupMs: 600000, env: {},
    forkWorker: () => { const w = Object.assign(new EventEmitter(), { sent: [], kill() {} }); w.send = m => w.sent.push(m); workers.push(w); return w; },
  });
  try {
    await routes.get("POST /api/backups/config")({ USER: "owner", req: { body: JSON.stringify({ enabled: true, nasDir: "/mnt/nas-old/bak", nasMount: "/mnt/nas-old", nasSource: "//nas/old" }) }, res: {} });
    await routes.get("POST /api/backups/run")({ USER: "owner", req: {}, res: {} });
    await routes.get("POST /api/backups/config")({ USER: "owner", req: { body: JSON.stringify({ enabled: true, nasDir: "/mnt/nas-new/bak", nasMount: "/mnt/nas-new", nasSource: "//nas/new" }) }, res: {} });
    workers[0].emit("message", { kind: "local", record: { name: "old" }, records: [] });
    workers[0].emit("message", { kind: "nas", record: { name: "old" } });
    workers[0].emit("exit", 0);
    const res = {};
    await routes.get("GET /api/backups")({ USER: "owner", req: {}, res });
    assert.equal(res.data.nas, undefined);
    assert.equal(res.data.nasCheckedAt, undefined);
  } finally {
    prot.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
