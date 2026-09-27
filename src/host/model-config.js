// model-config: host-page module. See docs/host-modules.md for ownership and startup.

/* ---------- 真实模型（可选） ---------- */
function cfg(){
  try{ return JSON.parse(localStorage.getItem("alongside.cfg") || "{}"); }catch(e){ return {}; }
}

// Explicit opt-in; do not mix chat credentials or reasoning settings into another provider.
function compressionConfig(c){
  const s=c.compression;
  if(!s?.enabled)return c;
  if(!['openai','antigravity'].includes(s.provider)||!s.model?.trim())throw new Error('请补全压缩模型配置。');
  if(s.provider==='openai'){
    let url;try{url=new URL(s.base);}catch{}
    if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||!s.key?.trim())throw new Error('请填写有效的压缩模型接口地址和 API Key。');
  }
  return {provider:s.provider,base:s.base?.trim()||'',key:s.key?.trim()||'',model:s.model.trim(),reasoning_effort:s.reasoning_effort||''};
}

function useRealAPI(){
  const c = cfg();
  if(c.provider === 'antigravity') return !!c.model;
  return !!(c.base && c.key && c.model);
}

function modelEndpoint(c){return c.provider === 'antigravity' ? '/api/antigravity/chat/completions' : c.base.replace(/\/$/,'')+'/chat/completions';}

function modelHeaders(c){return {'Content-Type':'application/json',...(c.provider === 'antigravity' ? {} : {Authorization:'Bearer '+c.key})};}

function modelThinkingParams(c){return ['low','medium','high'].includes(c.reasoning_effort)?{reasoning_effort:c.reasoning_effort}:{};}

function modelMessages(c,messages){
  if(c.provider === 'antigravity')return messages;
  // Gemini metadata is not part of the generic OpenAI tool-call contract.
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

export { compressionConfig, cfg, modelEndpoint, modelHeaders, modelMessages, modelThinkingParams, useRealAPI };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get cfg(){ return cfg; },
  get modelThinkingParams(){ return modelThinkingParams; },
});
