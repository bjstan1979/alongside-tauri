'use strict';
/* 回归：Excel/网页表格粘贴转 BN 表格块（2026-10-02 用户问：能否识别 Excel）
 * 背景：BN 0.54 的 HTML→块转换器无法把外部 <table> 转成表格块（静默丢弃），
 * TSV 只落纯文本。island.jsx 在 document 捕获阶段加粘贴预处理：
 * HTML 表格 / 规整 TSV / Markdown 表格 → 真表格块。
 * 断言：
 *   1. TSV（规整）→ table 块，行列与单元格文本正确
 *   2. Excel 风格 HTML 表格（含包装标签、th、colspan）→ table 块，colspan 补空列
 *   3. Markdown 表格 → table 块
 *   4. 无制表符纯文本 → 不转换（保持原行为）
 *   5. 不规整 TSV（各行列数不一）→ 不转换
 *   6. 光标在表格单元格内粘贴 → 不新建表格（不劫持）
 *   7. 光标在代码块内粘贴 → 不转换
 *   8. 空段落上粘贴 → 替换空段（不残留空块）
 */
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process'), { chromium } = require('playwright');
const tb = require('./_tb.js');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
let pass = 0, fail = 0; const check = (n, ok, d) => { ok ? pass++ : fail++; console.log('  ' + (ok ? '✓' : '✗') + ' ' + n + (d ? '  —— ' + d : '')); };
(async () => {
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-tblpaste-'));
  for (const f of fs.readdirSync(root).filter(f => /^alongside-.*\.(?:js|css|html)$/.test(f))) fs.cpSync(path.join(root, f), path.join(tmp, f));
  for (const d of ['vendor', 'bn-assets']) fs.cpSync(path.join(root, d), path.join(tmp, d), { recursive: true });
  const port = await new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const token = 'tbl-paste-test';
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

  const tables = () => page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === 'table').map(t => t.content.rows.map(r => r.cells.map(c => Array.isArray(c) ? c.map(x => x.text || '').join('') : (c.content || []).map(x => x.text || '').join('')))));
  /* 把 PM 光标移到文档末块文本末尾（岛契约无 setTextCursorPosition，走 PM selection） */
  const toDocEnd = () => page.evaluate(() => {
    const v = window.pmView, TS = v.state.selection.constructor;
    v.dispatch(v.state.tr.setSelection(TS.near(v.state.doc.resolve(v.state.doc.content.size), -1)));
    v.focus();
    return 'ok';
  });
  /* 文档末尾追加锚点段（含/不含文本）并把光标放进去 */
  const addAnchor = (text) => page.evaluate((t) => {
    const d = window.__alongsideBN.getDocument();
    window.__alongsideBN.insertBlocks(t ? [{ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }] }] : [{ type: 'paragraph' }], d[d.length - 1], 'after');
    const v = window.pmView, TS = v.state.selection.constructor;
    v.dispatch(v.state.tr.setSelection(TS.near(v.state.doc.resolve(v.state.doc.content.size), -1)));
    v.focus();
    return 'ok';
  }, text);
  async function pasteTypes(types, opts = {}) {
    return page.evaluate(({ types, opts }) => {
      const dt = new DataTransfer();
      for (const [t, v] of types) dt.setData(t, v);
      const pm = document.querySelector('#pmHost .ProseMirror');
      if (opts && opts.clickTd) {
        const td = document.querySelector('#pmHost .ProseMirror table td, #pmHost .ProseMirror table th');
        if (!td) return 'no-td';
        const r = td.getBoundingClientRect();
        pm.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: r.x + 5, clientY: r.y + 5 }));
        pm.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: r.x + 5, clientY: r.y + 5 }));
      } else {
        pm.focus();
      }
      pm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return 'dispatched';
    }, { types, opts });
  }

  /* 1. TSV → 表格 */
  await pasteTypes([['text/html', '<meta charset="utf-8">'], ['text/plain', '月份\t销量\n1月\t1520\n2月\t1834']]);
  await page.waitForTimeout(700);
  let t = await tables();
  check('TSV 粘贴产生 table 块', t.length === 1 && t[0].length === 3 && t[0][0].length === 2, JSON.stringify(t).slice(0, 90));
  check('单元格文本正确', t.length === 1 && t[0][1][0] === '1月' && t[0][2][1] === '1834', t.length === 1 ? JSON.stringify(t[0][2]) : '');

  /* 2. Excel 风格 HTML 表格（包装标签 + th + colspan） */
  await addAnchor('html锚点');
  await pasteTypes([['text/html', '<html><body><!--StartFragment--><table><tr><th>姓名</th><th>分数</th></tr><tr><td colspan="2">合计</td></tr></table><!--EndFragment--></body></html>']]);
  await page.waitForTimeout(700);
  t = await tables();
  check('HTML 表格粘贴产生第二个 table 块', t.length === 2, 'count=' + t.length);
  check('th 表头与 colspan 补齐正确', t.length === 2 && t[1][0][0] === '姓名' && t[1][1].length === 2 && t[1][1][1] === '', JSON.stringify(t[1]).slice(0, 80));

  /* 3. Markdown 表格 */
  await addAnchor('md锚点');
  await pasteTypes([['text/plain', '| 城市 | 人口 |\n| --- | --- |\n| 上海 | 2487万 |']]);
  await page.waitForTimeout(700);
  t = await tables();
  check('Markdown 表格粘贴产生第三个 table 块', t.length === 3 && t[2][1][0] === '上海', t.length === 3 ? JSON.stringify(t[2]).slice(0, 60) : 'count=' + t.length);

  /* 4. 无制表符纯文本 → 不转换 */
  await toDocEnd();
  await pasteTypes([['text/plain', '这是一段普通文字没有制表符']]);
  await page.waitForTimeout(500);
  check('普通文本不转表格', (await tables()).length === 3);

  /* 5. 不规整 TSV → 不转换 */
  await toDocEnd();
  await pasteTypes([['text/plain', 'a\tb\nc']]);
  await page.waitForTimeout(500);
  check('不规整 TSV 不转表格', (await tables()).length === 3);

  /* 6. 表格单元格内粘贴 → 不新建表格 */
  const inTd = await pasteTypes([['text/plain', 'x\ty']], { clickTd: true });
  check('表格单元格前置条件成立（找到 td 并派发粘贴）', inTd !== 'no-td', String(inTd));   /* OCR#14：前置失败时原断言空转通过，真回归被掩盖 */
  await page.waitForTimeout(600);
  const t6 = await tables();
  check('表格内粘贴不新建表格', inTd !== 'no-td' && t6.length === 3, 'count=' + t6.length);

  /* 7. 代码块内粘贴 → 不转换 */
  await page.evaluate(() => {
    const d = window.__alongsideBN.getDocument();
    window.__alongsideBN.insertBlocks([{ type: 'codeBlock', props: { language: 'text' }, content: [{ type: 'text', text: '', styles: {} }] }], d[d.length - 1], 'after');
    const v = window.pmView, TS = v.state.selection.constructor;
    v.dispatch(v.state.tr.setSelection(TS.near(v.state.doc.resolve(v.state.doc.content.size), -1)));
    v.focus();
    return 'ok';
  });
  await pasteTypes([['text/plain', 'code\there']]);
  await page.waitForTimeout(500);
  const codeBlocks = await page.evaluate(() => window.__alongsideBN.getDocument().filter(b => b.type === 'codeBlock').map(b => b.content.map(c => c.text).join('')));
  check('代码块内粘贴保持原样（不转表格）', (await tables()).length === 3 && codeBlocks.some(x => x.includes('code\there')), JSON.stringify(codeBlocks).slice(0, 60));

  /* 8. 空段落上粘贴 → 替换空段 */
  const blockCountBefore = await page.evaluate(() => window.__alongsideBN.getDocument().length);
  await addAnchor('');
  await pasteTypes([['text/plain', 'K1\tV1']]);
  await page.waitForTimeout(600);
  const t8 = await tables();
  const blockCountAfter = await page.evaluate(() => window.__alongsideBN.getDocument().length);
  check('空段上粘贴替换空段（不残留）', t8.length === 4 && blockCountAfter === blockCountBefore + 1, 'blocks ' + blockCountBefore + '→' + blockCountAfter);

  await browser.close();
  try { child.kill('SIGKILL'); } catch {}
  try { fs.rmSync(tmp,{recursive:true,force:true}); } catch {}   /* OCR#15：清理临时工作区 */
  console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
