'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepare, parse, validSelection } = require('../../counselor/ui/case-review.js');
const meeting = note => ({ note, quick: '', additions: [], summary: '自动摘要', reflection: '私密反思' });
const pack = prepare([meeting('答应主管代班'), meeting('拒绝了同事'), meeting('更正：拒绝同事是演练')], '曾拒绝同事');
const result = {
  decision: '修正', idea: '尚未记录实际拒绝', reason: '原说法已更正', alternative: '', question: '当时怎么回应的？',
  refs: ['S2L1', 'S3L1'], items: [
    { id: 'S2L1', side: '反例', correctedBy: 'S3L1', why: '演练' },
    { id: 'S3L1', side: '反例', why: '后续澄清' },
  ],
};
test('更正保留原文，但旧说法不能用于新依据', () => {
  const v = parse(pack, pack.excerpt, JSON.stringify(result));
  assert.equal(v.items[0].side, '已更正');
  assert.deepEqual(v.refs.map(r => r.line), ['更正：拒绝同事是演练']);
  assert.doesNotMatch(pack.excerpt, /私密反思|自动摘要/);
});
test('删减后只能引用实际发送的完整记录，拒绝错误编号与无来源的修正', () => {
  const sent = pack.excerpt.split('\n').slice(0,-1).join('\n');
  assert.ok(validSelection(pack.excerpt, sent));
  assert.ok(!validSelection(pack.excerpt, sent.replace('答应', '没有答应')));
  assert.throws(() => parse(pack, sent, JSON.stringify(result)));
  for (const bad of [{ refs:['S2L1'] }, {reason:'参见 S9L1'}, {refs:['S99L1']},
    {items:[result.items[0]]}, {items:[...result.items, result.items[1]]},
    {decision:'诊断'}, {items:[], refs:[]}]) {
    assert.throws(() => parse(pack, pack.excerpt, JSON.stringify({...result,...bad})));
  }
  assert.throws(() => parse(pack, pack.excerpt, '模型直接写的结论'));
});
test('无材料时不强行作答，模型附加的推测不能采用', () => {
  assert.throws(() => prepare([meeting('')], '假设'));
  const v = parse(pack, pack.excerpt, JSON.stringify({...result, decision:'材料不足', items:[], refs:[]}));
  assert.equal(v.idea, undefined);
  assert.equal(v.alternative, undefined);
});
test('超长记录优先覆盖近期和早期，按整行取材，包含最新更正', () => {
  const p = prepare([meeting('最初记录'),meeting('多次记录\n'.repeat(1000)),meeting('开始\n'+'📅'.repeat(16000)+'\n末尾更正')], '假设');
  assert.ok([...p.excerpt].length <= 12000);
  assert.match(p.excerpt,/最初记录/);
  assert.match(p.excerpt,/末尾更正/);
  assert.doesNotMatch(p.excerpt,/📅/);
  assert.ok(p.total>p.rows.length);
});

test('拒绝把两条证据合成一个对象的模型输出', () => {
  const merged = JSON.stringify(result).replace('"id":"S3L1"', '"id":"S1L1","id":"S3L1"');
  assert.throws(() => parse(pack, pack.excerpt, merged));
});

test('想过但未实施的说法即使被模型标为反例也须先核对', () => {
  const p = prepare([meeting('想过拒绝，最后还是答应了')], '从不拒绝');
  const reply = {...result, refs:['S1L1'], items:[{id:'S1L1',side:'反例',why:'有过想法'}]};
  const v = parse(p, p.excerpt, JSON.stringify(reply));
  assert.equal(v.refs[0].needsCheck,true);
  const insufficient = {...result, decision:'材料不足',question:'',refs:[],items:[]};
  assert.equal(parse(p,p.excerpt,JSON.stringify(insufficient)).idea,undefined);
});
