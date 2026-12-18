#!/usr/bin/env node
'use strict';
/* 发布包内容验证：exe → $PLUGINSDIR/app-64.7z → resources/server/alongside-*.js，
   与仓库根逐字节对比。用途（台账坑 6）：打包成功的唯一可信判据是"抽出内容与源一致"，
   不是构建日志也不是 win-unpacked——曾靠手敲两层 7z 命令完成，本脚本将其固化为门禁，
   被 test:desktop 链式调用。用法：node scripts/verify-package.cjs [exe1 exe2 ...]
   （缺省时验证 desktop-dist 下 Setup + portable 双目标）。
   跳过契约（显式，非静默放水）：desktop-dist 整个不存在或无任何 exe 产物 → 打印 SKIP 退出 0
   （全新 clone 无产物可验）；但只要存在任一 exe，就必须有 SHA256SUMS.txt 且全部校验通过。 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const distDir = path.join(root, 'desktop-dist');

// ── 工具探测：官方 7zz/7zzs 优先，系统 p7zip 兜底；禁止硬编码 electron-builder 缓存路径
function probe7z() {
  for (const t of ['7zz', '7zzs', '7z', '7za']) {
    try { execFileSync(t, ['i'], { stdio: 'pipe' }); return t; } catch {}
  }
  console.error('✗ 未找到 7-Zip（尝试 7zz/7zzs/7z/7za）。安装：官方 7zz 装到 /usr/local/bin，或 apt install p7zip-full');
  process.exit(1);
}
let SEVENZIP;
const run7z = (args) => execFileSync(SEVENZIP, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function defaultTargets() {
  const v = pkg.version;
  const setup = path.join(distDir, `alongside Setup ${v}.exe`);
  const portable = path.join(distDir, `alongside ${v}.exe`);
  return [setup, portable].filter(p => fs.existsSync(p));
}

function extractInner7z(exe, tmp) {
  // 第一层：NSIS/portable 壳内的 $PLUGINSDIR/app-64.7z
  const list = run7z(['l', '-slt', exe]);
  const entry = list.split('\n').find(l => /^Path = .*\$PLUGINSDIR\/app-64\.7z$/.test(l.trim()));
  if (!entry) throw new Error('壳内未找到 $PLUGINSDIR/app-64.7z（不是标准 electron-builder NSIS/portable 产物？）');
  run7z(['e', exe, '$PLUGINSDIR/app-64.7z', `-o${tmp}/inner`, '-y']);
  // 第二层：app-64.7z 内的 resources/server/alongside-*.js
  const inner = run7z(['l', '-slt', `${tmp}/inner/app-64.7z`]);
  const bundles = inner.split('\n')
    .map(l => (l.trim().match(/^Path = (resources\/server\/alongside-[\w-]+\.js)$/) || [])[1])
    .filter(Boolean);
  const expected = fs.readdirSync(root).filter(f => /^alongside-[\w-]+\.js$/.test(f)).map(f => 'resources/server/' + f);
  const missing = expected.filter(f => !bundles.includes(f));
  if (missing.length) throw new Error('app-64.7z 缺少 server 文件：' + missing.join(', '));
  if (!bundles.length) throw new Error('app-64.7z 内未找到 resources/server/alongside-*.js');
  run7z(['e', `${tmp}/inner/app-64.7z`, ...bundles, `-o${tmp}/out`, '-y']);
  return bundles;
}

const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

let fail = 0;
const targets = process.argv.slice(2).length ? process.argv.slice(2) : defaultTargets();
const distExists = fs.existsSync(distDir) && fs.readdirSync(distDir).some(f => f.endsWith('.exe'));
if (!targets.length && !distExists) {
  console.log('SKIP 包内容验证：desktop-dist 无 exe 产物（全新 clone/未打包），无需校验');
  process.exit(0);
}
if (!targets.length) { console.error('✗ 未找到待验证产物（desktop-dist 下无 Setup/portable）'); process.exit(1); }
if (!fs.existsSync(path.join(distDir, 'SHA256SUMS.txt'))) {
  console.error('✗ desktop-dist/SHA256SUMS.txt 缺失——先跑 node scripts/release-manifest.cjs desktop-dist');
  fail = 1;
} else {
  try {
    const readSums = file => {
      const m = Object.create(null);
      for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        if (!line.trim() || line.trimStart().startsWith('#')) continue;
        const hit = line.match(/^([a-f0-9]{64}) [ *](.+)$/i);
        if (!hit || Object.hasOwn(m, hit[2])) throw Error(`校验清单行无效：${line}`);
        m[hit[2]] = hit[1];
      }
      if (!Object.keys(m).length) throw Error(`空校验清单：${file}`);
      return m;
    };
    const verifyManifest = (base, manifest, required = []) => {
      for (const [file, hash] of Object.entries(manifest)) {
        if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/i.test(hash)) throw Error(`哈希格式无效：${file}`);
        if (sha256(path.join(base, file)) !== hash.toLowerCase()) throw Error(`校验失败：${file}`);
      }
      for (const file of required) if (!Object.hasOwn(manifest, file)) throw Error(`缺少 ${file}`);
    };
    verifyManifest(distDir, readSums(path.join(distDir, 'SHA256SUMS.txt')),
      fs.readdirSync(distDir).filter(f => /\.exe$/i.test(f)));
  } catch(e) { console.error('✗ 发布产物哈希校验失败：' + e.message); fail = 1; }
}

// latest.yml 版本与 package.json 一致（防"改版忘 bump 就重新分发"）
const latestYml = path.join(distDir, 'latest.yml');
if (fs.existsSync(latestYml)) {
  const m = fs.readFileSync(latestYml, 'utf8').match(/^version:\s*(\S+)/m);
  if (m && m[1] !== pkg.version) { console.error(`✗ latest.yml 版本 ${m[1]} ≠ package.json ${pkg.version}`); fail = 1; }
}

SEVENZIP = probe7z();
const results = [];
for (const exe of targets) {
  const label = path.basename(exe);
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'alongside-verify-'));
  try {
    const bundles = extractInner7z(exe, tmp);
    for (const rel of bundles) {
      const repoFile = path.join(root, path.basename(rel));
      const pkgFile = path.join(tmp, 'out', path.basename(rel));
      if (!fs.existsSync(repoFile)) { console.error(`✗ ${label}：仓库缺 ${path.basename(rel)}`); fail = 1; continue; }
      const ok = sha256(repoFile) === sha256(pkgFile);
      if (!ok) fail = 1;
      results.push(`${ok ? '✓' : '✗'} ${label}  ${rel}  ${ok ? '与仓库一致' : '与仓库不一致！'}`);
    }
  } catch (e) {
    console.error(`✗ ${label}：${e.message}`); fail = 1;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log(`7-Zip 工具：${SEVENZIP}`);
for (const r of results) console.log('  ' + r);
console.log(fail ? '包内容验证：✗ 存在不一致' : `包内容验证：✓ ${targets.length} 个产物 × server bundles 全部一致`);
process.exit(fail ? 1 : 0);
