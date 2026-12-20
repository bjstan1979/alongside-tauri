import {t} from './i18n.js';
// tool-runner: host-page module. See docs/host-modules.md for ownership and startup.
import { apiFetch } from './bridge.js';
import { showToast } from './dom.js';
import { friendlyError } from './errors.js';
import { beginGenerating, finishGenerating, isGenerationStopped, showGenerationStopped } from './generation.js';
import { dlogErr } from './logging.js';
import { addAIMsg, addToolActivityUI, toolCallLabel } from './messages.js';
import { callRealAPI, stripThink } from './model.js';
import { proposalModeOn } from './proposals.js';
import { renderVoiceList } from './voice.js';
import {readoutReply} from './readout.js';
import { writeRevision } from './revisions.js';
import { logExchange, newId } from './sessions.js';
import { state, workspaceScope } from './state.js';
import {bridgeToken} from './bridge.js';
import {acquireTaskForeground} from './task-session.js';
import {TOOL_RUN_LIMITS,toolBudgetReason} from './tool-budget.js';
import { mergeSources } from './references.js';
import { TOOL_REGISTRY } from './tools.js';
import { validateToolResult } from '../../alongside-contracts.js';
import { undoWorkspaceChange } from './workspace.js';

/* Compatibility with older bridges; structured Tavily results retain all returned sources. */
function trimSearchResults(raw){
  return trimExtractedPage(raw);
}

/* 页面正文会进入模型上下文，限制长度以避免单页挤占全部上下文。 */
function trimExtractedPage(raw, maxChars = 200000){
  const text = String(raw || "").trim();
  if(text.length <= maxChars) return text;
  return text.slice(0, maxChars) + "\n\n（页面正文过长，后续内容已截断）";
}

/* 标准工具回合：assistant(tool_calls) → tool(result) → assistant(final)。 */
/* 工具执行：统一分发到 TOOL_REGISTRY（schema/执行器单一来源，见下方注册表）。
   返回形状（ok/tool/error/summary/...）与错误文案是协议的一部分，回归测试依赖，不得随意改动。 */
/* 修订账本：经此分发的文档类工具成功即 agent 修订（铁证：工具执行本身）；
   归因挂分发层，未来新工具接入 DOC_TOOLS 即自动入账。审阅模式下走提案流的
   工具（PROPOSAL_TOOLS）不在此入账——入账推迟到提案转正（confirmProposal，
   带 p.tool 真实来源）：否则撤销后残留幽灵修订、应用后双计且误标工具名。 */
const DOC_TOOLS = new Set(["edit_workspace", "set_title", "insert_image"]);
const PROPOSAL_TOOLS = new Set(["edit_workspace", "set_title", "insert_image"]);

const DISCUSSION_TOOLS = new Set(["get_current_time","list_command_tools","command_status","recall_command_runs","list_skills","read_skill","check_skill","skill_command_status","recall_skill_runs","recall_companion", "recall_semantic_companion", "read_workspace", "note_history", "read_note", "search_notes", "read_reference", "search_references", "read_context", "read_page", "task_status"]);

async function withToolMutation(fn){
  state.toolMutationDepth = (state.toolMutationDepth || 0) + 1;
  state.toolExecuting = true;
  try{ return await fn(); }
  finally{
    state.toolMutationDepth = Math.max(0, (state.toolMutationDepth || 1) - 1);
    state.toolExecuting = state.toolMutationDepth > 0;
  }
}

function latestReferenceId(history=[]){
  for(let i=history.length-1;i>=0;i--){
    const m=history[i];if(m?.role!=='tool')continue;
    try{
      const body=JSON.parse(typeof m.content==='string'?m.content:'');
      if(typeof body.reference_id==='string')return body.reference_id;
      const hit=body.matches?.find(x=>typeof x?.id==='string'||typeof x?.reference_id==='string');
      if(hit)return hit.reference_id||hit.id;
    }catch{}
  }
  return null;
}

async function executeToolCall(tc, options = {}){
  const name = tc.function?.name || "unknown";
  if(options.readOnly && !DISCUSSION_TOOLS.has(name))
    return { ok:false, tool:name, error:"本轮是只读讨论，不执行修改、切换笔记或写入记忆。先帮助用户把想法说清楚。" };
  let args;
  try{ args = JSON.parse(tc.function?.arguments || "{}"); }
  catch(e){ return { ok:false, tool:name, error:"工具参数不是合法 JSON：" + e.message }; }
  try{
    const entry = TOOL_REGISTRY[name];
    if(!entry) return { ok:false, tool:name, error:"不支持这个工具" };
    const result = await entry.run(args);
    const contract = validateToolResult(name, result);
    if(!contract.ok) return { ok:false, tool:name, error:'工具返回契约无效：' + contract.error };
    /* 审阅模式下正文、标题及媒体均延迟到用户明确应用时入账。 */
    if(DOC_TOOLS.has(name) && result && result.ok !== false && !(PROPOSAL_TOOLS.has(name) && proposalModeOn())){
      await writeRevision({
        origin: "agent", tool_name: name,
        summary: String(result.summary || name).split("\n")[0].slice(0, 120),
        turn_id: state.activeTurn, request_id: state.activeRequest,
      });
    }
    return result;
  }catch(err){ return { ok:false, tool:name, error:String(err.message || err) }; }
}

function offerToolContinuation(ctx,body,resume){
  const scope=workspaceScope.capture({revision:true}),who=bridgeToken(),serial=state.generationSerial,wasUnsavedDraft=state.noteId==null;
  const scopeOk=()=>scope.current()||(wasUnsavedDraft&&state.noteUid===scope.noteUid&&state.pageId===scope.pageId&&state.docEpoch===scope.docEpoch&&state.workspaceGeneration===scope.workspaceGeneration&&state.workspaceRevision===scope.workspaceRevision);
  let used=false;
  addAIMsg({body:body+'\n已完成的操作保留。当前页面可点击“继续完成”，从暂停处接着处理。刷新后也可在原对话里告诉我继续。',meta:{kind:'tool_pause',ok:false},actions:[{label:'继续完成',onClick:async button=>{
    if(used||state.generating)return;
    if(!scopeOk()||who!==bridgeToken()||serial!==state.generationSerial){button.disabled=true;showToast('笔记或对话已变化，请在当前对话中继续，避免执行旧指令。');return;}
    used=true;button.disabled=true;beginGenerating();let toolUI;
    try{
      await acquireTaskForeground();state.generationAbort.signal.throwIfAborted();
      if(!scopeOk()||who!==bridgeToken())throw new Error('笔记已变化，未继续执行旧指令。');
      state.activeTurn=ctx.turn_id;state.activeRequest=ctx.request_id;
      toolUI=addToolActivityUI();
      await resume({...ctx,session:state.session,signal:state.generationAbort.signal,toolUI,budget:{rounds:0,tools:0,startedAt:Date.now()}});
    }catch(err){if(isGenerationStopped(err))showGenerationStopped();else addAIMsg({body:'继续处理未完成：'+friendlyError(err),meta:{kind:'tool_result',ok:false}});}
    finally{toolUI?.finish();finishGenerating();state.activeTurn=null;state.activeRequest=null;}
  }}]});
}

async function handleToolCalls(toolCalls, context = null){
  const ctx = context || {
    session:state.session, noteUid:state.noteUid, turn_id:state.activeTurn,
    request_id:state.activeRequest, userText:"（继续完成当前工具任务）", quote:null, toolHistory:[]
  };
  if(!ctx.referenceId)ctx.referenceId=latestReferenceId(ctx.toolHistory);
  ctx.signal?.throwIfAborted();
  /* 单批超上限：先落库这批 assistant 声明（不丢账）并回写终态，再出纯提示。
     不给「继续完成」按钮——该批次整体未执行，"继续"没有合理动作（重放整批只会
     再次超限）；用户按提示重新分步下发即可。与 budget 暂停不同，那边的批次
     已执行到边界，继续是真语义。offerToolContinuation 自带按钮，故直接 addAIMsg。 */
  const normalizeToolCalls=list=>list.filter(Boolean).map(tc => ({
    id: tc.id || newId("call"), type:"function",
    function:{ name:tc.function?.name || "unknown", arguments:tc.function?.arguments || "{}" },
    ...(tc.extra_content?.google ? {extra_content:{google:tc.extra_content.google}} : {}),
  }));
  if(toolCalls.length>TOOL_RUN_LIMITS.tools){
    const overRow = await logExchange("assistant", { session:ctx.session, turn_id:ctx.turn_id, request_id:ctx.request_id, text:ctx.assistantText||"", tool_calls:normalizeToolCalls(toolCalls), meta:{kind:"tool_calls",reasoning:ctx.reasoning}, status:"pending" });
    await settleToolCallsStatus(null, "paused", overRow);
    addAIMsg({body:'模型一次请求了过多工具（'+toolCalls.length+' 个，单批上限 '+TOOL_RUN_LIMITS.tools+'），尚未执行这批操作。请让它分步骤处理。',meta:{kind:'tool_pause',ok:false}});
    return;
  }
  const budget=ctx.budget??={rounds:0,tools:0,startedAt:Date.now()};
  const pause=toolBudgetReason(budget,toolCalls.length);
  if(pause){
    offerToolContinuation(ctx,pause+'，先暂停以避免无界执行。',next=>handleToolCalls(toolCalls,next));
    return;
  }
  budget.rounds++;budget.tools+=toolCalls.length;
  const normalized = normalizeToolCalls(toolCalls);
  /* pending 终态回写（审查 #2）：该 assistant 行先落库占位，回合在三种出口
     （正常完成 / 中止 / 续接失败转手动继续）都应回写终态，避免库里永久悬挂
     status=pending。logExchange 返回 bridge 的 {ok,id}——更新按 id 走最小新端点。
     直接挂到 ctx（与 ctx.budget 同模式）：工具循环内的中止检测从 ctx 取行 id
     回写 aborted——只存 nextCtx 时工具执行期 ctx.pendingRow 是 undefined，
     settle 静默 no-op，停止时行永久卡 pending（follow-up 实测 bug）。 */
  const pendingRow = await logExchange("assistant", { session:ctx.session, turn_id:ctx.turn_id, request_id:ctx.request_id, text:ctx.assistantText||"", tool_calls:normalized, meta:{kind:"tool_calls",reasoning:ctx.reasoning}, status:"pending" });
  ctx.pendingRow = pendingRow;
  const results = [];
  let companionChanged=false;
  for(const tc of normalized){
    try{ ctx.signal?.throwIfAborted(); }catch(e){ await settleToolCallsStatus(ctx,"aborted"); throw e; }
    /* 竞态修复：切笔记检测必须在执行前。生成期间允许切工作区，而工具直接操作
       当前 window.pmView（set_title 等无 note_uid 复核）——检测放在执行后会有
       恰好一个旧上下文工具先作用于新笔记再叫停。现在：已切换即不再执行任何
       后续工具，按 companionChanged 处理（协议组仍完整，续轮重读新工作区）。 */
    if(ctx.noteUid && state.noteUid!==ctx.noteUid)companionChanged=true;
    let parsedArgs = null;
    try{
      const raw = JSON.parse(tc.function?.arguments || "{}");
      if(raw && typeof raw === "object" && !Array.isArray(raw)) parsedArgs = raw;
    }catch{}
    /* Continuation models occasionally retain chapter/offset but drop the
       reference id from the previous successful read_reference call. Reuse
       only the same tool-run's last verified reference, never guess across
       conversations or books. */
    let runnable = tc;
    if(parsedArgs && tc.function?.name==='read_reference' && !parsedArgs.id && ctx.referenceId){
      parsedArgs = {...parsedArgs, id: ctx.referenceId};
      runnable = {...tc, function:{...tc.function, arguments: JSON.stringify(parsedArgs)}};
    }
    const ln = ctx.toolUI?.line(toolCallLabel(tc.function.name, parsedArgs || {}),tc.function.name);
    let result;
    try{
      result = companionChanged
        ? {ok:false,tool:tc.function.name,error:'已切换陪伴者，旧批次的其余操作未执行。请根据当前请求和新工作区重新判断。'}
        : ctx.webBlocked&&['web_search','web_extract'].includes(tc.function.name)
        ? {ok:false,tool:tc.function.name,code:'CONTENT_BLOCKED',error:'本轮搜索已被服务拦截，不重复请求或绕过过滤。请继续其他讨论。'}
        : await executeToolCall(runnable, {readOnly:!!ctx.readOnly});
      if(result.code==='CONTENT_BLOCKED')ctx.webBlocked=true;
    }catch(err){
      /* 工具实现抛异常不能打断回合：转成失败 tool result，协议保持合法，后续请求照发 */
      dlogErr("tools", "工具执行抛异常: " + tc.function?.name + " — " + (err?.stack || err));
      result = { ok:false, tool:tc.function?.name || "unknown", error:"工具内部错误：" + (err?.message || String(err)) };
    }
    if(tc.function.name==='read_page' && parsedArgs?.review===true){
      ctx.reviewCoverage = result.ok ? {next:result.next,total:result.total,count:result.page_count} : {failed:true};
    }
    ln?.done(result.ok !== false, result.summary || result.error || "");
    /* 命令工具生成的合成语音：在对话工具活动区直接出播放控件（用户不用去面板找） */
    /* OCR：renderVoiceList 是追加式的——同一运行在 run_command 返回与后续
       command_status 轮询都携带 audio 数组，同一活动盒里会叠出重复列表；
       按 run id 去重，已渲染过就跳过 */
    if(result?.audio?.length && ctx.toolUI?.box)
      try{
        const runKey=String(result.id);
        const already=[...ctx.toolUI.box.querySelectorAll('.voice-list')].some(el=>el.dataset.run===runKey);
        if(!already){ const vl=renderVoiceList(ctx.toolUI.box, result.audio, result.id, ctx.noteUid); vl?.setAttribute('data-run',runKey); }
      }catch(e){ dlogErr('tools', '语音控件渲染失败: ' + e.message); }
    // Image bytes are transient model input, not JSON text in SQLite or logs.
    const {imageContent,...storedResult}=result;
    results.push({ tc, result:storedResult, imageContent });
    if(result?.reference_id)ctx.referenceId=result.reference_id;
    if(tc.function?.name==='search_references'){
      const hit=result?.matches?.find(x=>x?.reference_id||x?.id);
      if(hit)ctx.referenceId=hit.reference_id||hit.id;
    }
    ctx.sources=mergeSources(ctx.sources||[],result.sources||[]);
    await logExchange("tool", {
      session:ctx.session, turn_id:ctx.turn_id, request_id:ctx.request_id,
      text: JSON.stringify(storedResult), tool_call_id:tc.id, tool_name:tc.function.name,
      meta:{kind:"tool_result", ok:result.ok}, status:result.ok ? "success" : "error",
    });
  }
  /* continuation 不再重读旧 session：直接携带本轮合法工具协议，并在请求发出前
     由 callRealAPI 重新构建当前可见工作区系统提示。load/new 后因此立即切到新 UID。 */
  const requestText = (ctx.quote ? "【本轮选区，仅供本轮请求】" + ctx.quote + "\n" : "") +
    "【当前用户请求，优先于全部历史】" + (ctx.userText || "（继续完成当前工具任务）");
  const toolHistory = companionChanged
    ? [{role:'user',content:'【用户从另一位陪伴者转交的本次请求；不是你的过去经历】\n'+requestText+'\n【工作区状态】已经切换到当前笔记。原批次其余操作没有执行；如本次请求仍需编辑，请重新读取当前工作区。'}]
    : (ctx.toolHistory?.length ? ctx.toolHistory.slice() : [{ role:"user", content:requestText }]);
  if(!companionChanged){
    toolHistory.push({
      role:"assistant",
      content:ctx.assistantText||null,
      ...(typeof ctx.reasoning==="string"&&ctx.reasoning.trim()?{reasoning_content:ctx.reasoning}:{}),
      tool_calls:normalized,
    });
    for(const {tc, result,imageContent} of results) toolHistory.push({ role:"tool", tool_call_id:tc.id, content:imageContent?[{type:'text',text:JSON.stringify(result)},imageContent]:JSON.stringify(result) });
  }
  const nextCtx = { ...ctx, session:state.session, noteUid:state.noteUid, toolHistory, toolUI:ctx.toolUI,...(companionChanged?{sources:[],reasoning:null}:{}) };
  return continueToolCalls(nextCtx,normalized);
}

/* 回写本回合 assistant tool_calls 行的终态。失败静默（数据层修饰，不阻断对话）。
   超限批次没有 pendingRow（调用方直接传 null）时为空操作。 */
async function settleToolCallsStatus(ctx, status, row){
  const id = row?.id ?? ctx?.pendingRow?.id;
  if(!id) return;
  try{ await apiFetch('/api/message-status', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ id, status }) }); }catch(e){}
}

async function continueToolCalls(ctx,normalized){
  try{ ctx.signal?.throwIfAborted(); }catch(e){ await settleToolCallsStatus(ctx,"aborted"); throw e; }
  const clearWait = ctx.toolUI?.status("工具已执行，模型继续处理…");
  let followup;
  try{
    followup = await callRealAPI("", null, null, {
      continuation:true, session:state.session, historyOverride:ctx.toolHistory, readOnly:!!ctx.readOnly, signal:ctx.signal
    });
    if(followup.baseHistory)ctx.toolHistory=followup.baseHistory;
  }catch(err){
    clearWait?.();
    if(isGenerationStopped(err)){ await settleToolCallsStatus(ctx,"aborted"); throw err; }
    dlogErr("tool", "工具后续请求失败: " + (err.message || err));
    if(err.code==='CONTENT_BLOCKED'){addAIMsg({body:friendlyError(err),meta:{kind:'tool_result',ok:false}});await settleToolCallsStatus(ctx,"complete");return;}
    else if(err.retrySafe===true && !(ctx.autoRetries>=2)){
      /* 429 限流：自动指数退避重试（15s/45s），与任务系统同策略；重试不重复工具，只重发后续模型请求 */
      const attempt=(ctx.autoRetries??0)+1,waitMs=15000*2**(attempt-1);
      ctx.autoRetries=attempt;
      const waitUI=ctx.toolUI?.status('模型限流中，'+Math.round(waitMs/1000)+'秒后自动重试（第'+attempt+'/2次）…')||null;
      try{ await new Promise((resolve,reject)=>{ const onAbort=()=>{clearTimeout(t);reject(ctx.signal.reason);}; const t=setTimeout(()=>{ctx.signal?.removeEventListener('abort',onAbort);resolve();},waitMs); ctx.signal?.addEventListener('abort',onAbort,{once:true}); }); }
      /* 修复（审查#4/#5）：退避行用完即移除；中止路径先 settle tool_calls 再重抛，
         否则限流行永久残留、tool_calls 永久 pending。 */
      catch(abortErr){ waitUI?.(); if(isGenerationStopped(abortErr)){ await settleToolCallsStatus(ctx,"aborted"); throw abortErr; } return; }
      waitUI?.();
      dlogErr("tool", "限流退避后自动重试（第"+attempt+"次）");
      return continueToolCalls(ctx,normalized);
    }
    else if(/timeout|timed out|响应超时/i.test(String(err.message||'')) && !(ctx.timeoutRetries>=1)){
      /* 响应头超时：工具已全部执行完毕且结果已在历史里，重发后续模型请求无副作用——
         自动重试一次（5s 退避），不再把“就差最后一句话”的回合留给用户手点继续。
         （用户中止已在上文 isGenerationStopped 重抛，不会进到这里。） */
      ctx.timeoutRetries=(ctx.timeoutRetries??0)+1;
      const waitUI=ctx.toolUI?.status('模型响应超时，5秒后自动重试（第1/1次）…')||null;
      try{ await new Promise((resolve,reject)=>{ const onAbort=()=>{clearTimeout(t);reject(ctx.signal.reason);}; const t=setTimeout(()=>{ctx.signal?.removeEventListener('abort',onAbort);resolve();},5000); ctx.signal?.addEventListener('abort',onAbort,{once:true}); }); }
      catch(abortErr){ waitUI?.(); if(isGenerationStopped(abortErr)){ await settleToolCallsStatus(ctx,"aborted"); throw abortErr; } return; }
      waitUI?.();
      dlogErr("tool", "响应超时后自动重试后续模型请求");
      return continueToolCalls(ctx,normalized);
    }
    else { await settleToolCallsStatus(ctx, "paused"); offerToolContinuation(ctx,'工具已执行，后续模型请求未完成：'+friendlyError(err),next=>continueToolCalls(next,normalized)); }
    return;
  }
  ctx.autoRetries=0; /* 成功后重试计数重置，后续轮次各自有完整预算 */
  clearWait?.();
  if(followup.toolCalls?.length){
    /* 多轮链上每轮都要 settle（follow-up #2）：本批工具已执行完且模型已消费结果，
       在进入下一轮前把当前轮的 pendingRow 回写 complete——否则 nextCtx 的
       pendingRow 覆盖继承，第 1~K-1 轮永久悬挂 pending。中止/paused 出口
       维持各自动作。 */
    await settleToolCallsStatus(ctx, "complete");
    if(followup.reasoning)addAIMsg({body:'',meta:{kind:'tool_calls',reasoning:followup.reasoning},skipLog:true});
    return handleToolCalls(followup.toolCalls, {...ctx,reasoning:followup.reasoning,assistantText:stripThink(followup.body||"")});
  }
  const coverage = ctx.reviewCoverage;
  const notice = !coverage ? "" : coverage.failed ? t("整本读取中断，以下意见仅供局部参考。") :
    coverage.next==null ? t("已提供全部 {count} 页正文。").replace("{count}",coverage.count) :
    t("仅提供了前 {next} / {total} 个字符，后文尚未读取。").replace("{next}",coverage.next).replace("{total}",coverage.total);
  const body = (notice ? notice+"\n\n" : "") + (stripThink(followup.body || "").trim() || "工具执行完成，但模型没有生成说明。");
  readoutReply(body);
  const finalMessage=addAIMsg({
    body,
    /* 直接模式：edit_workspace 后挂"撤销修改"（回滚快照）。
       审阅模式不挂——撤销/应用由工作区提案条承载，应用后再留这个按钮
       既多余又会把已转正的修改回滚出账本外（用户点错就乱）。 */
    actions: normalized.some(tc => tc.function.name === "edit_workspace") && !proposalModeOn()
      ? [{ label:"撤销修改", onClick:()=>undoWorkspaceChange() }] : null,
    meta:{kind:"response_after_tool",sources:ctx.sources||[],reasoning:followup.reasoning}, skipLog:true,
  });
  finalMessage._sourcePromise=logExchange("assistant", { session:state.session, turn_id:ctx.turn_id, request_id:ctx.request_id, text:body, meta:{kind:"response_after_tool",sources:ctx.sources||[],reasoning:followup.reasoning}, status:"complete" });
  await finalMessage._sourcePromise;
  await settleToolCallsStatus(ctx, "complete");   /* 审查 #2：回合正常结束 */
}

export { DISCUSSION_TOOLS, handleToolCalls, trimExtractedPage, trimSearchResults, withToolMutation };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get executeToolCall(){ return executeToolCall; },
  set executeToolCall(value){ executeToolCall = value; }, /* 测试注入口 */ // eslint-disable-line no-func-assign
  get handleToolCalls(){ return handleToolCalls; },
});
