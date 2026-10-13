import * as editorAdapter from './editor-adapter.js';
// generation: host-page module. See docs/host-modules.md for ownership and startup.
import { $, bSend } from './dom.js';
import { readoutAbort } from './readout.js';
import { addAIMsg } from './messages.js';
import { logExchange } from './sessions.js';
import { state } from './state.js';
import { dlogErr } from './logging.js';
import { setChatBody, CHAT_STOPPED_SUFFIX, CHAT_STOPPED_NOTICE } from './chat-markdown.js';
import {releaseTaskForeground} from './task-session.js';
import { t } from './i18n.js';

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
  document.dispatchEvent(new Event('alongside:generation'));
  readoutAbort();   /* 新一轮开始：打断上一轮尚未播完的尾部，回到半双工 */
  state.generatingWorkspaceEpoch = state.workspaceGeneration;
  state.generationAbort = new AbortController();
  /* 生成期间锁正文编辑（2026-10-08 用户反馈）：防误动笔记触发旧上下文中断。
     BN isEditable 只锁 UI 输入，agent 工具写回（applyWorkspaceOps）不受影响。 */
  try{ editorAdapter.getPM()?.setWorkspaceLocked?.(true, t("陪伴者正在回应，正文暂时锁定，回应结束后自动恢复编辑")); }catch(e){ dlogErr('generation','正文锁定失败（继续不中断策略）：'+(e?.message||e)); }
  syncSendButton();
}

function isGenerationStopped(err){ return err?.name === "GenerationStopped"; }

function stopGenerating(){
  if(!state.generating) return;
  readoutAbort();
  const reason = new Error("用户停止生成");
  reason.name = "GenerationStopped";
  state.generationAbort?.abort(reason);
  state.activeAbort?.abort(reason);
  syncSendButton();
}

function abortGeneration(message){
  readoutAbort();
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
    const text = partial ? partial + CHAT_STOPPED_SUFFIX : CHAT_STOPPED_NOTICE;
    setChatBody(message, text, {stopped:true});
    logExchange("assistant", {text, meta:{kind:"stopped",reasoning:message._reasoning}, status:"cancelled"});
  }else addAIMsg({body:"已停止。已完成的操作会保留。", meta:{kind:"stopped"}});
}

function finishGenerating(){
  releaseTaskForeground();
  state.generating = false;
  document.dispatchEvent(new Event('alongside:generation'));
  try{ editorAdapter.getPM()?.setWorkspaceLocked?.(false); }catch(e){ dlogErr('generation','正文解锁失败：'+(e?.message||e)); }
  /* 带同一个 GenerationStopped 命名原因：无 reason 的裸 abort 会让等待方把它当真失败（“继续处理未完成…”toast）而非用户停止 */
  if(state.activeAbort){ try{ const r=new Error("回合已结束"); r.name="GenerationStopped"; state.activeAbort.abort(r); }catch(e){} }
  state.activeAbort = null;
  state.generationAbort = null;
  syncSendButton();
  /* P2-4 补偿：生成期间工作区被换（session-switched 已更新 state.session 与
     workspaceGeneration，但 replace 型 restoreHistory 被 generating 守卫否决）。
     生成结束后补跑一次，线程 UI 追上新会话。
     动态 import：静态边（generation→sessions→turn-controls→outbox）会改变
     bundle 初始化顺序，实测劣化时序敏感的 tool-continuation 回归（10 次样本
     4/10→1/10）；补偿是罕见路径，冷加载无妨。 */
  if(Number.isInteger(state.generatingWorkspaceEpoch) && state.generatingWorkspaceEpoch !== state.workspaceGeneration){
    import('./sessions.js').then(m=>m.restoreHistory({replace:true})).catch(e=>{ dlogErr('generation','切换补偿 restoreHistory 失败（线程 UI 可能停留在旧会话）：'+(e?.message||e)); });
  }
  state.generatingWorkspaceEpoch = null;
}

export { abortGeneration, beginGenerating, finishGenerating, generationRead, isGenerationStopped, showGenerationStopped, stopGenerating };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get beginGenerating(){ return beginGenerating; },
  get finishGenerating(){ return finishGenerating; },
});
