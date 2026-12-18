import { appendResumeSource } from './resume.js';
import * as editorAdapter from './editor-adapter.js';
import {addTurnControl} from './turn-controls.js';
import { appendChatNode, compactToolRecord } from './chat-turns.js';
import { t } from './i18n.js';
import timeContext from '../../alongside-history.js';
// messages: host-page module. See docs/host-modules.md for ownership and startup.
import { $, bThread, el, firstChars, showToast, timeStr } from './dom.js';
import { can } from './permissions.js';
import { activeProposal } from './proposals.js';
import { clearPendingUserEdit, flushPendingUserRevision, writeRevision } from './revisions.js';
import { findParaByQuote } from './selection.js';
import { logExchange } from './sessions.js';
import { state, workspaceScope } from './state.js';
import { setChatBody } from './chat-markdown.js';
import { setReasoning } from './reasoning.js';
import { followChat } from './chat-scroll.js';
import { addSourceButtons, sourceMarkdown, openReference } from './references.js';
import { noteToMarkdown, saveAll, updateWatch, workspaceDocument } from './workspace.js';

function threadAdd(node, silent = false, turnId = state.activeTurn){
  if(turnId)node.dataset.turnId=turnId;
  const scroll = bThread.scrollTop;
  $("#bEmpty")?.remove();
  if(silent){ node.setAttribute("aria-live", "off"); node.querySelectorAll(".b-msg").forEach(m=>m.style.animation="none"); }
  appendChatNode(node);
  if(silent)bThread.scrollTop=scroll;else followChat();
}

/* 无头像对话行：助手靠左，用户靠右。 */

function chatMetadata(row, meta={}, live=false){
  const page=meta?.page_id || (live ? state.pageId : null);
  if(page){
    row.dataset.chatPage=page;
    const number=meta?.page_number || state.pageList.findIndex(p=>p.page_id===page)+1;
    if(number>0) row.dataset.chatPageNumber=number;
  }
  if(meta?.kind) row.dataset.chatKind=meta.kind;
  if(typeof meta?.ok==='boolean') row.dataset.chatOk=String(meta.ok);
}

function aiRow(msgEl){
  const row = el("div", "b-row");
  row.appendChild(msgEl);
  return row;
}

function userRow(msgEl){
  const row = el("div", "b-row user-row");
  row.appendChild(msgEl);
  return row;
}

/* 只有用户点击才把回复收录到文末，不经过 agent 工具/提案管线。 */
function offerReplyAppend(message, body, {localIcons=false}={}){
  if(!String(body || "").trim() || message.querySelector(".reply-append")) return;
  const acts = el("div", "m-acts reply-append");
  const button = el("button");
  button.type = "button";
  const setButton = (label, icon) => {
    button.title = label;
    button.setAttribute("aria-label", label);
    const path=icon==='ph-check'?'M5 12l4 4L19 6':icon==='ph-hourglass'?'M6 3h12M6 21h12M7 3v4l10 10v4M17 3v4L7 17v4':'M13 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-8M10 14l1-4 8-8 3 3-8 8-4 1Z';
    button.innerHTML = localIcons?'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>':'<i class="ph '+icon+'" aria-hidden="true"></i>';
  };
  setButton(t("加入笔记"), "ph-note-pencil");
  let busy = false, added = null;
  button.addEventListener("click", async()=>{
    if(busy || added) return;
    if(!can('interact', {
      generating: state.generating,
      toolExecuting: state.toolExecuting,
      systemReplacing: state.systemReplacing,
      switchingWorkspace: state.switchingWorkspace,
      restoringRevision: state.restoringRevision,
      activeProposal: !!activeProposal
    }).ok){
      showToast(t("请等回复结束，并先处理正文中的修改提案。")); return;
    }
    if(!state.booted || !editorAdapter.getBN()?.prepareNoteAppend){ showToast(t("编辑器尚未就绪，请刷新页面后重试。")); return; }
    const scope = workspaceScope.capture(), uid = scope.noteUid;
    busy = true; button.disabled = true; setButton(t("正在加入…"), "ph-hourglass");
    try{
      const source=await message._sourcePromise;
      const append = await editorAdapter.getBN().prepareNoteAppend(body+sourceMarkdown(message._referenceSources));
      if(!scope.current() || !message.isConnected)
        throw new Error("笔记或对话已切换，本次未加入");
      if(!can('interact', {
        generating: state.generating,
        toolExecuting: state.toolExecuting,
        systemReplacing: state.systemReplacing,
        switchingWorkspace: state.switchingWorkspace,
        restoringRevision: state.restoringRevision,
        activeProposal: !!activeProposal
      }).ok)
        throw new Error("工作区正在处理其他操作，请稍后重试");
      if(typeof append !== "function") throw new Error("编辑器尚未就绪，请刷新页面后重试");
      flushPendingUserRevision();
      const ids = append();
      if(!ids?.length) throw new Error("本次没有加入内容，请重试");
      added = {uid, ids,pageId:scope.pageId};
      message.dataset.recorded = "true";   // 对话栏据此把这一轮摘要标为「已写进笔记」
      // 与手动输入相同的保存、user 修订和 Ctrl+Z 路径。
      clearPendingUserEdit();
      await writeRevision({origin:"user",summary:"收录助手回复",noteUid:uid,contentMd:noteToMarkdown(),contentDocument:workspaceDocument(),source_message_id:source?.id});
      saveAll(); updateWatch();
      setButton(t("已加入，查看原文"), "ph-check");
      button.disabled = false;
      button.addEventListener("click", ()=>{
        if(state.noteUid !== added.uid){ showToast(t("已加入原来的笔记，请先打开那篇笔记。")); return; }
        if(state.pageId!==added.pageId){showToast(t('已加入这篇笔记的另一页，请先翻回那一页。'));return;}
        const target = document.querySelector('#pmHost [data-id="'+CSS.escape(added.ids[0])+'"]');
        if(!target){ showToast(t("加入的内容已撤销或删除。")); return; }
        target.scrollIntoView({behavior:"smooth", block:"center"});
      });
      showToast(t("已加入笔记文末，可在正文中按 Ctrl+Z 撤销。"));
    }catch(err){
      /* 追加已生效但落账/保存失败 ≠ 未加入：正文已变，不能报“未加入”并把按钮复位成可重入态（added 已真值会静默吞掉后续点击，死按钮） */
      if(added){
        setButton(t("已加入，保存失败"), "ph-alert"); button.disabled = true;
        showToast(t("内容已加入，但保存/入账失败：")+(err?.message||"请手动保存"));
      }else{
        setButton(t("加入笔记"), "ph-note-pencil"); button.disabled = false;
        showToast("未加入：" + (err?.message || "请重试"));
      }
    }finally{ busy = false; }
  });
  acts.appendChild(button);
  message.insertBefore(acts, message.querySelector(".b-time"));
}

function addAIMsg({ quote, body, actions, skipLog, time, meta, silent = false, sourceId, turnId = state.activeTurn }){
  body=timeContext.cleanAssistantTimeMetadata(body);
  const quotePage=meta?.page_id||state.pageId;
  if(quote){
    const q = el("div", "b-quote", firstChars(quote, 46));
    q.title = t("点按定位到原文");
    q.addEventListener("click", ()=>{
      const source=meta?.sources?.find(s=>s.text===quote);
      if(source){openReference(source.id,source.chapter,source.block).catch(e=>showToast(e.message));return;}
      // pmFlashByQuote 内部完成滚动+高亮；这里只需要触发定位
      if(quotePage!==state.pageId){showToast(t('这句话来自另一页，请先翻回那一页。'));return;}
      findParaByQuote(quote.slice(0, 24));
    });
    threadAdd(q, silent, turnId);
  }
  const m = el("div", "b-msg ai");
  setChatBody(m, body, {stopped:meta?.kind === 'stopped'});
  setReasoning(m,meta?.reasoning);
  m._referenceSources=meta?.sources||[];
  addSourceButtons(m,m._referenceSources);
  if(actions && actions.length){
    const acts = el("div", "m-acts");
    actions.forEach(a=>{
      const b = el("button", null, a.label);
      b.addEventListener("click", ()=> a.onClick(b));
      acts.appendChild(b);
    });
    m.appendChild(acts);
  }
  m.appendChild(el("div", "b-time", time || timeStr()));
  /* ok:false 是失败回复（报错文本），不给「加入笔记」入口（交接单 P3） */
  if(meta?.ok !== false && ["response", "response_after_tool", "proactive_observation"].includes(meta?.kind)) offerReplyAppend(m, body);
  const row = aiRow(m);
  chatMetadata(row,meta,!skipLog);
  row.dataset.chatSearchText=[body,quote,meta?.reasoning].filter(Boolean).join('\n');
  if(meta?.sent_at) row.dataset.sentAt = meta.sent_at;
  else if(time) row.dataset.sentAt = time;
  else if(!skipLog) row.dataset.sentAt = new Date().toISOString();
  if(time) row.dataset.recordedAt = time;
  if(meta?.ok === false || actions?.length) row.dataset.attention = 'true';
  threadAdd(row, silent, turnId);
  if(sourceId)m.dataset.sourceMessage=String(sourceId);
  if(meta?.kind==='task_wake')m.prepend(el('div','b-time',t('任务唤醒 · 延续本篇讨论')));
  m._sourcePromise=sourceId ? Promise.resolve({id:sourceId}) : !skipLog ? logExchange("assistant", { text: body, quote: quote || null, meta: meta || { kind: "response" } }) : null;
  return m;
}

function addUserMsg(text, quote, skipLog,meta={},turn={}){
  const turnId=turn.turnId??state.activeTurn;
  const sentAt=meta.sent_at || (skipLog ? (turn.time || null) : new Date().toISOString());
  if(quote){
    const qr = el("div", "b-msg user b-quote");
    qr.style.maxWidth = "100%";
    qr.style.alignSelf = "flex-end";
    qr.style.background = "var(--bg)";
    qr.style.border = "1px dashed var(--accent-line)";
    qr.style.borderLeft = "2px solid var(--accent)";
    qr.textContent = "「" + firstChars(quote, 50) + "」";
    const source=meta.sources?.find(s=>s.text===quote);
    if(source){qr.tabIndex=0;qr.setAttribute('role','button');qr.title=t('回到资料原文');const open=()=>openReference(source.id,source.chapter,source.block).catch(e=>showToast(e.message));qr.addEventListener('click',open);qr.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open();}});}
    threadAdd(qr,false,turnId);
  }
  const message=el('div','b-msg user');
  setChatBody(message, text);
  appendResumeSource(message,meta.earlierSource);
  appendResumeSource(message,meta.resumeSource);
  addSourceButtons(message,[...(meta.sources||[]),...(meta.attachments||[]).map(a=>({...a,chapter:0,block:0}))]);
  const row=userRow(message);
  chatMetadata(row,meta,!skipLog);
  row.dataset.chatSearchText=[text,quote].filter(Boolean).join('\n');
  if(sentAt) row.dataset.sentAt=sentAt;
  if(turn.time) row.dataset.recordedAt=turn.time;
  addTurnControl(row,turnId,turn.version||0);
  threadAdd(row,false,turnId);
  if(!skipLog) return logExchange("user", { text, quote: quote || null, meta: { kind: "request" } });
}

function showTyping(){
  const wrap = el("div", "b-row");
  const bubble = el("div", "b-typing");   // 不遮蔽模块级 i18n t()：块内改名前，任何 t("…") 调用会抛 "t is not a function"
  bubble.appendChild(el("i")); bubble.appendChild(el("i")); bubble.appendChild(el("i"));
  wrap.appendChild(bubble);
  chatMetadata(wrap,{},true);
  threadAdd(wrap);
  return bubble;
}

/* 移除消息时一并清理空壳行。 */
function removeMsgRow(m){
  if(!m) return;
  const row = m.closest(".b-row");
  m.remove();
  if(row && !row.querySelector(".b-msg, .b-typing")) row.remove();
}

/* ---------- 织入正文（weaveIn）已随旧 PM 内核退役：主动评论不再提供插入文本 ---------- */

/* ---------- 并肩开口 ---------- */
/* 气泡内流式消息：AI 的字一个一个冒出来 */
function addStreamingMsg(){
  const m = el("div", "b-msg ai", "");
  const row=aiRow(m); chatMetadata(row,{},true);
  threadAdd(row);
  return m;
}

/* 工具活动块：tool call 逐条亮出来（…执行中 → ✓/✗ + 摘要），跨轮次追加，最终回复后收尾变暗 */
function toolCallLabel(name, args){
  const a = args || {};
  try{
    switch(name){
      case "set_title": return t("改标题") + (a.title ? "「" + firstChars(a.title, 14) + "」" : "");
      case "edit_workspace": return t("编辑笔记") + (Array.isArray(a.operations) ? "（" + a.operations.length + " 条操作）" : "");
      case "new_note": return t("新建笔记") + (a.title ? "「" + firstChars(a.title, 14) + "」" : "");
      case "search_notes": return t("搜笔记") + (a.query ? "：" + firstChars(a.query, 16) : "");
      case "load_note": return t("打开笔记") + (a.title ? "「" + firstChars(a.title, 14) + "」" : "");
      case "read_note": return t("读笔记");
      case "task_status": return t('查看任务进展');
      case "task_manage": return t('安排与管理任务');
      case "read_page": return a.query?t('查笔记中的页'):t('读笔记页');
      case "open_page": return t('翻到笔记页');
      case "new_page": return t('另起一页');
      case "move_pages_to_note": return t('转移页到接收笔记') + (Array.isArray(a.page_ids) ? "（" + a.page_ids.length + " 页）" : "");
      case "read_reference": return t("读参考资料");
      case "save_current_page": return t("保存当前网页");
      case "search_references": return t("查资料") + (a.query?'：'+firstChars(a.query,16):'');
      case "save_note": return t("保存笔记");
      case "web_search": return t("搜网页") + (a.query ? "：" + firstChars(a.query, 16) : "");
      case "web_extract": return t("读网页") + (a.url ? "：" + firstChars(String(a.url).replace(/^https?:\/\//, ""), 22) : "");
      case "update_memory": return t("更新长期记忆");
      case "update_note_agreement": return t("记下这篇的约定");
      case "insert_image": return t("插图") + (a.prompt ? "：" + firstChars(a.prompt, 14) : "");
      default: return name;
    }
  }catch(e){ return name; }
}

function addToolActivityUI(){
  const box = el("div", "b-msg ai tools", "");
  box.appendChild(el("div", "t-head", t("正在执行操作")));
  const activity=aiRow(box); chatMetadata(activity,{},true);
  threadAdd(activity);
  const scroll = followChat;
  return {
    box,
    line(label, toolName=''){
      const row = el("div", "t-line wait", "");
      if(toolName)row.dataset.toolName=toolName;
      row.appendChild(el("span", "t-mark", "…"));
      row.appendChild(el("span", "t-body", label));
      box.appendChild(row); scroll();
      return { done(ok, summary){
        row.className = "t-line " + (ok ? "ok" : "err");
        row.dataset.chatOk=String(ok);
        row.firstChild.textContent = ok ? "✓" : "✗";
        if(summary){row.dataset.chatSearchText=String(summary);row.appendChild(el("span", "t-sum", firstChars(summary, 60)));}
        scroll();
      } };
    },
    status(text){
      const s = el("div", "t-status", text);
      box.appendChild(s); scroll();
      return () => s.remove();
    },
    finish(){ box.classList.add("done"); compactToolRecord(box); },
  };
}

export { addAIMsg, addStreamingMsg, addToolActivityUI, addUserMsg, offerReplyAppend, removeMsgRow, showTyping, toolCallLabel };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get addAIMsg(){ return addAIMsg; },
  get addStreamingMsg(){ return addStreamingMsg; },
  get addToolActivityUI(){ return addToolActivityUI; },
  get addUserMsg(){ return addUserMsg; },
});
