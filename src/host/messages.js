// messages: host-page module. See docs/host-modules.md for ownership and startup.
import { acknowledgeProactive, proactiveKey, proactiveRecord, resetProactiveContext } from './companion.js';
import { $, bThread, el, firstChars, showToast, timeStr } from './dom.js';
import { activeProposal } from './proposals.js';
import { clearPendingUserEdit, flushPendingUserRevision, writeRevision } from './revisions.js';
import { findParaByQuote } from './selection.js';
import { logExchange } from './sessions.js';
import { state, workspaceScope } from './state.js';
import { setChatBody } from './chat-markdown.js';
import { addSourceButtons, sourceMarkdown, openReference } from './references.js';
import { noteToMarkdown, saveAll, updateWatch, workspaceDocument } from './workspace.js';

function threadAdd(node, silent = false){
  const scroll = bThread.scrollTop;
  $("#bEmpty")?.remove();
  if(silent){ node.setAttribute("aria-live", "off"); node.querySelectorAll(".b-msg").forEach(m=>m.style.animation="none"); }
  bThread.appendChild(node);
  bThread.scrollTop = silent ? scroll : bThread.scrollHeight;
}

/* 对话行构造：AI 带迷你头像，用户靠右。头像 DOM 与 .b-avatar 同款迷你 mascot */
const MASCOT_SVG = '<svg class="mascot" data-state="listen" viewBox="0 0 48 48" aria-hidden="true">'
  + '<ellipse class="m-body" cx="24" cy="26" rx="17" ry="16"/>'
  + '<ellipse class="m-belly" cx="24" cy="31" rx="9" ry="7"/>'
  + '<g class="m-eyes"><circle class="m-eye" cx="18" cy="20" r="2.4"/><circle class="m-eye" cx="30" cy="20" r="2.4"/>'
  + '<circle class="m-eye-glint" cx="18.8" cy="19.2" r=".8"/><circle class="m-eye-glint" cx="30.8" cy="19.2" r=".8"/></g>'
  + '<ellipse class="m-cheek" cx="13.5" cy="24" rx="2.6" ry="1.6"/><ellipse class="m-cheek" cx="34.5" cy="24" rx="2.6" ry="1.6"/>'
  + '<g class="m-mouth-g"><path class="m-mouth" d="M20 26 Q24 29.5 28 26"/><ellipse class="m-mouth-open" cx="24" cy="27.5" rx="3" ry="2.4"/></g>'
  + '<path class="m-arm m-arm-l" d="M8 27 Q6.5 30 8.5 32"/><path class="m-arm m-arm-r" d="M40 27 Q41.5 30 39.5 32"/></svg>';

function aiRow(msgEl){
  const row = el("div", "b-row");
  const av = el("span", "b-avatar-mini");
  av.innerHTML = MASCOT_SVG;
  row.appendChild(av);
  row.appendChild(msgEl);
  return row;
}

function userRow(msgEl){
  const row = el("div", "b-row user-row");
  row.appendChild(msgEl);
  return row;
}

/* 只有用户点击才把回复收录到文末，不经过 agent 工具/提案管线。 */
function offerReplyAppend(message, body){
  if(!String(body || "").trim() || message.querySelector(".reply-append")) return;
  const acts = el("div", "m-acts reply-append");
  const button = el("button");
  button.type = "button";
  const setButton = (label, icon) => {
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = '<i class="ph '+icon+'" aria-hidden="true"></i>';
  };
  setButton("加入笔记", "ph-note-pencil");
  let busy = false, added = null;
  button.addEventListener("click", async()=>{
    if(busy || added) return;
    if(state.generating || state.toolExecuting || state.systemReplacing || state.switchingWorkspace || state.restoringRevision || activeProposal){
      showToast("请等回复结束，并先处理正文中的修改提案。"); return;
    }
    if(!state.booted || !window.__alongsideBN?.prepareNoteAppend){ showToast("编辑器尚未就绪，请刷新页面后重试。"); return; }
    const scope = workspaceScope.capture(), uid = scope.noteUid;
    busy = true; button.disabled = true; setButton("正在加入…", "ph-hourglass");
    try{
      const source=await message._sourcePromise;
      const append = await window.__alongsideBN.prepareNoteAppend(body+sourceMarkdown(message._referenceSources));
      if(!scope.current() || !message.isConnected)
        throw new Error("笔记或对话已切换，本次未加入");
      if(state.generating || state.toolExecuting || state.systemReplacing || state.switchingWorkspace || activeProposal)
        throw new Error("工作区正在处理其他操作，请稍后重试");
      if(typeof append !== "function") throw new Error("编辑器尚未就绪，请刷新页面后重试");
      flushPendingUserRevision();
      const ids = append();
      if(!ids?.length) throw new Error("本次没有加入内容，请重试");
      added = {uid, ids};
      if(message.dataset.proactiveKey === proactiveKey() && message.dataset.observationId === proactiveRecord().pendingId) acknowledgeProactive();
      else resetProactiveContext();
      // 与手动输入相同的保存、user 修订和 Ctrl+Z 路径。
      clearPendingUserEdit();
      await writeRevision({origin:"user",summary:"收录并肩回复",noteUid:uid,contentMd:noteToMarkdown(),contentDocument:workspaceDocument(),source_message_id:source?.id});
      saveAll(); updateWatch();
      setButton("已加入，查看原文", "ph-check");
      button.disabled = false;
      button.addEventListener("click", ()=>{
        if(state.noteUid !== added.uid){ showToast("已加入原来的笔记，请先打开那篇笔记。"); return; }
        const target = document.querySelector('#pmHost [data-id="'+CSS.escape(added.ids[0])+'"]');
        if(!target){ showToast("加入的内容已撤销或删除。"); return; }
        target.scrollIntoView({behavior:"smooth", block:"center"});
      });
      showToast("已加入笔记文末，可在正文中按 Ctrl+Z 撤销。");
    }catch(err){
      setButton("加入笔记", "ph-note-pencil"); button.disabled = false;
      showToast("未加入：" + (err?.message || "请重试"));
    }finally{ busy = false; }
  });
  acts.appendChild(button);
  message.insertBefore(acts, message.querySelector(".b-time"));
}

function addAIMsg({ quote, body, actions, skipLog, time, meta, silent = false, sourceId }){
  if(quote){
    const q = el("div", "b-quote", firstChars(quote, 46));
    q.title = "点按定位到原文";
    q.addEventListener("click", ()=>{
      const source=meta?.sources?.find(s=>s.text===quote);
      if(source){openReference(source.id,source.chapter,source.block).catch(e=>showToast(e.message));return;}
      // pmFlashByQuote 内部完成滚动+高亮；这里只需要触发定位
      findParaByQuote(quote.slice(0, 24));
    });
    threadAdd(q, silent);
  }
  const m = el("div", "b-msg ai");
  setChatBody(m, body, {stopped:meta?.kind === 'stopped'});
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
  if(meta?.kind === "proactive_observation"){
    m.dataset.proactiveKey = proactiveKey();
    m.dataset.observationId = meta.observation_id || "";
  }
  if(["response", "response_after_tool", "proactive_observation"].includes(meta?.kind)) offerReplyAppend(m, body);
  threadAdd(aiRow(m), silent);
  m._sourcePromise=sourceId ? Promise.resolve({id:sourceId}) : !skipLog ? logExchange("assistant", { text: body, quote: quote || null, meta: meta || { kind: "response" } }) : null;
  return m;
}

function addUserMsg(text, quote, skipLog,meta={}){
  if(quote){
    const qr = el("div", "b-msg user b-quote");
    qr.style.maxWidth = "100%";
    qr.style.alignSelf = "flex-end";
    qr.style.background = "var(--bg)";
    qr.style.border = "1px dashed var(--accent-line)";
    qr.style.borderLeft = "2px solid var(--accent)";
    qr.textContent = "「" + firstChars(quote, 50) + "」";
    const source=meta.sources?.find(s=>s.text===quote);
    if(source){qr.tabIndex=0;qr.setAttribute('role','button');qr.title='回到资料原文';const open=()=>openReference(source.id,source.chapter,source.block).catch(e=>showToast(e.message));qr.addEventListener('click',open);qr.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open();}});}
    threadAdd(qr);
  }
  const message=el('div','b-msg user');
  setChatBody(message, text);
  addSourceButtons(message,[...(meta.sources||[]),...(meta.attachments||[]).map(a=>({...a,chapter:0,block:0}))]);
  threadAdd(userRow(message));
  if(!skipLog) return logExchange("user", { text, quote: quote || null, meta: { kind: "request" } });
}

function showTyping(){
  const wrap = el("div", "b-row");
  const av = el("span", "b-avatar-mini");
  av.innerHTML = MASCOT_SVG;
  const t = el("div", "b-typing");
  t.appendChild(el("i")); t.appendChild(el("i")); t.appendChild(el("i"));
  wrap.appendChild(av); wrap.appendChild(t);
  threadAdd(wrap);
  return t;
}

/* 移除对话行内的消息元素，并连带清理空壳行（否则头像孤行留在对话流里，
   视觉上就是"每条回复多了一个头像"） */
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
  threadAdd(aiRow(m));
  return m;
}

/* 工具活动块：tool call 逐条亮出来（…执行中 → ✓/✗ + 摘要），跨轮次追加，最终回复后收尾变暗 */
function toolCallLabel(name, args){
  const a = args || {};
  try{
    switch(name){
      case "set_title": return "改标题" + (a.title ? "「" + firstChars(a.title, 14) + "」" : "");
      case "edit_workspace": return "编辑笔记" + (Array.isArray(a.operations) ? "（" + a.operations.length + " 条操作）" : "");
      case "new_note": return "新建笔记" + (a.title ? "「" + firstChars(a.title, 14) + "」" : "");
      case "search_notes": return "搜笔记" + (a.query ? "：" + firstChars(a.query, 16) : "");
      case "load_note": return "打开笔记" + (a.title ? "「" + firstChars(a.title, 14) + "」" : "");
      case "read_note": return "读笔记";
      case "read_reference": return "读参考资料";
      case "search_references": return "查资料" + (a.query?'：'+firstChars(a.query,16):'');
      case "save_note": return "保存笔记";
      case "web_search": return "搜网页" + (a.query ? "：" + firstChars(a.query, 16) : "");
      case "web_extract": return "读网页" + (a.url ? "：" + firstChars(String(a.url).replace(/^https?:\/\//, ""), 22) : "");
      case "update_memory": return "更新长期记忆";
      case "update_note_agreement": return "记下这篇的约定";
      case "insert_image": return "插图" + (a.prompt ? "：" + firstChars(a.prompt, 14) : "");
      default: return name;
    }
  }catch(e){ return name; }
}

function addToolActivityUI(){
  const box = el("div", "b-msg ai tools", "");
  box.appendChild(el("div", "t-head", "正在执行操作"));
  threadAdd(aiRow(box));
  const scroll = () => { bThread.scrollTop = bThread.scrollHeight; };
  return {
    box,
    line(label){
      const row = el("div", "t-line wait", "");
      row.appendChild(el("span", "t-mark", "…"));
      row.appendChild(el("span", "t-body", label));
      box.appendChild(row); scroll();
      return { done(ok, summary){
        row.className = "t-line " + (ok ? "ok" : "err");
        row.firstChild.textContent = ok ? "✓" : "✗";
        if(summary) row.appendChild(el("span", "t-sum", firstChars(summary, 60)));
        scroll();
      } };
    },
    status(text){
      const s = el("div", "t-status", text);
      box.appendChild(s); scroll();
      return () => s.remove();
    },
    finish(){ box.classList.add("done"); },
  };
}

export { addAIMsg, addStreamingMsg, addToolActivityUI, addUserMsg, offerReplyAppend, removeMsgRow, showTyping, toolCallLabel };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get addAIMsg(){ return addAIMsg; },
  get addStreamingMsg(){ return addStreamingMsg; },
});
