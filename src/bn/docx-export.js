// docx-export: 编辑器岛侧模块。Word .docx 导出核心（@blocknote/xl-docx-exporter）。
// 必须在岛侧：需要 editor.schema 与 editor.document（宿主经 window.__alongsidePM 契约调用）。
// 自定义块（diagram/mindmap）走自定义 mapping：mermaid 渲染成 PNG 嵌入，源码作代码块兜底。
import { DOCXExporter, docxDefaultSchemaMappings } from "@blocknote/xl-docx-exporter";
import { Packer } from "docx";
import { renderMermaidSVGAsync, blockSourceText, mindmapOutlineToFlowchartLR } from "./advanced-blocks.js";

/* 字体与 styles 静态 import：@blocknote/xl-docx-exporter 通过 dynamic import()
   加载字体 chunk 和 styles XML chunk，esbuild --format=iife 无法处理运行时
   import()（变成 fetch 不存在的 chunk 文件 → net::ERR_FAILED）。
   静态 import 让 esbuild 在 bundle 时将它们内联进主产物。 */
import interFontChunk from "../../node_modules/@blocknote/xl-docx-exporter/dist/Inter_18pt-Regular-CsMG7cTc.js";
import geistFontChunk from "../../node_modules/@blocknote/xl-docx-exporter/dist/GeistMono-Regular-BRvQN3Nl.js";
import stylesXmlChunk from "../../node_modules/@blocknote/xl-docx-exporter/dist/styles-CqMD30pb.js";

/* SVG → PNG dataURL：mermaid 输出 SVG，Word 兼容性最稳的嵌入形态是位图。
   canvas 栅格化 2x 清晰度；返回真实 viewBox 尺寸供 Word 内按纵横比排版。
   离线/渲染失败由调用方降级。 */
async function svgToPngDataUrl(svgString){
  const parsed = new DOMParser().parseFromString(svgString, "image/svg+xml");
  const svgEl = parsed.documentElement;
  if(parsed.querySelector("parsererror") || svgEl.localName !== "svg" || svgEl.namespaceURI !== "http://www.w3.org/2000/svg") throw new Error("SVG 无效");
  {
    const vb = (svgEl.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
    const dimension = (index, attr, fallback) => {
      if(vb.length === 4 && Number.isFinite(vb[index]) && vb[index] > 0) return vb[index];
      const value = svgEl.getAttribute(attr) || "";
      return /^\d+(?:\.\d+)?(?:px)?$/.test(value) && parseFloat(value) > 0 ? parseFloat(value) : fallback;
    };
    const w = dimension(2, "width", 800), h = dimension(3, "height", 600);
    const scale = 2;
    svgEl.setAttribute("width", String(w * scale));
    svgEl.setAttribute("height", String(h * scale));
    const xml = new XMLSerializer().serializeToString(svgEl);
    const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
    const img = new Image();
    await new Promise((ok, fail) => { img.onload = ok; img.onerror = () => fail(new Error("SVG 载入失败")); img.src = url; });
    const canvas = document.createElement("canvas");
    canvas.width = w * scale; canvas.height = h * scale;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);   // Word 里透明底会变黑
    ctx.drawImage(img, 0, 0);
    return { dataUrl: canvas.toDataURL("image/png"), width: w, height: h };
  }
}

/* 自定义块 mapping：diagram/mindmap → 图片（mermaid 渲染成功）或代码块（降级）。
   mapping 的目标形态是 docx.js 对象树（Paragraph / ImageRun 等）。 */
async function diagramBlockToDocx(block){
  const isLegacyMindmap = block.type === "mindmap";
  // 块 content 是富文本数组（[{type:"text",text:...}]）或字符串，blockSourceText 统一取纯文本
  let raw = blockSourceText(block.content);
  /* 旧 mindmap 块存的是不带 mindmap 关键字的缩进大纲：补上关键字再交给转换/渲染
     （与岛内 mindmapLinesToMermaid 的归一化同口径），否则两条路都会失败降级成源码文本 */
  if(isLegacyMindmap && !/^mindmap(\s|$)/.test(raw.trimStart())) raw = "mindmap\n" + raw;
  /* mindmap 按内容识别（与编辑器预览 advanced-blocks render 同源判定），不按块类型——
     现行导图普遍是 diagram 块装 mindmap 语法，按类型判断会漏掉树形转换，
     被 mermaid 原生渲染成放射状（实测事故）。 */
  const isMindmap = /^mindmap(\s|$)/.test(raw.trimStart());
  // 布局与编辑器同源：props.layout 默认 tree。树形 = 大纲实时转 flowchart LR 方块结点树（只影响渲染，不改存储）
  const layout = (block.props?.layout === "radial") ? "radial" : "tree";
  const converted = (layout === "tree" && isMindmap) ? mindmapOutlineToFlowchartLR(raw) : null;
  const code = converted || raw;
  try{
    // 如果已转为 flowchart 则不再以 mindmap 模式渲染
    const svg = await renderMermaidSVGAsync(code, "docx_" + block.id, 8000, { mindmap: isMindmap && !converted });
    const { dataUrl, width, height } = await svgToPngDataUrl(svg);
    const m = dataUrl.match(/^data:image\/(\w+);base64,(.+)$/);
    if(!m) throw new Error('图表导出失败：无效的 dataURL');
    const mime = m[1];
    const { ImageRun, Paragraph, TextRun } = await import("docx");
    /* Word 版心宽约 620px；高按真实纵横比换算（上限 900 防超页），不写死拉伸变形 */
    let outW = 620, outH = Math.round(620 * height / Math.max(1, width)) || 400;
    if(outH > 900){ outH = 900; outW = Math.round(900 * width / Math.max(1, height)); }
    const children = [new Paragraph({ children: [new ImageRun({
      data: Uint8Array.from(atob(m[2]), c => c.charCodeAt(0)),
      transformation: { width: outW, height: outH },
      type: mime === "png" ? "png" : mime,
    })] })];
    const caption = isLegacyMindmap ? (block.props?.title || "思维导图") : (block.props?.caption || "");
    if(caption) children.push(new Paragraph({ children: [new TextRun({ text: caption, italics: true, size: 20 })], alignment: "center" }));
    return children;
  }catch(e){
    // 降级：源码代码块（Word 里可读，至少不丢内容）
    const { Paragraph, TextRun } = await import("docx");
    return [new Paragraph({ children: [new TextRun({ text: (isLegacyMindmap ? "思维导图" : "图表") + "（渲染失败：" + (e.message||e) + "，保留源码）：" + code, font: "Consolas", size: 18 })] })];
  }
}

/* 图片盒尺寸：官方 mapping 对未手动调宽（无 previewWidth）的图直接用原始像素宽，
   手机照片 3000px+ 会以原尺寸塞进 Word 爆版面（实测）。统一压进版心：
   previewWidth 优先，否则原图宽；宽超 620 或高超 900 等比缩，纵横比永不变。 */
export function fitImageBox(width, height, previewWidth, maxW = 620, maxH = 900){
  let w = Number(previewWidth) || width;
  let h = Math.round(w / width * height);
  if(w > maxW){ h = Math.round(h * maxW / w); w = maxW; }
  if(h > maxH){ w = Math.round(w * maxH / h); h = maxH; }
  return { width: w, height: h };
}

/* 修复（审查#9）：ImageRun 的 type 是格式声明（docx 库用它决定 media 文件名
   与 [Content_Types] 映射），不再沿用官方的硬编码 "gif"——以嵌入字节的真实
   魔数为准，file.type 作后备，未知才落到 png（Word 仍会嗅探魔数渲染）。 */
function docxImageType(mime, buf){
  const u = buf ? new Uint8Array(buf) : [];
  const at = i => u[i];
  const magic = (u.length >= 4 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) ? "png"
    : (u.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) ? "jpg"
    : (u.length >= 3 && at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46) ? "gif"
    : (u.length >= 12 && at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) ? "webp"
    : (u.length >= 12 && at(4) === 0x66 && at(5) === 0x74 && at(6) === 0x79 && at(7) === 0x70 && at(8) === 0x61 && at(9) === 0x76 && at(10) === 0x69 && (at(11) === 0x66 || at(11) === 0x73)) ? "avif"
    : (u.length >= 2 && at(0) === 0x42 && at(1) === 0x4d) ? "bmp" : "";
  if(magic) return magic;
  const m = /^image\/(png|jpeg|jpg|gif|bmp|webp|avif)$/i.exec(mime || "");
  return m ? (m[1].toLowerCase() === "jpeg" ? "jpg" : m[1].toLowerCase()) : "png";
}

/* image 块覆写：与官方 mapping 同构（resolveFile → 量尺寸 → ImageRun），
   仅尺寸改为 fitImageBox 版心内缩放。 */
async function imageBlockToDocx(block, ctx){
  if(!block.props.url) return [];
  try{
  const file = await ctx.resolveFile(block.props.url);
  const bitmap = await createImageBitmap(file);
  const natural = { width: bitmap.width, height: bitmap.height };
  let bytes, imgType;
  try{
    bytes = await file.arrayBuffer();
    imgType = docxImageType(file.type, bytes);
    if(imgType === "webp" || imgType === "avif"){
      /* docx@9.6.1 不会为 webp 写 [Content_Types].xml 的 Default 声明，Word 会报文件损坏；
         统一经 canvas 转成 PNG 再嵌入。 */
      const canvas = document.createElement("canvas");
      canvas.width = natural.width;
      canvas.height = natural.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      const pngBlob = await new Promise((ok, fail) => canvas.toBlob(b => b ? ok(b) : fail(new Error("WebP 转 PNG 失败")), "image/png"));
      bytes = await pngBlob.arrayBuffer();
      imgType = "png";
    }
  }finally{
    bitmap.close();
  }
  const { ImageRun, Paragraph, TextRun } = await import("docx");
  const out = [new Paragraph({ children: [new ImageRun({
    data: bytes,
    type: imgType,
    altText: block.props.caption ? { description: block.props.caption, name: block.props.caption, title: block.props.caption } : undefined,
    transformation: fitImageBox(natural.width, natural.height, block.props.previewWidth),
  })] })];
  if(block.props.caption) out.push(new Paragraph({ children: [new TextRun({ text: block.props.caption })], style: "Caption" }));
  return out;
  }catch(e){
    const { Paragraph, TextRun } = await import("docx");
    return [new Paragraph({ children: [new TextRun({ text: "图片（导出失败：" + (e.message || e) + "）：" + block.props.url })] })];
  }
}

/* 构建导出器：schema 用编辑器实例的真实 schema（含 diagram/mindmap 自定义块）。
   docxDefaultSchemaMappings 覆盖全部默认块；自定义块进 blockMapping 覆盖。
   resolveFileUrl：默认实现会把所有资源 URL 包一层 BlockNote 托管 CORS 代理
   （离线/内网/被墙即 failed to fetch）。同源 /images/ 直取 Blob；data:/blob:/
   外链原样交回由导出器自身 fetch（外链走浏览器同源策略，失败时给出明确错误）。 */
async function buildExporter(editor){
  return new DOCXExporter(editor.schema, {
    ...docxDefaultSchemaMappings,
    blockMapping: {
      ...docxDefaultSchemaMappings.blockMapping,
      diagram: b => diagramBlockToDocx(b),
      mindmap: b => diagramBlockToDocx(b),
      image: (b, ctx) => imageBlockToDocx(b, ctx),
      alongsidePageBreak: () => import("docx").then(({ Paragraph }) => new Paragraph({ text: "", pageBreakBefore: true })),
    },
  }, {
    /* resolveFileUrl：第三个参数 options。默认实现拿国外 CORS 代理（离线/内网即
       failed to fetch）。同源 /images/ 直取 Blob；data:/blob: 原样返回。 */
    resolveFileUrl: async url => {
      if(!url || url.startsWith("data:") || url.startsWith("blob:")) return url;
      const u = new URL(url, location.href);
      if(u.origin === location.origin){
        const r = await fetch(u.href);
        if(!r.ok) throw new Error('图片读取失败：' + u.pathname + '（' + r.status + '）');
        return r.blob();
      }
      return url;
    },
  });
}

/* 导出单个文档（块数组）→ Blob。宿主负责文件名/下载。 */
function normalizeExportBlocks(blocks){
  return (Array.isArray(blocks) ? blocks : []).map(block => {
    if(!block || typeof block !== "object") return block;
    const out = { ...block, props: block.props && typeof block.props === "object" ? { ...block.props } : {} };
    if(typeof out.content === "string") out.content = [{ type: "text", text: out.content, styles: {} }];
    else if(Array.isArray(out.content)) out.content = out.content.map(item => {
      if(typeof item === "string") return { type: "text", text: item, styles: {} };
      return item && typeof item === "object" && item.type === "text" ? { ...item, styles: item.styles || {} } : item;
    });
    if(Array.isArray(out.children)) out.children = normalizeExportBlocks(out.children);
    return out;
  });
}

export async function exportBlocksToDocxBlob(editor, blocks, { title = "" } = {}){
  const exporter = await buildExporter(editor);
  const docxDocument = await exporter.toDocxJsDocument(normalizeExportBlocks(blocks), {
    documentOptions: { creator: "并肩", title: title || "并肩笔记" },
  });
  return Packer.toBlob(docxDocument);
}

/* 假块类型：插入 blocks 数组触发 mapping 输出分页空段。
   schema 无需注册——导出侧 mapping 按块 type 查表即可。 */
const PAGE_BREAK_BLOCK = { type: "alongsidePageBreak", id: "alongside-pb", props: {}, content: [], children: [] };

/* 整本（多页）导出：pages = [{title, blocks}]。
   每页标题作 Heading1，页间插入分页假块由 mapping 输出 pageBreakBefore 空段。 */
export async function exportPagesToDocxBlob(editor, pages, { title = "" } = {}){
  const blocks = [];
  pages.forEach((page, i) => {
    if(i > 0) blocks.push({ ...PAGE_BREAK_BLOCK, id: "alongside-pb-" + i });
    blocks.push(...page.blocks);
  });
  const docxDocument = await (await buildExporter(editor)).toDocxJsDocument(normalizeExportBlocks(blocks), {
    documentOptions: { creator: "并肩", title: title || "并肩笔记" },
  });
  return Packer.toBlob(docxDocument);
}
