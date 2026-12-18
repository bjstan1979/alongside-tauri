'use strict';
/* 校验 node_modules 与构建产物中 prosemirror-* 包是否仅解析出单一版本。
   目的：放开 BlockNote + ProseMirror 版本升级后，防止双份 ProseMirror 实例
   导致 PluginKey / Selection 失配。 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const lockPath = path.join(ROOT, 'package-lock.json');
if (!fs.existsSync(lockPath)) {
  console.log('[check-pm-dedup] package-lock.json not found, skipping.');
  process.exit(0);
}
const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
const versions = new Map();
for (const [key, meta] of Object.entries(lock.packages || {})) {
  const m = key.match(/node_modules\/(prosemirror-[a-z-]+)$/);
  if (!m || !meta.version) continue;
  const name = m[1];
  if (!versions.has(name)) versions.set(name, new Set());
  versions.get(name).add(meta.version);
}
let dupes = 0;
for (const [name, set] of [...versions.entries()].sort()) {
  if (set.size > 1) {
    console.error(`[check-pm-dedup] DUPLICATE ${name}: ${[...set].join(', ')}`);
    dupes++;
  }
}
if (dupes > 0) {
  console.error(`[check-pm-dedup] 发现 ${dupes} 个重复版本 ProseMirror 包，请在 package.json overrides 中统一。`);
  process.exit(1);
}
console.log(`[check-pm-dedup] OK — 检查了 ${versions.size} 个 prosemirror-* 包，无重复版本。`);
