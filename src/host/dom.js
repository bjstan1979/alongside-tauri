// dom: host-page module. See docs/host-modules.md for ownership and startup.

let secondaryDocument = null;
const $ = s => document.querySelector(s) || secondaryDocument?.querySelector(s) || null;
function setSecondaryDocument(value){ secondaryDocument = value; }

const orb = $("#orb");

const bubble = $("#bubble");

const bThread = $("#bThread");

const bInput = $("#bInput");

const bSend = $("#bSend");

const bWatch = $("#bWatch");

const selBtn = $("#selBtn");

const toast = $("#toast");

/* ---------- 工具 ---------- */
function el(tag, cls, text){
  const n = document.createElement(tag);
  if(cls) n.className = cls;
  if(text != null) n.textContent = text;
  return n;
}

function timeStr(){
  const t = new Date();
  return String(t.getHours()).padStart(2,"0") + ":" + String(t.getMinutes()).padStart(2,"0");
}

function firstChars(s, n){ s = s.replace(/\s+/g," "); return s.length > n ? s.slice(0, n) + "…" : s; }

function sleep(ms){ return new Promise(r=>setTimeout(r, ms)); }

let _toastTimer = null;

function showToast(msg){
  const target = secondaryDocument?.querySelector('#pipToast') || toast;
  target.textContent = msg;
  target.classList.add("show");
  clearTimeout(_toastTimer);   // 连续弹toast时重置计时，避免后一个被前一个的定时器提前隐藏
  _toastTimer = setTimeout(()=> target.classList.remove("show"), 2400);
}


/* 应用内确认对话框：替代原生 confirm（Windows 上原生模态会冻结后续鼠标事件投递） */
function askConfirm(message,confirmText='确认'){
  return new Promise(resolve=>{
    const d=el('dialog','ask-confirm-dialog');
    d.append(el('p','ask-confirm-text',message));
    const row=el('div','ask-confirm-actions');
    const no=el('button','','取消'),yes=el('button','ask-confirm-yes',confirmText);
    no.type=yes.type='button';
    let done=false;
    const close=v=>{if(done)return;done=true;d.close();d.remove();resolve(v);};
    no.addEventListener('click',()=>close(false));
    yes.addEventListener('click',()=>close(true));
    d.addEventListener('cancel',e=>{e.preventDefault();close(false);});
    row.append(no,yes);d.append(row);document.body.appendChild(d);d.showModal();yes.focus();
  });
}

function esc(s){ return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;"); }

export { askConfirm, $, bInput, bSend, bThread, bWatch, bubble, el, esc, firstChars, orb, selBtn, setSecondaryDocument, showToast, timeStr };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get $(){ return $; },
  get bubble(){ return bubble; },
  get bThread(){ return bThread; },
  get bSend(){ return bSend; },
  get el(){ return el; },
  get timeStr(){ return timeStr; },
  get esc(){ return esc; },
});
