'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {applyProtoPatch,validateChartData,createAIProtocolEngine}=require('../src/bn/ai-protocol.js');

test('P07/P14: reject prototype segments before nested patch assignments',()=>{
  for(const prefix of ['', 'data.', 'props.'])for(const key of ['__proto__','constructor','prototype'])for(const suffix of ['', '.x']){
    const block={data:{},props:{}};
    assert.throws(()=>applyProtoPatch(block,{[prefix+key+suffix]:{polluted:true}}),/禁止的原型键/);
    assert.equal(Object.getPrototypeOf(block.data),Object.prototype);
    assert.equal(Object.getPrototypeOf(block.props),Object.prototype);
    assert.equal(block.data.polluted,undefined);
  }
  const block={data:{},props:{}};
  applyProtoPatch(block,{'data.text':'safe','props.level':2});
  assert.equal(block.data.text,'safe');
  assert.equal(block.props.level,2);
});

test('P21: chart series require finite numbers',()=>{
  for(const values of [['10',20],[NaN],[Infinity],[null],[undefined]]){
    assert.throws(()=>validateChartData({type:'line',series:[{name:'s',values}]}),/array of numbers/);
  }
  assert.doesNotThrow(()=>validateChartData({type:'line',series:[{name:'s',values:[0,1,-2,3.5]}]}));
});

test('P20: snapshot undo rejects non-top transactions without losing newer edits',()=>{
  const engine=createAIProtocolEngine([{id:'p1',type:'paragraph',version:1,data:{text:'A'}}]);
  const a=engine.executeTransaction({actor:'ai',operations:[{op:'update_block',id:'p1',expectedVersion:1,patch:{'data.text':'B'}}]});
  const b=engine.executeTransaction({actor:'human',operations:[{op:'update_block',id:'p1',expectedVersion:2,patch:{'data.text':'C'}}]});
  const before=JSON.stringify(engine);
  assert.equal(engine.canUndoAI(),false);
  assert.throws(()=>engine.undoTransaction(a.transactionId),/latest transaction/);
  assert.throws(()=>engine.undoLastAI(),/latest transaction/);
  assert.equal(JSON.stringify(engine),before);
  engine.undoTransaction(b.transactionId);
  assert.equal(engine.getBlock('p1').data.text,'B');
  assert.equal(engine.canUndoAI(),true);
  engine.undoLastAI();
  assert.equal(engine.getBlock('p1').data.text,'A');
});
