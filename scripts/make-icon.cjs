'use strict';
/* 生成 Windows 应用图标 build/icon.ico：吉祥物 favicon（alongside-notes.html 内联 SVG）
   用本机 Chrome 渲染成多尺寸 PNG，手工组装 ICO（PNG 直嵌格式，Vista+ 支持）。
   用法：node scripts/make-icon.cjs [--force]；无 Chrome 环境下失败，可删除 build/icon.ico
   并从 electron-builder.yml 的 win.icon 移除引用以回退默认图标。 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'build');
const outFile = path.join(outDir, 'icon.ico');
const SIZES = [256, 128, 64, 48, 32, 16];

(async () => {
  if(fs.existsSync(outFile) && !process.argv.includes('--force')){
    console.log('build/icon.ico 已存在，跳过（--force 重生成）');
    return;
  }
  const html = fs.readFileSync(path.join(root, 'alongside-notes.html'), 'utf8');
  const m = /rel="icon"[^>]*href="data:image\/svg\+xml,([^"]*)"/.exec(html);
  if(!m) throw new Error('favicon SVG 未找到');
  const svg = decodeURIComponent(m[1]);

  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
  try{
    const pngs = [];
    for(const size of SIZES){
      const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
      await page.goto('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'));
      const buf = await page.screenshot({ omitBackground: true, type: 'png' });
      await page.close();
      pngs.push(buf);
    }

    /* ICO 容器：6 字节头 + 每图 16 字节目录项 + PNG 数据 */
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
    const entries = []; let offset = 6 + 16 * pngs.length;
    pngs.forEach((buf, i) => {
      const e = Buffer.alloc(16);
      e.writeUInt8(SIZES[i] >= 256 ? 0 : SIZES[i], 0);
      e.writeUInt8(SIZES[i] >= 256 ? 0 : SIZES[i], 1);
      e.writeUInt8(0, 2); e.writeUInt8(0, 3);
      e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
      e.writeUInt32LE(buf.length, 8); e.writeUInt32LE(offset, 12);
      offset += buf.length; entries.push(e);
    });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(outFile, Buffer.concat([header, ...entries, ...pngs]));
    console.log('已生成 ' + outFile + '（' + SIZES.join('/') + '）');
  } finally { await browser.close(); }
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
