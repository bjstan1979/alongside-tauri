"use strict";
/* 宿主/编辑器依赖边界硬化（P1-5，docs/project-assessment-2026-09.md §四-5）。
   把 docs/host-modules.md 已声明的约定编码为机器门禁：
   - 编辑器岛与宿主只经 window.__alongsidePM/__alongsideBN 契约通信（upgrade-policy v3）
   - state/dom/errors/bridge 是零依赖底座；logging 只依赖底座
   - boot 是组合根，只被入口 src/entry-*.js 引用
   - 浏览器打包不得引入 Node 内置模块；根级 alongside-*.js 仅白名单内的
     UMD 双端共享契约（core/web/context/task-tools/history）可被 src 引用
   规则增删须同步 docs/host-modules.md。跑法：npm run test:deps（已入 npm test 链） */
module.exports = {
  forbidden: [
    {
      name: "host-no-bn",
      comment: "宿主不得 import 编辑器岛内部——统一走 window 契约，防绕过 __alongsidePM 版本门",
      severity: "error",
      from: { path: "src/host/" },
      to: { path: "src/bn/" },
    },
    {
      name: "bn-no-host",
      comment: "编辑器岛不得 import 宿主模块",
      severity: "error",
      from: { path: "src/bn/" },
      to: { path: "src/host/" },
    },
    {
      name: "foundation-is-leaf",
      comment: "底座模块（state/dom/errors/bridge）零宿主依赖",
      severity: "error",
      from: { path: "src/host/(state|store|dom|errors|bridge)\\.js$" },
      to: { path: "src/host/", pathNot: "src/host/(state|store|dom|errors|bridge)\\.js$" },
    },
    {
      name: "logging-only-foundation",
      comment: "logging 只依赖底座（bridge/dom），不引入业务模块",
      severity: "error",
      from: { path: "src/host/logging\\.js$" },
      to: { path: "src/host/", pathNot: "src/host/(bridge|dom|logging)\\.js$" },
    },
    {
      name: "no-import-boot",
      comment: "boot 是组合根，只被入口引用；业务模块不得反向拉扯启动层",
      severity: "error",
      from: { path: "^src/", pathNot: "^src/entry-.*\\.js$" },
      to: { path: "src/host/boot\\.js$" },
    },
    {
      name: "browser-no-node-builtins",
      comment: "浏览器打包不得引入 Node 内置模块",
      severity: "error",
      from: { path: "^src/" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "browser-root-contract-allowlist",
      comment: "根级 alongside-*.js 仅白名单内的 UMD 双端共享契约可被 src 引用",
      severity: "error",
      from: { path: "^src/" },
      to: { path: "^alongside-[^/]*\\.js$", pathNot: "^alongside-(core|web|context|task-tools|history|page-links|contracts)\\.js$" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    enhancedResolveOptions: { extensions: [".js", ".jsx", ".css"] },
  },
};
