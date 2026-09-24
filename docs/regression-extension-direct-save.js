'use strict';
/* 扩展直存资料库：shared.js 纯函数单测 + manifest/popup 结构校验 + 真实端到端
   （隔离 bridge：GET /api/session → POST /api/notes/get → POST /api/references/upload，
   完全复刻 popup.js 的请求序列与 payload 构造）。 */
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), net = require('node:net');
const { spawn } = require('node:child_process'), assert = require('node:assert/strict');
const { blocksToMarkdown, utf8Base64 } = require('../browser-companion/shared.js');
const root = path.resolve(__dirname, '..');

async function main(){
  /* 1) 纯函数 */
  {
    const blocks = [
      { type: 'h1', text: '标题一' },
      { type: 'p', text: '段落。' },
      { type: 'li', text: '列表项' },
      { type: 'blockquote', text: '引用' },
      { type: 'script', text: '应被过滤' },
      { type: 'p', text: '   ' },
      { type: 'pre', text: 'code()' },
    ];
    assert.equal(blocksToMarkdown(blocks), '# 标题一\n\n段落。\n\n- 列表项\n\n> 引用\n\ncode()');
    assert.equal(blocksToMarkdown(null), '');
    assert.equal(blocksToMarkdown([{ type: 'p', text: 'x'.repeat(13000) }]).length, 12000 + 0);
    const md = '中文内容 红楼梦 曹雪芹\n\n第二段';
    assert.equal(Buffer.from(utf8Base64(md), 'base64').toString('utf8'), md, 'utf8Base64 必须与 Buffer 口径一致');
  }
  console.log('PASS: shared.js markdown 前缀/过滤/截断与 UTF-8 base64 与服务端口径一致');

  /* 2) 扩展文件结构 */
  {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'browser-companion', 'manifest.json'), 'utf8'));
    assert.equal(manifest.version, '1.2.0');
    assert.ok(!manifest.content_scripts, '旧页面注入链路应已移除');
    assert.ok(manifest.action?.default_popup === 'popup.html', '必须有工具栏 popup');
    for(const icon of Object.values({ ...manifest.icons, ...manifest.action.default_icon }))
      assert.ok(fs.existsSync(path.join(root, 'browser-companion', icon)), '图标缺失: ' + icon);
    for(const f of ['popup.js', 'background.js', 'shared.js'])
      new Function(fs.readFileSync(path.join(root, 'browser-companion', f), 'utf8')); /* 语法检查 */
    const bg = fs.readFileSync(path.join(root, 'browser-companion', 'background.js'), 'utf8');
    assert.ok(bg.includes("sender.id === chrome.runtime.id"), 'background 必须放行扩展自身 popup');
  }
  console.log('PASS: manifest 1.2.0 带 popup/图标，旧页面注入链路已移除，脚本语法与 popup 放行齐备');

  /* 3) 端到端：隔离 bridge + popup 三连 */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-extsave-'));
  for(const f of fs.readdirSync(root))
    if(/^alongside-[A-Za-z0-9-]+\.(js|css)$/.test(f) || f === 'alongside-notes.html')
      fs.copyFileSync(path.join(root, f), path.join(tmp, f));
  fs.cpSync(path.join(root, 'vendor'), path.join(tmp, 'vendor'), { recursive: true });
  fs.cpSync(path.join(root, 'bn-assets'), path.join(tmp, 'bn-assets'), { recursive: true });
  const port = await new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const child = spawn(process.execPath, [path.join(tmp, 'alongside-bridge.js'), String(port)],
    { env: { ...process.env, ALONGSIDE_HOST: '127.0.0.1', ALONGSIDE_TOKEN: 'extsave-fixture' }, stdio: ['ignore', 'ignore', 'pipe'] });
  try{
    const base = 'http://127.0.0.1:' + port;
    for(let i = 0; i < 100; i++){ if(await fetch(base + '/api/session').then(r => r.status === 401).catch(() => false)) break; await new Promise(r => setTimeout(r, 100)); }
    const api = async(p, body, extraHeaders) => {
      const r = await fetch(base + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'X-Alongside-Token': 'extsave-fixture', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(extraHeaders || {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, data: await r.json().catch(() => ({})) };
    };
    /* 建笔记并设为当前（popup 依赖 state 表的 cur_note_uid，由页面保存流程写入；此处直接模拟） */
    await api('/api/notes', { title: '扩展直存测试', content_md: '# 扩展直存测试', session: 'extsave-s1' });
    const listed = await api('/api/notes', { });  /* 列表 POST？用 GET */
    const list = await fetch(base + '/api/notes', { headers: { 'X-Alongside-Token': 'extsave-fixture' } }).then(r => r.json());
    const uid = list.notes?.[0]?.note_uid || list.notes?.[0]?.uid;
    assert.ok(uid, '应有笔记');
    await api('/api/session', { action: 'set', session: 'extsave-s1', note_uid: uid }); /* 页面每次保存都会同步当前笔记状态 */

    /* popup.js 的完整请求序列（真实扩展请求带 chrome-extension:// Origin，须被放行） */
    const EXT_ORIGIN = { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' };
    const evil = await fetch(base + '/api/session', { headers: { 'X-Alongside-Token': 'extsave-fixture', Origin: 'https://evil.example' } });
    assert.equal(evil.status, 403, '陌生网页 origin 必须仍被拒绝（CSRF 防线不回归）');
    const sess = await api('/api/session', undefined, EXT_ORIGIN);
    assert.equal(sess.status, 200); assert.equal(sess.data.note_uid, uid);
    const got = await api('/api/notes/get', { note_uid: uid }, EXT_ORIGIN);
    assert.equal(got.status, 200); assert.ok(got.data.note?.title);
    const page = { title: '曹雪芹的家世与生平', url: 'https://example.com/a?x=1#frag',
      blocks: [ { type: 'h2', text: '曹雪芹的家世' }, { type: 'p', text: '中国古典名著《红楼梦》作者。' } ], truncated: false };
    const title = page.title.slice(0, 240);
    const markdown = blocksToMarkdown(page.blocks);
    const up = await api('/api/references/upload', {
      note_uid: uid, name: title, kind: 'webpage', mime: 'text/markdown',
      data: utf8Base64(markdown), document: { title, chapters: [{ title, blocks: page.blocks }] },
      source_url: page.url,
    }, EXT_ORIGIN);
    assert.equal(up.status, 200, JSON.stringify(up.data));
    const refs = await api('/api/references?note_uid=' + encodeURIComponent(uid));
    const saved = refs.data.references?.find(r => r.kind === 'webpage');
    assert.ok(saved && saved.title === title, '网页快照应出现在资料库');
    assert.equal(saved.source_url, 'https://example.com/a?x=1'); /* bridge 会去掉 hash */
  } finally { child.kill(); }
  console.log('PASS: 端到端——popup 三连（session/notes/get/upload）把网页快照存进资料库');

  /* 4) 页面自动感知：外部入库后窗口聚焦，角标/提示/列表自动更新（无需重开面板） */
  const { chromium } = require('playwright');
  const tb = require('./_tb');
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-extsave-ui-'));
  for(const f of fs.readdirSync(root))
    if(/^alongside-[A-Za-z0-9-]+\.(js|css)$/.test(f) || f === 'alongside-notes.html')
      fs.copyFileSync(path.join(root, f), path.join(tmp2, f));
  fs.cpSync(path.join(root, 'vendor'), path.join(tmp2, 'vendor'), { recursive: true });
  fs.cpSync(path.join(root, 'bn-assets'), path.join(tmp2, 'bn-assets'), { recursive: true });
  const port2 = await new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const child2 = spawn(process.execPath, [path.join(tmp2, 'alongside-bridge.js'), String(port2)],
    { env: { ...process.env, ALONGSIDE_HOST: '127.0.0.1', ALONGSIDE_TOKEN: 'extsave-fixture' }, stdio: ['ignore', 'ignore', 'pipe'] });
  let browser;
  try{
    for(let i = 0; i < 100; i++){ if(await fetch('http://127.0.0.1:' + port2).then(r => r.ok).catch(() => false)) break; await new Promise(r => setTimeout(r, 100)); }
    browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    await tb(page, 'extsave-fixture');
    await page.addInitScript(() => localStorage.setItem('alongside.mode', 'quiet'));
    await page.goto('http://127.0.0.1:' + port2 + '/', { waitUntil: 'domcontentloaded' });
    await tb.waitSettled(page);
    await page.evaluate(() => setEditorHTML('<h1>自动感知</h1><p>外部入库对账</p>'));
    await page.evaluate(() => toolSaveNote(null, true));
    await page.evaluate(() => window.dispatchEvent(new Event('focus'))); /* 首次聚焦建立基线 */
    await page.waitForTimeout(1500);
    const uid2 = await page.evaluate(() => state.noteUid);
    const blocks2 = [ { type: 'h1', text: '智谱丨BigModel 平台' }, { type: 'p', text: '自动感知验证。' } ];
    const up2 = await fetch('http://127.0.0.1:' + port2 + '/api/references/upload', { method: 'POST',
      headers: { 'X-Alongside-Token': 'extsave-fixture', 'Content-Type': 'application/json', Origin: 'chrome-extension://diag' },
      body: JSON.stringify({ note_uid: uid2, name: '智谱丨BigModel 平台', kind: 'webpage', mime: 'text/markdown',
        data: utf8Base64(blocksToMarkdown(blocks2)), document: { title: '智谱丨BigModel 平台', chapters: [{ title: '智谱丨BigModel 平台', blocks: blocks2 }] }, source_url: 'https://bigmodel.cn/' }) });
    assert.equal(up2.status, 200);
    await page.waitForTimeout(8600); /* 对账节流 8 秒 */
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('#referenceCount')?.textContent === '1', null, { timeout: 10000 });
    assert.ok(await page.evaluate(() => document.body.textContent.includes('资料库收到')), '应有「资料库收到」提示');
    await page.locator('#referencesBtn').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#materialsListView button')].some(b => b.textContent.includes('BigModel')), null, { timeout: 8000 });
    console.log('PASS: 外部入库自动感知——聚焦后角标/提示/列表自动更新');
  } finally { try{ browser && await browser.close(); }catch(e){} child2.kill(); }
  process.exit(0);
}
main().catch(e => { console.error('FAIL:', e && e.message || e); process.exit(1); });
