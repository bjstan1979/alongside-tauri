'use strict';
/* Tavily REST API 网络搜索与网页正文提取（纯 Node fetch，不依赖本地 Python/CLI）。 */
module.exports = function createWebSearch({ db, secrets }){
const {buildPayload,boundedResult,searchError}=require('./alongside-web.js');
async function runTvly(kind, input, signal, user='owner'){
  const saved=secrets?secrets.openConfig(JSON.parse(db.prepare('SELECT config FROM model_configs WHERE user=?').get(user)?.config||'{}')):JSON.parse(db.prepare('SELECT config FROM model_configs WHERE user=?').get(user)?.config||'{}');
  const {url,body}=buildPayload(kind,input);
  const apiKey=saved.tavilyKey||(user==='owner'?(process.env.TAVILY_API_KEY||''):'');
  if(!apiKey)throw Object.assign(new Error('请在设置中配置当前账号的 Tavily API Key。'),{code:'SEARCH_AUTH',status:400,missingKey:true});
  const timeoutSignal=AbortSignal.timeout(90000);
  const combined=signal?(AbortSignal.any?AbortSignal.any([signal,timeoutSignal]):signal):timeoutSignal;
  let res,text;
  try{
    res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+apiKey},body:JSON.stringify(body),signal:combined});
    text=await res.text();
  }catch(err){
    if(signal?.aborted)throw signal.reason;
    if(err?.name==='TimeoutError'||timeoutSignal.aborted)throw searchError({code:'ETIMEDOUT',killed:true});
    throw searchError(err);
  }
  if(!res.ok)throw Object.assign(searchError({code:String(res.status)},String(res.status),text),{httpStatus:res.status});
  let data;
  try{data=JSON.parse(text);}catch(e){throw searchError(e,'',text);}
  if(data.error)throw searchError(null,'',JSON.stringify(data.error));
  const result=boundedResult(data);
  const raw=JSON.stringify(result);
  if(Buffer.byteLength(raw)>900000)throw Object.assign(new Error('搜索结果编码后过大，请分批读取。'),{code:'SEARCH_RESULT_TOO_LARGE'});
  return raw;
}
function webSearch(query, maxResults = 5, signal, user){
  return runTvly('search',typeof query==='object'?query:{query,max_results:maxResults},signal,user);
}
function webExtract(input,signal,user){
  return runTvly('extract',typeof input==='string'?{url:input}:input,signal,user);
}
async function webExtractText(url,signal,user='owner',fallback=null){
  try{
    const raw=await webExtract({url},signal,user);
    const data=JSON.parse(raw);
    const item=Array.isArray(data?.results)?data.results[0]:null;
    const text=String(item?.raw_content||item?.content||'').trim();
    if(text)return {url:item.url||url,text:text.slice(0,18000),truncated:text.length>18000||!!data.truncated};
    throw Object.assign(new Error('Tavily 未能提取该网页正文。'),{code:'EXTRACT_EMPTY',status:502});
  }catch(err){
    if(signal?.aborted)throw err;
    // Keep keyless public reads. Explicit rejections (including invalid
    // credentials, quota and bad arguments) must reach the task log.
    if(err?.httpStatus>=400&&err.httpStatus<500&&err.httpStatus!==408)throw err;
    const reason=err?.missingKey?'NO_TAVILY_KEY':err?.code;
    if(typeof fallback!=='function'||!['NO_TAVILY_KEY','EXTRACT_EMPTY','SEARCH_FAILED','SEARCH_TIMEOUT'].includes(reason))throw err;
    try{
      const result=await fallback(url,signal);
      return {...result,fallbackReason:reason};
    }catch(directError){
      if(!signal?.aborted&&directError instanceof Error)directError.fallbackReason=reason;
      throw directError;
    }
  }
}
  return { runTvly, webSearch, webExtract, webExtractText };
};
