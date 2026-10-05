'use strict';
// MCP 只读端点回归：JSON-RPC 握手/工具清单/四个只读工具/错误码/鉴权/静态不暴露。
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {spawn}=require('node:child_process'), net=require('node:net'), http=require('node:http');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const check=s=>console.log('PASS: '+s);
const until=(fn,ms=15000)=>new Promise((resolve,reject)=>{const end=Date.now()+ms;const t=setInterval(async()=>{try{if(await fn()){clearInterval(t);resolve();}}catch{}if(Date.now()>end){clearInterval(t);reject(new Error('fixture timeout'));}},50);});
async function freePort(){return new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});}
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
  const embedPort=await freePort();
  const server=http.createServer((req,res)=>{
    let body='';req.on('data',c=>body+=c);req.on('end',()=>{
      let input=[];try{input=JSON.parse(body).input||[];}catch{}
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({data:input.map(t=>({embedding:mockVec(String(t))}))}));
    });
  });
  await new Promise(r=>server.listen(embedPort,'127.0.0.1',r));
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-mcp-'));
  for(const f of ['alongside-antigravity.js','alongside-references.js','alongside-tasks.js','alongside-task-session.js','alongside-task-tools.js','alongside-history.js','alongside-task-schedule.js','alongside-web.js','alongside-context.js','alongside-context-store.js','alongside-protection.js','alongside-backup-data.js','alongside-migrate.js','alongside-ferment.js','alongside-ferment-context.js','alongside-embed.js','alongside-mcp.js','alongside-skills.js','alongside-voice.js',
'alongside-skill-worker.js','alongside-core.js','alongside-pages.js','alongside-page-links.js','alongside-links-store.js','alongside-bookshelves.js','alongside-bridge.js','alongside-notes.html','alongside-host.js','alongside-host.css','alongside-md.js','alongside-pm.js','alongside-pm.css','bn-assets','vendor'])fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  fs.writeFileSync(path.join(tmp,'embedding.json'),JSON.stringify({base:'http://127.0.0.1:'+embedPort+'/v1',model:'mock-embed',key:'sk-embed-fixture-key-000000'}));
  const port=await freePort(),base='http://127.0.0.1:'+port,token='mcp-isolated-owner';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{cwd:tmp,env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:''},stdio:['ignore','pipe','pipe']});
  const log=fs.createWriteStream(path.join(tmp,'bridge.log'));child.stdout.pipe(log);child.stderr.pipe(log);
  try{
    await until(async()=>{try{return (await fetch(base+'/api/embed/status')).status===401;}catch{return false;}});
    const rpc=async(method,params,auth=token)=>{
      const res=await fetch(base+'/mcp',{method:'POST',headers:auth?{'X-Alongside-Token':auth,'Content-Type':'application/json'}:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,...(params!==undefined?{params}:{})})});
      return {status:res.status,data:await res.json().catch(()=>null)};
    };
    assert.equal((await rpc('tools/list',undefined,'')).status,401,'无令牌必须 401');
    const init=await rpc('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'fixture',version:'0'}});
    assert.equal(init.data.result.serverInfo.name,'alongside');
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
    const searched=JSON.parse((await call('search_notes',{q:'注意力'})).content[0].text);
    assert.ok(searched.notes.length>=1,'LIKE 命中机器学习笔记');
    const sem=await (await call('search_notes',{q:'宝玉和黛玉初见'})).content[0].text;
    assert.ok(JSON.parse(sem).semantic.length>=1,'语义层命中红楼梦随笔');
    const read=JSON.parse((await call('read_note',{note_uid:uidA})).content[0].text);
    assert.equal(read.title,'红楼梦随笔');
    assert.ok(read.content.includes('宝玉初见黛玉'));
    assert.equal(read.next,null,'全文不足 4000 字无需续读');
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
