const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'..');

test('current-page extension only accepts Alongside messages and never receives a token',async()=>{
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'browser-companion/manifest.json'),'utf8'));
  assert.ok(manifest.content_scripts[0].matches.includes('https://192.168.0.70:8443/*'));
  assert.ok(!manifest.permissions.includes('cookies'));
  let listener,request,posted;
  const window={addEventListener(type,fn){if(type==='message')listener=fn;},postMessage(value,origin){posted={value,origin};}};
  const chrome={runtime:{async sendMessage(value){request=value;return {ok:true,page:{title:'资料',blocks:[{type:'p',text:'正文'}]}};}}};
  const source=fs.readFileSync(path.join(root,'browser-companion/alongside.js'),'utf8');
  vm.runInNewContext(source,{window,chrome,location:{origin:'https://192.168.0.70:8443'}});
  const id='11111111-1111-4111-8111-111111111111';
  await listener({source:window,origin:'https://other.example',data:{channel:'alongside-current-page-v1',type:'capture',id}});
  assert.equal(request,undefined);
  await listener({source:window,origin:'https://192.168.0.70:8443',data:{channel:'alongside-current-page-v1',type:'capture',id,token:'must-not-leave'}});
  assert.deepEqual({...request},{type:'capture-current-page'});
  assert.equal(posted.origin,'https://192.168.0.70:8443');
  assert.equal(posted.value.id,id);
  assert.equal(JSON.stringify(posted.value).includes('must-not-leave'),false);
});

test('current-page background enforces sender and target tab boundaries',async()=>{
  let listener,executions=0,queried=0;
  let target='https://example.test/protected';
  const chrome={
    runtime:{onMessage:{addListener(fn){listener=fn;}}},
    windows:{async getLastFocused(options){assert.deepEqual([...options.windowTypes],['normal']);return {id:7};}},
    tabs:{async query(options){queried++;assert.equal(options.windowId,7);return [{id:9,url:target}];}},
    scripting:{async executeScript(options){executions++;assert.equal(options.target.tabId,9);assert.equal(typeof options.func,'function');return [{result:{title:'资料',url:target,blocks:[{type:'p',text:'正文'}]}}];}}
  };
  vm.runInNewContext(fs.readFileSync(path.join(root,'browser-companion/background.js'),'utf8'),{chrome,URL});
  const ask=sender=>new Promise(resolve=>{
    const keep=listener({type:'capture-current-page'},sender,resolve);
    if(keep!==true)resolve(undefined);
  });
  assert.equal(await ask({url:'https://other.example/alongside-notes.html'}),undefined);
  assert.equal(queried,0);
  const sender={url:'https://192.168.0.70:8443/alongside-notes.html'};
  assert.equal((await ask(sender)).ok,true);
  assert.equal(executions,1);
  target='https://192.168.0.70:8443/alongside-notes.html';
  const own=await ask(sender);assert.equal(own.ok,false);assert.match(own.error,/当前标签页是并肩/);
  assert.equal(executions,1);
  target='chrome://settings/';
  const browserPage=await ask(sender);assert.equal(browserPage.ok,false);assert.equal(executions,1);
});
