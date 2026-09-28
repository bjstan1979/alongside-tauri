#!/usr/bin/env node
'use strict';
/* 生成 THIRD-PARTY-NOTICES.md：随仓库/安装包分发的第三方许可汇总。
   来源：package.json 的 dependencies+devDependencies（许可文本取自 node_modules）
        与 docs/licenses/ 下手工维护的 vendored 库文本（vendor-*.txt，升级 vendor 时更新）。
   用法：node scripts/collect-third-party-licenses.cjs（在 predesktop:package 中自动执行） */
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

/* vendored 库清单：名称、来源版本、用途、许可文件（docs/licenses/ 下） */
const VENDOR = [
  { name: 'mermaid', version: '11.17.2', license: 'MIT', file: 'vendor-mermaid.txt', note: '导图块预览渲染（vendor/mermaid.min.js）' },
  { name: 'mammoth', version: '1.9.1', license: 'BSD-2-Clause', file: 'vendor-mammoth.txt', note: 'Word .docx 导入（vendor/mammoth.browser.min.js）' },
  { name: 'turndown', version: '7.2.0', license: 'MIT', file: 'vendor-turndown.txt', note: 'HTML→Markdown（vendor/turndown.js）' },
  { name: 'html-to-docx (@turbodocx)', version: '1.23.1', license: 'MIT', file: 'vendor-html-to-docx.txt', note: 'Word .docx 导出（vendor/html-to-docx.browser.js）' },
  { name: 'pdfjs-dist', version: pkg.dependencies?.['pdfjs-dist'] || '(见 package.json)', license: 'Apache-2.0', file: 'vendor-pdfjs.txt', note: 'PDF 渲染（node_modules 与 vendor/pdfjs）' },
  { name: '@phosphor-icons/web', version: '2.1.1', license: 'MIT', file: 'vendor-phosphor.txt', note: '界面图标（vendor/phosphor）' },
  { name: 'pi-antigravity', version: '(vendored)', license: 'MIT', file: 'pi-antigravity-MIT.txt', note: 'Antigravity OAuth 客户端' },
];

function depLicenseText(dir) {
  const files = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT', 'COPYING', 'NOTICE'];
  for (const f of files) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  }
  return null;
}
function depMeta(name) {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
    return { version: p.version, license: p.license || p.licenses || '(未声明)' };
  } catch { return null; }
}

const sections = [];
/* 1) Electron 运行时 */
sections.push({ title: 'Electron 运行时（MIT）', body: (() => {
  const t = depLicenseText(path.join(root, 'node_modules', 'electron')) || 'MIT License. Copyright (c) Electron contributors. https://electronjs.org/';
  return `Electron 桌面应用基于 Electron（MIT License，OpenJS Foundation 及贡献者）构建。\n版本：${depMeta('electron')?.version || '(开发依赖)'}\n\n${t}`;
})() });
/* 2) 生产依赖 */
const prod = Object.keys(pkg.dependencies || {});
sections.push({ title: '生产依赖（npm dependencies）', body: prod.map(n => {
  const m = depMeta(n), t = m && depLicenseText(path.join(root, 'node_modules', n));
  return `## ${n} ${m?.version || '?'} — ${m?.license || '?'}\n${t ? t.trim() : '（许可文本缺失：' + n + '，请运行 npm install 后重新生成本文件）'}`;
}).join('\n\n') });
/* 3) 开发依赖（不随安装包分发，仍列出版本与许可类型） */
const dev = Object.keys(pkg.devDependencies || {});
sections.push({ title: '开发依赖（不随安装包分发）', body: dev.map(n => {
  const m = depMeta(n);
  return `- ${n} ${m?.version || '?'} — ${m?.license || '?'}`;
}).join('\n') });
/* 4) vendored 库全文 */
sections.push({ title: '随仓库分发的 vendored 库（完整许可文本）', body: VENDOR.map(v => {
  const p = path.join(root, 'docs', 'licenses', v.file);
  const text = fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : `（缺少 ${v.file}，请补充）`;
  return `## ${v.name} ${v.version} — ${v.license}\n用途：${v.note}\n\n${text}`;
}).join('\n\n') });

const out = `# 第三方组件与许可声明（THIRD-PARTY NOTICES）

本文件由 \`scripts/collect-third-party-licenses.cjs\` 生成（依赖变更后随打包自动刷新），勿手改。
「并肩 · Alongside」本体为闭源软件（见仓库根 LICENSE 与 docs/eula.zh.md）；以下第三方组件
按其各自许可随附分发，在此一并致谢。

---

${sections.map(s => `# ${s.title}\n\n${s.body}`).join('\n\n---\n\n')}
`;
fs.writeFileSync(path.join(root, 'THIRD-PARTY-NOTICES.md'), out);
const counted = prod.length + dev.length + VENDOR.length + 1;
console.log(`THIRD-PARTY-NOTICES.md 已生成：vendored ${VENDOR.length} 项、生产依赖 ${prod.length} 项、开发依赖 ${dev.length} 项、运行时 1 项（共 ${counted} 项）`);
