#!/usr/bin/env node
"use strict";
/* Word .docx 导出回归：隔离桥接 + 真实 Chrome + 拦截 mermaid.render。
   断言导出管线送渲染的源码与编辑器预览同布局：
     - diagram 块装 mindmap 语法 + 默认 tree 布局 → 实时转 flowchart LR（树形），不是 mermaid 原生放射
     - radial 布局 → 保留 mermaid 原生 mindmap（放射）
     - 旧 mindmap 块（缩进大纲无关键字）→ 归一化补关键字后同样树形，不再整块降级成源码文本
     - 普通 flowchart 原样渲染
   另断言 docx Blob 已嵌入位图（体积阈值）。 */
/* Word .docx 导出回归：隔离桥接 + 真实 Chrome + 拦截 mermaid.render。
   夹具/桥接/浏览器经 test/_harness.js 统一供给（页面路径 /，token 注入与就绪等待同源）。 */
const harness = require("./_harness");
const fs = require("fs");
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? (pass++, console.log("  ✓ " + name)) : (fail++, console.error("  ✗ " + name + (detail ? " —— " + detail : ""))); };
let fixture = null;
(async () => {
  fixture = await harness.create({ token: "WORD_EXPORT_TOKEN", stdio: "ignore" });
  const page = await fixture.openPage({ path: "/", readyTimeout: 25000 });

  const seeded = await page.evaluate(async () => {
    /* 语料同款：markdown 围栏走真实载入管线（mdToNoteHTMLSafe → htmlToBlocks） */
    const md = [
      "Word 导出布局验证",
      "",
      "<!-- alongside-diagram-layout: tree -->",
      "```mermaid",
      "mindmap",
      "  root((中心主题))",
      "    分支一",
      "      叶子甲",
      "    分支二",
      "```",
      "",
      "<!-- alongside-diagram-layout: radial -->",
      "```mermaid",
      "mindmap",
      "  root((放射中心))",
      "    瓣一",
      "    瓣二",
      "```",
      "",
      "【思维导图（缩进即层级）】",
      "旧版导图",
      "  分支甲",
      "    子项",
      "  分支乙",
      "",
      "```mermaid",
      "graph TD",
      "  A[想法] --> B[行动]",
      "```",
      ""
    ].join("\n");
    if(!setEditorHTML(mdToNoteHTMLSafe(md))) throw new Error("setEditorHTML false");
    await new Promise(r => setTimeout(r, 450));
    if(!__alongsideBN.ready()) throw new Error("编辑器未就绪");
    const doc = __alongsideBN.getDocument();
    const types = doc.map(b => b.type);
    return { types, ids: doc.map(b => b.id), byRole: { treeId: doc[1].id, radialId: doc[2].id, legacyId: doc[3].id, flowId: doc[4].id } };
  });
  check("种子块解析为 diagram/mindmap", seeded.types.join(",") === "paragraph,diagram,diagram,mindmap,diagram", JSON.stringify(seeded.types));

  /* 拦截 mermaid.render：docx 导出经 renderMermaidSVGAsync → window.mermaid.render(id, code)，
     按渲染 id 里的 docx_ 前缀记录各块实际送渲染的源码。mermaid 已改按需加载：
     导入的 diagram 块预览渲染会触发首次拉取，等它就绪再包一层。 */
  await page.evaluate(async () => {
    for (let i = 0; i < 40 && !(window.mermaid && typeof window.mermaid.render === "function"); i++)
      await new Promise(r => setTimeout(r, 250));
    window.__docxCaptures = [];
    const orig = window.mermaid.render.bind(window.mermaid);
    window.mermaid.render = (id, code, ...rest) => {
      if(String(id).includes("docx_")) window.__docxCaptures.push({ id: String(id), code: String(code) });
      return orig(id, code, ...rest);
    };
  });
  const out = await page.evaluate(async () => {
    const blob = await __alongsidePM.docxExportBlocks(__alongsideBN.getDocument(), "布局验证");
    const buf = await blob.arrayBuffer();
    return { size: buf.byteLength, captures: window.__docxCaptures };
  });
  const firstCodeFor = blockId => { const c = out.captures.find(x => x.id.includes("docx_" + blockId)); return c ? c.code : ""; };
  const { treeId, radialId, legacyId, flowId } = seeded.byRole;
  check("diagram 块 mindmap 语法 + 默认 tree → flowchart LR（树形）", /^flowchart LR/.test(firstCodeFor(treeId)), JSON.stringify(firstCodeFor(treeId).slice(0, 80)));
  check("radial 布局保留 mermaid 原生 mindmap", /^mindmap(\s|$)/.test(firstCodeFor(radialId)), JSON.stringify(firstCodeFor(radialId).slice(0, 80)));
  check("旧 mindmap 块归一化后同样树形", /^flowchart LR/.test(firstCodeFor(legacyId)), JSON.stringify(firstCodeFor(legacyId).slice(0, 80)));
  check("普通 flowchart 原样渲染", firstCodeFor(flowId).startsWith("graph TD"), JSON.stringify(firstCodeFor(flowId).slice(0, 80)));
  check("四张图均渲染并嵌入 docx", out.captures.length === 4 && out.size > 30000, "captures=" + out.captures.length + " size=" + out.size);

  const degraded = await page.evaluate(async () => {
    const blocks = [
      { type: "paragraph", content: "坏图片前的内容" },
      { type: "image", props: { url: "/images/missing-ocr-image.png" } },
      { type: "image", props: { url: "data:image/png;base64,bm90IGEgcG5n" } },
      { type: "paragraph", content: "坏图片后的内容" },
    ];
    const blob = await __alongsidePM.docxExportBlocks(blocks.map((b, i) => ({ id: "ocr-image-" + i, children: [], ...b })), "坏图片降级");
    return blob.size;
  });
  check("404 与损坏图片不会中止真实文档导出", degraded > 1000, "size=" + degraded);

  const withoutBuffer = await page.evaluate(async () => {
    const previous=globalThis.Buffer;
    try{
      delete globalThis.Buffer;
      const blocks=[{id:'no-buffer',type:'paragraph',content:'无全局 Buffer 的真实导出',props:{},children:[]}];
      const one=await __alongsidePM.docxExportBlocks(blocks,'单页');
      const many=await __alongsidePM.docxExportPages([{blocks},{blocks:blocks.map(b=>({...b,id:'no-buffer-2'}))}],'多页');
      return {one:one instanceof Blob&&one.size>1000,many:many instanceof Blob&&many.size>1000};
    }finally{if(previous===undefined)delete globalThis.Buffer;else globalThis.Buffer=previous;}
  });
  check('P12/P13：无全局 Buffer 时单页与多页 DOCX 导出均成功',withoutBuffer.one&&withoutBuffer.many,JSON.stringify(withoutBuffer));

  await fixture.getBrowser().then(b => b.close());
  console.log(`\nWord 导出回归：${pass} 通过, ${fail} 失败`);
  process.exitCode = fail ? 1 : 0;
})().catch(e => { console.error("FATAL:", e); process.exitCode = 2; }).finally(async () => {
  try{ if(fixture) await fixture.close(); }catch(e){}
  setTimeout(() => process.exit(process.exitCode || 0), 300);
});
