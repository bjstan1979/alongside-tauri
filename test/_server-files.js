'use strict';
// 服务端文件清单唯一来源（README「给并行 Agent 的开发规范」第 6 条）。
// 新增根模块 alongside-*.js 时：bridge require 它即可——ALL/ROOT_MODULES 按
// 文件名动态发现，测试夹具自动跟上；只有"纯服务端模块"语义变化时才动
// BROWSER_FILES（静态白名单的镜像，新增被浏览器直接加载的根文件才改）。
// 之前 39 个夹具各维护一份手工清单，每加一个模块要 codemod 全部文件——
// 已发生多次"漏同步一个夹具、整套件起不来"（2026-10-05 一天内三次）。
const fs=require('node:fs'), path=require('node:path');
const ROOT=path.join(__dirname,'..');
// 全部根级 alongside-*.{js,css,html} + 浏览器资产目录（夹具完整拷贝用）
const ALL=[...fs.readdirSync(ROOT).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)).sort(),'bn-assets','vendor','package.json'];
// 纯文件版（不含 bn-assets/vendor 两个目录）：给用 copyFileSync 的套件，
// 它们原本就是"文件循环 + 单独 cpSync vendor/bn-assets"的形态。
const DIRS=['bn-assets','vendor'];
const FILES=ALL.filter(f=>!DIRS.includes(f));
// 只拷根 .js 的轻量夹具用（API 级测试不需要 vendor/bn-assets/html/css）
const ROOT_MODULES=fs.readdirSync(ROOT).filter(f=>/^alongside-.*\.js$/.test(f)).sort();
// 浏览器直接加载的根文件（bridge 静态白名单 publicFiles 的镜像）；其余根 .js 一律
// 不得被静态服务——SERVER_ONLY_JS 驱动 docs/regression-context.js 的 404 安全断言。
const BROWSER_FILES=['alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','alongside-core.js'];
const SERVER_ONLY_JS=ROOT_MODULES.filter(f=>!BROWSER_FILES.includes(f));
module.exports={ALL,FILES,ROOT_MODULES,SERVER_ONLY_JS,BROWSER_FILES};
