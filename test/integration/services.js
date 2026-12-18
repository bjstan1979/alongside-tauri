"use strict";
/* 集成回归 · 桥接服务与桌面启动器（不启浏览器）（6 个套件）
   用法：node test/integration/services.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本。
   套件 ← 原文件：
     embed                 ← test/regression-embed.js
     mcp                   ← test/regression-mcp.js
     history-api           ← test/regression-history-api.js
     background-openai     ← test/regression-background-openai.js
     migrate               ← test/regression-migrate.js
     desktop               ← test/regression-desktop.js */
const { defineDomain } = require("../_domain");

defineDomain(module, { browser: false }, {

/* ═══ embed ═══════════════════════════════════════════════════════ */
/* Only background-openai had the strict unused-variable ratchet before consolidation. */
/* eslint-disable no-unused-vars, no-useless-assignment */
"embed": { origin: "regression-embed.js", run: (require, __dirname, __filename) => {
'use strict';
// 语义检索层回归：隔离桥接 + 本地 mock 嵌入服务，不触真实 SiliconFlow。
// 验证：配置解析→建档索引→语义搜索→search_notes 混入→related 排除自身→
//       保存后机会式补索引→停用形态整体安静关闭→新根模块不被静态服务。
// mock 向量设计：黛玉/注意力/神经网络三个正交主题单位向量求和归一，
// 同篇内多主题片段与单主题查询可区分，并列不可能出现。
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {spawn}=require('node:child_process'), net=require('node:net'), http=require('node:http');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const check=s=>console.log('PASS: '+s);
const until=(fn,ms=15000)=>new Promise((resolve,reject)=>{const end=Date.now()+ms;const t=setInterval(async()=>{try{if(await fn()){clearInterval(t);resolve();}}catch(e){}if(Date.now()>end){clearInterval(t);reject(new Error('fixture timeout'));}},50);});
async function freePort(){return new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});}
const FIXTURE_FILES = require('./_server-files.js').ALL;
function mockVec(text){
  const v=[0,0,0];
  if(/黛玉|宝玉|木石/.test(text))v[0]=1;
  if(/注意力|查询|键值/.test(text))v[1]=1;
  if(/神经网络|深度学习/.test(text))v[2]=1;
  if(v.some(x=>x)){const n=Math.sqrt(v[0]*v[0]+v[1]*v[1]+v[2]*v[2]);return v.map(x=>x/n);}
  const h=new Array(32).fill(0);let acc=0;
  for(let i=0;i<text.length;i++){acc=(acc*31+text.charCodeAt(i))>>>0;h[acc%32]+=1;}
  const n=Math.sqrt(h.reduce((s,x)=>s+x*x,0))||1;return h.map(x=>x/n);
}
const doc=blocks=>({schema:1,format:'alongside-blocknote',blocks});
const P=text=>({id:'b'+Math.random().toString(16).slice(2,8),type:'paragraph',props:{},content:[{type:'text',text,styles:{}}],children:[]});
const harness=require('./_harness');
async function startBridge(tmp){
  const token='embed-isolated-owner';
  const bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'] });
  const base=bridge.base, child=bridge.child, port=bridge.port;
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  const api=(route,data)=>fetch(base+route,{method:data===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  await until(async()=>{try{return (await fetch(base+'/api/embed/status')).status===401;}catch{return false;}});
  return {child,api,base,port,close(){try{child.kill('SIGKILL');}catch{}}};
}
(async()=>{
  let bridge, base, port, token, child, browser;
  const embedPort=await freePort();
  const embedInputs=[];
  const server=http.createServer((req,res)=>{
    let body='';req.on('data',c=>body+=c);req.on('end',()=>{
      let input=[];try{input=JSON.parse(body).input||[];}catch{}
      embedInputs.push(...input.map(String));
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({data:input.map(t=>({embedding:mockVec(String(t))}))}));
    });
  });
  await new Promise(r=>server.listen(embedPort,'127.0.0.1',r));
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-embed-' });
  fs.writeFileSync(path.join(tmp,'embedding.json'),JSON.stringify({base:'http://127.0.0.1:'+embedPort+'/v1',model:'mock-embed',key:'sk-embed-fixture-key-000000'}));
  let A,B;
  try{
    A=await startBridge(tmp);
    assert.equal((await A.api('/alongside-embed.js')).status,404,'新根模块不得被静态服务');
    const status=await (await A.api('/api/embed/status')).json();
    assert.equal(status.enabled,true);assert.equal(status.model,'mock-embed');
    check('status：mock 密钥生效，模型与计数就绪');
    /* 红楼梦随笔：黛玉段 500+ 字触发冲刷，注意力/神经网络各自成段（三个独立片段）。
       content_md 故意不含主题词，证明语义层能命中 LIKE 搜不到的内容。 */
    const b1=P('贾宝玉初见林黛玉，说这个妹妹我曾见过的。'+'缘'.repeat(500));
    const b2=P('机器学习里的注意力机制：查询、键、值三组向量的加权聚合，替代循环结构。'+'习'.repeat(470));
    const b3=P('神经网络与深度学习：多层感知机逐层提炼特征。'+'研'.repeat(480));
    const uidA=(await (await A.api('/api/notes',{title:'红楼梦随笔',content_md:'读书摘录（不含主题词）',content_json:doc([b1,b2,b3])})).json()).note_uid;
    const bB=P('神经网络与深度学习：卷积与循环网络之外，注意力成为新的主流结构。');
    const uidB=(await (await A.api('/api/notes',{title:'机器学习笔记',content_md:'读书摘录（不含主题词）',content_json:doc([bB])})).json()).note_uid;
    const r=await (await A.api('/api/embed/reindex',{note_uid:uidA})).json();
    assert.ok(r.chunks>=3,'三个主题段必须切成三个片段：'+JSON.stringify(r));
    check('reindex：单篇索引并按主题切片');
    let s=await (await A.api('/api/search/semantic',{q:'宝玉和黛玉初见'})).json();
    assert.equal(s.enabled,true);assert.ok(s.results.length>=1);
    assert.equal(s.results[0].note_uid,uidA);assert.equal(s.results[0].page,1);
    assert.ok(s.results[0].score>0.9,'主题向量命中应接近 1：'+s.results[0].score);
    s=await (await A.api('/api/search/semantic',{q:'注意力是怎么算的'})).json();
    assert.equal(s.results[0].note_uid,uidA,'注意力查询 top1 应是同主题片段');
    assert.ok(s.results.some(x=>x.note_uid===uidB&&x.score>0.3),'跨笔记同主题片段也应入围');
    check('语义搜索：主题命中、排序与跨篇入围');
    const blend=await (await A.api('/api/notes/search',{q:'注意力',note_uid:uidA})).json();
    assert.ok(Array.isArray(blend.semantic)&&blend.semantic.length>=1,'search_notes 必须混入语义结果');
    assert.equal(blend.semantic[0].note_uid,uidA);
    assert.ok(blend.notes.length===0,'LIKE 对不含主题词的 content_md 应无命中，语义层补位');
    check('search_notes 混入：LIKE 无命中时语义层补位');
    const rel=await (await A.api('/api/related',{note_uid:uidA,page_id:'page-1',
      texts:[{id:b1.id,text:b1.content[0].text},{id:b2.id,text:b2.content[0].text},{id:b3.id,text:b3.content[0].text}]})).json();
    assert.ok(rel.results.length>=1);
    assert.ok(rel.results.every(x=>x.note_uid!==uidA),'本页源块全部排除后不应再推荐本篇');
    assert.equal(rel.results[0].note_uid,uidB,'排除本页源块后应推荐其他笔记');
    check('related：排除源块、跨笔记推荐');
    /* 机会式补索引：改动落库后 status 报 stale，语义查询自动追平 */
    const upd=await (await A.api('/api/notes',{note_uid:uidA,expected_version:1,title:'红楼梦随笔',content_md:'读书摘录（不含主题词）',content_json:doc([b1,b2,b3,P('新增一段关于注意力的读书心得，查询向量应能命中。')])})).json();
    assert.ok(upd.updated===true,'修改必须成功落库：'+JSON.stringify(upd).slice(0,200));
    /* 与正式客户端同流：CAS 落库后由前端 POST 修订入账 */
    const rev=await (await A.api('/api/note-revisions',{note_uid:uidA,origin:'user',summary:'回归补段',content_md:'读书摘录（不含主题词）',content_json:doc([b1,b2,b3,P('新增一段关于注意力的读书心得，查询向量应能命中。')])})).json();
    assert.ok(rev.ok===true&&rev.seq>0,'修订入账：'+JSON.stringify(rev));
    let st=await (await A.api('/api/embed/status')).json();
    assert.ok(st.stale>=1,'保存后必须出现待补索引篇目');
    s=await (await A.api('/api/search/semantic',{q:'新增的注意力心得'})).json();
    st=await (await A.api('/api/embed/status')).json();
    assert.equal(st.stale,0,'语义查询前应机会式补索引');
    assert.ok(s.results.some(x=>x.note_uid===uidA));
    check('机会式索引：保存后自动追平，无需手动 reindex');
    /* 跨笔记旧想法回访：排除本篇，带来源与相关度 */
    const rec=await (await A.api('/api/recall-related',{note_uid:uidA,q:'神经网络与深度学习'})).json();
    assert.equal(rec.enabled,true);
    assert.ok(rec.results.length>=1,'深度学习查询应命中机器学习笔记');
    assert.ok(rec.results.every(x=>x.note_uid!==uidA),'回访必须排除本篇');
    const recDef=await (await A.api('/api/recall-related',{note_uid:uidB})).json();
    assert.ok(recDef.results.every(x=>x.note_uid!==uidB),'默认查询（标题+开头）同样排除本篇');
    check('recall-related：跨笔记回访带来源，排除本篇');
    /* 多页：第 2 页正文必须成为「相关回访」的查询上下文，而不是永远拿第 1 页。 */
    const verA=(await (await A.api('/api/notes/get',{note_uid:uidA})).json()).note.version;
    const created=await (await A.api('/api/note-pages',{note_uid:uidA,expected_version:verA,action:'create'})).json();
    const p2=created.note.page_id;
    assert.ok(p2&&p2!=='page-1','应创建第 2 页');
    const p2text='第二页专写神经网络与深度学习。';
    const saved=await A.api('/api/notes',{note_uid:uidA,page_id:p2,expected_version:created.note.version,title:'第二页',content_md:p2text,content_json:doc([P(p2text)])});
    assert.equal(saved.status,200,'第 2 页内容应保存');
    embedInputs.length=0;
    const recPage=await (await A.api('/api/recall-related',{note_uid:uidA,page_id:p2})).json();
    assert.equal(recPage.enabled,true,'recall 响应：'+JSON.stringify(recPage).slice(0,300));
    assert.ok(embedInputs.some(t=>t.includes('第二页专写神经网络')),'回访查询必须使用指定页正文：'+JSON.stringify(embedInputs).slice(0,300));
    embedInputs.length=0;
    await A.api('/api/recall-related',{note_uid:uidA});
    assert.ok(embedInputs.some(t=>t.includes('第二页专写神经网络')),'未指定 page_id 时应用 current_page_id：'+JSON.stringify(embedInputs).slice(0,300));
    check('recall-related：多页上下文（指定页与当前页）');
    /* 停用形态：无 embedding.json 的夹具目录 */
    /* 「停用形态」需要一个没有 embedding.json 的完整夹具（服务端模块必须齐备） */
    const tmp2=harness.fixtureDir({ kind:'full', prefix:'alongside-noembed-' });
    B=await startBridge(tmp2);
    const off=await (await B.api('/api/embed/status')).json();
    assert.equal(off.enabled,false);
    const offSearch=await (await B.api('/api/search/semantic',{q:' anything '})).json();
    assert.deepEqual(offSearch,{enabled:false,results:[]});
    assert.equal((await B.api('/api/embed/reindex',{note_uid:'n-x'})).status,409,'停用时 reindex 明确拒绝');
    assert.equal((await B.api('/api/notes/search',{q:'x'})).status,200,'停用时 notes/search 照常');
    const recOff=await (await B.api('/api/recall-related',{note_uid:'n-x'})).json();
    assert.deepEqual(recOff,{enabled:false,results:[]});
    check('停用形态：无密钥整体安静关闭，LIKE 主路径不受影响');
  }finally{
    if(A)A.close();if(B)B.close();server.close();
  }
  console.log('ALL PASS');
})().catch(e=>{console.error('FAIL',e);process.exit(1);});
}},

/* ═══ mcp ═════════════════════════════════════════════════════════ */
"mcp": { origin: "regression-mcp.js", run: (require, __dirname, __filename) => {
'use strict';
// MCP 只读端点回归：JSON-RPC 握手/工具清单/四个只读工具/错误码/鉴权/静态不暴露。
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {spawn}=require('node:child_process'), net=require('node:net'), http=require('node:http');
const assert=require('node:assert/strict');
const { freePort } = require('./_ports');
const root=path.resolve(__dirname,'..');
const check=s=>console.log('PASS: '+s);
const until=(fn,ms=15000)=>new Promise((resolve,reject)=>{const end=Date.now()+ms;const t=setInterval(async()=>{try{if(await fn()){clearInterval(t);resolve();}}catch{}if(Date.now()>end){clearInterval(t);reject(new Error('fixture timeout'));}},50);});

function mockVec(text){
  const v=[0,0,0];
  if(/黛玉|宝玉|木石/.test(text))v[0]=1;
  if(/注意力|查询|键值/.test(text))v[1]=1;
  if(/神经网络|深度学习/.test(text))v[2]=1;
  if(v.some(x=>x)){const n=Math.hypot(...v);return v.map(x=>x/n);}
  const h=new Array(32).fill(0);let acc=0;
  for(let i=0;i<text.length;i++){acc=(acc*31+text.charCodeAt(i))>>>0;h[acc%32]+=1;}
  const n=Math.sqrt(h.reduce((s,x)=>s+x*x,0))||1;return h.map(x=>x/n);
}
const doc=blocks=>({schema:1,format:'alongside-blocknote',blocks});
const P=text=>({id:'b'+Math.random().toString(16).slice(2,8),type:'paragraph',props:{},content:[{type:'text',text,styles:{}}],children:[]});
(async()=>{
  let bridge, base, port, token, browser, child;
  const embedPort=await freePort();
  const server=http.createServer((req,res)=>{
    let body='';req.on('data',c=>body+=c);req.on('end',()=>{
      let input=[];try{input=JSON.parse(body).input||[];}catch{}
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({data:input.map(t=>({embedding:mockVec(String(t))}))}));
    });
  });
  await new Promise(r=>server.listen(embedPort,'127.0.0.1',r));
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-mcp-' });

  fs.writeFileSync(path.join(tmp,'embedding.json'),JSON.stringify({base:'http://127.0.0.1:'+embedPort+'/v1',model:'mock-embed',key:'sk-embed-fixture-key-000000'}));

  token='mcp-isolated-owner';
  bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child; port=bridge.port;
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  try{
    await until(async()=>{try{return (await fetch(base+'/api/embed/status')).status===401;}catch{return false;}});
    const rpc=async(method,params,auth=token)=>{
      const res=await fetch(base+'/mcp',{method:'POST',headers:auth?{'X-Alongside-Token':auth,'Content-Type':'application/json'}:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,...(params!==undefined?{params}:{})})});
      return {status:res.status,data:await res.json().catch(()=>null)};
    };
    assert.equal((await rpc('tools/list',undefined,'')).status,401,'无令牌必须 401');
    /* 1.5.1 审计：Origin 校验曾只包在 /api/ 分支，/mcp 可被任意网页发起。 */
    const evil=await fetch(base+'/mcp',{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json',Origin:'https://evil.example'},body:JSON.stringify({jsonrpc:'2.0',id:9,method:'ping'})});
    assert.equal(evil.status,403,'跨源 /mcp 必须 403');
    const same=await fetch(base+'/mcp',{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json',Origin:base},body:JSON.stringify({jsonrpc:'2.0',id:9,method:'ping'})});
    assert.equal(same.status,200,'同源 /mcp 不受影响');
    const init=await rpc('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'fixture',version:'0'}});
    assert.equal(init.data.result.serverInfo.name,'alongside');
    assert.equal(init.data.result.serverInfo.version,require('../package.json').version,'serverInfo.version 读真实版本');
    check('initialize 握手');
    const list=await rpc('tools/list');
    const names=(list.data.result.tools||[]).map(t=>t.name);
    assert.deepEqual(names,['list_notes','search_notes','read_note','note_history']);
    check('tools/list：四个只读工具');
    const uidA=(await (await fetch(base+'/api/notes',{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:JSON.stringify({title:'红楼梦随笔',content_md:'宝玉初见黛玉。'+文(300),content_json:doc([P('贾宝玉初见林黛玉，说这个妹妹我曾见过的。')])})})).json()).note_uid;
    const uidB=(await (await fetch(base+'/api/notes',{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:JSON.stringify({title:'机器学习笔记',content_md:'注意力机制读书摘录。',content_json:doc([P('注意力机制用查询、键、值三组向量做加权聚合。')])})})).json()).note_uid;
    await fetch(base+'/api/note-revisions',{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:JSON.stringify({note_uid:uidA,origin:'user',content_md:'宝玉初见黛玉。'+文(300),content_json:doc([P('贾宝玉初见林黛玉，说这个妹妹我曾见过的。')])})});
    const call=async(name,args)=>(await rpc('tools/call',{name,arguments:args})).data.result;
    const listed=JSON.parse((await call('list_notes',{})).content[0].text);
    assert.equal(listed.notes.length,2);
    /* schema 宣称 limit 1–200 默认 50；实现必须真读入参（曾硬编码 LIMIT 50） */
    const limited=JSON.parse((await call('list_notes',{limit:1})).content[0].text);
    assert.equal(limited.notes.length,1,'list_notes 必须尊重 limit 入参');
    const searched=JSON.parse((await call('search_notes',{q:'注意力'})).content[0].text);
    assert.ok(searched.notes.length>=1,'LIKE 命中机器学习笔记');
    const sem=await (await call('search_notes',{q:'宝玉和黛玉初见'})).content[0].text;
    assert.ok(JSON.parse(sem).semantic.length>=1,'语义层命中红楼梦随笔');
    const read=JSON.parse((await call('read_note',{note_uid:uidA})).content[0].text);
    assert.equal(read.title,'红楼梦随笔');
    assert.ok(read.content.includes('宝玉初见黛玉'));
    assert.equal(read.next,null,'全文不足 4000 字无需续读');
    /* 多页：MCP 曾只读 notes（第 1 页），第 2 页既搜不到也读不出（1.5.1 审计修复）。 */
    const getA=async()=> (await (await fetch(base+'/api/notes/get',{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:JSON.stringify({note_uid:uidA})})).json()).note;
    const verA=(await getA()).version;
    const created=await (await fetch(base+'/api/note-pages',{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:JSON.stringify({note_uid:uidA,expected_version:verA,action:'create'})})).json();
    const page2=created.note.page_id;
    assert.ok(page2&&page2!=='page-1','应创建第 2 页');
    const saved=await fetch(base+'/api/notes',{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:JSON.stringify({note_uid:uidA,page_id:page2,expected_version:created.note.version,title:'第二页',content_md:'第二页写着木石前盟的旧约。',content_json:doc([P('第二页写着木石前盟的旧约。')])})});
    assert.equal(saved.status,200,'第 2 页内容应保存');
    const searched2=JSON.parse((await call('search_notes',{q:'木石前盟'})).content[0].text);
    assert.ok(searched2.pages.some(p=>p.note_uid===uidA&&p.page_id===page2),'第 2 页命中必须出现在 pages 结果');
    const read2=JSON.parse((await call('read_note',{note_uid:uidA})).content[0].text);
    assert.ok(read2.content.includes('木石前盟'),'整本读取必须包含第 2 页正文');
    assert.equal(read2.pages.length,2,'read_note 返回页目录');
    const readOnly2=JSON.parse((await call('read_note',{note_uid:uidA,page_id:page2})).content[0].text);
    assert.ok(readOnly2.content.includes('木石前盟')&&!readOnly2.content.includes('宝玉初见黛玉'),'page_id 只返回该页');
    const listed2=JSON.parse((await call('list_notes',{})).content[0].text);
    assert.equal(listed2.notes.find(n=>n.note_uid===uidA).pages,2,'list_notes 报整本页数');
    check('多页：list/pages 命中/整本读取/单页读取');
    const missing=await rpc('tools/call',{name:'read_note',arguments:{note_uid:'n-none'}});
    assert.equal(missing.data.result.isError,true,'不存在的笔记返回 isError 结果而非 5xx');
    const hist=JSON.parse((await call('note_history',{note_uid:uidA})).content[0].text);
    assert.ok(hist.revisions.length>=1,'修订账本可读');
    assert.ok(hist.revisions.every(r=>['user','agent','system'].includes(r.origin)),'归因只含用户/并肩/系统');
    check('四个只读工具：列笔记/双路搜索/分段读/来路');
    const unknown=await rpc('tools/call',{name:'write_note',arguments:{}});
    assert.equal(unknown.data.error.code,-32602,'未知工具 -32602（MCP 不提供写路径）');
    const badMethod=await rpc('notes/write',{});
    assert.equal(badMethod.data.error.code,-32601,'未知方法 -32601');
    const badReq=await fetch(base+'/mcp',{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:'not-json'});
    assert.equal((await badReq.json()).error.code,-32600,'非法请求 -32600');
    check('错误码与只读边界');
    assert.equal((await fetch(base+'/alongside-mcp.js')).status,404,'新根模块不得被静态服务');
  }finally{
    try{child.kill('SIGKILL');}catch{}
    server.close();
  }
  console.log('ALL PASS');
})().catch(e=>{console.error('FAIL',e);process.exit(1);});
function 文(n){return '缘'.repeat(n);}
}},

/* ═══ history-api ═════════════════════════════════════════════════ */
"history-api": { origin: "regression-history-api.js", run: (require, __dirname, __filename) => {
"use strict";
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite'),assert=require('node:assert/strict');
(async()=>{
  let bridge, base, port, token, browser;
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-history-api-' });
  let child,db,count=0;
  token='history-api-fixture';
  const check=(name,ok)=>{assert.ok(ok,name);count++;console.log('PASS: '+name);};
  const api=async(url,body,auth=token)=>{if(url.startsWith('/api/note-revisions?'))url+='&limit=100';const r=await fetch(base+url,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,data:await r.json()};};
  const start=async()=>{
    const bridge=await harness.startBridge({ cwd:tmp, token:'history-api-fixture', stdio:'ignore' });
    base=bridge.base; child=bridge.child; port=bridge.port;
    for(let i=0;i<80;i++){if(await api('/api/session').then(r=>r.status===200).catch(()=>false))return;await new Promise(r=>setTimeout(r,100));}throw new Error('test bridge did not start');
  };
  try{
    await start();
    const note=(await api('/api/notes',{title:'历史测试',session:'history-api',content_md:'# 历史测试\n现在的内容'})).data;
    const uid=note.note_uid,addRev=b=>api('/api/note-revisions',{note_uid:uid,origin:'user',...b});
    await addRev({content_md:'# 历史测试\n旧版本'});
    const first=(await api('/api/note-revisions?note_uid='+uid)).data.revisions[0];
    /* 单用户：旧版成员的消息仍留在库里（user≠owner），不得被收录为来源 */
    const other='not-a-valid-token';
    const legacyDb=new DatabaseSync(path.join(tmp,'alongside.db'));
    const foreign={id:Number(legacyDb.prepare("INSERT INTO messages(user,session,role,text) VALUES('legacy-member','history-api','assistant','别人的消息')").run().lastInsertRowid)};
    legacyDb.close();
    check('foreign message cannot become collection source',(await addRev({content_md:'不应写入',source_message_id:foreign.id})).status===400);
    const ids=[];
    for(let i=0;i<37;i++)ids.push((await api('/api/messages',{session:'history-api',turn_id:'same-turn',role:i%2?'assistant':'user',text:'完整消息'+i+'。'.repeat(1300)})).data.id);
    await api('/api/messages',{session:'different-session',turn_id:'same-turn',role:'assistant',text:'另一个会话不能混进来'});
    await addRev({origin:'agent',session:'history-api',turn_id:'same-turn',content_md:'# 历史测试\n修改后',blocks:{changed:[{id:'p1'},{id:'p2'}]}});
    const rev=(await api('/api/note-revisions?note_uid='+uid)).data.revisions[0];
    const detail='/api/note-revisions/get?id='+rev.id+'&note_uid='+uid;
    const scoped=(await api(detail)).data, comparison=(await api(detail+'&compare=paragraph')).data;
    check('ordinary details only read the bound turn, without duplicating part of it as later context',
      scoped.context.turn.length===37 && !scoped.context.after.length && !('prev_revision' in scoped));
    check('paragraph comparison includes same-page predecessor and only the explicitly bound conversation',
      comparison.prev_revision.id===first.id && comparison.prev_revision.page_id===rev.page_id && comparison.context.turn.length===37 &&
      comparison.context.turn.every(m=>m.text.startsWith('完整消息')) && comparison.context.before.length===0 && comparison.context.after.length===0);
    check('paragraph comparison enforces auth, note and page scope',(await api(detail+'&compare=paragraph',undefined,other)).status===401 &&
      (await api(detail.replace(uid,'missing')+'&compare=paragraph')).status===404 &&
      (await api('/api/note-revisions?note_uid='+uid+'&page_id=missing')).data.revisions.length===0);
    const reasonRoute='/api/revision-reasons', readReasons=reasonRoute+'?note_uid='+uid;
    const annotation={id:rev.id,note_uid:uid,page_id:'page-1',block_id:'p1',reason:'仅我可见的理由',expected_version:''};
    const writeReason=patch=>api(reasonRoute,{...annotation,...patch});
    check('reason endpoints enforce authentication and exact note, page, revision and block',
      (await api(readReasons,undefined,other)).status===401 && (await api(reasonRoute,annotation,other)).status===401 &&
      (await writeReason({note_uid:'missing'})).status===404 && (await writeReason({page_id:'page-2'})).status===404 &&
      (await writeReason({id:first.id})).status===404 && (await writeReason({block_id:'p'})).status===404);
    check('reject blank, oversized or unversioned reasons',(await writeReason({reason:'   '})).status===400 &&
      (await writeReason({reason:'x'.repeat(1001)})).status===400 && (await writeReason({expected_version:null})).status===400);
    const writes=await Promise.all([writeReason({}),writeReason({})]);
    check('concurrent reason creation has one winner',writes.filter(r=>r.status===200).length===1 && writes.some(r=>r.status===409));
    const version=writes.find(r=>r.status===200).data.saved.version;
    check('private annotation stays out of revision data and tool evidence',
      !JSON.stringify((await api(detail+'&compare=paragraph')).data).includes(annotation.reason) &&
      !JSON.stringify((await api(detail)).data).includes(annotation.reason) &&
      (await api('/api/note-revisions?note_uid='+uid)).data.revisions[0].id===rev.id);
    const changed=(await writeReason({reason:'新的理由',expected_version:version})).data.saved;
    check('stale changes cannot overwrite or erase the current reason',changed.reason==='新的理由' &&
      (await writeReason({reason:'',expected_version:version})).status===409);
    await writeReason({block_id:'p2',reason:'第二段'});
    check('two blocks on one revision stay separate',(await api(readReasons)).data.reasons.length===2 &&
      (await api(readReasons+'&page_id=page-1&block_id=p2')).data.reasons[0].reason==='第二段' &&
      !(await api(readReasons+'&page_id=page-2&block_id=p2')).data.reasons.length);
    check('deletion removes only the chosen reason',(await writeReason({reason:'',expected_version:changed.version})).status===200 &&
      (await api(readReasons)).data.reasons.length===1);
    await writeReason({});
    check('delete and recreate invalidates previous version',(await writeReason({expected_version:changed.version})).status===409);
    const separate=(await api('/api/notes',{title:'另一书架',session:'isolated-reasons',content_md:'独立内容'})).data;
    const scopeRoute=reasonRoute+'/notes?note_uid=';
    const titles=(await api(scopeRoute+uid)).data.notes;
    check('review picker shows counts only on the selected shelf',titles.length===1 && titles[0].total===2 &&
      !JSON.stringify(titles).includes(annotation.reason) && (await api(scopeRoute+separate.note_uid)).data.notes.length===0);
    const query='/api/note-revisions/conversation?id='+rev.id+'&note_uid='+uid;
    const page1=(await api(query)).data,page2=(await api(query+'&cursor='+page1.next_cursor)).data;
    check('complete turn paginates without lost or duplicate messages',page1.more && !page2.more && JSON.stringify([...page1.messages,...page2.messages].map(m=>m.id))===JSON.stringify(ids));
    check('UI conversation text is not truncated',page1.messages[0].text.length>1300);
    check('conversation endpoint enforces token and note scope',(await api(query,undefined,other)).status===401 && (await api(query.replace(uid,'missing'))).status===404);
    await addRev({content_md:'# 历史测试\n收录',source_message_id:ids[1]});
    const sourceRev=(await api('/api/note-revisions?note_uid='+uid)).data.revisions[0];
    check('collection remains user-owned and derives original session and turn',sourceRev.origin==='user' && sourceRev.source_message_id===ids[1] && sourceRev.session==='history-api' && sourceRev.turn_id==='same-turn');
    const collected=(await api('/api/note-revisions/get?id='+sourceRev.id+'&note_uid='+uid+'&compare=paragraph')).data;
    check('a collected reply brings only the exact request and reply',collected.context.turn.length===2 &&
      collected.context.turn[0].text.startsWith('完整消息0。') && collected.context.turn[1].text.startsWith('完整消息1。'));
    await addRev({origin:'agent',turn_id:'same-turn',content_md:'缺少会话的旧版本'});
    const legacy=(await api('/api/note-revisions?note_uid='+uid)).data.revisions[0];
    check('a legacy turn ID shared across sessions is ambiguous',
      (await api('/api/note-revisions/get?id='+legacy.id+'&note_uid='+uid)).data.context.turn===null &&
      (await api('/api/note-revisions/conversation?id='+legacy.id+'&note_uid='+uid)).data.kind==='none');
    await addRev({content_md:'# 历史测试\n手写',session:'history-api'});
    const manual=(await api('/api/note-revisions?note_uid='+uid)).data.revisions[0];
    const near=(await api('/api/note-revisions/conversation?id='+manual.id+'&note_uid='+uid)).data;
    const manualComparison=(await api('/api/note-revisions/get?id='+manual.id+'&note_uid='+uid+'&compare=paragraph')).data;
    check('manual paragraph comparison does not imply nearby messages motivated the change',
      manualComparison.context.turn===null && !manualComparison.context.before.length && !manualComparison.context.after.length);
    check('manual edits label temporal context as nearby not causal',near.kind==='nearby');
    check('legacy manual edit without captured session does not guess association',(await api('/api/note-revisions/conversation?id='+first.id+'&note_uid='+uid)).data.kind==='none');
    const payload={id:first.id,note_uid:uid,expected_version:note.version};
    check('restore refuses missing version and mismatched note',(await api('/api/note-revisions/restore',{...payload,expected_version:null})).status===409 && (await api('/api/note-revisions/restore',{...payload,note_uid:'missing'})).status===404);
    // A failing note write must roll back both added revisions, not leave a false restore event.
    db=new DatabaseSync(path.join(tmp,'alongside.db'));
    db.prepare('INSERT INTO context_excluded_turns SELECT user,note_uid,session,turn_id,? FROM note_revisions WHERE id=?').run(Date.now(),rev.id);
    const hidden=(await api(detail+'&compare=paragraph')).data;
    const hiddenSource=(await api('/api/note-revisions/get?id='+sourceRev.id+'&note_uid='+uid+'&compare=paragraph')).data;
    check('an excluded turn is absent from the comparison, including collected reply context',
      !hidden.context.turn?.length && !hiddenSource.context.turn?.length && !(await api(detail)).data.context.turn?.length);
    db.exec("CREATE TRIGGER fail_restore BEFORE UPDATE ON notes BEGIN SELECT RAISE(ABORT,'fixture restore failure'); END");
    const ledgerBefore=(await api('/api/note-revisions?note_uid='+uid)).data.revisions;
    check('failed restore returns an error',(await api('/api/note-revisions/restore',payload)).status===500);
    check('restore transaction rolls back revision writes',JSON.stringify((await api('/api/note-revisions?note_uid='+uid)).data.revisions)===JSON.stringify(ledgerBefore));
    db.exec('DROP TRIGGER fail_restore');db.close();db=null;
    const concurrent=await Promise.all([api('/api/note-revisions/restore',payload),api('/api/note-revisions/restore',payload)]);
    check('only one concurrent restore can commit',JSON.stringify(concurrent.map(r=>r.status).sort())==='[200,409]');
    const result=concurrent.find(r=>r.status===200).data;
    const ledger=(await api('/api/note-revisions?note_uid='+uid)).data.revisions;
    check('restore appends a user revision pointing at original version',ledger[0].origin==='user' && ledger[0].restored_from===first.id);
    check('old ledger entries remain and current version is backed up',ledger.length===ledgerBefore.length+2 && ledger.slice(2).every((r,i)=>r.id===ledgerBefore[i].id));
    const backup=(await api('/api/note-revisions/get?id='+ledger[1].id+'&note_uid='+uid)).data.revision;
    check('backup contains exact pre-restore saved text',backup.content_md==='# 历史测试\n现在的内容');
    check('restoring identical current content is a no-op',(await api('/api/note-revisions/restore',{...payload,expected_version:result.note.version})).data.unchanged===true);
    await new Promise(resolve=>{child.once('exit',resolve);child.kill();});await start();
    const persisted=(await api('/api/notes/get',{note_uid:uid})).data.note;
    check('schema migration is restart-safe and restore survives restart',persisted.content_md==='# 历史测试\n旧版本' && (await api('/api/note-revisions?note_uid='+uid)).data.revisions[0].restored_from===first.id);
    check('reasons survive bridge restart',(await api(readReasons)).data.reasons.length===2);
    db=new DatabaseSync(path.join(tmp,'alongside.db'));
    db.prepare('DELETE FROM note_revisions WHERE id=?').run(rev.id);
    check('removing a revision cleans up its private annotations',db.prepare('SELECT count(*) AS n FROM revision_reasons WHERE revision_id=?').get(rev.id).n===0);
    console.log(`${count} history API checks passed`);
  }finally{db?.close();child?.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ background-openai ═══════════════════════════════════════════ */
/* eslint-enable no-unused-vars, no-useless-assignment */
"background-openai": { origin: "regression-background-openai.js", run: (require, __dirname, __filename) => {
'use strict';
/* 后台任务走用户配置的 OpenAI 兼容接口（1.5.1 审计项）：
   不连供应商、不读浏览器密钥，任务调度→模型请求→报告落库全链路。
   本地 mock /chat/completions，不触真实供应商。 */
const fs = require('node:fs'), path = require('node:path');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
const { freePort } = require('./_ports');
const check = s => console.log('PASS: ' + s);
const until = (fn, ms = 60000) => new Promise((resolve, reject) => { const end = Date.now() + ms; const t = setInterval(async () => { try { if (await fn()) { clearInterval(t); resolve(); } } catch {} if (Date.now() > end) { clearInterval(t); reject(new Error('fixture timeout')); } }, 100); });


(async () => {
  let bridge, base, token, child;
  const seen = [];
  const modelPort = await freePort();
  const modelServer = http.createServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      try { seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) }); } catch { seen.push({ url: req.url }); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '兼容接口报告：已完成。' } }] }) + '\n\n');
      res.write('data: [DONE]\n\n'); res.end();
    });
  });
  await new Promise(r => modelServer.listen(modelPort, '127.0.0.1', r));
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-bg-openai-' });
token='bg-openai-fixture-owner';
  bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'] });
  base=bridge.base; child=bridge.child;
  const log = fs.createWriteStream(path.join(tmp, 'bridge.log')); child.stdout.pipe(log); child.stderr.pipe(log);
  const api = (route, data) => fetch(base + route, { method: data === undefined ? 'GET' : 'POST', headers: { 'X-Alongside-Token': token, 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
  try {
    await until(async () => { try { return (await fetch(base + '/api/session')).status === 401; } catch { return false; } });
    const saved = await api('/api/model-config', { expected_version: 0, config: { provider: 'openai', base: 'http://127.0.0.1:' + modelPort + '/v1', key: 'sk-bg-test', model: 'gpt-4o-mini' } });
    assert.equal(saved.status, 200, '模型配置应保存：' + await saved.text());
    const storedDb = new DatabaseSync(path.join(tmp, 'alongside.db'), { readOnly: true });
    const stored = storedDb.prepare("SELECT config FROM model_configs WHERE user='owner'").get().config;
    storedDb.close();
    assert.equal(stored.includes('sk-bg-test'), false, '数据库不得保存明文 Key');
    assert.match(stored, /enc:v1:/, 'API Key 必须加密落库');
    const maskedConfig=(await (await api('/api/model-config')).json()).config;
    assert.equal(maskedConfig.key, '', '读取配置不得把明文 Key 返回浏览器');
    assert.equal(maskedConfig.key_set, true, '读取配置应说明 Key 已保存');
    const noteRes = await api('/api/notes', { title: '后台兼容接口', content_md: '等待后台结论。', content_json: { schema: 1, format: 'alongside-blocknote', blocks: [{ id: 'b1', type: 'paragraph', props: {}, content: [{ type: 'text', text: '等待后台结论。', styles: {} }], children: [] }] } });
    const noteText = await noteRes.text();
    assert.equal(noteRes.status, 200, '笔记创建失败：' + noteText);
    const note = JSON.parse(noteText);
    const created = await (await api('/api/tasks', {
      note_uid: note.note_uid, title: '兼容接口任务', instruction: '写一段结论', model: 'gemini-3-pro-high', effort: '', web: false, reference_ids: [],
      schedule: { kind: 'once' }, due_at: Date.now(), budget_ms: 60000, max_rounds: 1, max_tools: 1, max_output_tokens: 1024,
      execution_mode: 'background', notify: false,
    })).json();
    assert.ok(created.run_id, '任务应入队：' + JSON.stringify(created));
    let run = null;
    await until(async () => {
      const list = await (await api('/api/tasks?note_uid=' + encodeURIComponent(note.note_uid))).json();
      run = (list.runs || []).find(r => r.id === created.run_id);
      return run && ['completed', 'failed', 'interrupted'].includes(run.status);
    });
    assert.equal(run.status, 'completed', '任务应完成：' + JSON.stringify(run));
    const detail = await (await api('/api/tasks/run?id=' + encodeURIComponent(created.run_id))).json();
    assert.match(detail.report || '', /兼容接口报告/, '报告应落库：' + String(detail.report).slice(0, 200));
    assert.ok(seen.length >= 1, '兼容接口应收到请求');
    assert.equal(seen[0].auth, 'Bearer sk-bg-test', '应使用用户配置的 Key');
    assert.equal(seen[0].body.model, 'gpt-4o-mini', '老任务的 gemini-* 模型 id 应回落到当前配置模型');
    assert.equal(seen[0].body.stream, true, '任务应走流式');
    check('后台任务走兼容接口：Key/模型回落/流式/报告落库');
  } finally {
    try { child.kill('SIGKILL'); } catch {}
    modelServer.close();
  }
  console.log('ALL PASS');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
}},

/* ═══ migrate ═════════════════════════════════════════════════════ */
/* eslint-disable no-unused-vars, no-useless-assignment */
"migrate": { origin: "regression-migrate.js", run: (require, __dirname, __filename) => {
"use strict";
/* 迁移包隔离回归（P2-8）：实例 A 导出 → 实例 B 两步导入 → 重启收编全链。
   覆盖：管理员门、损坏包拒收、报告不动数据、暂存自检、收编前旧库备份、
   owner/成员数据按用户键迁移语义（成员需同名重建账号）、图片替换、
   收编失败保现场（.migrate-corrupt）。纯 Node API 级，不启浏览器。 */
const fs = require("fs");
const os = require("os");
const path = require("path");
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : (fail++, console.error("  ✗ " + name + (detail ? " —— " + detail : ""))); if(ok) console.log("  ✓ " + name); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const harness = require('./_harness');
/* 迁移测试需要两个互相独立的库：fixtureDir 提供目录，startBridge 提供端口/就绪/停止。
   原来这里自己拼 mkdtemp + 固定端口段（23100/23250 + rand），既会撞端口也重复了
   harness 的就绪探测。 */
function instance(name, token){
  const tmp = harness.fixtureDir({ kind:'full', prefix: "alongside-migrate-" + name + "-" });
  let boot = null, errTail = [];
  const start = async () => {
    errTail = [];
    boot = await harness.startBridge({ cwd: tmp, token, stdio: ["ignore", "ignore", "pipe"] });
    boot.child.stderr.on("data", c => { errTail.push(String(c)); if(errTail.length > 8) errTail.shift(); });
    boot.child.on("exit", code => { if(code && code !== 0) errTail.push("进程退出码 " + code); });
  };
  const stop = async () => { if(boot) { await boot.stop(); boot = null; } };
  const api = (p, options = {}, tok = token) => fetch(boot.base + p, { ...options, headers: { "X-Alongside-Token": tok, ...(options.headers || {}) } });
  return { tmp, get port(){ return boot.port; }, start, stop, api };
}
const saveNote = (inst, tok, session, title, md) => inst.api("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session, title, content_md: md }) }, tok).then(r => r.json());
(async () => {
  const A = instance("a", "MIG_A_TOKEN"), B = instance("b", "MIG_B_TOKEN");
  globalThis.__instA = A; globalThis.__instB = B;
  await A.start();
  /* 种子：owner 笔记 + 修订 + 约定 + 记忆 + 图片；成员 alice 及其笔记 */
  const n1 = await saveNote(A, "MIG_A_TOKEN", "mig-s1", "主人的笔记", "# 主人的笔记\n\n第一段。");
  await A.api("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note_uid: n1.note_uid, session: "mig-s1", title: "主人的笔记", content_md: "# 主人的笔记\n\n第一段。\n\n第二段。", expected_version: 1 }) });
  await A.api("/api/memory", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: "迁移记忆：用户在测试迁移。" }) });
  await A.api('/api/companion-memory', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({note_uid:n1.note_uid,content:'陪伴约定：先听我说。',expected_version:0})});
  fs.mkdirSync(path.join(A.tmp, "images"));
  fs.writeFileSync(path.join(A.tmp, "images", "mig-image.png"), Buffer.from("89504e470d0a1a0a0000", "hex"));
  /* 单用户：旧版成员数据只存在于库里（无令牌可读），迁移包必须原样带走、不得并入 owner */
  { const { DatabaseSync } = require("node:sqlite"); const adb = new DatabaseSync(path.join(A.tmp, "alongside.db"));
    adb.prepare("INSERT INTO notes(user,note_uid,session,title,content_md) VALUES('alice','alice-legacy','alice-s1','爱丽丝的笔记','alice 内容')").run(); adb.close(); }

  console.log("▸ 导出（实例 A）");
  const rExp = await A.api("/api/migrate/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dir: path.join(os.tmpdir(), "migrate-export-" + Date.now()) }) });
  const exp = await rExp.json();
  check("导出成功且自校验", rExp.status === 200 && exp.ok && exp.counts.notes >= 2 && fs.existsSync(path.join(exp.path, "manifest.json")), JSON.stringify(exp).slice(0, 200));
  const exportedManifest=JSON.parse(fs.readFileSync(path.join(exp.path,"manifest.json"),"utf8"));
  check("导出清单带数据架构版本", exportedManifest.schemaVersion===1, JSON.stringify({schemaVersion:exportedManifest.schemaVersion}));
  check("导出声明排除凭据", /excluded/.test(String(exp.credentials)));
  const aliceExp = await A.api("/api/migrate/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, "not-a-valid-token");
  check("错误令牌导出被拒", aliceExp.status === 401, String(aliceExp.status));
  check("迁移包不含成员令牌", !fs.existsSync(path.join(exp.path, ".alongside-token")));

  console.log("▸ 导入（实例 B，先校验后暂存）");
  await B.start();
  await saveNote(B, "MIG_B_TOKEN", "b-s1", "B 自己的旧笔记", "B local");
  fs.mkdirSync(path.join(B.tmp, "images"), { recursive: true });
  fs.writeFileSync(path.join(B.tmp, "images", "b-local.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  check("垃圾路径被拒", (await B.api("/api/migrate/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: path.join(os.tmpdir(), "not-exist-" + Date.now()) }) })).status === 400);
  const tampered = path.join(os.tmpdir(), "migrate-tampered-" + Date.now());
  fs.cpSync(exp.path, tampered, { recursive: true });
  const dbBuf = fs.readFileSync(path.join(tampered, "alongside.db"));
  dbBuf[dbBuf.length - 10] ^= 0xff;
  fs.writeFileSync(path.join(tampered, "alongside.db"), dbBuf);
  check("损坏包校验被拒", (await B.api("/api/migrate/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: tampered }) })).status === 400);
  const rep = await (await B.api("/api/migrate/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: exp.path }) })).json();
  check("校验报告不动数据", rep.staged === false && rep.report.counts.notes >= 2 && (await B.api("/api/notes")).status === 200 && (await (await B.api("/api/notes")).json()).notes.length === 1, JSON.stringify(rep).slice(0, 160));
  const staged = await (await B.api("/api/migrate/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: exp.path, confirm: true }) })).json();
  check("确认后暂存成功", staged.staged === true);
  check("pending 标记可查", (await (await B.api("/api/migrate/pending")).json()).pending === true);

  console.log("▸ 重启收编（实例 B）");
  await B.stop(); await B.start();
  const pre = fs.readdirSync(B.tmp).filter(n => n.startsWith(".pre-migrate-"));
  check("收编前旧数据已备份", pre.length === 1 && fs.existsSync(path.join(B.tmp, pre[0], "alongside.db")), pre.join(","));
  const bNotes = await (await B.api("/api/notes")).json();
  check("A 的 owner 笔记已生效", bNotes.notes.some(n => n.title === "主人的笔记"), JSON.stringify(bNotes).slice(0, 160));
  check("B 原有数据被整体替换（可从备份找回）", !bNotes.notes.some(n => n.title === "B 自己的旧笔记"));
  check("owner 记忆随包迁移", ((await (await B.api("/api/memory")).json()).content || "").includes("迁移记忆"));
  check('陪伴记忆按原笔记归属随包迁移', (await (await B.api('/api/companion-memory?note_uid='+n1.note_uid)).json()).content==='陪伴约定：先听我说。');
  const memoryLedger=await (await B.api('/api/companion-memory/revisions?note_uid='+n1.note_uid)).json();
  check('陪伴记忆修订账本随包迁移', memoryLedger.current_version===1&&memoryLedger.revisions?.some(r=>r.content_len==='陪伴约定：先听我说。'.length&&r.origin==='user'),JSON.stringify(memoryLedger).slice(0,200));
  check("图片已替换为包内版本", fs.existsSync(path.join(B.tmp, "images", "mig-image.png")) && !fs.existsSync(path.join(B.tmp, "images", "b-local.png")));
  check("pending 标记已消费", (await (await B.api("/api/migrate/pending")).json()).pending === false);
  { const { DatabaseSync } = require("node:sqlite"); const bdb = new DatabaseSync(path.join(B.tmp, "alongside.db"), { readOnly: true });
    const legacyRows = bdb.prepare("SELECT count(*) n FROM notes WHERE user='alice' AND title='爱丽丝的笔记'").get().n; bdb.close();
    const ownerNotes = await (await B.api("/api/notes")).json();
    check("旧成员数据随包迁移且不并入 owner", legacyRows === 1 && !ownerNotes.notes.some(n => n.title === "爱丽丝的笔记"), "rows=" + legacyRows); }

  console.log("▸ 收编失败保现场（实例 B 二次迁移，暂存后破坏包）");
  await (await B.api("/api/migrate/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: exp.path, confirm: true }) })).json();
  const pendDb = path.join(B.tmp, ".migrate-pending", "alongside.db");
  const buf = fs.readFileSync(pendDb); buf[buf.length - 10] ^= 0xff; fs.writeFileSync(pendDb, buf);
  await B.stop(); await B.start();
  const afterNotes = await (await B.api("/api/notes")).json();
  check("收编失败保持现有数据", afterNotes.notes.some(n => n.title === "主人的笔记"), JSON.stringify(afterNotes).slice(0, 120));
  check("现场保留在 .migrate-corrupt", fs.readdirSync(B.tmp).some(n => n.startsWith(".migrate-corrupt-")));
  check("pending 已清", (await (await B.api("/api/migrate/pending")).json()).pending === false);

  await A.stop(); await B.stop();
  console.log(`\n迁移包回归：${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("FATAL:", e); process.exitCode = 2; }).finally(() => {
  /* 防僵尸：任何退出路径都杀掉两个隔离实例（曾因 FATAL 退出漏杀占死端口池） */
  for(const inst of [globalThis.__instA, globalThis.__instB]) try{ inst && inst.stop(); }catch(e){}
  setTimeout(() => process.exit(process.exitCode || 0), 300);
});
}},

/* ═══ desktop ═════════════════════════════════════════════════════ */
"desktop": { origin: "regression-desktop.js", run: (require, __dirname, __filename) => {
'use strict';
// 桌面版（Electron）数据目录分离回归：ALONGSIDE_DATA_DIR 指向独立数据目录时，
// 数据库/令牌/图片/备份配置全部落在数据目录，程序目录保持只读；
// 未设置环境变量时保持旧行为（数据与代码同目录）。纯 Node，无浏览器依赖。
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), net = require('node:net');
const { spawn } = require('node:child_process'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');

/* 服务端运行时清单：全部根级 alongside-* 代码/产物 + 静态资源目录（与回归套件的复制清单同源，按目录现状自取）。 */
function copyServerFiles(dst){
  fs.mkdirSync(dst, { recursive: true });
  for(const f of fs.readdirSync(root)){
    if(/^alongside-[A-Za-z0-9-]+\.(js|css)$/.test(f) || f === 'alongside-notes.html')
      fs.copyFileSync(path.join(root, f), path.join(dst, f));
  }
  fs.cpSync(path.join(root, 'vendor'), path.join(dst, 'vendor'), { recursive: true });
  fs.cpSync(path.join(root, 'bn-assets'), path.join(dst, 'bn-assets'), { recursive: true });
}
const freePort = () => new Promise(resolve => {
  const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});

/* 启动桥接并等待就绪；返回 {port, token, stop()}。env 追加项由调用方给。 */
async function startBridge(codeDir, extraEnv){
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(codeDir, 'alongside-bridge.js'), String(port)], {
    env: { ...process.env, ALONGSIDE_HOST: '127.0.0.1', ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe']
  });
  const log = []; child.stdout.on('data', d => log.push(d)); child.stderr.on('data', d => log.push(d));
  let token = '';
  for(let i = 0; i < 100; i++){
    token = (fs.existsSync(path.join(codeDir, '.alongside-token')) ? fs.readFileSync(path.join(codeDir, '.alongside-token'), 'utf8') : '') ||
            (extraEnv.ALONGSIDE_DATA_DIR && fs.existsSync(path.join(extraEnv.ALONGSIDE_DATA_DIR, '.alongside-token')) ? fs.readFileSync(path.join(extraEnv.ALONGSIDE_DATA_DIR, '.alongside-token'), 'utf8') : '');
    token = token.trim();
    if(token && await fetch('http://127.0.0.1:' + port + '/api/session', { headers: { 'X-Alongside-Token': token } }).then(r => r.status === 200).catch(() => false)) break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(token, 'bridge failed to become ready; log:\n' + log.join(''));
  return { port, token, log, stop: () => { try{ child.kill(); }catch(e){} } };
}
const get = async (port, url, token) => {
  const r = await fetch('http://127.0.0.1:' + port + url, { headers: token ? { 'X-Alongside-Token': token } : {} });
  return { status: r.status, type: r.headers.get('content-type') || '', body: r.status < 500 ? await r.text() : '' };
};

(async () => {
  const tmp = require('./_harness').tempDir('alongside-desktop-');   /* exit 时随进程清理 */
  const code = path.join(tmp, 'code'), data = path.join(tmp, 'data');
  copyServerFiles(code);

  /* 1) 旧行为不回归：不设 ALONGSIDE_DATA_DIR 时，数据库/令牌仍落程序目录。 */
  {
    const b = await startBridge(code, {});
    try{
      assert.ok(fs.existsSync(path.join(code, 'alongside.db')), 'legacy mode: db must stay next to the bridge');
      assert.ok(fs.existsSync(path.join(code, '.alongside-token')), 'legacy mode: token must stay next to the bridge');
      assert.equal((await get(b.port, '/alongside-notes.html')).status, 200);
      assert.equal((await get(b.port, '/api/notes', b.token)).status, 200);
    } finally { b.stop(); await new Promise(r => setTimeout(r, 300)); }
    fs.rmSync(path.join(code, 'alongside.db'), { force: true });
    fs.rmSync(path.join(code, 'alongside.db-wal'), { force: true }); fs.rmSync(path.join(code, 'alongside.db-shm'), { force: true });
    fs.rmSync(path.join(code, '.alongside-token'), { force: true });
    console.log('PASS: unset ALONGSIDE_DATA_DIR keeps legacy same-directory behavior');
  }

  /* 2) 分离模式：数据全部落 ALONGSIDE_DATA_DIR，程序目录保持无数据文件。 */
  {
    const nested = path.join(data, 'nested', 'deep');
    const b = await startBridge(code, { ALONGSIDE_DATA_DIR: nested });
    try{
      assert.ok(fs.existsSync(path.join(nested, 'alongside.db')), 'split mode: db must be created in the data dir');
      assert.ok(fs.existsSync(path.join(nested, '.alongside-token')), 'split mode: token must be created in the data dir');
      assert.ok(!fs.existsSync(path.join(code, 'alongside.db')) && !fs.existsSync(path.join(code, '.alongside-token')), 'split mode: program dir must stay free of data files');
      assert.equal((await get(b.port, '/alongside-notes.html')).status, 200, 'static files still served from the program dir');
      const img = await fetch('http://127.0.0.1:' + b.port + '/api/upload_image', { method: 'POST', headers: { 'X-Alongside-Token': b.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }) });
      assert.equal(img.status, 200, 'image upload should succeed');
      const { url } = await img.json();
      assert.ok(url, 'upload_image should return the image url');
      const name = String(url).split('/').pop();
      assert.ok(fs.existsSync(path.join(nested, 'images', name)), 'uploaded image must be stored under the data dir');
      assert.equal((await get(b.port, '/images/' + name, b.token)).status, 200, 'uploaded image must be served back');
    } finally { b.stop(); await new Promise(r => setTimeout(r, 300)); }
    console.log('PASS: ALONGSIDE_DATA_DIR routes db/token/images to the data dir, program dir stays clean');
  }

  /* 3) 保护模块：workerFile 覆盖生效（数据目录里没有代码也能拉起备份 worker）；缺省路径保持旧值。 */
  {
    const captured = [];
    const fakeFork = file => { captured.push(file); return { on(){}, send(){}, kill(){}, pid: 12345 }; };
    const { installProtection } = require(path.join(code, 'alongside-protection.js'));
    const noop = () => {};
    const fakeDb = { exec: () => {}, prepare: () => ({ get: () => null, all: () => [], run: () => {} }) };
    const enableBackup = dir => fs.writeFileSync(path.join(dir, '.alongside-backup.json'), JSON.stringify({ enabled: true }));
    enableBackup(data);
    installProtection({ db: fakeDb, route: noop, readBody: noop, json: noop, root: data, workerFile: path.join(code, 'alongside-backup-data.js'), forkWorker: fakeFork, startupMs: 0 });
    await new Promise(r => setTimeout(r, 50));
    assert.equal(captured.at(-1), path.join(code, 'alongside-backup-data.js'), 'worker must be forked from the program dir via workerFile');
    enableBackup(code);
    installProtection({ db: fakeDb, route: noop, readBody: noop, json: noop, root: code, forkWorker: fakeFork, startupMs: 0 });
    await new Promise(r => setTimeout(r, 50));
    assert.equal(captured.at(-1), path.join(code, 'alongside-backup-data.js'), 'default worker path stays root/alongside-backup-data.js');
    console.log('PASS: protection backup worker resolves from the program dir while state lives in the data dir');
  }

  /* 4) server-runner（Electron 实际调用的启动器）：拉起服务、就绪握手、令牌读取、优雅停止。 */
  {
    const { startServer } = require(path.join(root, 'electron', 'server-runner.js'));
    const runnerData = path.join(tmp, 'runner-data');
    const previousToken = process.env.ALONGSIDE_TOKEN;
    process.env.ALONGSIDE_TOKEN = 'stale-parent-token-that-must-not-leak';
    let s;
    try{
      s = await startServer({ serverDir: code, dataDir: runnerData, port: 0, readyTimeoutMs: 15000 });
      const ready = await s.ready;
      assert.ok(ready.port > 0 && /^[0-9a-f]{32}$/.test(ready.token), 'runner must report port and token from the data dir');
      assert.notEqual(ready.token, 'stale-parent-token-that-must-not-leak', 'runner must not inherit ALONGSIDE_TOKEN');
      assert.equal((await get(ready.port, '/api/notes', ready.token)).status, 200, 'runner-started bridge must authenticate with the data-dir token');
      assert.equal((await get(ready.port, '/alongside-notes.html')).status, 200);
      assert.ok(fs.existsSync(path.join(runnerData, 'alongside.db')), 'runner must place the db in its data dir');
    } finally {
      if(previousToken === undefined) delete process.env.ALONGSIDE_TOKEN; else process.env.ALONGSIDE_TOKEN = previousToken;
      s?.stop(); await new Promise(r => setTimeout(r, 300));
    }
    console.log('PASS: electron server-runner boots the bridge, reports token, and stops cleanly');
  }

  fs.writeFileSync(path.join(tmp, 'results.json'), JSON.stringify({ suite: 'desktop-data-split', all: 'pass' }, null, 2));
  console.log('PASS: desktop data split; evidence: ' + tmp);
  process.exit(0);
})().catch(e => { console.error('FAIL:', e && e.message || e); process.exit(1); });
}},
});
