'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

/* i18n 单元测试：stub 最小 DOM（dom.js 顶层 $ 需要它），验证纯函数与目录完整性。
   浏览器端的切换/静态文案应用由 docs/regression-i18n.js 覆盖。 */
test('i18n：默认语言、t() 回退与目录完整性', async () => {
  globalThis.document = { querySelector: () => null };   // 供宿主模块链顶层求值
  globalThis.location = { protocol: 'http:', host: 'localhost' };   // bridge.js 顶层 BRIDGE_URL 需要
  globalThis.window = globalThis;   // bridge.js 顶层的测试钩子挂载判断（未定义钩子时安全跳过）
  const { t, locale, LOCALES, DEFAULT_LOCALE, formatDateTime } = await import('../src/host/i18n.js');
  const { EN } = await import('../src/host/i18n-en.js');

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
