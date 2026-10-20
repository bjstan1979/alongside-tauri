'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const createStatic = require('../../alongside-bridge-static.js');

function response() {
  return {
    status: 0, headers: {}, body: undefined,
    writeHead(status, headers) { this.status = status; this.headers = headers || {}; },
    end(body) { this.body = body; },
  };
}

test('二进制静态资源（woff2）也会进入缓存，而不是每次重新读盘', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-static-'));
  const file = 'bn-assets/font.woff2';
  fs.mkdirSync(path.join(root, 'bn-assets'));
  fs.writeFileSync(path.join(root, file), Buffer.alloc(4096, 7));
  const mod = createStatic({ ROOT: root });
  try {
    const first = response();
    await mod.serveStatic({ method: 'GET', headers: {} }, first, file);
    assert.equal(first.status, 200);
    assert.equal(first.body.length, 4096);
    assert.equal(mod.staticCache.has(path.join(root, file)), true, '二进制应缓存');
    const second = response();
    await mod.serveStatic({ method: 'GET', headers: {} }, second, file);
    assert.equal(second.status, 200);
    assert.equal(mod.staticCache.has(path.join(root, file)), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
