'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {createAntigravity,buildRequest,catalog,REDIRECT}=require('../alongside-antigravity');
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
    if(url.includes('fetchAvailableModels'))return json({models:{'gemini-fixture':{displayName:'Gemini Fixture',model:'MODEL_GEMINI',maxOutputTokens:4096},'claude-fixture':{displayName:'not Google'},'gemini-image':{}}});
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
  assert.throws(()=>buildRequest({messages:[{role:'user',content:[{type:'image_url'}]}]},'p',model),/文字/);
  assert.deepEqual(catalog({models:{'gemini-text':{},'gemini-image':{},'claude':{},'gemini-invalid':null}}).map(m=>m.id),['gemini-text']);
});
test('native streaming handles split UTF-8, hidden thought, tools and final EOF frame',async t=>{
  const {provider:p,state,login}=fixture(t);await login();
  state.stream=frame({content:{parts:[{text:'private reasoning',thought:true},{text:'中文回复'}]}})+frame({content:{parts:[{functionCall:{name:'read_workspace',args:{}},thoughtSignature:'signature'},{functionCall:{name:'read_note',args:{title:'中文'}}}]},finishReason:'STOP'}).trimEnd();
  const chunks=[],response=await p.generate('alice',{model:model.id,messages:[{role:'user',content:'hi'}]},{onChunk:c=>chunks.push(c)});
  assert.equal(response.choices[0].message.content,'中文回复');assert.equal(response.choices[0].finish_reason,'tool_calls');
  const calls=response.choices[0].message.tool_calls;assert.equal(calls[0].extra_content.google.thought_signature,'signature');assert.deepEqual(calls[1].extra_content.google,{});
  assert.ok(!JSON.stringify(chunks).includes('private reasoning'));
  const native=JSON.parse(state.requests.find(r=>r.url.includes('streamGenerateContent')).options.body);assert.equal(native.project,'fixture-project');assert.equal(native.model,model.id);
  await assert.rejects(p.generate('alice',{model:'gemini-unavailable',messages:[]}),/可用列表/);
});
test('truncated/error/safety-blocked streams cannot masquerade as completed answers',async t=>{
  const {provider:p,state,login}=fixture(t);await login();
  for(const stream of [frame({content:{parts:[{text:'partial'}]}}),'data: {"error":{"message":"secret"}}\n\n',frame({finishReason:'SAFETY'}),'data: invalid\n\n']){
    state.stream=stream;await assert.rejects(p.generate('alice',{model:model.id,messages:[{role:'user',content:'hi'}]}),e=>!e.message.includes('secret'));
  }
  const ctrl=new AbortController();ctrl.abort(new Error('stopped'));
  await assert.rejects(p.generate('alice',{model:model.id,messages:[{role:'user',content:'hi'}]},{signal:ctrl.signal}),/stopped/);
});
