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
async function startBridge(tmp){
  const port=await freePort(),base='http://127.0.0.1:'+port,token='embed-isolated-owner';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:''},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  const api=(route,data)=>fetch(base+route,{method:data===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  await until(async()=>{try{return (await fetch(base+'/api/embed/status')).status===401;}catch{return false;}});
  return {child,api,base,port,close(){try{child.kill('SIGKILL');}catch{}}};
}
(async()=>{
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
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-embed-'));
  for(const f of FIXTURE_FILES)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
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
    const tmp2=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-noembed-'));
    for(const f of FIXTURE_FILES)fs.cpSync(path.join(root,f),path.join(tmp2,f),{recursive:true});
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
