'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite'),{installSkills}=require('../alongside-skills');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-skills-test-')),home=path.join(root,'home'),skillRoot=path.join(home,'.agents','skills');
 for(const id of ['one','two']){fs.mkdirSync(path.join(skillRoot,id,'references'),{recursive:true});fs.writeFileSync(path.join(skillRoot,id,'SKILL.md'),'---\nname: '+id+'\ndescription: generic fixture\n---\n# Instructions');fs.writeFileSync(path.join(skillRoot,id,'references','read.md'),'reference');}
 const db=new DatabaseSync(':memory:');db.exec("CREATE TABLE notes(user TEXT,note_uid TEXT);INSERT INTO notes VALUES('owner','a'),('owner','b'),('alice','c')");
 const routes=new Map(),runtime=installSkills({db,root,home,route:(m,p,fn)=>routes.set(m+' '+p,fn),readBody:async r=>JSON.stringify(r.body),json:(_r,status,data)=>({status,data})});
 const api=(method,p,body,user='owner')=>routes.get(method+' /api/skills'+p.split('?')[0])({USER:user,req:{body},res:{setHeader(){}},u:new URL('http://local/api/skills'+p)});
 const enable=(policy='auto',enabled=['one','two'],expected_version=0)=>api('POST','',{note_uid:'a',enabled,runtime:'native',policy,expected_version});
 const run=(args,extra={})=>api('POST','/run',{note_uid:'a',skill_id:'one',program:process.execPath,args,...extra});
 const done=async id=>(await api('GET','/run?note_uid=a&id='+id+'&wait_ms=10000')).data;
 t.after(async()=>{runtime.close();for(let i=0;i<100&&runtime.active.size;i++)await new Promise(r=>setTimeout(r,20));db.close();fs.rmSync(root,{recursive:true,force:true});});
 return {root,home,skillRoot,db,api,enable,run,done};
}
test('catalog and selection are per companion, owner-only, versioned, text traversal bounded',async t=>{
 const f=fixture(t);assert.deepEqual((await f.api('GET','?note_uid=a')).data.config.enabled,[]);
 assert.equal((await f.api('GET','/read?note_uid=a&id=one')).status,409);assert.match((await f.api('GET','/describe?note_uid=a&id=one')).data.content,/Instructions/);
 assert.equal((await f.enable()).status,200);assert.equal((await f.enable()).status,409);assert.deepEqual((await f.api('GET','?note_uid=b')).data.config.enabled,[]);
 assert.equal((await f.api('GET','?note_uid=c',undefined,'alice')).status,403);
 fs.symlinkSync('/etc/passwd',path.join(f.skillRoot,'one','escape'));
 for(const resource of ['../../else','/etc/passwd','escape'])assert.notEqual((await f.api('GET','/read?'+new URLSearchParams({note_uid:'a',id:'one',resource}))).status,200);
 const ref=await f.api('GET','/read?note_uid=a&id=one&resource=references/read.md');assert.equal(ref.data.content,'reference');assert.equal(ref.data.skill_dir,path.join(f.skillRoot,'one'));
});
test('generic argv, stdin, cwd and nonzero exit are real subprocess outcomes',async t=>{
 const f=fixture(t);await f.enable();const arg='quotes " and spaces ; $(false)\n中文';
 const r=await f.run(['-e','let x="";process.stdin.on("data",d=>x+=d);process.stdin.on("end",()=>console.log(JSON.stringify({arg:process.argv[1],stdin:x,cwd:process.cwd(),skill:process.env.ALONGSIDE_SKILL_DIR,workspace:process.env.ALONGSIDE_WORKSPACE})))',arg],{stdin:'line\n"two"',cwd:'workspace'});assert.equal(r.status,200);
 const d=await f.done(r.data.id);assert.equal(d.status,'completed');assert.equal(d.exit_code,0);const out=JSON.parse(d.stdout);assert.equal(out.arg,arg);assert.equal(out.stdin,'line\n"two"');assert.equal(out.cwd,out.workspace);assert.equal(out.skill,path.join(f.skillRoot,'one'));
 const fail=await f.run(['-e','console.error("intentional");process.exit(7)']);const error=await f.done(fail.data.id);assert.equal(error.exit_code,7);assert.equal(error.status,'failed');assert.match(error.stderr,/intentional/);
 const bash=await f.run(['-c','printf "%s" "$1"','fixture','second skill'],{program:'bash',skill_id:'two'});assert.equal((await f.done(bash.data.id)).stdout,'second skill');
});
test('approval runs exactly once, is note-bound, and rejects altered settings or skill text',async t=>{
 const f=fixture(t);await f.enable('ask');const r=await f.run(['-e','console.log("approved")']);assert.equal(r.data.status,'pending');assert.equal((await f.done(r.data.id)).stdout,'');
 assert.equal((await f.api('POST','/approve',{note_uid:'b',id:r.data.id})).status,404);
 const approved=await Promise.all([f.api('POST','/approve',{note_uid:'a',id:r.data.id}),f.api('POST','/approve',{note_uid:'a',id:r.data.id})]);assert.deepEqual(approved.map(a=>a.status).sort(),[200,409]);assert.equal((await f.done(r.data.id)).stdout,'approved\n');
 const r2=await f.run(['-e','console.log(1)']);await f.enable('ask',['one'],1);assert.equal((await f.api('POST','/approve',{note_uid:'a',id:r2.data.id})).status,409);
 const r3=await f.run(['-e','console.log(2)']);fs.appendFileSync(path.join(f.skillRoot,'one','SKILL.md'),'Changed');assert.equal((await f.api('POST','/approve',{note_uid:'a',id:r3.data.id})).status,409);
 await f.api('POST','/cancel',{note_uid:'a',id:r3.data.id});assert.equal((await f.done(r3.data.id)).status,'cancelled');
});
test('timeout and cancellation stop process trees, outputs bounded and records isolated',async t=>{
 const f=fixture(t);await f.enable();const marker=path.join(f.root,'should-not-exist');
 const r=await f.run(['-e',`require('child_process').spawn(process.execPath,['-e',${JSON.stringify(`setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(marker)},'bad'),1800)`)}],{stdio:'inherit'});setInterval(()=>{},1000)`],{timeout_ms:1000});assert.equal((await f.done(r.data.id)).status,'timed_out');await new Promise(r=>setTimeout(r,1000));assert.equal(fs.existsSync(marker),false);
 const long=await f.run(['-e','setInterval(()=>{},1000)']);await f.api('POST','/cancel',{note_uid:'a',id:long.data.id});assert.equal((await f.done(long.data.id)).status,'cancelled');
 const huge=await f.run(['-e','process.stdout.write("文".repeat(100000))']);const d=await f.done(huge.data.id);assert.equal(d.status,'completed');assert.equal(d.truncated,true);assert.equal(d.next,12000);assert.equal(d.stdout.length,12000);
 assert.deepEqual((await f.api('GET','/history?note_uid=b')).data.records,[]);assert.equal((await f.api('GET','/run?note_uid=b&id='+huge.data.id)).status,404);
 const deps=await f.api('POST','/check',{note_uid:'a',skill_id:'one',programs:['bash','no-such-executable-fixture']});assert.deepEqual(deps.data.programs.map(p=>p.available),[true,false]);
});
test('disabled policy, invalid parameters and missing binaries fail truthfully',async t=>{
 const f=fixture(t);await f.enable('disabled');assert.equal((await f.run([])).status,409);await f.enable('auto',['one'],1);
 for(const extra of [{args:'text'},{cwd:'/tmp'},{timeout_ms:999},{program:'bad\0name'}])assert.equal((await f.run([],extra)).status,400);
 const r=await f.run([],{program:'nonexistent-program-fixture'});assert.equal((await f.done(r.data.id)).status,'failed');
});
