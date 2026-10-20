'use strict';
/* Offline model-only mock: real bridge search/load, real dispatcher and continuation.
   The mock learns the load UID only from the model's incoming tool-result history. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const harness = require('./_harness');
const tb = require('./_tb');
const { installTrace, returnedUids, requireSearch, requireSearchLoadChain } = require('./_search-load-trace');

(async () => {
  const tmp = harness.fixtureDir({kind:'full',prefix:'alongside-search-load-'});
  let bridge, browser;
  try {
    bridge = await harness.startBridge({cwd:tmp,token:'search-load-fixture'});
    const api = harness.apiClient(bridge.base, bridge.token);
    const seeded = await api('notes', {title:'旅行清单',content_md:'# 旅行清单\n\n停靠点：镰仓的海边小城。\n\n要带相机。'});
    const seededUid = seeded.note?.note_uid || seeded.note_uid;
    assert.ok(seededUid);
    browser = await harness.launchBrowser();
    const page = await browser.newPage({viewport:{width:1440,height:960}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await tb(page, bridge.token);
    await page.addInitScript(() => localStorage.setItem('alongside.cfg', JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.goto(bridge.base, {waitUntil:'commit'});
    await tb.waitSettled(page);
    await page.evaluate(async () => {
      await savePreference('review', false);
      await setEditorHTML('<h1>当前手记</h1><p>当前内容保持不变。</p>');
      await toolSaveNote(null, true);
    });
    const originalUid = await page.evaluate(() => state.noteUid);
    assert.notEqual(originalUid, seededUid);
    await installTrace(page);
    let requests = 0, learnedUid;
    const routeErrors = [];
    await page.route('**/api/chat/completions*', async route => {
      try {
        const body = route.request().postDataJSON();
        requests++;
        let step;
        if (requests === 1) {
          step = ['search_notes', {query:'旅行清单'}];
        } else if (requests === 2) {
          const toolMessages = body.messages.filter(m => m.role === 'tool');
          assert.ok(toolMessages.length, 'search result must reach the model continuation');
          const result = JSON.parse(toolMessages[toolMessages.length - 1].content);
          const uids = returnedUids(result);
          assert.equal(uids.length, 1, 'fixture search returns exactly one UID');
          learnedUid = uids[0];
          step = ['load_note', {note_uid:learnedUid}];
        } else {
          assert.equal(requests, 3, 'load must reach final continuation');
          const toolMessages = body.messages.filter(m => m.role === 'tool');
          assert.equal(JSON.parse(toolMessages[toolMessages.length - 1].content).ok, true);
        }
        const delta = step
          ? {tool_calls:[{index:0,id:'chain-'+requests,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}
          : {content:'已搜索并打开旅行清单。'};
        if (requests === 1) assert.equal(body.stream, true, 'initial model response uses SSE');
        if (body.stream) {
          await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta,finish_reason:step?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});
        } else {
          await route.fulfill({json:{choices:[{message:{role:'assistant',...delta},finish_reason:step?'tool_calls':'stop'}]}});
        }
      } catch (error) {
        routeErrors.push(error.message);
        await route.fulfill({status:400,json:{error:{message:error.message}}});
      }
    });
    if (await page.locator('#orb').isVisible()) await page.locator('#orb').click();
    await page.locator('#bInput').fill('请先搜索历史笔记，找到《旅行清单》，再打开这篇笔记到工作区。');
    await page.locator('#bSend').click();
    await page.waitForFunction(() => !state.generating && !document.querySelector('#bInput').value, null, {timeout:30000});
    assert.deepEqual(routeErrors, []);
    assert.equal(requests, 3);
    assert.equal(learnedUid, seededUid);
    const trace = await page.evaluate(() => window.__searchLoadTrace);
    requireSearch(trace, seededUid);
    requireSearchLoadChain(trace, seededUid);
    assert.deepEqual(trace.map(e => e.name), ['search_notes','load_note']);
    assert.equal(await page.evaluate(() => state.noteUid), seededUid);
    assert.equal(await page.evaluate(() => window.__alongsidePM.getTitleText()), '旅行清单');
    assert.match(await page.evaluate(() => window.__alongsidePM.docToMarkdown()), /镰仓的海边小城/);
    const chat = await page.locator('.b-msg.ai').allTextContents();
    assert.ok(chat.some(text => text.includes('已搜索并打开旅行清单。')), 'final continuation displayed');
    assert.ok(!chat.some(text => text.includes('已停止')), 'load did not abort its turn');
    assert.deepEqual(errors, []);
    // Mutate real captured evidence to guard against false-positive validators.
    const reversed = structuredClone(trace).reverse();
    assert.throws(() => requireSearchLoadChain(reversed, seededUid));
    const failed = structuredClone(trace); failed[0].result.ok = false;
    assert.throws(() => requireSearchLoadChain(failed, seededUid));
    const keywords = structuredClone(trace); keywords[0].result.result = '旅行 镰仓 海边';
    assert.throws(() => requireSearch(keywords, seededUid));
    const wrong = structuredClone(trace); wrong[1].args.note_uid = 'wrong';
    assert.throws(() => requireSearchLoadChain(wrong, seededUid));
    console.log('PASS: offline model search → returned UID → load → final continuation; negative traces rejected');
  } finally {
    await browser?.close();
    await bridge?.stop();
    fs.rmSync(tmp, {recursive:true,force:true});
  }
})().catch(error => { console.error('FAIL:', error.stack); process.exitCode = 1; });
