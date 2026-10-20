'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('observable store：直接赋值与 update 都通知，同值写入不通知', async () => {
  const { createStore } = await import('../../src/host/store.js');
  const store = createStore({ a: 1, b: 2 });
  const seen = [];
  const off = store.subscribe((state, changed) => seen.push([{ ...state }, changed.slice()]));
  store.state.a = 1;
  store.state.a = 2;
  store.update({ b: 3, c: 4 });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(seen, [[{ a: 2, b: 3, c: 4 }, ['a', 'b', 'c']]]);
  off();
  store.state.a = 9;
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(seen.length, 1);
});

test('按键订阅只收到关心的字段，immediate 立即回放', async () => {
  const { createStore } = await import('../../src/host/store.js');
  const store = createStore({ pageId: 'page-1', noteUid: 'n1' });
  const hits = [];
  store.subscribe((state, changed) => hits.push([state.pageId, changed]), { keys: ['pageId'], immediate: true });
  store.state.noteUid = 'n2';
  store.state.pageId = 'p-2';
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(hits, [['page-1', []], ['p-2', ['pageId']]]);
});

test('actions 收口页面身份与翻页过渡字段', async () => {
  const { createStore } = await import('../../src/host/store.js');
  const store = createStore({ turningPage: false, pageTransitionLocked: false });
  const seen = [];
  store.subscribe((state, changed) => seen.push(changed), { keys: ['turningPage', 'pageTransitionLocked'] });
  store.update({ turningPage: true });
  store.update({ pageTransitionLocked: true });
  store.update({ turningPage: false, pageTransitionLocked: false });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(seen, [['turningPage', 'pageTransitionLocked']]);
  assert.equal(store.state.turningPage, false);
  assert.equal(store.state.pageTransitionLocked, false);
});
