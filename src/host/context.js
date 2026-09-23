// Model-facing memory only; never rewrites the visible conversation or book.
import context from '../../alongside-context.js';
import { apiFetch } from './bridge.js';
import { cfg, modelEndpoint, modelHeaders, modelMessages, modelThinkingParams } from './model-config.js';
import { state, workspaceScope } from './state.js';
const {compact,wireMessages,MEMORY_RULE,SUMMARY_TOKENS}=context;
async function contextJSON(path,options={}){
  const r=await apiFetch('/api/context'+path,options),data=await r.json();
  if(!r.ok)throw new Error(data.error||'读取讨论记忆失败。');return data;
}
function contextClient(c,identity,session,signal){
  const scope={note_uid:identity.noteUid,session};
  const ensure=()=>{signal.throwIfAborted();if(!identity.current()||JSON.stringify(cfg())!==JSON.stringify(c))throw new Error('讨论或模型配置已变化，请重试。');};
  const post=(path,body)=>{ensure();return contextJSON(path,{method:'POST',headers:{'Content-Type':'application/json'},signal,body:JSON.stringify({...scope,...body})});};
  return {ensure,
    load:()=>contextJSON('?'+new URLSearchParams(scope),{signal}),
    save:b=>post('/view',b),
    archive:async messages=>(await post('/archive',{messages})).id,
    summarize:async messages=>{
      ensure();const res=await apiFetch(modelEndpoint(c),{method:'POST',headers:modelHeaders(c),signal,timeoutMs:180000,body:JSON.stringify({model:c.model,...modelThinkingParams(c),messages:modelMessages(c,messages),stream:false,max_tokens:SUMMARY_TOKENS,temperature:0.2})});
      if(!res.ok)throw new Error('阅读记忆整理失败（HTTP '+res.status+'），原始讨论和资料已保留。');
      const data=await res.json();ensure();return data;
    },
  };
}
async function readContextTool(args){
  const identity=workspaceScope.capture(),signal=state.generationAbort?.signal;
  const result=await contextJSON('/read?'+new URLSearchParams({note_uid:identity.noteUid,session:state.session,id:args.id,offset:args.offset??0}),{signal});
  if(!identity.current())throw new Error('工作区已变化。');return {ok:true,...result};
}
export {compact,wireMessages,MEMORY_RULE,contextClient,readContextTool};
