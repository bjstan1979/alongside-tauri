'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/integration/ 前的目录 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { verifyManifest, readSums, rejectCredentials, readManifest } = require('../../scripts/verify-search-runtime.cjs');
const { decodeRgbaPng } = require('../../scripts/verify-icon-alpha.cjs');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-script-audit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('search manifests validate hashes, missing files and portable path boundaries', t => {
  const dir = fixture(t); fs.writeFileSync(path.join(dir, 'ok'), 'payload');
  verifyManifest(dir, { ok: hash('payload').toUpperCase() }, ['ok']);
  for (const name of ['../outside', '/outside', 'C:/outside', 'x\\outside', './ok', 'x/../ok'])
    assert.throws(() => verifyManifest(dir, { [name]: hash('payload') }), /路径/);
  assert.throws(() => verifyManifest(dir, { missing: hash('payload') }), /missing/);
  assert.throws(() => verifyManifest(dir, { ok: 'bad' }), /哈希/);
  assert.throws(() => verifyManifest(dir, { ok: hash('wrong') }), /校验失败/);
  assert.throws(() => verifyManifest(dir, { ok: hash('payload') }, ['required']), /缺少/);
});
test('manifest symlink cannot escape its root', t => {
  const dir = fixture(t), outside = fixture(t);
  fs.writeFileSync(path.join(outside, 'secret'), 'secret');
  fs.symlinkSync(path.join(outside, 'secret'), path.join(dir, 'link'));
  assert.throws(() => verifyManifest(dir, { link: hash('secret') }), /路径越界/);
});
test('checksum lines reject malformed and duplicate records; JSON manifests reject arrays', t => {
  const dir = fixture(t), sums = path.join(dir, 'sums');
  fs.writeFileSync(sums, `# comment\n${hash('ok')}  filename with spaces\r\n`);
  assert.equal(readSums(sums)['filename with spaces'], hash('ok'));
  for (const text of ['invalid', '', `${hash('ok')}  a\n${hash('ok')}  a`]) {
    fs.writeFileSync(sums, text); assert.throws(() => readSums(sums));
  }
  fs.writeFileSync(sums, '[]'); assert.throws(() => readManifest(sums), /格式/);
});
test('credential scan covers nested .env variants but permits public templates', t => {
  const dir = fixture(t), nested = path.join(dir, 'nested'); fs.mkdirSync(nested);
  fs.writeFileSync(path.join(nested, '.env.example'), 'KEY='); rejectCredentials(dir);
  fs.writeFileSync(path.join(nested, '.env.local'), 'KEY=private');
  assert.throws(() => rejectCredentials(dir), /禁止打包本地凭据/);
});
test('AnySearch recovery keeps punctuation, escapes and nested arrays intact', () => {
  const { repairJson } = require('../../search-tools/anysearch/scripts/anysearch_cli.js');
  const items = repairJson('[{query:"a,b {c}",params:{url:"https://a/b:c",tags:["x,y","z"]}}]');
  assert.equal(items.length, 1); assert.equal(items[0].query, 'a,b {c}');
  assert.equal(items[0].params.url, 'https://a/b:c');
  assert.deepEqual(items[0].params.tags, ['x,y', 'z']);
});

test('AnySearch honors environment precedence and total deadline over trickling HTTP', async t => {
  const vm = require('node:vm'), http = require('node:http');
  const source = fs.readFileSync(path.join(HERE, '../search-tools/anysearch/scripts/anysearch_cli.js'), 'utf8');
  const dir = fixture(t); fs.writeFileSync(path.join(dir, '.env'), 'ANYSEARCH_API_KEY=local\n');
  const server = http.createServer((req, res) => {
    res.writeHead(200); res.write('{');
    const interval = setInterval(() => res.write(' '), 10);
    res.on('close', () => clearInterval(interval));
  });
  const mockPort = await require('../_harness').freePort();
  await new Promise(resolve => server.listen(mockPort, '127.0.0.1', resolve));
  t.after(() => server.close());
  const environment = { ANYSEARCH_API_KEY: 'caller', ANYSEARCH_API_BASE_URL: `http://127.0.0.1:${server.address().port}` };
  const sandbox = { require, module: { exports: {} }, __dirname: dir, process: { env: environment, stdout: {} }, Buffer, URL, console, setTimeout, clearTimeout };
  // Shorten only the production deadline constant; keep real Node HTTP sockets.
  vm.runInNewContext(source.replace(", 30000);", ", 100);"), sandbox);
  assert.equal(environment.ANYSEARCH_API_KEY, 'caller');
  const started = Date.now();
  await assert.rejects(sandbox.module.exports.restRequest('GET', '/', 'key'), /Timeout/);
  assert.ok(Date.now() - started < 2000);
});

test('test report rejects invalid deadlines and settles errors/timeouts', async () => {
  const { timeoutMs, runSegment, segmentsOf } = require('../../scripts/test-report.cjs');
  for(const value of ['-1', '0', 'NaN', 'Infinity', '999999999']) assert.throws(() => timeoutMs(value), /positive/);
  assert.equal(timeoutMs('1.5'), 1500);
  assert.deepEqual(segmentsOf('echo "a && b" && echo c'), ['echo "a && b"', 'echo c']);
  const failed = await runSegment('ignored', { shell: '/nonexistent/alongside-shell', timeout: 1000 });
  assert.equal(failed.code, 1);
  const ok = await runSegment(`"${process.execPath}" -e "console.log('ok')"`, { timeout: 2000 });
  assert.equal(ok.code, 0); assert.match(ok.out, /ok/);
  const hung = await runSegment(`"${process.execPath}" -e "setInterval(()=>{},1000)"`, { timeout: 100 });
  assert.equal(hung.timedOut, true); assert.ok(hung.ms < 3000);
});

test('favicon parser accepts reversed attributes, embedded markup and base64', () => {
  const { faviconSvg } = require('../../scripts/icon-utils.cjs');
  const svg = '<svg width="48"><rect /></svg>';
  assert.equal(faviconSvg(`<link href='data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}' rel='shortcut icon'>`), svg);
  assert.equal(faviconSvg('<link href="data:image/svg+xml,<svg width=\'48\'><rect /></svg>" rel="icon">'), "<svg width='48'><rect /></svg>");
});

test('icon renderer scales intrinsic SVG size using the real browser', async () => {
  const { renderSvg } = require('../../scripts/icon-utils.cjs');
  const browser = await require('../_harness').launchBrowser();
  try {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48"><rect width="48" height="48" fill="red" fill-opacity="0.5"/></svg>';
    for(const size of [16, 128]) {
      const image = decodeRgbaPng(await renderSvg(browser, svg, size), 'scaled');
      assert.equal(image.width, size); assert.equal(image.height, size);
      assert.equal(image.pixels[(size * size - 1) * 4 + 3], 128);
      // Remove the CSS scaling mechanism: an intrinsic 48px image does not
      // fill a 128px viewport. This control demonstrates why explicit sizing matters.
    }
    const page = await browser.newPage({ viewport: { width: 128, height: 128 } });
    try {
      await page.setContent('<body style="margin:0"><img src="data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') + '"></body>');
      await page.locator('img').evaluate(img => img.decode());
      const control = decodeRgbaPng(await page.screenshot({ omitBackground: true }), 'control');
      assert.equal(control.pixels[(128 * 128 - 1) * 4 + 3], 0);
    } finally { await page.close(); }
  } finally { await browser.close(); }
});

test('PDF build clears stale assets and preserves old output on missing or unknown sources', t => {
  const { build, WASM } = require('../../scripts/build-pdf.cjs');
  const dir = fixture(t), pkg = path.join(dir, 'node_modules/pdfjs-dist');
  for(const folder of ['build', 'wasm', 'cmaps', 'standard_fonts', 'iccs']) {
    fs.mkdirSync(path.join(pkg, folder), { recursive: true });
    fs.writeFileSync(path.join(pkg, folder, 'placeholder'), 'x');
  }
  fs.rmSync(path.join(pkg, 'wasm/placeholder'));
  for(const file of WASM) fs.writeFileSync(path.join(pkg, 'wasm', file), 'x');
  for(const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) fs.writeFileSync(path.join(pkg, 'build', file), 'x');
  fs.writeFileSync(path.join(pkg, 'LICENSE'), 'license');
  const out = path.join(dir, 'vendor/pdfjs'); fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'stale'), 'stale');
  build(dir); assert.equal(fs.existsSync(path.join(out, 'stale')), false);
  const rename = fs.renameSync;
  try {
    fs.renameSync = (from, to) => {
      if(to === out) throw Error('injected publication and restoration failure');
      return rename(from, to);
    };
    assert.throws(() => build(dir), /injected/);
  } finally { fs.renameSync = rename; }
  const preserved = fs.readdirSync(path.dirname(out)).find(f => f.endsWith('-old'));
  assert.ok(preserved, 'failed restoration must preserve the last good output');
  fs.renameSync(path.join(path.dirname(out), preserved), out);
  fs.writeFileSync(path.join(pkg, 'wasm/unknown.wasm'), 'unknown');
  assert.throws(() => build(dir), /Unknown/);
  assert.equal(fs.readFileSync(path.join(out, 'LICENSE'), 'utf8'), 'license');
  fs.rmSync(path.join(pkg, 'wasm/unknown.wasm')); fs.rmSync(path.join(pkg, 'LICENSE'));
  assert.throws(() => build(dir), /ENOENT/);
  assert.equal(fs.readFileSync(path.join(out, 'LICENSE'), 'utf8'), 'license');
});

test('PNG checker rejects corrupted CRC and declared truncated chunk', () => {
  const png = fs.readFileSync(path.join(HERE, '../electron/tray.png'));
  assert.equal(decodeRgbaPng(png, 'tray').width, 32);
  const corrupt = Buffer.from(png); corrupt[20] ^= 1;
  assert.throws(() => decodeRgbaPng(corrupt, 'corrupt'), /CRC/);
  const truncated = Buffer.from(png); truncated.writeUInt32BE(0xffffffff, 8);
  assert.throws(() => decodeRgbaPng(truncated, 'truncated'), /截断/);
});
test('license collector renders legacy declarations and fails without overwriting notices', t => {
  const dir = fixture(t);
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(path.join(HERE, '../scripts/collect-third-party-licenses.cjs'), path.join(dir, 'scripts/collect-third-party-licenses.cjs'));
  fs.cpSync(path.join(HERE, '../docs/licenses'), path.join(dir, 'docs/licenses'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'vendor'));
  fs.copyFileSync(path.join(HERE, '../vendor/README.md'), path.join(dir, 'vendor/README.md'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { legacy: '1' } }));
  const electron = path.join(dir, 'node_modules/electron'); fs.mkdirSync(electron, { recursive: true });
  fs.writeFileSync(path.join(electron, 'package.json'), JSON.stringify({ version: '1', license: 'MIT' }));
  fs.writeFileSync(path.join(electron, 'LICENSE'), 'Electron license');
  const dep = path.join(dir, 'node_modules/legacy'); fs.mkdirSync(dep, { recursive: true });
  fs.writeFileSync(path.join(dep, 'package.json'), JSON.stringify({ version: '1', licenses: [{ type: 'MIT' }, { type: 'BSD-2-Clause' }] }));
  fs.writeFileSync(path.join(dep, 'LICENSE'), 'Test license');
  fs.writeFileSync(path.join(dep, 'package.json'), JSON.stringify({ version: '1', licenses: [{ type: 'MIT' }, { type: 'BSD-2-Clause' }], dependencies: { child: '1' } }));
  const child = path.join(dir, 'node_modules/child'); fs.mkdirSync(child, { recursive: true });
  fs.writeFileSync(path.join(child, 'package.json'), JSON.stringify({ name: 'child', version: '1', license: 'MIT' }));
  fs.writeFileSync(path.join(child, 'LICENSE'), 'Child license');
  const run = () => spawnSync(process.execPath, [path.join(dir, 'scripts/collect-third-party-licenses.cjs')], { encoding: 'utf8' });
  assert.equal(run().status, 0);
  const notices = path.join(dir, 'THIRD-PARTY-NOTICES.md'), before = fs.readFileSync(notices, 'utf8');
  assert.match(before, /Child license/);
  assert.match(before, /MIT OR BSD-2-Clause/); assert.doesNotMatch(before, /\[object Object\]/);
  fs.rmSync(path.join(dep, 'LICENSE'));
  const failed = run(); assert.notEqual(failed.status, 0); assert.match(failed.stderr, /legacy/);
  assert.equal(fs.readFileSync(notices, 'utf8'), before);
  fs.writeFileSync(path.join(dep, 'LICENSE'), 'Test license');
  fs.rmSync(path.join(dir, 'docs/licenses/vendor-mermaid.txt'));
  assert.notEqual(run().status, 0); assert.equal(fs.readFileSync(notices, 'utf8'), before);
});

test('TLS CLI accepts --out after names and produces a real valid certificate', t => {
  const dir = fixture(t), out = path.join(dir, 'tls');
  const cli = path.join(HERE, '../scripts/create-local-tls.js');
  const result = spawnSync(process.execPath, [cli, 'example.test', '--out', out], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const cert = new crypto.X509Certificate(fs.readFileSync(path.join(out, 'cert.pem')));
  assert.equal(cert.checkHost('example.test'), 'example.test');
  assert.equal(cert.checkHost('localhost'), 'localhost');
  assert.equal(cert.checkIP('127.0.0.1'), '127.0.0.1');
  assert.equal(cert.checkPrivateKey(crypto.createPrivateKey(fs.readFileSync(path.join(out, 'key.pem')))), true);
  const missing = path.join(dir, 'missing');
  const failure = spawnSync(process.execPath, [cli, '--out', missing], { encoding: 'utf8', env: { ...process.env, PATH: '' } });
  assert.notEqual(failure.status, 0); assert.match(failure.stderr, /OpenSSL was not found/);
  assert.deepEqual(fs.readdirSync(missing), []);
  const unknown = spawnSync(process.execPath, [cli, '--invalid'], { encoding: 'utf8' });
  assert.notEqual(unknown.status, 0); assert.match(unknown.stderr, /Unknown option/);
});

test('package verifier skips without 7-Zip when no artifacts exist and rejects missing sums', t => {
  const dir = fixture(t); fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(path.join(HERE, '../scripts/verify-package.cjs'), path.join(dir, 'scripts/verify-package.cjs'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '1' }));
  const run = () => spawnSync(process.execPath, [path.join(dir, 'scripts/verify-package.cjs')], { encoding: 'utf8', env: { ...process.env, PATH: '' } });
  const absent = run(); assert.equal(absent.status, 0); assert.match(absent.stdout, /SKIP/);
  fs.mkdirSync(path.join(dir, 'desktop-dist'));
  fs.writeFileSync(path.join(dir, 'desktop-dist/alongside 1.exe'), 'not an archive');
  const missing = run(); assert.notEqual(missing.status, 0); assert.match(missing.stderr, /SHA256SUMS.txt 缺失/);
});

test('release manifest excludes symlinks and unpacked directories', t => {
  const dir = fixture(t), outside = fixture(t);
  fs.writeFileSync(path.join(dir, 'release.exe'), 'release');
  fs.writeFileSync(path.join(outside, 'secret'), 'secret');
  fs.symlinkSync(path.join(outside, 'secret'), path.join(dir, 'linked.exe'));
  fs.mkdirSync(path.join(dir, 'win-unpacked'));
  fs.writeFileSync(path.join(dir, 'win-unpacked', 'work'), 'work');
  const result = spawnSync(process.execPath, [path.join(HERE, '../scripts/release-manifest.cjs'), dir], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const sums = fs.readFileSync(path.join(dir, 'SHA256SUMS.txt'), 'utf8');
  assert.match(sums, /release\.exe/); assert.doesNotMatch(sums, /linked|win-unpacked/);
});
