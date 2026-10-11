# vendor/ — 本地依赖（本地优先原则）

| 文件 | 版本 | 来源 | 用途 |
|---|---|---|---|
| `mermaid.min.js` | 11.17.2 | `https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js`（IIFE 构建，暴露 `globalThis.mermaid`） | diagram 块的 Mermaid 预览渲染 |

| `phosphor` | 2.1.1 | `@phosphor-icons/web@2.1.1` | 本地界面图标字体（regular/fill） |

为什么 vendored：项目承诺"纯 file:// 双击即用"与本地优先——CDN 引用导致断网/内网环境下导图不渲染。升级方式：下载新版本替换本文件并更新本表与 `alongside-notes.html` 的引用（无需改桥接白名单，路径不变）。

| `mammoth.browser.min.js` | 1.9.1 | `https://cdn.jsdelivr.net/npm/mammoth@1.9.1/mammoth.browser.min.js` | Word .docx 导入（docx→语义 HTML），IIFE 暴露 `window.mammoth` |
| `turndown.js` | 7.2.0 | `https://cdn.jsdelivr.net/npm/turndown@7.2.0/dist/turndown.js` | HTML→Markdown（Word 导入后转正文存储），IIFE 暴露 `window.TurndownService` |
| `html-to-docx.browser.js` | 1.23.1 | `https://cdn.jsdelivr.net/npm/@turbodocx/html-to-docx@1.23.1/dist/html-to-docx.browser.js` | Word .docx 导出（HTML→真 OOXML），IIFE 暴露 `window.HTMLToDOCX`；加载前置 `window.global=window` 垫片（见 alongside-notes.html） |
