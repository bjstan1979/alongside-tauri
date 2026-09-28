// notes-list: host-page module. See docs/host-modules.md for ownership and startup.
import { apiFetch } from './bridge.js';
import { $, el, showToast } from './dom.js';
import { t } from './i18n.js';
import { toolLoadNote } from './notes.js';
import { state } from './state.js';

/* ---------- 历史笔记面板：列表 / 加载 / 删除 ---------- */
const notesPanel = $("#notesPanel");

let notesRows = [], notesDelArm = null;

async function notesListRefresh(){
  const list = $("#notesList");
  list.innerHTML = '<div class="notes-empty">' + t('加载中…') + '</div>';
  try{
    const res = await apiFetch("/api/notes?limit=100");
    if(!res.ok) throw new Error("HTTP " + res.status);
    const d = await res.json();
    notesRows = d.notes || d || [];
    notesDelArm = null;
    notesRender();
  }catch(e){
    list.replaceChildren(el('div','notes-empty', t('加载失败：')+(e.message || e)));
  }
}

function notesRender(){
  const list = $("#notesList");
  const kw = $("#notesFilter").value.trim();
  const rows = notesRows.filter(r => !kw || (r.title || "").includes(kw));
  if(!rows.length){ list.innerHTML = '<div class="notes-empty">' + (kw ? t("没有匹配的笔记") : t("还没有存过笔记")) + "</div>"; return; }
  list.innerHTML = "";
  for(const r of rows){
    const row = el("div", "note-row");
    row.dataset.uid = r.note_uid;
    const main = el("div", "n-main");
    const titleEl = el("div", "n-title");
    titleEl.textContent = r.title || t("（无标题）");
    if(r.note_uid === state.noteUid){ const cur = el("span", "cur", t("当前")); titleEl.appendChild(cur); }
    const meta = el("div", "n-meta", (r.updated_at || "") + " · " + (r.words || 0) + " 字 · " + String(r.note_uid || "").slice(-8));
    main.appendChild(titleEl); main.appendChild(meta);
    const del = el("button", "n-del", t("删除"));
    del.title = r.note_uid === state.noteUid ? t("当前笔记不可删除") : t("删除这篇笔记（二次确认）");
    if(r.note_uid === state.noteUid) del.disabled = true;
    del.addEventListener("click", async ev => {
      ev.stopPropagation();
      if(notesDelArm === del){ del.classList.remove("arm"); del.textContent = t("删除"); notesDelArm = null;
        try{
          const res = await apiFetch("/api/notes/delete", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ note_uid: r.note_uid }) });
          const d = await res.json().catch(() => ({}));
          if(!res.ok) throw new Error(d.error || ("HTTP " + res.status));
          showToast("已删除《" + (r.title || "") + "》");
          notesListRefresh();
        }catch(e2){ showToast(t("删除失败：") + (e2.message || e2)); }
        return;
      }
      if(notesDelArm){ notesDelArm.classList.remove("arm"); notesDelArm.textContent = t("删除"); }
      notesDelArm = del; del.classList.add("arm"); del.textContent = t("确认删除");
      setTimeout(() => { if(notesDelArm === del){ del.classList.remove("arm"); del.textContent = t("删除"); notesDelArm = null; } }, 3000);
    });
    row.addEventListener("click", async () => {
      if(r.note_uid === state.noteUid){ showToast(t("这篇就是当前笔记")); return; }
      if(state.generating){ showToast(t("正在生成回复，稍后再切换")); return; }
      showToast("加载《" + (r.title || "") + "》…");
      notesPanel.classList.remove("open");
      const summary = await toolLoadNote(r.note_uid);
      showToast(String(summary || "").startsWith("已加载") ? "已加载《" + (r.title || "") + "》" : String(summary).slice(0, 60));
    });
    row.appendChild(main); row.appendChild(del);
    list.appendChild(row);
  }
}

/* 拖选复制不误关（同设置面板 mousedown 起点守卫） */
let notesDownIn = false;

export function bindNotesList(){
  $("#notesBtn").addEventListener("click", e => {
    e.stopPropagation();
    $("#settings").classList.remove("open"); /* 顶栏弹层互斥：开历史笔记先收设置面板 */
    const opening = !notesPanel.classList.contains("open");
    notesPanel.classList.toggle("open");
    if(opening){ $("#notesFilter").value = ""; notesListRefresh(); }
  });
  $("#notesFilter").addEventListener("input", notesRender);
  document.addEventListener("alongside:locale", notesRender);
  notesPanel.addEventListener("click", e => e.stopPropagation());
  document.addEventListener("mousedown", e => { notesDownIn = notesPanel.contains(e.target); }, true);
  document.addEventListener("click", e => { if(!notesDownIn && notesPanel.classList.contains("open") && !notesPanel.contains(e.target)) notesPanel.classList.remove("open"); notesDownIn = false; });
}
