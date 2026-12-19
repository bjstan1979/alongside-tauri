import * as editorAdapter from './editor-adapter.js';
// export: host-page module. See docs/host-modules.md for ownership and startup.
import { $, askConfirm, showToast } from './dom.js';
import { t } from './i18n.js';
import { NOTE_NAME, saveAll, setEditorHTML, updateWatch, workspaceHTML } from './workspace.js';
import {noteMarkdownPages} from './note-pages.js';
import {markdownZip,safeExportName} from './zip.js';
import {
  base64ToUint8Array,
  buildSiblingImageResolver,
  extractMarkdownFromZip,
  fetchRemoteImageDataUrl,
  resolveMarkdownImages,
  uploadImageDataUrl,
} from './md-import-bundle.js';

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
  }catch(e){showToast(t('导出失败：')+e.message);}
}

const MD_DROP_ACCEPT = /\.(?:md|markdown|zip)$/i;
const ZIP_ACCEPT = /\.zip$/i;
const MAX_MD_DROP_BYTES = 10 * 1024 * 1024;
const MAX_ZIP_IMPORT_BYTES = 100 * 1024 * 1024;

function isWorkspaceEmpty(){
  const bn = typeof editorAdapter.getBN === "function" ? editorAdapter.getBN() : null;
  if (bn && typeof bn.getDocument === "function") {
    const hasBlock = (blocks) => Array.isArray(blocks) && blocks.some(b => {
      if (!b || typeof b !== "object") return false;
      if (b.type !== "paragraph") return true;
      if (typeof b.content === "string" && b.content.trim()) return true;
      if (Array.isArray(b.content) && b.content.some(c => (typeof c === "string" ? c : c?.text || "").trim())) return true;
      return hasBlock(b.children);
    });
    return !hasBlock(bn.getDocument());
  }
  const text = editorAdapter.getView()?.state?.doc?.textContent || "";
  return !text.trim();
}

function readFileAsText(file){
  if(typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ""));
    r.onerror = () => reject(new Error("read failed"));
    r.readAsText(file);
  });
}

async function readFileAsBytes(file){
  if(file instanceof Uint8Array) return file;
  if(typeof file.arrayBuffer === "function") return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result));
    r.onerror = () => reject(new Error("read failed"));
    r.readAsArrayBuffer(file);
  });
}

function isZipFile(file, preloaded){
  if(preloaded && preloaded.kind) return preloaded.kind === "zip";
  const name = String(file?.name || "");
  const type = String(file?.type || "").toLowerCase();
  return ZIP_ACCEPT.test(name) || type === "application/zip" || type === "application/x-zip-compressed";
}

function formatImportImageSuffix({ importedCount, missingCount, failedRemoteCount }){
  const parts = [];
  if(importedCount > 0) parts.push("含 " + importedCount + " 张图片");
  if(missingCount > 0) parts.push(missingCount + " 张本地图片未找到");
  if(failedRemoteCount > 0) parts.push(failedRemoteCount + " 张远程图片保留原链接");
  return parts.length ? "（" + parts.join("，") + "）" : "";
}

async function importMarkdownFile(file, { confirmIfNonEmpty = true, localPath = null, siblingFiles = [], preloaded = null } = {}){
  if(!file && !preloaded) return false;
  if(editorAdapter.isWorkspaceLocked()){
    showToast(t("当前正文区已锁定，请稍后再导入"));
    return false;
  }
  const fileName = String(preloaded?.name || file?.name || "document.md");
  const fileSize = typeof preloaded?.size === "number" ? preloaded.size : file?.size;
  const zipMode = isZipFile(file, preloaded);
  const maxBytes = zipMode ? MAX_ZIP_IMPORT_BYTES : MAX_MD_DROP_BYTES;
  if(typeof fileSize === "number" && fileSize > maxBytes){
    showToast(zipMode ? t("ZIP 压缩包过大（上限 100 MB），无法导入") : t("Markdown 文件过大（上限 10 MB），无法导入"));
    return false;
  }
  const hasContent = !isWorkspaceEmpty();
  if(confirmIfNonEmpty && hasContent){
    if(!await askConfirm(t("导入 Markdown 会覆盖当前工作区内容（会先在本浏览器创建一份本地备份），继续吗？"))) return false;
  }

  let finalText;
  let totalStats = { importedCount: 0, missingCount: 0, failedRemoteCount: 0 };

  if(zipMode){
    let bytes;
    try{
      bytes = preloaded?.bytesBase64 ? base64ToUint8Array(preloaded.bytesBase64) : await readFileAsBytes(file);
    }catch{
      showToast(t("文件读取失败，请重试"));
      return false;
    }
    try{
      const { docs, resolveZipImage } = await extractMarkdownFromZip(bytes);
      const renderedDocs = [];
      for(const doc of docs){
        const r = await resolveMarkdownImages(doc.text, {
          resolveLocalImage: ref => resolveZipImage(doc.baseDir, ref),
          fetchRemoteImage: fetchRemoteImageDataUrl,
          uploadDataUrl: uploadImageDataUrl,
        });
        renderedDocs.push(r.markdown);
        totalStats.importedCount += r.importedCount;
        totalStats.missingCount += r.missingCount;
        totalStats.failedRemoteCount += r.failedRemoteCount;
      }
      finalText = renderedDocs.join("\n\n---\n\n");
    }catch(e){
      showToast(t("ZIP 导入失败：") + (e && e.message || e));
      return false;
    }
  } else {
    let raw;
    try{
      raw = preloaded?.text != null ? preloaded.text : await readFileAsText(file);
    }catch{
      showToast(t("文件读取失败，请重试"));
      return false;
    }
    const text = String(raw || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const desktopReader = localPath && typeof window !== "undefined" && typeof window.alongsideDesktop?.readLocalImage === "function"
      ? (ref => window.alongsideDesktop.readLocalImage(localPath, ref))
      : null;
    const siblingReader = !desktopReader && siblingFiles && siblingFiles.length
      ? buildSiblingImageResolver(siblingFiles)
      : null;
    const r = await resolveMarkdownImages(text, {
      resolveLocalImage: desktopReader || siblingReader,
      fetchRemoteImage: fetchRemoteImageDataUrl,
      uploadDataUrl: uploadImageDataUrl,
    });
    finalText = r.markdown;
    totalStats = { importedCount: r.importedCount, missingCount: r.missingCount, failedRemoteCount: r.failedRemoteCount };
  }

  if(hasContent){
    try{ localStorage.setItem("alongside.note.backup." + Date.now(), workspaceHTML()); }
    catch{ showToast(t("无法创建本地备份，已取消导入")); return false; }
  }
  const ok = await setEditorHTML(mdToNoteHTMLSafe(finalText), "导入 Markdown");
  if(!ok) return false;
  saveAll(); updateWatch();
  const imgSuffix = formatImportImageSuffix(totalStats);
  showToast(hasContent
    ? ("已读入「" + fileName + "」" + imgSuffix + "；原内容已本地备份")
    : (t("已导入 Markdown：") + fileName + imgSuffix));
  return true;
}

async function loadMDFile(){
  $(".document-actions")?.removeAttribute("open");
  if(!await askConfirm(t("导入 Markdown 会覆盖当前工作区内容（会先在本浏览器创建一份本地备份），继续吗？"))) return;
  if(typeof window !== "undefined" && typeof window.alongsideDesktop?.pickImportFile === "function" && typeof window.alongsideDesktop?.readImportFile === "function"){
    try{
      const picked = await window.alongsideDesktop.pickImportFile(t("选择要导入的 Markdown 或 ZIP 文件"));
      if(!picked) return;
      const loaded = await window.alongsideDesktop.readImportFile(picked);
      if(!loaded){ showToast(t("文件读取失败，请重试")); return; }
      await importMarkdownFile({ name: loaded.name, size: loaded.size }, {
        confirmIfNonEmpty: false,
        localPath: loaded.path || picked,
        preloaded: loaded,
      });
    }catch(e){
      const msg = typeof e === "string" ? e : (e && e.message ? e.message : "");
      showToast(t("文件读取失败，请重试") + (msg ? "：" + msg : ""));
    }
    return;
  }
  const inp = document.createElement("input");
  inp.type = "file"; inp.accept = ".md,.markdown,.txt,.zip";
  inp.onchange = async () => {
    const f = inp.files[0];
    if(!f) return;
    await importMarkdownFile(f, { confirmIfNonEmpty: false });
  };
  inp.click();
}

function hasDraggedFiles(dt){
  return !!dt && Array.from(dt.types || []).includes("Files");
}

function isImageOnlyDrag(dt){
  const items = dt?.items ? Array.from(dt.items).filter(it => it.kind === "file") : [];
  return items.length > 0 && items.every(it => /^image\//i.test(it.type || ""));
}

function bindMarkdownDrop(){
  const noteColumn = $(".workspace-note-column") || $(".page");
  if(!noteColumn) return;
  const setActive = on => {
    noteColumn.classList.toggle("md-drop-active", on);
    if(on) noteColumn.dataset.mdDropHint = t("松开鼠标导入 Markdown / ZIP 到正文区");
  };
  const onDragOver = e => {
    if(!hasDraggedFiles(e.dataTransfer) || isImageOnlyDrag(e.dataTransfer)) return;
    e.preventDefault();
    if(e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    setActive(true);
  };
  noteColumn.addEventListener("dragenter", onDragOver, true);
  noteColumn.addEventListener("dragover", onDragOver, true);
  noteColumn.addEventListener("dragleave", e => {
    if(!e.relatedTarget || !noteColumn.contains(e.relatedTarget)) setActive(false);
  }, true);
  noteColumn.addEventListener("drop", async e => {
    setActive(false);
    const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    if(!files.length) return;
    const mdFile = files.find(f => MD_DROP_ACCEPT.test(f.name));
    if(!mdFile) return;
    e.preventDefault();
    e.stopPropagation();
    const siblingFiles = files.filter(f => f !== mdFile);
    await importMarkdownFile(mdFile, { confirmIfNonEmpty: true, siblingFiles });
  }, true);

  if(typeof window !== "undefined"){
    const pointInColumn = (x, y) => {
      if(typeof x !== "number" || typeof y !== "number") return true;
      const dpr = window.devicePixelRatio || 1;
      const rect = noteColumn.getBoundingClientRect();
      const hitCss = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      const hitPhys = (x / dpr) >= rect.left && (x / dpr) <= rect.right && (y / dpr) >= rect.top && (y / dpr) <= rect.bottom;
      return hitCss || hitPhys;
    };
    window.__alongsideDesktopDragState = (phase, x, y) => {
      if(phase === "over") setActive(pointInColumn(x, y));
      else setActive(false);
    };
    window.__alongsideDesktopDrop = async (paths, x, y) => {
      setActive(false);
      if(!Array.isArray(paths) || !paths.length || !pointInColumn(x, y)) return false;
      const target = paths.find(fp => MD_DROP_ACCEPT.test(String(fp || "")));
      if(!target || typeof window.alongsideDesktop?.readImportFile !== "function") return false;
      try{
        const loaded = await window.alongsideDesktop.readImportFile(target);
        if(!loaded) return false;
        return await importMarkdownFile({ name: loaded.name, size: loaded.size }, {
          confirmIfNonEmpty: true,
          localPath: loaded.path || target,
          preloaded: loaded,
        });
      }catch(e){
        const msg = typeof e === "string" ? e : (e && e.message ? e.message : "");
      showToast(t("文件读取失败，请重试") + (msg ? "：" + msg : ""));
        return false;
      }
    };
  }
}

/* 导出笔记：精美单文件 HTML 由 HTML/PNG 两条导出共用 */
function buildPrettyExportHTML(){
    const bodyStyle = getComputedStyle(document.body);
    const v = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim() ||
                      bodyStyle.getPropertyValue(name).trim();
    const vars = ["--bg","--paper","--ink","--ink-2","--ink-3","--line","--accent","--accent-soft","--accent-line","--font-sans","--font","--font-serif","--font-mono"]
      .map(n => n + ":" + (bodyStyle.getPropertyValue(n).trim() || v(n))).join(";");
    const theme = document.body.dataset.theme || "auto";
    const title = state.bookTitle || NOTE_NAME || editorAdapter.getPM().getTitleText(editorAdapter.getView()) || "并肩笔记";
    const css = `:root{${vars}}
      body{ background:var(--bg); color:var(--ink); font-family:var(--font-sans); margin:0; padding:48px 20px 80px; }
      main{ max-width:720px; margin:0 auto; line-height:1.82; font-size:15.5px; }
      h1,h2,.note-title,.h,.h2{ font-family:var(--font-serif); }
      h3,h4,.h3,.h4{ font-family:var(--font-sans); font-weight:600; }
      .note-title{ font-size:28px; font-weight:700; margin:0 0 8px; padding-bottom:12px; border-bottom:1px solid var(--line); }
      .h{ font-size:24px; border-left:3px solid var(--accent); padding-left:12px; margin:2.2em 0 .8em; }
      .h2{ font-size:20px; margin:1.8em 0 .7em; } .h3{ font-size:16px; } .h4{ font-size:15.5px; color:var(--ink-2); }
      p{ margin:0 0 10px; } a{ color:var(--accent); }
      blockquote{ border-left:3px solid var(--accent-line); margin:12px 0; padding:6px 16px; color:var(--ink-2); background:color-mix(in srgb, var(--accent-soft) 40%, transparent); border-radius:0 8px 8px 0; }
      .wikilink{ color:var(--accent); background:var(--accent-soft); border-radius:6px; padding:1px 7px; text-decoration:none; }
      .art{ border:1px solid var(--line); border-left:3px solid var(--accent); border-radius:12px; padding:12px 16px; margin:16px 0; background:color-mix(in srgb, var(--accent-soft) 22%, var(--paper)); box-shadow:0 1px 2px rgba(0,0,0,.04),0 6px 18px rgba(0,0,0,.05); }
      .art-tag{ display:inline-flex; font-size:11px; color:var(--accent); background:var(--accent-soft); border-radius:99px; padding:2px 10px; margin-bottom:10px; }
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
      pre.alongside-mermaid{ font-family:var(--font-mono); font-size:13px; line-height:1.6; background:color-mix(in srgb, var(--ink) 5%, var(--paper)); border:1px solid var(--line); border-radius:10px; padding:12px 16px; white-space:pre-wrap; }
      footer{ margin-top:56px; text-align:center; color:var(--ink-3); font-size:12px; }`;
    /* BN 内核：docToHTML 首块 heading 导出为 <h1>——替换为 .note-title 保持导出样式（含行内格式） */
    const rawContent = editorAdapter.getPM().docToHTML(editorAdapter.getView().state.doc);
    /* Mermaid 块：用编辑器里已渲染的真实 SVG 内联替换源码 pre（导出文件无需 mermaid 库）。
       DOM 中 .bn-diagram-block/.bn-mindmap-block 的文档序与导出 HTML 中 alongside-mermaid pre 顺序一一对应；
       尚未渲染出 SVG 的（如 mindmap 大纲块）退化为样式化源码块。 */
    const diagramDomBlocks = Array.from(document.querySelectorAll(".bn-diagram-block, .bn-mindmap-block"))
      .filter(el => el.classList.contains("bn-diagram-block") || (el.textContent || "").trim().length > 0);
    let domIdx = 0;
    const richContent = rawContent.replace(/<pre class="alongside-mermaid"[^>]*>([\s\S]*?)<\/pre>/g, (m) => {
      const domBlock = diagramDomBlocks[domIdx++];
      const svg = domBlock && domBlock.classList.contains("bn-diagram-block")
        ? domBlock.querySelector(".bn-diagram-preview svg") : null;
      return svg
        ? '<figure class="mermaid-fig">' + svg.cloneNode(true).outerHTML + "</figure>"
        : m;
    });
    const hasTitle = editorAdapter.getPM().getTitleText(editorAdapter.getView());
    const content = hasTitle ? richContent.replace(/^\s*<h1([^>]*)>([\s\S]*?)<\/h1>/, '<p class="note-title"$1>$2</p>') : richContent;
    /* 仅当文档标题为空时补 NOTE_NAME 兜底 */
    const head = hasTitle ? "" : '<p class="note-title">' + escT(title) + "</p>";
    const html = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
      "<title>" + escT(title) + " · 并肩</title><style>" + css + "</style></head><body data-theme=\"" + theme + "\">" +
      "<main>" + head + content + "<footer>并肩 · AI陪伴笔记</footer></main></body></html>";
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
    showToast(t("已导出精美 HTML（含当前主题）"));
  }catch(e){ showToast(t("导出失败：") + e.message); }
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
    showToast(t("导出 PNG 失败：") + e.message);
  }finally{
    frame.remove();
  }
}

const documentActions = $(".document-actions");

function closeDocumentActions(){
  documentActions.open = false;
}

export function bindExport(){
  bindMarkdownDrop();
  $("#saveMdBtn").addEventListener("click", downloadMD);
  /* 打印 / 导出 PDF：print 样式只留笔记本体 */
  $("#printBtn").addEventListener("click", () => window.print());
  documentActions.querySelectorAll("[data-exp]").forEach(btn => btn.addEventListener("click", async () => {
    closeDocumentActions();
    if(btn.dataset.exp === "png") await exportNotePNG();
    else exportPrettyHTML();
  }));
  // Close before opening a file picker, confirmation, print dialog, or log panel.
  documentActions.addEventListener("click", e => {
    if(e.target.closest(".document-actions-menu button")) closeDocumentActions();
  }, true);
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
}

export { downloadMD, importMarkdownFile, loadMDFile };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get buildPrettyExportHTML(){ return buildPrettyExportHTML; },
});
