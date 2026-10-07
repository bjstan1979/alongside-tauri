'use strict';
// Native Windows Electron, isolated database, real WSL CLI --help and optional read-only searches.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const {installSkills}=require(path.join(process.argv[2],'alongside-skills.js'));
(async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-command-win-')),db=new DatabaseSync(':memory:'),routes=new Map();db.exec("CREATE TABLE notes(user TEXT,note_uid TEXT);INSERT INTO notes VALUES('owner','cli-test')");
const runtime=installSkills({db,root,route:(m,p,fn)=>routes.set(m+' '+p,fn),readBody:async r=>JSON.stringify(r.body),json:(_r,status,data)=>({status,data})});
const api=async(method,p,body)=>{const r=await routes.get(method+' /api/skills'+p.split('?')[0])({USER:'owner',req:{body},res:{setHeader(){}},u:new URL('http://local/api/skills'+p)});assert.equal(r.status,200,r.data.error);return r.data;};
try{
 const catalog=await api('GET','/commands?note_uid=cli-test'),tools=catalog.templates.filter(t=>['rdt','zhihu-cli'].includes(t.id));assert.equal(tools.length,2);assert.ok(tools.every(t=>t.runtime==='wsl'));
 await api('POST','/commands',{note_uid:'cli-test',tools:[...tools,{id:'native',name:'Native',description:'fixture',program:'cmd.exe',runtime:'native',policy:'ask'}],expected_version:0});
 async function run(id,args){const r=await api('POST','/commands/run',{note_uid:'cli-test',tool_id:id,args,timeout_ms:60000});assert.equal(r.status,'pending');await api('POST','/approve',{note_uid:'cli-test',id:r.id});for(let i=0;i<8;i++){const out=await api('GET','/run?note_uid=cli-test&id='+r.id+'&wait_ms=10000');if(out.status!=='running')return out;}throw Error('Command did not finish');}
 const native=await run('native',['/d','/c','echo native-cli-ok']);assert.equal(native.exit_code,0);assert.match(native.stdout,/native-cli-ok/);
 for(const id of ['rdt','zhihu-cli']){const help=await run(id,['--help']);assert.equal(help.exit_code,0,id+' help: '+help.stderr);assert.match(help.stdout,/Usage/);console.log(JSON.stringify({tool:id,via:'Windows Electron -> WSL',help:true}));}
 if(process.env.ALONGSIDE_LIVE_CLI==='1')for(const [id,args]of [['rdt',['search','note taking','--limit','1','--json']],['zhihu-cli',['search','zhihu','--query','笔记方法','--count','1']]]){
  const out=await run(id,args);let payload;try{payload=JSON.parse(out.stdout);}catch{};const ok=out.status==='completed'&&out.exit_code===0&&payload?.ok!==false;
  console.log(JSON.stringify({tool:id,liveReadOnly:true,status:out.status,exitCode:out.exit_code,json:!!payload,ok,outputChars:out.stdout.length,errorCode:payload?.error?.code||null}));assert.ok(ok,id+' live read failed; inspect isolated record privately');
 }
 console.log(JSON.stringify({ok:true,root}));
}finally{runtime.close();for(let i=0;i<100&&runtime.active.size;i++)await new Promise(r=>setTimeout(r,20));db.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1});
