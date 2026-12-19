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
