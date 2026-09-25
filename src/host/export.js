// export: host-page module. See docs/host-modules.md for ownership and startup.
import { $, askConfirm, showToast } from './dom.js';
import { NOTE_NAME, saveAll, setEditorHTML, updateWatch, workspaceHTML } from './workspace.js';
import {noteMarkdownPages} from './note-pages.js';
import {markdownZip,safeExportName} from './zip.js';

/* ---------- 存储：笔记存为 / 读取 .md（需求3） ---------- */
const MD_HEAD = "<!-- alongside-notes v1 -->\n";

async function downloadMD(){
  $('.document-actions')?.removeAttribute('open');
  try{
  const notebook=await noteMarkdownPages();
  /* 下载文件面向人读/外部工具：行尾硬换行标记 \（CommonMark；docToMarkdown 的标准输出）
     转为真实换行——库内 md 保留 \ 以便往返，出口文件不带走。围栏代码块内不动
     （``` 围栏里的 \ 可能是真实代码，如 shell 续行符；mindmap/diagram 源码同理）。 */
  const files=notebook.documents.map((page,index)=>{
  let fence = false;
  const body = page.content_md.split("\n").map(l => {
    if(/^\s*(```|~~~)/.test(l)) fence = !fence;
    return fence ? l : l.replace(/\\+$/, "");
  }).join("\n");
  return {name:String(index+1).padStart(Math.max(3,String(notebook.documents.length).length),'0')+'-'+safeExportName(page.title)+'.md',text:MD_HEAD+body};
  });
  const blob = markdownZip(files);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = safeExportName(notebook.title.replace(/ · 草稿$/,"")) + ".zip";
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  showToast('已导出 '+files.length+' 页 Markdown（ZIP）');
  }catch(e){showToast('导出失败：'+e.message);}
}

async function loadMDFile(){
  if(!await askConfirm("导入 Markdown 会覆盖当前工作区内容（会先在本浏览器创建一份本地备份），继续吗？")) return;
  const inp = document.createElement("input");
  inp.type = "file"; inp.accept = ".md,.markdown,.txt";
  inp.onchange = () => {
    const f = inp.files[0];
    if(!f) return;
    const r = new FileReader();
    r.onload = async () => {
      try{ localStorage.setItem("alongside.note.backup." + Date.now(), workspaceHTML()); }
      catch(e){ showToast("无法创建本地备份，已取消导入"); return; }
      await setEditorHTML(mdToNoteHTMLSafe(String(r.result)), "恢复旧版本");
      saveAll(); updateWatch();
      showToast("已读入「" + f.name + "」；原内容已本地备份");
    };
    r.onerror = () => showToast("文件读取失败，请重试");
    r.readAsText(f);
  };
  inp.click();
}

/* 导出笔记：精美单文件 HTML 由 HTML/PNG 两条导出共用 */
function buildPrettyExportHTML(){
    const bodyStyle = getComputedStyle(document.body);
    const v = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim() ||
                      bodyStyle.getPropertyValue(name).trim();
    const vars = ["--bg","--paper","--ink","--ink-2","--ink-3","--line","--accent","--accent-soft","--accent-line","--font","--font-serif"]
      .map(n => n + ":" + (bodyStyle.getPropertyValue(n).trim() || v(n))).join(";");
    const theme = document.body.dataset.theme || "auto";
    const title = NOTE_NAME || __alongsidePM.getTitleText(window.pmView) || "并肩笔记";
    const css = `:root{${vars}}
      body{ background:var(--bg); color:var(--ink); font-family:var(--font); margin:0; padding:48px 20px 80px; }
      main{ max-width:720px; margin:0 auto; line-height:1.9; font-size:15.5px; }
      h1,h2,h3,h4,.note-title,.h,.h2,.h3,.h4{ font-family:var(--font-serif); }
      .note-title{ font-size:30px; font-weight:800; margin:0 0 8px; padding-bottom:12px; border-bottom:1px solid var(--line); }
      .h{ font-size:23px; border-left:3px solid var(--accent); padding-left:12px; margin:2.2em 0 .8em; }
      .h2{ font-size:19px; margin:1.8em 0 .7em; } .h3{ font-size:16.5px; } .h4{ font-size:15px; color:var(--ink-2); }
      p{ margin:0 0 10px; } a{ color:var(--accent); }
      blockquote{ border-left:3px solid var(--accent-line); margin:12px 0; padding:6px 16px; color:var(--ink-2); background:color-mix(in srgb, var(--accent-soft) 40%, transparent); border-radius:0 8px 8px 0; }
      .wikilink{ color:var(--accent); background:var(--accent-soft); border-radius:6px; padding:1px 7px; text-decoration:none; }
      .art{ border:1px solid var(--line); border-left:3px solid var(--accent); border-radius:12px; padding:12px 16px; margin:16px 0; background:color-mix(in srgb, var(--accent-soft) 22%, var(--paper)); box-shadow:0 1px 2px rgba(0,0,0,.04),0 6px 18px rgba(0,0,0,.05); }
      .art-tag{ display:inline-flex; font-size:10.5px; color:var(--accent); background:var(--accent-soft); border-radius:99px; padding:2px 10px; margin-bottom:10px; }
      .art table{ border-collapse:collapse; width:100%; border-radius:8px; overflow:hidden; }
      .art th,.art td{ border:0; border-bottom:1px solid var(--line); padding:7px 12px; text-align:left; }
      .art th{ background:var(--accent-soft); color:var(--accent); font-weight:700; border-bottom:2px solid var(--accent-line); }
      .art tbody tr:nth-child(even) td{ background:color-mix(in srgb, var(--bg) 45%, transparent); }
      .art img{ max-width:100%; border-radius:10px; display:block; }
      .art-caption{ text-align:center; color:var(--ink-3); font-size:12px; margin-top:8px; }
      .todo-row{ display:flex; gap:9px; padding:4px 2px; align-items:flex-start; }
      .todo-box{ flex:none; width:15px; height:15px; margin-top:3px; border:1.5px solid var(--accent); border-radius:50%; }
      .todo-row.done .todo-box{ background:var(--accent); }
      .todo-row.done .todo-txt{ color:var(--ink-3); text-decoration:line-through; }
      .callout-line{ line-height:1.7; margin:2px 0; }
      .art.tip{ --tone:#0d9488; background:color-mix(in srgb,#0d9488 7%,var(--paper)); border-left-color:#0d9488; }
      .art.warn{ --tone:#d97706; background:color-mix(in srgb,#d97706 7%,var(--paper)); border-left-color:#d97706; }
      .art.note{ --tone:#0284c7; background:color-mix(in srgb,#0284c7 7%,var(--paper)); border-left-color:#0284c7; }
      .art.callout .art-tag{ color:var(--tone); background:color-mix(in srgb,var(--tone) 10%,var(--paper)); }
      mark.hl-yellow{ background:linear-gradient(transparent 42%,rgba(250,204,21,.55) 42%,rgba(250,204,21,.55) 94%,transparent 94%); }
      mark.hl-green{ background:linear-gradient(transparent 42%,rgba(74,222,128,.45) 42%,rgba(74,222,128,.45) 94%,transparent 94%); }
      mark.hl-blue{ background:linear-gradient(transparent 42%,rgba(96,165,250,.45) 42%,rgba(96,165,250,.45) 94%,transparent 94%); }
      mark.hl-pink{ background:linear-gradient(transparent 42%,rgba(244,114,182,.45) 42%,rgba(244,114,182,.45) 94%,transparent 94%); }
      figure.mermaid-fig{ margin:18px 0; text-align:center; }
      figure.mermaid-fig svg{ max-width:100%; height:auto; }
      pre.alongside-mermaid{ font-family:ui-monospace,Consolas,monospace; font-size:12.5px; line-height:1.6; background:color-mix(in srgb, var(--ink) 5%, var(--paper)); border:1px solid var(--line); border-radius:10px; padding:12px 16px; white-space:pre-wrap; }
      footer{ margin-top:56px; text-align:center; color:var(--ink-3); font-size:12px; }`;
    /* BN 内核：docToHTML 首块 heading 导出为 <h1>——替换为 .note-title 保持导出样式（含行内格式） */
    const rawContent = __alongsidePM.docToHTML(window.pmView.state.doc);
    /* Mermaid 块：用编辑器里已渲染的真实 SVG 内联替换源码 pre（导出文件无需 mermaid 库）。
       DOM 中 .bn-diagram-block/.bn-mindmap-block 的文档序与导出 HTML 中 alongside-mermaid pre 顺序一一对应；
       尚未渲染出 SVG 的（如 mindmap 大纲块）退化为样式化源码块。 */
    const diagramDomBlocks = Array.from(document.querySelectorAll(".bn-diagram-block, .bn-mindmap-block"));
    let domIdx = 0;
    const richContent = rawContent.replace(/<pre class="alongside-mermaid"[^>]*>([\s\S]*?)<\/pre>/g, (m, src) => {
      const domBlock = diagramDomBlocks[domIdx++];
      const svg = domBlock && domBlock.classList.contains("bn-diagram-block")
        ? domBlock.querySelector(".bn-diagram-preview svg") : null;
      return svg
        ? '<figure class="mermaid-fig">' + svg.cloneNode(true).outerHTML + "</figure>"
        : m;
    });
    const hasTitle = __alongsidePM.getTitleText(window.pmView);
    const content = hasTitle ? richContent.replace(/<h1([^>]*)>/, '<p class="note-title"$1>').replace(/<\/h1>/, "</p>") : richContent;
    /* 仅当文档标题为空时补 NOTE_NAME 兜底 */
    const head = hasTitle ? "" : '<p class="note-title">' + escT(title) + "</p>";
    const html = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
      "<title>" + escT(title) + " · 并肩</title><style>" + css + "</style></head><body data-theme=\"" + theme + "\">" +
      "<main>" + head + content + "<footer>并肩 · 悬浮陪伴气泡</footer></main></body></html>";
    return { html, title };
}

/* HTML 导出：单文件落盘 */
function exportPrettyHTML(){
  try{
    const { html, title } = buildPrettyExportHTML();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    a.download = title.replace(/[\\/:*?"<>|]/g, "_") + ".html";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    showToast("已导出精美 HTML（含当前主题）");
  }catch(e){ showToast("导出失败：" + e.message); }
}

/* PNG 导出：离屏 iframe 渲染同一份精美稿 → SVG foreignObject → canvas 栅格化。
   笔记图片先转 data URL（栅格化不允许任何外链资源）；2x 清晰度，大图降 1x 防内存超限。 */
async function exportNotePNG(){
  const { html, title } = buildPrettyExportHTML();
  const frame = document.createElement("iframe");
  Object.assign(frame.style, { position:"fixed", left:"-99999px", top:"0", width:"820px", height:"10px", border:"0" });
  document.body.appendChild(frame);
  try{
    await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new Error("渲染超时")), 6000);
      frame.onload = () => { clearTimeout(timer); ok(); };
      frame.srcdoc = html;
    });
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 60)));   // 等一帧完成排版
    const fdoc = frame.contentDocument;
    for(const img of [...fdoc.images]){
      if(!img.src || img.src.startsWith("data:")) continue;
      try{
        const blob = await (await fetch(img.src)).blob();
        img.src = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
      }catch(e){}
    }
    const w = Math.max(fdoc.documentElement.scrollWidth, 200);
    const h = Math.max(fdoc.documentElement.scrollHeight, 200);
    if(h > 15000) throw new Error("笔记太长（约 " + h + "px），单张 PNG 上限 15000px，请改用 HTML 导出");
    const scale = w * h > 12e6 ? 1 : 2;
    const xhtml = new XMLSerializer().serializeToString(fdoc.documentElement);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">' +
      '<foreignObject width="100%" height="100%">' + xhtml + "</foreignObject></svg>";
    const shot = new Image();
    await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new Error("栅格化超时")), 10000);
      shot.onload = () => { clearTimeout(timer); ok(); };
      shot.onerror = () => { clearTimeout(timer); fail(new Error("栅格化失败")); };
      shot.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    });
    const canvas = document.createElement("canvas");
    canvas.width = w * scale; canvas.height = h * scale;
    canvas.getContext("2d").drawImage(shot, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(res => canvas.toBlob(res, "image/png"));
    if(!blob) throw new Error("PNG 生成失败");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = title.replace(/[\\/:*?"<>|]/g, "_") + ".png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    showToast("已导出 PNG（" + canvas.width + "×" + canvas.height + "）");
  }catch(e){
    showToast("导出 PNG 失败：" + e.message);
  }finally{
    frame.remove();
  }
}

const documentActions = $(".document-actions");

function closeDocumentActions(){
  documentActions.open = false;
  $("#exportDrop").classList.remove("open");
}

export function bindExport(){
  $("#saveMdBtn").addEventListener("click", downloadMD);
  /* 打印 / 导出 PDF：print 样式只留笔记本体 */
  $("#printBtn").addEventListener("click", () => window.print());
  /* 导出下拉：主按钮开合菜单，两项分别走 HTML / PNG */
  $("#exportHtmlBtn").addEventListener("click", e => { e.stopPropagation(); $("#exportDrop").classList.toggle("open"); });
  $("#exportDrop").querySelectorAll("[data-exp]").forEach(btn => btn.addEventListener("click", async e => {
    e.stopPropagation();
    closeDocumentActions();
    if(btn.dataset.exp === "png") await exportNotePNG();
    else exportPrettyHTML();
  }));
  document.addEventListener("click", e => {
    const drop = $("#exportDrop");
    if(drop.classList.contains("open") && !drop.contains(e.target)) drop.classList.remove("open");
  });
  // Capture also covers buttons/editor controls that stop event bubbling.
  document.addEventListener("pointerdown", e => {
    if(documentActions.open && !documentActions.contains(e.target)) closeDocumentActions();
  }, true);
  document.addEventListener("click", e => {
    if(documentActions.open && !documentActions.contains(e.target)) closeDocumentActions();
  }, true);
  document.addEventListener("keydown", e => {
    if(e.key === "Escape" && documentActions.open){
      closeDocumentActions();
      documentActions.querySelector("summary").focus();
      e.preventDefault();
    }
  }, true);
  documentActions.addEventListener("toggle", () => {
    if(!documentActions.open) $("#exportDrop").classList.remove("open");
  });
}

export { downloadMD, loadMDFile };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get buildPrettyExportHTML(){ return buildPrettyExportHTML; },
});
