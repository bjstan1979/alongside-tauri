'use strict';
const fs = require('node:fs');
const { chromium } = require('playwright');
function launchBrowser() {
  const executablePath = process.env.CHROME_PATH ||
    ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => fs.existsSync(p));
  return chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true });
}
function faviconSvg(html) {
  for(const tag of html.match(/<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) || []) {
    const attrs = Object.create(null);
    for(const match of tag.matchAll(/([\w-]+)\s*=\s*(["'])(.*?)\2/g)) attrs[match[1].toLowerCase()] = match[3];
    if(!attrs.rel?.toLowerCase().split(/\s+/).includes('icon')) continue;
    const data = attrs.href?.match(/^data:image\/svg\+xml(?:;charset=[^;,]+)?(;base64)?,([\s\S]*)$/i);
    if(data) return data[1] ? Buffer.from(data[2], 'base64').toString('utf8') : decodeURIComponent(data[2]);
  }
  throw Error('favicon SVG 未找到');
}
async function renderSvg(browser, svg, size) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  try {
    await page.setContent('<html><body style="margin:0;background:transparent"><img style="display:block;width:100vw;height:100vh" src="data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') + '"></body></html>');
    await page.locator('img').evaluate(img => img.decode());
    return await page.screenshot({ omitBackground: true, type: 'png' });
  } finally { await page.close(); }
}
module.exports = { launchBrowser, faviconSvg, renderSvg };
