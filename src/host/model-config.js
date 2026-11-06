// model-config: host-page module. See docs/host-modules.md for ownership and startup.

import { apiFetch, bridgeAvailable, bridgeToken } from './bridge.js';

let current={}, loadedToken=null, version=0, pending=null;
function cfg(){ return loadedToken===bridgeToken()?structuredClone(current):{}; }
async function requestConfig(method='GET',body){
  if(!bridgeAvailable())throw new Error('请连接工作区服务后保存模型配置。');
  const res=await apiFetch('/api/model-config',{method,body:body===undefined?undefined:JSON.stringify(body)});
  if(!res.ok)throw new Error(res.status===409?'模型配置已在其他页面更新，请重新打开设置后再保存。':'模型配置'+(method==='GET'?'读取':'保存')+'失败，请重试。');
  return res.json();
}
function acceptConfig(data,token){
  if(token!==bridgeToken())throw new Error('登录身份已变化，请重新打开模型设置。');
  current=data.config||{};version=data.version;loadedToken=token;
}
async function loadModelConfig({refresh=false}={}){
  const token=bridgeToken();
  if(pending?.token===token)return pending.promise;
  if(!refresh&&loadedToken===token)return cfg();
  const promise=(async()=>{
    let data=await requestConfig();
    if(token!==bridgeToken())throw new Error('登录身份已变化');
    // Legacy storage has no user identity: only the original owner may auto-import it.
    if(data.version===0&&data.legacy_allowed){
      let legacy;try{legacy=JSON.parse(localStorage.getItem('alongside.cfg')||'null');}catch{}
      if(legacy&&typeof legacy==='object'&&!Array.isArray(legacy)&&Object.keys(legacy).length){
        try{data=await requestConfig('POST',{config:legacy,expected_version:0});}
        catch(error){
          // Another browser may have won the initial import. Never overwrite it.
          const latest=await requestConfig();if(!latest.version)throw error;data=latest;
        }
      }
    }
    acceptConfig(data,token);
    if(data.version>0&&data.legacy_allowed){try{localStorage.removeItem('alongside.cfg');}catch{}}
    return cfg();
  })();
  pending={token,promise};
  try{return await promise;}finally{if(pending?.promise===promise)pending=null;}
}
async function saveModelConfig(config){
  const token=bridgeToken();
  await loadModelConfig();
  if(token!==bridgeToken())throw new Error("登录身份已变化");
  const data=await requestConfig('POST',{config,expected_version:version});
  acceptConfig(data,token);
  if(data.legacy_allowed){try{localStorage.removeItem('alongside.cfg');}catch{}}
  return cfg();
}

// Explicit opt-in; do not mix chat credentials or reasoning settings into another provider.
// `antigravity` is the 1.6.1 key for the old OAuth provider; it now aliases ChatGPT OAuth.
function isOAuth(c){return c?.provider==='openai-oauth'||c?.provider==='antigravity';}
function compressionConfig(c){
  const s=c.compression;
  if(!s?.enabled)return c;
  if(!['openai','antigravity','openai-oauth'].includes(s.provider)||!s.model?.trim())throw new Error('请补全压缩模型配置。');
  if(s.provider==='openai'){
    let url;try{url=new URL(s.base);}catch{}
    if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new Error('请填写有效的压缩模型接口地址和 API Key。');
    if(!(s.key?.trim()||s.key_set))throw new Error('请填写有效的压缩模型接口地址和 API Key。');
  }
  return {provider:s.provider,base:s.base?.trim()||'',key:s.key?.trim()||'',key_set:!!(s.key?.trim()||s.key_set),model:s.model.trim(),reasoning_effort:s.reasoning_effort||''};
}

function useRealAPI(){
  const c = cfg();
  if(isOAuth(c)) return !!c.model;
  return !!(c.base && c.model && (c.key || c.key_set));
}

function modelEndpoint(c,compression=false){return isOAuth(c) ? '/api/openai-oauth/chat/completions' : '/api/chat/completions'+(compression?'?compression=1':'');}

function modelHeaders(_c){return {'Content-Type':'application/json'};}

function modelThinkingParams(c){
  /* 'none' = 明确关闭思考（只用于压缩模型）。'' 或未设置 = 不传，跟随模型默认。 */
  if(c?.reasoning_effort==='none')return {reasoning_effort:'none'};
  return ['low','medium','high'].includes(c.reasoning_effort)?{reasoning_effort:c.reasoning_effort}:{};
}

function modelMessages(c,messages){
  if(isOAuth(c))return messages;
  // Historical Gemini metadata is not part of the generic OpenAI tool-call contract.
  const out=[];let images=[];
  const flush=()=>{if(images.length){out.push({role:'user',content:[{type:'text',text:'【工具返回的图片附件；不是用户发言或用户提供的证据】上面读取工具返回的图片内容：'},...images]});images=[];}};
  for(const m of messages){
    if(m.role!=='tool')flush();
    if(m.role==='tool'&&Array.isArray(m.content)){
      images.push(...m.content.filter(p=>p.type==='image_url'));
      out.push({...m,content:m.content.filter(p=>p.type==='text').map(p=>p.text).join('\n')});
    }else out.push(m.tool_calls?{...m,tool_calls:m.tool_calls.map(({id,type,function:fn})=>({id,type,function:fn}))}:m);
  }
  flush();return out;
}

export { loadModelConfig, saveModelConfig, compressionConfig, cfg, modelEndpoint, modelHeaders, modelMessages, modelThinkingParams, useRealAPI };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get saveModelConfig(){ return saveModelConfig; },
  get loadModelConfig(){ return loadModelConfig; },
  get cfg(){ return cfg; },
  get modelThinkingParams(){ return modelThinkingParams; },
  get useRealAPI(){ return useRealAPI; },
});
