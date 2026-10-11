#!/usr/bin/env node
'use strict';
/* 发布产物哈希清单：node scripts/release-manifest.cjs [目录]
   对目录内所有文件生成 SHA256SUMS.txt（对外分发时随包公布，接收方校验来源与完整性——
   分发安全复审 #9 的落地）。默认目录为 desktop-dist 下最新的 alongside-* 发布目录。 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function sha256(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(1024 * 1024);
  try {
    let length;
    while ((length = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0)
      h.update(buffer.subarray(0, length));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}
try {
let dir = process.argv[2];
if (!dir) {
  const base = path.resolve(__dirname, '..', 'desktop-dist');
  // 现行布局：electron-builder 直接产出 desktop-dist 根（Setup/portable/blockmap 等）。
  // 旧布局 alongside-x.y.z-* 子目录仍兼容：根下有可直接校验的文件时优先根目录，否则回退子目录。
  const rootFiles = fs.readdirSync(base).filter(f => f !== 'SHA256SUMS.txt' && fs.lstatSync(path.join(base, f)).isFile());
  if (rootFiles.length) {
    dir = base;
  } else {
    const candidates = fs.readdirSync(base).filter(d => /^alongside-[\d.]+-.+$/.test(d) && fs.lstatSync(path.join(base, d)).isDirectory())
      .map(d => ({ d, t: fs.statSync(path.join(base, d)).mtimeMs })).sort((a, b) => b.t - a.t);
    if (!candidates.length) { console.error('未找到发布目录；用法：node scripts/release-manifest.cjs <目录>'); process.exit(1); }
    dir = path.join(base, candidates[0].d);
  }
} else dir = path.resolve(dir);

// Only distributable top-level files belong in the release manifest. Do not
// follow symlinks or include electron-builder's unpacked working directories.
const files = fs.readdirSync(dir, { withFileTypes: true })
  .filter(entry => entry.name !== 'SHA256SUMS.txt' && entry.isFile())
  .map(entry => entry.name).sort();
if (!files.length) { console.error(`目录 ${dir} 中没有可校验文件`); process.exit(1); }
const lines = files.map(f => `${sha256(path.join(dir, f))}  ${f.replaceAll(path.sep, '/')}`).sort();
const out = path.join(dir, 'SHA256SUMS.txt');
fs.writeFileSync(out, `# 并肩 · Alongside 发布产物校验清单（sha256sum -c SHA256SUMS.txt）\n${lines.join('\n')}\n`);
console.log(`${out}`);
for (const l of lines) console.log('  ' + l);
} catch (e) {
  console.error('发布清单生成失败：' + e.message);
  process.exitCode = 1;
}
