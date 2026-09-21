# vendor/ — 本地依赖（本地优先原则）

| 文件 | 版本 | 来源 | 用途 |
|---|---|---|---|
| `mermaid.min.js` | 11.17.2 | `https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js`（IIFE 构建，暴露 `globalThis.mermaid`） | diagram 块的 Mermaid 预览渲染 |

为什么 vendored：项目承诺"纯 file:// 双击即用"与本地优先——CDN 引用导致断网/内网环境下导图不渲染。升级方式：下载新版本替换本文件并更新本表与 `alongside-notes.html` 的引用（无需改桥接白名单，路径不变）。
