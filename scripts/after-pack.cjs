'use strict';
/* server/ 需要 package.json 供 MCP initialize 读取真实版本，但 electron-builder 会把
   extraResources 里同名的 package.json 从 app.asar 排除，导致 Electron 找不到入口元数据。
   因此从 extraResources 移除，改在打包完成后复制到 resources/server/。 */
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const serverDir = path.join(context.appOutDir, 'resources', 'server');
  fs.mkdirSync(serverDir, { recursive: true });
  fs.copyFileSync(path.resolve(__dirname, '..', 'package.json'), path.join(serverDir, 'package.json'));
  console.log('[after-pack] server/package.json 已复制（app.asar 保留 Electron 入口元数据）');
};
