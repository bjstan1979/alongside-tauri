'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { installTrace, returnedUids, requireSearch, requireSearchLoadChain } = require('../_search-load-trace');
const vm = require('node:vm');
const search = () => ({ name:'search_notes', args:{query:'旅行'}, turn:'turn-1', result:{ok:true,result:'[note_uid=target]《旅行清单》：镰仓'} });
const load = () => ({ name:'load_note', args:{note_uid:'target'}, turn:'turn-1', result:{ok:true} });

test('successful search and same-turn load chain', () => {
  const trace = [search(), load()];
  assert.equal(requireSearch(trace, 'target'), trace[0]);
  assert.equal(requireSearchLoadChain(trace, 'target'), trace[1]);
  assert.deepEqual(returnedUids({ok:true,result:'[note_uid=a]\n[note_uid=b]'}), ['a','b']);
});
for (const [name, change] of [
  ['failed search', t => { t[0].result.ok = false; }],
  ['keyword-only result', t => { t[0].result.result = '旅行 镰仓 海边 target'; }],
  ['wrong returned UID', t => { t[0].result.result = '[note_uid=other]'; }],
  ['wrong load UID', t => { t[1].args.note_uid = 'other'; }],
  ['failed load', t => { t[1].result.ok = false; }],
  ['load before search', t => t.reverse()],
  ['early load despite later valid chain', t => t.unshift(load())],
  ['different turns', t => { t[1].turn = 'turn-2'; }],
  ['missing turn', t => { t[0].turn = null; t[1].turn = null; }],
  ['missing load', t => t.pop()],
]) test('rejects ' + name, () => {
  const trace = [search(), load()];
  change(trace);
  assert.throws(() => requireSearchLoadChain(trace, 'target'));
});
test('search rejects empty, failed, keyword-only and wrong-target evidence', () => {
  for (const trace of [[], [{...search(),result:{ok:false,result:'[note_uid=target]'}}],
    [{...search(),result:{ok:true,result:'旅行 镰仓 海边'}}],
    [{...search(),result:{ok:true,result:'[note_uid=target-other]'}}]]) {
    assert.throws(() => requireSearch(trace,'target'));
  }
  assert.deepEqual(returnedUids({ok:true,result:'[note_uid=] [note_uid=bad uid]'}), []);
});

test('observer delegates unchanged, clones evidence, and captures turn before execution', async () => {
  const state = {activeTurn:'before'};
  const result = {ok:true,result:'[note_uid=target]',nested:{value:1}};
  const options = {readOnly:false};
  let received;
  let dispatcher = async function(...args) {
    received = args;
    state.activeTurn = 'after';
    return result;
  };
  const window = {};
  Object.defineProperty(window, 'executeToolCall', {get:() => dispatcher,set:value => { dispatcher = value; }});
  await installTrace({evaluate:fn => vm.runInNewContext('(' + fn.toString() + ')()', {window,state})});
  const tc = {function:{name:'search_notes',arguments:'{"query":"旅行"}'}};
  assert.equal(await window.executeToolCall(tc, options), result);
  assert.equal(received[0], tc);
  assert.equal(received[1], options);
  result.nested.value = 2;
  assert.equal(window.__searchLoadTrace[0].result.nested.value, 1);
  assert.equal(window.__searchLoadTrace[0].turn, 'before');
  tc.function.arguments = '{bad json';
  assert.equal(await window.executeToolCall(tc, options), result, 'malformed JSON is still delegated');
});
