'use strict';
/* 生成应用图标 build/icon.ico 与托盘图标 electron/tray.png：品牌「∥」双竖线
   （与页面顶栏 .brand-mark 同语义），主题青 #0f766e 圆角底 + 浅青双竖线。
   用法：node scripts/make-icon.cjs [--force]；需本机 Chrome（playwright 驱动）。 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const outFile = path.join(root, 'build', 'icon.ico');
const trayFile = path.join(root, 'electron', 'tray.png');
const SIZES = [256, 128, 64, 48, 32, 16];

/* 品牌 logo（依据用户提供的应用内 logo 截图实测）：暖沙橙 #d3a76b 圆角方块 +
   两条深色斜向双竖线（自竖直顺时针约 20°，圆角端头，色 #232a35）。 */
const BRAND_SVG = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'>` +
  `<rect width='48' height='48' rx='14' fill='#d3a76b'/>` +
  `<g transform='rotate(22 24 24)' fill='#232a35'>` +
  `<rect x='17.4' y='12.2' width='4.9' height='23.6' rx='2.45'/>` +
  `<rect x='25.7' y='12.2' width='4.9' height='23.6' rx='2.45'/>` +
  `</g></svg>`;

(async () => {
  if(fs.existsSync(outFile) && fs.existsSync(trayFile) && !process.argv.includes('--force')){
    console.log('图标已存在，跳过（--force 重生成）');
    return;
  }
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
  try{
    const render = async size => {
      const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
      await page.goto('data:image/svg+xml;base64,' + Buffer.from(BRAND_SVG).toString('base64'));
      const buf = await page.screenshot({ omitBackground: false, type: 'png' });
      await page.close();
      return buf;
    };
    const pngs = [];
    for(const size of SIZES) pngs.push(await render(size));
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    /* ICO 容器：6 字节头 + 每图 16 字节目录项 + PNG 数据（Vista+ 直嵌格式） */
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
    const entries = []; let offset = 6 + 16 * pngs.length;
    pngs.forEach((buf, i) => {
      const e = Buffer.alloc(16);
      e.writeUInt8(SIZES[i] >= 256 ? 0 : SIZES[i], 0);
      e.writeUInt8(SIZES[i] >= 256 ? 0 : SIZES[i], 1);
      e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
      e.writeUInt32LE(buf.length, 8); e.writeUInt32LE(offset, 12);
      offset += buf.length; entries.push(e);
    });
    fs.writeFileSync(outFile, Buffer.concat([header, ...entries, ...pngs]));
    fs.writeFileSync(trayFile, await render(32)); /* 托盘用 32px 单图 */
    console.log('已生成 ' + outFile + '（' + SIZES.join('/') + '）与 ' + trayFile);
  } finally { await browser.close(); }
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
