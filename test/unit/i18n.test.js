'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/unit/ 前的目录 */
const fs=require('node:fs');
const path=require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

/* i18n 单元测试：i18n 是叶子模块（零宿主依赖），在纯 Node 下直接导入无需任何 DOM stub——
   这本身即叶子性验证。浏览器端的切换/静态文案应用由 docs/regression-i18n.js 覆盖。 */
test('i18n：默认语言、t() 回退与目录完整性', async () => {
  const { t, locale, LOCALES, DEFAULT_LOCALE, formatDateTime } = await import('../../src/host/i18n.js');
  const { EN } = await import('../../src/host/i18n-en.js');

  assert.equal(DEFAULT_LOCALE, 'zh-CN');
  assert.equal(locale(), 'zh-CN', '偏好未加载时应为默认中文');
  assert.equal(t('来路'), '来路', 'zh 下原样返回');
  assert.equal(t('目录里没有的句子'), '目录里没有的句子', '未收录键回退中文，不破版');
  assert.equal(t('下一页'), '下一页', 'zh 下已收录键也返回中文');

  const entries = Object.entries(EN);
  assert.ok(entries.length >= 30, '试点目录条目不足：' + entries.length);
  for(const [k, v] of entries){
    assert.equal(typeof v, 'string', '译文须为字符串：' + k);
    assert.ok(v.trim().length > 0, '空译文：' + k);
    assert.equal(typeof k, 'string');
  }
  const values = entries.map(([, v]) => v);
  /* 同值折叠是合法的（如「跳转到指定页」与「…（go to）」同译），不做全局唯一断言 */

  assert.deepEqual(LOCALES.map(l => l.code), ['zh-CN', 'en-US']);
  assert.ok(LOCALES.every(l => l.label && l.code));

  /* formatDateTime：不再硬编码时区/locale，跟随设备 */
  const s = formatDateTime(new Date('2026-09-28T10:30:00Z'));
  assert.equal(typeof s, 'string');
  assert.ok(s.length > 0);
});

test('i18n：English 目录覆盖当前 host 界面字符串', async () => {
  const { EN } = await import('../../src/host/i18n-en.js');
  const root = path.resolve(HERE,'..');
  const unescape = value => value.replace(/\\(['"\\nrt])/g,(_,c)=>({n:'\n',r:'\r',t:'\t'}[c]||c));
  const missing = [];
  for(const name of fs.readdirSync(path.join(root,'src/host')).filter(name=>name.endsWith('.js'))){
    const source = fs.readFileSync(path.join(root,'src/host',name),'utf8');
    /* 剔除行注释再扫:messages.js 的注释里举例 t("…") 曾被误判为缺键 */
    const codeOnly = source.split('\n').map(l=>l.replace(/\/\/.*$/,'')).join('\n');
    for(const match of codeOnly.matchAll(/\bt\(\s*(["'])((?:\\.|(?!\1).)*)\1\s*\)/g)){
      const key = unescape(match[2]);
      if(key.trim() && !Object.hasOwn(EN,key)) missing.push(`${name}: ${key}`);
    }
  }
  const html = fs.readFileSync(path.join(root,'alongside-notes.html'),'utf8');
  for(const match of html.matchAll(/data-i18n(?:-title|-aria|-placeholder)?="([^"]*)"/g)){
    if(match[1].trim() && !Object.hasOwn(EN,match[1])) missing.push(`alongside-notes.html: ${match[1]}`);
  }
  assert.deepEqual(missing,[],'English 目录缺少最新 UI 字符串');
});
