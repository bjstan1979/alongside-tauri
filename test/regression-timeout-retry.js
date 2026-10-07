'use strict';
/* 回归：工具后续模型请求超时自动重试（用户事故：agent 已完成 load_note/search_notes
   两步工具，最后一次续聊请求 3 分钟响应头超时 → 回合停在“工具已执行，后续模型请求
   未完成…重发一次通常就好”，用户被迫手点继续）。
   根因：自动重试白名单只有 429 限流；响应头超时不在内。而工具都执行完、结果已在
   历史里，重发续聊请求无任何副作用。
   修复验证：alongside.cfg 可配 timeoutMs（测试压到 1.2s）；第 2 次模型请求挂起触发
   超时 → 自动退避 5s 重发第 3 次 → 收到最终回复，聊天里不出现“后续模型请求未完成”。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-timeout-retry-'));
  for(const f of [...fs.readdirSync(root).filter(f=>/^alongside-.*\.(?:js|css|html)$/.test(f)),'bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),base='http://127.0.0.1:'+port,token='timeout-retry-fixture';
  let child,browser,page;const errors=[];
  try{
    child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    /* timeoutMs=1200：第 2 次请求挂起时由页面端 apiFetch 计时器中止（真实超时路径） */
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test',timeoutMs:1200})));
    let reqCount=0;
    await page.route('**/model/chat/completions',async route=>{
      reqCount++;
      const b=route.request().postDataJSON();
      const respond=async({toolCalls=null,content=null,finish})=>{
        if(b.stream){
          const events=[];
          if(toolCalls)events.push({choices:[{delta:{tool_calls:toolCalls.map((tc,i)=>({index:i,...tc}))},finish_reason:null}]});
          if(content)events.push({choices:[{delta:{content},finish_reason:null}]});
          events.push({choices:[{delta:{},finish_reason:finish}]});
          await route.fulfill({contentType:'text/event-stream',body:events.map(e=>'data: '+JSON.stringify(e)).join('\n\n')+'\n\ndata: [DONE]\n\n'});
        }else{
          await route.fulfill({json:{choices:[{message:{role:'assistant',...(toolCalls?{tool_calls:toolCalls}:{content}),},finish_reason:finish}]}});
        }
      };
      if(reqCount===1)await respond({toolCalls:[{id:'tr-1',type:'function',function:{name:'read_workspace',arguments:'{}'}}],finish:'tool_calls'});
      else if(reqCount===2)await new Promise(()=>{});   /* 挂起不响应：触发响应头超时 */
      else await respond({content:'重试后完成。',finish:'stop'});
    });
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await savePreference('review',false);await setEditorHTML('<h1>超时重试</h1><p>正文。</p>');await toolSaveNote(null,true);});
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    await page.locator('#bInput').fill('读一下再回话');await page.locator('#bSend').click();
    /* 1.2s 超时 + 5s 退避 + 重发；留足余量 */
    await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);
        assert.equal(reqCount,3,'应有 3 次模型请求（工具→超时→重试收尾）：'+reqCount);
    const chat=await page.evaluate(()=>document.body.textContent);
    assert.ok(chat.includes('重试后完成。'),'重试后的最终回复应上屏');
    assert.ok(!chat.includes('后续模型请求未完成'),'超时不得再把回合丢给用户手点继续');
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 工具后续请求超时自动重试；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
