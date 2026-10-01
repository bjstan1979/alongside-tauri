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

/* 跨 bundle 桥接：BN 岛（island.jsx）粘贴图片上传失败等场景经 CustomEvent 请求提示 */
window.addEventListener("alongside-toast", (e) => { try { showToast(String(e.detail || "")); } catch {} });


/* 应用内确认对话框：替代原生 confirm（Windows 上原生模态会冻结后续鼠标事件投递）。
   options.timeoutMs：超时自动按取消关闭（agent 工具等用户审核时不能无限挂住生成回合）。 */
function askConfirm(message,confirmText='确认',{cancelText='取消',timeoutMs=0}={}){
  return new Promise(resolve=>{
    const d=el('dialog','ask-confirm-dialog');
    d.append(el('p','ask-confirm-text',message));
    const row=el('div','ask-confirm-actions');
    const no=el('button','',cancelText),yes=el('button','ask-confirm-yes',confirmText);
    no.type=yes.type='button';
    let done=false,timer=0;
    const close=v=>{if(done)return;done=true;clearTimeout(timer);d.close();d.remove();resolve(v);};
    no.addEventListener('click',()=>close(false));
    yes.addEventListener('click',()=>close(true));
    d.addEventListener('cancel',e=>{e.preventDefault();close(false);});
    if(timeoutMs>0)timer=setTimeout(()=>close(false),timeoutMs);
    row.append(no,yes);d.append(row);document.body.appendChild(d);d.showModal();yes.focus();
  });
}

/* 应用内输入对话框：替代原生 prompt（Electron 渲染进程不支持 window.prompt，
   调用即抛错且无 UI——桌面版“新建笔记”按钮因此完全无响应）。 */
function askInput(message,{placeholder='',initial=''}={}){
  return new Promise(resolve=>{
    const d=el('dialog','ask-confirm-dialog');
    d.append(el('p','ask-confirm-text',message));
    const input=el('input','ask-input-field');
    input.type='text';input.placeholder=placeholder;input.value=initial;
    const row=el('div','ask-confirm-actions');
    const no=el('button','','取消'),yes=el('button','ask-confirm-yes','确定');
    no.type=yes.type='button';
    let done=false;
    const close=v=>{if(done)return;done=true;d.close();d.remove();resolve(v);};
    no.addEventListener('click',()=>close(null));
    yes.addEventListener('click',()=>close(input.value));
    input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();close(input.value);}});
    d.addEventListener('cancel',e=>{e.preventDefault();close(null);});
    row.append(no,yes);d.append(input,row);document.body.appendChild(d);d.showModal();input.focus();input.select();
  });
}

function esc(s){ return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;"); }

export { askConfirm, askInput, $, bInput, bSend, bThread, bWatch, bubble, el, esc, firstChars, orb, selBtn, setSecondaryDocument, showToast, timeStr };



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
