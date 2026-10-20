'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parseSseJson,reasoningCapability}=require('../e2e/real-review-capability');

test('hidden reasoning is distinct from streamed reasoning',()=>{
 const sse='data: '+JSON.stringify({choices:[{delta:{content:'answer'}}]})+'\n\n'+'data: '+JSON.stringify({usage:{completion_tokens_details:{reasoning_tokens:42}}})+'\n\n';
 assert.equal(reasoningCapability({model:'gpt-6.1-sol',responseText:sse,reasoningText:''}),'hidden');
 assert.equal(parseSseJson(sse).length,2);
});

test('streamed reasoning retains the reasoning assertion contract',()=>{
 assert.equal(reasoningCapability({model:'other',responseText:'',reasoningText:'visible thought'}),'streamed');
 const sse='data: '+JSON.stringify({choices:[{delta:{reasoning_content:'visible thought'}}]})+'\n';
 assert.equal(reasoningCapability({model:'other',responseText:sse,reasoningText:''}),'streamed');
});

test('unknown provider without reasoning stays absent, not hidden',()=>{
 assert.equal(reasoningCapability({model:'other',responseText:'data: '+JSON.stringify({choices:[{delta:{content:'answer'}}]}),reasoningText:''}),'absent');
});
