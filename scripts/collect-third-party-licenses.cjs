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
  { name: '@earendil-works/pi-ai', version: '1.4.0', license: 'MIT', file: 'pi-ai-1.4.0-MIT.txt', note: '服务端 ChatGPT OAuth／Responses 协议转写来源（transcribed，不是 vendored 运行时依赖）；源码 /home/stan/.local/share/pi-framework/pi-runtime-1.4.0-5c9007143-audit-r2' },
  { name: 'agent-base', version: '6.0.2', license: 'MIT', file: 'agent-base-6.0.2.txt', note: '传递依赖（代理连接）' },
  { name: 'https-proxy-agent', version: '5.0.1', license: 'MIT', file: 'https-proxy-agent-5.0.1.txt', note: '传递依赖（代理连接）' },
  { name: 'tr46', version: '0.0.3', license: 'MIT', file: 'tr46-0.0.3.txt', note: '传递依赖（URL IDNA）' },
  { name: '@koromix/koffi-linux-x64', version: '3.3.2', license: 'MIT', file: 'koffi-platform-3.3.2.txt', note: '平台二进制依赖（Koffi）' },
  { name: '@napi-rs/canvas-linux-x64-gnu', version: '1.0.9', license: 'MIT + Skia BSD', file: 'canvas-parent-1.0.9.txt', note: '平台二进制依赖（Canvas；Skia 许可见 canvas-skia-BSD.txt）' },
  { name: 'Skia (canvas embedded)', version: 'a9c42c9f', license: 'BSD-style', file: 'canvas-skia-BSD.txt', note: 'Canvas 平台二进制内嵌 Skia' },
];

function depLicenseText(dir) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /^(?:license|copying|notice)(?:[.-].*)?$/i.test(f) && fs.statSync(path.join(dir, f)).isFile()).sort() : [];
  for (const f of files) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  }
  for(const file of ['README.md', 'README.markdown']) {
    const p = path.join(dir, file);
    if(fs.existsSync(p)) {
      const text = fs.readFileSync(p, 'utf8');
      const section = text.match(/^#{1,6}\s+LICENSE\s*$[\s\S]*/im)?.[0];
      if(section && /Permission is hereby granted/.test(section) && /THE SOFTWARE IS PROVIDED/.test(section)) return section;
    }
  }
  const bundled = path.join(dir, 'licenses');
  if(fs.existsSync(bundled) && fs.statSync(bundled).isDirectory())
    return fs.readdirSync(bundled).filter(f => fs.statSync(path.join(bundled, f)).isFile()).sort()
      .map(f => fs.readFileSync(path.join(bundled, f), 'utf8')).join('\n\n') || null;
  return null;
}
function licenseLabel(value) {
  if(Array.isArray(value)) return value.map(licenseLabel).join(' OR ');
  if(value && typeof value === 'object') return value.type || value.name || '(未声明)';
  return typeof value === 'string' ? value : '(未声明)';
}
const missingLicenses = [];
function depMeta(name) {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
    return { version: p.version, license: licenseLabel(p.license || p.licenses) };
  } catch { return null; }
}

// vendor/README.md is the maintained provenance record, rather than duplicating
// release numbers here. Missing metadata fails instead of emitting stale claims.
const vendorReadme = fs.readFileSync(path.join(root, 'vendor/README.md'), 'utf8');
for(const vendor of VENDOR) {
  if(vendor.name === 'pdfjs-dist') { vendor.version = depMeta('pdfjs-dist')?.version || vendor.version; continue; }
  if(vendor.name === '@earendil-works/pi-ai' || vendor.name === 'agent-base' || vendor.name === 'https-proxy-agent' || vendor.name === 'tr46' || vendor.name.startsWith('@') || vendor.name.startsWith('Skia')) continue;
  const asset = vendor.note.match(/vendor\/([^）]+)/)?.[1];
  const row = vendorReadme.split('\n').find(line => asset && line.includes('`' + asset + '`'));
  const version = row?.split('|')[2]?.trim();
  if(!version || !/^\d+\.\d+\.\d+/.test(version)) missingLicenses.push(vendor.name + ' (vendor version provenance)');
  else vendor.version = version;
}

const sections = [];
/* 1) Electron 运行时 */
sections.push({ title: 'Electron 运行时（MIT）', body: (() => {
  const t = depLicenseText(path.join(root, 'node_modules', 'electron'));
  if(!t?.trim()) missingLicenses.push('electron');
  return `Electron 桌面应用基于 Electron（MIT License，OpenJS Foundation 及贡献者）构建。\n版本：${depMeta('electron')?.version || '(开发依赖)'}\n\n${t}`;
})() });
/* 2) 生产依赖 */
function productionClosure() {
  const found = new Map();
  function visit(name, from) {
    let current = from, file;
    while(true) {
      const candidate = path.join(current, 'node_modules', name, 'package.json');
      if(fs.existsSync(candidate)) { file = fs.realpathSync(candidate); break; }
      const parent = path.dirname(current);
      if(parent === current) break;
      current = parent;
    }
    if(!file) { missingLicenses.push(name + ' (package.json)'); return; }
    if(found.has(file)) return;
    const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
    const dir = path.dirname(file);
    found.set(file, { name: meta.name || name, dir, version: meta.version, license: licenseLabel(meta.license || meta.licenses) });
    for(const child of Object.keys(meta.dependencies || {})) visit(child, dir);
    // Only installed optional dependencies are shipped on this platform.
    for(const child of Object.keys(meta.optionalDependencies || {})) {
      let probe = dir;
      while(true) {
        if(fs.existsSync(path.join(probe, 'node_modules', child, 'package.json'))) { visit(child, dir); break; }
        const parent = path.dirname(probe); if(parent === probe) break; probe = parent;
      }
    }
  }
  for(const name of Object.keys(pkg.dependencies || {})) visit(name, root);
  return [...found.values()].sort((a,b) => a.name.localeCompare(b.name) || String(a.version).localeCompare(String(b.version)));
}
const prod = productionClosure();
sections.push({ title: '生产依赖（含已安装传递依赖）', body: prod.map(m => {
  const n = m.name;
  let t = depLicenseText(m.dir);
  // Use an identical installed version's license if a nested copy omits it.
  const top = depMeta(n);
  if(!t && top?.version === m.version) t = depLicenseText(path.join(root, 'node_modules', n));
  const supplemental = {
    'agent-base': 'agent-base-6.0.2.txt', 'https-proxy-agent': 'https-proxy-agent-5.0.1.txt',
    'tr46': 'tr46-0.0.3.txt', '@koromix/koffi-linux-x64': 'koffi-platform-3.3.2.txt',
    '@napi-rs/canvas-linux-x64-gnu': 'canvas-parent-1.0.9.txt'
  }[n];
  if(!t && supplemental) t = fs.readFileSync(path.join(root, 'docs/licenses', supplemental), 'utf8');
  if(!t?.trim()) missingLicenses.push(n);
  return `## ${n} ${m.version || '?'} — ${m.license || '?'}\n${t ? t.trim() : '（许可文本缺失：' + n + '，请运行 npm install 后重新生成本文件）'}`;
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
  const text = fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : '';
  if(!text) missingLicenses.push(v.file);
  return `## ${v.name} ${v.version} — ${v.license}\n用途：${v.note}\n\n${text}`;
}).join('\n\n') });

const out = `# 第三方组件与许可声明（THIRD-PARTY NOTICES）

本文件由 \`scripts/collect-third-party-licenses.cjs\` 生成（依赖变更后随打包自动刷新），勿手改。
「并肩 · Alongside」本体为闭源软件（见仓库根 LICENSE 与 docs/eula.zh.md）；以下第三方组件
按其各自许可随附分发，在此一并致谢。

---

${sections.map(s => `# ${s.title}\n\n${s.body}`).join('\n\n---\n\n')}
`;
if(missingLicenses.length) {
  console.error('许可文本缺失，未更新 THIRD-PARTY-NOTICES.md：' + missingLicenses.join(', '));
  process.exit(1);
}
fs.writeFileSync(path.join(root, 'THIRD-PARTY-NOTICES.md'), out);
const counted = prod.length + dev.length + VENDOR.length + 1;
console.log(`THIRD-PARTY-NOTICES.md 已生成：vendored ${VENDOR.length} 项、生产依赖 ${prod.length} 项、开发依赖 ${dev.length} 项、运行时 1 项（共 ${counted} 项）`);
