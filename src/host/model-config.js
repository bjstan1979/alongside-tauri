// model-config: host-page module. See docs/host-modules.md for ownership and startup.

/* ---------- 真实模型（可选） ---------- */
function cfg(){
  try{ return JSON.parse(localStorage.getItem("alongside.cfg") || "{}"); }catch(e){ return {}; }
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
  return messages.map(m=>m.tool_calls?{...m,tool_calls:m.tool_calls.map(({id,type,function:fn})=>({id,type,function:fn}))}:m);
}

export { cfg, modelEndpoint, modelHeaders, modelMessages, modelThinkingParams, useRealAPI };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get cfg(){ return cfg; },
  get modelThinkingParams(){ return modelThinkingParams; },
});
