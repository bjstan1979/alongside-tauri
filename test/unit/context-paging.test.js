'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {compact,estimate,budget,wireEstimate,wireMessages,groups,residentSummaryBudget}=require('../../alongside-context.js');
const memory=(i,size=3000)=>({role:'user',content:'IMMUTABLE '+i+' 中'.repeat(size),_context:'raw-'+i,_contextVersion:3});
const pair=id=>[{role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name:'read_context',arguments:'{}'}}]},{role:'tool',tool_call_id:id,content:'recent raw result'}];
const resident=messages=>messages.filter(m=>m._context).reduce((n,m)=>n+wireEstimate(m),0);
const noSummary=()=>assert.fail('paging must not invoke a summary model');
test('50 synthetic memories exceed 270k: disabled control fails 413, paging archives exact oldest memories without summarization',async()=>{
  const memories=Array.from({length:50},(_,i)=>memory(i));
  const recent=[{role:'user',content:'recent raw'},{role:'assistant',content:'recent raw answer'},{role:'user',content:'live question'},...pair('live')];
  const messages=[{role:'system',content:'identity'},...memories,...recent];
  const before=JSON.stringify(messages),archives=[];
  assert.ok(estimate(messages)>270000);
  const options={messages,window:270000,maxOutput:16384,summarize:noSummary};
  await assert.rejects(compact({...options,messages:[messages[0],...memories,...recent.slice(2)],summaryBudget:false,archive:noSummary}),{status:413});
  const out=await compact({...options,archive:async(m,opts)=>{archives.push({m,opts});return 'root-1';}});
  assert.equal(out.calls,0);assert.equal(out.changed,true);
  assert.equal(JSON.stringify(messages),before);
  assert.deepEqual(archives,[{m:memories.slice(0,49),opts:{paging:true,previous:undefined}}]);
  assert.ok(out.messages.includes(memories[49]));
  for(const m of recent)assert.ok(out.messages.includes(m));
  assert.ok(out.messages.includes(messages[0]));groups(out.messages);
  const markers=out.messages.filter(m=>m._contextPaged);assert.equal(markers.length,1);
  assert.equal(markers[0].role,'user');assert.equal(markers[0]._contextVersion,3);
  assert.match(markers[0].content,/not loaded/);assert.match(markers[0].content,/Never assume/);
  assert.match(markers[0].content,/recall_companion.*recall_semantic_companion/);
  assert.match(markers[0].content,/read_context.*root.*next/);
  assert.ok(resident(out.messages)<=residentSummaryBudget(16384,270000));
});
test('repeated paging uses previous flat root and leaves exactly one bounded marker',async()=>{
  const archives=[];const options={summaryBudget:1800,summarize:noSummary,archive:async(m,opts)=>{archives.push({m,opts});return 'root-'+archives.length;}};
  const firstMemories=[memory(0,400),memory(1,400)];
  const first=await compact({...options,messages:firstMemories});
  const added=memory(2,400),messages=[...first.messages,added,{role:'user',content:'current'}],before=JSON.stringify(messages);
  const second=await compact({...options,messages});
  assert.equal(archives.length,2);
  assert.deepEqual(archives[0],{m:[firstMemories[0]],opts:{paging:true,previous:undefined}});
  assert.deepEqual(archives[1],{m:[firstMemories[1]],opts:{paging:true,previous:'root-1'}});
  assert.equal(second.messages.filter(m=>m._contextPaged).length,1);
  assert.equal(second.messages.find(m=>m._contextPaged)._context,'root-2');
  assert.ok(second.messages.includes(added));assert.ok(resident(second.messages)<=1800);
  assert.equal(JSON.stringify(messages),before);
});
test('wire metadata is stripped including memo snapshots and nested tool messages',()=>{
  const m={role:'user',content:'index',_context:'root',_contextVersion:3,_contextPaged:true};
  const expected={role:'user',content:'index'};
  assert.deepEqual(wireMessages([m]),[expected]);assert.equal(wireEstimate(m),estimate(expected));
  m._contextPaged=false;m._context='changed';assert.equal(wireEstimate(m),estimate(expected));
  m.content='different';assert.equal(wireEstimate(m),estimate({role:'user',content:'different'}));
  const nested={...m,content:[{type:'text',text:'nested'}],_contextPaged:true};
  assert.equal(wireEstimate(nested),estimate(wireMessages([nested])[0]));
});
test('empty and under-cap histories are noops; budget defaults to eight percent capped at 12000',async()=>{
  assert.equal(residentSummaryBudget(16384,1000000),12000);
  assert.equal(residentSummaryBudget(16384,100000),Math.floor(budget(16384,100000)*.08));
  for(const messages of [[],[memory(0,10)], [{role:'system',content:'identity'}]]){
    const out=await compact({messages,archive:noSummary,summarize:noSummary});
    assert.equal(out.changed,false);assert.deepEqual(out.messages,messages);
  }
});
test('oversized singleton moves entirely out and tiny impossible locator budget fails closed',async()=>{
  const huge=memory(0,10000),original=JSON.stringify(huge);let archived;
  const out=await compact({messages:[huge],summaryBudget:300,archive:async m=>{archived=m;return 'root';},summarize:noSummary});
  assert.deepEqual(archived,[huge]);assert.equal(out.messages.length,1);assert.ok(out.messages[0]._contextPaged);
  assert.ok(resident(out.messages)<=300);assert.equal(JSON.stringify(huge),original);
  await assert.rejects(compact({messages:[huge],summaryBudget:1,archive:noSummary,summarize:noSummary}),{status:413});
});
test('system memories and summaries embedded in tool units never page, protocol errors precede archive',async()=>{
  const embedded=pair('embedded');embedded[1]._context='raw-tool';embedded[1].content='中'.repeat(1000);
  const system={role:'system',content:'中'.repeat(1000),_context:'identity'};
  const standalone=memory(0,2000);let selected;
  const out=await compact({messages:[system,standalone,{role:'user',content:'live'},...embedded],summaryBudget:500,archive:async m=>{selected=m;return 'root';},summarize:noSummary});
  assert.deepEqual(selected,[standalone]);assert.ok(out.messages.includes(system));
  for(const m of embedded)assert.ok(out.messages.includes(m));groups(out.messages);
  for(const invalid of [[standalone,...pair('broken').slice(0,1)],[standalone,...pair('orphan').slice(1)]]){
    await assert.rejects(compact({messages:invalid,summaryBudget:500,archive:noSummary,summarize:noSummary}),{status:400});
  }
});
test('cancellation before and after paging archive never mutates input',async()=>{
  const messages=[memory(0,2000)],before=JSON.stringify(messages);let calls=0,aborted=false;
  await assert.rejects(compact({messages,summaryBudget:500,ensure:()=>{throw new Error('cancel before');},archive:async()=>{calls++;},summarize:noSummary}),/cancel before/);
  assert.equal(calls,0);
  await assert.rejects(compact({messages,summaryBudget:500,ensure:()=>{if(aborted)throw new Error('cancel after');},archive:async()=>{calls++;aborted=true;return 'root';},summarize:noSummary}),/cancel after/);
  assert.equal(calls,1);assert.equal(JSON.stringify(messages),before);
});
test('newly generated historical memory is paged before the next plan call; raw fallback API stays intact',async()=>{
  const historical={role:'assistant',content:'中'.repeat(40000)};
  const messages=[{role:'user',content:'old'},historical,{role:'user',content:'live'},...pair('live')];
  const archives=[];let calls=0;
  const out=await compact({messages,window:100000,maxOutput:16384,summaryBudget:500,
    archive:async(m,options)=>{archives.push({m,options});return 'root-'+archives.length;},
    summarize:async()=>{calls++;return {choices:[{message:{content:'中'.repeat(500)},finish_reason:'stop'}]};}});
  assert.equal(calls,1);assert.equal(out.calls,1);assert.equal(archives.length,2);
  assert.equal(archives[0].options,undefined);assert.ok(archives[0].m.includes(historical));
  assert.deepEqual(archives[1].options,{paging:true,previous:undefined});
  assert.equal(archives[1].m.length,1);assert.equal(archives[1].m[0]._context,'root-1');
  assert.equal(out.messages.filter(m=>m._contextPaged).length,1);
  assert.ok(resident(out.messages)<=500);assert.ok(out.messages.includes(messages[2]));
});
