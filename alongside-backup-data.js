'use strict';
// Runs in a child process: slow disks and NAS outages must not block editing.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {DatabaseSync, backup} = require('node:sqlite');
const {execFileSync} = require('node:child_process');
const PLATFORM = process.platform;
const FORMAT = 'alongside-data-v1';
const SCHEMA_VERSION = 1;
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
function regular(file){ const s=fs.lstatSync(file); if(!s.isFile()||s.isSymbolicLink())throw Error('不是普通文件：'+path.basename(file)); return s; }
function directory(dir){
  // Reject symlinks in every existing component, including managed root parents.
  const abs=path.resolve(dir); let at=path.parse(abs).root;
  // A NAS copy is anchored to an open mount descriptor. If the mount vanishes,
  // relative writes still target that filesystem, never the bare mount folder.
  const anchored=/^\/proc\/self\/fd\/[0-9]+(?=\/|$)/.exec(abs);
  if(anchored){at=anchored[0]+'/';if(!fs.statSync(at).isDirectory())throw Error('NAS 挂载描述符失效');}
  for(const part of abs.slice(at.length).split(path.sep).filter(Boolean)){
    at=path.join(at,part);
    if(fs.existsSync(at)){if(!fs.lstatSync(at).isDirectory()||fs.lstatSync(at).isSymbolicLink())throw Error('备份路径含非目录或符号链接');}
    else fs.mkdirSync(at,{mode:0o700});
  }
  return abs;
}
function sync(file,dir=false){
  /* Windows：只读句柄的 fsync 一律 EPERM（FlushFileBuffers 需要写句柄），文件改用 'r+'；
     目录 openSync 在 Windows 直接 EPERM，跳过目录刷盘（快照完整性由文件 fsync+verify 保证）。 */
  try{
    const fd=fs.openSync(file,dir?'r':'r+');
    try{fs.fsyncSync(fd);}
    catch(e){if(PLATFORM==='win32'&&e.code==='EPERM')return;if(dir&&['EINVAL','ENOTSUP'].includes(e.code))return;throw e;}
    finally{fs.closeSync(fd);}
  }catch(e){
    if(dir&&['EPERM','EBADF','EISDIR','EINVAL','ENOTSUP'].includes(e.code))return;
    throw e;
  }
}
function writeJSON(file,value){fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});sync(file);}
function ownRoot(dir,owner){
  directory(dir); const marker=path.join(dir,'.alongside-backup-root.json');
  if(!fs.existsSync(marker)){
    if(fs.readdirSync(dir).length)throw Error('备份目录不是空目录，也没有并肩管理标记');
    writeJSON(marker,{format:FORMAT,owner});
  }
  regular(marker); const m=JSON.parse(fs.readFileSync(marker,'utf8'));
  if(m.format!==FORMAT||m.owner!==owner)throw Error('备份目录属于其他工作区');
}
function digest(file){
  regular(file);
  /* 分块读取：verify() 会把整个快照（含可达数 GB 的库）重新哈希，readFileSync 全量载入会撑爆子进程内存 */
  const h=crypto.createHash('sha256');const fd=fs.openSync(file,'r');
  try{const buf=Buffer.alloc(1024*1024);for(let n=0;(n=fs.readSync(fd,buf,0,buf.length,null))>0;)h.update(buf.subarray(0,n));}
  finally{fs.closeSync(fd);}
  return h.digest('hex');
}
function dbSchemaVersion(file){
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const value=Number(db.prepare('PRAGMA user_version').get().user_version);
    return Number.isSafeInteger(value)&&value>=0?value:0;
  }finally{db.close();}
}
function inspectDB(file){
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('数据库完整性校验失败');
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='notes'").get())throw Error('不是并肩笔记数据库');
    return Object.fromEntries(['notes','bookshelves','bookshelf_profiles','bookshelf_memories','bookshelf_session_owners','bookshelf_title_markers','note_pages','note_proposals','messages','note_revisions','reference_assets','note_references','companion_profiles','companion_memories','note_agreements','context_archives','context_views','planned_tasks','task_runs'].filter(t=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)).map(t=>[t,db.prepare('SELECT count(*) AS n FROM '+t).get().n]));
  }finally{db.close();}
}
function verify(dir){
  if(fs.lstatSync(dir).isSymbolicLink())throw Error('快照不能是符号链接');
  const file=path.join(dir,'manifest.json'); regular(file);
  const m=JSON.parse(fs.readFileSync(file,'utf8'));
  if(m.format!==FORMAT||typeof m.owner!=='string'||!Array.isArray(m.files)||!m.files.length||!Number.isFinite(m.createdAt))throw Error('无效的备份清单');
  if(m.schemaVersion!==undefined&&(!Number.isSafeInteger(m.schemaVersion)||m.schemaVersion<0))throw Error('备份清单的数据架构版本无效');
  if(m.schemaVersion!==undefined&&m.schemaVersion>SCHEMA_VERSION)
    throw Error('迁移包来自更新版本的并肩，请先升级本机应用后再导入');
  const seen=new Set();
  for(const f of m.files){
    if(!/^(alongside\.db|images\/[A-Za-z0-9][A-Za-z0-9._-]*|references\/ref-[a-f0-9-]{36})$/.test(f.path)||seen.has(f.path))throw Error('无效的备份文件路径');
    seen.add(f.path);
    for(const dirName of ['images','references']){
      if(f.path.startsWith(dirName+'/')&&fs.lstatSync(path.join(dir,dirName)).isSymbolicLink())throw Error((dirName==='images'?'图片':'资料原件')+'目录不能是符号链接');
    }
    const p=path.join(dir,f.path);
    if(regular(p).size!==f.size||digest(p)!==f.sha256)throw Error('备份校验不匹配：'+f.path);
  }
  if(!seen.has('alongside.db'))throw Error('缺少数据库');
  const actual=fs.readdirSync(dir).flatMap(n=>['images','references'].includes(n)?fs.readdirSync(path.join(dir,n)).map(i=>n+'/'+i):n==='manifest.json'?[]:[n]);
  if(actual.some(n=>!seen.has(n)))throw Error('快照包含清单外文件');
  if(hash(JSON.stringify(m.files))!==m.fingerprint)throw Error('备份清单指纹不一致');
  if(JSON.stringify(inspectDB(path.join(dir,'alongside.db')))!==JSON.stringify(m.counts))throw Error('数据库记录数不一致');
  return m;
}
function records(dir,owner){
  if(!fs.existsSync(dir))return [];
  ownRoot(dir,owner);
  return fs.readdirSync(dir).filter(n=>/^snapshot-\d+-[a-f0-9-]+$/.test(n)).flatMap(name=>{
    try{const folder=path.join(dir,name);if(fs.lstatSync(folder).isSymbolicLink())return [];regular(path.join(folder,'manifest.json'));const m=JSON.parse(fs.readFileSync(path.join(folder,'manifest.json'),'utf8'));return m.format===FORMAT&&m.owner===owner?[{name,createdAt:m.createdAt,fingerprint:m.fingerprint,counts:m.counts}]:[];}catch{return [];}
  }).sort((a,b)=>b.createdAt-a.createdAt);
}
function prune(dir,owner,nas=false){
  const list=records(dir,owner), keep=new Set(list.slice(0,nas?7:24).map(x=>x.name));
  if(nas){const weeks=new Set();for(const r of list){const w=Math.floor(r.createdAt/(7*86400000));if(!weeks.has(w)&&weeks.size<4){weeks.add(w);keep.add(r.name);}}}
  for(const r of list){if(keep.has(r.name))continue;const target=path.join(dir,r.name);try{const m=verify(target);if(m.owner===owner)fs.rmSync(target,{recursive:true});}catch{/* Unknown/corrupt artifacts are never automatically removed. */}}
}
function mounted(cfg, mountInfo){
  if(!cfg.nasDir||!cfg.nasMount||!cfg.nasSource)throw Error('NAS 未配置：需要目录、挂载点和来源');
  if(cfg.platform==='win32')return mountedWin(cfg);
  /* 惰性读取：/proc 只在 POSIX 分支需要，默认参数求值会让 Windows 直接 ENOENT */
  mountInfo=mountInfo||fs.readFileSync('/proc/self/mountinfo','utf8');
  const mount=path.resolve(cfg.nasMount), dest=path.resolve(cfg.nasDir);
  if(mount===path.parse(mount).root||!dest.startsWith(mount+path.sep))throw Error('NAS 目录必须在指定挂载点内');
  const unescape=s=>s.replace(/\\([0-7]{3})/g,(_,n)=>String.fromCharCode(parseInt(n,8)));
  const ok=mountInfo.split('\n').some(line=>{const [a,b]=line.split(' - ');if(!b)return false;const fields=a.split(' '),tail=b.split(' ');return unescape(fields[4])===mount&&unescape(tail[1])===cfg.nasSource;});
  if(!ok)throw Error('NAS 未挂载或来源不符；未写入备用目录');
}
/* Windows：挂载点=盘符根（如 Z:\），来源=UNC（\\server\share），用 `net use` 核对映射。
   没有等价于 /proc/self/fd 的挂载锚定，完整性由先 verify 后 rename 的快照流程保证。 */
function mountedWin(cfg){
  const w=path.win32, mount=w.resolve(cfg.nasMount), dest=w.resolve(cfg.nasDir);
  if(mount!==w.parse(mount).root)throw Error('Windows 的挂载点须为盘符根（如 Z:\\）');
  if(!dest.toLowerCase().startsWith(mount.toLowerCase()))throw Error('NAS 目录必须在挂载盘符内');
  let st;try{st=fs.statSync(mount);}catch{throw Error('NAS 未挂载：'+mount+'（请先映射网络驱动器）');}
  if(!st.isDirectory())throw Error('挂载点不是目录');
  let out='';try{out=String(execFileSync('net',['use',mount.slice(0,2)],{timeout:8000,stdio:['ignore','pipe','ignore']}));}
  catch(e){throw Error('NAS 未挂载或来源不符（'+(e.code||e.message||'未知')+'）；未写入备用目录');}
  const unc=/\\\\[^\s*]+/.exec(out);
  /* 折叠连续分隔符再比较：Windows 路径语义下多个连续反斜杠等价，避免书写风格差异误判 */
  const norm=s=>String(s).replace(/[\\/]+/g,'\\').replace(/[\\/]+$/,'').toLowerCase();
  if(!unc||norm(unc[0])!==norm(cfg.nasSource))throw Error('NAS 未挂载或来源不符；未写入备用目录');
  return st;
}
function copyFile(src,dest){regular(src);fs.copyFileSync(src,dest,fs.constants.COPYFILE_EXCL);fs.chmodSync(dest,0o600);sync(dest);}
function linkPrevious(prev,rel,src,dest,currentSha){
  const old=prev&&prev.files.get(rel);
  if(!old||old.size!==regular(src).size||old.sha256!==currentSha)return false;
  try{
    const from=path.join(prev.folder,rel);
    if(fs.lstatSync(from).isSymbolicLink()||fs.statSync(from).size!==old.size)return false;
    fs.linkSync(from,dest);
    if(digest(dest)!==currentSha){fs.unlinkSync(dest);return false;}
    return true;
  }catch{
    try{fs.unlinkSync(dest);}catch{}
    return false;
  }
}
function previousSnapshot(dir,owner){
  const record=records(dir,owner)[0];
  if(!record)return null;
  try{
    const folder=path.join(dir,record.name),manifest=JSON.parse(fs.readFileSync(path.join(folder,'manifest.json'),'utf8'));
    return {folder,createdAt:manifest.createdAt,files:new Map(manifest.files.map(f=>[f.path,f]))};
  }catch{return null;}
}
async function snapshot(cfg){
  ownRoot(cfg.localDir,cfg.owner);
  const lock=path.join(cfg.localDir,'.backup.lock');
  try{fs.writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600});}
  catch(e){
    if(e.code!=='EEXIST')throw e;
    regular(lock);const lockStat=fs.statSync(lock);const pid=Number(fs.readFileSync(lock,'utf8'));
    if(!Number.isInteger(pid)||pid<1)throw Error('备份锁无效，请管理员核对');
    let stale=false;try{process.kill(pid,0);}catch(err){stale=err.code==='ESRCH';}
    if(!stale)throw Error('另一个备份进程正在运行');
    const current=fs.statSync(lock);
    if(current.dev!==lockStat.dev||current.ino!==lockStat.ino)throw Error('另一个备份进程正在运行');
    fs.unlinkSync(lock);
    try{fs.writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600});}
    catch(e2){throw Error('另一个备份进程正在运行');}   // TOCTOU：两个进程同判陈旧时，接管窗口被抢则放弃本轮，绝不并发快照
  }
  const name='snapshot-'+Date.now()+'-'+crypto.randomUUID(), temp=path.join(cfg.localDir,'.partial-'+crypto.randomUUID());
  try{
    fs.mkdirSync(temp,{mode:0o700});
    const source=new DatabaseSync(cfg.db,{readOnly:true});
    try{await backup(source,path.join(temp,'alongside.db'));}finally{source.close();}
    const db=new DatabaseSync(path.join(temp,'alongside.db'));
    try{
      db.exec('PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON;');
      // Account names in content remain, access tokens do not. Reissue member
      // tokens after recovery. OAuth/TLS files are never collected; model keys are stripped.
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='users' AND type='table'").get())db.exec('DELETE FROM users;');
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='model_configs' AND type='table'").get()){
        /* 畸形 config 行不能让 json_remove 中断整个快照，也不能把密钥留在库里：先整行清空再剥键 */
        db.exec("UPDATE model_configs SET config='{}' WHERE config IS NOT NULL AND NOT json_valid(config);");
        db.exec("UPDATE model_configs SET config=json_remove(config,'$.key','$.compression.key','$.tavilyKey','$.anysearchKey') WHERE json_valid(config);");
      }
      for(const table of ['tool_credentials','tool_vaults'])if(db.prepare("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'").get(table))db.exec('DELETE FROM '+table);
      db.exec('VACUUM;');
    }finally{db.close();}
    fs.chmodSync(path.join(temp,'alongside.db'),0o600);
    const files=['alongside.db'],prevSnap=previousSnapshot(cfg.localDir,cfg.owner);
    const copyTree=(dirName,prefix,namePattern,errorMessage)=>{
      if(!fs.existsSync(cfg[dirName]))return;
      if(fs.lstatSync(cfg[dirName]).isSymbolicLink())throw Error(errorMessage);
      fs.mkdirSync(path.join(temp,prefix),{mode:0o700});
      for(const name of fs.readdirSync(cfg[dirName]).sort()){
        if(!namePattern.test(name))throw Error((dirName==='images'?'图片':'资料原件')+'目录包含不支持的文件名');
        const src=path.join(cfg[dirName],name),dest=path.join(temp,prefix,name),before=digest(src),rel=prefix+'/'+name;
        if(!linkPrevious(prevSnap,rel,src,dest,before)){
          copyFile(src,dest);if(digest(dest)!==before||digest(src)!==before)throw Error('文件在备份期间发生变化，请重试');
        }
        files.push(rel);
      }
    };
    copyTree('images','images',/^[A-Za-z0-9][A-Za-z0-9._-]*$/,'图片目录不能是符号链接');
    copyTree('references','references',/^ref-[a-f0-9-]{36}$/,'资料原件目录不能是符号链接');
    const entries=files.map(f=>({path:f,size:regular(path.join(temp,f)).size,sha256:digest(path.join(temp,f))}));
    const fingerprint=hash(JSON.stringify(entries)), prev=records(cfg.localDir,cfg.owner)[0];
    if(prev?.fingerprint===fingerprint){
      /* 首次 verify 的结果直接复用：原来同一快照 verify 两遍（整库重哈希 ×2），
         且第二遍在 try 外，损坏会中断本该走“另存新快照”的路径 */
      let prevM=null,valid=false;try{prevM=verify(path.join(cfg.localDir,prev.name));valid=true;}catch{/* Preserve damaged copy and create a fresh verified one. */}
      if(valid && prevM.schemaVersion<=SCHEMA_VERSION){
        fs.rmSync(temp,{recursive:true});return {...prev,unchanged:true};
      }
    }
    const manifest={format:FORMAT,schemaVersion:dbSchemaVersion(path.join(temp,'alongside.db')),owner:cfg.owner,createdAt:Date.now(),fingerprint,files:entries,counts:inspectDB(path.join(temp,'alongside.db')),credentials:'excluded; member access tokens must be reissued'};
    writeJSON(path.join(temp,'manifest.json'),manifest);verify(temp);for(const dirName of ['images','references'])if(fs.existsSync(path.join(temp,dirName)))sync(path.join(temp,dirName),true);sync(temp,true);
    fs.renameSync(temp,path.join(cfg.localDir,name));sync(cfg.localDir,true);prune(cfg.localDir,cfg.owner);
    return {name,createdAt:manifest.createdAt,fingerprint,counts:manifest.counts,unchanged:false};
  }catch(e){fs.rmSync(temp,{recursive:true,force:true});throw e;}
  finally{/* 只删自己持有的锁：接管竞争败方/锁已被他人替换时绝不能误删 */try{if(fs.readFileSync(lock,'utf8')===String(process.pid))fs.unlinkSync(lock);}catch{}}
}
function copyNAS(cfg,record){
  if(cfg.platform==='win32')return copyNASWin(cfg,record);
  mounted(cfg);
  const fd=fs.openSync(cfg.nasMount,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  try{
  mounted(cfg);
  if(fs.fstatSync(fd).dev!==fs.statSync(cfg.nasMount).dev)throw Error('NAS 挂载已变化');
  const nasDir=path.join('/proc/self/fd/'+fd,path.relative(cfg.nasMount,cfg.nasDir));ownRoot(nasDir,cfg.owner);
  const src=path.join(cfg.localDir,record.name),m=verify(src),dest=path.join(nasDir,record.name);
  if(fs.existsSync(dest)){verify(dest);return record;}
  const temp=path.join(nasDir,'.partial-'+crypto.randomUUID());fs.mkdirSync(temp,{mode:0o700});
  /* Partial data stays for diagnosis; never clean a now-unmounted NAS path.（原内层 try/catch 为纯重抛，已解包） */
  for(const f of m.files){const parent=path.dirname(path.join(temp,f.path));fs.mkdirSync(parent,{recursive:true,mode:0o700});copyFile(path.join(src,f.path),path.join(temp,f.path));}
  copyFile(path.join(src,'manifest.json'),path.join(temp,'manifest.json'));verify(temp);for(const dirName of ['images','references'])if(fs.existsSync(path.join(temp,dirName)))sync(path.join(temp,dirName),true);sync(temp,true);mounted(cfg);fs.renameSync(temp,dest);sync(nasDir,true);prune(nasDir,cfg.owner,true);return record;
  }finally{fs.closeSync(fd);}
}
function copyNASWin(cfg,record){
  mounted(cfg);
  ownRoot(cfg.nasDir,cfg.owner);
  const src=path.join(cfg.localDir,record.name),m=verify(src),dest=path.join(cfg.nasDir,record.name);
  if(fs.existsSync(dest)){verify(dest);return record;}
  const temp=path.join(cfg.nasDir,'.partial-'+crypto.randomUUID());fs.mkdirSync(temp,{mode:0o700});
  /* Partial data stays for diagnosis, mirroring the POSIX path.（原内层 try/catch 为纯重抛，已解包） */
  for(const f of m.files){const parent=path.dirname(path.join(temp,f.path));fs.mkdirSync(parent,{recursive:true,mode:0o700});copyFile(path.join(src,f.path),path.join(temp,f.path));}
  copyFile(path.join(src,'manifest.json'),path.join(temp,'manifest.json'));verify(temp);fs.renameSync(temp,dest);prune(cfg.nasDir,cfg.owner,true);return record;
}
function prepare(src,dest){
  const m=verify(src);const target=path.resolve(dest);
  if(fs.existsSync(target))throw Error('恢复目标必须是尚不存在的新目录');
  directory(path.dirname(target));fs.mkdirSync(target,{mode:0o700});
  for(const f of m.files){const parent=path.dirname(path.join(target,f.path));fs.mkdirSync(parent,{recursive:true,mode:0o700});copyFile(path.join(src,f.path),path.join(target,f.path));}
  const db=new DatabaseSync(path.join(target,'alongside.db'));
  try{
    const has=t=>db.prepare("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'").get(t);
    if(has('users'))db.exec('DELETE FROM users;');
    if(has('model_configs')){
      db.exec("UPDATE model_configs SET config='{}' WHERE config IS NOT NULL AND NOT json_valid(config);");
      db.exec("UPDATE model_configs SET config=json_remove(config,'$.key','$.compression.key','$.tavilyKey','$.anysearchKey') WHERE json_valid(config);");
    }
    for(const table of ['tool_credentials','tool_vaults'])if(has(table))db.exec('DELETE FROM '+table);
    if(has('planned_tasks'))db.exec("UPDATE planned_tasks SET paused=1, pause_reason='从备份恢复：请核对后手动恢复任务', version=version+1;");
    if(has('task_runs'))db.exec("UPDATE task_runs SET status='paused',error='从备份恢复：不会自动重放请求，请核对后手动继续' WHERE status IN ('queued','scheduled','running','retrying','awaiting_confirmation');");
    db.exec('VACUUM;');
  }finally{db.close();}
  const counts=inspectDB(path.join(target,'alongside.db'));
  fs.writeFileSync(path.join(target,'RECOVERY.txt'),'隔离恢复副本，未启动服务。所有计划任务已暂停，成员令牌需重新发放。先核对笔记和资料；不要直接覆盖运行中的数据库。详见 docs/data-protection.md。\n',{mode:0o600});
  return {directory:target,counts,tasksPaused:true};
}
module.exports={SCHEMA_VERSION,snapshot,verify,prepare,copyNAS,records,prune,mounted,hash};
if(require.main===module){
  process.once('message',async cfg=>{
    try{
      const local=await snapshot(cfg);process.send({kind:'local',record:local,records:records(cfg.localDir,cfg.owner)});
      if(cfg.nasDue){try{copyNAS(cfg,local);process.send({kind:'nas',record:local});}catch(e){process.send({kind:'nasError',error:e.message});}}
      process.disconnect();
    }catch(e){process.send({kind:'error',error:e.message});process.disconnect();}
  });
}
