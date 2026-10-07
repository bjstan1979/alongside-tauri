// Run with packaged Electron in Node mode; argv[2] is packaged resources/server.
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const server=process.argv[2],parent=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-portable-dirs-')),home=path.join(parent,'home');
let portable=path.join(parent,'original portable');fs.mkdirSync(path.join(portable,'skills','example'),{recursive:true});fs.mkdirSync(path.join(portable,'alongside-data'));
fs.writeFileSync(path.join(portable,'skills','example','SKILL.md'),'---\nname: Portable Example\n---\nfixture');
fs.cpSync(path.join(server,'search-tools','tvly-win32-x64'),path.join(portable,'cli','python'),{recursive:true});
process.env.PATH='';for(const k of Object.keys(process.env))if(k!=='PATH'&&k.toUpperCase()==='PATH')delete process.env[k];
function open(){const db=new DatabaseSync(path.join(portable,'alongside-data','fixture.db'));db.exec("CREATE TABLE IF NOT EXISTS notes(user TEXT,note_uid TEXT);INSERT INTO notes SELECT 'owner','test' WHERE NOT EXISTS (SELECT 1 FROM notes)");
 const routes=new Map(),runtime=require(path.join(server,'alongside-skills.js')).installSkills({db,root:path.join(portable,'alongside-data'),home,portableDir:portable,route:(m,p,f)=>routes.set(m+' '+p,f),readBody:async r=>JSON.stringify(r.body),json:(_r,status,data)=>({status,data})});
 const api=(m,p,body)=>routes.get(m+' /api/skills'+p.split('?')[0])({USER:'owner',req:{body},res:{setHeader(){}},u:new URL('http://local/api/skills'+p)});
 return {db,runtime,api,close(){runtime.close();db.close();}};
}
async function done(f,id){let r;for(let i=0;i<10;i++){r=(await f.api('GET','/run?note_uid=test&id='+id+'&wait_ms=10000')).data;if(r.status!=='running')break;}assert.equal(r.status,'completed',JSON.stringify(r));return r;}
(async()=>{let f=open();let tool;
 try{const list=(await f.api('GET','?note_uid=test')).data;assert.equal(list.skills.find(s=>s.id==='example').source,'portable');await f.api('POST','',{note_uid:'test',enabled:['example'],runtime:'native',policy:'auto',expected_version:0});
 tool=(await f.api('GET','/commands?note_uid=test')).data.templates.find(t=>t.program==='portable:cli/python/python.exe');assert.ok(tool);assert.equal((await f.api('POST','/commands',{note_uid:'test',tools:[{...tool,policy:'auto'}],expected_version:0})).status,200);
 const run=await f.api('POST','/commands/run',{note_uid:'test',tool_id:tool.id,args:['-I','-B','-c','print("before move")']});assert.equal((await done(f,run.data.id)).stdout.trim(),'before move');
 }finally{f.close();}
 const moved=path.join(parent,'moved portable 中文');fs.renameSync(portable,moved);portable=moved;f=open();
 try{assert.equal((await f.api('GET','/read?note_uid=test&id=example')).data.skill_dir,path.join(moved,'skills','example'));
 const configured=(await f.api('GET','/commands?note_uid=test')).data.config.tools[0];assert.equal(configured.program,'portable:cli/python/python.exe');
 const run=await f.api('POST','/commands/run',{note_uid:'test',tool_id:tool.id,args:['-I','-B','-c','print("after move")']});assert.equal((await done(f,run.data.id)).stdout.trim(),'after move');
 const fromSkill=await f.api('POST','/run',{note_uid:'test',skill_id:'example',program:'python',args:['-I','-B','-c','print("skill resolves portable CLI")']});assert.equal((await done(f,fromSkill.data.id)).stdout.trim(),'skill resolves portable CLI');
 }finally{f.close();}
 console.log('PASS Windows portable skill discovery, local CLI execution, same database relocation, and skill CLI resolution with empty PATH');
})().catch(e=>{console.error(e);process.exitCode=1;});
