// tool-runner: host-page module. See docs/host-modules.md for ownership and startup.
import { showToast } from './dom.js';
import { friendlyError } from './errors.js';
import { finishGenerating, isGenerationStopped } from './generation.js';
import { dlogErr } from './logging.js';
import { addAIMsg, toolCallLabel } from './messages.js';
import { callRealAPI, stripThink } from './model.js';
import { proposalModeOn } from './proposals.js';
import { writeRevision } from './revisions.js';
import { logExchange, newId } from './sessions.js';
import { state } from './state.js';
import { mergeSources } from './references.js';
import { TOOL_REGISTRY } from './tools.js';
import { undoWorkspaceChange } from './workspace.js';

/* 精简搜索结果：最多4条、每条250字。
   完整新闻聚合页（多条政治敏感词条共现）会触发 MiniMax 审核 422。 */
function trimSearchResults(raw){
  const lines = String(raw || "").split("\n");
  const entries = [];
  let current = [];
  for(const l of lines){
    if(l.startsWith("### ") && current.length){ entries.push(current); current = [l]; }
    else current.push(l);
  }
  if(current.length) entries.push(current);
  const out = [];
  if(entries.length){ out.push(entries[0].join("\n")); }   // 头部统计行
  let count = 0;
  for(let i = 1; i < entries.length && count < 4; i++){
    out.push(entries[i].slice(0, 8).join("\n").slice(0, 250));
    count++;
  }
  if(entries.length > 5) out.push("（其余 " + (entries.length - 1 - count) + " 条结果已省略）");
  return out.join("\n");
}

/* 页面正文会进入模型上下文，限制长度以避免单页挤占全部上下文。 */
function trimExtractedPage(raw, maxChars = 24000){
  const text = String(raw || "").trim();
  if(text.length <= maxChars) return text;
  return text.slice(0, maxChars) + "\n\n（页面正文过长，后续内容已截断）";
}

/* 标准工具回合：assistant(tool_calls) → tool(result) → assistant(final)。 */
/* 工具执行：统一分发到 TOOL_REGISTRY（schema/执行器单一来源，见下方注册表）。
   返回形状（ok/tool/error/summary/...）与错误文案是协议的一部分，回归测试依赖，不得随意改动。 */
/* 修订账本：经此分发的文档类工具成功即 agent 修订（铁证：工具执行本身）；
   归因挂分发层，未来新工具接入 DOC_TOOLS 即自动入账 */
const DOC_TOOLS = new Set(["edit_workspace", "update_note_section", "set_title", "insert_image"]);

const DISCUSSION_TOOLS = new Set(["read_workspace", "note_history", "read_note", "search_notes", "read_reference", "search_references", "read_context"]);

async function withToolMutation(fn){
  state.toolMutationDepth = (state.toolMutationDepth || 0) + 1;
  state.toolExecuting = true;
  try{ return await fn(); }
  finally{
    state.toolMutationDepth = Math.max(0, (state.toolMutationDepth || 1) - 1);
    state.toolExecuting = state.toolMutationDepth > 0;
  }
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
    /* 审阅模式下 edit_workspace 不在此入账——由提案【应用】时入账（applyProposal）；
       set_title/insert_image 无预览语义仍即时入账 */
    if(DOC_TOOLS.has(name) && name !== 'update_note_section' && result && !result.pendingReview && result.ok !== false && !(name === "edit_workspace" && proposalModeOn())){
      await writeRevision({
        origin: "agent", tool_name: name,
        summary: String(result.summary || name).split("\n")[0].slice(0, 120),
        turn_id: state.activeTurn, request_id: state.activeRequest,
      });
    }
    return result;
  }catch(err){ return { ok:false, tool:name, error:String(err.message || err) }; }
}

async function handleToolCalls(toolCalls, depth = 0, context = null){
  const ctx = context || {
    session:state.session, noteUid:state.noteUid, turn_id:state.activeTurn,
    request_id:state.activeRequest, userText:"（继续完成当前工具任务）", quote:null, toolHistory:[]
  };
  ctx.signal?.throwIfAborted();
  if(depth > 5){
    showToast("工具连续回合过多，先停在这里，你可以继续补充指令");
    dlogErr("tools", "工具回合深度超过 5，停止继续执行");
    return;
  }
  const normalized = toolCalls.map(tc => ({
    id: tc.id || newId("call"), type:"function",
    function:{ name:tc.function?.name || "unknown", arguments:tc.function?.arguments || "{}" },
    ...(tc.extra_content?.google ? {extra_content:{google:tc.extra_content.google}} : {}),
  }));
  await logExchange("assistant", { session:ctx.session, turn_id:ctx.turn_id, request_id:ctx.request_id, text:"", tool_calls:normalized, meta:{kind:"tool_calls",reasoning:ctx.reasoning}, status:"pending" });
  const results = [];
  for(const tc of normalized){
    ctx.signal?.throwIfAborted();
    let args = {};
    try{ args = JSON.parse(tc.function?.arguments || "{}"); }catch(e){}
    const ln = ctx.toolUI?.line(toolCallLabel(tc.function.name, args));
    let result;
    try{
      result = await executeToolCall(tc, {readOnly:!!ctx.readOnly});
    }catch(err){
      /* 工具实现抛异常不能打断回合：转成失败 tool result，协议保持合法，后续请求照发 */
      dlogErr("tools", "工具执行抛异常: " + tc.function?.name + " — " + (err?.stack || err));
      result = { ok:false, tool:tc.function?.name || "unknown", error:"工具内部错误：" + (err?.message || String(err)) };
    }
    ln?.done(result.ok !== false, result.summary || result.error || "");
    // Image bytes are transient model input, not JSON text in SQLite or logs.
    const {imageContent,...storedResult}=result;
    results.push({ tc, result:storedResult, imageContent });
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
  const toolHistory = (ctx.toolHistory?.length ? ctx.toolHistory.slice() : [{ role:"user", content:requestText }]);
  toolHistory.push({ role:"assistant", content:null, tool_calls:normalized });
  for(const {tc, result,imageContent} of results) toolHistory.push({ role:"tool", tool_call_id:tc.id, content:imageContent?[{type:'text',text:JSON.stringify(result)},imageContent]:JSON.stringify(result) });
  const nextCtx = { ...ctx, session:state.session, noteUid:state.noteUid, toolHistory, toolUI:ctx.toolUI };
  ctx.signal?.throwIfAborted();
  const clearWait = ctx.toolUI?.status("工具已执行，模型继续处理…");
  let followup;
  try{
    followup = await callRealAPI("", null, null, {
      continuation:true, session:state.session, historyOverride:toolHistory, readOnly:!!ctx.readOnly, signal:ctx.signal
    });
    if(followup.baseHistory)nextCtx.toolHistory=followup.baseHistory;
  }catch(err){
    clearWait?.();
    if(isGenerationStopped(err)) throw err;
    dlogErr("tool", "工具后续请求失败: " + (err.message || err));
    addAIMsg({ body: "工具已执行，但模型后续响应失败：" + friendlyError(err), meta:{kind:"tool_result", ok:false} });
    finishGenerating();
    return;
  }
  clearWait?.();
  if(followup.toolCalls?.length){
    if(followup.reasoning)addAIMsg({body:'',meta:{kind:'tool_calls',reasoning:followup.reasoning},skipLog:true});
    return handleToolCalls(followup.toolCalls, depth + 1, {...nextCtx,reasoning:followup.reasoning});
  }
  const body = stripThink(followup.body || "").trim() || "工具执行完成，但模型没有生成说明。";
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
}

export { DISCUSSION_TOOLS, handleToolCalls, trimExtractedPage, trimSearchResults, withToolMutation };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get executeToolCall(){ return executeToolCall; },
  set executeToolCall(value){ executeToolCall = value; },
  get handleToolCalls(){ return handleToolCalls; },
});
