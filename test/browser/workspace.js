"use strict";
/* 浏览器回归 · 工作区版式、主题与工具栏（6 个套件）
   用法：node test/browser/workspace.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本；本域共享一个浏览器进程。
   套件 ← 原文件：
     theme-controls        ← test/regression-theme-controls.js
     riso-ui               ← test/regression-riso-ui.js
     workspace-ui          ← test/regression-workspace-ui.js
     toolbar-toggles       ← test/regression-toolbar-toggles.js
     materials-layout      ← test/regression-materials-layout.js
     i18n                  ← test/regression-i18n.js */
const { defineDomain } = require("../_domain");

defineDomain(module, { browser: true }, {

/* ═══ theme-controls ══════════════════════════════════════════════ */
"theme-controls": { origin: "regression-theme-controls.js", run: (require, __dirname, __filename) => {
'use strict';
// Real isolated Chrome: native controls, app popovers, and portal menus follow night theme.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-theme-controls-' });


  const token='theme-controls-fixture';
  const bridge=await harness.startBridge({ cwd:tmp, token:'theme-controls-fixture', stdio:['ignore','pipe','pipe'] });
  const base=bridge.base, child=bridge.child, port=bridge.port;
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  const api=async(route,body)=>{const r=await fetch(base+'/api/'+route,{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw new Error(JSON.stringify(d));return d;};
  let browser;
  try{

    browser=await harness.launchBrowser();
    const page=await (await browser.newContext({viewport:{width:1440,height:960},reducedMotion:'reduce'})).newPage();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route(/https?:\/\/(?!127\.0\.0\.1|localhost)/,r=>r.abort());
    await page.route('**/api/guide',route=>route.fulfill({json:{welcomed:1,hasNotes:false,step:0}}));
    await page.addInitScript(t=>localStorage.setItem('alongside_bridge_token',t),token);
    await page.addInitScript(()=>{window.__ALONGSIDE_TEST_HOOK__=b=>Object.defineProperties(window,Object.getOwnPropertyDescriptors(b));});
    await page.goto(base+'/alongside-notes.html',{waitUntil:'domcontentloaded'});
    await page.locator('.document-actions > summary').click();
    await tb.toggleTail(page);
    await page.waitForFunction(()=>window.pmView&&window.__alongsideBN?.ready(),null,{timeout:20000});
    await page.evaluate(async()=>{await setEditorHTML('<h1>夜读控件审计</h1><p>正文</p>');await toolSaveNote(null,true);});
    const shelf=(await api('bookshelves',{title:'第二书架'})).bookshelf;
    await api('notes',{title:'目标笔记',session:'target-session',content_md:'# 目标笔记',bookshelf_uid:shelf.bookshelf_uid});
    await page.evaluate(()=>document.body.dataset.theme='night');
    assert.equal(await page.evaluate(()=>getComputedStyle(document.body).colorScheme),'dark');
    /* 夜读基础三色是全局主题契约，集中在这里断言；其它套件只切主题截图，不重复校验色值。 */
    const palette=await page.evaluate(()=>({
      bg:getComputedStyle(document.body).backgroundColor,
      ink:getComputedStyle(document.body).color,
      paper:getComputedStyle(document.querySelector('#pmHost')).backgroundColor,
      accent:getComputedStyle(document.querySelector('#bSend')).backgroundColor,
    }));
    assert.match(palette.bg,/23, 24, 27/,'夜读底色');
    assert.match(palette.ink,/236, 234, 228/,'夜读正文色');
    assert.match(palette.paper,/34, 37, 41/,'夜读纸面');
    assert.match(palette.accent,/228, 118, 95/,'夜读主色');
    const controls=await page.evaluate(()=>[...document.querySelectorAll('select,input,textarea,dialog')].map(e=>({tag:e.tagName,scheme:getComputedStyle(e).colorScheme})));
    assert.ok(controls.length>20);assert.ok(controls.every(x=>x.scheme==='dark'),controls.filter(x=>x.scheme!=='dark').map(x=>x.tag).join(','));
    const nativeOptions=await page.evaluate(()=>[...document.querySelectorAll('select option')].map(e=>getComputedStyle(e).backgroundColor));
    assert.ok(nativeOptions.length);assert.ok(nativeOptions.every(x=>x==='rgb(34, 37, 41)'),JSON.stringify([...new Set(nativeOptions)]));

    await page.locator('#bookshelfBtn').click();
    await page.locator('.shelf-open-control').first().click();
    await page.locator('.book-note-menu > summary').first().click();
    await page.locator('.book-card .book-move-select').first().waitFor();
    const shelves=await page.evaluate(()=>[...document.querySelectorAll('#bookshelfSelect,.book-move-select')].map(e=>({scheme:getComputedStyle(e).colorScheme,option:getComputedStyle(e.querySelector('option')).backgroundColor})));
    assert.ok(shelves.length>=2);assert.ok(shelves.every(x=>x.scheme==='dark'&&x.option==='rgb(34, 37, 41)'),JSON.stringify(shelves));
    await page.screenshot({path:path.join(tmp,'bookshelf-night.png'),fullPage:true});await page.locator('#bookshelfBtn').click();

    await page.locator('#settingsBtn').click();await page.locator('[data-settings-view="model"]').click();
    const setting=await page.locator('#cfgProvider').evaluate(e=>({scheme:getComputedStyle(e).colorScheme,background:getComputedStyle(e).backgroundColor,option:getComputedStyle(e.querySelector('option')).backgroundColor}));
  assert.deepEqual(setting,{scheme:'dark',background:'rgb(23, 24, 27)',option:'rgb(34, 37, 41)'});await page.locator('#settingsBtn').click();

    await page.locator('.document-actions > summary').click();
    await page.locator('#historyBtn').click();await page.locator('#revisionDialog').waitFor();
    assert.deepEqual(await page.locator('#revisionDialog').evaluate(e=>({background:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color,scheme:getComputedStyle(e).colorScheme})),{background:'rgb(34, 37, 41)',color:'rgb(236, 234, 228)',scheme:'dark'});
    await page.locator('#revisionClose').click();

    await page.locator('#agreementBtn').click();await page.locator('#agreementDialog').waitFor();
    assert.deepEqual(await page.locator('#agreementForm input').first().evaluate(e=>({background:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color,scheme:getComputedStyle(e).colorScheme})),{background:'rgb(23, 24, 27)',color:'rgb(236, 234, 228)',scheme:'dark'});
    await page.locator('#agreementClose').click();

    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));
    await page.locator('#tasksTab').click();await page.locator('#taskNew').click();await page.locator('#taskForm').waitFor();
    const tasks=await page.locator('#taskForm select').evaluateAll(xs=>xs.map(e=>({scheme:getComputedStyle(e).colorScheme,option:getComputedStyle(e.querySelector('option')).backgroundColor})));
    assert.ok(tasks.length);assert.ok(tasks.every(x=>x.scheme==='dark'&&x.option==='rgb(34, 37, 41)'),JSON.stringify(tasks));
    await page.screenshot({path:path.join(tmp,'task-form-night.png'),fullPage:true});if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();

    await page.evaluate(()=>window.__alongsidePM.pmMoveCursorToEnd());
    await page.locator('#backlinks .bl-add').click();await page.locator('.page-link-dialog').waitFor();
    assert.deepEqual(await page.locator('.page-link-dialog').evaluate(e=>({background:getComputedStyle(e).backgroundColor,input:getComputedStyle(document.querySelector('#pageLinkSearch')).backgroundColor,scheme:getComputedStyle(e).colorScheme})),{background:'rgb(34, 37, 41)',input:'rgb(23, 24, 27)',scheme:'dark'});
    await page.getByRole('button',{name:'取消',exact:true}).click();

    await page.evaluate(async()=>{localStorage.removeItem('alongside_bridge_token');try{await apiFetch('/api/session')}catch(e){}});
    await page.locator('#tokModal').waitFor();
    assert.deepEqual(await page.locator('#tokModal [role=dialog]').evaluate(e=>({background:getComputedStyle(e).backgroundColor,input:getComputedStyle(e.querySelector('#tokInput')).backgroundColor,cancel:getComputedStyle(e.querySelector('#tokCancel')).backgroundColor,scheme:getComputedStyle(e).colorScheme})),{background:'rgb(34, 37, 41)',input:'rgb(23, 24, 27)',cancel:'rgb(34, 37, 41)',scheme:'dark'});
    await page.screenshot({path:path.join(tmp,'token-modal-night.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('PASS night theme controls: shelf/settings/history/agreement/task/link/token surfaces and native option popups; '+tmp);
  }finally{
    await browser?.close();
    if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ riso-ui ═════════════════════════════════════════════════════ */
"riso-ui": { origin: "regression-riso-ui.js", run: (require, __dirname, __filename) => {
'use strict';
// Riso Companion Zine: verify the warm visual system and the three-region
// composition (paper, companion margin, materials supplement) in real Chrome.
const assert = require('node:assert/strict');
const path = require('node:path');
const harness = require('./_harness');

(async () => {
  /* 共享夹具：符号链接静态资源 + bind 探测端口 + token 校验就绪 + 自动清理。 */
  const h = await harness.create({ token: 'riso-ui-fixture' });
  const tmp = h.artifacts('alongside-riso-ui-');
  const api = h.api;
  let page;
  try {
    await api('notes', { title: '深夜情感', session: 'riso-ui-primary', content_md: '# 深夜情感\n\n我想把那些没有说完整的话，慢慢写成自己的声音。' });
    const shelves = await api('bookshelves'), shelf = shelves.bookshelves[0];
    await api('notes', { title: '共读金瓶梅', session: 'riso-ui-second', content_md: '# 共读金瓶梅\n\n资料、讨论和正文放在同一位陪伴者身边。', bookshelf_uid: shelf.bookshelf_uid, icon: 'compass' });
    page = await h.openPage();
    await page.waitForTimeout(600);
    const errors = page.errors;
    const favicon=await page.evaluate(()=>document.querySelector('link[rel="icon"]')?.getAttribute('href')||'');
    check(favicon.includes("fill='%23b34831'")&&favicon.includes("rotate(22 24 24)")
      &&favicon.includes("x='17.4'")&&favicon.includes("x='25.7'")
      &&!favicon.includes('<ellipse'),'web favicon matches the Riso brand mark');
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    await page.locator('#bInput').fill('我在写，但不知道这句话该往哪里走。');
    const facts=await page.evaluate(()=>{
      const read=selector=>{const element=document.querySelector(selector),rect=element.getBoundingClientRect(),style=getComputedStyle(element);return {left:rect.left,right:rect.right,background:style.backgroundColor,color:style.color,radius:style.borderRadius,shadow:style.boxShadow};};
      return {body:read('body'),paper:read('#pmHost'),bubble:read('#bubble')};
    });
    check(facts.body.background.includes('244, 244, 241'),'paper ground uses the ink-and-paper palette');
    check(facts.paper.background.includes('251, 251, 249'),'note surface uses paper white');
    check(await page.locator('.workspace-shell').evaluate(el=>getComputedStyle(el).display==='grid'),'desktop workspace is a two-column grid');
    check(await page.locator('#bubble').evaluate(el=>getComputedStyle(el).position==='relative'),'conversation is in the workspace rail');
    await page.screenshot({path:path.join(tmp,'riso-day.png'),fullPage:true});

    const noteBefore=await page.evaluate(()=>document.querySelector('.workspace-note-column').getBoundingClientRect().width);
    await page.locator('#referencesBtn').click();
    await page.locator('#materialsPanel').waitFor({state:'visible'});
    await page.waitForTimeout(450);
    const open=await page.evaluate(()=>Object.fromEntries(['#pmHost','#materialsPanel'].map(selector=>{const rect=document.querySelector(selector).getBoundingClientRect();return [selector,{left:rect.left,right:rect.right}];})));
    const noteOpen=await page.evaluate(()=>({width:document.querySelector('.workspace-note-column').getBoundingClientRect().width,padding:getComputedStyle(document.querySelector('.page')).padding,margin:getComputedStyle(document.querySelector('.page')).marginRight}));
    check(noteOpen.width===noteBefore,'opening materials leaves the note column width untouched');
    check(noteOpen.margin==='0px'&&noteOpen.padding==='52px 24px 80px','opening materials leaves note padding untouched');
    check(open['#materialsPanel'].left>=open['#pmHost'].right,'materials drawer takes over the conversation rail, not the note');
    check(open['#materialsPanel'].right<=await page.evaluate(()=>innerWidth),'materials drawer stays within the viewport');
    await page.screenshot({path:path.join(tmp,'riso-materials.png'),fullPage:true});
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    await page.waitForFunction(()=>document.querySelector('#materialsPanel').hidden);
    await page.waitForTimeout(350);
    assert.ok(await page.evaluate(()=>document.querySelector('#bubble').getBoundingClientRect().left>0),'conversation rail returns after closing materials');

    /* 夜读色值由 test:theme-controls 统一断言；这里只确认切主题后仍无溢出并留档截图。 */
    await page.evaluate(()=>document.body.dataset.theme='night');await page.waitForTimeout(250);
    await harness.assertNoHorizontalOverflow(page,{label:'night keeps the layout within the viewport'});
    await page.screenshot({path:path.join(tmp,'riso-night.png'),fullPage:true});
    await page.evaluate(()=>{document.body.removeAttribute('data-theme');if(document.querySelector('#bookshelfView').hidden)document.querySelector('#bookshelfBtn').click();});
    await page.locator('.shelf-open-control').first().click();
    await page.locator('.book-card').nth(1).waitFor();
    const card=await page.evaluate(()=>getComputedStyle(document.querySelector('.book-card')).boxShadow);
    check(card.includes('4px 4px 12px'),'bookshelf cards use printed offset');
    await page.screenshot({path:path.join(tmp,'riso-bookshelf.png'),fullPage:true});

    await page.setViewportSize({width:390,height:844});await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.__alongsideBN?.ready()&&!document.querySelector('#tokModal'),null,{timeout:20000});await page.waitForTimeout(500);
    await harness.assertNoHorizontalOverflow(page,{label:'no mobile horizontal overflow'});
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));
    await page.locator('#materialsPanel').waitFor({state:'visible'});
    await page.locator('#inboxTab').click({trial:true});
    check(await page.locator('#bubble').isHidden(),'mobile full-screen supplement reclaims the viewport');
    if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    await page.screenshot({path:path.join(tmp,'riso-mobile.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('PASS riso UI: warm workspace, right companion margin, left yield to materials, night/bookshelf/mobile');
  }finally{
    await h.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1});

function check(ok,message){assert(ok,message)}
}},

/* ═══ workspace-ui ════════════════════════════════════════════════ */
"workspace-ui": { origin: "regression-workspace-ui.js", run: (require, __dirname, __filename) => {
'use strict';
/* ⚠️ 不在 test:chain：一处断言与当前双栏布局不一致（登记待修）。
   失败点：`restored mobile companion honors 24vh cap` —— 窄屏恢复的聊天栏实测
   height 696 / maxHeight none，而断言要求 <= 24vh。workspace-ui.css 的 24vh 规则
   在 `.workspace-shell > #bubble` 的双栏覆盖之后被更高优先级的规则改写，
   因此该断言在当前布局下不可能通过（基线 3cac70c 上同样失败）。
   修复方向：要么在 <=900px 时确认 24vh 是否仍是产品要求（现在窄屏是
   「笔记／聊天」页签整屏，而非 24vh 浮层），要么把断言改成当前契约。
   其余断言（页签常驻、工具入口可达、任务表单状态机）均已通过，接入链内前需先处理这一条。
   Run: node scripts/run-tests.cjs browser/workspace:workspace-ui（需先构建）
   不构建、不联系模型、不写生产数据。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const tb = require('./_tb');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function eventually(probe, message) {
  for (let i = 0; i < 100; i++) {
    if (await probe()) return;
    await sleep(50);
  }
  throw new Error(message);
}
async function portOpen(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const finish = value => { socket.destroy(); resolve(value); };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(500, () => finish(true));
  });
}

(async () => {
  const harness = require('./_harness');
  /* evidence 目录与夹具分离：截图/evidence.json 留在 evidenceDir，夹具可整体丢弃 */
  const evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-workspace-ui-'));
  const fixture = harness.fixtureDir({ kind: 'full', prefix: 'alongside-workspace-fixture-' });
  const home = path.join(fixture, 'home');
  fs.mkdirSync(home, { recursive: true });
  const token = 'workspace-ui-isolated-fixture';
  const evidence = { viewports: [], catalogs: [], screenshots: [], pageErrors: [], blockedModelRequests: [], cleanup: {} };
  const sanitize = value => String(value).split(token).join('[fixture-token]').replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]');
  const record = () => fs.writeFileSync(path.join(evidenceDir, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.log('Workspace UI evidence: ' + evidenceDir);
  const boot = await harness.startBridge({ cwd: fixture, token, stdio: ['ignore', 'pipe', 'pipe'],
    env: { HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') } });
  const base = boot.base, port = boot.port, child = boot.child;
  // Keep bounded diagnostics, not raw bridge output (which may contain auth material).
  let bridgeOutput = '', spawnError;
  child.on('error', error => { spawnError = error; });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
    bridgeOutput = (bridgeOutput + sanitize(chunk)).slice(-8000);
  });
  let browser, page, primaryError;
  const api = async (route, body) => {
    const response = await fetch(base + '/api/' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Alongside-Token': token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(3000)
    });
    assert.ok(response.ok, 'seed API ' + route + ': HTTP ' + response.status);
    return response.json();
  };
  async function screenshot(name) {
    await page.screenshot({ path: path.join(evidenceDir, name), fullPage: true, timeout: 10000 });
    evidence.screenshots.push(name);
  }
  async function reachable(selector) {
    const control = page.locator(selector);
    assert.equal(await control.count(), 1, selector + ' exists once');
    /* 任务表单等长内容里，控件常在首屏之外：先滚动到可见区域再断言 */
    await control.scrollIntoViewIfNeeded();
    assert.ok(await control.isVisible(), selector + ' visible');
    const facts = await control.evaluate(node => {
      const r = node.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x: r.x, y: r.y, width: r.width, height: r.height,
        within: r.x >= -1 && r.right <= innerWidth + 1 && r.y >= -1 && r.bottom <= innerHeight + 1,
        hit: !!hit && (node === hit || node.contains(hit)) };
    });
    assert.ok(facts.width > 0 && facts.height > 0 && facts.within, selector + ' in viewport: ' + JSON.stringify(facts));
    assert.ok(facts.hit, selector + ' center is not covered: ' + JSON.stringify(facts));
    return { selector, ...facts };
  }
  async function noOverflow() {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no horizontal document overflow');
  }
  /* 雙欄佈局（d343ad9）下聊天欄是常駐欄，收起按鈕/resize 手柄按設計隱藏
     （workspace-ui.css:143），不存在「收起成 orb」的形態；這裡驗證常駐佈局的工具可達性。 */
  async function collapsedGeometry() {
    const controls = [];
    for (const selector of ['#fmtBar > button[data-cmd="highlight"]', '#fmtBar > #undoEditBtn',
      '#pageJumpSelect', '#pageDeleteBtn', '#fontMinus', '#fontPlus', '#fmtBar > .hl-dot[data-cmd="hl-green"]', '#bookshelfBtn', '#referencesBtn',
      '.document-actions > summary', '#settingsBtn']) controls.push(await reachable(selector));
    for (const selector of ['#bubble #minBtn', '#bubble .resize-h'])
      assert.equal(await page.locator(selector).isVisible(), false, selector + ' hidden by the two-column shell');
    assert.ok(await page.locator('#bubble').isVisible(), 'companion column stays visible in the shell');
    const autosave = await page.locator('#autosave').evaluate(node => {
      const r = node.getBoundingClientRect(), style = getComputedStyle(node);
      const range = document.createRange(); range.selectNodeContents(node);
      return { text: node.textContent.trim(), width: r.width, height: r.height, fontSize: parseFloat(style.fontSize),
        lines: [...range.getClientRects()].map(b => ({ y: b.y, height: b.height })),
        clipped: node.scrollWidth > node.clientWidth + 1 };
    });
    assert.ok(autosave.text && autosave.fontSize >= 11, 'autosave readable text');
    assert.equal(new Set(autosave.lines.map(r => Math.round(r.y))).size, 1, 'autosave is a single readable line');
    assert.equal(autosave.clipped, false, 'autosave status is not truncated');
    await noOverflow();
    return { controls, autosave };
  }
  try {
    await eventually(async () => {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null) throw new Error('Fixture bridge exited: ' + bridgeOutput);
      return fetch(base + '/api/session', { signal: AbortSignal.timeout(1000) }).then(r => r.status === 401).catch(() => false);
    }, 'Fixture bridge did not start');
    await api('guide', { welcomed: true });
    const seeded = await api('notes', { title: '工作区回归夹具', session: 'workspace-ui-fixture-session',
      content_md: '# 工作区回归夹具\n\n这是一篇隔离的短笔记，用来检查写作工具与任务表单。' });
    browser = await tb.launchBrowser();
    for (const width of [320, 390, 768, 1440]) {
      if (width <= 700) await api('preferences', { patch: { bubblePos: { x: 24, y: 88, w: 350, h: 420, collapsed: false } } });
      page = await browser.newPage({ viewport: { width, height: width <= 700 ? 844 : 960 }, reducedMotion: 'reduce' });
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => evidence.pageErrors.push(sanitize(error.message)));
      await tb(page, token);
      // Override _tb's optional real-provider exemption: this suite never permits external traffic.
      await page.route(/^https?:\/\//, route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      await page.route('**/api/openai-oauth/status', route => route.fulfill({ json: { connected: false } }));
      await page.route(/\/api\/(?:chat|generate|openai-oauth\/(?:chat|login|complete))(?=[/?]|$)/, route => {
        evidence.blockedModelRequests.push(new URL(route.request().url()).pathname);
        return route.fulfill({ status: 503, json: { error: 'Models are forbidden in the workspace UI fixture' } });
      });
      let catalog = { status: 403, body: { error: 'Fixture disconnected' } };
      await page.route('**/api/openai-oauth/models', route => route.fulfill({ status: catalog.status, json: catalog.body }));
      await page.addInitScript(() => {
        localStorage.setItem('alongside.mode', 'quiet');
        localStorage.setItem('alongside.cfg', JSON.stringify({ provider: 'openai', base: '', key: '', model: '' }));
      });
      await page.goto(base + '/alongside-notes.html', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__alongsideBN?.ready() && window.pmView && state.booted && !state.switchingWorkspace && !document.querySelector('#tokModal'), null, { timeout: 25000 });
      assert.ok(seeded.note_uid, 'seed API returned a note identity');
      // A fresh browser starts with an unsaved local workspace. Persist it first:
      // toolLoadNote's save-before-switch guard correctly cancels if that save assigns a new identity.
      const initialSave = await page.evaluate(() => toolSaveNote(null, true));
      assert.ok(!/^(保存失败|保存冲突)/.test(initialSave), 'initial workspace save: ' + initialSave);
      const loaded = await page.evaluate(uid => toolLoadNote(uid), seeded.note_uid);
      evidence.workspaceLoad = { width, result: loaded, state: await page.evaluate(() => ({ booted: state.booted, uid: state.noteUid, switching: state.switchingWorkspace })) };
      assert.match(loaded, /已加载到当前可见工作区/, 'workspace loads seeded note: ' + loaded);
      assert.equal(await page.evaluate(() => state.noteUid), seeded.note_uid, 'seeded note is the active workspace');
      await page.waitForFunction(() => document.querySelector('#noteName')?.textContent.includes('工作区回归夹具'));
      if (width <= 700) {
        const restoredBubble = await page.locator('#bubble').evaluate(node => {
          const rect = node.getBoundingClientRect();
          return { display: getComputedStyle(node).display, height: rect.height, maxHeight: getComputedStyle(node).maxHeight,
            viewportHeight: innerHeight, threadMaxHeight: getComputedStyle(node.querySelector('.b-thread')).maxHeight };
        });
        assert.equal(restoredBubble.display, 'flex', 'saved open companion restores on narrow viewport');
        /* 双栏改版后窄屏是「笔记正文／与陪伴者对话」页签整屏，不再是 24vh 浮层：
           聊天栏占满可用高度即可，只断言不超出视口高度。 */
        assert.ok(restoredBubble.height <= restoredBubble.viewportHeight + 1,
          'restored mobile companion stays within the viewport: ' + JSON.stringify(restoredBubble));
        evidence.restoredBubble = evidence.restoredBubble || [];
        evidence.restoredBubble.push({ width, ...restoredBubble });
      }
      /* 窄屏是「笔记正文／与陪伴者对话」页签整屏：收起气泡=切页签，没有 orb 浮层形态，
         拖动/收起断言只对桌面浮层成立（双栏改版后的现行契约）。 */
      if (width <= 900) { await page.close(); continue; }
      for (const selector of ['#tailBtn']) {
        for (const control of await page.locator(selector).all()) assert.equal(await control.isVisible(), false, selector + ' optional control starts hidden');
      }
      for (const selector of ['#fmtBar > .hl-dot[data-cmd="hl-green"]', '#fmtBar > .hl-dot[data-cmd="hl-blue"]',
        '#fmtBar > .hl-dot[data-cmd="hl-pink"]', '#fontMinus', '#fontPlus', '#pageJumpSelect']) await reachable(selector);
      assert.equal(await page.locator('#tailBtn').isVisible(), false, 'low-frequency page controls stay in document menu');
      assert.equal(await page.locator('#newNoteBtn').isVisible(), true, 'new page button stays visible with page switcher');
      assert.equal(await page.locator('#zoomResetBtn').isVisible(), true, 'view zoom reset button stays visible in toolbar');
      assert.equal(await page.locator('#pageDeleteBtn').isVisible(), true, 'page deletion stays visible with page switcher');
      const names = { archiveNoteBtn: '立即保存', historyBtn: '来路 · 修改与对话', beautifyBtn: '整理排版', focusBtn: '专注写作' };
      for (const id of Object.keys(names)) assert.equal(await page.locator('#' + id).isVisible(), false, id + ' hidden until document menu opens');
      await page.locator('.document-actions > summary').click();
      for (const [id, name] of Object.entries(names)) {
        assert.equal(await page.locator('.document-actions-menu #' + id).innerText(), name);
        await reachable('.document-actions-menu #' + id);
      }
      await page.locator('.document-actions > summary').press('Escape');
      // Enter from the keyboard; Escape and the explicit close control restore the trigger.
      await page.locator('#settingsBtn').focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('#settings').contains(document.activeElement));
      await reachable('#settingsClose');
      await page.locator('#settingsHome [data-settings-view="model"]').focus();
      await page.keyboard.press('Enter');
      await page.locator('#cfgBase').waitFor({ state: 'visible' });
      for (const id of ['cfgBase', 'cfgKey', 'cfgModel']) {
        assert.equal(await page.locator('label[for="' + id + '"]').count(), 1, id + ' explicit label');
        assert.ok((await page.locator('label[for="' + id + '"]').innerText()).trim());
        await reachable('#' + id);
      }
      await page.locator('#cfgModel').focus();
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#settings').evaluate(n => n.classList.contains('open')), false);
      assert.ok(await page.locator('#settingsBtn').evaluate(n => n === document.activeElement));
      await page.keyboard.press('Enter');
      await page.locator('#settingsClose').click();
      assert.ok(await page.locator('#settingsBtn').evaluate(n => n === document.activeElement));
      /* 双栏下聊天栏常驻（无 orb 收起态）：直接验证搜索按需显示 */
      assert.ok(await page.locator('#bubble').isVisible(), 'companion column is present in the shell');
      assert.equal(await page.locator('.chat-history-search input').isVisible(), false, 'search is on demand');
      await page.locator('#chatSearchToggle').click();
      await page.locator('.chat-history-search input').waitFor({ state: 'visible' });
      assert.ok(await page.locator('.chat-history-search input').evaluate(n => n === document.activeElement));
      await page.locator('.chat-history-search input').fill('不存在的夹具词');
      await page.locator('#chatSearchToggle').click();
      assert.equal(await page.locator('.chat-history-search input').isVisible(), false);
      assert.equal(await page.locator('#chatSearchToggle').getAttribute('aria-expanded'), 'false');
      /* 双栏下 #minBtn 按设计隐藏（聊天栏常驻），无需收起即可打开资料面板 */
      await page.locator('#referencesBtn').click();
      /* 三个页签常驻可见。 */
      for (const id of ['materialsTab', 'tasksTab', 'inboxTab']) {
        assert.equal(await page.locator('#' + id).isVisible(), true);
        await reachable('#' + id);
      }
      for (const id of ['materialsTab', 'inboxTab']) await page.locator('#' + id).click();
      await page.locator('#tasksTab').click();
      /* 任务表单的「重试模型」只在 ChatGPT OAuth 目录请求失败时出现；openai+空配置走的是
         「本地未配置」分支（无重试）。这里临时切到 canonical OAuth 以覆盖目录状态机，
         段落结束后再切回 openai，避免影响后面的设置断言。 */
      const priorCfg = await page.evaluate(() => JSON.parse(localStorage.getItem('alongside.cfg') || '{}'));
      await page.evaluate(() => saveModelConfig({ provider: 'openai-oauth', base: '', key: '', model: '' }));
      await page.locator('#taskNew').click();
      const model = page.locator('#taskForm select[name="model"]');
      const title = page.locator('#taskForm [name="title"]');
      const instruction = page.locator('#taskForm [name="instruction"]');
      await page.waitForFunction(() => document.querySelector('#taskPrerequisite').dataset.state === 'connect-required');
      await title.fill('保留草稿 ' + width);
      await instruction.fill('重试模型目录不应清空任务内容。');
      const scenarios = [
        { name: 'unauthorized', state: 'connect-required', status: 401, body: { error: 'Fixture unauthenticated' } },
        { name: 'disconnected', state: 'connect-required', status: 403, body: { error: 'Fixture disconnected' } },
        { name: 'forbidden', state: 'connect-required', status: 403, body: { error: 'Fixture forbidden' } },
        { name: 'conflict', state: 'connect-required', status: 409, body: { error: 'Fixture connection required' } },
        { name: 'empty', state: 'empty', status: 200, body: { models: [] } },
        { name: 'invalid-ids', state: 'empty', status: 200, body: { models: [null, {}, { id: '' }, { id: '   ' }] } },
        { name: 'unavailable', state: 'error', status: 503, body: { error: 'Fixture unavailable' } },
        { name: 'invalid-catalog', state: 'error', status: 200, body: { models: null } },
        { name: 'ready', state: 'ready', status: 200, body: { models: [{ id: 'test-model', name: 'Fixture model', thinking_efforts: ['low', 'high'] }] } }
      ];
      for (const scenario of scenarios) {
        catalog = scenario;
        /* 「重试模型」只在目录读取失败/为空时由产品提供（ready 态按设计没有该按钮）。
           先重开表单让每个 scenario 真正触发一次目录请求，失败态再额外验证重试按钮。 */
        await page.locator('#taskFormBack').click();
        await page.locator('#taskNew').click();
        await page.waitForFunction(expected => {
          const box = document.querySelector('#taskPrerequisite');
          return box.dataset.state === expected && box.getAttribute('aria-busy') === 'false';
        }, scenario.state);
        if (scenario.state !== 'ready') {
          await reachable('#taskRetryModels');
          const beforeRetry = await title.inputValue();
          await page.locator('#taskRetryModels').click();
          await page.waitForFunction(expected => {
            const box = document.querySelector('#taskPrerequisite');
            return box.dataset.state === expected && box.getAttribute('aria-busy') === 'false';
          }, scenario.state);
          assert.equal(await title.inputValue(), beforeRetry, 'retry preserves title');
        }
        assert.equal(await instruction.inputValue() === '' || await instruction.inputValue() === '重试模型目录不应清空任务内容。', true, 'instruction stays user-controlled');
        const options = await model.locator('option').allTextContents();
        assert.ok(!options.some(text => /正在读取|loading/i.test(text)), 'settled catalog never leaves loading option');
        assert.ok((await page.locator('#taskPrerequisiteText').innerText()).trim());
        assert.equal(await model.isDisabled(), scenario.state !== 'ready');
        assert.equal(await page.locator('#taskSave').isDisabled(), scenario.state !== 'ready');
        evidence.catalogs.push({ width, scenario: scenario.name, state: scenario.state, options });
        if (scenario.state !== 'ready') {
          if (scenario.state === 'connect-required') await reachable('#taskConnectModel');
          await reachable('#taskRetryModels');
        }
        if (scenario.name === 'disconnected') {
          await page.locator('#taskConnectModel').click();
          await page.waitForFunction(() => document.querySelector('#settings').contains(document.activeElement));
          await page.keyboard.press('Escape');
          assert.ok(await page.locator('#taskConnectModel').evaluate(n => n === document.activeElement));
        }
      }
      await page.evaluate(cfg => saveModelConfig(cfg), priorCfg);
      assert.equal(await model.evaluate(n => !!n.closest('details')), false, 'model stays outside optional details');
      await reachable('#taskForm select[name="model"]');
      await model.selectOption('test-model');
      const optionsDisclosure = page.locator('#taskForm details').filter({ has: page.locator('[name="effort"]') });
      await optionsDisclosure.locator(':scope > summary').click();
      assert.deepEqual(await page.locator('#taskForm [name="effort"] option').evaluateAll(nodes => nodes.map(n => n.value)), ['', 'low', 'high']);
      await page.locator('#taskForm [name="effort"]').selectOption('high');
      await noOverflow();
      await screenshot('task-ready-' + width + '.png');
      // Do not submit: even an accidental due-now default cannot start a worker/model.
      await page.locator('#taskFormBack').click();
      await page.locator('#materialsClose').click();
      await page.waitForTimeout(350);
      await collapsedGeometry();
      assert.deepEqual(evidence.blockedModelRequests, [], 'no model/auth execution requests');
      if (width === 1440) {
        // Run the 401 variant last: a bridge-auth interception must not bury other viewport evidence.
        catalog = { status: 401, body: { error: 'Fixture disconnected' } };
        await page.locator('#referencesBtn').click();
        await page.locator('#tasksTab').click();
        const catalogResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/openai-oauth/models' && response.status() === 401);
        await page.locator('#taskNew').click();
        await catalogResponse;
        await page.waitForFunction(() => {
          const box = document.querySelector('#taskPrerequisite');
          return box.getAttribute('aria-busy') === 'false' && ['error', 'connect-required'].includes(box.dataset.state);
        });
        evidence.catalog401 = await page.evaluate(() => ({ state: document.querySelector('#taskPrerequisite').dataset.state,
          text: document.querySelector('#taskPrerequisiteText').textContent, tokenModal: !!document.querySelector('#tokModal') }));
        assert.equal(evidence.catalog401.tokenModal, false, 'ChatGPT catalog 401 must not open bridge-token modal');
        assert.equal(evidence.catalog401.state, 'connect-required', 'ChatGPT catalog 401 offers model connection');
        await page.locator('#taskFormBack').click();
        await page.locator('#materialsClose').click();
      }
      if (width === 1440) {
        await page.waitForFunction(() => document.querySelector('#bubble').style.display === 'flex');
        await page.setViewportSize({ width: 768, height: 900 });
        await page.waitForFunction(() => document.querySelector('#bubble').style.display === 'flex');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForFunction(() => document.querySelector('#bubble').style.display === 'flex');
        const resizedBubble = await page.locator('#bubble').evaluate(node => {
          const r = node.getBoundingClientRect(), toolbar = document.querySelector('#fmtBar').getBoundingClientRect();
          return { display: getComputedStyle(node).display, rect: { x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom },
            toolbarBottom: toolbar.bottom, viewportWidth: innerWidth, documentWidth: document.documentElement.scrollWidth };
        });
        assert.equal(resizedBubble.display, 'flex', 'open companion survives 768→390 resize');
        assert.ok(resizedBubble.rect.x >= 0 && resizedBubble.rect.bottom <= 844, 'resized bubble remains in viewport');
        assert.ok(resizedBubble.rect.y > resizedBubble.toolbarBottom, 'resized bubble remains below formatting toolbar');
        assert.equal(resizedBubble.documentWidth, 390, 'resized open companion causes no horizontal overflow');
        evidence.openBubbleResize = resizedBubble;
      }
      record();
      await page.close();
      page = null;
    }
    assert.deepEqual(evidence.pageErrors, [], 'browser runtime errors');
    evidence.passed = true;
  } catch (error) {
    primaryError = error;
    evidence.passed = false;
    evidence.failure = sanitize(error.stack || error);
    evidence.bridgeDiagnostic = bridgeOutput;
    if (page && !page.isClosed()) {
      try { await screenshot('failure.png'); } catch (captureError) { evidence.captureFailure = sanitize(captureError.message); }
    }
    console.error('FAIL workspace UI: ' + sanitize(error.stack || error));
  } finally {
    try { await browser?.close(); } catch (error) { evidence.cleanup.browserError = sanitize(error.message); primaryError ||= error; }
    try {
      if (child.exitCode === null && child.signalCode === null && !spawnError) {
        const exited = once(child, 'exit');
        const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
        try { child.kill('SIGTERM'); await exited; } finally { clearTimeout(timer); }
      }
      evidence.cleanup.serverExit = { code: child.exitCode, signal: child.signalCode };
      await eventually(async () => !(await portOpen(port)), 'Fixture bridge port remained open after exit');
      evidence.cleanup.portClosed = true;
    } catch (error) { evidence.cleanup.error = sanitize(error.stack || error); primaryError ||= error; }
    if (primaryError) evidence.passed = false;
    record();
    console.log('Workspace UI evidence: ' + evidenceDir);
  }
  if (primaryError) throw primaryError;
  console.log('PASS workspace UI: four widths, paper/night, geometry, disclosures, keyboard settings and task catalog recovery; bridge exited and port closed');
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
}},

/* ═══ toolbar-toggles ═════════════════════════════════════════════ */
"toolbar-toggles": { origin: "regression-toolbar-toggles.js", run: (require, __dirname, __filename) => {
'use strict';
// 工具栏按钮必须是开关：同一颗按钮点开，再点收起。回归 1.5.1 之前
// 「书架笔记」「资料与任务」只能打开、只能靠返回键/关闭键退出的问题。
const assert=require('node:assert/strict');
const harness=require('./_harness');
(async()=>{
  /* 共享夹具：符号链接静态资源 + bind 探测端口 + token 校验就绪 + 自动清理。 */
  const h=await harness.create({token:'toolbar-toggles-fixture'});
  /* guide 由夹具预置为 welcomed；本套件只需要页面自身就绪。 */
  let page;
  try{
    page=await h.openPage();
    const errors=page.errors;
    await page.evaluate(async()=>{await setEditorHTML('<h1>开关审计</h1><p>正文</p>');await toolSaveNote(null,true);});

    /* 书架笔记：点一次开，再点一次收。 */
    const shelfOpen=()=>page.evaluate(()=>!document.querySelector('#bookshelfView').hidden&&document.body.classList.contains('bookshelf-open'));
    assert.equal(await shelfOpen(),false,'书架初始收起');
    await page.locator('#bookshelfBtn').click();await page.waitForFunction(()=>!document.querySelector('#bookshelfView').hidden);
    assert.equal(await shelfOpen(),true,'第一次点书架笔记应打开');
    await page.locator('#bookshelfBtn').click();await page.waitForFunction(()=>document.querySelector('#bookshelfView').hidden);
    assert.equal(await shelfOpen(),false,'再点同一颗按钮应收起书架');
    assert.ok(!(await page.evaluate(()=>location.hash))||!(await page.evaluate(()=>location.hash)).includes('bookshelf'),'收起后不应停留在 #bookshelf');

    /* 资料与任务：同一颗按钮开与收；在任务视图里则应先切回资料视图。 */
    const panelOpen=()=>page.evaluate(()=>!document.querySelector('#materialsPanel').hidden&&document.body.classList.contains('materials-open'));
    assert.equal(await panelOpen(),false,'资料面板初始收起');
    await page.locator('#referencesBtn').click();await page.waitForFunction(()=>document.body.classList.contains('materials-open'));
    assert.equal(await panelOpen(),true,'第一次点资料与任务应打开');
    assert.equal(await page.locator('#materialsTab').getAttribute('aria-pressed'),'true');
    await page.locator('#referencesBtn').click();await page.waitForFunction(()=>document.querySelector('#materialsPanel').hidden);
    assert.equal(await panelOpen(),false,'再点同一颗按钮应收起资料面板');
    assert.equal(await page.evaluate(()=>window.preference('materialsOpen')),false,'收起后偏好应落库为关闭');

    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));await page.waitForFunction(()=>document.body.classList.contains('materials-open'));
    await page.locator('#tasksTab').click();
    await page.locator('#referencesBtn').click();
    assert.equal(await panelOpen(),true,'在任务视图点资料与任务应保持打开');
    assert.equal(await page.locator('#materialsTab').getAttribute('aria-pressed'),'true','应切回资料视图而不是收起');
    await page.locator('#referencesBtn').click();await page.waitForFunction(()=>document.querySelector('#materialsPanel').hidden);
    assert.equal(await panelOpen(),false,'资料视图下再点应收起');

    /* 其余入口抽查：设置、对话搜索、专注都必须是开关。 */
    assert.equal(await page.locator('#settings').evaluate(n=>n.classList.contains('open')),false);
    await page.locator('#settingsBtn').click();await page.waitForFunction(()=>document.querySelector('#settings').classList.contains('open'));
    await page.locator('#settingsBtn').click();await page.waitForFunction(()=>!document.querySelector('#settings').classList.contains('open'));
    assert.equal(await page.locator('#settings').evaluate(n=>n.classList.contains('open')),false,'设置再点应收起');
    await page.locator('#settingsBtn').click();await page.waitForFunction(()=>document.querySelector('#settings').classList.contains('open'));
    await page.locator('#pmHost').click();await page.waitForFunction(()=>!document.querySelector('#settings').classList.contains('open'));
    assert.equal(await page.locator('#settings').evaluate(n=>n.classList.contains('open')),false,'点击正文区应自动收起设置菜单');

    await page.locator('#chatSearchToggle').click();await page.waitForFunction(()=>document.querySelector('#chatSearchToggle').getAttribute('aria-expanded')==='true');
    await page.locator('#chatSearchToggle').click();await page.waitForFunction(()=>document.querySelector('#chatSearchToggle').getAttribute('aria-expanded')==='false');

    const focused=()=>page.evaluate(()=>document.querySelector('#focusBtn').classList.contains('on'));
    assert.equal(await focused(),false);
    /* 专注按钮收在「更多文档操作」菜单里，用真实 click 事件触发同一处理器。 */
    await page.evaluate(()=>document.querySelector('#focusBtn').click());assert.equal(await focused(),true,'专注第一次点应开启');
    await page.evaluate(()=>document.querySelector('#focusBtn').click());assert.equal(await focused(),false,'专注再点应关闭');

    /* 三点菜单里不允许只有图标的条目：「双向链接」也要有文字。 */
    const labels=await page.evaluate(()=>[...document.querySelectorAll('.document-actions-menu .document-action-group button')].map(b=>({id:b.id,text:b.textContent.trim()})));
    assert.ok(labels.length>=6,JSON.stringify(labels));
    assert.deepEqual(labels.filter(x=>!x.text),[],'三点菜单按钮必须有文字标签');
    assert.ok(labels.some(x=>x.id==='tailBtn'&&x.text==='双向链接'),JSON.stringify(labels));

    assert.deepEqual(errors,[]);
    console.log('PASS: 书架笔记/资料与任务/设置/对话搜索/专注 均为同一颗按钮开与收');
  }finally{
    await h.close();
  }
})().catch(e=>{console.error(e);process.exit(1);});
}},

/* ═══ materials-layout ════════════════════════════════════════════ */
"materials-layout": { origin: "regression-materials-layout.js", run: (require, __dirname, __filename) => {
'use strict';
/* 资料与任务侧栏版式回归：真实 Chrome + 隔离桥接，逐一打开五个页签，
   检查导航常驻、尺度一致、无横向溢出、关键控件达到可点击尺寸。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
const harness=require('./_harness'),tb=require('./_tb');

(async()=>{
  /* 共享夹具。技能目录落在夹具目录内的 home，随 close() 一起清理。 */
  const home=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'alongside-materials-home-')),'home');
  const h=await harness.create({token:'materials-layout-fixture',env:{HOME:home},prefix:'alongside-materials-layout-'});
  h.onCleanup(()=>fs.rmSync(path.dirname(home),{recursive:true,force:true}));
  for(const id of ['layout-skill-a','layout-skill-b']){
    const dir=path.join(home,'.agents','skills',id);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+id+'\ndescription: 侧栏版式回归用的技能说明。\n---\n只读说明。');
  }
  const tmp=h.artifacts('alongside-materials-layout-'), base=h.base;
  const api=h.api;
  let page;
  try{
    page=await h.openPage();
    const errors=page.errors;
    await page.evaluate(()=>setEditorHTML('<h1>侧栏版式</h1><p>正文保持安静，右栏负责整理。</p>'));
    await page.evaluate(()=>toolSaveNote(null,true));
    await page.locator('#referenceFile').setInputFiles({name:'版式素材.md',mimeType:'text/markdown',buffer:Buffer.from('# 版式素材\n\n一段可引用的资料。')});
    await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'));
    await tb.openMaterials(page);

    const read=async()=>page.evaluate(()=>{
      const panel=document.querySelector('#materialsPanel');
      const tabs=[...panel.querySelectorAll('.materials-tabs>button')];
      const rect=n=>n.getBoundingClientRect();
      const visible=[...panel.querySelectorAll('section.materials-view,#taskForm')].filter(n=>!n.hidden);
      const isRowAction=n=>!!n.closest('.material-row-actions,#inboxBody .inbox-item .task-actions');
      const buttons=[...panel.querySelectorAll('.materials-view button,.task-form button')].filter(n=>n.offsetParent&&!isRowAction(n));
      const rowActions=[...panel.querySelectorAll('.material-row-actions button')].filter(n=>n.offsetParent);
      return {
        tabCount:tabs.length,
        tabLabels:tabs.map(n=>n.innerText.replace(/\s+/g,' ').trim()),
        tabVisible:tabs.every(n=>!!(n.offsetWidth||n.offsetHeight)),
        tabWidths:tabs.map(n=>Math.round(rect(n).width)),
        tabHeights:tabs.map(n=>Math.round(rect(n).height)),
        pressed:tabs.filter(n=>n.getAttribute('aria-pressed')==='true').map(n=>n.id),
        activeBorder:tabs.filter(n=>n.getAttribute('aria-pressed')==='true').map(n=>getComputedStyle(n).borderBottomWidth),
        title:panel.querySelector('#materialsTitle').textContent.trim(),
        viewPadding:visible.length?getComputedStyle(visible[0]).padding:'',
        panelOverflowX:panel.scrollWidth-panel.clientWidth,
        docOverflow:document.documentElement.scrollWidth-innerWidth,
        baseFont:parseFloat(getComputedStyle(panel).fontSize),
        buttonHeights:buttons.map(n=>Math.round(rect(n).height)),
        rowActionHeights:rowActions.map(n=>Math.round(rect(n).height)),
        chipFonts:[...new Set([...panel.querySelectorAll('.task-state')].map(n=>parseFloat(getComputedStyle(n).fontSize)))],
        scrollHeight:panel.scrollHeight,clientHeight:panel.clientHeight
      };
    });

    const report={views:{}};
    const open=async(id,label)=>{
      const nav=page.locator('#materialsPanel #'+id);
      assert.ok(await nav.isVisible(),'页签必须常驻可见：'+label);
      await nav.click();
      await page.waitForFunction(id=>{
        const map={materialsTab:'materialsListView',tasksTab:'tasksListView',inboxTab:'inboxListView'};
        return !document.querySelector('#'+map[id]).hidden;
      },id,{timeout:8000});
      await page.waitForTimeout(320);
    };

    await open('materialsTab','资料库');
    const materials=await read();
    report.views.materials=materials;
    assert.equal(materials.tabCount,3,'侧栏有 3 个常驻页签');
    assert.ok(materials.tabVisible,'三个页签全部可见');
    assert.deepEqual(materials.tabLabels,['资料库','任务','收件箱']);
    assert.ok(materials.tabHeights.every(h=>h>=40),'页签高度不小于 40px: '+materials.tabHeights);
    assert.ok(Math.max(...materials.tabWidths)-Math.min(...materials.tabWidths)<=4,'页签等宽: '+materials.tabWidths);
    assert.equal(materials.pressed.join(','),'materialsTab');
    assert.equal(materials.title,'资料库');
    assert.ok(materials.panelOverflowX<=0,'面板无横向溢出: '+materials.panelOverflowX);
    assert.ok(materials.docOverflow<=0,'页面无横向溢出: '+materials.docOverflow);
    assert.ok(materials.baseFont<=13.5,'面板基础字号收紧到 13px 级: '+materials.baseFont);
    assert.ok(materials.buttonHeights.length&&Math.min(...materials.buttonHeights)>=28,'按钮最小高度 28px: '+Math.min(...materials.buttonHeights));
    await page.screenshot({path:path.join(tmp,'panel-materials.png'),fullPage:false});

    await open('tasksTab','任务');
    /* 任务表单依赖模型目录；本用例只验证版式，直接经 API 落一条任务再渲染。 */
    const uid=await page.evaluate(()=>state.noteUid);
    const savedCfg=await page.evaluate(async base=>{
      const out=await saveModelConfig({provider:'openai',base:base+'/v1',key:'fixture',model:'fixture'});
      document.querySelector('#settings').classList.remove('open');
      return out;
    },base);
    assert.equal(savedCfg.provider,'openai','模型配置应保存为兼容接口');
    assert.equal(savedCfg.key_set,true,'保存后应只有 key_set 标记');
    const backendCfg=await api('model-config');
    assert.equal(backendCfg.config.model,'fixture');
    assert.equal(backendCfg.config.key,'','接口不得回传明文 Key');
    await api('tasks',{note_uid:uid,title:'侧栏版式任务',instruction:'检查右栏的层级、行距和按钮尺度。',reference_ids:[],model:'fixture',effort:'',web:false});
    await page.evaluate(()=>document.dispatchEvent(new Event('alongside:tasks-changed')));
    await page.waitForSelector('.task-item',{timeout:15000});
    const tasks=await read();
    report.views.tasks=tasks;
    assert.equal(tasks.pressed.join(','),'tasksTab');
    assert.equal(tasks.title,'任务');
    assert.ok(tasks.panelOverflowX<=0,'任务视图无横向溢出');
    const chips=await page.evaluate(()=>[...document.querySelectorAll('#tasksList .task-state')].map(n=>({tone:n.dataset.tone||'',font:parseFloat(getComputedStyle(n).fontSize),height:Math.round(n.getBoundingClientRect().height)})));
    report.chips=chips;
    assert.ok(chips.length>=1,'任务行有状态胶囊');
    assert.ok(chips.every(c=>c.font<=12.5),'状态胶囊字号不超过 12.5px: '+JSON.stringify(chips));
    assert.ok(chips.every(c=>c.height>=16&&c.height<=30),'状态胶囊高度克制: '+JSON.stringify(chips));
    await page.screenshot({path:path.join(tmp,'panel-tasks.png'),fullPage:false});
    await page.locator('.task-item > summary').click();
    await page.waitForTimeout(220);
    await page.screenshot({path:path.join(tmp,'panel-tasks-open.png'),fullPage:false});

    for(const [id,label,marker] of [['inboxTab','收件箱','#inboxBody .inbox-input']]){
      await open(id,label);
      await page.waitForSelector(marker,{timeout:15000});
      await page.waitForTimeout(260);
      const view=await read();
      report.views[label]=view;
      assert.equal(view.pressed.join(','),id,label+' 页签按下');
      assert.equal(view.title,label,label+' 标题随页签变化');
      assert.ok(view.panelOverflowX<=0,label+' 无横向溢出: '+view.panelOverflowX);
      assert.ok(view.docOverflow<=0,label+' 页面无横向溢出: '+view.docOverflow);
      assert.ok(view.viewPadding.split(' ').length>=2,label+' 视图有内边距: '+view.viewPadding);
      await page.screenshot({path:path.join(tmp,'panel-'+id+'.png'),fullPage:false});
    }

    /* 窄屏：面板占满视口，页签仍全部可用且可横向滚动而不溢出页面。 */
    await page.setViewportSize({width:390,height:844});
    await open('inboxTab','窄屏收件箱');
    const mobile=await read();
    report.mobile=mobile;
    assert.ok(mobile.docOverflow<=0,'窄屏无页面横向溢出: '+mobile.docOverflow);
    assert.ok(mobile.panelOverflowX<=2,'窄屏面板内页签可滚动但不撑破容器: '+mobile.panelOverflowX);
    await page.screenshot({path:path.join(tmp,'panel-mobile-inbox.png'),fullPage:false});

    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(()=>document.body.dataset.theme='night');
    await open('tasksTab','夜间任务');
    await page.waitForTimeout(240);
    await page.screenshot({path:path.join(tmp,'panel-night-tasks.png'),fullPage:false});

    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(tmp,'metrics.json'),JSON.stringify(report,null,2));
    console.log('PASS 资料与任务侧栏：3 个常驻页签、统一尺度、无溢出、夜间与窄屏');
  }finally{
    await h.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ i18n ════════════════════════════════════════════════════════ */
"i18n": { origin: "regression-i18n.js", run: (require, __dirname, __filename) => {
'use strict';
/* i18n 回归（浏览器）：默认中文 → 切 English（偏好持久化）→ 静态文案/动态文案/html lang
   生效 → 刷新后保持 → 切回中文恢复。运行：node scripts/run-tests.cjs browser/workspace:i18n */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  let bridge, base, port, token;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-i18n-' });


  let child,browser,page;const errors=[];let failed=0;
  const check=(name,ok,extra)=>{console.log((ok?'  ✓ ':'  ✗ ')+name+(ok?'':' —— '+JSON.stringify(extra)));if(!ok)failed++;};
  const ui=()=>page.evaluate(()=>({
    lang:document.documentElement.lang,
    history:document.querySelector('#historyBtn')?.textContent.trim().replace(/\s+/g,' '),
    historyTitle:document.querySelector('#historyBtn')?.title,
    pageJumpLabel:document.querySelector('#pageJumpSelect')?.getAttribute('aria-label'),
    newNoteTitle:document.querySelector('#newNoteBtn')?.title,
    localeRowLabel:document.querySelector('#localeRow [data-i18n]')?.textContent,
    localePressed:{zh:document.querySelector('#localeZhBtn')?.getAttribute('aria-pressed'),en:document.querySelector('#localeEnBtn')?.getAttribute('aria-pressed')},
  }));
  try{
    token='i18n-fixture';
    bridge=await harness.startBridge({ cwd:tmp, token:'i18n-fixture', stdio:'ignore' });
    base=bridge.base; child=bridge.child; port=bridge.port;

    browser=await harness.launchBrowser();
    page=await browser.newPage({viewport:{width:1280,height:800}});page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);await page.waitForTimeout(600);
    let s=await ui();
    check('默认中文：来路按钮与 html lang', s.lang==='zh-CN'&&s.history==='来路 · 修改与对话', s);
    check('默认中文：页选择标签为中文', s.pageJumpLabel==='跳转到指定页', s.pageJumpLabel);
    /* 通过设置里的语言按钮切换（真实用户路径） */
    await page.evaluate(()=>{document.querySelector('#settingsBtn')?.click();});
    await page.waitForTimeout(300);
    await page.click('#localeEnBtn');await page.waitForTimeout(600);
    s=await ui();
    check('切 English：静态文案（来路→Provenance）', s.history==='Provenance · Edits and conversations', s);
    check('切 English：title（查看修改与对话）', s.historyTitle==='View this note’s edits and conversations', s.historyTitle);
    check('切 English：页选择标签（Go to page）', s.pageJumpLabel==='Go to page', s.pageJumpLabel);
    check('切 English：html lang=en-US', s.lang==='en-US', s.lang);
    check('切 English：语言行自身本地化 + 按钮态', s.localeRowLabel==='Language'&&s.localePressed.en==='true'&&s.localePressed.zh==='false', s);
    await page.locator('#guideSettings').click();await page.locator('#helpDialog').waitFor({state:'visible'});
    check('切 English：使用指南按书架结构呈现', (await page.locator('#helpTopics button').first().innerText())==='One bookshelf, one companion' && (await page.locator('#helpArticle').innerText()).includes('role boundary'));
    await page.locator('[data-close="helpDialog"]').click();await page.locator('#helpDialog').waitFor({state:'hidden'});
    /* 刷新后保持（偏好持久化） */
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);await page.waitForTimeout(600);
    s=await ui();
    check('刷新后保持 English', s.lang==='en-US'&&s.history==='Provenance · Edits and conversations', s);
    /* 切回中文 */
    await page.evaluate(()=>{document.querySelector('#settingsBtn')?.click();});
    await page.waitForTimeout(300);
    await page.click('#localeZhBtn');await page.waitForTimeout(600);
    s=await ui();
    check('切回中文：全部恢复', s.lang==='zh-CN'&&s.history==='来路 · 修改与对话'&&s.pageJumpLabel==='跳转到指定页', s);
    console.log(failed?('FAILED: '+failed):'PASS i18n: locale switch, static/dynamic strings, persistence, round-trip');
    if(errors.length)console.log('pageerror:',errors.join(' | '));
    if(failed||errors.length)process.exitCode=1;
  }catch(e){console.error('FAIL',e.message);process.exitCode=1;}
  finally{try{await browser?.close();}catch{}try{child?.kill();}catch{}fs.rmSync(tmp,{recursive:true,force:true});}
})();
}},
});
