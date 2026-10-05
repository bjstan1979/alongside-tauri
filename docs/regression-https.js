'use strict';
// Actual TLS sockets + isolated Chrome/SQLite + simulated Google, no live data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const tb = require('./_tb');
const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-https-'));
const token = 'isolated-https-token';
const baseEnv = { ...process.env, ALONGSIDE_HOST:'127.0.0.1', ALONGSIDE_TOKEN:token };
for(const name of ['ALONGSIDE_TLS_KEY', 'ALONGSIDE_TLS_CERT', 'ALONGSIDE_HTTPS_PORT', 'ALONGSIDE_HTTP_DISABLED', 'ALONGSIDE_ALLOWED_ORIGINS']) delete baseEnv[name];
const files = ['alongside-bookshelves.js', 'alongside-bridge.js',  'alongside-antigravity.js', 'alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js', 'alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js'];
function copyBridge(dir, assets = false){
  fs.mkdirSync(dir, { recursive:true });
  for(const file of [...files, ...(assets ? ['alongside-notes.html','alongside-host.js','alongside-host.css','alongside-pm.js','alongside-pm.css','alongside-md.js','bn-assets','vendor'] : [])])
    fs.cpSync(path.join(root, file), path.join(dir, file), { recursive:true });
}
const freePort = () => new Promise(resolve => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
});
async function until(fn){
  for(let i = 0; i < 150; i++) { if(await fn()) return; await new Promise(r => setTimeout(r, 100)); }
  throw new Error('Fixture did not become ready');
}
async function stop(child){
  if(child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  await exited;
}
function request(url, options = {}, body){
  return new Promise((resolve, reject) => {
    const req = https.request(url, { ...options, agent:false }, res => {
      const chunks = [];
      res.on('data', b => chunks.push(b));
      res.on('error', reject);
      res.on('end', () => resolve({status:res.statusCode, headers:res.headers, text:Buffer.concat(chunks).toString()}));
    });
    req.setTimeout(10000, () => req.destroy(new Error('HTTPS request timeout')));
    req.on('error', reject);
    req.end(body);
  });
}
(async () => {
  const dir = path.join(tmp, 'bridge');
  copyBridge(dir, true);
  fs.copyFileSync(path.join(__dirname, 'antigravity-fixture.cjs'), path.join(dir, 'fixture.cjs'));
  const certDir = path.join(dir, '.alongside-tls');
  const generator = path.join(root, 'scripts/create-local-tls.js');
  execFileSync(process.execPath, [generator, '--out', certDir, '192.168.0.70'], {stdio:'pipe'});
  const certPath = path.join(certDir, 'cert.pem'), keyPath = path.join(certDir, 'key.pem');
  const cert = fs.readFileSync(certPath), key = fs.readFileSync(keyPath);
  const x509 = new crypto.X509Certificate(cert);
  assert.equal(x509.checkIP('192.168.0.70'), '192.168.0.70');
  assert.equal(x509.checkIP('127.0.0.1'), '127.0.0.1');
  assert.equal(x509.checkHost('localhost'), 'localhost');
  assert.equal(x509.checkHost('wrong.example.test'), undefined);
  assert.equal(x509.ca, false);
  assert.equal(fs.statSync(certDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(keyPath).mode & 0o777, 0o600);
  assert.notEqual(spawnSync(process.execPath, [generator, '--out', certDir], {stdio:'pipe'}).status, 0);
  assert.deepEqual(fs.readFileSync(keyPath), key, 'generator must not rotate/overwrite existing keys');
  assert.notEqual(spawnSync(process.execPath, [generator, '--out', path.join(tmp,'invalid-name'), 'https://bad.test'], {stdio:'pipe'}).status, 0);
  assert.equal(fs.existsSync(path.join(tmp,'invalid-name')), false);
  console.log('PASS: certificate SANs, private permissions, and no-overwrite generation');

  const tlsEnv = {ALONGSIDE_TLS_KEY:keyPath, ALONGSIDE_TLS_CERT:certPath};
  const otherDir = path.join(tmp, 'other-cert');
  execFileSync(process.execPath, [generator, '--out', otherDir], {stdio:'pipe'});
  for(const [name, env] of [
    ['missing-cert', {ALONGSIDE_TLS_KEY:keyPath}],
    ['invalid-pem', {...tlsEnv, ALONGSIDE_TLS_CERT:path.join(dir,'alongside-core.js')}],
    ['mismatched-key', {...tlsEnv, ALONGSIDE_TLS_KEY:path.join(otherDir,'key.pem')}],
    ['invalid-port', {...tlsEnv, ALONGSIDE_HTTPS_PORT:'8443bad'}],
    ['port-collision', {...tlsEnv, ALONGSIDE_HTTPS_PORT:'8787'}],
    ['no-http-without-tls', {ALONGSIDE_HTTP_DISABLED:'1'}],
  ]){
    const broken = path.join(tmp, name);
    copyBridge(broken);
    const result = spawnSync(process.execPath, [path.join(broken,'alongside-bridge.js')], {env:{...baseEnv,...env}, encoding:'utf8', timeout:5000});
    assert.equal(result.status, 1, name + ': ' + result.stderr);
    assert.match(result.stderr, /HTTPS configuration error/);
    assert.equal(fs.existsSync(path.join(broken,'alongside.db')), false, 'invalid TLS must fail before touching DB');
  }
  console.log('PASS: incomplete/invalid TLS fails closed before database or HTTP listener');

  const port = await freePort();
  let tlsPort = await freePort();
  while(tlsPort === port) tlsPort = await freePort();
  const httpBase = 'http://127.0.0.1:' + port, base = 'https://127.0.0.1:' + tlsPort;
  const env = {...baseEnv,...tlsEnv,ALONGSIDE_HTTPS_PORT:String(tlsPort)};
  const start = overrides => {
    const child = spawn(process.execPath, ['--require',path.join(dir,'fixture.cjs'),path.join(dir,'alongside-bridge.js'),String(port)], {env:{...env,...overrides},stdio:['ignore','pipe','pipe']});
    const log = fs.createWriteStream(path.join(tmp, overrides ? 'tls-only.log' : 'bridge.log'));
    child.stdout.pipe(log); child.stderr.pipe(log); child.once('close', () => log.end());
    return child;
  };
  const secure = (pathname, options = {}, body) => request(base + pathname, {ca:cert,...options}, body);
  const auth = {'X-Alongside-Token':token, Origin:base};
  let child = start(), browser;
  try{
    await until(() => secure('/').then(r => r.status === 200).catch(() => false));
    await until(() => fetch(httpBase).then(r => r.ok).catch(() => false));
    await assert.rejects(request(base), /self-signed certificate/i);
    await assert.rejects(request(base, {ca:cert,servername:'wrong.example.test'}), /not in the cert|does not match|altname/i);
    assert.equal((await secure('/api/notes')).status, 401);
    assert.equal((await secure('/api/notes', {headers:auth})).status, 200);
    assert.equal((await secure('/api/notes', {headers:{...auth,Origin:'https://evil.test'}})).status, 403);
    assert.equal((await secure('/api/notes', {headers:{...auth,Origin:'http://127.0.0.1:'+tlsPort,'X-Forwarded-Proto':'http'}})).status, 403);
    const preflight = await secure('/api/notes', {method:'OPTIONS',headers:{Origin:base,'Access-Control-Request-Method':'POST'}});
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], base);
    for(const file of ['.alongside-tls/key.pem','.alongside-tls/cert.pem','.alongside-token','.alongside-antigravity.json','alongside.db','src/host/state.js'])
      assert.equal((await secure('/'+file)).status, 404, file);
    const asset = await secure('/alongside-host.js');
    assert.equal(asset.text, fs.readFileSync(path.join(root,'alongside-host.js'),'utf8'));
    assert.equal((await secure('/alongside-host.js',{headers:{'If-None-Match':asset.headers.etag}})).status, 304);
    console.log('PASS: trusted TLS, untrusted/wrong-host rejection, auth, HTTPS CORS and private-file isolation');

    browser = await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--host-resolver-rules=MAP alongside.test 127.0.0.1','--no-proxy-server']});
    // A non-loopback hostname is essential: localhost HTTP is a secure context
    // and hides regressions caused by calling crypto.randomUUID during boot.
    const lanContext = await browser.newContext();
    try{
      const lanPage = await lanContext.newPage(), lanErrors = [];
      lanPage.on('pageerror', e => lanErrors.push(e.message));
      await tb(lanPage, token);
      await lanPage.route('http://alongside.test:**/*', route => route.continue());
      await lanPage.addInitScript(() => localStorage.setItem('alongside.mode','quiet'));
      const lanBase = 'http://alongside.test:' + port;
      await lanPage.goto(lanBase, {waitUntil:'domcontentloaded'});
      assert.equal(await lanPage.evaluate(() => isSecureContext), false);
      assert.equal(await lanPage.evaluate(() => typeof crypto.randomUUID), 'undefined');
      await tb.waitSettled(lanPage);
      const firstId = await lanPage.evaluate(() => sessionStorage.getItem('alongside.task-window'));
      assert.match(firstId, /^[a-f0-9]{32}$/);
      await lanPage.evaluate(async () => {
        await setEditorHTML('<h1>LAN HTTP</h1><p>Insecure origin save and reload.</p>', 'HTTP fixture');
        await toolSaveNote(null, true);
      });
      await lanPage.waitForFunction(() => document.querySelector('#autosave').dataset.sync === 'synced');
      await lanPage.reload({waitUntil:'domcontentloaded'}); await tb.waitSettled(lanPage);
      assert.ok((await lanPage.locator('#pmHost').innerText()).includes('Insecure origin save and reload.'));
      assert.equal(await lanPage.evaluate(() => sessionStorage.getItem('alongside.task-window')), firstId);
      assert.deepEqual(lanErrors, []);
      console.log('PASS: real insecure HTTP origin boots, saves/reloads notes and keeps its task window identity');
    }finally{await lanContext.close();}
    // Only this disposable context accepts our test certificate. Node requests
    // above/below validate the actual certificate and SAN without bypassing TLS.
    const context = await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:1000}});
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await tb.hostHarness(page);
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    await page.addInitScript(() => localStorage.setItem('alongside.mode','quiet'));
    await page.goto(httpBase, {waitUntil:'commit'});
    await page.waitForFunction(()=>typeof saveModelConfig==='function');
    await page.evaluate(async t => {
      localStorage.setItem('alongside_bridge_token', t);
      await saveModelConfig({model:'http-only-model',key:'fixture-only'});
    }, token);
    await page.goto(base, {waitUntil:'commit'});
    await page.locator('#tokInput').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('alongside.cfg')), null);
    await page.locator('#tokInput').fill(token);
    await page.locator('#tokSave').click();
    await tb.waitSettled(page);
    assert.equal(await page.evaluate(() => location.protocol), 'https:');
    await page.evaluate(async () => {
      await setEditorHTML('<h1>HTTPS 隔离测试</h1><p>只写临时数据库。</p>', 'tls fixture');
      await toolSaveNote(null, true);
    });
    await page.waitForFunction(() => document.querySelector('#autosave').dataset.sync === 'synced');
    await page.reload({waitUntil:'commit'}); await tb.waitSettled(page);
    assert.ok((await page.locator('#pmHost').innerText()).includes('只写临时数据库'));
    const notes = JSON.parse((await secure('/api/notes',{headers:auth})).text);
    const httpNotes = await fetch(httpBase+'/api/notes',{headers:{'X-Alongside-Token':token}}).then(r => r.json());
    assert.deepEqual(httpNotes, notes);
    console.log('PASS: actual HTTPS token entry, independent browser origin, editor save/reload and shared HTTP database');

    await page.locator('#settingsBtn').click();
    await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});
    await page.locator('#cfgProvider').selectOption('antigravity');
    await page.locator('#agLogin').click();
    await page.waitForFunction(() => document.querySelector('#agAuthLink').hasAttribute('href'));
    const link = new URL(await page.locator('#agAuthLink').getAttribute('href'));
    assert.equal(link.searchParams.get('redirect_uri'),'http://localhost:51121/oauth-callback');
    await page.locator('#agCallback').fill('http://localhost:51121/oauth-callback?state='+link.searchParams.get('state')+'&code=fixture-code');
    await page.locator('#agComplete').click();
    await page.waitForFunction(() => document.querySelector('#agModel').options.length === 2);
    await page.locator('#agModel').selectOption('gemini-test');
    await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    // 同 regression-protection.js：保存后设置面板保持打开，需显式关闭以避免几何覆盖聊天输入区。
    await page.locator('#settingsBtn').click();
    await page.locator('#bInput').fill('通过 HTTPS 读取正文并回复');
    await page.locator('#bSend').click();
    await page.waitForFunction(() => !state.generating && document.querySelector('#bThread').textContent.includes('Gemini 工具续接成功'));
    await page.locator('#bInput').fill('stop-test'); await page.locator('#bSend').click();
    await page.waitForFunction(() => document.querySelector('#bThread').textContent.includes('等待停止测试'));
    await page.locator('#bSend').click();
    await until(() => fs.existsSync(path.join(dir,'fixture-aborted')));
    const result = await page.evaluate(async () => {
      const response = await apiFetch('/api/image', {method:'POST',body:JSON.stringify({prompt:'TLS image fixture'})});
      if(!response.ok) throw new Error('image request failed: ' + response.status);
      return (await response.json()).url;
    });
    assert.match(result, /^\/images\//);
    assert.equal((await secure(result)).status, 401);
    assert.equal((await secure(result,{headers:auth})).status, 200);
    const imageCookie=(await context.cookies()).find(c=>c.name==='alongside_image_s');
    assert.ok(imageCookie?.secure&&imageCookie.httpOnly&&imageCookie.sameSite==='Strict');
    assert.equal(await page.evaluate(url=>new Promise(resolve=>{const img=new Image();img.onload=()=>resolve(img.naturalWidth>0);img.onerror=()=>resolve(false);img.src=url;}),result),true);
    assert.deepEqual(errors, []);
    console.log('PASS: HTTPS OAuth manual callback, streaming tool continuation, stop propagation and image delivery (mock Google)');
    await context.close();
    await stop(child);
    child = start({ALONGSIDE_HTTP_DISABLED:'1'});
    await until(() => secure('/').then(r => r.status === 200).catch(() => false));
    await assert.rejects(fetch(httpBase));
    assert.equal((await secure('/api/notes',{headers:auth})).status, 200);
    console.log('PASS: optional HTTPS-only mode disables the HTTP listener');
    console.log('Evidence: ' + tmp);
  }finally{
    await browser?.close();
    await stop(child);
  }
})().catch(err => {console.error(err); console.error('Evidence: ' + tmp); process.exitCode = 1;});
