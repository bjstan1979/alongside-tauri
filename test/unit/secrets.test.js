'use strict';
/* 凭据加密：AES-GCM 往返、嵌套配置、令牌哈希与错误主密钥降级。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSecrets } = require('../../alongside-secrets.js');

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-secrets-'));

test('seal/open：AES-GCM 往返，重复 seal 保持幂等', () => {
  const root = tmpRoot();
  try {
    delete process.env.ALONGSIDE_SECRET;
    const s = createSecrets({ root });
    const sealed = s.seal('sk-plain-key');
    assert.match(sealed, /^enc:v1:/);
    assert.equal(s.open(sealed), 'sk-plain-key');
    assert.equal(s.seal(sealed), sealed, '已加密值不得二次加密');
    assert.equal(s.open('plain'), 'plain', '明文原样返回（兼容旧库）');
    assert.equal(fs.statSync(path.join(root, '.alongside-secret')).mode & 0o777, 0o600);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('sealConfig/openConfig：只加密已知密钥字段，保留模型与数值', () => {
  const root = tmpRoot();
  try {
    delete process.env.ALONGSIDE_SECRET;
    const s = createSecrets({ root });
    const config = { provider: 'openai', base: 'http://127.0.0.1:1/v1', key: 'sk-main', tavilyKey: 'tvly-1', anysearchKey: 'as-1', model: 'gpt-4o-mini', contextWindow: 64000, compression: { provider: 'openai', model: 'summary', key: 'sk-summary' } };
    const sealed = s.sealConfig(config);
    assert.equal(sealed.model, 'gpt-4o-mini');
    assert.equal(sealed.contextWindow, 64000);
    assert.equal(sealed.provider, 'openai');
    assert.match(sealed.key, /^enc:v1:/);
    assert.match(sealed.tavilyKey, /^enc:v1:/);
    assert.match(sealed.anysearchKey, /^enc:v1:/);
    assert.match(sealed.compression.key, /^enc:v1:/);
    assert.equal(sealed.compression.model, 'summary');
    assert.deepEqual(s.openConfig(sealed), config);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('hashToken：稳定 SHA-256，不同令牌不同哈希', () => {
  const root = tmpRoot();
  try {
    delete process.env.ALONGSIDE_SECRET;
    const s = createSecrets({ root });
    assert.match(s.hashToken('member-token'), /^[a-f0-9]{64}$/);
    assert.equal(s.hashToken('member-token'), s.hashToken('member-token'));
    assert.notEqual(s.hashToken('member-token'), s.hashToken('other-token'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('不同主密钥无法解密（返回空串而不是抛错）', () => {
  const root = tmpRoot();
  try {
    delete process.env.ALONGSIDE_SECRET;
    const sealed = createSecrets({ root }).seal('secret-value');
    process.env.ALONGSIDE_SECRET = 'a-different-master-key';
    const other = createSecrets({ root });
    assert.equal(other.open(sealed), '');
  } finally {
    delete process.env.ALONGSIDE_SECRET;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
