// Model-facing memory only; never rewrites the visible conversation or book.
import context from '../../alongside-context.js';
import { apiFetch } from './bridge.js';
import { dlogErr } from './logging.js';
import { compressionConfig, cfg, modelEndpoint, modelHeaders, modelMessages, modelThinkingParams } from './model-config.js';
import { state, workspaceScope } from './state.js';
const {compact,wireMessages,MEMORY_RULE,SUMMARY_TOKENS,readSummaryResponse}=context;
const pendingExclusions=new Map();
async function contextJSON(path,options={}){
  const r=await apiFetch('/api/context'+path,options),data=await r.json();
  if(!r.ok)throw new Error(data.error||'读取讨论记忆失败。');return data;
}
function contextClient(c,identity,session,signal){
  const scope={note_uid:identity.noteUid,session};
  const ensure=()=>{signal.throwIfAborted();if(!identity.current()||JSON.stringify(cfg())!==JSON.stringify(c))throw new Error('讨论或模型配置已变化，请重试。');};
  let epoch;
  let summaryModel;
  async function verify(){
    ensure();const current=await contextJSON('/epoch?'+new URLSearchParams(scope),{signal});ensure();
    if(epoch===undefined){
      const previous=state.conversationEpoch;
      if(previous&&previous.serial===state.generationSerial&&previous.session===session&&previous.noteUid===identity.noteUid&&previous.epoch!==current.epoch)throw new Error('对话已撤回或恢复，请重新发送。');
      epoch=current.epoch;state.conversationEpoch={serial:state.generationSerial,session,noteUid:identity.noteUid,epoch};
    }
    if(current.epoch!==epoch)throw new Error('对话已撤回或恢复，请重新发送。');
  }
  const post=(path,body)=>{ensure();return contextJSON(path,{method:'POST',headers:{'Content-Type':'application/json'},signal,body:JSON.stringify({...scope,...body,expected_epoch:epoch})});};
  return {ensure,verify,
    load:async()=>{await flushExclusions(scope);await verify();const result=await contextJSON('?'+new URLSearchParams(scope),{signal});if(result.epoch!==epoch)throw new Error('对话已变化，请重新发送。');return result;},
    save:b=>post('/view',b),
    archive:async (messages,options={})=>(await post('/archive',{messages,...options})).id,
    onSummaryError:details=>dlogErr('context-summary',JSON.stringify({...details,...(summaryModel?{model:summaryModel.model,provider:summaryModel.provider}:{} )})),
    summarize:async (messages,{maxTokens=SUMMARY_TOKENS}={})=>{
      await verify();const selected=compressionConfig(c);summaryModel={model:selected.model,provider:selected.provider};const res=await apiFetch(modelEndpoint(selected),{method:'POST',headers:modelHeaders(selected),signal,timeoutMs:180000,body:JSON.stringify({model:selected.model,...modelThinkingParams(selected),messages:modelMessages(selected,messages),stream:false,max_tokens:maxTokens,temperature:0.2})});
      const data=await readSummaryResponse(res);await verify();return data;
    },
  };
}
async function flushExclusions(scope){
  const key=JSON.stringify(scope),turns=pendingExclusions.get(key);
  if(!turns)return;
  /* 尽力而为：单条隔离失败（如轮次已不存在）不得阻塞 load()、更不能永久卡死本会话记忆读取。
     失败条目留在队列，下轮 flush 再试；load 路径吞错只记日志。 */
  for(const turn_id of [...turns]){
    try{ await contextJSON('/exclude-turn',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...scope,turn_id})}); turns.delete(turn_id); }
    catch(e){ dlogErr('context-exclude','隔离轮次 '+turn_id+' 未完成：'+(e?.message||e)); if(e?.status===404||e?.status===400)turns.delete(turn_id); }
  }
  if(!turns.size)pendingExclusions.delete(key);
}
async function excludeBlockedTurn(scope,turnId){
  if(!turnId)throw new Error('没有可隔离的对话轮次。');
  const key=JSON.stringify(scope),turns=pendingExclusions.get(key)||new Set();turns.add(turnId);pendingExclusions.set(key,turns);
  await flushExclusions(scope);
}
async function readContextTool(args){
  const identity=workspaceScope.capture(),signal=state.generationAbort?.signal;
  const result=await contextJSON('/read?'+new URLSearchParams({note_uid:identity.noteUid,session:state.session,id:args.id,offset:args.offset??0}),{signal});
  if(!identity.current())throw new Error('工作区已变化。');return {ok:true,...result};
}
export {compact,wireMessages,MEMORY_RULE,contextClient,readContextTool,excludeBlockedTurn};
