'use strict';
/* 历史投影：read_workspace 旧快照瘦身。
   背景：连续写作流每轮一张全页快照（≈2万字），历史里快照只增不减，是 1M 窗口
   频繁触发压缩的主因；而系统提示本就声明历史快照的块 id 一律作废——旧快照
   正文对模型几乎只有负价值。规则：仅保留最近一次快照原文，更早的把 result
   正文替换为省略声明（保留 ok/tool/summary 身份字段，协议结构不变）。 */
const {test}=require('node:test'),assert=require('node:assert/strict');
const {projectHistory}=require('../../alongside-history.js');
const snap=i=>JSON.stringify({ok:true,tool:'read_workspace',summary:'已读取工作区快照',result:'【笔记正文当前全文】第'+i+'轮快照'+('内容'.repeat(2000))});
const row=(id,name,content)=>({id,session:'s',role:'tool',tool_call_id:id,tool_name:name,text:content,meta:'{"epoch":1}',created_at:'2026-09-30 10:00:00'});
const call=(id,name)=>({id,session:'s',role:'assistant',text:'',tool_calls_json:JSON.stringify([{id,type:'function',function:{name,arguments:'{}'}}]),created_at:'2026-09-30 10:00:00'});
const user=i=>({id:i,session:'s',role:'user',text:'写第'+i+'回',created_at:'2026-09-30 10:00:00'});

test('旧 read_workspace 快照省略正文，最近一次保留原文',()=>{
  const rows=[user(1),call('c1','read_workspace'),row('c1','read_workspace',snap(1)),
              user(2),call('c2','read_workspace'),row('c2','read_workspace',snap(2)),
              user(3),call('c3','read_workspace'),row('c3','read_workspace',snap(3))];
  const out=projectHistory(rows,1);
  const tools=out.filter(m=>m.role==='tool');
  assert.equal(tools.length,3,'工具回合结构完整保留');
  const last=JSON.parse(tools.find(m=>m.tool_call_id==='c3').content);
  assert.match(last.result,/第3轮快照/,'最近一次快照原文保留');
  for(const id of ['c1','c2']){
    const o=JSON.parse(tools.find(m=>m.tool_call_id===id).content);
    assert.equal(o.ok,true);assert.equal(o.tool,'read_workspace');
    assert.match(o.result,/已省略/,'旧快照正文替换为省略声明');
    assert.ok(o.result.length<200,'省略声明须短');
    assert.ok(!o.result.includes('第1轮快照')&&!o.result.includes('第2轮快照')||id==='c3','正文不得残留');
  }
  const size=out.reduce((n,m)=>n+(m.content||'').length,0);
  assert.ok(size<20000,'投影总体量应远小于三份全量快照：'+size);
});
test('非 read_workspace 工具结果不受影响；唯一一次快照也保留',()=>{
  const rows=[user(1),call('c9','read_workspace'),row('c9','read_workspace',snap(9)),
              user(2),call('r1','read_page'),row('r1','read_page',JSON.stringify({ok:true,content_md:'旧页正文'.repeat(500)}))];
  const out=projectHistory(rows,1);
  const rp=JSON.parse(out.find(m=>m.role==='tool'&&m.tool_call_id==='r1').content);
  assert.match(rp.content_md,/旧页正文/,'read_page 等其它工具结果不动');
  const rw=JSON.parse(out.find(m=>m.role==='tool'&&m.tool_call_id==='c9').content);
  assert.match(rw.result,/第9轮快照/,'仅有的快照即最新，保留原文');
});
test('畸形内容安全跳过，不抛错',()=>{
  const rows=[user(1),call('cx','read_workspace'),row('cx','read_workspace','not-json')];
  const out=projectHistory(rows,1);
  assert.equal(out.find(m=>m.role==='tool').content,'not-json','非 JSON 原样透传');
});

test('历史用户消息带 note_uid/note_title/page_id/page_title 时完整投影，区分同书架不同笔记的同名页',()=>{
  const rows=[
    {id:1,session:'s',role:'user',text:'整理这页',meta:JSON.stringify({note_uid:'note-a',note_title:'笔记A',page_id:'page-1',page_number:1,page_title:'开篇'}),created_at:'2026-12-19 10:00:00'},
    {id:2,session:'s',role:'user',text:'旧记录仅带页号',meta:JSON.stringify({page_id:'page-2',page_number:2}),created_at:'2026-12-19 10:05:00'},
  ];
  const out=projectHistory(rows,1);
  assert.match(out[0].content,/【当时所在笔记页，非当前页指令】\{"note_uid":"note-a","note_title":"笔记A","page_id":"page-1","page":1,"page_title":"开篇"\}/);
  assert.match(out[1].content,/【当时所在笔记页，非当前页指令】\{"page_id":"page-2","page":2\}/);
});
