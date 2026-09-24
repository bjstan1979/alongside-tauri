'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {fork}=require('node:child_process');
function installProtection({db,route,readBody,json,root,workerFile,now=Date.now,intervalMs=60000,startupMs=3000,timeoutMs=180000,forkWorker=fork,env=process.env}){
  const owner=crypto.createHash('sha256').update(fs.realpathSync(root)).digest('hex');
  const configPath=path.join(root,'.alongside-backup.json'),statePath=path.join(root,'.alongside-backup-state.json');
  const read=p=>{try{return JSON.parse(fs.readFileSync(p,'utf8'));}catch{return {};}};
  const write=(p,v)=>{const tmp=p+'.tmp';fs.writeFileSync(tmp,JSON.stringify(v),{mode:0o600});fs.renameSync(tmp,p);};
  let config=read(configPath),status=read(statePath),child=null,blockedNAS=null,timeout=null;
  const paths={localDir:path.resolve(env.ALONGSIDE_BACKUP_DIR||path.join(root,'.alongside-backups')),nasDir:env.ALONGSIDE_BACKUP_NAS_DIR||'',nasMount:env.ALONGSIDE_BACKUP_NAS_MOUNT||'',nasSource:env.ALONGSIDE_BACKUP_NAS_SOURCE||''};
  const configuration=crypto.createHash('sha256').update(JSON.stringify(paths)).digest('hex');
  if(status.configuration!==configuration)status={configuration}; // Do not show an old location's success as protection at a new location.
  const save=()=>{try{delete status.stateError;write(statePath,status);}catch{status.stateError='备份状态写入失败，请检查本机磁盘空间与目录权限';}};
  const fail=error=>{status.error=error;status.failures=(status.failures||0)+1;status.failedAt=now();save();};
  function run(manual=false){
    if(child)return false;
    status.lastAttempt=now();status.error='';let localDone=false;save();
    const nasDue=!blockedNAS&&!!paths.nasDir&&(manual||!status.nasCheckedAt||now()-status.nasCheckedAt>=86400000||!!status.nasError);
    const worker=child=forkWorker(workerFile||path.join(root,'alongside-backup-data.js'),[],{stdio:['ignore','ignore','ignore','ipc']});
    const deadline=timeout=setTimeout(()=>{
      if(child!==worker)return;
      if(localDone){
        status.nasError='NAS 备份超时，本机副本仍然可用';status.nasFailedAt=now();save();
        // A stalled network filesystem can delay even SIGKILL. Keep at most one
        // such NAS worker, while permitting future local backups to proceed.
        blockedNAS=worker;child=null;
      }else fail('本机备份超时，下次检查会重试');
      worker.kill('SIGKILL');
    },timeoutMs);timeout.unref();
    worker.on('message',msg=>{
      if(child!==worker)return;
      if(msg.kind==='local'){localDone=true;status.local=msg.record;status.records=msg.records;status.checkedAt=now();status.error='';status.failures=0;}
      if(msg.kind==='nas'){status.nas=msg.record;status.nasCheckedAt=now();status.nasError='';}
      if(msg.kind==='nasError'){status.nasError=msg.error;status.nasFailedAt=now();}
      if(msg.kind==='error')fail(msg.error);
      save();
    });
    worker.on('error',()=>{if(child===worker)fail('备份进程未能启动');});
    worker.on('exit',()=>{clearTimeout(deadline);if(blockedNAS===worker)blockedNAS=null;if(child!==worker)return;child=null;if(!localDone&&!status.error)fail('备份中断，下次检查会重试');});
    worker.send({...paths,owner,db:path.join(root,'alongside.db'),images:path.join(root,'images'),nasDue});
    return true;
  }
  const tick=()=>{
    if(!config.enabled||child)return;
    if(now()-(status.lastAttempt||0)<300000)return;
    if(!status.checkedAt||now()-status.checkedAt>=3600000||status.error||status.nasError||(paths.nasDir&&now()-(status.nasCheckedAt||0)>=86400000)){
      try{run();}catch(e){fail('备份未能启动：'+e.message);}
    }
  };
  const timer=setInterval(tick,intervalMs);timer.unref();const startup=setTimeout(tick,startupMs);startup.unref();
  const admin=ctx=>{if(ctx.USER!=='owner'){json(ctx.res,403,{error:'整库备份仅管理员可用'});return false;}return true;};
  route('GET','/api/backups',ctx=>{if(admin(ctx))json(ctx.res,200,{...status,enabled:!!config.enabled,running:!!child,localDir:paths.localDir,nasConfigured:!!paths.nasDir,nasDir:paths.nasDir});});
  route('POST','/api/backups/run',ctx=>{if(admin(ctx))json(ctx.res,202,{started:run(true),running:true});});
  route('POST','/api/backups/config',async ctx=>{
    if(!admin(ctx))return;const b=JSON.parse(await readBody(ctx.req,1024));
    if(typeof b.enabled!=='boolean')return json(ctx.res,400,{error:'enabled 必须是布尔值'});
    config={enabled:b.enabled};write(configPath,config);if(config.enabled)tick();json(ctx.res,200,config);
  });
  db.exec(`CREATE TABLE IF NOT EXISTS user_guides (user TEXT PRIMARY KEY, welcomed INTEGER NOT NULL DEFAULT 0, practice_uid TEXT, step INTEGER NOT NULL DEFAULT 0)`);
  route('GET','/api/guide',({USER,res})=>{
    const guide=db.prepare('SELECT welcomed,practice_uid,step FROM user_guides WHERE user=?').get(USER)||{welcomed:0,practice_uid:null,step:0};
    const hasNotes=!!db.prepare('SELECT 1 FROM notes WHERE user=? LIMIT 1').get(USER);
    json(res,200,{...guide,hasNotes,admin:USER==='owner'});
  });
  route('POST','/api/guide',async({USER,req,res})=>{
    const b=JSON.parse(await readBody(req,4096));
    const old=db.prepare('SELECT * FROM user_guides WHERE user=?').get(USER)||{welcomed:0,practice_uid:null,step:0};
    const uid=b.practice_uid===undefined?old.practice_uid:b.practice_uid;
    const step=b.step===undefined?old.step:b.step;
    if(uid!==null&&(typeof uid!=='string'||!db.prepare('SELECT 1 FROM notes WHERE user=? AND note_uid=?').get(USER,uid)))return json(res,400,{error:'练习笔记不存在或不属于你'});
    if(!Number.isInteger(step)||step<0||step>4)return json(res,400,{error:'无效的练习步骤'});
    db.prepare('INSERT INTO user_guides(user,welcomed,practice_uid,step) VALUES(?,?,?,?) ON CONFLICT(user) DO UPDATE SET welcomed=excluded.welcomed,practice_uid=excluded.practice_uid,step=excluded.step').run(USER,b.welcomed===true?1:old.welcomed,uid,step);
    json(res,200,{ok:true});
  });
  const cleanup=()=>{child?.kill('SIGKILL');blockedNAS?.kill('SIGKILL');};process.once('exit',cleanup);
  return {close(){clearInterval(timer);clearTimeout(startup);clearTimeout(timeout);cleanup();process.removeListener('exit',cleanup);}};
}
module.exports={installProtection};
