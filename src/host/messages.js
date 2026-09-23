// messages: host-page module. See docs/host-modules.md for ownership and startup.
import { $, bThread, el, firstChars, showToast, timeStr } from './dom.js';
import { findParaByQuote } from './selection.js';
import { logExchange } from './sessions.js';
import { state } from './state.js';
import { setChatBody } from './chat-markdown.js';
import { setReasoning } from './reasoning.js';
import { followChat } from './chat-scroll.js';
import { addSourceButtons, openReference } from './references.js';

function threadAdd(node, silent = false){
  const scroll = bThread.scrollTop;
  $("#bEmpty")?.remove();
  if(silent){ node.setAttribute("aria-live", "off"); node.querySelectorAll(".b-msg").forEach(m=>m.style.animation="none"); }
  bThread.appendChild(node);
  if(silent)bThread.scrollTop=scroll;else followChat();
}

/* 无头像对话行：助手靠左，用户靠右。 */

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
  const t = el("div", "b-typing");
  t.appendChild(el("i")); t.appendChild(el("i")); t.appendChild(el("i"));
  wrap.appendChild(t);
  threadAdd(wrap);
  return t;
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
      case "update_note_section": return '精炼'+(AlongsideCore.NOTE_SECTIONS.find(s=>s.key===a.section)?.title || '笔记区块');
      case "new_note": return "新建笔记" + (a.title ? "「" + firstChars(a.title, 14) + "」" : "");
      case "search_notes": return "搜笔记" + (a.query ? "：" + firstChars(a.query, 16) : "");
      case "load_note": return "打开笔记" + (a.title ? "「" + firstChars(a.title, 14) + "」" : "");
      case "read_note": return "读笔记";
      case "read_reference": return "读参考资料";
      case "save_current_page": return "保存当前网页";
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
  const scroll = followChat;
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

export { addAIMsg, addStreamingMsg, addToolActivityUI, addUserMsg, removeMsgRow, showTyping, toolCallLabel };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get addAIMsg(){ return addAIMsg; },
  get addStreamingMsg(){ return addStreamingMsg; },
  get addToolActivityUI(){ return addToolActivityUI; },
});
