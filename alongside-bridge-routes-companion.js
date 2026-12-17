'use strict';
// 由 alongside-bridge.js 拆分而来（2026-10-08，项目评估 P2-9 唯一遗留结构项）。
// 行为与拆分前逐行等价；归属调整说明见各模块头注释与主文件。
/* 收件箱、Sign in with ChatGPT 授权与补全代理、界面偏好、模型配置、笔记级陪伴身份。 */
const fs = require("fs");
const path = require("path");
const { tvlyCommand } = require('./alongside-skills.js');
const { ensureSchema } = require('./alongside-db-schema.js');
/* 纯函数收集槽：maskModelConfig / preserveStoredSecrets / validateModelConfig /
   validatePreferences 闭包在 db 附近但自身不碰 db，是「Key 绝不下发浏览器」这条安全
   契约的核心。挂在导出函数上供单测直接覆盖——本文件此前只能靠起真实桥接的 E2E 间接
   跑到（行覆盖率 28%），失败信息也远不如直接单测具体。 */
let pureHelpers = null;
/* 1.6.1 saved this provider as `antigravity`; accept it as a legacy alias. */
const isOAuth = config => config?.provider === 'openai-oauth' || config?.provider === 'antigravity';
module.exports = function installRoutesCompanion({ db, route, readBody, json, HttpError, log, antigravity, ProviderError, thinkingEfforts, tasks, ferment, ROOT, secrets }){
ensureSchema(db, ['companion']);
route('GET','/api/inbox',async({u,res,USER})=>{
  const status=u.searchParams.get('status')==='archived'?'archived':'new';
  const rows=db.prepare('SELECT id,text,source,status,created_at,archived_at FROM note_inbox WHERE user=? AND status=? ORDER BY id DESC LIMIT 50').all(USER,status);
  return json(res,200,{items:rows});
});
route('POST','/api/inbox',async({req,res,USER})=>{
  const b=JSON.parse(await readBody(req,16384)||'{}');
  const text=String(b.text||'').trim();
  if(!text) return json(res,400,{error:'内容不能为空'});
  if(text.length>2000) return json(res,400,{error:'单条最多 2000 字'});
  const source=['web','mobile','chat','api'].includes(b.source)?b.source:'web';
  const r=db.prepare("INSERT INTO note_inbox(user,text,source,status,created_at) VALUES(?,?,?,'new',?)").run(USER,text,source,Date.now());
  return json(res,200,{ok:true,id:Number(r.lastInsertRowid)});
});
route('POST','/api/inbox/archive',async({req,res,USER})=>{
  const b=JSON.parse(await readBody(req,4096)||'{}');
  const r=db.prepare("UPDATE note_inbox SET status='archived',archived_at=? WHERE id=? AND user=? AND status='new'").run(Date.now(),Number(b.id),USER);
  if(!r.changes) return json(res,404,{error:'条目不存在或已归档'});
  return json(res,200,{ok:true});
});
/* ChatGPT OAuth credentials never cross the authenticated bridge boundary.
   The legacy /api/antigravity/* paths are aliases so saved links and browser
   tests from 1.6.1 continue to work; canonical routes are /api/openai-oauth/*. */
const oauthRoutes=[
  ['GET','status',({USER})=>antigravity.status(USER)],
  ['POST','login',({USER})=>antigravity.start(USER)],
  ['POST','complete',async({USER,req})=>antigravity.finish(USER,JSON.parse(await readBody(req,16384)).callback)],
  ['POST','logout',({USER})=>antigravity.logout(USER)],
  ['GET','models',async({USER,u})=>{const models=await antigravity.models(USER,{force:u.searchParams.get('refresh')==='1'});return {models:models.map(m=>({id:m.id,name:m.name,thinking_efforts:thinkingEfforts(models,m),can_disable_thinking:m.can_disable_thinking!==false}))};}],
];
for(const [method,name,handler] of oauthRoutes)for(const prefix of ['/api/openai-oauth/','/api/antigravity/'])route(method,prefix+name,async ctx=>{
  ctx.res.setHeader('Cache-Control','no-store');
  try{return json(ctx.res,200,await handler(ctx));}
  catch(e){return json(ctx.res,e instanceof ProviderError||e instanceof HttpError?e.status:e instanceof SyntaxError?400:500,{error:e instanceof ProviderError||e instanceof HttpError?e.message:'OpenAI 授权操作未完成，请重试。'});}
});
const chatRoute=async({req,res,USER})=>{
  tasks.foreground(1);
  ferment?.setGenerating?.(USER, true);
  ferment?.touch?.(USER);
  const controller=new AbortController();
  const abort=()=>controller.abort(new Error('Client disconnected'));
  res.once('close',abort);
  try{
    const body=await readBody(req,24*1024*1024,{json:true});
    if(!body || typeof body!=='object')throw new ProviderError('无效的请求。',400);
    const onChunk=body.stream?async chunk=>{
      if(controller.signal.aborted)throw controller.signal.reason;
      if(!res.headersSent)res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no'});
      if(!res.write('data: '+JSON.stringify(chunk)+'\n\n'))await new Promise((resolve,reject)=>{
        const cleanup=()=>{res.off('drain',done);controller.signal.removeEventListener('abort',stopped);};
        const done=()=>{cleanup();resolve();};const stopped=()=>{cleanup();reject(controller.signal.reason);};
        res.once('drain',done);controller.signal.addEventListener('abort',stopped,{once:true});
      });
    }:null;
    const result=await antigravity.generate(USER,body,{signal:controller.signal,onChunk});
    if(body.stream){res.write('data: [DONE]\n\n');res.end();}
    else json(res,200,result);
  }catch(e){
    if(controller.signal.aborted)return;
    // Let the central request handler retain 400/408/413 and close aborted
    // uploads; these are client-body errors, not upstream provider failures.
    if(e instanceof HttpError||e instanceof SyntaxError)throw e;
    const error=e instanceof ProviderError?e.message:'OpenAI 模型请求失败，请重试。';
    const status=e instanceof ProviderError?e.status:502;
    const payload={error,code:e.code,status,retrySafe:e.retrySafe===true||status===429};
    if(res.headersSent)res.end('data: '+JSON.stringify(payload)+'\n\n');
    else json(res,status,payload);
  }finally{res.off('close',abort);tasks.foreground(-1);ferment?.setGenerating?.(USER, false);ferment?.touch?.(USER);}
};
for(const path of ['/api/openai-oauth/chat/completions','/api/antigravity/chat/completions'])route('POST',path,chatRoute);

/* ---- 笔记级陪伴身份：称呼与人格随笔记独立保存，显式保存、版本冲突保护 ---- */
function preferencesResponse(USER){
  const row=db.prepare('SELECT preferences FROM user_preferences WHERE user=?').get(USER);
  return {preferences:row?JSON.parse(row.preferences):{},exists:!!row,legacy_allowed:USER==='owner'};
}
function validatePreferences(patch){
  if(!patch||typeof patch!=='object'||Array.isArray(patch))throw new HttpError(400,'patch 必须是对象');
  for(const [key,value]of Object.entries(patch)){
    let valid=false;
    if(key==='theme')valid=['auto','paper','stone','sepia','bamboo','night'].includes(value);
    if(key==='epubMode')valid=['original','text'].includes(value);
    if(['focus','review','materialsOpen','pageTail'].includes(key))valid=typeof value==='boolean';
    if(key==='fontsize')valid=Number.isFinite(value)&&value>=13&&value<=26;
    if(key==='materialsWidth')valid=Number.isFinite(value)&&value>=260&&value<=960;
    if(key==='locale')valid=['zh-CN','en-US'].includes(value);   /* 界面语言；新增语言时同步 i18n.js LOCALES */
    if(key==='bubblePos')valid=value&&typeof value==='object'&&!Array.isArray(value)&&Object.entries(value).every(([k,v])=>k==='collapsed'?typeof v==='boolean':['x','y','w','h'].includes(k)&&(v===null||Number.isFinite(v)&&Math.abs(v)<=100000));
    if(key==='bubbleDock')valid=typeof value==='boolean';   /* 页脚长条形态（Riso 三区第三摆） */
    if(key==='voiceReadout')valid=typeof value==='boolean'; /* AI 回复语音播报开关（src/host/readout.js） */
    /* 资料阅读器体验偏好（src/host/references.js bindReferences）：字号档 0-4、纸色三态、沉浸大窗 */
    if(key==='readerFont')valid=Number.isInteger(value)&&value>=0&&value<=4;
    if(key==='readerWide')valid=typeof value==='boolean';
    if(!valid)throw new HttpError(400,'界面偏好字段无效');
  }
  return patch;
}
route('GET','/api/preferences',({res,USER})=>json(res,200,preferencesResponse(USER)));
route('POST','/api/preferences',async({req,res,USER})=>{
  const body=JSON.parse(await readBody(req,8192)||'{}'),patch=validatePreferences(body.patch);
  const current=preferencesResponse(USER);
  // No awaits between the read and write; initial migration never overwrites existing data.
  if(!body.initialize||!current.exists){
    db.prepare('INSERT INTO user_preferences(user,preferences) VALUES(?,?) ON CONFLICT(user) DO UPDATE SET preferences=excluded.preferences')
      .run(USER,JSON.stringify({...current.preferences,...patch}));
  }
  return json(res,200,preferencesResponse(USER));
});

// Model credentials are private account data. Opening is server-internal only;
// browser responses expose presence flags and empty strings, never the secret.
function readModelConfig(USER){
  const row=db.prepare('SELECT config,version FROM model_configs WHERE user=?').get(USER);
  const config=row?JSON.parse(row.config):{};
  return {config:secrets?secrets.openConfig(config):config,version:row?.version||0};
}
function maskModelConfig(config){
  const out={...config};
  for(const field of ['key','tavilyKey','anysearchKey']){
    out[field]='';
    out[field+'_set']=typeof config?.[field]==='string'&&config[field].length>0;
  }
  if(config?.compression&&typeof config.compression==='object'&&!Array.isArray(config.compression)){
    const c=config.compression;
    out.compression={...c,key:'',key_set:typeof c.key==='string'&&c.key.length>0};
  }
  return out;
}
function modelConfigResponse(USER){
  const {config,version}=readModelConfig(USER);
  return {config:maskModelConfig(config),version,legacy_allowed:USER==='owner'};
}
/* Empty/omitted secret fields mean "keep the stored value"; null explicitly clears.
   This lets the masked settings form save model/search changes without ever
   receiving the plaintext key back. */
function preserveStoredSecrets(input,existing){
  if(!input||typeof input!=='object'||Array.isArray(input))return input;
  const out={...input};
  for(const field of ['key','tavilyKey','anysearchKey']){
    if(out[field]===undefined||out[field]===''){
      if(existing?.[field])out[field]=existing[field];
      else delete out[field];
    }else if(out[field]===null)delete out[field];
  }
  if(input.compression!==undefined){
    if(input.compression&&typeof input.compression==='object'&&!Array.isArray(input.compression)){
      const c={...input.compression},old=existing?.compression;
      for(const field of ['key']){
        if(c[field]===undefined||c[field]===''){
          if(old?.[field])c[field]=old[field];
          else delete c[field];
        }else if(c[field]===null)delete c[field];
      }
      out.compression=c;
    }
  }else if(existing?.compression){
    out.compression=existing.compression;
  }
  return out;
}
function validateModelConfig(input){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new HttpError(400,'config 必须是对象');
  const out={};
  for(const key of ['provider','base','key','model','openaiModel','antigravityModel','openaiOauthModel','reasoning_effort','tavilyKey','anysearchKey']){
    if(input[key]===undefined)continue;
    if(typeof input[key]!=='string'||input[key].length>8192)throw new HttpError(400,'模型配置字段无效');
    out[key]=input[key];
  }
  /* 数值覆盖项：响应头超时（毫秒，慢供应商可调大）、max_tokens、上下文窗口（token 数，
     默认按 1M 预算；小窗口模型必须调小否则会被供应商拒，大窗口可按真实值调大延后压缩）。
     compactAtRatio：压缩触发压力线（估算 token 达预算的百分比，0.5-0.95，默认 0.9——
     本地小窗口模型建议 0.7-0.8，更早压缩避免撞窗口）；compactBudget：单次压缩最多抽取
     的估算 token（20000-500000，默认 100000，控制摘要模型单次工作量）。
     此前白名单只收字符串，数值项随 legacy 导入/保存时被静默丢弃，页面端永远拿不到。 */
  for(const key of ['timeoutMs','max_tokens','contextWindow','compactAtRatio','compactBudget']){
    if(input[key]===undefined)continue;
    const n=Number(input[key]);
    const lo=key==='timeoutMs'?1000:key==='contextWindow'?32000:key==='compactAtRatio'?0.5:key==='compactBudget'?20000:1;
    const hi=key==='timeoutMs'?3600000:key==='contextWindow'?10000000:key==='compactAtRatio'?0.95:key==='compactBudget'?500000:1000000;
    if(!Number.isFinite(n)||n<lo||n>hi)throw new HttpError(400,'模型配置字段无效');
    out[key]=n;
  }
  if(out.provider!==undefined&&!['openai','antigravity','openai-oauth'].includes(out.provider))throw new HttpError(400,'模型接入方式无效');
  /* 'none' 只对压缩模型有意义：摘要是纯整理任务，关闭思考能避免 reasoning
     吃掉同一个输出额度。主模型不接受它（保持默认/低/中/高）。 */
  if(out.reasoning_effort!==undefined&&!['','none','low','medium','high'].includes(out.reasoning_effort))throw new HttpError(400,'思考等级无效');
  if(input.compression!==undefined){
    const c=input.compression;
    if(!c||typeof c!=='object'||Array.isArray(c)||typeof c.enabled!=='boolean')throw new HttpError(400,'压缩模型配置无效');
    out.compression={...validateModelConfig({...c,compression:undefined}),enabled:c.enabled};
  }
  return out;
}
route('GET','/api/model-config',({res,USER})=>json(res,200,modelConfigResponse(USER)));
route('GET','/api/environment',({res,USER})=>{
  const c=readModelConfig(USER).config,ag=antigravity.status(USER);
  const oauth=isOAuth(c),authorized=ag.connected&&!ag.needsLogin;
  const assets=['alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','vendor/pdfjs/pdf.min.mjs','vendor/pdfjs/pdf.worker.min.mjs','vendor','bn-assets'];
  const missing=assets.filter(f=>!fs.existsSync(path.join(ROOT,f)));
  return json(res,200,{features:[
    {name:'编辑、文档与导出',status:missing.length?'缺少程序资源：'+missing.join('、'):'所需资源已内置，无需安装 Node、Python 或 Office'},
    {name:'聊天模型',status:oauth?(authorized?'ChatGPT 已授权，需联网':'需要完成 Sign in with ChatGPT 授权'):(c.base&&c.key&&c.model?'已配置，需联网':'尚未配置')},
    {name:'Tavily 搜索与提取',status:fs.existsSync(tvlyCommand().program)?'本地 CLI 已就绪；'+(c.tavilyKey?'已配置当前用户 Key':'未配置当前用户 Key'):'本地 CLI 缺失，请重新安装完整程序'},
    {name:'AnySearch',status:fs.existsSync(path.join(ROOT,'search-tools/anysearch/scripts/anysearch_cli.js'))?'内置技能已就绪；'+(c.anysearchKey?'已配置当前用户 Key':'未配置 Key，可使用服务方匿名额度'):'内置技能资源缺失'},
    {name:'生图',status:authorized?'ChatGPT 已授权；image_generation 模型权限和额度由服务方决定':'需要 Sign in with ChatGPT 授权，不依赖本机 CLI'},
    {name:'后台任务与发酵',status:oauth?(authorized?'使用 ChatGPT 聊天模型（已授权）':'使用 ChatGPT 聊天模型；需完成授权'):(c.base&&c.key&&c.model?'使用兼容接口模型 '+c.model:'尚未配置兼容接口模型')},
    {name:'技能与命令工具',status:'AnySearch 已内置，在技能库启用即可；其他扩展所需程序须在当前设备另行配置。'},
    {name:'备份到外部目录',status:'需要当前设备可写的目标目录；旧机器的盘符或 NAS 路径需重新检查'}
  ]});
});
route('POST','/api/model-config',async({req,res,USER})=>{
  const body=JSON.parse(await readBody(req,65536)||'{}');
  if(!Number.isSafeInteger(body.expected_version)||body.expected_version<0)return json(res,400,{error:'expected_version required'});
  const existing=readModelConfig(USER).config;
  const merged=preserveStoredSecrets(body.config,existing);
  const validated=validateModelConfig(merged);
  const config=JSON.stringify(secrets?secrets.sealConfig(validated):validated);
  const result=body.expected_version===0
    ?db.prepare('INSERT OR IGNORE INTO model_configs(user,config) VALUES(?,?)').run(USER,config)
    :db.prepare("UPDATE model_configs SET config=?,version=version+1,updated_at=datetime('now') WHERE user=? AND version=?").run(config,USER,body.expected_version);
  if(!result.changes)return json(res,409,{error:'模型配置已更新，请重新读取'});
  return json(res,200,modelConfigResponse(USER));
});

route("GET", "/api/companion-profile", async ({ res, USER, u }) => {
  const uid = u.searchParams.get("note_uid") || "";
  if(!/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(uid)) return json(res, 400, { error:"note_uid required" });
  const note = db.prepare("SELECT bookshelf_uid FROM notes WHERE user=? AND note_uid=?").get(USER, uid);
  if(!note) return json(res, 404, { error:"笔记不存在" });
  const row = db.prepare('SELECT name, persona, version FROM bookshelf_profiles WHERE user=? AND bookshelf_uid=?').get(USER, note.bookshelf_uid);
  return json(res, 200, {bookshelf_uid:note.bookshelf_uid,...(row || {name:'',persona:'',version:0}), legacy_allowed:USER === 'owner'});
});
route("POST", "/api/companion-profile", async ({ req, res, USER }) => {
  const b = JSON.parse(await readBody(req,32768));
  if(!b || typeof b.name !== 'string' || typeof b.persona !== 'string' || !Number.isSafeInteger(b.expected_version) || b.expected_version < 0)
    return json(res,400,{error:'name, persona and expected_version required'});
  const uid=String(b.note_uid||'');
  if(!/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(uid)) return json(res,400,{error:'invalid note_uid'});
  const note = db.prepare("SELECT bookshelf_uid FROM notes WHERE user=? AND note_uid=?").get(USER, uid);
  if(!note) return json(res, 404, { error:"笔记尚未存档，请先保存笔记再设置陪伴身份" });
  const name=b.name.trim(), persona=b.persona.trim();
  if([...name].length>32 || /[\x00-\x1f\x7f\u2028\u2029]/.test(name) || persona.length>6000)
    return json(res,400,{error:'名字须为单行且不超过32字，人格不超过6000字'});
  // Synchronous check/write cannot interleave within this bridge process.
  const row=db.prepare('SELECT name, persona, version FROM bookshelf_profiles WHERE user=? AND bookshelf_uid=?').get(USER,note.bookshelf_uid);
  if((row?.version || 0)!==b.expected_version) return json(res,409,{error:'其它页面已更新陪伴设置，请重新读取后核对',profile:row});
  const version=(row?.version || 0)+1;
  db.prepare('INSERT INTO bookshelf_profiles(user,bookshelf_uid,name,persona,version) VALUES (?,?,?,?,?) ON CONFLICT(user,bookshelf_uid) DO UPDATE SET name=excluded.name,persona=excluded.persona,version=excluded.version').run(USER,note.bookshelf_uid,name,persona,version);
  return json(res,200,{bookshelf_uid:note.bookshelf_uid,name,persona,version,legacy_allowed:USER === 'owner'});
});

/* ---- 角色身份属于书架；接口仍以当前 note_uid 定位，避免越权猜测 bookshelf_uid ---- */
pureHelpers = { maskModelConfig, preserveStoredSecrets, validateModelConfig, validatePreferences };
};

/* 单测入口：用最小桩跑一次安装，取回闭包内的纯函数。
   不把 db 依赖搬到模块作用域，也不必为测掩码逻辑起真实桥接。 */
module.exports.testPure = () => {
  const noop = () => {};
  const stubDb = {
    prepare: () => ({ get: () => undefined, all: () => [], run: () => ({ changes: 0 }) }),
    exec: noop,
  };
  try {
    module.exports({
      db: stubDb, route: noop, readBody: async () => "", json: noop,
      HttpError: class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } },
      log: noop, antigravity: { status: () => ({}) },
      ProviderError: class ProviderError extends Error {}, thinkingEfforts: () => [],
      tasks: { foreground: noop }, ferment: null, ROOT: __dirname, secrets: null,
    });
  } catch { /* 桩不完整时忽略安装副作用；纯函数槽在安装体内已填充 */ }
  if (!pureHelpers) throw new Error("pure helpers were not collected; the installer threw before reaching them");
  return pureHelpers;
};
