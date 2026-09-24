'use strict';
// 桌面版（Electron）数据目录分离回归：ALONGSIDE_DATA_DIR 指向独立数据目录时，
// 数据库/令牌/图片/备份配置全部落在数据目录，程序目录保持只读；
// 未设置环境变量时保持旧行为（数据与代码同目录）。纯 Node，无浏览器依赖。
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), net = require('node:net');
const { spawn } = require('node:child_process'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');

/* 服务端运行时清单：全部根级 alongside-* 代码/产物 + 静态资源目录（与回归套件的复制清单同源，按目录现状自取）。 */
function copyServerFiles(dst){
  fs.mkdirSync(dst, { recursive: true });
  for(const f of fs.readdirSync(root)){
    if(/^alongside-[A-Za-z0-9-]+\.(js|css)$/.test(f) || f === 'alongside-notes.html')
      fs.copyFileSync(path.join(root, f), path.join(dst, f));
  }
  fs.cpSync(path.join(root, 'vendor'), path.join(dst, 'vendor'), { recursive: true });
  fs.cpSync(path.join(root, 'bn-assets'), path.join(dst, 'bn-assets'), { recursive: true });
}
const freePort = () => new Promise(resolve => {
  const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});

/* 启动桥接并等待就绪；返回 {port, token, stop()}。env 追加项由调用方给。 */
async function startBridge(codeDir, extraEnv){
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(codeDir, 'alongside-bridge.js'), String(port)], {
    env: { ...process.env, ALONGSIDE_HOST: '127.0.0.1', ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe']
  });
  const log = []; child.stdout.on('data', d => log.push(d)); child.stderr.on('data', d => log.push(d));
  let token = '';
  for(let i = 0; i < 100; i++){
    token = (fs.existsSync(path.join(codeDir, '.alongside-token')) ? fs.readFileSync(path.join(codeDir, '.alongside-token'), 'utf8') : '') ||
            (extraEnv.ALONGSIDE_DATA_DIR && fs.existsSync(path.join(extraEnv.ALONGSIDE_DATA_DIR, '.alongside-token')) ? fs.readFileSync(path.join(extraEnv.ALONGSIDE_DATA_DIR, '.alongside-token'), 'utf8') : '');
    token = token.trim();
    if(token && await fetch('http://127.0.0.1:' + port + '/api/session', { headers: { 'X-Alongside-Token': token } }).then(r => r.status === 200).catch(() => false)) break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(token, 'bridge failed to become ready; log:\n' + log.join(''));
  return { port, token, log, stop: () => { try{ child.kill(); }catch(e){} } };
}
const get = async (port, url, token) => {
  const r = await fetch('http://127.0.0.1:' + port + url, { headers: token ? { 'X-Alongside-Token': token } : {} });
  return { status: r.status, type: r.headers.get('content-type') || '', body: r.status < 500 ? await r.text() : '' };
};

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-desktop-'));
  const code = path.join(tmp, 'code'), data = path.join(tmp, 'data');
  copyServerFiles(code);

  /* 1) 旧行为不回归：不设 ALONGSIDE_DATA_DIR 时，数据库/令牌仍落程序目录。 */
  {
    const b = await startBridge(code, {});
    try{
      assert.ok(fs.existsSync(path.join(code, 'alongside.db')), 'legacy mode: db must stay next to the bridge');
      assert.ok(fs.existsSync(path.join(code, '.alongside-token')), 'legacy mode: token must stay next to the bridge');
      assert.equal((await get(b.port, '/alongside-notes.html')).status, 200);
      assert.equal((await get(b.port, '/api/notes', b.token)).status, 200);
    } finally { b.stop(); await new Promise(r => setTimeout(r, 300)); }
    fs.rmSync(path.join(code, 'alongside.db'), { force: true });
    fs.rmSync(path.join(code, 'alongside.db-wal'), { force: true }); fs.rmSync(path.join(code, 'alongside.db-shm'), { force: true });
    fs.rmSync(path.join(code, '.alongside-token'), { force: true });
    console.log('PASS: unset ALONGSIDE_DATA_DIR keeps legacy same-directory behavior');
  }

  /* 2) 分离模式：数据全部落 ALONGSIDE_DATA_DIR，程序目录保持无数据文件。 */
  {
    const nested = path.join(data, 'nested', 'deep');
    const b = await startBridge(code, { ALONGSIDE_DATA_DIR: nested });
    try{
      assert.ok(fs.existsSync(path.join(nested, 'alongside.db')), 'split mode: db must be created in the data dir');
      assert.ok(fs.existsSync(path.join(nested, '.alongside-token')), 'split mode: token must be created in the data dir');
      assert.ok(!fs.existsSync(path.join(code, 'alongside.db')) && !fs.existsSync(path.join(code, '.alongside-token')), 'split mode: program dir must stay free of data files');
      assert.equal((await get(b.port, '/alongside-notes.html')).status, 200, 'static files still served from the program dir');
      const img = await fetch('http://127.0.0.1:' + b.port + '/api/upload_image', { method: 'POST', headers: { 'X-Alongside-Token': b.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }) });
      assert.equal(img.status, 200, 'image upload should succeed');
      const { url } = await img.json();
      assert.ok(url, 'upload_image should return the image url');
      const name = String(url).split('/').pop();
      assert.ok(fs.existsSync(path.join(nested, 'images', name)), 'uploaded image must be stored under the data dir');
      assert.equal((await get(b.port, '/images/' + name, b.token)).status, 200, 'uploaded image must be served back');
    } finally { b.stop(); await new Promise(r => setTimeout(r, 300)); }
    console.log('PASS: ALONGSIDE_DATA_DIR routes db/token/images to the data dir, program dir stays clean');
  }

  /* 3) 保护模块：workerFile 覆盖生效（数据目录里没有代码也能拉起备份 worker）；缺省路径保持旧值。 */
  {
    const captured = [];
    const fakeFork = file => { captured.push(file); return { on(){}, send(){}, kill(){}, pid: 12345 }; };
    const { installProtection } = require(path.join(code, 'alongside-protection.js'));
    const noop = () => {};
    const fakeDb = { exec: () => {}, prepare: () => ({ get: () => null, all: () => [], run: () => {} }) };
    const enableBackup = dir => fs.writeFileSync(path.join(dir, '.alongside-backup.json'), JSON.stringify({ enabled: true }));
    enableBackup(data);
    installProtection({ db: fakeDb, route: noop, readBody: noop, json: noop, root: data, workerFile: path.join(code, 'alongside-backup-data.js'), forkWorker: fakeFork, startupMs: 0 });
    await new Promise(r => setTimeout(r, 50));
    assert.equal(captured.at(-1), path.join(code, 'alongside-backup-data.js'), 'worker must be forked from the program dir via workerFile');
    enableBackup(code);
    installProtection({ db: fakeDb, route: noop, readBody: noop, json: noop, root: code, forkWorker: fakeFork, startupMs: 0 });
    await new Promise(r => setTimeout(r, 50));
    assert.equal(captured.at(-1), path.join(code, 'alongside-backup-data.js'), 'default worker path stays root/alongside-backup-data.js');
    console.log('PASS: protection backup worker resolves from the program dir while state lives in the data dir');
  }

  /* 4) server-runner（Electron 实际调用的启动器）：拉起服务、就绪握手、令牌读取、优雅停止 + tvly 探测。 */
  {
    const { startServer, detectTvly } = require(path.join(root, 'electron', 'server-runner.js'));
    const stubEnv = { ALONGSIDE_TVLY_BIN: '/explicit/tvly' };
    assert.equal(detectTvly(stubEnv).ALONGSIDE_TVLY_BIN, '/explicit/tvly', 'explicit env must never be overridden');
    assert.equal(detectTvly({}).ALONGSIDE_TVLY_BIN, undefined, 'no tvly on PATH-less Linux must stay unset');
    const fakeHome = path.join(tmp, 'fake-home');
    fs.mkdirSync(path.join(fakeHome, '.local', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.local', 'bin', 'tvly.exe'), '');
    const detected = detectTvly({}, fakeHome);
    assert.ok(detected.ALONGSIDE_TVLY_BIN && detected.ALONGSIDE_TVLY_BIN.endsWith(path.join('.local', 'bin', 'tvly.exe')), 'tvly.exe in home .local/bin must be detected');
    const runnerData = path.join(tmp, 'runner-data');
    const s = await startServer({ serverDir: code, dataDir: runnerData, port: 0, readyTimeoutMs: 15000 });
    try{
      const ready = await s.ready;
      assert.ok(ready.port > 0 && /^[0-9a-f]{32}$/.test(ready.token), 'runner must report port and token from the data dir');
      assert.equal((await get(ready.port, '/api/notes', ready.token)).status, 200, 'runner-started bridge must authenticate with the data-dir token');
      assert.equal((await get(ready.port, '/alongside-notes.html')).status, 200);
      assert.ok(fs.existsSync(path.join(runnerData, 'alongside.db')), 'runner must place the db in its data dir');
    } finally { s.stop(); await new Promise(r => setTimeout(r, 300)); }
    console.log('PASS: electron server-runner boots the bridge, reports token, and stops cleanly');
  }

  fs.writeFileSync(path.join(tmp, 'results.json'), JSON.stringify({ suite: 'desktop-data-split', all: 'pass' }, null, 2));
  console.log('PASS: desktop data split; evidence: ' + tmp);
  process.exit(0);
})().catch(e => { console.error('FAIL:', e && e.message || e); process.exit(1); });
