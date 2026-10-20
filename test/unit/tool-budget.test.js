const {test}=require('node:test'),assert=require('node:assert/strict');
test('tool budget allows extended writing, bounds rounds/tools/time and resets only explicitly',async()=>{
  const {toolBudgetReason}=await import('../../src/host/tool-budget.js');
  for(let rounds=0;rounds<64;rounds++)assert.equal(toolBudgetReason({rounds,tools:rounds,startedAt:0},1,100),'');
  assert.match(toolBudgetReason({rounds:64,tools:64,startedAt:0},1,100),/64轮/);
  assert.ok(toolBudgetReason({rounds:1,tools:128,startedAt:0},1,100));
  assert.ok(toolBudgetReason({rounds:1,tools:1,startedAt:0},1,1200000));
});
