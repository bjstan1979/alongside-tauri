import { closeBookshelf } from './bookshelf.js';
import * as editorAdapter from './editor-adapter.js';
// formatting: host-page module. See docs/host-modules.md for ownership and startup.
import { aiRespond } from './chat.js';
import { $, askInput, showToast } from './dom.js';
import { t } from './i18n.js';
import { loadMDFile } from './export.js';
import { addUserMsg } from './messages.js';
import { useRealAPI } from './model-config.js';
import { toolNewNote } from './notes.js';
import { hideRef } from './selection.js';
import { logExchange, newId } from './sessions.js';
import { state } from './state.js';
import { activeProposal } from './proposals.js';
import { beginGenerating, finishGenerating, isGenerationStopped, showGenerationStopped } from './generation.js';
import { saveAll, updateWatch } from './workspace.js';
import {acquireTaskForeground} from './task-session.js';
import { showSettingsView } from './settings.js';
import { turnNotePage } from './note-pages.js';

async function beautifyNote(){
  if(!editorAdapter.getView()){ showToast(t("编辑器还没就绪")); return; }
  if(!useRealAPI()){ showToast(t("排版美化需要接入真实模型（右上角设置）")); return; }
  if(state.generating){ showToast(t("先等当前回应结束")); return; }
  const prompt = "请把这篇笔记重排得更好看：不改变原意、不增删观点；拆开过长的段落；三点以上并列的内容整理成表格或清单；结论、提醒、风险放进 [!tip]/[!warn] 提示块；统一标题层级与密度；高亮最多保留一两处最关键的。完成后用一句话说说你动了哪里。";
  state.selection = null; hideRef();
  state.activeTurn = newId("turn"); state.activeRequest = newId("req");
  try{
    beginGenerating();
    await acquireTaskForeground();
    addUserMsg(prompt, null, true);
    await logExchange("user", { text: prompt, quote: null, meta: { kind: "request" }, status: "complete" });
    await aiRespond(prompt, null); saveAll();
  }catch(err){
    if(isGenerationStopped(err)) showGenerationStopped();
    else showToast('排版未完成：'+(err?.message || '请重试'));
  }finally{ finishGenerating(); state.activeTurn = null; state.activeRequest = null; }
}

/* ---------- 格式工具栏 ---------- */
function execFmt(cmd){
  if(cmd === "insertUnorderedList" || cmd === "insertOrderedList"){
    const method = cmd === "insertUnorderedList" ? "pmToggleBulletList" : "pmToggleOrderedList";
    const toggle = editorAdapter.getPM()?.[method];
    const err = typeof toggle === "function" ? toggle(editorAdapter.getView()) : t("编辑器还没就绪");
    if(err) showToast(err);
    else { saveAll(); updateWatch(); }
    return;
  }
  if(cmd.startsWith("hl-")){ editorAdapter.getPM().pmToggleMark(editorAdapter.getView(), "highlight", cmd.slice(3)); saveAll(); return; }
  const err = editorAdapter.getPM().pmToggleMark(editorAdapter.getView(), cmd);   // null=成功，字符串=失败原因
  if(err) showToast(err);
  else saveAll();
}

function highlightSelection(){
  editorAdapter.getPM().pmToggleMark(editorAdapter.getView(), "highlight");
  saveAll();
}

function updateFmtBtnState(){
  document.querySelectorAll("#fmtBar button[data-cmd]").forEach(btn => {
    const cmd = btn.dataset.cmd;
    let active = false;
    // PM 选区检查 mark 激活态（PM 脚本未就绪时直接跳过，selectionchange 可能早于脚本加载）
    if(!editorAdapter.getView() || !editorAdapter.getView().hasFocus()) { btn.classList.remove("active"); return; }
    const { from, to, empty } = editorAdapter.getView().state.selection;
    if(empty){ btn.classList.remove("active"); return; }
    const markName = { bold: "bold", italic: "italic", underline: "underline", highlight: "backgroundColor" }[cmd];
    if(markName){
      editorAdapter.getView().state.doc.nodesBetween(from, to, node => {
        if(node.marks && node.marks.some(m => m.type.name === markName)) active = true;
      });
    }
    btn.classList.toggle("active", active);
  });
}

export function bindFormatting(){
  $("#undoEditBtn").addEventListener("click", () => {
    if(state.generating || state.toolExecuting || state.systemReplacing || state.switchingWorkspace || state.restoringRevision || activeProposal || window.__alongsideEditGuard?.active){
      showToast(t("请先结束当前操作或处理修改提案，再撤销修改"));return;
    }
    const editor=editorAdapter.getBN()?._editor;
    if(!editor || !editorAdapter.getView()){showToast(t("编辑器还没就绪"));return;}
    // Use the editor's gated undo stack, including its page/document baseline.
    // The AI snapshot rollback is separate and must not replace recent user edits.
    if(!editor.undo()){showToast(t("没有可撤销的修改"));return;}
    editor.focus();
  });
  const createThematicNote = async (options={}) => {
    /* Topics join the current shelf; new_role creates a separate shelf and companion. */
    const newShelf = !!options.new_role;
    const title = await askInput(t(newShelf ? "新书架名称（创建独立陪伴者，不会加入当前书架）" : "当前书架的新主题笔记标题"), { placeholder: t(newShelf ? "未命名书架" : "未命名笔记") });
    if(title === null) return;   // 取消
    const previousShelf = state.bookshelfUid;
    const button = newShelf ? $('#bookshelfCreate') : $('#newNoteBtn');
    button.disabled = true;
    try{
      const out = await toolNewNote(title.trim() || t(newShelf ? "未命名书架" : "未命名笔记"),options);
      showToast(out.split("。")[0] + "。");
      if(newShelf && state.bookshelfUid !== previousShelf && out.includes('已创建')){
        closeBookshelf();
        showSettingsView('persona');
        $('#settings').classList.add('open');
        $('#companionName').focus();
      }
    }catch(e){ showToast(e.message || String(e)); }
    finally{ button.disabled = false; }
  };
  $("#newNoteBtn").addEventListener("click", async () => {
    /* 菜单里的第一项只新增当前笔记的一页；新主题笔记仍在书架视图里创建。 */
    try {
      const out = await turnNotePage('create');
      if (out?.summary) showToast(out.summary);
    } catch (e) { showToast(e.message || String(e)); }
  });
  $('#bookshelfCreate').addEventListener('click',()=>createThematicNote({new_role:true}));
  $("#createCompanionBtn").addEventListener("click",()=>{
    $('#settings').classList.remove('open');
    createThematicNote({new_role:true});
  });
  $("#loadMdBtn").addEventListener("click", loadMDFile);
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
  document.querySelectorAll("#fmtBar button[data-cmd]").forEach(btn => {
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
  let frame = null;
  document.addEventListener("selectionchange", () => {
    if(frame !== null)return;
    frame = requestAnimationFrame(()=>{frame=null;updateFmtBtnState();});
  });
}

export { beautifyNote };
