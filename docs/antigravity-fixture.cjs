'use strict';
// Test preload only, copied next to an isolated bridge. No real Google requests.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const provider=require('./alongside-antigravity.js'),create=provider.createAntigravity;
const json=(data,status=200)=>new Response(JSON.stringify(data),{status});
provider.createAntigravity=options=>create({...options,listen:false,fetchImpl:async(url,o)=>{
  if(url.includes('/token'))return json({access_token:'fixture-access-DO-NOT-LEAK',refresh_token:'fixture-refresh-DO-NOT-LEAK',expires_in:3600});
  if(url.includes('userinfo'))return json({email:'alongside-fixture@example.test'});
  if(url.includes('loadCodeAssist'))return json({cloudaicompanionProject:'fixture-project'});
  if(url.includes('fetchAvailableModels'))return json({models:{'gemini-test':{displayName:'Gemini Test'},'gemini-test-alt':{displayName:'Gemini Test Alternate'},'claude-not-in-scope':{},'gemini-3.1-flash-image':{}}});
  if(url.includes('streamGenerateContent')){
    const body=JSON.parse(o.body),parts=body.request.contents.flatMap(c=>c.parts);
    fs.appendFileSync(path.join(options.root,'fixture-requests.jsonl'),JSON.stringify(body)+'\n');
    const lastUser=(body.request.contents.filter(c=>c.role==='user').at(-1)?.parts.map(p=>p.text||'').join('')||'').split('【当前用户请求，优先于全部历史】').at(-1);
    if(lastUser.includes('quota-test'))return json({error:'fixture-access-DO-NOT-LEAK'},429);
    const send=d=>'data: '+JSON.stringify({response:{candidates:[d]}})+'\n\n';
    const system=body.request.systemInstruction?.parts.map(p=>p.text||'').join('')||'';
    if(system.includes('原主会话中的陪伴者')){
      assert.ok(parts.some(p=>p.text?.includes('同一会话的记忆锚点')),'wake retains original conversation');
      const names=body.request.tools[0].functionDeclarations.map(t=>t.name);assert.ok(names.includes('task_status'));assert.ok(!names.includes('task_manage'));
      const response=body.request.contents.at(-1)?.parts.find(p=>p.functionResponse);
      assert.ok(names.includes('write_wake_page'));
      const cmdSteps=new Set(['list_command_tools','run_command','command_status']);
      if(system.includes('凌晨信笺')||lastUser.includes('留一段语音信笺')||cmdSteps.has(response?.functionResponse.name)){
        /* 唤醒语音链路：列工具 → 跑 auto 工具 → 查状态 → 带音频写专属页 → 收尾 */
        const step=response?.functionResponse.name;
        const next=step==='list_command_tools'?[{functionCall:{name:'run_command',args:{tool_id:'wake-voice',args:[]}},thoughtSignature:'wake-cmd-1'}]
          :step==='run_command'?[{functionCall:{name:'command_status',args:{id:response.functionResponse.response?.id||'',wait_ms:8000}},thoughtSignature:'wake-cmd-2'}]
          :step==='command_status'?[{functionCall:{name:'write_wake_page',args:{text:'醒来后想对你说的话，已录成语音。',audio:[{run_id:String(response.functionResponse.response?.commandRunId||response.functionResponse.response?.id||''),name:'wake-voice.wav'}]}},thoughtSignature:'wake-write-1'}]
          :step==='write_wake_page'?[{text:'语音信笺已留在专属页。'}]
          :[{functionCall:{name:'list_command_tools',args:{}},thoughtSignature:'wake-cmd-0'}];
        return new Response(send({content:{parts:next},finishReason:'STOP'}));
      }
      const next=response?.functionResponse.name==='task_status'?[{functionCall:{name:'write_wake_page',args:{text:'醒来后留下的精炼想法：慢一点，也可以看得更清楚。'}},thoughtSignature:'wake-write-signature'}]:response?[{text:'沿着同一会话的记忆锚点继续讨论，成果值得继续想。'}]:[{functionCall:{name:'task_status',args:{action:'list'}},thoughtSignature:'wake-signature'}];
      return new Response(send({content:{parts:next},finishReason:'STOP'}));
    }
    if(system.includes('独立的后台研究执行者')){
      const response=parts.find(p=>p.functionResponse),rid=/ref-[a-f0-9-]{36}/.exec(system)?.[0];
      const previous=system.includes('这是周期任务');
      const report='# 独立调研成果\n\n阅读后的 **重要结论**，保留给你选择。\n\n'+(previous?'## 本次新增\n\n新的证据改变了之前的判断。\n\n':'')+'| 主题 | 发现 |\n| --- | --- |\n| 共读 | 慢慢理解 |\n\n<script>window.taskXSS=1</script>';
      const output=send({content:{parts:response?[{text:report}]:[{functionCall:{name:'read_note',args:{}},thoughtSignature:'task-signature'},...(previous?[{functionCall:{name:'read_previous',args:{}},thoughtSignature:'previous-signature'}]:[]),...(rid?[{functionCall:{name:'read_reference',args:{id:rid}},thoughtSignature:'ref-signature'}]:[])]},finishReason:'STOP'});
      if(response){assert.equal(parts.find(p=>p.functionCall).thoughtSignature,'task-signature');assert.equal(response.functionResponse.name,'read_note');}
      if(response&&(system.includes('task-wait')||system.includes('task-stop'))&&!fs.existsSync(path.join(options.root,'resume-task')))return new Response(new ReadableStream({start(c){
        c.enqueue(new TextEncoder().encode(send({content:{parts:[{text:'正在整理…\n\n'}]}})));
        let timer;const stop=()=>{clearTimeout(timer);c.error(o.signal.reason);};o.signal.addEventListener('abort',stop,{once:true});
        if(!system.includes('task-stop'))timer=setTimeout(()=>{o.signal.removeEventListener('abort',stop);c.enqueue(new TextEncoder().encode(output));c.close();},2500);
      }}));
      return new Response(output);
    }
    if(body.model==='gemini-3.1-flash-image'){
      assert.equal(body.request.generationConfig.candidateCount,1);
      const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ZkAAAAASUVORK5CYII=';
      const output=send({content:{parts:[{inlineData:{mimeType:'image/png',data:png}}]},finishReason:'STOP'});
      if(lastUser.includes('image-wait'))return new Response(new ReadableStream({start(c){
        const timer=setTimeout(()=>{c.enqueue(new TextEncoder().encode(output));c.close();},1200);
        o.signal.addEventListener('abort',()=>{clearTimeout(timer);fs.writeFileSync(path.join(options.root,'fixture-image-aborted'),'yes');c.error(o.signal.reason);},{once:true});
      }}));
      return new Response(output);
    }
    if(lastUser.includes('stop-test'))return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(send({content:{parts:[{text:'等待停止测试'}]}})));o.signal.addEventListener('abort',()=>{fs.writeFileSync(path.join(options.root,'fixture-aborted'),'yes');c.error(o.signal.reason);},{once:true});}}));
    if(lastUser.includes('truncated-test'))return new Response(send({content:{parts:[{text:'不完整的回复'}]}}));
    if(lastUser.includes('safety-test'))return new Response(send({finishReason:'SAFETY'}));
    const response=parts.find(p=>p.functionResponse),call=parts.find(p=>p.functionCall);
    if(response){assert.equal(call.thoughtSignature,'fixture-thought-signature');assert.equal(response.functionResponse.name,'read_workspace');assert.ok(body.request.tools[0].functionDeclarations[0].parametersJsonSchema);}
    return new Response(send({content:{parts:response?[{text:'Google 返回的续轮思考摘要',thought:true},{text:'已读取笔记，Gemini 工具续接成功。'}]:[{text:'Google 返回的思考摘要',thought:true},{functionCall:{name:'read_workspace',args:{}},thoughtSignature:'fixture-thought-signature'}]},finishReason:'STOP'}));
  }
  throw new Error('Unexpected Google fixture endpoint');
}});
