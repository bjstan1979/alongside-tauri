'use strict';
// Local manifest launches + user/tool-scoped encrypted credentials. No provider HTTP client.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFile}=require('node:child_process'),{promisify}=require('node:util');
const exec=promisify(execFile),derive=promisify(crypto.scrypt);
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
const inside=(base,file)=>file.startsWith(base+path.sep);
function fileIn(base,relative){
 if(typeof relative!=='string'||!relative||relative.length>1000||path.isAbsolute(relative)||relative.includes(':')||relative.split(/[\\/]/).some(x=>!x||x==='..'||x==='.'))fail('工具入口必须是工具目录内的相对路径。');
 try{const dir=fs.realpathSync(base),file=fs.realpathSync(path.join(base,relative));if(!inside(dir,file)||!fs.statSync(file).isFile())fail('工具入口超出目录。');return file;}catch(e){if(e.status)throw e;fail('工具入口不存在，请放入完整工具及依赖。',409);}
}
function readManifest(file){
 let m;try{if(fs.statSync(file).size>20000)throw Error();m=JSON.parse(fs.readFileSync(file,'utf8'));}catch{fail('alongside-tool.json 格式无效。');}
 if(m.version!==1||!['native','node','python','wsl'].includes(m.runtime)||typeof m.name!=='string'||!m.name.trim()||m.name.length>100||typeof m.entry!=='string')fail('工具配置需要 version:1、name、runtime 和 entry。');
 const fixed=m.args||[];if(!Array.isArray(fixed)||fixed.length>32||fixed.some(x=>typeof x!=='string'||x.length>4000||x.includes('\0')))fail('固定参数必须是字符串数组。');
 const auth=m.auth||'none';if(!['none','zhihu','rdt'].includes(auth))fail('未知的认证适配器。');
 if(auth==='rdt'&&!['python','wsl'].includes(m.runtime))fail('rdt 认证需要 Python 运行时或 WSL Python。');
 if(m.interpreter!==undefined&&!['python3','node'].includes(m.interpreter))fail('WSL interpreter 仅支持 python3 或 node。');
 if(auth==='rdt'&&m.runtime==='wsl'&&m.interpreter!=='python3')fail('WSL rdt 请配置 interpreter: python3。');
 const entry=fileIn(path.dirname(file),m.entry);
 const manifest={version:1,name:m.name,description:String(m.description||'').slice(0,4000),runtime:m.runtime,entry:m.entry,args:fixed,auth,interpreter:m.interpreter||''};
 return {...manifest,file,entryPath:entry,dir:path.dirname(file),fingerprint:digest(JSON.stringify(manifest))};
}
function seal(key,value,aad){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);c.setAAD(Buffer.from(aad));const data=Buffer.concat([c.update(value,'utf8'),c.final()]);return JSON.stringify({iv:iv.toString('base64'),tag:c.getAuthTag().toString('base64'),data:data.toString('base64')});}
function unseal(key,blob,aad){const b=JSON.parse(blob),c=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(b.iv,'base64'));c.setAAD(Buffer.from(aad));c.setAuthTag(Buffer.from(b.tag,'base64'));return Buffer.concat([c.update(Buffer.from(b.data,'base64')),c.final()]).toString('utf8');}
function createManager({db,root,codeRoot,now=Date.now,platform=process.platform}){
 db.exec(`CREATE TABLE IF NOT EXISTS tool_vaults(user TEXT PRIMARY KEY,salt TEXT NOT NULL,check_blob TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS tool_credentials(user TEXT NOT NULL,tool_id TEXT NOT NULL,binding TEXT NOT NULL,blob TEXT NOT NULL,verified_at INTEGER NOT NULL,PRIMARY KEY(user,tool_id));`);
 const keys=new Map(),attempts=new Map(),busy=new Set(),epochs=new Map(),checks=new Set();let closed=false;
 const lock=user=>{epochs.set(user,(epochs.get(user)||0)+1);const k=keys.get(user);if(k)k.key.fill(0);keys.delete(user);};
 const timer=setInterval(()=>{for(const [u,k]of keys)if(k.expires<=now())lock(u);},30000);timer.unref();
 const keyFor=user=>{const k=keys.get(user);if(!k||k.expires<=now()){lock(user);fail('请先解锁工具凭据库。',423);}k.expires=now()+15*60000;return k.key;};
 const vaultStatus=user=>{const k=keys.get(user);if(k&&k.expires<=now())lock(user);return {initialized:!!db.prepare('SELECT 1 FROM tool_vaults WHERE user=?').get(user),unlocked:keys.has(user),idle_minutes:15};};
 async function unlock(user,password){
  if(typeof password!=='string'||password.length<12||password.length>1024)fail('主密码至少 12 个字符，最多 1024 个字符。');
  if(busy.has(user))fail('凭据库正在处理中。',409);
  const a=attempts.get(user);if(a&&a.until>now()&&a.count>=5)fail('尝试过于频繁，请一分钟后重试。',429);
  busy.add(user);const epoch=epochs.get(user)||0;let key;
  try{const row=db.prepare('SELECT * FROM tool_vaults WHERE user=?').get(user),salt=row?.salt||crypto.randomBytes(16).toString('base64');
   key=await derive(password,Buffer.from(salt,'base64'),32,{N:32768,r:8,p:1,maxmem:64*1024*1024});if(closed)fail('服务已关闭。',503);if((epochs.get(user)||0)!==epoch)fail('解锁已取消，请重试。',409);
   if(row){try{if(unseal(key,row.check_blob,'vault:'+user)!=='alongside-tools-v1')throw Error();}catch{const x=a&&a.until>now()?a:{count:0,until:now()+60000};x.count++;attempts.set(user,x);fail('主密码不正确，或凭据库已损坏。',401);}}
   else db.prepare('INSERT INTO tool_vaults VALUES(?,?,?)').run(user,salt,seal(key,'alongside-tools-v1','vault:'+user));
   lock(user);keys.set(user,{key,expires:now()+15*60000});key=null;attempts.delete(user);return vaultStatus(user);
  }finally{key?.fill(0);busy.delete(user);}
 }
 const binding=m=>digest(m.fingerprint+'\0'+m.auth);
 const credentialStatus=(user,id,m)=>{const r=db.prepare('SELECT binding,verified_at FROM tool_credentials WHERE user=? AND tool_id=?').get(user,id);return {auth:m.auth,saved:!!r,changed:!!r&&r.binding!==binding(m),verified_at:r?.verified_at||null,...vaultStatus(user)};};
 function read(user,id,m){const key=keyFor(user),r=db.prepare('SELECT * FROM tool_credentials WHERE user=? AND tool_id=?').get(user,id);if(!r)fail('请先配置并验证此工具的凭据。',409);if(r.binding!==binding(m))fail('工具启动配置已变化，请重新验证凭据。',409);try{return unseal(key,r.blob,user+'\0'+id+'\0'+r.binding);}catch{fail('凭据无法解密，请重新导入。',409);}}
 function normalize(m,value){
  if(typeof value!=='string'||!value.trim()||value.length>16000||value.includes('\0'))fail('请填写凭据，内容不可超过 16000 字符。');
  if(m.auth==='zhihu'){if(/[\r\n]/.test(value))fail('Secret 不应包含换行。');return value.trim();}
  if(m.auth==='rdt'){let parsed;try{parsed=JSON.parse(value);}catch{fail('请导入 rdt credential.json 或 Cookie JSON。');}
   let cookies=parsed?.cookies||parsed;if(Array.isArray(cookies))cookies=Object.fromEntries(cookies.filter(x=>x&&(!x.domain||/(^|\.)reddit\.com$/.test(x.domain))&&typeof x.name==='string'&&typeof x.value==='string').map(x=>[x.name,x.value]));
   if(!cookies||typeof cookies!=='object'||Array.isArray(cookies)||!cookies.reddit_session||Object.entries(cookies).some(([k,v])=>!k||typeof v!=='string'||/[\r\n]/.test(k+v)))fail('Cookie JSON 必须包含 reddit_session。');
   return JSON.stringify({cookies,source:'alongside-vault'});
  }fail('此工具没有声明认证方式。');
 }
 function cleanEnv(extra={}){const env={...process.env};for(const k of Object.keys(env))if(k.startsWith('ALONGSIDE_')||/TOKEN|SECRET|PASSWORD|API_KEY/i.test(k)||['NODE_OPTIONS','PYTHONPATH','PYTHONHOME','ELECTRON_RUN_AS_NODE'].includes(k))delete env[k];return {...env,...extra};}
 async function launch(m,args,{user,id,credential,distribution,convert}={}){
  if(m.auth!=='none'&&(args.some(x=>/^--(?:secret|api[_-]?key|password)(?:=|$)/i.test(x))||['login','logout','init'].includes(args[0])||args[0]==='auth'&&args[1]!=='status'))fail('请在命令工具界面管理凭据，不要把认证信息放进命令参数。');
  const env={},sensitive=[];if(m.auth!=='none'){
   const secret=credential===undefined?read(user,id,m):normalize(m,credential);sensitive.push(secret);
   if(m.auth==='zhihu')env.ZHIHU_ACCESS_SECRET=secret;
   else{env.ALONGSIDE_RDT_CREDENTIAL=secret;for(const v of Object.values(JSON.parse(secret).cookies))if(v)sensitive.push(v);}
  }
  const all=[...m.args,...args];let program,argv,entry=m.entryPath;
  const bootstrap=path.join(codeRoot,'search-tools','python-launch.py');
  if(m.runtime==='node'){program=process.execPath;argv=[entry,...all];env.ELECTRON_RUN_AS_NODE='1';}
  else if(m.runtime==='python'){
   const packaged=path.join(codeRoot,'search-tools/tvly-win32-x64/python.exe'),dev=path.join(codeRoot,'.search-runtime/win32-x64/python.exe');
   program=platform==='win32'?(fs.existsSync(packaged)?packaged:dev):process.env.ALONGSIDE_PYTHON_BIN||'/usr/bin/python3';
   if(!fs.existsSync(program))fail('缺少随包 Python 运行时，请重新安装完整程序。',409);
   argv=['-I','-B','-X','utf8',bootstrap,entry,...all];
  }else if(m.runtime==='wsl'){
   if(!convert||!distribution)fail('请配置可用的 WSL 发行版。',409);entry=await convert(entry);
   if(m.interpreter==='python3'){program='python3';argv=['-I','-B','-X','utf8',await convert(bootstrap),entry,...all];}
   else if(m.interpreter==='node'){program='node';argv=[entry,...all];}
   else{program=entry;argv=all;}
  }else{program=entry;argv=all;}
  return {program,args:argv,env,sensitive,cwd:m.dir};
 }
 async function verify(user,id,m,value,options={}){
  if(m.auth==='none')fail('此工具没有认证步骤。');
  if(busy.has(user+':'+id))fail('此工具正在验证。',409);
  // Copy the key; locking the vault or changing tool config during verification must prevent a write.
  const startKey=Buffer.from(keyFor(user));busy.add(user+':'+id);const controller=new AbortController();checks.add(controller);
  try{const secret=value===undefined?read(user,id,m):normalize(m,value),job=await launch(m,m.auth==='zhihu'?['auth','status','--verify']:['status','--json'],{...options,user,id,credential:secret});
   let program=job.program,args=job.args,env=cleanEnv(job.env);
   if(m.runtime==='wsl'){program='wsl.exe';args=['--distribution',options.distribution,'--exec','timeout','--signal=TERM','--kill-after=2s','45s',job.program,...job.args];env.WSLENV=[...Object.keys(job.env)].join(':');}
   let result;try{result=await exec(program,args,{env,cwd:m.dir,windowsHide:true,timeout:48000,maxBuffer:262144,signal:controller.signal});}catch(e){const detail=String(e.stderr||'')+' '+String(e.stdout||'');const why=e.killed?'验证超时':e.code==='ENOENT'||/ModuleNotFoundError|ImportError|cannot find|can.t open file/i.test(detail)?'工具或运行依赖缺失':/429|quota|rate.limit/i.test(detail)?'服务额度不足或请求过快':/401|403|invalid|unauthorized|AUTH_REQUIRED/i.test(detail)?'凭据无效或已过期':/timeout|connection|certificate|resolve|network/i.test(detail)?'无法连接认证服务':'验证未通过，请检查凭据、网络及工具依赖';fail(why+'；原凭据已保留。',422);}
   let data;try{data=JSON.parse(result.stdout);}catch{fail('工具未返回可识别的验证结果，未保存凭据。',422);}
   const okay=m.auth==='zhihu'?data.ok===true&&data.verification==='valid':data.authenticated===true&&!data.error;
   if(!okay)fail('认证未通过，原凭据已保留。',422);
   if(!keyFor(user).equals(startKey))fail('凭据库状态已变化，请重新验证。',409);
   if(readManifest(m.file).fingerprint!==m.fingerprint)fail('工具配置已变化，未保存凭据。',409);
   const bind=binding(m);db.prepare('INSERT INTO tool_credentials VALUES(?,?,?,?,?) ON CONFLICT(user,tool_id) DO UPDATE SET binding=excluded.binding,blob=excluded.blob,verified_at=excluded.verified_at').run(user,id,bind,seal(startKey,secret,user+'\0'+id+'\0'+bind),now());
   return credentialStatus(user,id,m);
  }finally{startKey.fill(0);checks.delete(controller);busy.delete(user+':'+id);}
 }
 function forget(user,id){if(busy.has(user+':'+id))fail('请等待当前验证结束再退出登录。',409);db.prepare('DELETE FROM tool_credentials WHERE user=? AND tool_id=?').run(user,id);}
 function reset(user){if([...busy].some(x=>x===user||x.startsWith(user+':')))fail('请等待当前凭据操作结束。',409);lock(user);db.exec('BEGIN IMMEDIATE');try{db.prepare('DELETE FROM tool_credentials WHERE user=?').run(user);db.prepare('DELETE FROM tool_vaults WHERE user=?').run(user);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}
 return {vaultStatus,unlock,lock,reset,credentialStatus,launch,verify,forget,readManifest,close(){closed=true;for(const controller of checks)controller.abort();clearInterval(timer);for(const u of keys.keys())lock(u);}};
}
module.exports={createManager,readManifest,fileIn};
