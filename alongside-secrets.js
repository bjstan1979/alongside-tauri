'use strict';
/* 运行数据里的凭据加密（1.5.1 审计项）。
   - model_configs.config 的 key/tavilyKey/anysearchKey/compression.key 以 AES-256-GCM 落库；
   - 成员访问令牌同时保存 SHA-256（鉴权用）与 AES-GCM 密文（owner 查看用）；
   - 主密钥在数据目录 .alongside-secret（0600），也可用 ALONGSIDE_SECRET 覆盖。
   丢失主密钥不会丢笔记/对话，但已保存的 API Key 与可查看的成员令牌无法恢复，需要重填/重置。 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PREFIX = 'enc:v1:';
const SECRET_FIELDS = new Set(['key', 'tavilyKey', 'anysearchKey']);
const IV_BYTES = 12, TAG_BYTES = 16;

function createSecrets({ root, log = () => {} }) {
  const file = path.join(String(root || '.'), '.alongside-secret');
  let cached = null;

  function loadKey() {
    if (cached) return cached;
    const env = String(process.env.ALONGSIDE_SECRET || '').trim();
    if (env) {
      let raw = null;
      try { const buf = Buffer.from(env, 'base64'); if (buf.length === 32) raw = buf; } catch {}
      cached = raw || crypto.createHash('sha256').update(env).digest();
      return cached;
    }
    try {
      const raw = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
      if (raw.length !== 32) throw new Error('密钥长度无效');
      cached = raw;
      try { fs.chmodSync(file, 0o600); } catch {}
      return cached;
    } catch (error) {
      if (error && error.code !== 'ENOENT' && !/密钥长度无效/.test(error.message)) throw error;
    }
    const raw = crypto.randomBytes(32);
    fs.mkdirSync(String(root || '.'), { recursive: true });
    try {
      fs.writeFileSync(file, raw.toString('base64') + '\n', { mode: 0o600, flag: 'wx' });
    } catch (error) {
      /* 并发启动：另一进程已写入，直接读回。 */
      if (error.code !== 'EEXIST') throw error;
      const existing = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
      if (existing.length !== 32) throw new Error('凭据密钥文件损坏');
      cached = existing;
      return cached;
    }
    try { fs.chmodSync(file, 0o600); } catch {}
    cached = raw;
    log('已生成凭据加密密钥 .alongside-secret（丢失后已保存的 API Key 需重填）');
    return cached;
  }

  function seal(value) {
    if (typeof value !== 'string' || !value || value.startsWith(PREFIX)) return value;
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', loadKey(), iv);
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }

  function open(value) {
    if (typeof value !== 'string' || !value.startsWith(PREFIX)) return value;
    try {
      const raw = Buffer.from(value.slice(PREFIX.length), 'base64');
      if (raw.length <= IV_BYTES + TAG_BYTES) return '';
      const decipher = crypto.createDecipheriv('aes-256-gcm', loadKey(), raw.subarray(0, IV_BYTES));
      decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      return Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
    } catch (error) {
      log('凭据解密失败（主密钥可能已变化）：' + (error?.message || error));
      return '';
    }
  }

  /* 只处理已知密钥字段；其余字段（模型名、数值项）保持可读，便于运维直接查库。 */
  function walk(value, transform) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_FIELDS.has(key) && typeof item === 'string') out[key] = transform(item);
      else if (key === 'compression' && item && typeof item === 'object' && !Array.isArray(item)) out[key] = walk(item, transform);
      else out[key] = item;
    }
    return out;
  }
  const sealConfig = config => walk(config, seal);
  const openConfig = config => walk(config, open);
  const hashToken = raw => crypto.createHash('sha256').update(String(raw)).digest('hex');

  return { file, seal, open, sealConfig, openConfig, hashToken, isSealed: value => typeof value === 'string' && value.startsWith(PREFIX) };
}

module.exports = { createSecrets, PREFIX, SECRET_FIELDS };
