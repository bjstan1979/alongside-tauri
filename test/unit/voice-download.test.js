'use strict';
/* TASK-30（H6+H9+M8）：语音模型下载 startDownload 的缺陷修复验证。
   1) H6：写流必须有 error 监听 —— 写入失败（磁盘满/EACCES 等）要转成 dl.error 并复位 dl.active，进程不崩；
   2) H9：无进展/总超时必须能中止；失败必须清 .part；可选 SHA-256 校验（env 提供期望值才启用）；
   3) M8：下载端点仅设备所有者可用。
   测试经本机 HTTP 服务喂假模型流，env 调小看门狗（与 bridge-body-limits.test.js 同思路）。
   成功用例真实走完 500MiB 流（本机回环，秒级），保证成功路径（写完→改名→dl.done）未被改坏。 */
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-dl-test-'));
process.env.ALONGSIDE_VOICE_MODEL_DIR = TMP;
process.env.ALONGSIDE_VOICE_DL_TIMEOUT_MS = '120000';   // 总超时调大，成功用例不受影响
process.env.ALONGSIDE_VOICE_DL_STALL_MS = '3000';       // 无进展看门狗调小到 3 秒可测
delete process.env.ALONGSIDE_VOICE_MODEL_FILE;
delete process.env.ALONGSIDE_VOICE_MODEL_SHA256;

const { installVoice, modelPathFor } = require('../../alongside-voice.js');

const routes = {};
installVoice({
  route: (m, p, h) => { routes[m + ' ' + p] = h; },
  readBody: async () => ({}),
  json: (res, code, body) => { res.statusCode = code; res.body = body; },
  root: TMP,
});

test('voice model download 修复（TASK-30：H6+H9+M8）', async (t) => {
  let serve = () => {};
  const server = require('node:http').createServer((req, res) => serve(req, res));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  process.env.ALONGSIDE_VOICE_MODEL_URL = 'http://127.0.0.1:' + server.address().port + '/model.gguf';

  const modelPath = modelPathFor(TMP), partPath = modelPath + '.part';
  const modelFile = path.basename(modelPath);
  assert.equal(modelFile, 'qwen3-asr-0.6b-q8_0.gguf', '测试假定默认模型文件名');
  const DOWNLOAD = routes['POST /api/voice/model/download'];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const status = () => {
    const res = {};
    routes['GET /api/voice/status']({ res, USER: 'owner', u: new URL('http://x/api/voice/status') });
    return res.body.download;
  };
  const waitIdle = async () => {
    for (let i = 0; i < 300; i++) { const s = status(); if (!s.active) return s; await sleep(100); }
    throw new Error('下载 30 秒内未结束（dl.active 卡死？）');
  };
  const trigger = () => { const res = {}; DOWNLOAD({ res, USER: 'owner' }); return res; };
  const fakeBody = n => Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(n - 4)]);
  t.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

  await t.test('M8：非 owner 调下载端点被 403 拒绝且不启动下载', () => {
    const res = {}; DOWNLOAD({ res, USER: 'someone-else' });
    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /设备所有者/);
    assert.equal(status().active, false, '403 时不得启动下载');
  });

  await t.test('H9：SHA-256 不匹配 → 报错、清 .part、可重试', async () => {
    const body = fakeBody(1024);
    serve = (req, res) => { res.writeHead(200, { 'content-length': body.length }); res.end(body); };
    process.env.ALONGSIDE_VOICE_MODEL_SHA256 = 'a'.repeat(64);
    try {
      const res = trigger();
      assert.equal(res.statusCode, 202);
      const s = await waitIdle();
      assert.match(s.error, /SHA-256/);
      assert.ok(!fs.existsSync(partPath), '失败后 .part 必须被清理');
      assert.equal(s.active, false, '失败后 dl.active 必须复位');
    } finally { delete process.env.ALONGSIDE_VOICE_MODEL_SHA256; }
  });

  await t.test('H9：SHA-256 通过但体积不足 → 报「不完整」', async () => {
    const body = fakeBody(1024);
    serve = (req, res) => { res.writeHead(200, { 'content-length': body.length }); res.end(body); };
    process.env.ALONGSIDE_VOICE_MODEL_SHA256 = crypto.createHash('sha256').update(body).digest('hex');
    try {
      trigger();
      const s = await waitIdle();
      assert.match(s.error, /不完整/);
      assert.ok(!fs.existsSync(partPath));
    } finally { delete process.env.ALONGSIDE_VOICE_MODEL_SHA256; }
  });

  await t.test('H6：写入流失败（目录不可写）→ 报错复位、进程不崩、清 .part', async () => {
    if (process.getuid && process.getuid() === 0) { t.skip('root 下 chmod 无法模拟写失败'); return; }
    serve = (req, res) => { const body = fakeBody(1024); res.writeHead(200, { 'content-length': body.length }); res.end(body); };
    fs.chmodSync(TMP, 0o500);   // 目录只读 → createWriteStream 异步 emit EACCES
    try {
      trigger();
      const s = await waitIdle();
      assert.match(s.error, /EACCES/, '写流 error 必须被捕获并进入 dl.error，而不是进程崩溃或悬挂');
      assert.ok(!fs.existsSync(partPath));
      assert.equal(s.active, false);
    } finally { fs.chmodSync(TMP, 0o700); }
  });

  await t.test('H9：源停止吐数据 → 无进展看门狗中止、清 .part', async () => {
    serve = (req, res) => { res.writeHead(200, { 'content-length': 10 * 1024 * 1024 }); res.write(Buffer.alloc(64 * 1024)); };
    trigger();
    const s = await waitIdle();
    assert.match(s.error, /停滞/, '必须在无进展超时后被中止（否则 dl.active 永真）');
    assert.ok(!fs.existsSync(partPath));
    assert.equal(s.active, false);
  });

  await t.test('H9：连接中途断开 → 清 .part、报错复位', async () => {
    serve = (req, res) => {
      res.writeHead(200, { 'content-length': 10 * 1024 * 1024 });
      res.write(Buffer.alloc(64 * 1024));
      setTimeout(() => res.destroy(), 100);
    };
    trigger();
    const s = await waitIdle();
    assert.ok(s.error, '中途断开必须报错而不是静默挂起');
    assert.ok(!fs.existsSync(partPath));
    assert.equal(s.active, false);
  });

  await t.test('成功路径：500MiB 流走完 → 改名落地、dl.done、无 .part', async () => {
    const TOTAL = 500 * 1024 * 1024;   // 恰好 MODEL_MIN_BYTES（下限是 >=）
    const zeros = Buffer.alloc(1024 * 1024);
    serve = (req, res) => {
      res.writeHead(200, { 'content-length': String(TOTAL) });
      res.write(Buffer.from('GGUF'));
      let sent = 4;
      const pump = () => {
        while (sent < TOTAL) {
          const n = Math.min(zeros.length, TOTAL - sent);
          sent += n;
          if (!res.write(n === zeros.length ? zeros : zeros.subarray(0, n))) { res.once('drain', pump); return; }
        }
        res.end();
      };
      pump();
    };
    const res = trigger();
    assert.equal(res.statusCode, 202);
    const s = await waitIdle();
    assert.equal(s.error, null);
    assert.equal(s.done, true);
    assert.equal(s.received, TOTAL);
    assert.equal(s.total, TOTAL);
    assert.ok(fs.existsSync(modelPath), '下载完成后模型文件必须就位');
    assert.equal(fs.statSync(modelPath).size, TOTAL);
    assert.ok(!fs.existsSync(partPath), '成功后 .part 必须已被改名消费');
    fs.rmSync(modelPath, { force: true });   // 清场，避免影响其他用例
  });
});
