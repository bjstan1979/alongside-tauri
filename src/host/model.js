// model: host-page module. See docs/host-modules.md for ownership and startup.
import { readNoteAgreement } from './agreement.js';
import { apiFetch } from './bridge.js';
import { firstChars } from './dom.js';
import { generationRead } from './generation.js';
import { dlogErr, dlogReq, dlogRes } from './logging.js';
import { cfg, compressionConfig, modelEndpoint, modelHeaders, modelMessages, modelThinkingParams } from './model-config.js';
import { buildSystemPrompt } from './prompts.js';
import historyProjection from '../../alongside-history.js';
import {acquireTaskForeground} from './task-session.js';
import {readCompanionMemory} from './companion-memory.js';
import { loadIdentity } from './identity.js';
import { createClientId, createNoteUid, state, workspaceScope } from './state.js';
import webContract from '../../alongside-web.js';
import { excludeBlockedTurn } from './context.js';
import {flushMessages} from './message-outbox.js';
const blockedError=()=>Object.assign(new Error('模型服务触发内容安全拦截。'),{code:'CONTENT_BLOCKED'});
/* 1.6.1 OAuth configs can still contain Gemini IDs; never send those to Responses. */
const isLegacyProvider=c=>['openai-oauth','antigravity'].includes(c?.provider)&&/^gemini[-.]/i.test(String(c?.model||''));
import { DISCUSSION_TOOLS } from './tool-runner.js';
import { TOOLS } from './tools.js';
import { referenceContext } from './references.js';
import { compact, wireMessages, MEMORY_RULE, contextClient } from './context.js';

/* 从数据库取当前会话的对话历史，转为多轮 messages */
async function fetchHistory(turns = 8, session = state.session, supplied = null){
  try{
    let data=supplied;
    if(!data){const res=await apiFetch('/api/messages?limit=500&turns='+turns+'&session='+encodeURIComponent(session));if(!res.ok)return [];data=await res.json();}
    return historyProjection.projectHistory(data.messages||[],state.docEpoch||0);
  }catch(e){if(supplied)throw e;return [];}
}

async function callRealAPI(userText, quote, onDelta, options = {}){
  if(!state.noteUid) state.noteUid = createNoteUid();
  const blockedScope={note_uid:state.noteUid,session:options.session||state.session},blockedTurn=state.activeTurn;
  const signal = options.signal || state.generationAbort?.signal;
  signal?.throwIfAborted();
  const requestCtrl = new AbortController();
  const cancel = () => requestCtrl.abort(signal.reason);
  signal?.addEventListener("abort", cancel, {once:true});
  state.activeAbort = requestCtrl;
  const releaseRequest = () => {
    signal?.removeEventListener("abort", cancel);
    if(state.activeAbort === requestCtrl) state.activeAbort = null;
  };
  let chatModel='',summaryModel='',summaryCompleted=false,chatStarted=false;
  try{
  await acquireTaskForeground();
  await flushMessages(options.session||state.session);
  const c = cfg();
  chatModel=c.model;
  if(!state.noteUid) state.noteUid = createNoteUid();
  const contextIdentity = workspaceScope.capture({revision:true});
  await generationRead(loadIdentity(), requestCtrl.signal);
  await generationRead(readCompanionMemory(), requestCtrl.signal);
  const agreement = await generationRead(readNoteAgreement(contextIdentity.noteUid), requestCtrl.signal);
  requestCtrl.signal.throwIfAborted();
  if(!contextIdentity.current())
    throw new Error("workspace context changed before request; retry");
  const materials=await generationRead(referenceContext(requestCtrl.signal),requestCtrl.signal);
  if(!contextIdentity.current())throw new Error('workspace context changed before reference request; retry');
  const freshPrompt = () => (options.readOnly ? "【本轮只读陪伴】用户邀请你一起想，不授权修改。只读工具可查证；不得更改正文、标题、笔记、约定或长期记忆。先接住他的意思，不擅自代写。\n\n" : "") + buildSystemPrompt(agreement)+materials;
  const sysPrompt=freshPrompt();
  const tools=options.noTools?[]:options.readOnly?TOOLS.filter(t=>DISCUSSION_TOOLS.has(t.function.name)):TOOLS;
  const client=contextClient(c,contextIdentity,options.session||state.session,requestCtrl.signal);
  await client.verify();
  let remainingSummaries=24;
  const reduce=async (messages,historyOnly=false)=>{
    try{
      const result=await compact({messages,tools,historyOnly,mode:'segments',maxOutput:Number(c.max_tokens)||16384,maxRounds:4,...(Number.isFinite(Number(c.contextWindow))&&Number(c.contextWindow)>0?{window:Number(c.contextWindow)}:{}),...(Number.isFinite(Number(c.compactAtRatio))?{ratio:Number(c.compactAtRatio)}:{}),...(Number.isFinite(Number(c.compactBudget))?{budget:Number(c.compactBudget)}:{}),...client,maxCalls:remainingSummaries,
        summaryCacheNamespace:client.summaryCacheNamespace(),
        summarize:async(input,settings)=>{
          remainingSummaries--;summaryModel=compressionConfig(c).model;
          try{return await client.summarize(input,settings);}
          catch(err){err.modelFailure={phase:'compression',model:summaryModel};throw err;}
        },onProgress:status=>options.onContextStatus?.(status||{phase:'summarize'})});
      if(result.calls>0)summaryCompleted=true;
      return result;
    }catch(err){
      if(err.summaryDiagnostic||err.code?.startsWith('SUMMARY_'))err.modelFailure={phase:'compression',model:summaryModel};
      throw err;
    }
    finally{options.onContextStatus?.(false);}
  };
  let history,activeTurnRemoved=false,viewVersion=null,viewLastId=null,poppedLast=null;
  if(options.historyOverride)history=options.historyOverride.slice();
  else{
    const snapshot=await client.load();client.ensure();
    // The active request is appended below, after historical compaction. Keep
    // its persisted rows beyond the saved watermark so a later safety block
    // can exclude the turn without discarding the completed historical view.
    if(!options.continuation&&blockedTurn){
      const first=snapshot.messages.find(m=>m.turn_id===blockedTurn);
      if(first){
        activeTurnRemoved=true;
        snapshot.messages=snapshot.messages.filter(m=>m.id<first.id);
        snapshot.last_id=first.id-1;
      }
    }
    viewVersion=snapshot.version;viewLastId=snapshot.last_id;
    const loaded=[...snapshot.history,...await fetchHistory(8,options.session||state.session,snapshot)];
    for(const m of loaded)if(m.role==='assistant'&&typeof m.content==='string')m.content=historyProjection.cleanAssistantTimeMetadata(m.content);
    // Cached tool errors must not revive block indices from an earlier document epoch.
    for(const m of loaded)if(m.role==='tool'&&typeof m.content==='string'&&m.content.includes('当前文档前12块')){
      try{const obj=JSON.parse(m.content);for(const k of ['error','summary'])if(typeof obj[k]==='string')obj[k]=obj[k].replace(/当前文档前12块[\s\S]*/,'旧正文索引已省略，请重新 read_workspace。');m.content=JSON.stringify(obj);}
      catch{m.content=m.content.replace(/当前文档前12块[\s\S]*/,'旧正文索引已省略，请重新 read_workspace。');}
    }
    const reduced=await reduce([{role:'system',content:sysPrompt+'\n'+MEMORY_RULE},...loaded],true);
    history=reduced.messages.slice(1);
    if(reduced.changed||snapshot.rebuilt){client.ensure();await client.save({version:viewVersion,last_id:viewLastId,messages:history});viewVersion++;client.ensure();}
  }
  requestCtrl.signal.throwIfAborted();
  if(!contextIdentity.current())
    throw new Error("workspace context changed before request; retry");
  if(!options.continuation&&!activeTurnRemoved){
    const last = history[history.length - 1];
    if(last?.role === "user" && typeof last.content==='string' && (last.content === userText || last.content.startsWith(userText+'\n【'))) poppedLast = history.pop();
  }
  const curPageIdx = (state.pageList || []).findIndex(p => p.page_id === state.pageId);
  const curPageNum = curPageIdx >= 0 ? curPageIdx + 1 : 1;
  const curPageTotal = Math.max(1, (state.pageList || []).length);
  const curPageTitle = curPageIdx >= 0 ? (state.pageList[curPageIdx]?.title || "") : "";
  const curNoteTitle = state.bookTitle || curPageTitle || "（未命名）";
  const workspaceLocTag = "【当前所在笔记与页（已实时同步；若与历史对话中的笔记或页不同，以本位置为准）】" + JSON.stringify({
    note_uid: state.noteUid,
    note_title: curNoteTitle,
    page_id: state.pageId || "page-1",
    page: curPageNum + "/" + curPageTotal,
    ...(curPageTitle ? { page_title: curPageTitle } : {}),
  }) + "\n";
  const contextMsg = workspaceLocTag + (quote ? "【本轮选区，仅供本轮请求】" + quote + "\n" : "") + "【当前用户请求，优先于全部历史】" + userText + (options.resume ? "\n" + options.resume.guidance : "");
  const contextText=contextMsg+(options.attachments?.length?'\n【本轮附带资料】'+JSON.stringify(options.attachments):'')+(options.sourceQuote?'\n【选区来自参考资料，不是笔记正文】'+JSON.stringify(options.sourceQuote):'');
  const userContent=options.referenceContent?.length?[{type:'text',text:contextText},...options.referenceContent]:contextText;
  /* 初始请求的对话基座（fetchHistory 结果 + 本轮请求消息）。工具续轮的 historyOverride
     会整体取代重新取史——不带基座，模型从第一个工具结果起就看不到任何前文（含它自己
     上一轮说过的话），实测表现为多轮工具后"失忆"、不知道当前请求所指。随 toolCalls
     返回给调用方，由初始 handleToolCalls 继承为 toolHistory 起点。 */
  const prepared=await reduce([{role:'system',content:sysPrompt+'\n'+MEMORY_RULE},...history,...(options.continuation?[]:[{role:'user',content:userContent}])]);
  client.ensure();
  if(prepared.changed&&!options.historyOverride&&!options.continuation&&viewVersion!==null){
    const tail=prepared.messages.at(-1);
    if(prepared.messages.length>=2&&tail?.role==='user'&&!tail._context){
      const compactedHistory=poppedLast?[...prepared.messages.slice(1,-1),poppedLast]:prepared.messages.slice(1,-1);
      await client.save({version:viewVersion,last_id:viewLastId,messages:compactedHistory});
      viewVersion++;
      client.ensure();
    }
  }
  const baseHistory=prepared.messages.slice(1);
  // Fetch the selected evidence through the visible, read-only tool loop before answering.
  if(options.resume && options.readOnly && !options.continuation && !options.noTools){
    const call=(name,args)=>({id:'resume-'+createClientId(),type:'function',function:{name,arguments:JSON.stringify(args)}});
    const source=options.resume.source;
    const toolCalls=[options.resume.review ? call('read_page',{review:true}) : call('read_workspace',{})];
    if(source){
      if(source.uid!==state.noteUid || (source.blockId && source.pageId!==state.pageId))throw new Error('笔记已切换，请重新打开接着想。');
      const earlier=options.resume.earlier;
      if(earlier && earlier.uid===source.uid && earlier.pageId===source.pageId && earlier.blockId===source.blockId)
        toolCalls.push(call('note_history',{action:'detail',id:earlier.id,note_uid:source.uid,block_id:source.blockId}));
      toolCalls.push(call('note_history',{action:'detail',id:source.id,note_uid:source.uid,...(source.blockId?{block_id:source.blockId}:{})}));
    }
    releaseRequest();
    return {toolCalls,body:'',baseHistory,reasoning:''};
  }
  // Exact-time requests deterministically enter the ordinary audited tool loop.
  // No provider-specific tool_choice support or guessed model arithmetic needed.
  if(!options.continuation&&!options.noTools&&historyProjection.isCurrentTimeQuestion(userText)){
    releaseRequest();return {toolCalls:[{id:'clock-'+createClientId(),type:'function',function:{name:'get_current_time',arguments:'{}'}}],body:'',baseHistory,reasoning:''};
  }
  await client.verify();
  dlogReq("callRealAPI", "start | stream=" + !!onDelta +
    " | model=" + c.model + " | provider=" + c.provider +
    " | sys=" + sysPrompt.length + " | history=" + history.length + "条 | user=" + contextMsg.length +
    " | text=" + JSON.stringify(firstChars(userText, 60)));
  // Context compaction can take time. Refresh the clock immediately before sending.
  prepared.messages[0].content=freshPrompt()+'\n'+MEMORY_RULE;
  const t0 = Date.now();
  chatStarted=true;
  const effectiveModel = isLegacyProvider(c) ? 'gpt-5.5' : c.model;
  const res = await apiFetch(modelEndpoint(c), {
    method: "POST",
    headers: modelHeaders(c),
    /* 响应头超时；流式正文另有空闲超时。慢供应商可在 alongside.cfg 里用 timeoutMs 调大。
       OCR：cfg 是本地旧数据不经桥端校验——钳到 [1s,1h]，防 typo（5/true）变成秒超时拖垮每轮 */
    timeoutMs: Math.min(3600000, Math.max(1000, Number(c.timeoutMs) || 180000)),
    signal: requestCtrl.signal,
    body: JSON.stringify({
      model: effectiveModel,
      ...modelThinkingParams(c),
      // OpenAI 兼容的 user 字段：桥端把它作为 Responses prompt_cache_key（见 alongside-openai-oauth.js）。
      user: 'alongside:'+(options.session||state.session),
      messages: modelMessages(c, wireMessages(prepared.messages)),
      ...(options.noTools ? {} : {tools:options.readOnly ? TOOLS.filter(t => DISCUSSION_TOOLS.has(t.function.name)) : TOOLS, tool_choice:"auto"}),
      /* 推理模型会把大量 token 花在思考上；4000 时常在 <think> 内部就 finish=length，
         导致可见内容为空。默认 16384，可在 alongside.cfg 里用 max_tokens 覆盖。 */
      max_tokens: Number(c.max_tokens) || 16384,
      temperature: 0.7,
      stream: !!onDelta,
    }),
  });
  dlogRes("callRealAPI", "HTTP " + res.status + " | " + ((Date.now()-t0)/1000).toFixed(1) + "s | " + res.headers.get("content-type"));
  if(!res.ok){
    const errBody = await res.text().catch(() => "");
    if(webContract.isContentBlocked(errBody))throw blockedError();
    if(c.provider === 'openai-oauth'||c.provider === 'antigravity'){
      let msg;try{msg=JSON.parse(errBody).error;}catch{}
      const err = new Error(typeof msg==='string'?msg:'OpenAI 模型请求失败（HTTP '+res.status+'）。');
      err.status=res.status;err.retrySafe=res.status===429; /* 与服务端 retrySafe 同口径，工具续轮自动退避重试用 */
      throw err;
    }
    dlogErr("callRealAPI", "HTTP " + res.status + " body: " + errBody.slice(0, 300));
    let parsed = null;
    try { parsed = JSON.parse(errBody); } catch {}
    const msg = typeof parsed?.error === 'string' && parsed.error ? parsed.error : "HTTP " + res.status;
    const err = new Error(msg);
    err.status=res.status;
    if(Number.isInteger(parsed?.upstream_status)) err.upstreamStatus = parsed.upstream_status;
    err.retrySafe=res.status===429 || parsed?.upstream_status===429; /* 429 限流可安全重试 */
    throw err;
  }
  if(!onDelta){
    const data = await res.json();
    requestCtrl.signal.throwIfAborted();
    const choice = data.choices?.[0] || {};
    if(webContract.isContentBlocked(data.error||choice.finish_reason))throw blockedError();
    const msg = choice.message || {};
    const reasoning = ((typeof msg.reasoning_content==='string'?msg.reasoning_content:typeof msg.reasoning==='string'?msg.reasoning:'')
      + [...(msg.content||'').matchAll(/<think>([\s\S]*?)(?:<\/think>|$)/g)].map(m=>m[1]).join('\n\n')).slice(0,64000);
    if(reasoning) options.onReasoning?.(reasoning);
    if(msg.tool_calls && msg.tool_calls.length){
      dlogRes("callRealAPI", "tool_calls: " + msg.tool_calls.map(t => t.function?.name).join(", "));
      const contentText = historyProjection.cleanAssistantTimeMetadata(stripThink(msg.content?.trim() || ""));
      releaseRequest();
      return { toolCalls: msg.tool_calls, body: contentText, baseHistory, reasoning };
    }
    releaseRequest();
    const body = historyProjection.cleanAssistantTimeMetadata(stripThink(msg.content?.trim() || "")) || emptyBodyNotice(choice.finish_reason);
    return { body, finishReason: choice.finish_reason || null, reasoning };
  }
  /* 流式：边收边剥 think，把可见增量交给 onDelta（需求2 的实时性基础） */
  /* 跨 chunk 安全的 <think> 剥离：标签可能被 chunk 边界切开（如 "<thi"+"nk>"），
     始终保留可能是标签前缀的尾缳到下一 chunk 再判定（修复思考内容泄漏 / 整条回复被吞） */
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let raw = "", inThink = false, visible = "", reasoning = "";
  /* reasoning 与正文同频合帧：每个 SSE delta 都全量 textContent 赋值（≤64KB）
     在深思考模型下每秒几十次，是流式主线程的另一热点；150ms 合帧，返回前冲刷。 */
  let reasoningFrame=null;
  const flushReasoning=()=>{reasoningFrame=null;options.onReasoning?.(reasoning);};
  const think = text => {
    if(typeof text!=='string'||!text||reasoning.length>=64000)return;
    reasoning=(reasoning+text).slice(0,64000);
    if(reasoningFrame===null)reasoningFrame=setTimeout(flushReasoning,150);
  };
  const tailLen = (s, tag) => {
    for(let l = Math.min(tag.length - 1, s.length); l > 0; l--)
      if(tag.startsWith(s.slice(-l))) return l;
    return 0;
  };
  const feed = chunk => {
    raw += chunk;
    let dirty = false;
    for(;;){
      if(inThink){
        const j = raw.indexOf("</think>");
        if(j === -1){const end=raw.length-tailLen(raw,"</think>");think(raw.slice(0,end));raw=raw.slice(end);break;}
        think(raw.slice(0,j));raw = raw.slice(j + 8); inThink = false; continue;
      }
      const i = raw.indexOf("<think>");
      if(i === -1){
        const keep = tailLen(raw, "<think>");
        if(raw.length > keep){ visible += raw.slice(0, raw.length - keep); dirty = true; }
        raw = raw.slice(raw.length - keep);
        break;
      }
      if(i > 0){ visible += raw.slice(0, i); dirty = true; }
      raw = raw.slice(i + 7); inThink = true;
    }
    if(dirty) onDelta(visible);
  };
  let buf2 = "", finishReason = null, sseChunks = 0, sseParseFails = 0, toolCalls = null, providerStreamError = null;
  let streamDone = false;
  const consumeSSELine = line => {
    line = line.trim();
    /* SSE 注释行（例如代理/模型的 : PROCESSING 心跳）不是错误，也不算模型进展。
       不能让它们刷新流式空闲计时器，否则上游永远只发心跳时会无限卡住。 */
    if(!line || line.startsWith(":") || !line.startsWith("data:")){
      if(line && !line.startsWith(":")) dlogErr("SSE", "非data行: " + line.slice(0, 120));
      return false;
    }
    const p = line.slice(5).trim();
    if(p === "[DONE]"){ streamDone = true; return true; }
    try{
      const j = JSON.parse(p);
      if(j.error){
        providerStreamError = webContract.isContentBlocked(j.code||j.error)?blockedError():new Error(typeof j.error==='string'?j.error:'模型流式生成失败');
        if(Number.isSafeInteger(j.status))providerStreamError.status=j.status;
        providerStreamError.retrySafe=j.retrySafe===true||j.status===429;
        return;
      }
      if(j.choices?.[0]?.finish_reason) finishReason = j.choices[0].finish_reason;
      const delta = j.choices?.[0]?.delta;
      think(typeof delta?.reasoning_content==='string'?delta.reasoning_content:delta?.reasoning);
      if(delta?.tool_calls){
        toolCalls = toolCalls || [];
        for(const tc of delta.tool_calls){
          const idx = tc.index != null ? tc.index : 0;
          if(!toolCalls[idx]) toolCalls[idx] = { function: { name: "", arguments: "" } };
          if(tc.id) toolCalls[idx].id = tc.id;
          if(tc.extra_content?.google) toolCalls[idx].extra_content = {google:tc.extra_content.google};
          if(tc.function?.name) toolCalls[idx].function.name += tc.function.name;
          if(tc.function?.arguments) toolCalls[idx].function.arguments += tc.function.arguments;
        }
      }
      const d = delta?.content;
      if(typeof d==='string' && d){ sseChunks++; feed(d); }
      // 空 choices、用量统计和空 delta 都不是生成进展。
      return !!(d || delta?.reasoning_content || delta?.reasoning || delta?.tool_calls?.length || j.choices?.[0]?.finish_reason);
    }catch(e){ sseParseFails++; dlogErr("SSE", "chunk解析失败#" + sseParseFails + ": " + p.slice(0, 120)); return false; }
  };
  const idleMs = Math.max(Number(options.streamIdleMs) || 60000, 1000);
  let lastMeaningfulAt = Date.now();
  try{
  while(true){
    let timer, packet;
    try{
      packet = await Promise.race([
        reader.read(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("stream timeout")), Math.max(0, idleMs - (Date.now() - lastMeaningfulAt))); }),
      ]);
    }catch(err){
      requestCtrl.abort(err);
      reader.cancel(err.message).catch(()=>{});
      throw err;
    }finally{ clearTimeout(timer); }
    const {done, value} = packet;
    requestCtrl.signal.throwIfAborted();
    if(done){
      buf2 += dec.decode();   // flush 解码器：多字节字符恰在流末尾被截时不再丢字
      if(buf2.trim()) consumeSSELine(buf2);   // 合法 SSE 可在无末尾换行时直接 EOF
      if(providerStreamError)throw providerStreamError;
      break;
    }
    buf2 += dec.decode(value, {stream:true});
    let nl;
    while((nl = buf2.indexOf("\n")) >= 0){
      if(consumeSSELine(buf2.slice(0, nl))) lastMeaningfulAt = Date.now();
      if(providerStreamError){requestCtrl.abort();throw providerStreamError;}
      buf2 = buf2.slice(nl + 1);
      if(streamDone) break;
    }
    // [DONE] 即协议终点，部分代理仍会保持 HTTP 连接。
    if(streamDone){ reader.cancel().catch(()=>{}); break; }
    if(Date.now() - lastMeaningfulAt >= idleMs){
      const err = new Error("stream timeout");
      requestCtrl.abort(err);
      reader.cancel(err.message).catch(()=>{});
      throw err;
    }
  }
  if(raw){ if(!inThink){ visible += raw; onDelta(visible); }else think(raw); raw = ""; }
  }finally{
    // Flush before resolving OR rejecting: stop/error handlers persist the last
    // reasoning snapshot, and no delayed callback may mutate a finished turn.
    if(reasoningFrame!==null){clearTimeout(reasoningFrame);flushReasoning();}
  }
  dlogRes("stream", "chunks=" + sseChunks + " | 解析失败=" + sseParseFails +
    " | finish=" + finishReason + " | visible=" + visible.length + "字 | raw=" + raw.length + "字" +
    (toolCalls ? " | tool_calls=" + toolCalls.length : "") +
    (visible.length === 0 ? " | 可见内容为空! raw=" + JSON.stringify(raw.slice(0,150)) : ""));
  if(webContract.isContentBlocked(finishReason))throw blockedError();
  const denseToolCalls = toolCalls ? toolCalls.filter(Boolean) : null;
  if(denseToolCalls && denseToolCalls.length){ releaseRequest(); return { toolCalls: denseToolCalls, body: historyProjection.cleanAssistantTimeMetadata(visible), finishReason, baseHistory, reasoning }; }
  let body = (visible || raw).replace(/<think>[\s\S]*?<\/think>/g, "").replace(/<think>[\s\S]*$/g, "").trim();
  body=historyProjection.cleanAssistantTimeMetadata(body);
  if(!body){
    /* finish=length：推理模型在 <think> 内部就用完了 max_tokens，可见内容自然为空。
     误报“模型返回为空”会误导用户；明确说明是截断并给出可行动作。 */
    body = emptyBodyNotice(finishReason);
    if(finishReason === "length") dlogErr("callRealAPI", "finish=length 截断（推理或输出超过 max_tokens），可见内容为空");
    else dlogErr("callRealAPI", "空回复! finish=" + finishReason + " raw=" + JSON.stringify(raw.slice(0,200)));
  }
  releaseRequest();
  return { body, finishReason, reasoning };
  }catch(err){
    // Fetch may report a generic AbortError while reading the body; retain the user's intent.
    if(signal?.aborted) throw signal.reason;
    if(chatStarted&&err&&typeof err==='object'&&!err.modelFailure)err.modelFailure={phase:'chat',model:chatModel,summaryCompleted,summaryModel};
    if(err.code==='CONTENT_BLOCKED'){
      try{await excludeBlockedTurn(blockedScope,blockedTurn);err.message='本轮被模型服务的内容安全机制拦截。原始记录仍保留，但本轮请求与工具资料已从后续自动上下文中隔离；没有重发被拒请求。你可以继续其他讨论。';}
      catch{err.message='本轮被内容安全机制拦截，隔离记录暂未保存成功。请恢复服务连接后再继续；不会自动重发被拒请求。';}
    }
    throw err;
  }finally{ releaseRequest(); }
}

/* 剥掉推理模型的思考标签（MiniMax-M3 等会输出 <think>…</think>） */
function stripThink(s){
  return s.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/<think>[\s\S]*$/g, "").trim();
}

/* 可见内容为空时的用户文案：length 截断与真正的空回复必须区分。 */
function emptyBodyNotice(finishReason){
  if(finishReason === "length")
    return "这次回复达到了模型输出长度上限，思考还没结束就被截断了。点击重发再试一次；如果反复出现，先把笔记拆短一点再让我处理。";
  return "（模型返回为空）";
}

export { callRealAPI, stripThink };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get fetchHistory(){ return fetchHistory; },
  get callRealAPI(){ return callRealAPI; },
});
