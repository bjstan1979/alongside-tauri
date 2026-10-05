"use strict";
// Isolated Chrome + bridge + database. No production note writes or model calls.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), net = require("node:net");
const assert = require("node:assert/strict");
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";
const sample = `mindmap
  root((红楼梦的那些事))
    人物与相遇
      宝黛初见
      木石前盟
    大观园日常
      海棠诗社
      刘姥姥进园
    阅读与追问
      从一次相遇理解人物关系的变化与故事的发展
      留给下次讨论`;
(async () => {
  const root = path.resolve(__dirname, "..");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-diagrams-"));
  for (const f of ["alongside-antigravity.js", 'alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js',"alongside-voice.js",
'alongside-skill-worker.js',"alongside-core.js",'alongside-pages.js','alongside-page-links.js','alongside-links-store.js', "alongside-bookshelves.js", "alongside-bridge.js",  "alongside-notes.html","alongside-host.js","alongside-host.css", "alongside-pm.js", "alongside-pm.css", "alongside-md.js", "bn-assets", "vendor"])
    fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive: true });
  const port = await new Promise(resolve => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const token = "isolated-diagram-test";
  const child = spawn(process.execPath, [path.join(tmp, "alongside-bridge.js"), String(port)], { env: { ...process.env, ALONGSIDE_HOST: "127.0.0.1", ALONGSIDE_TOKEN: token }, stdio: "ignore" });
  let browser;
  const base = "http://127.0.0.1:" + port;
  try {
    for (let i = 0; i < 80; i++) {
      if (await fetch(base + "/alongside-notes.html").then(r => r.ok).catch(() => false)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1050 }, colorScheme: "light" });
    page.setDefaultTimeout(15000);
    // Local-only test: vendor render and system Chinese fallback must suffice.
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await require("./_tb")(page, token);
    await page.addInitScript(() => { localStorage.setItem("alongside.mode", "quiet"); localStorage.setItem("alongside.theme", "paper"); });
    await page.goto(base + "/alongside-notes.html", { waitUntil: "commit" });
    await require("./_tb").waitSettled(page);
    await page.evaluate(async code => {
      await setEditorHTML('<h1>红楼梦的那些事</h1><p>把散落的阅读印象，慢慢连成自己的理解。</p>');
      const ed = __alongsideBN._editor;
      ed.insertBlocks([{ id: 'map-test', type: 'diagram', content: code }], ed.document.at(-1), 'after');
    }, sample);
    const map = page.locator('.bn-diagram-block[data-block-id="map-test"]');
    const waitMap = async (tone = "light", tree = false) => {
      await map.locator(`svg[data-alongside-mindmap="${tone}"] .node${tree ? '.am-root' : '.section-root'}`).waitFor();
    };
    const source = () => page.evaluate(() => __alongsideBN.getBlock('map-test').content.map(c => c.text || '').join(''));
    await waitMap('light', true);
    assert.equal(await page.evaluate(() => __alongsideBN.getBlock('map-test').props.layout), 'tree');
    await map.getByRole('button', { name: '放射', exact: true }).click();
    await waitMap();
    assert.match(await page.evaluate(() => noteToMarkdown()), /alongside-diagram-layout: radial/);
    assert.match(await page.evaluate(() => workspaceHTML()), /data-layout="radial"/);
    assert.equal(await map.locator('svg g.node').count(), 10);
    const paints = await map.locator('svg g.node').evaluateAll(nodes => nodes.map(n => ({ depth: n.dataset.mapDepth, branch: n.dataset.mapBranch, fill: n.querySelector(':scope > path, :scope > circle, :scope > rect').style.fill })));
    assert.equal(paints[0].depth, '0');
    assert.equal(paints[0].fill, 'rgb(52, 75, 67)');
    assert.notEqual(paints[1].fill, paints[2].fill);
    assert.equal(paints[1].branch, paints[2].branch);
    assert.equal(await source(), sample);
    await map.screenshot({ path: path.join(tmp, 'radial-light.png') });
    console.log('PASS: offline radial rendering, dark centre, branch lineage and depth hierarchy');

    await map.getByRole('button', { name: '树形', exact: true }).click();
    await waitMap('light', true);
    assert.equal(await map.locator('svg g.node').count(), 10);
    assert.equal(await map.locator('svg path[marker-end]').count(), 0);
    assert.equal(await source(), sample);
    const wrapped = await map.locator('svg foreignObject').evaluateAll(els => els.some(e => Number(e.getAttribute('height')) > 30 && e.textContent.includes('从一次相遇')));
    assert.equal(wrapped, true, 'long Chinese node wraps before layout');
    await map.screenshot({ path: path.join(tmp, 'tree-light.png') });
    console.log('PASS: tree layout, no arrows, long Chinese wrapping, source unchanged');

    await page.evaluate(() => document.body.dataset.theme = 'night');
    await waitMap('dark', true);
    await map.screenshot({ path: path.join(tmp, 'tree-night.png') });
    await map.locator('svg').click({ position: { x: 20, y: 20 } });
    assert.equal(await page.locator('#lightbox svg').getAttribute('data-alongside-mindmap'), 'dark');
    assert.equal(await page.locator('#lightbox svg').evaluate(s => getComputedStyle(s).backgroundColor), 'rgb(37, 35, 30)');
    await page.locator('#lightbox').click({ position: { x: 2, y: 2 } });
    const exported = await page.evaluate(() => buildPrettyExportHTML().html);
    const exportPage = await browser.newPage();
    await exportPage.setContent(exported);
    assert.equal(await exportPage.locator('svg[data-alongside-mindmap="dark"]').count(), 1);
    assert.equal(await exportPage.locator('svg .am-root > rect').evaluate(s => getComputedStyle(s).fill), 'rgb(59, 81, 71)');
    await exportPage.close();
    await map.getByRole('button', { name: '放射', exact: true }).click();
    await waitMap('dark');
    await map.screenshot({ path: path.join(tmp, 'radial-night.png') });
    const positions = await map.locator('svg g.node').evaluateAll(ns => ns.map(n => n.getAttribute('transform')));
    assert.equal(await source(), sample);
    console.log('PASS: live night switch, both layouts, lightbox and standalone HTML preserve theme');

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => document.body.dataset.theme = 'paper');
    await waitMap('light');
    assert.deepEqual(await map.locator('svg g.node').evaluateAll(ns => ns.map(n => n.getAttribute('transform'))), positions, 'theme changes must not shuffle the radial layout');
    await page.evaluate(() => delete document.body.dataset.theme);
    await waitMap('dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await waitMap('light');
    console.log('PASS: explicit theme overrides OS; auto responds to OS changes');

    await map.getByRole('button', { name: '分栏', exact: true }).click();
    assert.equal(await map.locator('.bn-diagram-source').isVisible(), true);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await map.locator('.bn-diagram-body').evaluate(e => getComputedStyle(e).flexDirection), 'column');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await map.screenshot({ path: path.join(tmp, 'mobile-split.png') });
    await map.getByRole('button', { name: '源码', exact: true }).click();
    const codeInput = map.locator('.bn-diagram-source');
    await codeInput.click();
    // Place a deterministic native editor cursor; Ctrl+End is a document-level
    // shortcut, not a reliable way to choose the end of this source block.
    await page.evaluate(() => { __alongsideBN._editor.setTextCursorPosition('map-test', 'end'); __alongsideBN._editor.focus(); });
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('    新的阅读线索');
    assert.equal(await source(), sample + '\n    新的阅读线索', 'source editing appends a new node without flattening indentation');
    await map.getByRole('button', { name: '预览', exact: true }).click();
    await waitMap();
    assert.ok((await source()).includes('\n    新的阅读线索'));
    await page.evaluate(async () => { const html = workspaceHTML(); await setEditorHTML(html); });
    await page.locator('.bn-diagram-preview svg[data-alongside-mindmap]').waitFor();
    assert.ok(await page.locator('.bn-diagram-preview svg').textContent().then(s => s.includes('新的阅读线索')));
    const saved = await page.evaluate(() => toolSaveNote(null, true));
    assert.ok(!saved.includes('失败'), saved);
    await page.reload({ waitUntil: 'commit' });
    await require('./_tb').waitSettled(page);
    await page.locator('.bn-diagram-preview svg[data-alongside-mindmap]').waitFor();
    assert.equal(await page.evaluate(() => __alongsideBN.getDocument().find(b => b.type === 'diagram').content.map(c => c.text || '').join('')), sample + '\n    新的阅读线索');
    assert.equal(await page.evaluate(() => __alongsideBN.getDocument().find(b => b.type === 'diagram').props.layout), 'radial');
    console.log('PASS: mobile split, real source Enter/edit, HTML roundtrip and save/reload preserve source');

    // Concurrent normal diagram and map must not share mutable Mermaid config.
    await page.evaluate(() => {
      const ed = __alongsideBN._editor;
      ed.insertBlocks([
        { id: 'normal-test', type: 'diagram', content: 'flowchart LR\n A[开始] --> B[结束]' },
        { id: 'bad-test', type: 'diagram', content: 'mindmap\n第一个根\n第二个根' },
        { id: 'good-test', type: 'diagram', content: 'mindmap\n root((继续绘制))\n   正常分支' },
      ], ed.document.at(-1), 'after');
    });
    const normal = page.locator('[data-block-id="normal-test"]');
    await normal.locator('svg path[marker-end]').waitFor({ state: 'attached' });
    assert.equal(await normal.locator('svg[data-alongside-mindmap]').count(), 0);
    const bad = page.locator('[data-block-id="bad-test"]');
    await bad.getByRole('alert').waitFor();
    assert.equal(await bad.locator('svg').count(), 0);
    await page.locator('[data-block-id="good-test"] svg[data-alongside-mindmap]').waitFor();
    await page.evaluate(() => __alongsideBN.updateBlock('bad-test', { content: 'mindmap\n root((已修正))\n   恢复' }));
    await bad.locator('svg[data-alongside-mindmap]').waitFor();
    await page.evaluate(() => __alongsideBN.updateBlock('bad-test', { content: 'mindmap\n第一个根\n再次出错' }));
    await bad.getByRole('alert').waitFor();
    assert.equal(await bad.locator('svg').count(), 0, 'never show stale successful SVG for broken source');
    await page.evaluate(() => __alongsideBN.updateBlock('bad-test', { content: 'mindmap\n root((原生样式))\n   child:::custom', props: { layout: 'tree' } }));
    await bad.locator('svg .section-root').waitFor();
    assert.ok((await bad.getByRole('status').innerText()).includes('放射预览'));
    assert.deepEqual(errors, []);
    console.log('PASS: normal arrows unaffected, queue survives errors, stale SVG cleared, unsupported tree is explicit');
    console.log('Screenshots: ' + tmp);
  } finally {
    if (browser) await browser.close();
    child.kill('SIGTERM');
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
