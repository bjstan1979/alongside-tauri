'use strict';
/* 回归：桌面/网页复制的图片粘贴进笔记（2026-10-02 用户报告：文字能粘贴，图片不行）
 * 根因：编辑器未配置 uploadFile——BN 的 handleFileInsertion 在 editor.uploadFile
 * 缺失时静默 return（仅 console.warn），粘贴图片永远无反应。
 * 修复：island.jsx 配 uploadFile（File → dataUrl → POST /api/upload_image →
 * /images/... 稳定地址，与 AI 插图同一媒体管道）。
 * 断言：
 *   1. 粘贴 PNG File → image 块出现，props.url 落在 /images/ 下，磁盘有对应文件
 *   2. 再次粘贴同名图片 → 块数 +1（不合并不覆盖，各自独立文件）
 *   3. 上传失败（服务端 500）→ BN 预插的无 URL 占位块被清理（块数不残留），
 *      且发出 alongside-toast 事件（宿主 showToast 桥接）
 *   4. 刷新页面 → 粘贴的图块仍在（URL 持久，不是内存态）
 */
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process'), { chromium } = require('playwright');
const tb = require('./_tb.js');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
/* 8x8 红 PNG：小图即可，粘贴路径不看渲染只看块与文件 */
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGP8z8Dwn4GBgYGJAQwAAGv9AwfknYvfAAAAAElFTkSuQmCC';
let pass = 0, fail = 0; const check = (n, ok, d) => { ok ? pass++ : fail++; console.log('  ' + (ok ? '✓' : '✗') + ' ' + n + (d ? '  —— ' + d : '')); };
(async () => {
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-imgpaste-'));
  for (const f of fs.readdirSync(root).filter(f => /^alongside-.*\.(?:js|css|html)$/.test(f))) fs.cpSync(path.join(root, f), path.join(tmp, f));
  for (const d of ['vendor', 'bn-assets']) fs.cpSync(path.join(root, d), path.join(tmp, d), { recursive: true });
  const port = await new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const token = 'img-paste-test';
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

  const imagesDir = () => fs.readdirSync(path.join(tmp, 'images')).filter(n => n.startsWith('img-'));
  const imgCount = () => page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === 'image').length);

  async function pastePNG(name) {
    return page.evaluate(async ({ b64, name }) => {
      const bin = atob(b64), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], name, { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const pm = document.querySelector('#pmHost .ProseMirror');
      pm.focus();
      pm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      const expect = window.__alongsideBN.getDocument().filter(b => b.type === 'image' && b.props.url).length + 1;   /* OCR#12：同步到「本次粘贴之后」的预期块数，any-match 早退会让旧块冒充新粘贴 */
      for (let i = 0; i < 60; i++) {
        await new Promise(r => setTimeout(r, 250));
        const blocks = window.__alongsideBN.getDocument().filter(b => b.type === 'image' && b.props.url && String(b.props.url).startsWith('/images/'));
        if (blocks.length >= expect) return blocks.map(b => ({ url: b.props.url, name: b.props.name }));
      }
      return window.__alongsideBN.getDocument().filter(b => b.type === 'image').map(b => ({ url: b.props.url, name: b.props.name }));
    }, { b64: PNG_B64, name });
  }

  /* 1. 粘贴 → 块出现 + /images/ URL + 磁盘文件 */
  const r1 = await pastePNG('shot.png');
  check('粘贴 PNG 产生 image 块', r1.length >= 1);
  const u1 = r1[r1.length - 1];
  check('URL 落在 /images/ 稳定媒体管道', !!u1 && /^\/images\/img-[0-9a-f-]+\.png$/.test(u1.url || ''), u1 ? u1.url : 'no-image-block');   /* OCR#11：上传链路坏时不 TypeError，余下检查照常跑 */
  const onDisk1 = imagesDir();
  check('图片真实落盘 IMG_DIR', onDisk1.length >= 1, onDisk1.join(','));
  const blockCount1 = await imgCount();
  check('文档块数 = 1', blockCount1 === 1, String(blockCount1));

  /* 2. 再粘贴一次 → 独立文件独立块 */
  await pastePNG('shot.png');
  const blockCount2 = await imgCount();
  check('重复粘贴为独立块（块数 2）', blockCount2 === 2, String(blockCount2));
  check('重复粘贴落盘两份文件', imagesDir().length === 2, imagesDir().length + ' files');

  /* 3. 上传失败路径：拦截 /api/upload_image 返回 500 → 占位块被清理 + toast 事件 */
  await page.evaluate(() => {
    window.__toastLog = [];
    window.addEventListener('alongside-toast', e => window.__toastLog.push(String(e.detail)));
  });
  await page.route('**/api/upload_image', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '模拟上传失败' }) }));
  await pastePNG('broken.png');
  await page.waitForTimeout(1200);
  const blockCount3 = await imgCount();
  const noUrlResidue = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === 'image' && !b.props.url).length);
  check('上传失败不残留无 URL 占位块', noUrlResidue === 0 && blockCount3 === 2, 'blocks=' + blockCount3 + ' residue=' + noUrlResidue);
  const toasts = await page.evaluate(() => window.__toastLog);
  check('失败经 alongside-toast 提示宿主', toasts.length >= 1 && String(toasts[0]).includes('粘贴失败'), JSON.stringify(toasts).slice(0, 80));
  await page.unroute('**/api/upload_image');

  /* 4. 刷新持久化：显式触发落库并等同步完成（DB 自动保存防抖 5s，不靠猜时间） */
  await page.evaluate(() => { document.querySelector('#saveRetry').click(); });
  /* 等保存 POST 真正 200（synced 相位在首存分支不可靠），再刷新 */
  await page.waitForResponse(r => /\/api\/notes/.test(r.url()) && r.request().method() === 'POST' && r.status() === 200, { timeout: 10000 });
  await page.reload({ waitUntil: 'commit' });
  await page.waitForFunction(() => !!(window.__alongsideBN && window.__alongsideBN.ready() && window.pmView), null, { timeout: 20000 });
  await page.waitForTimeout(600);
  const blockCount4 = await imgCount();
  check('刷新后粘贴的图块仍在（持久化）', blockCount4 === 2, String(blockCount4));

  await browser.close();
  try { child.kill('SIGKILL'); } catch {}
  try { fs.rmSync(tmp,{recursive:true,force:true}); } catch {}   /* OCR#13：清理临时工作区 */
  console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
