'use strict';
/* 参考资料原文件的落盘位置与安全读写。
   - 文件名固定为 reference id（ref-<uuid>），不接受任意路径；
   - 目录 0700、文件 0600，先写临时文件再 rename，避免半截原件；
   - 数据库仍保留 size/mime/document，original BLOB 迁移后置空。 */
const fs = require('node:fs');
const path = require('node:path');

const SAFE_ID = /^ref-[a-f0-9-]{36}$/i;
const dirFor = root => path.join(String(root || '.'), 'references');
const fileFor = (root, id) => path.join(dirFor(root), id);

function writeOriginal(root, id, bytes) {
  if (!SAFE_ID.test(String(id || ''))) throw new Error('资料标识无效');
  const dir = dirFor(root);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, '.tmp-' + id + '-' + process.pid + '-' + Date.now());
  fs.writeFileSync(temp, Buffer.from(bytes), { mode: 0o600 });
  try { fs.chmodSync(temp, 0o600); } catch {}
  fs.renameSync(temp, fileFor(root, id));
}

function readOriginal(root, id) {
  if (!SAFE_ID.test(String(id || ''))) return null;
  try { return fs.readFileSync(fileFor(root, id)); } catch { return null; }
}

function removeOriginal(root, id) {
  if (!SAFE_ID.test(String(id || ''))) return;
  try { fs.unlinkSync(fileFor(root, id)); } catch {}
}

module.exports = { SAFE_ID, dirFor, fileFor, writeOriginal, readOriginal, removeOriginal };
