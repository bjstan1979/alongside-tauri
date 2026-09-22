// bridge: host-page module. See docs/host-modules.md for ownership and startup.

/* 图片生成：走本机 alongside-bridge.js（Google Antigravity OAuth）。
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
  const ctrl = new AbortController();
  if(signal){
    if(signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener("abort", () => ctrl.abort(signal.reason), { once:true });
  }
  const timer = setTimeout(() => ctrl.abort(new Error("timeout")), Math.max(timeoutMs, 1000));
  const h = { ...headers };
  if(body !== undefined && !h["Content-Type"]) h["Content-Type"] = "application/json";
  const tok = bridgeToken();
  if(tok && isBridgeAPI) h["X-Alongside-Token"] = tok;
  return fetch(url, { method, headers: h, body, signal: ctrl.signal })
    .then(res => {
      clearTimeout(timer);
      if(res.status === 401){
        if(!isBridgeAPI) throw new Error("模型服务鉴权失败（HTTP 401），请检查设置中的模型 API Key");
        if(!quietAuth) showTokenModal();
        throw new Error("需要桥接访问令牌");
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
    '<div style="background:rgba(255,255,255,.9);border-radius:14px;padding:22px 24px;width:min(92vw,430px);box-shadow:0 18px 60px rgba(0,0,0,.28);font-family:inherit">' +
    '<div style="font-weight:700;font-size:15px;margin-bottom:6px">并肩桥接需要访问令牌</div>' +
    '<div style="color:#666;font-size:12.5px;line-height:1.7;margin-bottom:12px">令牌在运行 alongside-bridge.js 的终端里打印（也保存在桥接目录的 .alongside-token 文件）。粘贴一次，本浏览器会记住，无需重复输入。</div>' +
    '<input id="tokInput" type="password" placeholder="粘贴访问令牌" autocomplete="off" spellcheck="false" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #ddd;border-radius:9px;font-size:13px">' +
    '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">' +
    '<button id="tokCancel" style="padding:7px 14px;border-radius:8px;border:1px solid #ddd;background:#fff;cursor:pointer">取消</button>' +
    '<button id="tokSave" style="padding:7px 14px;border-radius:8px;border:0;background:var(--accent,#4f6ef7);color:#fff;cursor:pointer">保存并刷新</button>' +
    '</div></div>';
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.querySelector("#tokCancel").addEventListener("click", close);
  const save = () => {
    const v = ov.querySelector("#tokInput").value.trim();
    if(!v) return;
    try{ localStorage.setItem(TOKEN_KEY, v); }catch(e){}
    location.reload();
  };
  ov.querySelector("#tokSave").addEventListener("click", save);
  ov.querySelector("#tokInput").addEventListener("keydown", e => { if(e.key === "Enter") save(); });
  setTimeout(() => ov.querySelector("#tokInput").focus(), 50);
}

async function generateImageAtBridge(prompt,{signal,aspectRatio='1:1'}={}){
  const res = await apiFetch("/api/image", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, aspect_ratio:aspectRatio }),signal,
    timeoutMs: 190000,   // 后端 Google 生图总预算 180s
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
  set apiFetch(value){ apiFetch = value; },
});
