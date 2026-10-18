// logging: host-page module. See docs/host-modules.md for ownership and startup.
import { apiFetch } from './bridge.js';
import { $, showToast } from './dom.js';

/* ============================================================
   并肩 · AI陪伴笔记
   工作区保持纯净：AI 不往正文里插任何东西。
   气泡是独立浮层：可拖动、可收起成圆球、可长对话。
   气泡与正文的连接靠「引用条」：点引用，正文对应段落闪烁定位。
   ============================================================ */
/* ---------- 运行日志（诊断用） ----------
   双击气泡标题栏打开日志面板；也输出到浏览器控制台。
   记录模型调用的每个阶段、输入输出大小、错误与状态迁移，
   这样"模型没回应"可以从猜测变成查证。 */
const LOG_KEY = "alongside.logs";

let logBuffer = [];

let logTimer = null;

function dlog(level, tag, detail){
  const now = new Date();
  const t = now.toLocaleTimeString("zh-CN", {hour12:false});
  const entry = { level, tag, detail: String(detail).slice(0, 800), t };
  const line = "[" + t + "] " + level + " " + tag + ": " + entry.detail;
  if(level === "ERR") console.error(line); else console.log(line);
  const panel = document.getElementById("logPanelBody");
  if(panel && document.getElementById("logPanel")?.classList.contains("open")){
    panel.textContent = line + "\n" + panel.textContent;
  }
  // 数据库后端：批量上报（1.5秒聚合），桥接不可用时降级到 localStorage
  logBuffer.push(entry);
  clearTimeout(logTimer);
  logTimer = setTimeout(flushLogs, 1500);
}

function flushLogs(){
  if(!logBuffer.length) return;
  // file:// 直开模式下没有桥接可上报（fetch file:// 必败），只留控制台输出
  if(!location.protocol.startsWith("http")){ logBuffer.length = 0; return; }
  const batch = logBuffer.splice(0);
  const payload = batch.map(e => ({ level: e.level, tag: e.tag, detail: "[" + e.t + "] " + e.detail }));
  /* apiFetch 只对 401/网络错误抛异常；非 2xx 会正常 resolve——必须检查 res.ok，
     否则服务端失败时批次已被 splice 出去，诊断日志静默永久丢失 */
  apiFetch("/api/logs", {
    method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify(payload),
  }).then(r => { if(!r.ok) throw new Error("HTTP " + r.status); }).catch(() => {
    // 降级：本地暂存最后 100 条，等桥接恢复
    try{
      const fallback = JSON.parse(localStorage.getItem(LOG_KEY) || "[]").concat(payload);
      while(fallback.length > 100) fallback.shift();
      localStorage.setItem(LOG_KEY, JSON.stringify(fallback));
    }catch(e2){}
  });
}

function dlogReq(tag, detail){ dlog("REQ", tag, detail); }

function dlogRes(tag, detail){ dlog("RES", tag, detail); }

function dlogErr(tag, detail){ dlog("ERR", tag, detail); }

/* 日志面板交互 */
async function fetchLogs(){
  try{
    const res = await apiFetch("/api/logs?limit=200");
    if(!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    return (data.logs || []).map(l => "[" + l.created_at + "] " + l.level + " " + l.tag + ": " + (l.detail || "")).join("\n");
  }catch(e){
    // 桥接不可用：显示本地降级缓存
    try{ return (JSON.parse(localStorage.getItem(LOG_KEY) || "[]")).map(l =>
      "[" + (l.t||"") + "] " + l.level + " " + l.tag + ": " + l.detail).join("\n") + "\n(桥接未连接，以上为本地降级缓存)"; }
    catch(e2){ return "(桥接未连接，无法读取日志)"; }
  }
}

function renderLogs(text){ $("#logPanelBody").textContent = text || "(暂无日志)"; }

export function bindLogging(){
  $("#logBtn").addEventListener("click", async ()=>{
    const p = $("#logPanel");
    if(p.classList.contains("open")){ p.classList.remove("open"); return; }
    p.classList.add("open");
    renderLogs("加载中…");
    renderLogs(await fetchLogs());
  });
  $("#logClose").addEventListener("click", ()=> $("#logPanel").classList.remove("open"));
  $("#logClear").addEventListener("click", async ()=>{
    // 数据库清空：桥接的 DELETE 端点（见 alongside-bridge.js）
    try{ await apiFetch("/api/logs", { method: "DELETE" }); }catch(e){}
    renderLogs("(已清空)");
  });
  $("#logCopy").addEventListener("click", async ()=>{
    const text = await fetchLogs();
    try{ await navigator.clipboard.writeText(text); showToast("日志已复制"); }
    catch(e){ showToast("复制失败，请手动选择面板中的文本"); }
  });
}

export { dlogErr, dlogReq, dlogRes };
