// formatting: host-page module. See docs/host-modules.md for ownership and startup.
import { aiRespond } from './chat.js';
import { $, showToast } from './dom.js';
import { loadMDFile } from './export.js';
import { addUserMsg } from './messages.js';
import { useRealAPI } from './model-config.js';
import { toolNewNote } from './notes.js';
import { hideRef } from './selection.js';
import { logExchange, newId } from './sessions.js';
import { state } from './state.js';
import { saveAll, updateWatch } from './workspace.js';

async function beautifyNote(){
  if(!window.pmView){ showToast("编辑器还没就绪"); return; }
  if(!useRealAPI()){ showToast("排版美化需要接入真实模型（右上角设置）"); return; }
  if(state.generating){ showToast("先等当前回应结束"); return; }
  const prompt = "请把这篇笔记重排得更好看：不改变原意、不增删观点；拆开过长的段落；三点以上并列的内容整理成表格或清单；结论、提醒、风险放进 [!tip]/[!warn] 提示块；统一标题层级与密度；高亮最多保留一两处最关键的。完成后用一句话说说你动了哪里。";
  state.selection = null; hideRef();
  state.activeTurn = newId("turn"); state.activeRequest = newId("req");
  addUserMsg(prompt, null, true);
  await logExchange("user", { text: prompt, quote: null, meta: { kind: "request" }, status: "complete" });
  try{ await aiRespond(prompt, null); saveAll(); }
  finally{ state.activeTurn = null; state.activeRequest = null; }
}

/* ---------- 格式工具栏 ---------- */
function execFmt(cmd){
  if(cmd === "insertUnorderedList" || cmd === "insertOrderedList"){
    const method = cmd === "insertUnorderedList" ? "pmToggleBulletList" : "pmToggleOrderedList";
    const toggle = window.__alongsidePM?.[method];
    const err = typeof toggle === "function" ? toggle(window.pmView) : "编辑器还没就绪";
    if(err) showToast(err);
    else { saveAll(); updateWatch(); }
    return;
  }
  if(cmd.startsWith("hl-")){ window.__alongsidePM.pmToggleMark(window.pmView, "highlight", cmd.slice(3)); saveAll(); return; }
  const err = window.__alongsidePM.pmToggleMark(window.pmView, cmd);   // null=成功，字符串=失败原因
  if(err) showToast(err);
  else saveAll();
}

/* 标题分级下拉：把当前段落在 h/h2/h3/h4/正文 之间切换 */
function applyHeading(cls){
  const err = window.__alongsidePM.pmApplyHeading(window.pmView, cls);
  if(err) showToast(err);
  else { saveAll(); updateWatch(); }
}

const hDrop = $("#hDrop"), hMenu = $("#hMenu");

function highlightSelection(){
  window.__alongsidePM.pmToggleMark(window.pmView, "highlight");
  saveAll();
}

function updateFmtBtnState(){
  document.querySelectorAll("#fmtBar button").forEach(btn => {
    const cmd = btn.dataset.cmd;
    let active = false;
    // PM 选区检查 mark 激活态（PM 脚本未就绪时直接跳过，selectionchange 可能早于脚本加载）
    if(!window.pmView || !window.pmView.hasFocus()) { btn.classList.remove("active"); return; }
    const { from, to, empty } = window.pmView.state.selection;
    if(empty){ btn.classList.remove("active"); return; }
    const markName = { bold: "bold", italic: "italic", underline: "underline", highlight: "backgroundColor" }[cmd];
    if(markName){
      window.pmView.state.doc.nodesBetween(from, to, node => {
        if(node.marks && node.marks.some(m => m.type.name === markName)) active = true;
      });
    }
    btn.classList.toggle("active", active);
  });
}

export function bindFormatting(){
  $("#newNoteBtn").addEventListener("click", async () => {
    const title = prompt("新笔记的标题：", "");
    if(title === null) return;   // 取消
    const out = await toolNewNote(title.trim() || "未命名笔记");
    showToast(out.split("。")[0] + "。");
  });
  $("#loadMdBtn").addEventListener("click", loadMDFile);
  $("#hDropBtn").addEventListener("mousedown", e => e.preventDefault());
  $("#hDropBtn").addEventListener("click", e => {
    e.stopPropagation();
    hDrop.classList.toggle("open");
  });
  hMenu.querySelectorAll("button").forEach(b => {
    b.addEventListener("mousedown", e => e.preventDefault());
    b.addEventListener("click", e => {
      e.stopPropagation();
      applyHeading(b.dataset.h);
      hDrop.classList.remove("open");
    });
  });
  document.addEventListener("click", e => {
    if(hDrop.classList.contains("open") && !hDrop.contains(e.target)) hDrop.classList.remove("open");
  });
  /* 全屏放大：图表预览 SVG / 图片块（样式 #lightbox 沿用；处理逻辑随旧 art 委托退役后重建为通用版） */
  document.addEventListener("click", e => {
    if(e.ctrlKey || e.metaKey) return;   // Ctrl+点击是下锚，别抢
    const svg = e.target.closest ? e.target.closest(".bn-diagram-preview svg") : null;
    const img = e.target.closest ? e.target.closest('[data-content-type="image"] img') : null;
    if(!svg && !img) return;
    e.preventDefault();
    const box = document.createElement("div");
    box.id = "lightbox";
    if(svg){
      const clone = svg.cloneNode(true);
      /* mermaid 内部样式表按 #svg-id 作用域——克隆体必须换新 id 并同步重写选择器，
         否则规则全部失配、节点填充回落纯黑（实测事故）。style 合并追加，不覆盖。 */
      const oldId = svg.id || "";
      const newId = "lb-mermaid-" + Date.now().toString(36);
      if(oldId) clone.setAttribute("id", newId);
      if(oldId) for(const st of clone.querySelectorAll("style")) st.textContent = st.textContent.split("#" + oldId).join("#" + newId);
      clone.removeAttribute("width"); clone.removeAttribute("height");
      clone.setAttribute("style", ((svg.getAttribute("style") || "") +
        ";max-width:92vw; max-height:92vh; width:auto; height:auto; background:" + (svg.style.backgroundColor || "#fff") + "; border-radius:10px; box-shadow:0 24px 80px rgba(0,0,0,.5);"));
      box.appendChild(clone);
    } else {
      const big = document.createElement("img");
      big.src = img.src;
      box.appendChild(big);
    }
    document.body.appendChild(box);
    box.addEventListener("click", () => box.remove());
  });
  document.querySelectorAll("#fmtBar button").forEach(btn => {
    // mousedown 阻止焦点转移，保住工作区选区
    btn.addEventListener("mousedown", e => e.preventDefault());
    btn.addEventListener("click", () => {
      const cmd = btn.dataset.cmd;
      if(cmd === "highlight") highlightSelection();
      else execFmt(cmd);
      // 更新按钮激活态
      setTimeout(updateFmtBtnState, 10);
    });
  });
  /* 选中文字时同步按钮激活态 */
  document.addEventListener("selectionchange", () => setTimeout(updateFmtBtnState, 10));
}

export { beautifyNote };
