/**
 * alongside Advanced BlockNote Blocks & Extended Schema
 * Reference: docs/BN_advanced.md
 *
 * Implements 16 core & advanced block types:
 * - Built-in: paragraph, heading (toggleable), quote, bulletListItem, numberedListItem,
 *             checkListItem, toggleListItem, codeBlock, table, divider, file, image, video, audio
 * - Custom / First-class: diagram (Mermaid / SourceBlockWithPreview), mindmap
 * - Rich styles: bold, italic, underline, strike, code, textColor, backgroundColor, link
 * - Extended Slash Menu items
 */

import React, { useState, useEffect } from "react";
import {
  createBlockConfig,
  BlockNoteSchema,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
  insertOrUpdateBlockForSlashMenu,
} from "@blocknote/core";
import {
  createReactBlockSpec,
  getDefaultReactSlashMenuItems,
} from "@blocknote/react";

/* ------------------------------------------------------------------ */
/* 1. Mermaid Diagram Block Spec (SourceBlockWithPreview pattern)      */
/* ------------------------------------------------------------------ */

export function renderMermaidSVG(code, id = "diagram") {
  // 同步降级占位（Node 测试/mermaid 未加载/渲染失败时使用）
  const lines = code.trim().split("\n").filter(Boolean);
  const cleanCode = lines.map(l => l.trim()).join(" \u2192 ");
  const escaped = cleanCode.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 90" width="100%" height="90" style="background:#f8fafc;border-radius:6px;border:1px solid #e2e8f0;">
    <rect x="10" y="10" width="380" height="70" rx="6" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5"/>
    <text x="20" y="32" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif" font-size="12" font-weight="600" fill="#3b82f6">\u25C6 Mermaid Diagram</text>
    <text x="20" y="56" font-family="monospace" font-size="11" fill="#475569">${escaped.slice(0, 50)}${escaped.length > 50 ? "..." : ""}</text>
  </svg>`;
}

/* 异步渲染真实图表：等待页面 <script> 加载的 mermaid（CDN 慢/离线容忍 waitMs）。
   成功返回 SVG 字符串；mermaid 不可用或语法错误抛 Error，由调用方降级到占位/错误提示。 */
export async function renderMermaidSVGAsync(code, id = "diagram", waitMs = 8000) {
  const deadline = Date.now() + waitMs;
  while (!(typeof window !== "undefined" && window.mermaid && typeof window.mermaid.render === "function") && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 250));
  }
  if (typeof window === "undefined" || !window.mermaid || typeof window.mermaid.render !== "function") {
    throw new Error("mermaid 库未加载（离线或 CDN 失败）");
  }
  const { svg } = await window.mermaid.render(`mermaid_${id}_${Date.now()}`, String(code || ""));
  if (!svg) throw new Error("mermaid 渲染结果为空");
  return svg;
}

export const diagramBlockConfig = createBlockConfig(() => ({
  type: "diagram",
  propSchema: {
    engine: { default: "mermaid", values: ["mermaid", "plantuml", "graphviz"] },
    caption: { default: "" },
    previewMode: { default: "preview", values: ["preview", "source", "split"] },
  },
  content: "plain",
}));

export const diagramBlockSpec = createReactBlockSpec(diagramBlockConfig, {
  render: (props) => {
    const rawContent = props.block.content;
    const code = Array.isArray(rawContent)
      ? rawContent.map((c) => c.text || "").join("")
      : typeof rawContent === "string"
      ? rawContent
      : "graph TD\n  A[想法] --> B[行动]\n  B --> C[结果]";

    const [mode, setMode] = useState(props.block.props.previewMode || "preview");
    const [svg, setSvg] = useState("");   // 真实 mermaid SVG（空=未渲染出）
    const [err, setErr] = useState("");
    useEffect(() => {
      let alive = true;
      const timer = setTimeout(() => {   // 防抖：源码逐字编辑时不要每键重渲染
        renderMermaidSVGAsync(code, props.block.id)
          .then(s => { if(alive){ setSvg(s); setErr(""); } })
          .catch(e => { if(alive) setErr(String((e && e.message) || e)); });
      }, 300);
      return () => { alive = false; clearTimeout(timer); };
    }, [code, props.block.id]);
    const previewHtml = svg || renderMermaidSVG(code, props.block.id);   // 未就绪/不可用时同步占位

    return React.createElement(
      "div",
      {
        className: "bn-diagram-block",
        "data-block-id": props.block.id,
        style: {
          border: "1px solid #e2e8f0",
          borderRadius: 8,
          margin: "8px 0",
          overflow: "hidden",
          background: "#fff",
        },
      },
      React.createElement(
        "div",
        {
          className: "bn-diagram-header",
          style: {
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "6px 12px",
            background: "#f1f5f9",
            fontSize: 12,
            color: "#475569",
            userSelect: "none",
          },
        },
        React.createElement(
          "span",
          { style: { fontWeight: 600 } },
          `\u229E 图表 (${props.block.props.engine})`
        ),
        React.createElement(
          "div",
          { style: { display: "flex", gap: 6 } },
          ["preview", "split", "source"].map((m) =>
            React.createElement(
              "button",
              {
                key: m,
                type: "button",
                onClick: () => setMode(m),
                style: {
                  border: "none",
                  background: mode === m ? "#3b82f6" : "transparent",
                  color: mode === m ? "#fff" : "#64748b",
                  padding: "2px 8px",
                  borderRadius: 4,
                  cursor: "pointer",
                  fontSize: 11,
                },
              },
              m === "preview" ? "预览" : m === "split" ? "分栏" : "源码"
            )
          )
        )
      ),
      React.createElement(
        "div",
        {
          className: "bn-diagram-body",
          style: {
            display: "flex",
            flexDirection: mode === "split" ? "row" : "column",
            minHeight: 80,
          },
        },
        (mode === "source" || mode === "split") &&
          React.createElement("pre", {
            ref: props.contentRef,
            className: "bn-diagram-source",
            style: {
              flex: 1,
              margin: 0,
              padding: "10px 14px",
              fontFamily: "monospace",
              fontSize: 13,
              lineHeight: 1.5,
              background: "#0f172a",
              color: "#e2e8f0",
              outline: "none",
              whiteSpace: "pre-wrap",
              borderRight: mode === "split" ? "1px solid #e2e8f0" : "none",
            },
          }),
      (mode === "preview" || mode === "split") &&
        React.createElement(
          "div",
          {
            className: "bn-diagram-preview",
            style: {
              flex: 1,
              padding: 12,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: "#fafafa",
              overflow: "auto",
            },
          },
          err && !svg
            ? React.createElement(
                "div",
                { style: { color: "#b91c1c", fontSize: 12, lineHeight: 1.6, textAlign: "center" } },
                "图表渲染失败：" + err.slice(0, 200) + "（暂以源码摘要占位，改好源码后自动重绘）"
              )
            : React.createElement("div", {
                style: { width: "100%" },
                dangerouslySetInnerHTML: { __html: previewHtml },
              })
        )
      )
    );
  },
})();

/* ------------------------------------------------------------------ */
/* 2. Custom Mindmap Block Spec                                       */
/* ------------------------------------------------------------------ */

export const mindmapBlockConfig = createBlockConfig(() => ({
  type: "mindmap",
  propSchema: {
    title: { default: "思维导图" },
    theme: { default: "default", values: ["default", "compact", "tree"] },
  },
  content: "plain",
}));

export const mindmapBlockSpec = createReactBlockSpec(mindmapBlockConfig, {
  render: (props) => {
    const rawContent = props.block.content;
    const text = Array.isArray(rawContent)
      ? rawContent.map((c) => c.text || "").join("")
      : typeof rawContent === "string"
      ? rawContent
      : "中心主题\n  分支一\n    子项甲\n  分支二";

    return React.createElement(
      "div",
      {
        className: "bn-mindmap-block",
        "data-block-id": props.block.id,
        style: {
          border: "1px solid #e0e7ff",
          borderRadius: 8,
          background: "#fdfefe",
          margin: "8px 0",
          padding: 12,
        },
      },
      React.createElement(
        "div",
        {
          style: {
            fontSize: 12,
            fontWeight: 700,
            color: "#4338ca",
            marginBottom: 6,
            display: "flex",
            alignItems: "center",
            gap: 6,
          },
        },
        React.createElement("span", null, `\u25C8 ${props.block.props.title}`),
        React.createElement(
          "span",
          { style: { fontSize: 10, color: "#818cf8", fontWeight: 400 } },
          "(缩进即层级，支持 Tab/Shift+Tab)"
        )
      ),
      React.createElement("pre", {
        ref: props.contentRef,
        style: {
          margin: 0,
          fontFamily: "monospace",
          fontSize: 13,
          lineHeight: 1.6,
          padding: "8px 10px",
          background: "#f8fafc",
          borderRadius: 6,
          outline: "none",
          border: "1px solid #e2e8f0",
          whiteSpace: "pre-wrap",
        },
      })
    );
  },
})();

/* ------------------------------------------------------------------ */
/* 3. The 16 Block Types Extended Schema                              */
/* ------------------------------------------------------------------ */

export const alongsideBlockSpecs = {
  ...defaultBlockSpecs,
  diagram: diagramBlockSpec,
  mindmap: mindmapBlockSpec,
};

export const alongsideSchema = BlockNoteSchema.create({
  blockSpecs: alongsideBlockSpecs,
  inlineContentSpecs: defaultInlineContentSpecs,
  styleSpecs: defaultStyleSpecs,
});

export const ALL_16_BLOCK_TYPES = Object.keys(alongsideBlockSpecs).sort();

/* ------------------------------------------------------------------ */
/* 4. Extended Slash Menu Items                                        */
/* ------------------------------------------------------------------ */

export function getAlongsideSlashMenuItems(editor) {
  const defaultItems = getDefaultReactSlashMenuItems(editor);

  const customItems = [
    {
      title: "Diagram 图表",
      subtext: "插入 Mermaid 流程图或时序图",
      aliases: ["diagram", "mermaid", "flowchart", "tubiao", "liucheng"],
      group: "高级卡片",
      icon: null,
      onItemClick: () => {
        insertOrUpdateBlockForSlashMenu(editor, {
          type: "diagram",
          props: { engine: "mermaid", previewMode: "split" },
          content: "graph TD\n  A[起点] --> B(处理)\n  B --> C{判定}\n  C -->|是| D[终点]\n  C -->|否| B",
        });
      },
    },
    {
      title: "Mindmap 思维导图",
      subtext: "插入大纲式思维导图（自动对齐树级）",
      aliases: ["mindmap", "daotu", "tree", "outline"],
      group: "高级卡片",
      icon: null,
      onItemClick: () => {
        insertOrUpdateBlockForSlashMenu(editor, {
          type: "mindmap",
          props: { title: "核心主题" },
          content: "核心主题\n  第一分支\n    子要点A\n    子要点B\n  第二分支\n    子要点C",
        });
      },
    },
  ];

  return [...defaultItems, ...customItems];
}

/* ------------------------------------------------------------------ */
/* 5. Validation & Compatibility Helper                                */
/* ------------------------------------------------------------------ */

export function validate16BlockTypes(schema = alongsideSchema) {
  const present = Object.keys(schema.blockSpecs).sort();
  const expected = [
    "audio",
    "bulletListItem",
    "checkListItem",
    "codeBlock",
    "diagram",
    "divider",
    "file",
    "heading",
    "image",
    "mindmap",
    "numberedListItem",
    "paragraph",
    "quote",
    "table",
    "toggleListItem",
    "video",
  ].sort();

  const missing = expected.filter((t) => !present.includes(t));
  return {
    valid: missing.length === 0,
    total: present.length,
    missing,
    types: present,
  };
}
