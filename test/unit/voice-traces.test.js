'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findVoiceTrace } = require('../../src/host/voice-traces.js');

const uid = 'note-v';
const pageId = 'page-1';
const blockId = 'para-1';
const textNode = value => ({ type: 'text', text: value, styles: {} });
const paraBlock = (id, value) => ({ type: 'paragraph', id, props: {}, content: [textNode(value)], children: [] });
const docJson = (id, value) => JSON.stringify({ schema: 1, format: 'alongside-blocknote', blocks: [paraBlock(id, value)] });

function makeRow({ id, seq, origin = 'user', before, after, block = blockId, type = 'paragraph', page = pageId, note = uid, extra = {}, blocks }){
  return {
    id,
    seq,
    note_uid: note,
    page_id: page,
    origin,
    blocks_json: blocks !== undefined ? blocks : JSON.stringify({ 改: [{ id: block, type, before, after }], 增: [], 删: [] }),
    content_json: docJson(block, after),
    ...extra,
  };
}

function makeHarness(snapshotsById, liveText, { current = () => true, liveType = 'paragraph' } = {}){
  return {
    uid,
    pageId,
    current,
    live: id => (id === blockId && liveText !== null ? { ...paraBlock(id, liveText), type: liveType } : null),
    detail: async ref => snapshotsById[ref.id] || null,
  };
}

test('detects afterAI when user restores a sentence changed by agent', async () => {
  const s1 = '谁替我决定了有哪些选项？';
  const s2 = '我可以任意挑选，但谁定了这些选项？';
  const r1 = makeRow({ id: 1, seq: 1, origin: 'user', before: '', after: s1 });
  const r2 = makeRow({ id: 2, seq: 2, origin: 'agent', before: s1, after: s2 });
  const r3 = makeRow({ id: 3, seq: 3, origin: 'user', before: s2, after: s1 });
  const snaps = {
    2: { revision: r2, prev_revision: r1 },
    3: { revision: r3, prev_revision: r2 },
  };
  const trace = await findVoiceTrace([r3, r2, r1], makeHarness(snaps, s1));
  assert.ok(trace);
  assert.equal(trace.kind, 'afterAI');
  assert.equal(trace.quote, s1);
  assert.deepEqual(trace.refs.map(r => r.seq), [2, 3]);
});

test('detects back when user changes a sentence and later restores it', async () => {
  const s1 = '留白比解释更有力量。';
  const s2 = '把每一处理由都说明白很重要。';
  const r1 = makeRow({ id: 1, seq: 1, origin: 'user', before: '', after: s1 });
  const r2 = makeRow({ id: 2, seq: 2, origin: 'user', before: s1, after: s2 });
  const r3 = makeRow({ id: 3, seq: 3, origin: 'user', before: s2, after: s1 });
  const snaps = {
    2: { revision: r2, prev_revision: r1 },
    3: { revision: r3, prev_revision: r2 },
  };
  const trace = await findVoiceTrace([r3, r2, r1], makeHarness(snaps, s1));
  assert.ok(trace);
  assert.equal(trace.kind, 'back');
  assert.equal(trace.quote, s1);
  assert.deepEqual(trace.refs.map(r => r.seq), [2, 3]);
});

test('detects held across two edits and prioritizes back/afterAI over held', async () => {
  const kept = '先把问题留在这里，不必急着作答。';
  const v1 = kept + ' 第一版补充说明。';
  const v2 = kept + ' 第二版换个说法。';
  const v3 = kept + ' 第三版再调整一次。';
  const r1 = makeRow({ id: 1, seq: 1, origin: 'user', before: '', after: v1 });
  const r2 = makeRow({ id: 2, seq: 2, origin: 'user', before: v1, after: v2 });
  const r3 = makeRow({ id: 3, seq: 3, origin: 'user', before: v2, after: v3 });
  const snapsHeld = {
    2: { revision: r2, prev_revision: r1 },
    3: { revision: r3, prev_revision: r2 },
  };
  const heldTrace = await findVoiceTrace([r3, r2, r1], makeHarness(snapsHeld, v3));
  assert.ok(heldTrace);
  assert.equal(heldTrace.kind, 'held');
  assert.equal(heldTrace.quote, kept);

  const otherId = 'para-2';
  const a1 = '后来还是回到这句原始的问法。';
  const a2 = '改写成更平稳的一段过渡。';
  const o1 = makeRow({ id: 10, seq: 4, block: otherId, origin: 'user', before: '', after: a1 });
  const o2 = makeRow({ id: 11, seq: 5, block: otherId, origin: 'user', before: a1, after: a2 });
  const o3 = makeRow({ id: 12, seq: 6, block: otherId, origin: 'user', before: a2, after: a1 });
  const snapsMixed = {
    ...snapsHeld,
    11: { revision: o2, prev_revision: o1 },
    12: { revision: o3, prev_revision: o2 },
  };
  const prioritized = await findVoiceTrace([o3, o2, o1, r3, r2, r1], {
    uid,
    pageId,
    current: () => true,
    live: id => (id === otherId ? paraBlock(otherId, a1) : id === blockId ? paraBlock(blockId, v3) : null),
    detail: async ref => snapsMixed[ref.id] || null,
  });
  assert.ok(prioritized);
  assert.equal(prioritized.kind, 'back');
  assert.equal(prioritized.quote, a1);
});

test('negative boundaries return null', async () => {
  const kept = '这句话本身确实贯穿了两次修改。';
  const v1 = kept + ' 原来的结尾。';
  const v2 = kept + ' AI 换的结尾。';
  const v3 = kept + ' 用户改的结尾。';

  // 1. agent edit only producing held (not restored) must not trigger
  const r1 = makeRow({ id: 1, seq: 1, origin: 'user', before: '', after: v1 });
  const r2Agent = makeRow({ id: 2, seq: 2, origin: 'agent', before: v1, after: v2 });
  const r3 = makeRow({ id: 3, seq: 3, origin: 'user', before: v2, after: v3 });
  assert.equal(await findVoiceTrace([r3, r2Agent, r1], makeHarness({
    2: { revision: r2Agent, prev_revision: r1 },
    3: { revision: r3, prev_revision: r2Agent },
  }, v3)), null);

  // 2. Boundary markers (source_message_id, restored_from, system, missing blocks_json) stop scan
  const s1 = '谁替我决定了有哪些选项？';
  const s2 = '我可以任意挑选，但谁定了这些选项？';
  const b1 = makeRow({ id: 21, seq: 1, before: '', after: s1 });
  const b2 = makeRow({ id: 22, seq: 2, before: s1, after: s2 });
  const b3 = makeRow({ id: 23, seq: 3, before: s2, after: s1 });
  for(const blocker of [
    makeRow({ id: 24, seq: 4, before: s1, after: s1, extra: { source_message_id: 99 } }),
    makeRow({ id: 24, seq: 4, before: s1, after: s1, extra: { restored_from: 1 } }),
    makeRow({ id: 24, seq: 4, origin: 'system', before: s1, after: s1 }),
    makeRow({ id: 24, seq: 4, before: s1, after: s1, blocks: null }),
  ]){
    // Blocker between b3 and b2 stops scan before pairing
    const b2Mid = makeRow({ id: 22, seq: 2, before: s1, after: s2 });
    const blockerMid = { ...blocker, id: 25, seq: 3 };
    const b3After = makeRow({ id: 26, seq: 4, before: s2, after: s1 });
    assert.equal(await findVoiceTrace([b3After, blockerMid, b2Mid, b1], makeHarness({
      22: { revision: b2Mid, prev_revision: b1 },
      26: { revision: b3After, prev_revision: b2Mid },
    }, s1)), null);
  }

  // 3. Discontinuous full snapshot or live editor mismatch or non-present status rejects
  assert.equal(await findVoiceTrace([b3, b2, b1], makeHarness({
    22: { revision: b2, prev_revision: b1 },
    23: { revision: b3, prev_revision: makeRow({ id: 99, seq: 2, before: s1, after: '完全不同的中间文本，长度足够。' }) },
  }, s1)), null);
  assert.equal(await findVoiceTrace([b3, b2, b1], makeHarness({
    22: { revision: b2, prev_revision: b1 },
    23: { revision: b3, prev_revision: b2 },
  }, '编辑器里已经被改成了别的句子。')), null);
  assert.equal(await findVoiceTrace([b3, b2, b1], makeHarness({
    22: { revision: b2, prev_revision: null },
    23: { revision: b3, prev_revision: b2 },
  }, s1)), null);

  // 4. Non-paragraph block, too short (<6), too long (>120)
  const h2 = makeRow({ id: 32, seq: 2, type: 'heading', before: s1, after: s2 });
  const h3 = makeRow({ id: 33, seq: 3, type: 'heading', before: s2, after: s1 });
  assert.equal(await findVoiceTrace([h3, h2], makeHarness({
    32: { revision: h2, prev_revision: b1 },
    33: { revision: h3, prev_revision: h2 },
  }, s1, { liveType: 'heading' })), null);

  const short1 = '太短了。';
  const short2 = '换短句。';
  const sh1 = makeRow({ id: 41, seq: 1, before: '', after: short1 });
  const sh2 = makeRow({ id: 42, seq: 2, before: short1, after: short2 });
  const sh3 = makeRow({ id: 43, seq: 3, before: short2, after: short1 });
  assert.equal(await findVoiceTrace([sh3, sh2, sh1], makeHarness({
    42: { revision: sh2, prev_revision: sh1 },
    43: { revision: sh3, prev_revision: sh2 },
  }, short1)), null);

  const long1 = '字数'.repeat(65) + '。';
  const long2 = '其他内容。';
  const lg1 = makeRow({ id: 51, seq: 1, before: '', after: long1 });
  const lg2 = makeRow({ id: 52, seq: 2, before: long1, after: long2 });
  const lg3 = makeRow({ id: 53, seq: 3, before: long2, after: long1 });
  assert.equal(await findVoiceTrace([lg3, lg2, lg1], makeHarness({
    52: { revision: lg2, prev_revision: lg1 },
    53: { revision: lg3, prev_revision: lg2 },
  }, long1)), null);

  // 5. Cross-note / cross-page skipped & current()=false aborted
  const wrongPage = makeRow({ id: 62, seq: 2, page: 'page-2', before: s1, after: s2 });
  const wrongNote = makeRow({ id: 63, seq: 3, note: 'other-note', before: s2, after: s1 });
  assert.equal(await findVoiceTrace([wrongNote, wrongPage], makeHarness({}, s1)), null);

  let ok = false;
  assert.equal(await findVoiceTrace([b3, b2, b1], makeHarness({
    22: { revision: b2, prev_revision: b1 },
    23: { revision: b3, prev_revision: b2 },
  }, s1, { current: () => ok })), null);
});
