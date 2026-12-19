'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('../_harness');

test('桌面右键菜单遵守输入框选区和只读状态，异步粘贴不串输入框', async t => {
  const browser = await harness.launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const init = fs.readFileSync(path.join(harness.ROOT, 'src-tauri/src/init_script.js'), 'utf8')
    .replace('__ALONGSIDE_BASE_JSON__', 'location.origin')
    .replace('__ALONGSIDE_TOKEN_JSON__', '""');
  await page.setContent('<textarea>示例文字</textarea><input>');
  await page.addScriptTag({ content: init });
  const result = await page.evaluate(async () => {
    const menus = [];
    window.__TAURI__ = {core:{invoke:async (_, {payload}) => menus.push(payload)}};
    const a = document.querySelector('textarea'), b = document.querySelector('input');
    const rect = a.getBoundingClientRect();
    const menu = () => a.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles:true, cancelable:true, clientX:rect.left+4, clientY:rect.top+4,
    }));
    a.focus();
    a.setSelectionRange(0, 2);
    menu();
    a.readOnly = true;
    menu();
    a.readOnly = false;
    Object.defineProperty(navigator, 'clipboard', {value:{readText:async () => { b.focus(); return '旧输入框的内容'; }}});
    await window.__alongsidePasteFromClipboard(true);
    return { menus, value:b.value };
  });
  assert.equal(result.menus[0].canCut, true);
  assert.equal(result.menus[1].canCopy, true);
  assert.equal(result.menus[1].canCut, false);
  assert.equal(result.menus[1].canPaste, false);
  assert.equal(result.value, '');
});

test('混合 HTML 和多表格不被单表格粘贴逻辑截断', async t => {
  const browser = await harness.launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const source = fs.readFileSync(path.join(harness.ROOT, 'src/bn/core/table-paste.js'), 'utf8');
  const results = await page.evaluate(async code => {
    const {htmlTableRows} = await import('data:text/javascript,' + encodeURIComponent(code));
    const table = '<table><tr><td>值</td></tr></table>';
    return [table, table+table, table+'<p>尾段</p>', '<img>'+table].map(htmlTableRows);
  }, source);
  assert.deepEqual(results, [[['值']], null, null, null]);
});
