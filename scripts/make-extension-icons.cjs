'use strict';
/* 生成扩展图标 browser-companion/icons/icon{16,48,128}.png：吉祥物 favicon SVG 用本机
   Chrome 渲染。用法：node scripts/make-extension-icons.cjs [--force] */
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser, faviconSvg, renderSvg } = require('./icon-utils.cjs');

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
  const svg = faviconSvg(html);
  const browser = await launchBrowser();
  try{
    fs.mkdirSync(path.dirname(outDir), { recursive: true });
    const stage = fs.mkdtempSync(path.join(path.dirname(outDir), '.icons-stage-'));
    const backup = stage + '-old';
    let moved = false, published = false;
    try {
      for(const size of SIZES) fs.writeFileSync(path.join(stage, 'icon' + size + '.png'), await renderSvg(browser, svg, size));
      if(fs.existsSync(outDir)) { fs.renameSync(outDir, backup); moved = true; }
      try { fs.renameSync(stage, outDir); published = true; }
      catch(e) { if(moved) fs.renameSync(backup, outDir); throw e; }
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
      if(published) fs.rmSync(backup, { recursive: true, force: true });
    }
    console.log('已生成 ' + outDir + '（' + SIZES.join('/') + '）');
  } finally { await browser.close(); }
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
