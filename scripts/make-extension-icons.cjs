'use strict';
/* 生成扩展图标 browser-companion/icons/icon{16,48,128}.png：吉祥物 favicon SVG 用本机
   Chrome 渲染。用法：node scripts/make-extension-icons.cjs [--force] */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'browser-companion', 'icons');
const SIZES = [16, 48, 128];

(async () => {
  const existing = SIZES.filter(s => fs.existsSync(path.join(outDir, 'icon' + s + '.png')));
  if(existing.length === SIZES.length && !process.argv.includes('--force')){
    console.log('扩展图标已存在，跳过（--force 重生成）');
    return;
  }
  const html = fs.readFileSync(path.join(root, 'alongside-notes.html'), 'utf8');
  const m = /rel="icon"[^>]*href="data:image\/svg\+xml,([^"]*)"/.exec(html);
  if(!m) throw new Error('favicon SVG 未找到');
  const svg = decodeURIComponent(m[1]);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });
  try{
    fs.mkdirSync(outDir, { recursive: true });
    for(const size of SIZES){
      const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
      await page.goto('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'));
      fs.writeFileSync(path.join(outDir, 'icon' + size + '.png'), await page.screenshot({ omitBackground: true, type: 'png' }));
      await page.close();
    }
    console.log('已生成 ' + outDir + '（' + SIZES.join('/') + '）');
  } finally { await browser.close(); }
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
