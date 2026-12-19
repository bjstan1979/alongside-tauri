'use strict';
const { ensureSchema } = require('./alongside-db-schema.js');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {fork}=require('node:child_process');
function installProtection({db,route,readBody,json,root,workerFile,now=Date.now,intervalMs=60000,startupMs=3000,timeoutMs=180000,forkWorker=fork,env=process.env}){
  const owner=crypto.createHash('sha256').update(fs.realpathSync(root)).digest('hex');
  const configPath=path.join(root,'.alongside-backup.json'),statePath=path.join(root,'.alongside-backup-state.json');
  const read=p=>{try{return JSON.parse(fs.readFileSync(p,'utf8'));}catch{return {};}};
  const write=(p,v)=>{const tmp=p+'.tmp';fs.writeFileSync(tmp,JSON.stringify(v),{mode:0o600});fs.renameSync(tmp,p);};
  let config=read(configPath),status=read(statePath),child=null,blockedNAS=null,timeout=null;
  /* NAS 路径：环境变量优先（服务器部署），其次管理界面写入的配置文件（桌面部署）。 */
  const paths=()=>({
    localDir:path.resolve(env.ALONGSIDE_BACKUP_DIR||path.join(root,'.alongside-backups')),
    nasDir:env.ALONGSIDE_BACKUP_NAS_DIR||config.nasDir||'',
    nasMount:env.ALONGSIDE_BACKUP_NAS_MOUNT||config.nasMount||'',
    nasSource:env.ALONGSIDE_BACKUP_NAS_SOURCE||config.nasSource||'',
    platform:process.platform,
  });
  const nasEnvLocked=!!(env.ALONGSIDE_BACKUP_NAS_DIR||env.ALONGSIDE_BACKUP_NAS_MOUNT||env.ALONGSIDE_BACKUP_NAS_SOURCE);
  /* 配置改动会改变生效路径：散列必须可重算（原实现安装期一次性，改 NAS 目录后旧位置的成功记录仍冒充新位置的保护） */
  const configurationHash=()=>crypto.createHash('sha256').update(JSON.stringify(paths())).digest('hex');
  let configuration=configurationHash();
  if(status.configuration!==configuration)status={configuration}; // Do not show an old location's success as protection at a new location.
  const save=()=>{try{delete status.stateError;write(statePath,status);}catch{status.stateError='备份状态写入失败，请检查本机磁盘空间与目录权限';}};
  const fail=error=>{status.error=error;status.failures=(status.failures||0)+1;status.failedAt=now();save();};
  function run(manual=false){
    if(child)return false;
    /* blockedNAS 自愈阀门：卡死在网络 I/O 的 worker 可能永远不触发 exit——超时后放行 NAS，避免永久禁用 */
    if(blockedNAS&&now()-(blockedNAS.blockedAt||0)>=600000)blockedNAS=null;
    status.lastAttempt=now();status.error='';let localDone=false;save();
    const nasConfigured=!!paths().nasDir;
    /* NAS 重试按 24h 节奏（nasFailedAt 起）；nasError 不再作为立即重试信号——
       否则 NAS 未配置/被拉黑时 nasError 永不清零，tick 每 5 分钟重做全量本地备份 */
    const nasDue=!blockedNAS&&nasConfigured&&(manual||!status.nasCheckedAt||now()-status.nasCheckedAt>=86400000||(status.nasError&&now()-(status.nasFailedAt||0)>=86400000));
    const runConfig=configuration;
    const worker=child=forkWorker(workerFile||path.join(root,'alongside-backup-data.js'),[],{stdio:['ignore','ignore','ignore','ipc']});
    const deadline=timeout=setTimeout(()=>{
      if(child!==worker)return;
      if(localDone){
        if(runConfig===configuration){status.nasError='NAS 备份超时，本机副本仍然可用';status.nasFailedAt=now();save();}
        // A stalled network filesystem can delay even SIGKILL. Keep at most one
        // such NAS worker, while permitting future local backups to proceed.
        blockedNAS=Object.assign(worker,{blockedAt:now()});child=null;
      }else fail('本机备份超时，下次检查会重试');
      worker.kill('SIGKILL');
    },timeoutMs);timeout.unref();
    worker.on('message',msg=>{
      if(child!==worker)return;
      if(msg.kind==='local'){localDone=true;if(runConfig===configuration){status.local=msg.record;status.records=msg.records;status.checkedAt=now();status.error='';status.failures=0;}}
      if(msg.kind==='nas'&&runConfig===configuration){status.nas=msg.record;status.nasCheckedAt=now();status.nasError='';}
      if(msg.kind==='nasError'&&runConfig===configuration){status.nasError=msg.error;status.nasFailedAt=now();}
      if(msg.kind==='error')fail(msg.error);
      save();
    });
    worker.on('error',()=>{if(child===worker){child=null;fail('备份进程未能启动');}});
    worker.on('exit',()=>{clearTimeout(deadline);if(blockedNAS===worker)blockedNAS=null;if(child!==worker)return;child=null;if(!localDone&&!status.error)fail('备份中断，下次检查会重试');});
    worker.send({...paths(),owner,db:path.join(root,'alongside.db'),images:path.join(root,'images'),references:path.join(root,'references'),nasDue});
    return true;
  }
  const tick=()=>{
    if(!config.enabled||child)return;
    if(now()-(status.lastAttempt||0)<300000)return;
    /* 本地与 NAS 解耦调度：本地按 1h/错误重试；NAS 按 24h（含失败后的 24h 重试）——
       nasError 不能再作为 tick 立即重发信号，否则 NAS 未配置时每 5 分钟重做全量本地备份 */
    const localDue=!status.checkedAt||now()-status.checkedAt>=3600000||!!status.error;
    const nasDueBySchedule=!!paths().nasDir&&(!status.nasCheckedAt||now()-status.nasCheckedAt>=86400000||(status.nasError&&now()-(status.nasFailedAt||0)>=86400000));
    if(localDue||nasDueBySchedule){
      try{run();}catch(e){fail('备份未能启动：'+e.message);}
    }
  };
  const timer=setInterval(tick,intervalMs);timer.unref();const startup=setTimeout(tick,startupMs);startup.unref();
  const admin=ctx=>{if(ctx.USER!=='owner'){json(ctx.res,403,{error:'整库备份仅管理员可用'});return false;}return true;};
  route('GET','/api/backups',ctx=>{if(admin(ctx)){const p=paths();json(ctx.res,200,{...status,enabled:!!config.enabled,running:!!child,localDir:p.localDir,nasConfigured:!!p.nasDir,nasDir:p.nasDir,nasMount:p.nasMount,nasSource:p.nasSource,nasEnvLocked});}});
  route('POST','/api/backups/run',ctx=>{if(admin(ctx))json(ctx.res,202,{started:run(true),running:true});});
  route('POST','/api/backups/config',async ctx=>{
    if(!admin(ctx))return;const b=JSON.parse(await readBody(ctx.req,2048));
    if(!b||typeof b!=='object'||Array.isArray(b))return json(ctx.res,400,{error:'请求体必须是 JSON 对象'});
    if(typeof b.enabled!=='boolean')return json(ctx.res,400,{error:'enabled 必须是布尔值'});
    const clean=v=>{if(v===undefined)return undefined;const s=String(v).trim().slice(0,240);return /[\x00-\x1f\x7f]/.test(s)?undefined:s;};
    const next={enabled:b.enabled};
    for(const k of ['nasDir','nasMount','nasSource']){const v=clean(b[k]);if(v!==undefined)next[k]=v;}
    config={...config,...next};write(configPath,config);
    /* 位置变化即重置状态：新 NAS 目录不能沿用旧目录的 nas/成功记录 */
    configuration=configurationHash();
    if(status.configuration!==configuration){status={configuration};save();}
    if(config.enabled)tick();
    const p=paths();json(ctx.res,200,{enabled:config.enabled,nasConfigured:!!p.nasDir,nasDir:p.nasDir,nasMount:p.nasMount,nasSource:p.nasSource,nasEnvLocked});
  });
  ensureSchema(db, ['protection']);
  route('GET','/api/guide',({USER,res})=>{
    const guide=db.prepare('SELECT welcomed,practice_uid,step FROM user_guides WHERE user=?').get(USER)||{welcomed:0,practice_uid:null,step:0};
    const hasNotes=!!db.prepare('SELECT 1 FROM notes WHERE user=? LIMIT 1').get(USER);
    json(res,200,{...guide,hasNotes,admin:USER==='owner'});
  });
  route('POST','/api/guide',async({USER,req,res})=>{
    const b=JSON.parse(await readBody(req,4096));
    if(!b||typeof b!=='object'||Array.isArray(b))return json(res,400,{error:'请求体必须是 JSON 对象'});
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
