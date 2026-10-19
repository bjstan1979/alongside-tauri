'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
(async()=>{
  const browser = await require('./_harness').launchBrowser();
  try{
    const page = await browser.newPage({viewport:{width:1200,height:800}});
    const css = ['src/host/styles.css','src/host/references.css'].map(f=>fs.readFileSync(path.join(root,f),'utf8')).join('\n');
    await page.setContent('<style>'+css+'</style><body data-theme="night" style="--toolbar-height:50px"><div id="pmHost">打印内容 <a href="#internal">内链</a><a href="https://example.com">外链</a></div><aside class="reference-reader dragged" style="left:1700px;top:1200px"><header class="reader-head">关闭</header></aside><div id="readerLightbox"><img alt=""></div></body>');
    await page.setViewportSize({width:600,height:800});
    const rect = await page.locator('.reference-reader').boundingBox();
    assert.equal(rect.x,0); assert.equal(rect.y,50);
    const light = await page.locator('#readerLightbox').boundingBox();
    assert.deepEqual(light,{x:0,y:0,width:600,height:800});
    const html=fs.readFileSync(path.join(root,'alongside-notes.html'),'utf8');
    await page.setContent(html);
    assert.equal(await page.locator('#readerLightbox').evaluate(el=>el.parentElement.tagName),'BODY');
    await page.setContent('<style>'+css+'</style><body data-theme="night"><div id="pmHost">打印内容 <a href="#internal">内链</a><a href="https://example.com">外链</a></div></body>');
    await page.emulateMedia({media:'print'});
    const print = await page.evaluate(()=>({ink:getComputedStyle(document.body).getPropertyValue('--ink').trim(), internal:getComputedStyle(document.querySelector('[href="#internal"]'),'::after').content,external:getComputedStyle(document.querySelector('[href^="https"]'),'::after').content}));
    assert.equal(print.ink,'#1c1917'); assert.equal(print.internal,'none'); assert.match(print.external,/https/);
    const src = fs.readFileSync(path.join(root,'src/bn/docx-export.js'),'utf8');
    const fn = src.slice(src.indexOf('async function svgToPngDataUrl('),src.indexOf('\n/* 自定义块 mapping'));
    await page.addScriptTag({content:fn+';window.convertSVG=svgToPngDataUrl;'});
    const out = await page.evaluate(async()=>{
      window.__xss = 0;
      const png = await convertSVG('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 60"><rect width="80" height="60" fill="red"/><foreignObject width="1" height="1"><img xmlns="http://www.w3.org/1999/xhtml" src="bad" onerror="window.__xss=1"/></foreignObject></svg>');
      let rejected=false;try{await convertSVG('<svg><broken>');}catch{rejected=true;}
      return {width:png.width,height:png.height,png:png.dataUrl.startsWith('data:image/png'),xss:window.__xss,rejected};
    });
    assert.deepEqual(out,{width:80,height:60,png:true,xss:0,rejected:true});
    console.log('PASS: mobile inline position, viewport lightbox, body-level markup, night print, inert SVG PNG conversion');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
