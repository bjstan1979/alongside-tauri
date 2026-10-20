'use strict';
/* Electron 图片抓取的 SSRF 守卫单测：不发真实网络请求，只验证地址分类与前置拒绝。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { publicAddress, fetchImageDataUrl } = require('../../electron/image-fetch.js');

test('publicAddress: 拒绝私有/保留地址，放行公网地址', () => {
  for (const ip of ['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254',
    '172.16.0.1', '172.31.255.254', '192.168.1.1', '192.0.0.1', '198.18.0.1', '224.0.0.1'])
    assert.equal(publicAddress(ip), false, ip + ' 必须视为内网/保留');
  for (const ip of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1'])
    assert.equal(publicAddress(ip), false, ip + ' 必须视为内网/保留');
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111'])
    assert.equal(publicAddress(ip), true, ip + ' 应放行');
});

test('fetchImageDataUrl: 协议/主机/凭据不合法时在联网前返回 null', async () => {
  const cases = [
    'http://example.com/a.png',                 // 非 https
    'https://127.0.0.1/a.png',                  // 回环
    'https://[::1]/a.png',                      // IPv6 回环
    'https://169.254.169.254/latest/meta-data', // 云元数据
    'https://10.0.0.8/a.png',                   // 内网
    'https://localhost/a.png',                  // 本机名
    'https://user:pass@example.com/a.png',      // URL 内嵌凭据
    'https://example.local/a.png',              // mDNS 名
    'not a url',                                // 非法 URL
    '',                                         // 空串
  ];
  for (const url of cases) assert.equal(await fetchImageDataUrl(url), null, url + ' 必须拒绝');
});
