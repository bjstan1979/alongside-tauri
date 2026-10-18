'use strict';
/* 资料导入期图片抓取（渲染进程经 IPC 调用）。独立于 electron，便于单测。
   守卫：
   - 仅 https，拒绝带账号密码的 URL 与本机/内网主机名；
   - 逐跳 DNS 解析，任何解析结果落在私有/保留地址即拒绝；
   - 连接时把已校验的 IP 钉给 socket（防 DNS rebinding），TLS 仍按原主机名校验证书；
   - 重定向手动跟随最多 3 次，每一跳重新解析并校验；
   - 15s 超时、2MB 上限、Content-Type 必须 image/*。 */
const dns = require('node:dns').promises;
const https = require('node:https');
const nodeNet = require('node:net');

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15000;
const MAX_HOPS = 4;
const IMAGE_TYPE = /^image\/(png|jpe?g|gif|webp)\b/i;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function publicAddress(ip) {
  if (nodeNet.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return false;
    if (p[0] === 169 && p[1] === 254) return false;            // link-local / 云元数据
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;
    if (p[0] === 192 && p[1] === 168) return false;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false; // CGNAT
    if (p[0] === 192 && p[1] === 0 && (p[2] === 0 || p[2] === 2)) return false;
    if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return false;
    if (p[0] === 198 && p[1] === 51 && p[2] === 100) return false;
    if (p[0] === 203 && p[1] === 0 && p[2] === 113) return false;
    return p[0] < 224;                                          // 组播/保留
  }
  const a = String(ip).toLowerCase().split('%')[0];
  if (a === '::1' || a === '::') return false;
  if (/^f[cd]/.test(a)) return false;                           // fc00::/7 唯一本地
  if (/^fe[89ab]/.test(a)) return false;                        // fe80::/10 链路本地
  if (/^ff/.test(a)) return false;                              // 组播
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  return mapped ? publicAddress(mapped[1]) : true;
}

async function vettedImageUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || /\.(localhost|local|internal|lan)$/i.test(host) || /\.home\.arpa$/i.test(host)) return null;
  let addresses;
  if (nodeNet.isIP(host)) {
    if (!publicAddress(host)) return null;
    addresses = [{ address: host, family: nodeNet.isIP(host) }];
  } else {
    try { addresses = await dns.lookup(host, { all: true, verbatim: true }); } catch { return null; }
    if (!addresses.length || addresses.some(a => !publicAddress(a.address))) return null;
  }
  return { url: u, address: addresses[0] };
}

function requestOnce(vetted) {
  return new Promise(resolve => {
    const req = https.get(vetted.url, {
      headers: { Accept: 'image/*', 'User-Agent': 'Mozilla/5.0 (compatible; alongside image import)' },
      timeout: TIMEOUT_MS,
      /* 钉住已校验的 IP；hostname/SNI 仍用 URL 里的域名，证书照常校验。 */
      lookup: (hostname, options, cb) => options && options.all
        ? cb(null, [{ address: vetted.address.address, family: vetted.address.family }])
        : cb(null, vetted.address.address, vetted.address.family),
    }, res => {
      const status = res.statusCode || 0;
      if (REDIRECTS.has(status)) { res.resume(); return resolve({ redirect: res.headers.location || null }); }
      if (status !== 200) { res.resume(); return resolve({ fail: true }); }
      const type = String(res.headers['content-type'] || '');
      if (!IMAGE_TYPE.test(type)) { res.resume(); return resolve({ fail: true }); }
      const declared = Number(res.headers['content-length']) || 0;
      if (declared > MAX_BYTES) { res.resume(); return resolve({ fail: true }); }
      const chunks = [];
      let total = 0;
      res.on('data', chunk => {
        total += chunk.length;
        if (total > MAX_BYTES) { resolve({ fail: true }); req.destroy(); return; }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(total ? { buf: Buffer.concat(chunks), type: type.split(';')[0] } : { fail: true }));
      res.on('error', () => resolve({ fail: true }));
    });
    req.on('timeout', () => req.destroy(new Error('image fetch timeout')));
    req.on('error', () => resolve({ fail: true }));
  });
}

async function fetchImageDataUrl(raw) {
  try {
    if (typeof raw !== 'string' || !raw || raw.length > 2048) return null;
    let target = raw;
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      const vetted = await vettedImageUrl(target);
      if (!vetted) return null;
      const r = await requestOnce(vetted);
      if (r.redirect) {
        try { target = new URL(r.redirect, vetted.url.href).href; } catch { return null; }
        continue;
      }
      if (r.fail || !r.buf || !r.buf.length) return null;
      return 'data:' + r.type + ';base64,' + r.buf.toString('base64');
    }
    return null;
  } catch { return null; }
}

module.exports = { publicAddress, vettedImageUrl, fetchImageDataUrl, MAX_BYTES };
