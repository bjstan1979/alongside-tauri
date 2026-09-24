// model: host-page module. See docs/host-modules.md for ownership and startup.
import { readNoteAgreement } from './agreement.js';
import { apiFetch } from './bridge.js';
import { firstChars } from './dom.js';
import { generationRead } from './generation.js';
import { dlogErr, dlogReq, dlogRes } from './logging.js';
import { cfg, modelEndpoint, modelHeaders, modelMessages, modelThinkingParams } from './model-config.js';
import { buildSystemPrompt } from './prompts.js';
import { loadIdentity } from './identity.js';
import { createNoteUid, state, workspaceScope } from './state.js';
import webContract from '../../alongside-web.js';
import { excludeBlockedTurn } from './context.js';
import {flushMessages} from './message-outbox.js';
const blockedError=()=>Object.assign(new Error('模型服务触发内容安全拦截。'),{code:'CONTENT_BLOCKED'});
import { DISCUSSION_TOOLS } from './tool-runner.js';
import { TOOLS } from './tools.js';
import { referenceContext } from './references.js';
import { compact, wireMessages, MEMORY_RULE, contextClient } from './context.js';

/* 从数据库取当前会话的对话历史，转为多轮 messages */
async function fetchHistory(turns = 8, session = state.session, supplied = null){
  try{
    let data=supplied;
    if(!data){const res = await apiFetch("/api/messages?limit=500&turns=" + turns + "&session=" + encodeURIComponent(session));
      if(!res.ok) return [];data=await res.json();}
    const out = [];
    /* 协议完整性：assistant(tool_calls) 必须与其全部 tool 回复相邻成组，
       否则 OpenAI 兼容接口 400。残缺的工具回合（如 tool 消息落库失败）整体丢弃，
       保证拼出的序列永远合法（修复：此前 user 消息可插进工具回合中间）。
       运行中的工具回合用 round 缓冲，收齐全部回复才入 out。 */
    let round = null;   // { entries: [...], need: Set(tool_call_id) }
    const flushRound = () => { if(round){ if(!round.need.size) out.push(...round.entries); round = null; } };   // 残缺回合（need 未清空）整体丢弃
    for(const m of (data.messages || [])){
      if(m.role === "assistant" && m.tool_calls_json){
        flushRound();
        try{
          const tcs = JSON.parse(m.tool_calls_json);
          tcs.forEach((t, idx) => { if(!t.id) t.id = "synth-" + idx; });
          round = { entries: [{ role: "assistant", content: m.text || null, tool_calls: tcs }], need: new Set(tcs.map(t => t.id)) };
        }catch(e){}
        continue;
      }
      if(m.role === "tool" && m.tool_call_id && round && round.need.has(m.tool_call_id)){
        let content = m.text || "{}";
        /* 旧代际的工具结果内嵌着当时文档的块索引（自愈机制），对当前文档是毒药：
           实测模型会从历史错误里抄过期 id（文档重建后 BN 重生成全部 id）。
           旧代际一律把索引替换成过期声明；当前代际保留（同轮重试依赖它）。 */
        let toolMeta = null;
        try{ toolMeta = m.meta ? JSON.parse(m.meta) : null; }catch(e){}
        if((toolMeta?.epoch ?? 0) < (state.docEpoch || 0) && /当前文档前12块/.test(content)){
          const notice = "。（该结果来自文档被整体重建之前，其中块 id 已全部失效并省略；当前块索引只以本轮系统提示快照为准）";
          try{
            const obj = JSON.parse(content);
            for(const k of ["error", "summary"])
              if(typeof obj[k] === "string" && obj[k].includes("当前文档前12块"))
                obj[k] = obj[k].replace(/。?当前文档前12块：[\s\S]*$/, notice);
            content = JSON.stringify(obj);
          }catch(e){ content = content.replace(/。?当前文档前12块：[\s\S]*$/, notice); }
        }
        round.entries.push({ role: "tool", tool_call_id: m.tool_call_id, content });
        round.need.delete(m.tool_call_id);
        if(!round.need.size) flushRound();
        continue;
      }
      // 任何其它消息都终结未完成的工具回合（残缺组整体丢弃，不进模型历史）
      flushRound();
      if(m.role === "user" && m.text){
        let meta={};try{meta=JSON.parse(m.meta||'{}');}catch{}
        const attached=(meta.attachments||[]).map(r=>({id:r.id,title:r.title,kind:r.kind}));
        const sources=(meta.sources||[]).map(r=>({id:r.id,title:r.title,chapter:r.chapter,block:r.block}));
        out.push({ role: "user", content: m.text+(meta.page_id?'\n【当时所在笔记页，非当前页指令】'+JSON.stringify({page_id:meta.page_id,page:meta.page_number}):'')+(attached.length?'\n【当时附带的资料；图片需 read_reference 重新读取】'+JSON.stringify(attached):'')+(sources.length||m.quote?'\n【当时的原文引用】'+(sources.length?JSON.stringify(sources)+'\n':'')+(m.quote||''):'') }); continue;
      }
      if(m.role === "assistant" && m.text){
        let meta = null;
        try{ meta = m.meta ? JSON.parse(m.meta) : null; }catch(e){}
        // proactive_comment（停顿评论）是固定规则文案，用户没说过话时凭空出现，不进真模型历史；
        // 无 kind 的 meta（现在恒有 epoch 字段）等同没有身份标记，同样不进
        if(meta?.kind === "tool_claim" || meta?.kind === "proactive_comment" || meta?.ok === false || !meta?.kind) continue;
        out.push({ role: "assistant", content: m.text });
      }
    }
    flushRound();
    return out;
  }catch(e){ if(supplied)throw e;return []; }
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
  try{
  await flushMessages(options.session||state.session);
  const c = cfg();
  if(!state.noteUid) state.noteUid = createNoteUid();
  const contextIdentity = workspaceScope.capture({revision:true});
  await generationRead(loadIdentity(), requestCtrl.signal);
  const agreement = await generationRead(readNoteAgreement(contextIdentity.noteUid), requestCtrl.signal);
  requestCtrl.signal.throwIfAborted();
  if(!contextIdentity.current())
    throw new Error("workspace context changed before request; retry");
  const materials=await generationRead(referenceContext(requestCtrl.signal),requestCtrl.signal);
  if(!contextIdentity.current())throw new Error('workspace context changed before reference request; retry');
  const sysPrompt = (options.readOnly ? "【本轮只读陪伴】用户邀请你一起想，不授权修改。只读工具可查证；不得更改正文、标题、笔记、约定或长期记忆。先接住他的意思，不擅自代写。\n\n" : "") + buildSystemPrompt(agreement)+materials;
  const tools=options.noTools?[]:options.readOnly?TOOLS.filter(t=>DISCUSSION_TOOLS.has(t.function.name)):TOOLS;
  const client=contextClient(c,contextIdentity,options.session||state.session,requestCtrl.signal);
  let remainingSummaries=12;
  const reduce=async messages=>{
    try{return await compact({messages,tools,maxOutput:Number(c.max_tokens)||16384,...client,maxCalls:remainingSummaries,
      summarize:input=>{remainingSummaries--;return client.summarize(input);},onProgress:()=>options.onContextStatus?.(true)});}
    finally{options.onContextStatus?.(false);}
  };
  let history;
  if(options.historyOverride)history=options.historyOverride.slice();
  else{
    const snapshot=await client.load();client.ensure();
    const loaded=[...snapshot.history,...await fetchHistory(8,options.session||state.session,snapshot)];
    // Cached tool errors must not revive block indices from an earlier document epoch.
    for(const m of loaded)if(m.role==='tool'&&typeof m.content==='string'&&m.content.includes('当前文档前12块')){
      try{const obj=JSON.parse(m.content);for(const k of ['error','summary'])if(typeof obj[k]==='string')obj[k]=obj[k].replace(/当前文档前12块[\s\S]*/,'旧正文索引已省略，请重新 read_workspace。');m.content=JSON.stringify(obj);}
      catch{m.content=m.content.replace(/当前文档前12块[\s\S]*/,'旧正文索引已省略，请重新 read_workspace。');}
    }
    const reduced=await reduce([{role:'system',content:sysPrompt+'\n'+MEMORY_RULE},...loaded]);
    history=reduced.messages.slice(1);
    if(reduced.changed||snapshot.rebuilt){client.ensure();await client.save({version:snapshot.version,last_id:snapshot.last_id,messages:history});client.ensure();}
  }
  requestCtrl.signal.throwIfAborted();
  if(!contextIdentity.current())
    throw new Error("workspace context changed before request; retry");
  if(!options.continuation){
    const last = history[history.length - 1];
    if(last?.role === "user" && (last.content === userText || ((quote||options.attachments?.length||options.sourceQuote||state.pageList.length>1) && last.content.startsWith(userText+'\n【')))) history.pop();
  }
  const contextMsg = (quote ? "【本轮选区，仅供本轮请求】" + quote + "\n" : "") + "【当前用户请求，优先于全部历史】" + userText;
  const contextText=contextMsg+(options.attachments?.length?'\n【本轮附带资料】'+JSON.stringify(options.attachments):'')+(options.sourceQuote?'\n【选区来自参考资料，不是笔记正文】'+JSON.stringify(options.sourceQuote):'');
  const userContent=options.referenceContent?.length?[{type:'text',text:contextText},...options.referenceContent]:contextText;
  /* 初始请求的对话基座（fetchHistory 结果 + 本轮请求消息）。工具续轮的 historyOverride
     会整体取代重新取史——不带基座，模型从第一个工具结果起就看不到任何前文（含它自己
     上一轮说过的话），实测表现为多轮工具后"失忆"、不知道当前请求所指。随 toolCalls
     返回给调用方，由初始 handleToolCalls 继承为 toolHistory 起点。 */
  const prepared=await reduce([{role:'system',content:sysPrompt+'\n'+MEMORY_RULE},...history,...(options.continuation?[]:[{role:'user',content:userContent}])]);
  client.ensure();
  const baseHistory=prepared.messages.slice(1);
  dlogReq("callRealAPI", "start | stream=" + !!onDelta +
    " | sys=" + sysPrompt.length + " | history=" + history.length + "条 | user=" + contextMsg.length +
    " | text=" + JSON.stringify(firstChars(userText, 60)));
  const t0 = Date.now();
  const res = await apiFetch(modelEndpoint(c), {
    method: "POST",
    headers: modelHeaders(c),
    timeoutMs: 180000,   // 响应头超时；流式正文另有空闲超时
    signal: requestCtrl.signal,
    body: JSON.stringify({
      model: c.model,
      ...modelThinkingParams(c),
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
    if(c.provider === 'antigravity'){
      let msg;try{msg=JSON.parse(errBody).error;}catch{}
      throw new Error(typeof msg==='string'?msg:'Google 模型请求失败（HTTP '+res.status+'）。');
    }
    dlogErr("callRealAPI", "HTTP " + res.status + " body: " + errBody.slice(0, 300));
    throw new Error("HTTP " + res.status);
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
      const contentText = stripThink(msg.content?.trim() || "");
      releaseRequest();
      return { toolCalls: msg.tool_calls, body: contentText, baseHistory, reasoning };
    }
    releaseRequest();
    const body = stripThink(msg.content?.trim() || "") || emptyBodyNotice(choice.finish_reason);
    return { body, finishReason: choice.finish_reason || null, reasoning };
  }
  /* 流式：边收边剥 think，把可见增量交给 onDelta（需求2 的实时性基础） */
  /* 跨 chunk 安全的 <think> 剥离：标签可能被 chunk 边界切开（如 "<thi"+"nk>"），
     始终保留可能是标签前缀的尾缳到下一 chunk 再判定（修复思考内容泄漏 / 整条回复被吞） */
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let raw = "", inThink = false, visible = "", reasoning = "";
  const think = text => {
    if(typeof text!=='string'||!text||reasoning.length>=64000)return;
    reasoning=(reasoning+text).slice(0,64000);options.onReasoning?.(reasoning);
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
  const consumeSSELine = line => {
    line = line.trim();
    if(!line.startsWith("data:")) { if(line) dlogErr("SSE", "非data行: " + line.slice(0, 120)); return; }
    const p = line.slice(5).trim();
    if(p === "[DONE]") return;
    try{
      const j = JSON.parse(p);
      if(j.error){providerStreamError = webContract.isContentBlocked(j.code||j.error)?blockedError():new Error(typeof j.error==='string'?j.error:'模型流式生成失败');return;}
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
      if(d){ sseChunks++; feed(d); }
    }catch(e){ sseParseFails++; dlogErr("SSE", "chunk解析失败#" + sseParseFails + ": " + p.slice(0, 120)); }
  };
  const idleMs = Math.max(Number(options.streamIdleMs) || 60000, 1000);
  while(true){
    let timer, packet;
    try{
      packet = await Promise.race([
        reader.read(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("stream timeout")), idleMs); }),
      ]);
    }catch(err){
      try{ await reader.cancel(err.message); }catch(e){}
      requestCtrl.abort(err);
      throw err;
    }finally{ clearTimeout(timer); }
    const {done, value} = packet;
    requestCtrl.signal.throwIfAborted();
    if(done){
      buf2 += dec.decode();   // flush 解码器：多字节字符恰在流末尾被截时不再丢字
      if(buf2.trim()) consumeSSELine(buf2);   // 合法 SSE 可在无末尾换行时直接 EOF
      if(providerStreamError)throw providerStreamError;
      if(raw){ if(!inThink){ visible += raw; }else think(raw); raw = ""; } // 思考不会混进正文
      break;
    }
    buf2 += dec.decode(value, {stream:true});
    let nl;
    while((nl = buf2.indexOf("\n")) >= 0){
      consumeSSELine(buf2.slice(0, nl));
      if(providerStreamError){requestCtrl.abort();throw providerStreamError;}
      buf2 = buf2.slice(nl + 1);
    }
  }
  dlogRes("stream", "chunks=" + sseChunks + " | 解析失败=" + sseParseFails +
    " | finish=" + finishReason + " | visible=" + visible.length + "字 | raw=" + raw.length + "字" +
    (toolCalls ? " | tool_calls=" + toolCalls.length : "") +
    (visible.length === 0 ? " | 可见内容为空! raw=" + JSON.stringify(raw.slice(0,150)) : ""));
  if(webContract.isContentBlocked(finishReason))throw blockedError();
  if(toolCalls && toolCalls.length){ releaseRequest(); return { toolCalls, body: "", finishReason, baseHistory, reasoning }; }
  let body = (visible || raw).replace(/<think>[\s\S]*?<\/think>/g, "").replace(/<think>[\s\S]*$/g, "").trim();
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
