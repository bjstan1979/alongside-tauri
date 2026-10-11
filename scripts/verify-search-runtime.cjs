'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function readManifest(file) {
  let value;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw Error(`无法读取清单 ${file}: ${e.message}`); }
  if (!value || Array.isArray(value) || typeof value !== 'object' || !Object.keys(value).length)
    throw Error(`清单格式无效：${file}`);
  return value;
}

function safeFile(base, file) {
  // Use portable manifest paths; reject Windows paths even on Linux.
  if (typeof file !== 'string' || !file || file.includes('\\') || file.includes(':') ||
      file.startsWith('/') || file.split('/').some(p => !p || p === '.' || p === '..'))
    throw Error(`清单路径无效：${file}`);
  const root = fs.realpathSync(base);
  const target = path.resolve(root, file);
  try {
    const real = fs.realpathSync(target);
    if (!real.startsWith(root + path.sep)) throw Error('路径越界');
    if (!fs.statSync(real).isFile()) throw Error('不是文件');
    return real;
  } catch (e) { throw Error(`清单文件无效 ${file}: ${e.message}`); }
}

function verifyManifest(base, manifest, required = []) {
  for (const [file, hash] of Object.entries(manifest)) {
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/i.test(hash)) throw Error(`哈希格式无效：${file}`);
    if (sha(fs.readFileSync(safeFile(base, file))) !== hash.toLowerCase()) throw Error(`校验失败：${file}`);
  }
  for (const file of required) if (!Object.hasOwn(manifest, file)) throw Error(`缺少 ${file}`);
}

function readSums(file) {
  const manifest = Object.create(null);
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const m = line.match(/^([a-f0-9]{64}) [ *](.+)$/i);
    if (!m || Object.hasOwn(manifest, m[2])) throw Error(`校验清单行无效：${line}`);
    manifest[m[2]] = m[1];
  }
  if (!Object.keys(manifest).length) throw Error(`空校验清单：${file}`);
  return manifest;
}

function rejectCredentials(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    // .env.example/.env.sample are public templates, not local credentials.
    if (/^\.env(?:$|\.)/i.test(entry.name) && !/^\.env\.(?:example|sample|template)$/i.test(entry.name))
      throw Error(`禁止打包本地凭据：${file}`);
    if (entry.isDirectory()) rejectCredentials(file);
    else if (entry.isSymbolicLink()) throw Error(`禁止打包符号链接：${file}`);
  }
}

function main(root = path.resolve(__dirname, '..')) {
  const runtime = path.join(root, '.search-runtime/win32-x64');
  verifyManifest(runtime, readManifest(path.join(runtime, 'manifest.json')),
    ['python.exe', 'tvly.py', 'Lib/site-packages/tavily_cli/cli.py', 'vcruntime140.dll']);
  const skill = path.join(root, 'search-tools/anysearch');
  verifyManifest(skill, readSums(path.join(skill, 'SHA256SUMS.txt')));
  rejectCredentials(skill);
  console.log('PASS pinned tvly runtime and AnySearch scripts');
  for (const file of ['search-tools/tool-manager.cjs', 'search-tools/python-launch.py', 'electron/portable-tools.js'])
    if (!fs.existsSync(path.join(root, file))) throw Error('Missing managed CLI support: ' + file);
  const packages = path.join(root, '.search-runtime/tool-packages');
  verifyManifest(packages, readManifest(path.join(packages, 'manifest.json')),
    ['rdt/alongside-tool.json', 'rdt/rdt.py', 'zhihu-cli/zhihu-cli.exe', 'zhihu-cli/alongside-tool.json']);
  console.log('PASS managed CLI packages');
}
module.exports = { readManifest, safeFile, verifyManifest, readSums, rejectCredentials, main };
if (require.main === module) {
  try { main(); } catch (e) { console.error('搜索运行时验证失败：' + e.message); process.exitCode = 1; }
}
