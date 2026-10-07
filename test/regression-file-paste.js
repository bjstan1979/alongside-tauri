'use strict';
/* 回归：任意文件粘贴/拖放为附件块（2026-10-02 A+B 方案之 A）
 * 背景：uploadFile 接通后 BN 对非媒体文件自动落通用 file 块；服务端
 * saveDataUrlImage 的 MIME 白名单扩展到 xlsx/docx/pdf/zip/csv 等；
 * file- 前缀附件 GET /images 时强制 octet-stream + attachment（防本源渲染 XSS）。
 * 断言：
 *   1. 粘贴 xlsx File → file 块，URL 为 /images/file-*.xlsx，磁盘存在
 *   2. 下载该附件 → 200 + application/octet-stream + Content-Disposition: attachment
 *   3. 粘贴 text/html File（安全面）→ 服务端拒绝 → 占位块清理 + toast 提示
 *   4. 刷新后附件块仍在
 */
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process'), { chromium } = require('playwright');
const tb = require('./_tb.js');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
/* 最小 xlsx 字节流：PK zip 头 + 占位内容（MIME 由 File.type 决定，字节仅用于落盘） */
const XLSX_BYTES = btoa('PK\x03\x04minimal-xlsx-payload');
const HTML_BYTES = btoa('<html><body>evil</body></html>');
let pass = 0, fail = 0; const check = (n, ok, d) => { ok ? pass++ : fail++; console.log('  ' + (ok ? '✓' : '✗') + ' ' + n + (d ? '  —— ' + d : '')); };
(async () => {
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-filepaste-'));
  for (const f of fs.readdirSync(root).filter(f => /^alongside-.*\.(?:js|css|html)$/.test(f))) fs.cpSync(path.join(root, f), path.join(tmp, f));
  for (const d of ['vendor', 'bn-assets']) fs.cpSync(path.join(root, d), path.join(tmp, d), { recursive: true });
  const port = await new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const token = 'file-paste-test';
  const child = spawn(process.execPath, [path.join(tmp, 'alongside-bridge.js'), String(port)], { env: { ...process.env, ALONGSIDE_HOST: '127.0.0.1', ALONGSIDE_TOKEN: token }, stdio: 'ignore' });
  process.once('exit', () => { try { child.kill('SIGKILL'); } catch {} });
  for (let i = 0; i < 100; i++) { if (await fetch('http://127.0.0.1:' + port + '/').then(r => r.ok).catch(() => false)) break; await new Promise(r => setTimeout(r, 100)); }

  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 150)));
  await tb(page, token);
  await page.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'commit' });
  await page.waitForFunction(() => !!(window.__alongsideBN && window.__alongsideBN.ready() && window.pmView), null, { timeout: 20000 });
  await page.waitForTimeout(400);

  async function pasteFile(name, mime, b64) {
    return page.evaluate(async ({ name, mime, b64 }) => {
      const bin = atob(b64), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], name, { type: mime }));
      const pm = document.querySelector('#pmHost .ProseMirror');
      pm.focus();
      pm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      for (let i = 0; i < 60; i++) {
        await new Promise(r => setTimeout(r, 250));
        const hits = window.__alongsideBN.getDocument().filter(b => b.props && b.props.url && String(b.props.url).startsWith('/images/'));
        if (hits.length) return { done: true, blocks: hits.map(b => ({ type: b.type, url: b.props.url, name: b.props.name })) };
      }
      return { done: false, blocks: window.__alongsideBN.getDocument().map(b => ({ type: b.type, url: b.props && b.props.url })) };
    }, { name, mime, b64 });
  }

  /* 1. xlsx → file 附件块 + 落盘 */
  await page.evaluate(() => { window.__toastLog = []; window.addEventListener('alongside-toast', e => window.__toastLog.push(String(e.detail))); });
  const r1 = await pasteFile('季度报表.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', XLSX_BYTES);
  check('xlsx 粘贴产生 file 附件块', r1.done && r1.blocks.some(b => b.type === 'file'), JSON.stringify(r1.blocks).slice(0, 100));
  const att = r1.blocks.find(b => /^\/images\/file-[0-9a-f-]+\.xlsx$/.test(b.url || ''));
  check('URL 为 /images/file-*.xlsx', !!att, att && att.url);   /* OCR#9：att 缺失时后续检查用可选链，不 TypeErro 中断整套 */
  const onDisk = att ? fs.existsSync(path.join(tmp, 'images', att.url.split('/').pop())) : false;
  check('附件真实落盘 IMG_DIR', onDisk, att ? att.url.split('/').pop() : 'no-att');

  /* 2. 下载响应：octet-stream + attachment（防本源渲染） */
  const head = await page.evaluate(async (u) => {
    const r = await fetch(u);
    return { status: r.status, type: r.headers.get('content-type'), disp: r.headers.get('content-disposition') };
  }, att.url);
  check('附件响应 200 + octet-stream + attachment', head.status === 200 && head.type === 'application/octet-stream' && String(head.disp).startsWith('attachment'), JSON.stringify(head));

  /* 3. text/html 文件 → 服务端拒绝 + 占位清理 + toast */
  const fileBlocksBefore = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === 'file').length);
  await pasteFile('evil.html', 'text/html', HTML_BYTES);
  await page.waitForTimeout(1500);
  const fileBlocksAfter = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === 'file').length);
  const toasts = await page.evaluate(() => window.__toastLog);
  check('text/html 文件被拒收（附件块不增加）', fileBlocksAfter === fileBlocksBefore, fileBlocksBefore + '→' + fileBlocksAfter);
  check('拒收经 toast 提示', toasts.length >= 1 && String(toasts[0]).includes('附件粘贴失败'), JSON.stringify(toasts).slice(0, 80));

  /* 4. 刷新持久化：显式触发落库并等同步完成（DB 自动保存防抖 5s，不靠猜时间） */
  await page.evaluate(() => { document.querySelector('#saveRetry').click(); });
  /* 等保存 POST 真正 200（synced 相位在首存分支不可靠），再刷新 */
  await page.waitForResponse(r => /\/api\/notes/.test(r.url()) && r.request().method() === 'POST' && r.status() === 200, { timeout: 10000 });
  await page.reload({ waitUntil: 'commit' });
  await page.waitForFunction(() => !!(window.__alongsideBN && window.__alongsideBN.ready() && window.pmView), null, { timeout: 20000 });
  await page.waitForTimeout(600);
  const persisted = await page.evaluate(() => window.__alongsideBN.getDocument().some(b => b.type === 'file' && String(b.props.url).startsWith('/images/file-')));
  check('刷新后附件块仍在', persisted);

  await browser.close();
  try { child.kill('SIGKILL'); } catch {}
  try { fs.rmSync(tmp,{recursive:true,force:true}); } catch {}   /* OCR#10：不再泄漏整份 vendor/bn-assets 临时副本 */
  console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
