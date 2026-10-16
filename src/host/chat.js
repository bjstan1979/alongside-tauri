// chat: host-page module. See docs/host-modules.md for ownership and startup.
import { fitPlaceholderHeight } from './bubble.js';
import { bInput, bSend, el, firstChars, showToast, timeStr } from './dom.js';
import { friendlyError } from './errors.js';
import { beginGenerating, finishGenerating, isGenerationStopped, showGenerationStopped, stopGenerating } from './generation.js';
import { t } from './i18n.js';
import { dlogErr, dlogReq } from './logging.js';
import { addAIMsg, addStreamingMsg, addToolActivityUI, addUserMsg, offerReplyAppend, removeMsgRow, showTyping } from './messages.js';
import { readoutAbort, readoutEnd, readoutFeed } from './readout.js';
import { bindVoiceInput } from './voice-input.js';
import { callRealAPI, stripThink } from './model.js';
import { useRealAPI } from './model-config.js';
import { hideRef } from './selection.js';
import { logExchange, newId } from './sessions.js';
import { state } from './state.js';
import {flushMessages} from './message-outbox.js';
import { addSourceButtons, hasPendingReferences, prepareReferenceSend, mergeSources } from './references.js';
import { handleToolCalls } from './tool-runner.js';
import { chatStream, setChatBody } from './chat-markdown.js';
import { setReasoning } from './reasoning.js';
import { can } from './permissions.js';
import { followChat, resumeChatFollow } from './chat-scroll.js';
import {acquireTaskForeground} from './task-session.js';

async function aiRespond(userText, quote, options = {}){
  dlogReq("aiRespond", "进入 | text=" + JSON.stringify(firstChars(userText, 60)) + " | quote=" + (quote ? "有" : "无"));
  if(!state.generating) beginGenerating();
  const signal = options.signal || state.generationAbort?.signal;
  signal?.throwIfAborted();
  const typing = showTyping();
  let reply;
  if(useRealAPI()){
    // 流式：状态反馈分四段：连接中, 思考中(模型输出前的静默), 流式中, 完成/失败
    removeMsgRow(typing);
    const m = addStreamingMsg();
    const stream = chatStream(m, followChat);
    m.classList.add("b-status");
    // 立即进入"思考中"状态并动态刷新：思考阶段（M3 的 <think> 不产出可见内容）
    // 可能持续数秒，用户必须能看见模型在干活
    setChatBody(m,'');
    const status=el('div','chat-status',t('正在连接模型…'));m.append(status);
    let dots = 0, elapsed = 0, firstContent = false, partial = "",organizing=false,contextStatus=null;
    const statusTick = setInterval(() => {
      if(firstContent || !state.generating){ clearInterval(statusTick); return; }
      elapsed += 0.4;
      dots = (dots + 1) % 4;
      let label;
      if(organizing){
        /* 保留“（原文保留）”这句保证语：浏览器回归用子串断言它，而且它本身就是对用户的重要承诺；
           进度只能追加在后面，不能把它替换掉。 */
        const base=t("正在整理阅读记忆（原文保留）");
        label=contextStatus?.phase==='cache_hit'
          ?base+(contextStatus.cached?'（复用已整理的片段）':'')
          :contextStatus?.total?base+'第 '+(contextStatus.index||0)+'/'+contextStatus.total+' 段'
          :base;
      }
      else if(elapsed < 1.2) label = t("正在连接模型");
      else if(elapsed < 25) label = t("正在思考");
      else label = "还在思考（已等 " + Math.floor(elapsed) + " 秒）";
      status.textContent = label + ".".repeat(dots);
      followChat();
    }, 400);
    reply = await callRealAPI(userText, quote, chunk => {
      partial = chunk;
      if(!firstContent){ firstContent = true; clearInterval(statusTick); status.remove();m.classList.remove("b-status"); }
      /* 旧协议 "edits" 启发式已删（交接单 P3）：chunk 为累计全量文本，
         直接逐帧呈现；修改指令走 delta.tool_calls（model.js），不在此拦截。
         （8a35f67 误删了这行流式渲染，导致回复不再逐字出现而是最后一次性蹦出） */
      stream.update(chunk);
      readoutFeed(chunk);          /* 语音播报：同一累计全文，句级队列内部去重 */
    }, {...options, signal,onContextStatus:status=>{organizing=!!status;contextStatus=typeof status==='object'?status:null;},onReasoning:text=>setReasoning(m,text,{pending:true})})
      .catch(err => {
        if(isGenerationStopped(err)){ showGenerationStopped(m, partial); return {stopped:true}; }
        removeMsgRow(m); readoutAbort(); return { error: friendlyError(err),reasoning:m._reasoning };
      }).finally(()=>{ clearInterval(statusTick);status.remove();stream.dispose();setReasoning(m,m._reasoning); });
    if(reply.stopped){ readoutAbort(); finishGenerating(); return; }
    if(!reply.error){
      const finalBody = stripThink(reply.body || "");
      // 流式内容在 tool_calls 出现时会被工具回合替代；否则就是正常最终回复。
      setChatBody(m,'');m.classList.remove('b-status');setReasoning(m,reply.reasoning);
      reply.body = finalBody;
      // 新协议：tool_calls（真正的工具调用）
      if(reply.toolCalls && reply.toolCalls.length){
        readoutEnd();               /* 工具回合前把开场半句读掉 */
        if(!reply.reasoning)removeMsgRow(m);
        const toolUI = addToolActivityUI();
        try{
          await handleToolCalls(reply.toolCalls, {
            session:state.session, noteUid:state.noteUid, turn_id:state.activeTurn,
            request_id:state.activeRequest, userText, quote,
            readOnly:!!options.readOnly,
            reasoning:reply.reasoning, assistantText:reply.body,
            sources:options.sources||[],
            signal,
            toolHistory: reply.baseHistory || [],   /* 继承初始请求的完整对话基座（防工具续轮失忆） */
            toolUI
          });
        }catch(err){
          if(isGenerationStopped(err)) showGenerationStopped();
          else {
            /* 工具回合整体失败（如落库失败）也不能把生成状态卡死 */
            dlogErr("tools", "工具回合异常中断: " + (err?.stack || err));
            addAIMsg({ body:"工具回合异常中断：" + (err?.message || String(err)) + "。你可以重试刚才的指令。", meta:{kind:"tool_result", ok:false} });
          }
        }
        toolUI.finish();
        followChat();
        finishGenerating();
        return;
      }
      // 是否调用工具完全由模型决定。无 tool_calls 时正常展示模型回答；框架只执行和记录真实工具调用。
      if(reply.body){
        setChatBody(m, reply.body);
        readoutEnd();               /* 收尾：把余下半句读掉 */
        m.appendChild(el("div", "b-time", timeStr()));
        m._referenceSources=options.sources||[];
        addSourceButtons(m,m._referenceSources);
        offerReplyAppend(m, reply.body);
        m._sourcePromise=logExchange("assistant", { text: reply.body, quote: quote || null, meta: { kind: "response", sources:m._referenceSources,reasoning:reply.reasoning } });
        followChat();
      } else {
        removeMsgRow(m);
      }
      finishGenerating();
      return;
    }
  } else {
    removeMsgRow(typing);
    reply = { body: "" };
    noModelNotice(true);
  }
  finishGenerating();
  if(reply.error){
    addAIMsg({ body: reply.error,meta:{kind:'response',ok:false,reasoning:reply.reasoning} });
    return;
  }
  if(reply.body) addAIMsg({ body: reply.body, meta: { kind: "response" } });
}

async function send(options = {}){
  /* 发送入口闸收敛（2026-10-09 permissions.js）：busy/翻页 toast，文案一致 */
  const gate=can('send',{contextActionBusy:state.contextActionBusy,turningPage:state.turningPage});
  if(!gate.ok){ showToast(t(gate.toastKey)); return; }
  const draft=bInput.value;
  const text = draft.trim() || (hasPendingReferences()?'一起看看这些资料。':'');
  if(!text || state.generating) return;
  beginGenerating();
  resumeChatFollow();
  let references;
  const sourceQuote=state.referenceQuote;
  const q=state.selection;
  try{await acquireTaskForeground();await flushMessages(state.session);state.generationAbort?.signal.throwIfAborted();references=await prepareReferenceSend(state.generationAbort?.signal);}
  catch(err){if(isGenerationStopped(err))showGenerationStopped();else showToast(err.message);finishGenerating();return;}
  if(bInput.value===draft){bInput.value = ""; bInput.style.height = "auto";}
  fitPlaceholderHeight();
  // Only an explicit discussion action can attach a passage to this message.
  if(state.selection===q)hideRef(true);   // 消费本次引用，不改等待期间新选的引用。
  state.activeTurn = newId("turn");
  state.activeRequest = newId("req");
  const sources=mergeSources(references.sources,sourceQuote?[sourceQuote]:[]);
  const meta={kind:'request',readOnly:!!options.readOnly,attachments:references.attachments,sources,
    ...(sourceQuote?.ferment_id?{ferment_id:sourceQuote.ferment_id,reference_kind:'ferment'}:{})};
  addUserMsg(text, q, true,meta);
  try{
    await logExchange("user", { text, quote: q, meta, status: "complete" });
    await aiRespond(text, q, {...options,referenceContent:references.content,attachments:references.attachments,sources,sourceQuote});
  }
  catch(err){
    if(isGenerationStopped(err)) showGenerationStopped();
    else addAIMsg({body:friendlyError(err)});
  }
  finally{ finishGenerating(); state.activeTurn = null; state.activeRequest = null; }
}

/* artWrap/escT/inlineMD/mdToNoteHTML/mdToNoteHTMLSafe 已抽至 src/bn/md-import.js（单一来源），
   由 alongside-md.js 同步提供全局符号（岛加载前可用），源码唯一可编辑处在 src/bn/md-import.js */
/* 旧 art DOM 的删除/复制/勾选/双击遮罩/链接/lightbox 六组事件委托已随统一架构退役：
   BN 内核里清单/表格/图片全部是原生块（mdToNoteHTML 的 .art HTML 只是传输语法，
   导入时 normalizeLegacyHTML 即转标准节点，页面上不存在 .art DOM）。 */
/* ---------- 模拟回复 ---------- */
/* ---------- 无模型诚实提醒：替代过去的模拟回复 ----------
   meta 用 proactive_comment：fetchHistory 会过滤，提醒不会混进将来接入模型后的上下文；
   addAIMsg skipLog 不落库，对话历史里也不留假回复。 */
function noModelNotice(full){
  if(full && !state.noModelTold){
    state.noModelTold = true;
    addAIMsg({ body: "先说个实话：我还没有接入真实模型，现在没法真正理解与回应你的请求。点右上角 ⚙，填上接口地址、API Key 和模型，我就醒了——聊天、整理笔记、生图都可以。",
      meta: { kind: "proactive_comment" }, skipLog: true });
    showToast(t("未接入真实模型——右上角设置里填写"));
  } else {
    addAIMsg({ body: "还没接入真实模型，这个请求我暂时无法回应。点右上角 ⚙ 填好模型接口就能唤醒我。",
      meta: { kind: "proactive_comment" }, skipLog: true });
  }
}

export function bindChat(){
  bindVoiceInput();   /* 输入行「按住说话」：录音→本地转写→填入输入框 */
  /* ---------- 气泡输入 ---------- */
  bInput.addEventListener("input", ()=>{
    if(document.getElementById('bubble')?.style.display === 'none') return;
    bInput.style.height = "auto";
    bInput.style.height = Math.min(bInput.scrollHeight, 100) + "px";
  });
  bInput.addEventListener("keydown", e=>{
    if(e.key === "Enter" && !e.shiftKey && !e.isComposing){
      e.preventDefault();
      send();
    }
    e.stopPropagation();
  });
  bSend.addEventListener("click", ()=>{
    if(state.generating){
      stopGenerating();
      return;
    }
    send();
  });
  document.addEventListener('alongside:voice-transcript', e => {
    const text = String(e.detail?.text || '').trim();
    if(!text || state.generating) return;
    const preview = document.getElementById('orbVoicePreview');
    if(preview && document.getElementById('bubble')?.style.display === 'none'){
      preview.textContent = text;
      preview.hidden = false;
      clearTimeout(preview._voiceTimer);
      preview._voiceTimer = setTimeout(() => { preview.hidden = true; }, 5000);
    }
    bInput.value = text;
    bInput.dispatchEvent(new Event('input', { bubbles: true }));
    send();
  });
}

export { aiRespond, noModelNotice, send };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get aiRespond(){ return aiRespond; },
  get send(){ return send; },
});
