'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {applyProtoPatch,validateChartData}=require('../../src/bn/ai-protocol.js');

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


