// bridge: host-page module. See docs/host-modules.md for ownership and startup.

/* 图片生成：走本机 alongside-bridge.js（Sign in with ChatGPT / OpenAI Responses）。
   页面从哪里打开，就调同主机上的桥服务——图片生成/搜索/提取全部留在服务器端执行，
   Windows 等局域网设备访问时也能正常用。 */
const BRIDGE_URL = location.protocol + "//" + location.host;

function bridgeAvailable(){
  return location.protocol.startsWith("http");
}

/* ---------- 桥接/模型请求统一封装：超时中止（修复 fetch 无超时导致的永久锁死） ----------
   - path 以 / 开头则自动拼 BRIDGE_URL，否则视为完整 URL（如 chat/completions）
   - 响应头超过 timeoutMs 未到达即 AbortController 中止（真实故障场景：服务僵死不响应）；
     响应头到达后即停表，正文/流式传输不指表
   - 友好错误：friendlyError 已有 /abort|timeout/ 分支，无需各调用点重复处理 */
function apiFetch(path, { method = "GET", body, headers = {}, timeoutMs = 15000, signal, quietAuth = false } = {}){
  const url = path.startsWith("/") ? BRIDGE_URL + path : path;
  const target = new URL(url, BRIDGE_URL);
  const isBridgeAPI = target.origin === BRIDGE_URL && target.pathname.startsWith("/api/");
  /* 响应头超时：只管到 headers 到达；header 与 body 的中止源用 AbortSignal.any 合成，
     不再手动桥接监听。手动版（765f5ab）在 headers 到达后过早摘除了上游 signal 的联动，
     流式响应从此不再响应“停止生成”：浏览器连接不断，服务端上游 SSE 不中止，
     用户只能等 60s 空闲超时。AbortSignal.any 无监听器泄漏，两个中止源全程有效。 */
  const timeoutCtrl = new AbortController();
  const timer = setTimeout(() => timeoutCtrl.abort(new Error("timeout")), Math.max(timeoutMs, 1000));
  const timeoutSignal = timeoutCtrl.signal;
  /* 没有 AbortSignal.any 的旧 WebView：旧回退只使用调用方 signal，响应头超时
     会完全失效。把调用方中止转发进 timeoutCtrl，两个中止源同样全程有效。 */
  let requestSignal = timeoutSignal;
  if(signal){
    if(typeof AbortSignal.any === 'function') requestSignal = AbortSignal.any([signal, timeoutSignal]);
    else if(signal.aborted) timeoutCtrl.abort(signal.reason);
    else signal.addEventListener('abort', () => timeoutCtrl.abort(signal.reason), { once: true });
  }
  const h = { ...headers };
  if(body !== undefined && !h["Content-Type"]) h["Content-Type"] = "application/json";
  const tok = bridgeToken();
  if(tok && isBridgeAPI) h["X-Alongside-Token"] = tok;
  return fetch(url, { method, headers: h, body, signal: requestSignal })
    .then(res => {
      clearTimeout(timer);
      if(res.status === 401){
        if(!isBridgeAPI) throw new Error("模型服务鉴权失败（HTTP 401），请检查设置中的模型 API Key");
        if(!quietAuth) showTokenModal();
        throw Object.assign(new Error("需要桥接访问令牌"),{status:res.status});
      }
      return res;
    })
    .catch(err => { clearTimeout(timer); throw err; });
}

/* ---------- 桥接访问令牌：一次验证，localStorage 长期保存 ---------- */
const TOKEN_KEY = "alongside_bridge_token";

function bridgeToken(){ try{ return localStorage.getItem(TOKEN_KEY) || ""; }catch(e){ return ""; } }

function tokenQuery(){ const t = bridgeToken(); return t ? "?token=" + encodeURIComponent(t) : ""; }

function showTokenModal(){
  if(document.getElementById("tokModal")) return;
  const ov = document.createElement("div");
  ov.id = "tokModal";
  ov.style.cssText = "position:fixed;inset:0;background:rgba(20,22,30,.38);backdrop-filter:blur(20px) saturate(120%);-webkit-backdrop-filter:blur(20px) saturate(120%);display:flex;align-items:center;justify-content:center;z-index:9999";
  ov.innerHTML =
    '<div role="dialog" aria-modal="true" aria-labelledby="tokTitle" style="background:var(--paper,#fff);color:var(--ink,#222);border-radius:14px;padding:22px 24px;width:min(92vw,430px);box-shadow:0 18px 60px rgba(0,0,0,.28);font-family:inherit">' +
    '<div id="tokTitle" style="font-weight:700;font-size:15px;margin-bottom:6px">连接你的并肩工作区</div>' +
    '<div style="color:var(--ink-2,#666);font-size:12.5px;line-height:1.7;margin-bottom:12px">粘贴工作区管理员提供的访问令牌。自行部署时可在项目的 .alongside-token 文件中找到。它用于连接笔记服务，不是模型 API Key；连接后会恢复已保存的模型配置。本浏览器会记住令牌。</div>' +
    '<input id="tokInput" type="password" placeholder="粘贴访问令牌" autocomplete="off" spellcheck="false" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid var(--line,#ddd);border-radius:9px;background:var(--bg,#f5f5f4);color:var(--ink,#1c1917);font-size:13px">' +
    '<p id="tokError" role="status" style="font-size:12px;color:var(--ink-2)"></p><div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">' +
    '<button id="tokCancel" style="padding:7px 14px;border-radius:8px;border:1px solid var(--line,#ddd);background:var(--paper,#fff);color:var(--ink,#1c1917);cursor:pointer">取消</button>' +
    '<button id="tokSave" style="padding:7px 14px;border-radius:8px;border:0;background:var(--accent,#4f6ef7);color:#fff;cursor:pointer">连接工作区</button>' +
    '</div></div>';
  document.body.appendChild(ov);
  const previousFocus=document.activeElement;
  const close = () => {ov.remove();previousFocus?.focus();};
  ov.querySelector("#tokCancel").addEventListener("click", close);
  let saving=false;
  const save = async () => {
    if(saving)return;
    const v = ov.querySelector("#tokInput").value.trim();
    if(!v) return;
    saving=true;ov.querySelector('#tokSave').disabled=true;
    ov.querySelector('#tokError').textContent='正在连接…';
    try{
      const r=await fetch(BRIDGE_URL+'/api/session',{headers:{'X-Alongside-Token':v},signal:AbortSignal.timeout(10000)});
      if(!ov.isConnected)return;
      if(r.status===401)throw Error('令牌不正确，请核对后重试。笔记未被改动。');
      if(!r.ok)throw Error('工作区服务暂不可用（HTTP '+r.status+'），请检查服务。');
      localStorage.setItem(TOKEN_KEY,v);location.reload();
    }catch(e){if(ov.isConnected)ov.querySelector('#tokError').textContent=/令牌|HTTP/.test(e.message)?e.message:'无法连接工作区服务，请检查地址、网络和服务是否运行。';}
    finally{saving=false;ov.querySelector('#tokSave').disabled=false;}
  };
  ov.querySelector("#tokSave").addEventListener("click", save);
  ov.querySelector("#tokInput").addEventListener("keydown", e => { if(e.key === "Enter") save(); });
  ov.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.preventDefault();close();}
    if(e.key==='Tab'){const nodes=[...ov.querySelectorAll('input,button')].filter(n=>!n.disabled);const first=nodes[0],last=nodes.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}
  });
  setTimeout(() => ov.querySelector("#tokInput").focus(), 50);
}

async function generateImageAtBridge(prompt,{signal,aspectRatio='1:1'}={}){
  const res = await apiFetch("/api/image", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, aspect_ratio:aspectRatio }),signal,
    timeoutMs: 190000,   // 后端 OpenAI 生图总预算 180s
  });
  const data = await res.json().catch(()=>({}));
  if(!res.ok || (!data.url&&!data.dataUrl)) throw new Error(data.error || ("HTTP " + res.status));
  return data.url || data.dataUrl;
}

export { BRIDGE_URL, apiFetch, bridgeAvailable, bridgeToken, generateImageAtBridge, tokenQuery };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get BRIDGE_URL(){ return BRIDGE_URL; },
  get apiFetch(){ return apiFetch; },
  set apiFetch(value){ apiFetch = value; }, /* 测试注入口 */ // eslint-disable-line no-func-assign
});
