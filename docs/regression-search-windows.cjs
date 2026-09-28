// Run using the packaged alongside.exe with ELECTRON_RUN_AS_NODE=1; pass resources/server.
const fs=require('fs'),path=require('path'),http=require('http'),assert=require('assert/strict'),{execFile}=require('child_process');
const root=process.argv[2],rt=path.join(root,'search-tools','tvly-win32-x64'),home=fs.mkdtempSync(path.join(require('os').tmpdir(),'alongside-search-clean-'));fs.mkdirSync(home,{recursive:true});
const seen=[];const server=http.createServer((req,res)=>{let b='';req.on('data',d=>b+=d);req.on('end',()=>{seen.push({url:req.url,auth:req.headers.authorization,body:JSON.parse(b||'{}')});res.setHeader('content-type','application/json');res.end(JSON.stringify(req.url.startsWith('/v1/')?{code:0,data:{results:[{title:'Fixture',url:'https://example.com',content:'local AnySearch success'}]}}:{query:'test',results:[{title:'Fixture',url:'https://example.com',content:'local tvly success'}],response_time:.01}));});});
const run=(exe,args,env)=>new Promise((resolve,reject)=>execFile(exe,args,{env,cwd:home,windowsHide:true,timeout:45000},(err,out,stderr)=>err?reject(Error(String(err)+'\n'+stderr)):resolve(out)));
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',USERPROFILE:home,HOME:home,APPDATA:home,LOCALAPPDATA:home,TEMP:home,TMP:home,PYTHONUTF8:'1',TAVILY_API_KEY:'tvly-synthetic-key',TAVILY_API_BASE_URL:base,ELECTRON_RUN_AS_NODE:'1',ANYSEARCH_API_KEY:'anysearch-synthetic-key',ANYSEARCH_API_BASE_URL:base};
const tvly=await run(path.join(rt,'python.exe'),['-I','-B','-X','utf8',path.join(rt,'tvly.py'),'search','--json','--max-results','1','--','test'],env);assert.match(tvly,/local tvly success/);
const any=await run(process.execPath,[path.join(root,'search-tools/anysearch/scripts/anysearch_cli.js'),'search','test','--max_results','1'],env);assert.match(any,/local AnySearch success/);
assert.equal(seen.length,2);assert.equal(seen[1].auth,'Bearer anysearch-synthetic-key');
const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE notes(user TEXT,note_uid TEXT);INSERT INTO notes VALUES('owner','test');CREATE TABLE model_configs(user TEXT,config TEXT);INSERT INTO model_configs VALUES('owner','{"anysearchKey":"windows-db-key"}')`);
const routes=new Map();Object.assign(process.env,env);
const runtime=require(path.join(root,'alongside-skills.js')).installSkills({db,root:home,home,route:(m,p,f)=>routes.set(m+' '+p,f),readBody:async r=>JSON.stringify(r.body),json:(_r,status,data)=>({status,data})});
const api=(method,p,body)=>routes.get(method+' /api/skills'+p.split('?')[0])({USER:'owner',req:{body},res:{setHeader(){}},u:new URL('http://local/api/skills'+p)});
try{assert.equal((await api('POST','',{note_uid:'test',enabled:['anysearch'],runtime:'native',policy:'auto',expected_version:0})).status,200);
const started=await api('POST','/run',{note_uid:'test',skill_id:'anysearch',program:'alongside-node',args:['scripts/anysearch_cli.js','search','test']});assert.equal(started.status,200);
let done;for(let i=0;i<10;i++){done=(await api('GET','/run?note_uid=test&id='+started.data.id+'&wait_ms=10000')).data;if(done.status!=='running')break;}assert.equal(done.status,'completed');assert.match(done.stdout,/local AnySearch success/);assert.equal(seen[2].auth,'Bearer windows-db-key');
}finally{runtime.close();db.close();}
console.log('PASS Windows bundled tvly + AnySearch real subprocesses, empty PATH, clean HOME, mock HTTP requests and configured credentials');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
