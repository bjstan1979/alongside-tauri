'use strict';
// Exercise the shipped IIFE without the opt-in legacy test bindings.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-host-modules-'));
for (const file of ['alongside-antigravity.js', 'alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js', 'alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js','alongside-bookshelves.js', 'alongside-bridge.js',
  'alongside-notes.html', 'alongside-host.js', 'alongside-host.css', 'alongside-md.js',
  'alongside-pm.js', 'alongside-pm.css', 'bn-assets', 'vendor']) {
  fs.cpSync(path.join(root, file), path.join(tmp, file), { recursive: true });
}
const check = label => console.log('PASS: ' + label);
async function until(fn) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for fixture');
}
(async () => {
  const port = await new Promise(resolve => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
  const base = 'http://127.0.0.1:' + port;
  const token = 'host-modules-isolated-fixture';
  const child = spawn(process.execPath, [path.join(tmp, 'alongside-bridge.js'), String(port)], {
    cwd: tmp, env: { ...process.env, ALONGSIDE_HOST: '127.0.0.1', ALONGSIDE_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = fs.createWriteStream(path.join(tmp, 'bridge.log'));
  child.stdout.pipe(log); child.stderr.pipe(log);
  let browser;
  try {
    await until(() => fetch(base).then(r => r.ok).catch(() => false));
    for (const [file, type] of [['alongside-host.js', /javascript/], ['alongside-host.css', /css/]]) {
      const response = await fetch(base + '/' + file);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), type);
      assert.equal(await response.text(), fs.readFileSync(path.join(root, file), 'utf8'));
      const cached = await fetch(base + '/' + file, { headers: { 'If-None-Match': response.headers.get('etag') } });
      assert.equal(cached.status, 304);
    }
    for (const file of ['src/host/state.js', 'src/entry-host.js', '.alongside-token', '.alongside-antigravity.json', 'alongside.db']) {
      assert.equal((await fetch(base + '/' + file)).status, 404);
    }
    check('shipped host assets are served and cacheable; source and credentials stay private');
    browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    await page.addInitScript(t => {
      localStorage.setItem('alongside_bridge_token', t);
      localStorage.setItem('alongside.mode', 'quiet');
      if (!localStorage.getItem('alongside.current_note.v2')) {
        localStorage.setItem('alongside.current_note.v2', JSON.stringify({ schema: 2,
          noteUid: 'n-20260922-120000-abcd1234', session: 's-host-modules',
          html: '<h1>拆分之后，写作依旧</h1><p>正文与并肩对话保持各自的位置。</p>' }));
      }
    }, token);
    const ready = async () => {
      await page.waitForFunction(() => window.__alongsideBN?.ready() && document.querySelector('#noteName').textContent === '拆分之后，写作依旧');
      await page.waitForFunction(() => !document.querySelector('#tokModal'));
    };
    await page.goto(base, { waitUntil: 'domcontentloaded' }); await ready();
    assert.deepEqual(await page.evaluate(() => [typeof state, typeof apiFetch, typeof toolSaveNote, typeof window.__ALONGSIDE_TEST_HOOK__]),
      ['undefined', 'undefined', 'undefined', 'undefined']);
    check('normal startup needs no host globals or regression hook');
    await page.locator('#settingsBtn').click();
    await page.locator('[data-settings-view="model"]').click();await page.locator('#cfgProvider').waitFor({state:'visible'});
    await page.locator('#cfgThinking').selectOption('high');
    await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    assert.equal((await fetch(base+'/api/model-config',{headers:{'X-Alongside-Token':token}}).then(r=>r.json())).config.reasoning_effort,'high');
    assert.equal(await page.evaluate(()=>localStorage.getItem('alongside.cfg')),null);
    await page.locator('.page').click({position:{x:10,y:10}});
    await page.locator('.document-actions summary').click();
    await page.locator('#pmHost').click({position:{x:40,y:160}});
    assert.equal(await page.locator('.document-actions').evaluate(e => e.open), false);
    await page.locator('#bInput').fill('拆分后仍然可以聊天');
    await page.locator('#bSend').click();
    await page.waitForFunction(() => document.querySelector('#bThread').textContent.includes('还没有接入真实模型'));
    check('settings, outside-click dismissal, and chat retain live cross-module wiring');
    // Use only the existing editor contract, not a host implementation detail.
    await page.evaluate(() => {
      const editor = window.__alongsideBN._editor;
      editor.updateBlock(editor.document[1], { content: '模块拆分后保存的正文。' });
    });
    await page.waitForFunction(() => document.querySelector('#autosave').dataset.sync === 'synced');
    const rows = await fetch(base + '/api/notes', { headers: { 'X-Alongside-Token': token } }).then(r => r.json());
    assert.ok(rows.notes.some(n => n.title === '拆分之后，写作依旧'));
    await page.reload({ waitUntil: 'domcontentloaded' }); await ready();
    assert.ok(await page.locator('#pmHost').textContent().then(t => t.includes('模块拆分后保存的正文')));
    check('editor edits save through host services and survive a cold reload');
    for (const [name, width, height, theme] of [['desktop', 1440, 960, 'paper'], ['night', 1440, 960, 'night'], ['mobile', 390, 844, 'paper']]) {
      await page.setViewportSize({ width, height });
      // A fresh mobile launch uses its own clamped initial bubble placement.
      await page.reload({ waitUntil: 'domcontentloaded' }); await ready();
      await page.locator('#settingsBtn').click();
      await page.locator('[data-settings-view="theme"]').click();
      await page.locator('#themeGrid [data-theme-set="' + theme + '"]').click();
      await page.locator('#bInput').click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name + ' horizontal overflow');
      await page.screenshot({ path: path.join(tmp, name + '.png'), fullPage: true });
    }
    assert.deepEqual(errors, []);
    await context.close();
    const offline = await browser.newContext();
    const filePage = await offline.newPage();
    await filePage.route(/^https?:/, route => route.abort());
    filePage.on('pageerror', e => errors.push(e.message));
    await filePage.goto('file://' + path.join(tmp, 'alongside-notes.html'), { waitUntil: 'domcontentloaded' });
    await filePage.waitForFunction(() => window.__alongsideBN?.ready());
    assert.equal(await filePage.evaluate(() => typeof state), 'undefined');
    assert.deepEqual(errors, []);
    await offline.close();
    check('file:// startup works offline with the same shipped script and styles');
    console.log('Evidence: ' + tmp);
  } finally {
    await browser?.close();
    child.kill('SIGTERM');
    if (child.exitCode === null) await new Promise(resolve => child.once('exit', resolve));
    log.end();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
