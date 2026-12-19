'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const flow = require('../../counselor/ui/continuity.js');
const review = require('../../counselor/ui/case-review.js');
const {scenarios,makeCase} = require('../../scripts/counselor-scenarios.cjs');
for (const [index,[topic]] of scenarios.entries()) {
  test(topic+' · 16 次会谈，纠错跨重开、改行、重复引述及个案隔离', () => {
    let c = makeCase(index);
    c.versions = [{idea:c.idea,source:c.sessions[3].id}];
    for (let i=0;i<16;i++) {
      const s=c.sessions[i];
      if (i===4) flow.exclude(c,c.sessions[3],c.wrong,'已核对',s);
      if (i===8) c.sessions[3].note='前面新增一行\n'+c.wrong;
      if (i===11) s.quick='重复摘录：'+c.wrong;
      const model=flow.current(c,s);
      const pack=review.prepare(model.usable,'',model.previous);
      assert.equal(pack.excerpt.includes(c.wrong),i===3);
      assert.equal(!!model.previous,i===3);
      assert.equal(pack.excerpt.includes(c.sessions[12].note),i>=12);
      assert.equal(model.scope.length,i+1);
      const other=makeCase(index);
      assert.equal(flow.current(other,other.sessions[15]).blocked(c.wrong),false);
      c=JSON.parse(JSON.stringify(c));
    }
    c.exclusions[0].revoked='test';
    assert.equal(flow.current(c,c.sessions[15]).blocked(c.wrong),false);
    c.versions[0].changes=[{state:'已撤回'}];
    assert.equal(flow.current(c,c.sessions[15]).previous,null);
  });
}
test('跨次跟进、暂缓、重新打开和问题改写互不覆盖', () => {
  const c=makeCase(0);
  const [a,b,d]=c.sessions;
  a.follow='回顾选择';
  c.versions=[{source:a.id,idea:'假设',openQuestion:'有没有变化？'}];
  const before=flow.current(c,b);
  assert.equal(before.pending.length,2);
  c.followEvents=before.pending.map(t=>({at:d.id,key:t.key,status:'已回应',note:'只保存在本地'}));
  assert.equal(flow.current(c,b).pending.length,2);
  const after=flow.current(c,d);
  assert.equal(after.pending.length,0);
  assert.equal(after.previous.openQuestion,'');
  assert.doesNotMatch(review.prepare(after.usable,'',after.previous).excerpt,/有没有变化|只保存在本地/);
  c.followEvents.push({...c.followEvents[0],status:'待跟进'});
  assert.equal(flow.current(c,d).pending.length,1);
  c.versions[0].openQuestion='有新问题？';
  assert.equal(flow.current(c,d).pending.length,2);
});
test('独立对照不发送先入判断，至少跨两次、两条不同原文', () => {
  const c=makeCase(0);
  const pack=review.prepare(c.sessions,'先入判断',{idea:'不应带入',reason:'私密理由'},true);
  assert.doesNotMatch(pack.excerpt,/先入判断|不应带入|私密理由/);
  const answer={decision:'可对照',idea:'在同事面前有过一次例外',reason:'尚不能认为稳定',
    alternative:'对象不同',question:'这两次有何差别？',
    items:[{id:'S13L1',why:'有过一次拒绝'},{id:'S1L1',why:'此前同意'}]};
  const run=data=>review.parse(pack,pack.excerpt,JSON.stringify(data));
  assert.deepEqual(run(answer).items.map(r=>r.id),['S1L1','S13L1']);
  assert.throws(()=>run({...answer,items:answer.items.slice(1)}));
  assert.throws(()=>run({...answer,alternative:''}));
  assert.throws(()=>review.prepare(c.sessions.slice(0,1),'',null,true));
});
