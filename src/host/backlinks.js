// backlinks: host-page module. See docs/host-modules.md for ownership and startup.
import { apiFetch } from './bridge.js';
import { $, esc, showToast } from './dom.js';
import { toolLoadNote } from './notes.js';
import { state, workspaceScope } from './state.js';
import { NOTE_NAME, inWorkspace } from './workspace.js';

/* ---------- 双向链接：[[笔记标题]] 跳转 + 反向链接 ---------- */
const WIKI_RE = /\[\[([^\]\|]+)\]\]/g;

function wikiTargets(md){
  return [...new Set([...String(md || "").matchAll(WIKI_RE)].map(m => m[1].trim()).filter(Boolean))];
}

/* 当前笔记的链接目标与反向链接，渲染 #backlinks 面板 */
async function refreshBacklinks(generation){
  const panel = $("#backlinks");
  if(!panel) return;
  if(generation == null){
    generation = (refreshBacklinks._generation || 0) + 1;
    refreshBacklinks._generation = generation;
  }
  const curTitle = (NOTE_NAME || "").replace(/ · 草稿$/, "");
  const noteUid = state.noteUid;
  const scope = workspaceScope.capture({lane:'backlinks'});
  if(!curTitle){ panel.innerHTML = ""; return; }
  try{
    // 链接目标优先从当前 PM doc 实时取（未保存的 [[ ]] 也能看到）
    const curMd = window.pmView ? window.pmView.state.doc.textContent : "";
    const targets = wikiTargets(curMd);
    // 反向链接：搜其它笔记里引用当前标题的（排除自身）
    const back = await apiFetch("/api/notes?q=" + encodeURIComponent("[[" + curTitle + "]]"));
    const { notes = [] } = back.ok ? await back.json() : { notes: [] };
    if(!scope.current() || generation !== refreshBacklinks._generation || state.noteUid !== noteUid ||
       (NOTE_NAME || "").replace(/ · 草稿$/, "") !== curTitle) return;
    // 列表接口返回的是 excerpt（content_md 前300字）不是 content_md
    const inbounds = notes.filter(n => n.title !== curTitle && (n.content_md || n.excerpt || "").includes("[[" + curTitle + "]]"));
    let html = "";
    if(targets.length) html += '<div class="bl-head">链接到 →</div>' + targets.map(t => '<span class="bl-item" data-target="' + esc(t) + '">' + esc(t) + "</span>").join("");
    if(inbounds.length) html += '<div class="bl-head" style="margin-top:8px">← 被这些笔记引用</div>' + inbounds.map(n => '<span class="bl-item" data-target="' + esc(n.title) + '">' + esc(n.title) + "</span>").join("");
    panel.innerHTML = html;
  }catch(e){ /* 桥接不在：面板留空 */ }
}

/* wikilink 点击：跳转到目标笔记（正文点击委托 + 反链面板点击） */
async function openWikiTarget(name){
  const clean = String(name || "").trim();
  if(!clean) return;
  try{
    const res = await apiFetch("/api/notes/search", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({q:clean}) });
    const data = await res.json();
    const exact = (data.notes || []).filter(n => n.ref === clean);
    if(exact.length !== 1){ showToast(exact.length ? "有多篇同名笔记，请从搜索结果选择" : "没找到《" + clean + "》"); return; }
    const msg = await toolLoadNote(exact[0].note_uid);
    showToast(msg.startsWith("《") ? "已打开《" + clean + "》" : msg);
  }catch(e){ showToast("打开失败：" + e.message); }
}

export function bindBacklinks(){
  document.addEventListener("click", e => {
    const wl = e.target.closest(".wikilink");
    if(wl && inWorkspace(e.target)){ e.preventDefault(); openWikiTarget(wl.dataset.target); return; }
    const bl = e.target.closest("#backlinks .bl-item");
    if(bl){ openWikiTarget(bl.dataset.target); }
  });
}

export { refreshBacklinks };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get refreshBacklinks(){ return refreshBacklinks; },
});
