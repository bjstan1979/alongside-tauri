'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
test('compression provider is opt-in and never inherits another service credentials or thinking',async t=>{
 const previousLocation=global.location;global.location={protocol:'http:',host:'localhost'};t.after(()=>{if(previousLocation===undefined)delete global.location;else global.location=previousLocation;});
 const previous=global.window;global.window={};t.after(()=>{if(previous===undefined)delete global.window;else global.window=previous;});
 const {compressionConfig,modelHeaders,modelEndpoint,modelThinkingParams}=await import('../../src/host/model-config.js');
 const chat={provider:'openai',base:'https://chat.example/v1',key:'chat-secret',model:'chat',reasoning_effort:'high'};
 assert.equal(compressionConfig(chat),chat);
 assert.equal(compressionConfig({...chat,compression:{enabled:false}}).key,'chat-secret');
 const selected=compressionConfig({...chat,compression:{enabled:true,provider:'openai',base:'https://summary.example/v1',key:'summary-secret',model:'summary'}});
 assert.equal(modelEndpoint(selected,true),'/api/chat/completions?compression=1');assert.deepEqual(modelHeaders(selected),{'Content-Type':'application/json'});assert.deepEqual(modelThinkingParams(selected),{});
 const oauth=compressionConfig({...chat,compression:{enabled:true,provider:'openai-oauth',model:'gpt-5.5'}});
 assert.equal(modelEndpoint(oauth),'/api/openai-oauth/chat/completions');assert.equal(modelHeaders(oauth).Authorization,undefined);assert.deepEqual(modelThinkingParams(oauth),{});
 const legacyAlias=compressionConfig({...chat,compression:{enabled:true,provider:'antigravity',model:'gpt-5.5'}});
 assert.equal(modelEndpoint(legacyAlias),'/api/openai-oauth/chat/completions');
 for(const partial of [{provider:'openai',model:'summary'},{provider:'unknown',model:'summary'},{provider:'openai',base:'https://key@summary.example',key:'secret',model:'summary'},{provider:'openai-oauth'}])assert.throws(()=>compressionConfig({...chat,compression:{enabled:true,...partial}}));
 assert.equal(chat.key,'chat-secret');
});
