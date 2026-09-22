'use strict';
// Protocol adapted from pi-antigravity (MIT, Rahul Arya). See docs/antigravity.md.
// No Pi runtime/auth-store dependency; each Alongside user authorizes separately.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const REDIRECT = 'http://localhost:51121/oauth-callback';
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const ENDPOINTS = ['https://daily-cloudcode-pa.googleapis.com','https://daily-cloudcode-pa.sandbox.googleapis.com','https://cloudcode-pa.googleapis.com'];
const SCOPES = ['aicode','cloud-platform','userinfo.email','userinfo.profile','cclog','experimentsandconfigs'].map(x=>'https://www.googleapis.com/auth/'+x);
// Public installed-app client, not an account credential. Keep private client overrides server-side.
const CLIENT_ID = Buffer.from('MTA3MTAwNjA2MDU5MS10bWhzc2luMmgyMWxjcmUyMzV2dG9sb2poNGc0MDNlcC5hcHBzLmdvb2dsZXVzZXJjb250ZW50LmNvbQ==','base64').toString();
const CLIENT_SECRET = Buffer.from('R09DU1BYLUs1OEZXUjQ4NkxkTEoxbUxCOHNYQzR6NnFEQWY=','base64').toString();
class ProviderError extends Error {
  constructor(message, status=502){ super(message); this.status=status; }
}
const errorFor = status => new ProviderError(status===401 ? 'Google 登录已失效，请重新授权。' : status===403 ? 'Google 账号没有此服务或模型的访问权限。' : status===429 ? 'Google 模型额度不足或请求过快，请稍后再试。' : 'Google 模型服务暂时不可用（HTTP '+status+'）。', status===429?429:502);
const headers = token => ({Authorization:'Bearer '+token,'Content-Type':'application/json','User-Agent':'antigravity/cli/1.1.23 (aidev_client; os_type=linux; arch=amd64; cl=974125021; auth_method=consumer)'});
const record = x => x && typeof x==='object' && !Array.isArray(x);
function projectId(data){
  if(!record(data)) return null;
  for(const key of ['antigravityProjectId','projectId','backendProjectId','userDefinedCloudaicompanionProject','cloudaicompanionProject','id']){
    const v=data[key]; if(typeof v==='string' && v) return v;
    if(record(v) && typeof v.id==='string') return v.id;
  }
  for(const key of ['projects','cloudaicompanionProjects']) if(Array.isArray(data[key])) for(const item of data[key]){const id=projectId(item);if(id)return id;}
  return null;
}
function catalog(data){
  if(!record(data?.models)) return [];
  return Object.entries(data.models).filter(([id,v])=>record(v) && /^gemini-[a-z0-9.-]+$/i.test(id) && !/image|embedding|tts|tab|chat/i.test(id)).map(([id,v])=>({
    id, name:String(v.displayName || v.name || id).slice(0,160), modelEnum:typeof v.model==='string'?v.model:null,
    maxTokens:Number(v.maxOutputTokens)||65536,
  }));
}
function text(content){
  if(typeof content==='string') return content;
  if(content==null) return '';
  if(Array.isArray(content) && content.every(p=>p.type==='text' && typeof p.text==='string')) return content.map(p=>p.text).join('\n');
  throw new ProviderError('Antigravity 当前接入只支持文字消息。',400);
}
function buildRequest(body, project, model){
  if(!Array.isArray(body.messages) || !body.messages.length || body.messages.length>1000) throw new ProviderError('无效的模型消息。',400);
  const system=[],contents=[],calls=new Map();
  const append=(role,parts)=>{if(!parts.length)return;const last=contents.at(-1);if(last?.role===role)last.parts.push(...parts);else contents.push({role,parts});};
  for(const m of body.messages){
    if(m.role==='system'||m.role==='developer'){system.push({text:text(m.content)});continue;}
    if(m.role==='tool'){
      const call=calls.get(m.tool_call_id); if(!call) throw new ProviderError('工具回复缺少对应调用。',400);
      let response;try{response=JSON.parse(text(m.content));}catch{response={output:text(m.content)};}
      if(!record(response))response={output:response};
      append('user',call.signed?[{functionResponse:{id:call.id,name:call.name,response}}]:[{text:'历史工具结果 '+call.name+'：'+JSON.stringify(response)}]);continue;
    }
    if(!['user','assistant'].includes(m.role))throw new ProviderError('无效的消息角色。',400);
    const parts=[],bodyText=text(m.content);if(bodyText)parts.push({text:bodyText});
    if(m.role==='assistant' && m.tool_calls){
      if(!Array.isArray(m.tool_calls))throw new ProviderError('无效的工具调用。',400);
      // History from a different provider has no Gemini signatures. Keep it as
      // historical text, not counterfeit native function calls.
      const signed=m.tool_calls.every(tc=>record(tc.extra_content?.google));
      for(const tc of m.tool_calls){
        let args;try{args=JSON.parse(tc.function.arguments);}catch{throw new ProviderError('无效的工具参数。',400);}
        calls.set(tc.id,{id:tc.id,name:tc.function.name,signed});
        parts.push(signed?{functionCall:{id:tc.id,name:tc.function.name,args},...(tc.extra_content.google.thought_signature?{thoughtSignature:tc.extra_content.google.thought_signature}:{})}:{text:'历史工具调用 '+tc.function.name+'：'+JSON.stringify(args)});
      }
    }
    append(m.role==='assistant'?'model':'user',parts);
  }
  if(!contents.length)throw new ProviderError('缺少用户消息。',400);
  if(contents.at(-1).role==='model')contents.push({role:'user',parts:[{text:'请继续回应当前请求。'}]});
  const trajectory=crypto.randomUUID(),conversation=crypto.randomUUID();
  const request={contents,systemInstruction:{role:'user',parts:system.length?system:[{text:'你是并肩写作助手。'}]},
    generationConfig:{temperature:Number.isFinite(body.temperature)?Math.min(2,Math.max(0,body.temperature)):0.7,maxOutputTokens:Math.min(model.maxTokens,Math.max(1,Number(body.max_tokens)||16384))},
    sessionId:crypto.randomBytes(8).readBigInt64LE().toString(),
    labels:{last_step_index:String(contents.length-1),request_id:trajectory+'-'+body.messages.filter(m=>m.role==='assistant').length,trajectory_id:trajectory,used_claude:'false',used_claude_conservative:'false',used_non_gemini_model:'false',...(model.modelEnum?{model_enum:model.modelEnum}:{})}};
  if(body.tools?.length){
    if(!Array.isArray(body.tools) || body.tools.length>100)throw new ProviderError('无效的工具定义。',400);
    request.tools=[{functionDeclarations:body.tools.map(t=>{
      if(!/^[A-Za-z_][\w.-]{0,63}$/.test(t.function?.name) || !record(t.function?.parameters))throw new ProviderError('无效的工具定义。',400);
      return {name:t.function.name,description:String(t.function.description||''),parametersJsonSchema:t.function.parameters};
    })}];
  }
  return {project,model:model.id,request,requestType:'agent',userAgent:'antigravity',requestId:'agent/'+conversation+'/'+Date.now()+'/'+trajectory+'/'+contents.length};
}

function createAntigravity({root,fetchImpl=globalThis.fetch,now=Date.now,clientId=process.env.ALONGSIDE_ANTIGRAVITY_CLIENT_ID||CLIENT_ID,clientSecret=process.env.ALONGSIDE_ANTIGRAVITY_CLIENT_SECRET||CLIENT_SECRET,listen=true}={}){
  const file=path.join(root,'.alongside-antigravity.json');
  let accounts=Object.create(null),listener=null,listenerStarting=null;
  const pending=new Map(),epochs=new Map(),refreshing=new Map(),catalogs=new Map();
  try{
    const data=JSON.parse(fs.readFileSync(file,'utf8'));
    if(data.schema!==1 || !record(data.accounts))throw new Error('schema');
    accounts=Object.assign(Object.create(null),data.accounts);fs.chmodSync(file,0o600);
  }catch(e){if(e.code!=='ENOENT')throw new Error('Antigravity 凭据文件无法安全读取，请先备份并检查。');}
  function persist(){
    const temp=file+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
    try{fs.writeFileSync(temp,JSON.stringify({schema:1,accounts}),{mode:0o600,flag:'wx'});fs.renameSync(temp,file);}
    finally{try{fs.unlinkSync(temp);}catch(e){if(e.code!=='ENOENT')throw e;}}
  }
  function saveAccount(user,value){
    const old=accounts[user];
    if(value)accounts[user]=value;else delete accounts[user];
    try{persist();}catch(err){if(old)accounts[user]=old;else delete accounts[user];throw err;}
  }
  const epoch=user=>epochs.get(user)||0;
  const current=(user,e)=>{if(epoch(user)!==e)throw new ProviderError('授权已取消或账号已切换。',409);};
  async function request(url,options={},timeout=15000){
    const signal=options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout);
    try{return await fetchImpl(url,{...options,signal,redirect:'error'});}
    catch(e){if(options.signal?.aborted)throw options.signal.reason;throw new ProviderError('无法连接 Google，请检查桥接服务器网络后重试。');}
  }
  async function token(params){
    const res=await request(TOKEN,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,...params}).toString()});
    if(!res.ok)throw errorFor(res.status===400?401:res.status);
    let data;try{data=await res.json();}catch{throw new ProviderError('Google 返回的授权数据无效。');}
    if(typeof data.access_token!=='string'||!data.access_token||!Number.isFinite(data.expires_in)||data.expires_in<=0)throw new ProviderError('Google 返回的授权数据不完整。');
    return data;
  }
  function status(user){
    const p=pending.get(user);if(p && p.expires<=now())pending.delete(user);
    const a=accounts[user];
    return {connected:!!a,email:a?.email||null,needsLogin:!!a?.invalid,pending:pending.has(user),error:pending.get(user)?.error||null};
  }
  async function access(user){
    const a=accounts[user],e=epoch(user);
    if(!a || a.invalid)throw new ProviderError('请先在模型设置中登录 Google Antigravity。',409);
    if(a.expires>now()+60000)return a;
    if(refreshing.has(user))return refreshing.get(user);
    const task=(async()=>{
      try{
        const d=await token({grant_type:'refresh_token',refresh_token:a.refresh});current(user,e);
        const fresh={...a,access:d.access_token,refresh:d.refresh_token||a.refresh,expires:now()+d.expires_in*1000};
        saveAccount(user,fresh);return fresh;
      }catch(err){if(epoch(user)===e && /登录已失效/.test(err.message))saveAccount(user,{...a,invalid:true});throw err;}
      finally{if(refreshing.get(user)===task)refreshing.delete(user);}
    })();refreshing.set(user,task);return task;
  }
  async function discoverProject(accessToken){
    for(const endpoint of ENDPOINTS){
      for(const [method,body] of [['loadCodeAssist',{metadata:{ideType:'ANTIGRAVITY'}}],['listCloudAICompanionProjects',{}]]){
        try{const res=await request(endpoint+'/v1internal:'+method,{method:'POST',headers:headers(accessToken),body:JSON.stringify(body)},8000);
          if(res.ok){const id=projectId(await res.json());if(id)return id;}
        }catch{}
      }
    }return null;
  }
  async function finish(user,callback){
    const p=pending.get(user);
    if(!p || p.expires<=now())throw new ProviderError('登录已过期，请重新开始授权。',400);
    let url;try{url=new URL(callback);}catch{throw new ProviderError('请粘贴完整的 localhost 回调地址。',400);}
    if(url.origin!==new URL(REDIRECT).origin || url.pathname!=='/oauth-callback' || url.username || url.password || url.hash || url.searchParams.getAll('state').length!==1 || url.searchParams.get('state')!==p.state)throw new ProviderError('回调地址或登录校验码不匹配。',400);
    if(url.searchParams.has('error')){pending.delete(user);throw new ProviderError('Google 授权未完成，请重新登录。',400);}
    const code=url.searchParams.get('code');
    if(!code || url.searchParams.getAll('code').length!==1 || code.length>8192 || p.busy)throw new ProviderError('回调无效或正在完成登录。',400);
    p.busy=true;const e=epoch(user);
    try{
      const d=await token({code,grant_type:'authorization_code',redirect_uri:REDIRECT,code_verifier:p.verifier});
      if(!d.refresh_token)throw new ProviderError('未取得离线授权，请重新登录并同意权限。');
      const [project,email]=await Promise.all([discoverProject(d.access_token),request('https://www.googleapis.com/oauth2/v1/userinfo?alt=json',{headers:{Authorization:'Bearer '+d.access_token}}).then(r=>r.ok?r.json():{}).then(d=>typeof d.email==='string'?d.email:null).catch(()=>null)]);
      current(user,e);if(pending.get(user)!==p)throw new ProviderError('登录已被新的授权取代。',409);
      // Same stable UUID fallback used by Pi, never cwd or another user's project.
      const bytes=crypto.createHash('sha1').update('antigravity:'+(email||user)).digest().subarray(0,16);bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;
      const hex=bytes.toString('hex'),fallback=hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
      saveAccount(user,{access:d.access_token,refresh:d.refresh_token,expires:now()+d.expires_in*1000,project:project||fallback,email});
      pending.delete(user);catalogs.delete(user);return status(user);
    }catch(err){if(pending.get(user)===p){p.error=err instanceof ProviderError?err.message:'授权未完成，请重新登录。';p.busy=false;}throw err;}
  }
  async function ensureListener(){
    if(!listen)return false;if(listener)return true;if(listenerStarting)return listenerStarting;
    listenerStarting=new Promise(resolve=>{
      const server=http.createServer(async(req,res)=>{
        const reply=(status,message)=>{res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff'});res.end(message);};
        if(req.method!=='GET' || !['localhost:51121','127.0.0.1:51121'].includes(req.headers.host))return reply(400,'Invalid callback');
        let url;try{url=new URL(req.url,REDIRECT);}catch{return reply(400,'Invalid callback');}
        if(url.pathname!=='/oauth-callback')return reply(404,'Not found');
        const entry=[...pending].find(([,p])=>p.state===url.searchParams.get('state'));
        if(!entry)return reply(400,'登录已过期或校验失败，请返回并肩重新授权。');
        try{await finish(entry[0],url.href);reply(200,'Google 授权完成，可以关闭本页并返回并肩。');}
        catch{reply(400,'授权未完成，请返回并肩查看状态或重新登录。');}
      });
      server.once('error',()=>resolve(false));
      server.listen(51121,'127.0.0.1',()=>{listener=server;server.unref();resolve(true);});
    }).finally(()=>{listenerStarting=null;});return listenerStarting;
  }
  async function start(user){
    epochs.set(user,epoch(user)+1);refreshing.delete(user);
    const verifier=crypto.randomBytes(32).toString('base64url'),state=crypto.randomBytes(32).toString('base64url');
    pending.set(user,{verifier,state,expires:now()+10*60*1000,busy:false});
    const params=new URLSearchParams({client_id:clientId,response_type:'code',redirect_uri:REDIRECT,scope:SCOPES.join(' '),code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',state,access_type:'offline',prompt:'consent'});
    return {url:AUTH+'?'+params,automatic:await ensureListener(),expiresIn:600};
  }
  function logout(user){epochs.set(user,epoch(user)+1);pending.delete(user);catalogs.delete(user);refreshing.delete(user);saveAccount(user,null);return status(user);}
  async function models(user,{force=false,signal}={}){
    const e=epoch(user),a=await access(user),cached=catalogs.get(user);
    current(user,e);signal?.throwIfAborted();
    if(!force&&cached&&cached.expires>now())return cached.models;
    const found=new Map();let lastStatus=503;
    for(const endpoint of ENDPOINTS){
      signal?.throwIfAborted();
      try{
        const r=await request(endpoint+'/v1internal:fetchAvailableModels',{method:'POST',headers:headers(a.access),body:JSON.stringify({project:a.project}),signal},8000);
        lastStatus=r.status;if(r.ok)for(const m of catalog(await r.json()))if(!found.has(m.id))found.set(m.id,{...m,endpoint});
        if([401,429].includes(r.status))break;
      }catch(err){if(signal?.aborted)throw err;}
    }
    current(user,e);if(!found.size)throw errorFor(lastStatus===200?403:lastStatus);
    const result=[...found.values()].sort((a,b)=>a.name.localeCompare(b.name));catalogs.set(user,{expires:now()+10*60*1000,models:result});return result;
  }
  async function generate(user,body,{signal,onChunk}={}){
    const e=epoch(user),available=await models(user,{signal}),model=available.find(m=>m.id===body.model);
    if(!model)throw new ProviderError('此 Gemini 模型不在当前账号的可用列表，请刷新模型列表。',400);
    const a=await access(user);current(user,e);const payload=buildRequest(body,a.project,model);
    const response=await request(model.endpoint+'/v1internal:streamGenerateContent?alt=sse',{method:'POST',headers:headers(a.access),body:JSON.stringify(payload),signal},180000);
    current(user,e);
    if(!response.ok){if(response.status===401)saveAccount(user,{...a,invalid:true});throw errorFor(response.status);}
    if(!response.body)throw new ProviderError('Google 没有返回响应流。');
    let content='',calls=[],finishReason=null,buf='',received=false,total=0;
    const emit=async delta=>{current(user,e);if(onChunk)await onChunk({choices:[{index:0,delta,finish_reason:null}]});};
    async function event(frame){
      const raw=frame.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trimStart()).join('\n').trim();
      if(!raw||raw==='[DONE]')return;
      let data;try{data=JSON.parse(raw);}catch{throw new ProviderError('Google 响应流格式无效。');}
      if(data.error||data.response?.error)throw new ProviderError('Google 流式生成失败，请重试。');
      data=data.response||data;const c=data.candidates?.[0];if(!c){if(data.promptFeedback?.blockReason)throw new ProviderError('Google 拒绝了本次请求。');return;}
      received=true;
      for(const part of c.content?.parts||[]){
        if(part.text&&!part.thought){content+=part.text;await emit({content:part.text});}
        if(part.functionCall){
          const f=part.functionCall,tc={id:f.id||'call_'+crypto.randomBytes(12).toString('hex'),type:'function',function:{name:f.name,arguments:JSON.stringify(f.args||{})},extra_content:{google:{...(part.thoughtSignature?{thought_signature:part.thoughtSignature}:{})}}};
          const index=calls.length;calls.push(tc);await emit({tool_calls:[{index,...tc}]});
        }
      }
      if(c.finishReason){if(!['STOP','MAX_TOKENS'].includes(c.finishReason))throw new ProviderError('Google 未能完成本次生成，请调整请求后重试。');finishReason=c.finishReason==='MAX_TOKENS'?'length':'stop';}
    }
    const reader=response.body.getReader(),decoder=new TextDecoder();
    try{
      for(;;){
        signal?.throwIfAborted();current(user,e);let timer;
        const packet=await Promise.race([reader.read(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new ProviderError('Google 响应超时，请重试。')),60000);})]).finally(()=>clearTimeout(timer));
        if(packet.done){buf+=decoder.decode();if(buf.trim())await event(buf);break;}
        total+=packet.value.length;if(total>16*1024*1024)throw new ProviderError('Google 响应超出大小限制。');
        buf+=decoder.decode(packet.value,{stream:true});let match;
        while((match=/\r?\n\r?\n/.exec(buf))){const frame=buf.slice(0,match.index);buf=buf.slice(match.index+match[0].length);await event(frame);}
      }
    }finally{await reader.cancel().catch(()=>{});}
    current(user,e);if(!received||!finishReason)throw new ProviderError('Google 响应提前结束，请重试。');
    const choice={index:0,message:{role:'assistant',content,...(calls.length?{tool_calls:calls}:{})},finish_reason:calls.length?'tool_calls':finishReason};
    if(onChunk)await onChunk({choices:[{index:0,delta:{},finish_reason:choice.finish_reason}]});
    return {choices:[choice]};
  }
  const sweep=setInterval(()=>{for(const [u,p]of pending)if(p.expires<=now())pending.delete(u);if(!pending.size&&listener){listener.close();listener=null;}},30000);sweep.unref();
  return {status,start,finish,logout,models,generate,close(){clearInterval(sweep);listener?.closeAllConnections();listener?.close();}};
}
module.exports={createAntigravity,buildRequest,catalog,projectId,ProviderError,REDIRECT};
