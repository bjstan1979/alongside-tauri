// Model-facing memory only; never rewrites the visible conversation or book.
import context from '../../alongside-context.js';
import { apiFetch } from './bridge.js';
import { dlogErr } from './logging.js';
import { compressionConfig, cfg, modelEndpoint, modelHeaders, modelMessages, modelThinkingParams } from './model-config.js';
import { state, workspaceScope } from './state.js';
const {compact,wireMessages,MEMORY_RULE,SUMMARY_TOKENS,readSummaryResponse}=context;
const pendingExclusions=new Map();
/* 单段压缩响应超时：收敛到 60 秒，避免单段卡死死等 3 分钟拖垮交互 */
const SUMMARY_RESPONSE_TIMEOUT_MS=60000;
function summarySignal(signal){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(new Error('compression timeout')),SUMMARY_RESPONSE_TIMEOUT_MS);
  const combined=signal&&typeof AbortSignal.any==='function'
    ?AbortSignal.any([signal,controller.signal]):controller.signal;
  return {signal:combined,clear:()=>clearTimeout(timer),expired:()=>controller.signal.aborted&&!signal?.aborted};
}
async function contextJSON(path,options={}){
  const r=await apiFetch('/api/context'+path,options),data=await r.json();
  if(!r.ok)throw Object.assign(new Error(data.error||'读取讨论记忆失败。'),{status:r.status});return data;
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
    summaryCacheNamespace:()=>{const selected=compressionConfig(c);return JSON.stringify({note_uid:identity.noteUid,session,provider:selected.provider,model:selected.model,reasoning_effort:selected.reasoning_effort||''});},
    summarize:async (messages,{maxTokens=SUMMARY_TOKENS,noThinking=false}={})=>{
      await verify();const useCompression=!!c.compression?.enabled;const selected=compressionConfig(c);summaryModel={model:selected.model,provider:selected.provider};
      /* 重试轮必须把输出额度全留给正文：推理型压缩模型会把 thinking token 算进
         同一个 max_tokens，思考一旦吃满就会出现 finish_reason=length、摘要被截断。 */
      /* 三种情况：noThinking（本轮重试）→ 强制关；用户选了「关闭思考」→ 传 none；
         其余按设置（空 = 不传，跟随模型默认）。 */
      const isOAuthProvider=['openai-oauth','antigravity'].includes(selected.provider);
      const effectiveModel=isOAuthProvider&&/^gemini[-.]/i.test(String(selected.model||''))?'gpt-5.5':selected.model;
      /* OAuth 通道的 noThinking 重试只发 no_thinking:true，由服务端按模型能力决定是否下发 effort:'none'，
         避免不支持关闭思考的模型（off:null）在重试时被 400 拒绝。 */
      const thinking=noThinking?(isOAuthProvider?{}:{reasoning_effort:'none'}):modelThinkingParams(selected);
      /* apiFetch 的 timeout 只负责等响应头；压缩接口是 stream:false，服务端可能已经发出
         headers 却永远不结束 JSON body。必须把同一个截止时间绑定到整个 fetch/body 生命周期，
         否则 res.json() 会让“正在整理阅读记忆”永久占住生成状态。 */
      const deadline=summarySignal(signal);
      try{
        const res=await apiFetch(modelEndpoint(selected,useCompression),{method:'POST',headers:modelHeaders(selected),signal:deadline.signal,timeoutMs:SUMMARY_RESPONSE_TIMEOUT_MS,body:JSON.stringify({model:effectiveModel,...thinking,...(noThinking?{no_thinking:true}:{}),messages:modelMessages(selected,messages),stream:false,max_tokens:maxTokens,temperature:0.2})});
        const data=await readSummaryResponse(res);await verify();return data;
      }catch(error){
        if(deadline.expired())throw Object.assign(new Error('compression timeout'),{code:'SUMMARY_TIMEOUT'});
        throw error;
      }finally{deadline.clear();}
    },
  };
}
async function flushExclusions(scope){
  const key=JSON.stringify(scope),turns=pendingExclusions.get(key);
  if(!turns)return;
  /* 只清理明确的“轮次已不存在”输入错误；网络、认证和服务端失败必须
     继续向上抛出，否则 UI 会声称已隔离而下一轮重新加载被拒内容。 */
  for(const turn_id of [...turns]){
    try{ await contextJSON('/exclude-turn',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...scope,turn_id})}); turns.delete(turn_id); }
    catch(e){ dlogErr('context-exclude','隔离轮次 '+turn_id+' 未完成：'+(e?.message||e)); if(e?.status===404||e?.status===400)turns.delete(turn_id); else throw e; }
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
  if(!identity.current())throw new Error('工作区已变化。');
  /* 默认仍是原始字节页（协议与回查语义不变）。
     view:'readable' 时才用脱壳正文：role/正文/坐标，去掉了 JSON 结构、转义和引号。
     两者不能同时下发：同一段内容会重复计费 token，而这次改进的目的正是省 token。 */
  const {readable,text,...rest}=result;
  if(args.view==='readable')return {ok:true,...rest,readable};
  return {ok:true,...rest,text};
}
export {compact,wireMessages,MEMORY_RULE,contextClient,readContextTool,excludeBlockedTurn};
