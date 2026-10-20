'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {createAntigravity,buildRequest,buildImageRequest,collectImage,imageDataUrl,IMAGE_MODEL,catalog,REDIRECT,thinkingEfforts,resolveThinkingModel,stableUuid}=require('../../alongside-antigravity');
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ZkAAAAASUVORK5CYII=';
const json=(data,status=200)=>new Response(JSON.stringify(data),{status});
const model={id:'gemini-fixture',name:'Gemini Fixture',maxTokens:4096};
const frame=data=>'data: '+JSON.stringify({response:{candidates:[data]}})+'\r\n\r\n';
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-google-unit-'));
  const state={time:100000,requests:[],refreshes:0,stream:frame({content:{parts:[{text:'你好'}]},finishReason:'STOP'})};
  const fetchImpl=async(url,options)=>{
    state.requests.push({url,options});
    if(state.override){const r=await state.override(url,options);if(r)return r;}
    if(url.includes('/token')){const p=new URLSearchParams(options.body);if(p.get('grant_type')==='refresh_token')state.refreshes++;return json({access_token:'access-fixture-secret',refresh_token:'refresh-fixture-secret',expires_in:3600});}
    if(url.includes('userinfo'))return json({email:'fixture@example.test'});
    if(url.includes('loadCodeAssist'))return json({cloudaicompanionProject:{id:'fixture-project'}});
    if(url.includes('fetchAvailableModels'))return json({models:{'gemini-fixture':{displayName:'Gemini Fixture',model:'MODEL_GEMINI',maxOutputTokens:4096},'claude-fixture':{displayName:'not Google'},'gemini-image':{},[IMAGE_MODEL]:{displayName:'Gemini Image'}}});
    if(url.includes('streamGenerateContent')){
      const bytes=new TextEncoder().encode(state.stream);let i=0;
      return new Response(new ReadableStream({pull(c){if(i===bytes.length)c.close();else c.enqueue(bytes.slice(i,i+=Math.min(3,bytes.length-i)));}}));
    }
    throw new Error('Unexpected test URL: '+url);
  };
  const options={root,listen:false,fetchImpl,now:()=>state.time},provider=createAntigravity(options);
  t.after(()=>{provider.close();fs.rmSync(root,{recursive:true,force:true});});
  const login=async(user='alice')=>{const start=await provider.start(user),url=new URL(start.url);await provider.finish(user,REDIRECT+'?state='+url.searchParams.get('state')+'&code=fixture-code');return url;};
  return {provider,state,root,options,login};
}
test('OAuth validates PKCE/state/redirect/user/replay and stores only server-side credentials',async t=>{
  const {provider:p,state,root,login,options}=fixture(t);
  const start=await p.start('alice'),url=new URL(start.url),s=url.searchParams.get('state');
  assert.equal(start.automatic,false);assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  const callback=REDIRECT+'?state='+s+'&code=test';
  await assert.rejects(p.finish('bob',callback),/过期/);
  for(const bad of [callback.replace(s,'wrong'),callback.replace('localhost','evil.test'),callback+'&code=duplicate',callback+'#fragment'])await assert.rejects(p.finish('alice',bad));
  assert.equal(state.requests.length,0);
  await p.finish('alice',callback);
  const params=new URLSearchParams(state.requests[0].options.body),verifier=params.get('code_verifier');
  assert.notEqual(verifier,s);assert.equal(crypto.createHash('sha256').update(verifier).digest('base64url'),url.searchParams.get('code_challenge'));
  assert.equal(params.get('redirect_uri'),REDIRECT);
  await assert.rejects(p.finish('alice',callback),/过期/);
  assert.equal(fs.statSync(path.join(root,'.alongside-antigravity.json')).mode&0o777,0o600);
  assert.ok(!JSON.stringify(p.status('alice')).includes('fixture-secret'));
  assert.equal(p.status('bob').connected,false);
  const restored=createAntigravity(options);try{assert.equal(restored.status('alice').connected,true);}finally{restored.close();}
  await login('bob');p.logout('alice');assert.equal(p.status('bob').connected,true);assert.equal(p.status('alice').connected,false);
});
test('pending authorization expires and logout fences an in-flight exchange',async t=>{
  const {provider:p,state}=fixture(t);let release;
  let u=new URL((await p.start('alice')).url),callback=REDIRECT+'?state='+u.searchParams.get('state')+'&code=x';
  state.time+=600001;await assert.rejects(p.finish('alice',callback),/过期/);
  assert.equal(p.status('alice').pending,false);
  u=new URL((await p.start('alice')).url);callback=REDIRECT+'?state='+u.searchParams.get('state')+'&code=x';
  state.override=async url=>{if(url.includes('/token'))await new Promise(r=>release=r);};
  const finishing=p.finish('alice',callback);await new Promise(r=>setImmediate(r));p.logout('alice');release();
  await assert.rejects(finishing,/取消|切换/);assert.equal(p.status('alice').connected,false);
});
test('loopback callback validates host/state and occupied ports fall back to manual OAuth',async t=>{
  const {options}=fixture(t),receiver=createAntigravity({...options,listen:true});t.after(()=>receiver.close());
  const start=await receiver.start('alice');
  if(!start.automatic){t.skip('loopback port already owned by another application; manual fallback returned');return;}
  const second=createAntigravity({...options,listen:true});t.after(()=>second.close());
  assert.equal((await second.start('bob')).automatic,false);
  const state=new URL(start.url).searchParams.get('state');
  assert.equal((await fetch(REDIRECT+'?state=wrong&code=test')).status,400);
  // Node fetch normalizes Host; use raw HTTP to actually test an untrusted Host.
  const badHost=await new Promise((resolve,reject)=>require('node:http').get(REDIRECT+'?state='+state+'&code=test',{headers:{Host:'evil.test:51121'}},r=>{r.resume();resolve(r.statusCode);}).on('error',reject));
  assert.equal(badHost,400);
  const response=await fetch(REDIRECT+'?state='+state+'&code=test');
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.ok(!(await response.text()).includes('fixture-secret'));
  assert.equal(receiver.status('alice').connected,true);
  assert.equal((await fetch(REDIRECT+'?state='+state+'&code=test')).status,400);
});
test('refresh is single-flight and cannot resurrect a disconnected account',async t=>{
  const {provider:p,state,login}=fixture(t);await login();state.time+=3600000;
  let release,entered;const ready=new Promise(r=>entered=r);
  state.override=async(url,o)=>{if(url.includes('/token')){entered();await new Promise(r=>release=r);}};
  const a=p.models('alice'),b=p.models('alice');await ready;p.logout('alice');release();
  const results=await Promise.allSettled([a,b]);assert.ok(results.every(r=>r.status==='rejected'));assert.equal(state.refreshes,1);assert.equal(p.status('alice').connected,false);
});
test('failed refresh hides upstream bodies, marks login invalid, never returns bridge 401',async t=>{
  const {provider:p,state,login}=fixture(t);await login();state.time+=3600000;
  state.override=async url=>url.includes('/token')?json({secret:'DO-NOT-LEAK'},400):null;
  await assert.rejects(p.models('alice'),e=>e.status===502&&!e.message.includes('DO-NOT-LEAK'));
  assert.equal(p.status('alice').needsLogin,true);
});
test('Gemini JSON Schema and native tool thought signatures round-trip; legacy history stays text',()=>{
  const schema={type:'object',properties:{value:{type:['string','null']}},required:['value'],additionalProperties:false};
  const tc={id:'call1',type:'function',function:{name:'read_workspace',arguments:'{}'},extra_content:{google:{thought_signature:'signed-fixture'}}};
  const body={messages:[{role:'system',content:'system'},{role:'user',content:'read'},{role:'assistant',content:null,tool_calls:[tc]},{role:'tool',tool_call_id:'call1',content:'{"ok":true}'}],tools:[{type:'function',function:{name:'read_workspace',parameters:schema}}]};
  const req=buildRequest(body,'project',model).request;
  assert.deepEqual(req.tools[0].functionDeclarations[0].parametersJsonSchema,schema);
  assert.equal(req.contents[1].parts[0].thoughtSignature,'signed-fixture');assert.equal(req.contents[2].parts[0].functionResponse.name,'read_workspace');
  delete tc.extra_content;const legacy=buildRequest(body,'project',model).request;
  assert.ok(legacy.contents[1].parts[0].text.includes('历史工具调用'));assert.ok(legacy.contents[2].parts[0].text.includes('历史工具结果'));
  assert.throws(()=>buildRequest({messages:[{role:'user',content:[{type:'image_url'}]}]},'p',model),/图片/);
  assert.deepEqual(catalog({models:{'gemini-text':{},'gemini-image':{},'claude':{},'gemini-invalid':null}}).map(m=>m.id),['gemini-text']);
});
test('native streaming handles split UTF-8, hidden thought, tools and final EOF frame',async t=>{
  const {provider:p,state,login}=fixture(t);await login();
  state.stream=frame({content:{parts:[{text:'private reasoning',thought:true},{text:'中文回复'}]}})+frame({content:{parts:[{functionCall:{name:'read_workspace',args:{}},thoughtSignature:'signature'},{functionCall:{name:'read_note',args:{title:'中文'}}}]},finishReason:'STOP'}).trimEnd();
  const chunks=[],response=await p.generate('alice',{model:model.id,messages:[{role:'user',content:'hi'}]},{onChunk:c=>chunks.push(c)});
  assert.equal(response.choices[0].message.content,'中文回复');assert.equal(response.choices[0].finish_reason,'tool_calls');
  const calls=response.choices[0].message.tool_calls;assert.equal(calls[0].extra_content.google.thought_signature,'signature');assert.deepEqual(calls[1].extra_content.google,{});
  assert.equal(response.choices[0].message.reasoning_content,'private reasoning');
  assert.equal(chunks.map(c=>c.choices[0].delta.reasoning_content||'').join(''),'private reasoning');
  assert.ok(chunks.every(c=>!c.choices[0].delta.content?.includes('private reasoning')));
  const native=JSON.parse(state.requests.find(r=>r.url.includes('streamGenerateContent')).options.body);assert.equal(native.project,'fixture-project');assert.equal(native.model,model.id);
  await assert.rejects(p.generate('alice',{model:'gemini-unavailable',messages:[]}),/可用列表/);
});
test('text headers have their own timeout while streaming bodies stay active',async t=>{
  const {provider:p,state,login}=fixture(t);await login();
  const bytes=new TextEncoder().encode(frame({content:{parts:[{text:'慢流回复'}]},finishReason:'STOP'}));
  let bodyCancelled=false;
  state.override=async url=>{
    if(!url.includes('streamGenerateContent'))return null;
    return new Response(new ReadableStream({
      async pull(controller){
        await new Promise(resolve=>setTimeout(resolve,80));
        controller.enqueue(bytes);
        controller.close();
      },
      cancel(){bodyCancelled=true;}
    }));
  };
  const result=await p.generate('alice',{model:model.id,messages:[{role:'user',content:'slow'}]},{headerTimeoutMs:20});
  assert.equal(result.choices[0].message.content,'慢流回复');
  assert.equal(bodyCancelled,false);

  state.override=(url,options)=>{
    if(!url.includes('streamGenerateContent'))return Promise.resolve(null);
    return new Promise((_,reject)=>{
      options.signal?.addEventListener('abort',()=>reject(options.signal.reason),{once:true});
    });
  };
  const pending=p.generate('alice',{model:model.id,messages:[{role:'user',content:'headers'}]},{headerTimeoutMs:20});
  await assert.rejects(pending,e=>e.status===504&&e.message==='模型响应超时，请重试。');
});
test('truncated/error/safety-blocked streams cannot masquerade as completed answers',async t=>{
  const {provider:p,state,login}=fixture(t);await login();
  for(const stream of [frame({content:{parts:[{text:'partial'}]}}),'data: {"error":{"message":"secret"}}\n\n',frame({finishReason:'SAFETY'}),'data: invalid\n\n']){
    state.stream=stream;await assert.rejects(p.generate('alice',{model:model.id,messages:[{role:'user',content:'hi'}]}),e=>!e.message.includes('secret'));
  }
  const ctrl=new AbortController();ctrl.abort(new Error('stopped'));
  await assert.rejects(p.generate('alice',{model:model.id,messages:[{role:'user',content:'hi'}]},{signal:ctrl.signal}),/stopped/);
});
test('Google safety finish and prompt refusal preserve a typed content-blocked error',async t=>{
  const {provider:p,state,login}=fixture(t);await login();
  for(const stream of [frame({finishReason:'SAFETY'}),'data: '+JSON.stringify({response:{promptFeedback:{blockReason:'PROHIBITED_CONTENT'}}})+'\n\n']){
    state.stream=stream;await assert.rejects(p.generate('alice',{model:model.id,messages:[{role:'user',content:'fixture'}]}),e=>e.code==='CONTENT_BLOCKED'&&e.status===422);
  }
});
test('image wire request fixes the exact model, preserves prompt/ratio and validates inputs',()=>{
  const p=buildImageRequest(' 中文插画 ','project','16:9');
  assert.equal(p.model,IMAGE_MODEL);assert.equal(p.request.contents[0].parts[0].text,'中文插画');
  assert.deepEqual(p.request.generationConfig,{imageConfig:{aspectRatio:'16:9'},candidateCount:1});
  for(const prompt of ['',null,'x'.repeat(8001)])assert.throws(()=>buildImageRequest(prompt,'p'));
  assert.throws(()=>buildImageRequest('a','p','invalid'));
  assert.equal(imageDataUrl({mimeType:'image/png',data:PNG}),'data:image/png;base64,'+PNG);
  for(const p of [{mimeType:'image/svg+xml',data:PNG},{mimeType:'image/png',data:Buffer.from('<script>x</script>').toString('base64')},{mimeType:'image/png',data:'!INVALID!'}])assert.throws(()=>imageDataUrl(p));
});
test('image generation uses separate catalog and original OAuth account with no other model fallback',async t=>{
  const {provider:p,state,login}=fixture(t);await login();
  state.stream=frame({content:{parts:[{text:'hidden',thought:true},{inlineData:{mimeType:'image/png',data:PNG}}]},finishReason:'STOP'}).trimEnd();
  const result=await p.generateImage('alice','生成一张画',{aspectRatio:'3:2'});
  assert.equal(result.model,IMAGE_MODEL);assert.ok(result.dataUrl.endsWith(PNG));
  const requests=state.requests.filter(r=>r.url.includes('streamGenerateContent'));assert.equal(requests.length,1);
  const body=JSON.parse(requests[0].options.body);assert.equal(body.model,IMAGE_MODEL);assert.equal(body.project,'fixture-project');assert.equal(body.request.generationConfig.imageConfig.aspectRatio,'3:2');
  assert.ok(!(await p.models('alice')).some(m=>m.id===IMAGE_MODEL));
  await assert.rejects(p.generateImage('unconnected','a'),/登录/);
  state.override=async url=>url.includes('streamGenerateContent')?json({secret:'NEVER-LEAK'},429):null;
  await assert.rejects(p.generateImage('alice','quota'),e=>e.status===429&&!e.message.includes('NEVER-LEAK'));
  assert.equal(state.requests.filter(r=>r.url.includes('streamGenerateContent')).length,2);
});
test('image missing in catalog fails closed without trying pro/image-01 or executing generation',async t=>{
  const {provider:p,state,login}=fixture(t);await login();state.override=async url=>url.includes('fetchAvailableModels')?json({models:{'gemini-3-pro-image':{}}}):null;
  await assert.rejects(p.generateImage('alice','test'),e=>e.status===403&&e.message.includes(IMAGE_MODEL));
  assert.ok(!state.requests.some(r=>r.url.includes('streamGenerateContent')));
});
test('text model marks only explicit rate-limit rejection safe for bounded task retry',async t=>{
  const {provider:p,state,login}=fixture(t);await login();
  for(const status of [429,503]){
    state.override=async url=>url.includes('streamGenerateContent')?json({secret:'NEVER-LEAK'},status):null;
    await assert.rejects(p.generate('alice',{model:model.id,messages:[{role:'user',content:'test'}]}),e=>e.retrySafe===(status===429)&&!e.message.includes('NEVER-LEAK'));
  }
});
test('one image at a time per Google account, logout invalidates pending output and releases gate',async t=>{
  const {provider:p,state,login}=fixture(t);await login();await login('bob');let release,entered;
  const ready=new Promise(r=>entered=r);
  state.override=async url=>{if(url.includes('streamGenerateContent')){entered();await new Promise(r=>release=r);}};
  state.stream=frame({content:{parts:[{inlineData:{mimeType:'image/png',data:PNG}}]},finishReason:'STOP'});
  const first=p.generateImage('alice','first');await ready;
  await assert.rejects(p.generateImage('bob','second'),e=>e.status===409&&e.message.includes('正在生成'));
  p.logout('alice');release();await assert.rejects(first,/取消|切换/);
  state.override=null;assert.ok((await p.generateImage('bob','after')).dataUrl.endsWith(PNG));
});
test('image parser rejects truncation, text-only and safety/errors; abort cancels a stalled reader',async()=>{
  for(const stream of [frame({content:{parts:[{inlineData:{mimeType:'image/png',data:PNG}}]}}),frame({content:{parts:[{text:'no image'}]},finishReason:'STOP'}),frame({finishReason:'SAFETY'}),'data: {"error":{"message":"secret"}}\n\n'])await assert.rejects(collectImage(new Response(stream),new AbortController().signal),e=>!e.message.includes('secret'));
  const ctrl=new AbortController();let cancelled=false;
  const pending=collectImage(new Response(new ReadableStream({cancel(){cancelled=true;}})),ctrl.signal);
  ctrl.abort(new Error('cancel image'));await assert.rejects(pending,/cancel image/);assert.equal(cancelled,true);
});
test('thinking effort defaults to omission and maps explicit levels to Pi native budgets',()=>{
  const body={messages:[{role:'user',content:'reason'}]};
  assert.deepEqual(buildRequest(body,'p',model).request.generationConfig.thinkingConfig,{includeThoughts:true});
  for(const [effort,budget]of [['low',1000],['medium',4000],['high',-1]])assert.deepEqual(buildRequest({...body,reasoning_effort:effort},'p',model).request.generationConfig.thinkingConfig,{includeThoughts:true,thinkingBudget:budget});
  const pro={...model,id:'gemini-pro-agent',maxTokens:16384};
  assert.equal(buildRequest({...body,reasoning_effort:'high'},'p',pro).request.generationConfig.thinkingConfig.thinkingBudget,10001);
  assert.equal(buildRequest({...body,reasoning_effort:'high',max_tokens:4096},'p',pro).request.generationConfig.thinkingConfig.thinkingBudget,4095);
  assert.throws(()=>buildRequest({...body,reasoning_effort:'invalid'},'p',model),/思考等级/);
  assert.equal(buildImageRequest('draw','p').request.generationConfig.thinkingConfig,undefined);
});
test('thinking runtime selection stays within the selected family and advertised catalog',()=>{
  const models=[
    {id:'gemini-3.8-flash-low',name:'Gemini 3.8 Flash (Low)'},
    {id:'gemini-3.8-flash-high',name:'Gemini 3.8 Flash (High)'},
    {id:'gemini-3.1-pro-low',name:'Gemini 3.1 Pro (Low)'},
    {id:'gemini-3.1-pro-high',name:'Gemini 3.1 Pro (High)'},
    {id:'gemini-pro-agent',name:'Gemini 3.1 Pro (High)'},
  ];
  assert.deepEqual(thinkingEfforts(models,models[0]),['low','high']);
  assert.equal(resolveThinkingModel(models,models[0].id,'high').id,models[1].id);
  assert.equal(resolveThinkingModel(models,models[0].id,undefined).id,models[0].id);
  assert.equal(resolveThinkingModel(models,models[2].id,'high').id,'gemini-pro-agent');
  assert.throws(()=>resolveThinkingModel(models,models[0].id,'medium'),/不支持/);
  assert.throws(()=>resolveThinkingModel(models,models[0].id,'invalid'),/无效/);
  assert.equal(resolveThinkingModel(models,'gemini-missing','high'),undefined);
});

test('wire fingerprint and session-stable trajectory labels (agy CLI 1.2.4 alignment)',()=>{
  const single={messages:[{role:'user',content:'hi'}]};
  const multi={messages:[{role:'user',content:'hi'},{role:'assistant',content:'yo'},{role:'user',content:'again'}]};
  // No session key: fresh random ids per request.
  const a=buildRequest(multi,'p',model),b=buildRequest(multi,'p',model);
  assert.notEqual(a.request.labels.trajectory_id,b.request.labels.trajectory_id);
  assert.ok(!('last_execution_id' in buildRequest(single,'p',model,'alongside:s1').request.labels));
  // Same session key: stable trajectory, conversation, and derived execution id on follow-up turns.
  const c=buildRequest(multi,'p',model,'alongside:s1'),d=buildRequest(multi,'p',model,'alongside:s1');
  assert.equal(c.request.labels.trajectory_id,d.request.labels.trajectory_id);
  assert.equal(c.requestId.split('/')[1],d.requestId.split('/')[1]);
  assert.ok('last_execution_id' in c.request.labels);
  assert.equal(c.request.labels.last_execution_id,stableUuid('antigravity:exec:'+c.request.labels.trajectory_id+':'+(c.request.contents.length-1)));
  assert.equal(c.request.labels.last_step_index,String(c.request.contents.length-1));
  assert.equal(c.request.labels.request_id,c.request.labels.trajectory_id+'-'+multi.messages.filter(m=>m.role==='assistant').length);
});

test('Google 只发 [DONE] 而不发 finishReason 时，已有完整内容按 stop 接受',async t=>{
  const {provider:p,state,login}=fixture(t);await login();
  state.stream=frame({content:{parts:[{text:'完整回复'}]}})+'data: [DONE]\n\n';
  const result=await p.generate('alice',{model:model.id,messages:[{role:'user',content:'hi'}]});
  assert.equal(result.choices[0].message.content,'完整回复');
  assert.equal(result.choices[0].finish_reason,'stop');
});
