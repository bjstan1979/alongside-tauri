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
  let listener,request,posted,runtimeReply={ok:true,page:{title:'资料',blocks:[{type:'p',text:'正文'}]}};
  const window={addEventListener(type,fn){if(type==='message')listener=fn;},postMessage(value,origin){posted={value,origin};}};
  const chrome={runtime:{async sendMessage(value){request=value;return runtimeReply;}}};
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
  runtimeReply=undefined;
  await listener({source:window,origin:'https://192.168.0.70:8443',data:{channel:'alongside-current-page-v1',type:'capture',id}});
  assert.equal(posted.value.reply.ok,false);
  assert.match(posted.value.reply.error,/扩展后台没有回应/);
});

test('current-page background enforces sender and target tab boundaries',async()=>{
  let listener,executions=0,queried=0;
  let target='https://example.test/protected';
  const chrome={
    runtime:{onMessage:{addListener(fn){listener=fn;}}},
    storage:{session:{async get(){return {};},async set(){}}},
    windows:{onFocusChanged:{addListener(){}},async getLastFocused(options){assert.deepEqual([...options.windowTypes],['normal']);return {id:7};}},
    tabs:{async query(options){queried++;assert.equal(options.windowId,7);return [{id:9,url:target}];}},
    scripting:{async executeScript(options){executions++;assert.equal(options.target.tabId,9);assert.equal(typeof options.func,'function');return [{result:{title:'资料',url:target,blocks:[{type:'p',text:'正文'}]}}];}}
  };
  vm.runInNewContext(fs.readFileSync(path.join(root,'browser-companion/background.js'),'utf8'),{chrome,URL});
  const ask=sender=>new Promise(resolve=>{
    const keep=listener({type:'capture-current-page'},sender,resolve);
    if(keep!==true)resolve(undefined);
  });
  const denied=await ask({url:'https://other.example/alongside-notes.html'});
  assert.equal(denied.ok,false);assert.match(denied.error,/允许清单/);
  assert.equal(queried,0);
  const sender={url:'https://192.168.0.70:8443/alongside-notes.html'};
  assert.equal((await ask(sender)).ok,true);
  assert.equal(executions,1);
  assert.equal((await ask({url:'https://192.168.0.70:8443/'})).ok,true);
  assert.equal(executions,2);
  assert.equal((await ask({url:'http://localhost:8787/'})).ok,true);
  assert.equal(executions,3);
  assert.equal((await ask({tab:{url:sender.url}})).ok,true);
  assert.equal(executions,4);
  target='https://192.168.0.70:8443/alongside-notes.html';
  const own=await ask(sender);assert.equal(own.ok,false);assert.match(own.error,/当前标签页是并肩/);
  assert.equal(executions,4);
  target='chrome://settings/';
  const browserPage=await ask(sender);assert.equal(browserPage.ok,false);assert.equal(executions,4);
});

test('current-page background skips PiP and uses the last selected real browser window',async()=>{
  let listener,focusListener,focusedWindow=99,executedTab=null,storedWindowId=null,pipQueryFails=false;
  const tabs=new Map([
    [99,{id:99,url:'about:blank'}],
    [7,{id:9,url:'http://localhost:8787/'}],
    [8,{id:10,url:'https://www.baidu.com/'}]
  ]);
  const chrome={
    runtime:{onMessage:{addListener(fn){listener=fn;}}},
    storage:{session:{async get(){return {lastBrowserWindowId:storedWindowId};},async set(value){storedWindowId=value.lastBrowserWindowId;}}},
    windows:{onFocusChanged:{addListener(fn){focusListener=fn;}},async getLastFocused(){return {id:focusedWindow};}},
    tabs:{async query({active,windowId}){assert.equal(active,true);if(windowId===99&&pipQueryFails)throw new Error('No window with id 99');return tabs.has(windowId)?[tabs.get(windowId)]:[];}},
    scripting:{async executeScript({target}){executedTab=target.tabId;return [{result:{title:'百度',url:'https://www.baidu.com/',blocks:[{type:'p',text:'正文'}]}}];}}
  };
  vm.runInNewContext(fs.readFileSync(path.join(root,'browser-companion/background.js'),'utf8'),{chrome,URL});
  const ask=sender=>new Promise(resolve=>assert.equal(listener({type:'capture-current-page'},sender,resolve),true));
  const sender={url:'http://localhost:8787/',tab:{windowId:7}};
  // A restarted worker can use the opener's active tab without focus history.
  tabs.set(7,{id:11,url:'https://www.baidu.com/'});
  assert.equal((await ask(sender)).ok,true);
  assert.equal(executedTab,11);
  // A focus event from the target browser window precedes the PiP click.
  tabs.set(7,{id:9,url:'http://localhost:8787/'});
  await focusListener(8);
  await focusListener(99);
  assert.equal(storedWindowId,8);
  // The MV3 worker can sleep while the user reads. Session state survives it.
  vm.runInNewContext(fs.readFileSync(path.join(root,'browser-companion/background.js'),'utf8'),{chrome,URL});
  assert.equal((await ask(sender)).ok,true);
  assert.equal(executedTab,10);
  pipQueryFails=true;
  assert.equal((await ask(sender)).ok,true);
  assert.equal(executedTab,10);
  // Do not silently capture the older page if a real internal tab is focused.
  focusedWindow=8;
  tabs.set(8,{id:12,url:'chrome://extensions/'});
  const denied=await ask(sender);
  assert.equal(denied.ok,false);
  assert.match(denied.error,/不是普通网页/);
  assert.equal(executedTab,10);
});
