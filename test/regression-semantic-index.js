'use strict';
// Deterministic browser edge coverage. Real embedding-provider acceptance is separate.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const {spawn} = require('node:child_process');
const tb = require('./_tb');

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return {promise, resolve}; };
const within = async promise => {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out waiting for intercepted batch')), 6000);
  })]); } finally { clearTimeout(timer); }
};
const batch = remaining => ({enabled:true, indexing:{partial:remaining !== 0, remaining}});
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-semantic-index-'));
  for (const f of require('./_server-files').ALL)
    fs.cpSync(path.join(__dirname, '..', f), path.join(tmp, f), {recursive:true});
  const port = await new Promise(resolve => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const token = 'semantic-index-isolated-test', base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, [path.join(tmp, 'alongside-bridge.js'), String(port)], {
    env:{...process.env, ALONGSIDE_HOST:'127.0.0.1', ALONGSIDE_TOKEN:token}, stdio:['ignore','pipe','pipe']
  });
  const log = fs.createWriteStream(path.join(tmp, 'bridge.log'));
  child.stdout.pipe(log); child.stderr.pipe(log);
  const api = async (url, body) => {
    const res = await fetch(base + url, {method:body === undefined ? 'GET' : 'POST',
      headers:{'X-Alongside-Token':token, 'Content-Type':'application/json'},
      ...(body === undefined ? {} : {body:JSON.stringify(body)})});
    assert.ok(res.ok, url + ': HTTP ' + res.status);
    return res.json();
  };
  let browser;
  const failures = [];
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (await fetch(base + '/alongside-notes.html').then(r => r.ok).catch(() => false)) { ready = true; break; }
      await new Promise(r => setTimeout(r, 100));
    }
    assert.ok(ready, 'isolated bridge started; logs: ' + tmp);
    browser = await tb.launchBrowser();
    // Each case gets fresh browser state, independent route queues and a hard request cap.
    const run = async (name, steps, exercise) => {
      const context = await browser.newContext({viewport:{width:1440,height:960}});
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      const errors = [], requests = [], preferences = [], gates = [];
      let unexpected = 0;
      page.on('pageerror', e => errors.push(e.message));
      try {
        await tb(page, token);
        await page.addInitScript(() => localStorage.setItem('alongside.mode', 'quiet'));
        await page.route('**/api/companion-history/semantic/preferences**', async route => {
          preferences.push({method:route.request().method(), url:route.request().url()});
          await route.fulfill({json:{enabled:true, provider_enabled:true}});
        });
        await page.route('**/api/companion-history/semantic/reindex', async route => {
          const body = route.request().postDataJSON();
          requests.push(body);
          const step = steps[requests.length - 1];
          if (!step) { unexpected++; return route.fulfill({status:500,json:{error:'unexpected extra batch'}}); }
          if (step.entered) step.entered.resolve();
          if (step.gate) { gates.push(step.gate); await step.gate.promise; }
          await route.fulfill({status:step.status || 200, json:step.data || batch(0)});
        });
        await page.goto(base + '/alongside-notes.html', {waitUntil:'domcontentloaded'});
        await tb.waitSettled(page);
        await page.evaluate(async () => {
          await toolNewNote('语义索引回归');
          await setEditorHTML('<h1>语义索引回归</h1><p>仅合成数据。</p>');
          await toolSaveNote(null, true);
        });
        const open = async () => {
          await page.locator('#settingsBtn').click();
          await page.locator('#settingsHome [data-settings-view="memory"]').click();
          await page.waitForFunction(() => !document.querySelector('#semanticReindex').disabled, null, {timeout:6000});
          assert.ok(preferences.length, 'preferences are intercepted');
        };
        const click = () => page.locator('#semanticReindex').click();
        const idle = async text => {
          await page.waitForFunction(expected => {
            const b = document.querySelector('#semanticReindex');
            return !b.disabled && document.querySelector('#semanticStatus').textContent.includes(expected);
          }, text, {timeout:6000});
          assert.equal(await page.locator('#semanticStop').isVisible(), false, 'stop is hidden when idle');
          // A bounded negative-observation window catches timer-driven accidental retries.
          const count = requests.length;
          await page.waitForTimeout(150);
          assert.equal(requests.length, count, 'paused/completed operation sends no more batches');
        };
        await exercise({page, requests, preferences, open, click, idle});
        assert.equal(unexpected, 0, 'no requests beyond the scripted batches');
        assert.deepEqual(errors, [], 'no uncaught browser errors');
        console.log('PASS: ' + name);
      } catch (e) {
        failures.push(name + ': ' + e.message + (errors.length ? '\nBrowser errors: ' + errors.join('; ') : ''));
        console.error('FAIL: ' + failures.at(-1));
      } finally {
        // Release intercepted in-flight responses even after a failed assertion.
        for (const step of steps) if (step.gate) step.gate.resolve();
        for (const gate of gates) gate.resolve();
        await context.close();
      }
    };
    await run('one click drains three batches; completed rebuild starts fresh',
      [{data:batch(4)}, {data:batch(2)}, {data:batch(0)}, {data:batch(0)}],
      async ({requests, open, click, idle}) => {
        await open(); await click(); await idle('已完成');
        assert.deepEqual(requests.map(r => r.continue), [false,true,true]);
        assert.ok(requests.every(r => r.note_uid === requests[0].note_uid));
        await click(); await idle('已完成');
        assert.deepEqual(requests.map(r => r.continue), [false,true,true,false]);
      });
    const stopped = deferred(), stopGate = deferred();
    await run('stop waits for current batch; resume preserves completed work',
      [{data:batch(4)}, {data:batch(2), entered:stopped, gate:stopGate}, {data:batch(0)}],
      async ({page, requests, open, click, idle}) => {
        await open(); await click(); await within(stopped.promise);
        assert.equal(await page.locator('#semanticReindex').isDisabled(), true);
        await page.locator('#semanticStop').click();
        assert.equal(await page.locator('#semanticStop').isDisabled(), true);
        assert.match(await page.locator('#semanticStatus').innerText(), /当前批次/);
        assert.equal(requests.length, 2, 'stop does not cancel the current batch or start another');
        stopGate.resolve(); await idle('已停止');
        assert.match(await page.locator('#semanticReindex').innerText(), /继续/);
        await click(); await idle('已完成');
        assert.deepEqual(requests.map(r => r.continue), [false,true,true]);
      });
    for (const [name, response, text] of [
      ['HTTP failure', {status:503,data:{error:'synthetic provider unavailable'}}, '操作失败'],
      ['provider failure', {data:{enabled:true,reason:'embedding_failed',indexing:{partial:true,remaining:2}}}, '嵌入失败'],
      ['malformed response', {data:{indexing:{partial:true,remaining:2}}}, '操作失败'],
      ['missing partial flag', {data:{enabled:true,indexing:{remaining:2}}}, '操作失败']
    ]) {
      await run(name + ' pauses and retries with continue', [response, {data:batch(0)}],
        async ({page, requests, open, click, idle}) => {
          await open(); await click(); await idle(text);
          assert.equal(requests.length, 1);
          assert.match(await page.locator('#semanticReindex').innerText(), /继续/);
          assert.equal(await page.locator('#semanticEnabled').isChecked(), true);
          await click(); await idle('已完成');
          assert.deepEqual(requests.map(r => r.continue), [false,true]);
        });
    }
    for (const [name, values] of [
      ['unchanged remaining', [3,3]], ['increasing remaining', [3,4]],
      ['missing remaining', [undefined]], ['string remaining', ['2']],
      ['negative remaining', [-1]], ['fractional remaining', [1.5]],
      ['unsafe remaining', [Number.MAX_SAFE_INTEGER + 1]]
    ]) {
      await run(name + ' pauses without looping', [...values.map(n => ({data:batch(n)})), {data:batch(0)}],
        async ({page, requests, open, click, idle}) => {
          await open(); await click(); await idle('未取得进展');
          assert.equal(requests.length, values.length);
          assert.match(await page.locator('#semanticReindex').innerText(), /继续/);
          await click(); await idle('已完成');
          assert.equal(requests.at(-1).continue, true);
        });
    }
    const entered = deferred(), switchGate = deferred();
    await run('bookshelf switch during response prevents next old-scope request',
      [{data:batch(3), entered, gate:switchGate}],
      async ({page, requests, preferences, open, click}) => {
        const shelf = (await api('/api/bookshelves', {title:'语义回归另一书架'})).bookshelf;
        await page.evaluate(() => document.dispatchEvent(new Event('alongside:bookshelf-changed')));
        await page.waitForFunction(uid => [...document.querySelector('#bookshelfSelect').options].some(o => o.value === uid), shelf.bookshelf_uid);
        await open(); await click(); await within(entered.promise);
        const originalNote = requests[0].note_uid;
        // Close only the settings overlay, then use the real bookshelf selector.
        await page.locator('#settingsBtn').click();
        await page.locator('#bookshelfBtn').click();
        await page.locator('#bookshelfSelect').selectOption(shelf.bookshelf_uid);
        await page.locator('#bookshelfNewNote').click();
        await page.locator('.ask-input-field').fill('另一书架中的合成笔记');
        await page.locator('.ask-confirm-yes').click();
        await page.waitForFunction(uid => state.bookshelfUid === uid && !state.switchingWorkspace, shelf.bookshelf_uid);
        switchGate.resolve();
        await page.waitForFunction(() => document.querySelector('#semanticStop').hidden, null, {timeout:6000});
        await page.waitForTimeout(150);
        assert.equal(requests.length, 1, 'late old-scope response cannot schedule another batch');
        assert.equal(requests[0].note_uid, originalNote);
        assert.ok(preferences.length >= 1);
        assert.doesNotMatch(await page.locator('#semanticStatus').textContent(), /剩余消息数： 3/);
      });
    await run('care form and prompt omit legacy next_step', [], async ({page, open}) => {
      const uid = await page.evaluate(() => state.noteUid);
      const existing = await api('/api/companion-cares?note_uid=' + encodeURIComponent(uid));
      await api('/api/companion-cares', {note_uid:uid,expected_version:existing.version,action:'upsert',
        title:'合成牵挂',description:'只保留说明',status:'active',confirmed:true});
      // Simulate an older persisted record returned by the server.
      await page.route('**/api/companion-cares?**', async route => {
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({response,json:{...data,cares:data.cares.map(c => ({...c,next_step:'LEGACY_NEXT_STEP_MUST_NOT_LEAK'}))}});
      });
      await open();
      await page.locator('#caresRows button').filter({hasText:'编辑牵挂'}).first().click();
      assert.equal(await page.locator('#careTitle').inputValue(), '合成牵挂');
      assert.equal(await page.locator('#careNextStep').count(), 0);
      assert.doesNotMatch(await page.locator('#caresForm').innerText(), /下一步/);
      const prompt = await page.evaluate(() => buildSystemPrompt());
      assert.match(prompt, /合成牵挂/);
      assert.doesNotMatch(prompt, /LEGACY_NEXT_STEP_MUST_NOT_LEAK|next_step/);
    });
    assert.deepEqual(failures, [], 'browser regression failures; isolated logs: ' + tmp);
    console.log('PASS: semantic index browser regression; isolated logs: ' + tmp);
  } finally {
    if (browser) await browser.close();
    child.kill();
    log.end();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
