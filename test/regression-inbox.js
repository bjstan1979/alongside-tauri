'use strict';
// 随手记收件箱回归：捕捉/清单/归档 API 与用户隔离 + 资料面板新 tab 的 UI 冒烟。
const assert = require('node:assert/strict');
const path = require('node:path');
const harness = require('./_harness');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
(async () => {
  /* 共享夹具：符号链接静态资源 + bind 探测端口 + token 校验就绪 + 自动清理。 */
  const h = await harness.create({ token: 'inbox-isolated-owner' });
  const tmp = h.artifacts('alongside-inbox-');
  try{
    assert.equal((await h.raw('inbox', undefined, { token: null })).status, 401, '无令牌必须 401');
    const cap = async (text, auth) => (await h.raw('inbox', { text }, auth === undefined ? {} : { token: auth })).json();
    const a1 = await cap('想到：宝玉出门要带手炉');
    assert.ok(a1.id > 0);
    await cap('第二个念头');
    assert.equal((await h.raw('inbox', { text: '' })).status, 400, '空内容拒绝');
    assert.equal((await h.raw('inbox', { text: 'x'.repeat(2001) })).status, 400, '超长拒绝');
    let list = (await (await h.raw('inbox')).json()).items;
    assert.equal(list.length, 2);
    assert.ok(list[0].text.includes('第二个念头'), '新条目在前');
    assert.equal((await h.raw('inbox', undefined, { token: 'not-a-valid-token' })).status, 401, '错误令牌不可读');
    assert.equal((await h.raw('inbox/archive', { id: a1.id }, { token: 'not-a-valid-token' })).status, 401, '错误令牌不可归档');
    assert.deepEqual(await (await h.raw('inbox/archive', { id: a1.id })).json(), { ok: true });
    assert.equal((await h.raw('inbox/archive', { id: a1.id })).status, 404, '重复归档 404');
    list = (await (await h.raw('inbox')).json()).items;
    assert.equal(list.length, 1);
    const archived = (await (await h.raw('inbox?status=archived')).json()).items;
    assert.equal(archived.length, 1, '归档清单可查');
    console.log('PASS: capture/list/archive API with per-user isolation');
    const page = await h.openPage();
    const errors = page.errors;
    assert.ok(await page.evaluate(()=>!!TOOL_REGISTRY.read_inbox),'read_inbox 工具应已注册');
    await page.locator('#materialsReopen').click();
    await page.locator('#inboxTab').click();
    await page.waitForFunction(()=>!document.querySelector('#inboxListView').hidden);
    await page.locator('#inboxBody .inbox-input').fill('面板里随手记的一条');
    await page.locator('#inboxBody .inbox-send').click();
    await page.waitForFunction(()=>document.querySelector('#inboxBody')?.textContent.includes('面板里随手记的一条'),null,{polling:100,timeout:8000});
    while(await page.locator('#inboxBody .inbox-item').count()){   // 逐条归档至清空
      await page.locator('#inboxBody .inbox-item button').last().click();
      await page.waitForFunction(n=>document.querySelectorAll('#inboxBody .inbox-item').length<n,await page.locator('#inboxBody .inbox-item').count(),{polling:100,timeout:8000});
    }
    await page.waitForFunction(()=>document.querySelector('#inboxBody')?.textContent.includes('收件箱是空的'),null,{polling:100,timeout:10000});
    assert.deepEqual(errors,[],'页面无脚本报错');
    console.log('PASS: inbox tab capture and archive from the materials panel');
    await page.screenshot({ path: path.join(tmp,'inbox.png') });
  }finally{
    await h.close();
  }
  console.log('ALL PASS');
})().catch(e=>{ console.error('FAIL', e); process.exit(1); });
