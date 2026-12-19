import {addWithdrawnTurn,rememberTurnEpoch} from './turn-controls.js';
import {resetChatTurns,registerChatHistoryRecords} from './chat-turns.js';
import timeContext from '../../alongside-history.js';
// sessions: host-page module. See docs/host-modules.md for ownership and startup.
import {companionName} from './identity.js';
import { apiFetch, bridgeToken } from './bridge.js';
import { bThread } from './dom.js';
import { resetChatScroll } from './chat-scroll.js';
import { dlogErr } from './logging.js';
import { addAIMsg, addUserMsg } from './messages.js';
import { hideRef } from './selection.js';
import { state, workspaceScope } from './state.js';
import { refreshReferences, resetReferences } from './references.js';
import {queueMessage,flushMessages} from './message-outbox.js';

let sessionPointerChain = Promise.resolve();

function syncSessionPointer(){
  const scope = workspaceScope.capture({lane:'session-pointer', document:false});
  const run = async () => {
    if(!scope.current()) return;
    const res = await apiFetch('/api/session', {method:'POST',body:JSON.stringify({action:'set',session:scope.session,note_uid:scope.noteUid})});
    if(!res.ok) throw new Error('HTTP ' + res.status);
  };
  // Serialize pointer writes so an old save's late request cannot win over a
  // newer workspace. A planned session is activated only after editor commit.
  const next = sessionPointerChain.then(run, run);
  sessionPointerChain = next.catch(e => dlogErr('session', '当前笔记指针同步失败：' + e.message));
  return sessionPointerChain;
}

/* ---------- 气泡消息 ---------- */
/* ---------- 对话持久化 ----------
   记录结构化事件而非 DOM：刷新后重建最后一条模型回复
   （原始对话长期保存，供当前陪伴者通过来路回查） */
function newId(prefix){
  return prefix + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2,10);
}

function setSession(session){
  if(!session) return;
  state.session = session;
  localStorage.setItem("alongside.session", session);
}

function logExchange(role, payload = {}){
  return queueMessage({
      session: payload.session || state.session,
      role,
      quote: payload.quote || null,
      text: role==='assistant'?timeContext.cleanAssistantTimeMetadata(payload.text):payload.text || "",
      turn_id: payload.turn_id === undefined ? state.activeTurn || null : payload.turn_id,
      request_id: payload.request_id === undefined ? state.activeRequest || null : payload.request_id,
      tool_call_id: payload.tool_call_id || null,
      tool_name: payload.tool_name || null,
      tool_calls: payload.tool_calls || null,
      status: payload.status || null,
      /* 代际与当前笔记/页身份随消息落库（meta JSON，免表结构迁移）：同书架切笔记后历史可区分各轮属于哪篇笔记哪一页 */
      meta: (() => {
        const curPageIdx = (state.pageList || []).findIndex(p => p.page_id === state.pageId);
        const curPage = curPageIdx >= 0 ? state.pageList[curPageIdx] : null;
        return {
          ...(state.noteUid ? { note_uid: state.noteUid } : {}),
          ...(state.bookTitle ? { note_title: String(state.bookTitle).slice(0, 80) } : {}),
          ...(state.pageId ? { page_id: state.pageId, page_number: curPageIdx >= 0 ? curPageIdx + 1 : 1 } : {}),
          ...(curPage?.title ? { page_title: String(curPage.title).slice(0, 60) } : {}),
          ...payload.meta,
          sent_at: new Date().toISOString(),
          sent_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          companion_name: companionName(),
          epoch: state.docEpoch || 0,
        };
      })(),
    });
}

/* 清空气泡对话流（新会话起点）。hint 可为 HTML 结构串（历史习惯）；
   站点无 CSP，任何调用方拼入未转义的笔记/书架标题都会直达 innerHTML——
   因此这里不直接 innerHTML 整段赋值，而是先以模板段构建结构，再把 hint 作为
   受控片段注入：<b>/<br> 等结构得以保留，但调用方拼入的任意标签里，
   可执行属性（on*、javascript:）与外部脚本一律副除。标题文本仍建议调用方 esc()。 */
function clearBubbleThread(hint){
  resetReferences();
  queueMicrotask(()=>refreshReferences().catch(()=>{}));
  historyRestoreRequest++;
  workspaceScope.invalidate('history');
  const tpl=document.createElement('div');
  tpl.innerHTML='<div class="b-empty" id="bEmpty"></div>';
  const box=tpl.firstChild;
  const frag=document.createRange().createContextualFragment(String(hint??''));
  for(const n of [...frag.querySelectorAll('*')]){
    for(const a of [...n.attributes])
      if(/^on/i.test(a.name)||/^(xlink:href|formaction|srcdoc)$/i.test(a.name)||/^(javascript|vbscript|data):/i.test(String(a.value||'').replace(/^[\s\u0000-\u001f]+/,'')))n.removeAttribute(a.name);
    if(/^script$/i.test(n.tagName))n.replaceWith(document.createTextNode(n.textContent));
    else if(/^(iframe|object|embed|link|meta|base|form)$/i.test(n.tagName))n.remove();
  }
  box.appendChild(frag);
  bThread.replaceChildren(box);
  resetChatTurns();
  resetChatScroll();
  hideRef();
  state.activeThread = null;
}

/* 刷新恢复 / 加载笔记时：从数据库重建该会话完整对话历史（渲染层专用，skipLog 不重复落库）。
   曾嵌在 boot() 内导致加载笔记时不可见——现在为全局，toolLoadNote 重放与启动恢复共用一条路径 */
let historyRestoreRequest = 0;

async function restoreHistory({replace=false}={}){
  refreshReferences().catch(()=>{});
  const scope = workspaceScope.capture({lane:'history'}), session = scope.session, who = bridgeToken();
  // Idle at response time is insufficient: a newer generation may already have
  // finished while this snapshot was in flight. Never replace its rendered turn.
  const generationSerial = state.generationSerial;
  const current = () => scope.current() && who===bridgeToken() && (!replace || (!state.generating && generationSerial===state.generationSerial));
  try{
    await flushMessages(session);
    const res = await apiFetch("/api/messages?display=1&limit=500&turns=20&session=" + encodeURIComponent(session));
    if(!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    if(!current()) return false;
    if(replace){bThread.replaceChildren();resetChatScroll();resetChatTurns();}
    if(data.context_epoch!==undefined)rememberTurnEpoch(session,data.context_epoch);
    const msgs = data.messages || [];
    registerChatHistoryRecords(msgs);
    let shown = 0;
    for(const m of msgs){
      if(m.withdrawn){addWithdrawnTurn(m);shown++;continue;}
      if(m.role === "user" && m.text){ let meta={};try{meta=JSON.parse(m.meta||'{}');}catch{}addUserMsg(m.text, m.quote, true,meta,{turnId:m.turn_id,version:m.turn_version,time:m.created_at}); shown++; }
      else if(m.role === "assistant"){
        if(bThread.querySelector('[data-source-message="'+m.id+'"]'))continue;
        let meta = null; try{ meta = m.meta ? JSON.parse(m.meta) : null; }catch(e){}
        if(meta?.kind === "tool_claim") continue;
        if(m.tool_calls_json || !m.text){
          if(typeof meta?.reasoning==='string'&&meta.reasoning.trim()){addAIMsg({body:'',skipLog:true,time:m.created_at,sourceId:m.id,meta,turnId:m.turn_id});shown++;}
        }else{addAIMsg({ quote:m.quote, body:m.text, skipLog:true, time:m.created_at, sourceId:m.id, meta:meta || {kind:"response"}, turnId:m.turn_id }); shown++;}
      }
    }
    return shown > 0;
  }catch(err){
    dlogErr("restore", "对话历史恢复失败: " + err.message);
    return false;
  }
}

export { clearBubbleThread, logExchange, newId, restoreHistory, setSession, syncSessionPointer };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get sessionPointerChain(){ return sessionPointerChain; },
  get newId(){ return newId; },
  get logExchange(){ return logExchange; },
  get clearBubbleThread(){ return clearBubbleThread; },
  get restoreHistory(){ return restoreHistory; },
  get setSession(){ return setSession; },
});
