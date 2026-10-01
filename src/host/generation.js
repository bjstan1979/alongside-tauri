// generation: host-page module. See docs/host-modules.md for ownership and startup.
import { $, bSend } from './dom.js';
import { addAIMsg } from './messages.js';
import { logExchange, restoreHistory } from './sessions.js';
import { state } from './state.js';
import { setChatBody } from './chat-markdown.js';
import {releaseTaskForeground} from './task-session.js';

function syncSendButton(){
  const stopping = state.generating && state.generationAbort?.signal.aborted;
  const label = stopping ? "正在停止…" : state.generating ? "停止生成" : "发送";
  bSend.title = label;
  bSend.setAttribute("aria-label", label);
  bSend.disabled = !!stopping;
  $('#bActivity').hidden = !state.generating;
  document.querySelector('#orb').setAttribute('aria-busy',String(state.generating));
  bSend.innerHTML = state.generating
    ? '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="1.5"/></svg>'
    : '<i class="ph ph-paper-plane-tilt" aria-hidden="true"></i>';
}

function beginGenerating(){
  state.generationSerial=(state.generationSerial||0)+1;
  state.generating = true;
  /* 会话切换若发生在生代期间：boot.js 的 session-switched 监听器会推进 workspaceGeneration
     并 setSession，但 restoreHistory({replace}) 被 current() 的 !state.generating 守卫挡下
     （交接单 P2-4：outbox 409 场景），线程 UI 留在旧会话直到刷新。记下起点，
     finishGenerating 时若工作区已换代则补偿重建。 */
  state.generatingWorkspaceEpoch = state.workspaceGeneration;
  state.generatingAbort = new AbortController();
  syncSendButton();
}

function isGenerationStopped(err){ return err?.name === "GenerationStopped"; }

function stopGenerating(){
  if(!state.generating) return;
  const reason = new Error("用户停止生成");
  reason.name = "GenerationStopped";
  state.generationAbort?.abort(reason);
  state.activeAbort?.abort(reason);
  syncSendButton();
}

function abortGeneration(message){
  const reason=new Error(message);
  reason.name="GenerationStopped";
  state.generationAbort?.abort(reason);
  state.activeAbort?.abort(reason);
  syncSendButton();
}

// Only race read-only preparation. An in-flight tool must settle before another turn may start.
function generationRead(promise, signal){
  if(!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if(signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", abort, {once:true});
    Promise.resolve(promise).then(resolve, reject).finally(()=>signal.removeEventListener("abort", abort));
  });
}

function showGenerationStopped(message = null, partial = ""){
  if(message){
    message.classList.remove("b-status");
    const text = partial ? partial + "\n\n已停止" : "已停止";
    setChatBody(message, text, {stopped:true});
    logExchange("assistant", {text, meta:{kind:"stopped",reasoning:message._reasoning}, status:"cancelled"});
  }else addAIMsg({body:"已停止。已完成的操作会保留。", meta:{kind:"stopped"}});
}

function finishGenerating(){
  releaseTaskForeground();
  state.generating = false;
  if(state.activeAbort){ try{ state.activeAbort.abort(); }catch(e){} }
  state.activeAbort = null;
  state.generationAbort = null;
  syncSendButton();
  /* P2-4 补偿：生成期间工作区被换（session-switched 已更新 state.session 与
     workspaceGeneration，但 replace 型 restoreHistory 被 generating 守卫否决）。
     生成结束后补跑一次，线程 UI 追上新会话；否则新会话消息会追加渲染在旧线程上。 */
  if(Number.isInteger(state.generatingWorkspaceEpoch) && state.generatingWorkspaceEpoch !== state.workspaceGeneration){
    restoreHistory({replace:true}).catch(()=>{});
  }
  state.generatingWorkspaceEpoch = null;
}

export { abortGeneration, beginGenerating, finishGenerating, generationRead, isGenerationStopped, showGenerationStopped, stopGenerating };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get beginGenerating(){ return beginGenerating; },
  get finishGenerating(){ return finishGenerating; },
});
