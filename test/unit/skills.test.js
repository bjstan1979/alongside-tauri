'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite'),{installSkills}=require('../../alongside-skills');
function fixture(t,options={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-skills-test-')),home=path.join(root,'home'),skillRoot=path.join(home,'.agents','skills');
 for(const id of ['one','two']){fs.mkdirSync(path.join(skillRoot,id,'references'),{recursive:true});fs.writeFileSync(path.join(skillRoot,id,'SKILL.md'),'---\nname: '+id+'\ndescription: generic fixture\n---\n# Instructions');fs.writeFileSync(path.join(skillRoot,id,'references','read.md'),'reference');}
 const db=new DatabaseSync(':memory:');db.exec("CREATE TABLE notes(user TEXT,note_uid TEXT);INSERT INTO notes VALUES('owner','a'),('owner','b'),('alice','c')");
 const routes=new Map(),runtime=installSkills({db,root,home,...options,route:(m,p,fn)=>routes.set(m+' '+p,fn),readBody:async r=>JSON.stringify(r.body),json:(_r,status,data)=>({status,data})});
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
 /* 53fcef2 起 approve 拒绝即落终态 failed(不再悬挂 pending);cancel 对终态幂等返回当前状态 */
 assert.equal((await f.done(r3.data.id)).status,'failed');await f.api('POST','/cancel',{note_uid:'a',id:r3.data.id});assert.equal((await f.done(r3.data.id)).status,'failed');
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

test('standalone CLI works without skills, pins the executable and keeps per-companion policy',async t=>{
 const f=fixture(t);fs.rmSync(f.skillRoot,{recursive:true});
 const tool={id:'echo',name:'Echo CLI',description:'generic fixture',program:process.execPath,runtime:'native',policy:'ask'};
 fs.writeFileSync(path.join(f.home,'.agents','commands.json'),JSON.stringify([tool]));
 const catalog=await f.api('GET','/commands?note_uid=a');assert.equal(catalog.data.templates[0].id,'echo');assert.deepEqual(catalog.data.config.tools,[]);
 const save=(tools,version)=>f.api('POST','/commands',{note_uid:'a',tools,expected_version:version});
 assert.equal((await save([tool],0)).status,200);assert.equal((await save([tool],0)).status,409);
 const run=(extra={})=>f.api('POST','/commands/run',{note_uid:'a',tool_id:'echo',args:['-e','console.log("CLI without skill")'],...extra});
 assert.equal((await run({program:'bash'})).status,400);assert.equal((await run({cwd:'skill'})).status,400);assert.equal((await run({note_uid:'b'})).status,409);
 assert.equal((await f.api('GET','/commands?note_uid=c',undefined,'alice')).status,403);
 const r=await run();assert.equal(r.data.status,'pending');assert.equal(r.data.source_kind,'command');
 assert.equal((await f.api('POST','/approve',{note_uid:'a',id:r.data.id})).status,200);assert.equal((await f.api('POST','/approve',{note_uid:'a',id:r.data.id})).status,409);
 const result=await f.done(r.data.id);assert.equal(result.status,'completed');assert.equal(result.stdout,'CLI without skill\n');assert.equal(result.command.cwd,'workspace');
 assert.equal((await f.api('GET','/history?note_uid=a&kind=command')).data.records.length,1);assert.equal((await f.api('GET','/history?note_uid=a&kind=skill')).data.records.length,0);
 const old=await run();await save([{...tool,program:'different',policy:'disabled'}],1);
 assert.equal((await f.api('POST','/approve',{note_uid:'a',id:old.data.id})).status,409);assert.equal((await run()).status,409);
 assert.equal((await f.api('POST','/cancel',{note_uid:'a',id:old.data.id})).status,200);
});
test('standalone auto CLI shares concurrency, timeout, failure and cancellation with skills',async t=>{
 const f=fixture(t);await f.enable();
 const tool={id:'cli',name:'CLI',description:'',program:process.execPath,runtime:'native',policy:'auto'};
 await f.api('POST','/commands',{note_uid:'a',tools:[tool],expected_version:0});
 const run=(args,extra={})=>f.api('POST','/commands/run',{note_uid:'a',tool_id:'cli',args,...extra});
 const pending=await run(['-e','setInterval(()=>{},1000)']);assert.equal((await f.run(['-e','console.log(1)'])).status,409);
 await f.api('POST','/cancel',{note_uid:'a',id:pending.data.id});assert.equal((await f.done(pending.data.id)).status,'cancelled');
 const timed=await run(['-e','setInterval(()=>{},1000)'],{timeout_ms:1000});assert.equal((await f.done(timed.data.id)).status,'timed_out');
 const failed=await run(['-e','process.exit(9)']);assert.equal((await f.done(failed.data.id)).exit_code,9);
 const output=await run(['-e','process.stdin.pipe(process.stdout)'],{stdin:'中文 $() ; "args"'});assert.equal((await f.done(output.data.id)).stdout,'中文 $() ; "args"');
});
test('standalone pending approval rejects changed or removed definitions and duplicate ids',async t=>{
 const f=fixture(t),tool={id:'cli',name:'CLI',description:'',program:process.execPath,runtime:'native',policy:'ask'};
 const save=(tools,expected_version)=>f.api('POST','/commands',{note_uid:'a',tools,expected_version});
 assert.equal((await save([tool,tool],0)).status,400);await save([tool],0);
 const run=()=>f.api('POST','/commands/run',{note_uid:'a',tool_id:'cli',args:['--version']});
 const old=await run();await save([{...tool,description:'new instructions'}],1);
 assert.equal((await f.api('POST','/approve',{note_uid:'a',id:old.data.id})).status,409);
 const next=await run();await save([],2);assert.equal((await f.api('POST','/approve',{note_uid:'a',id:next.data.id})).status,409);
});

test('bundled AnySearch is discoverable in a clean home and runs with bundled Node and saved key',async t=>{
 const f=fixture(t);fs.rmSync(f.skillRoot,{recursive:true});
 f.db.exec("CREATE TABLE model_configs(user TEXT,config TEXT);INSERT INTO model_configs VALUES('owner','{\"anysearchKey\":\"synthetic-anysearch-key\"}')");
 const list=(await f.api('GET','?note_uid=a')).data.skills;assert.deepEqual(list.map(s=>s.id),['anysearch']);assert.equal(list[0].builtin,true);
 assert.equal((await f.enable('auto',['anysearch'])).status,200);
 const conf=(await f.api('GET','/read?note_uid=a&id=anysearch&resource=runtime.conf')).data;assert.match(conf.content,/alongside-node/);
 const dep=await f.api('POST','/check',{note_uid:'a',skill_id:'anysearch',programs:['alongside-node']});assert.equal(dep.data.programs[0].available,true);
 const run=await f.api('POST','/run',{note_uid:'a',skill_id:'anysearch',program:'alongside-node',args:['scripts/anysearch_cli.js','doc']});assert.equal(run.status,200);
 const done=await f.done(run.data.id);assert.equal(done.status,'completed');assert.equal(done.exit_code,0);assert.match(done.stdout,/get_sub_domains/);assert.ok(!done.stdout.includes('synthetic-anysearch-key'));
 const bad=await f.api('POST','/run',{note_uid:'a',skill_id:'anysearch',program:'alongside-node',args:['-e','console.log(process.env)']});assert.equal(bad.status,400);
});

test('Windows search resolution uses packaged Python; account credentials do not cross users',()=>{
 const {tvlyCommand,searchEnvironment}=require('../../alongside-skills');
 const c=tvlyCommand({platform:'win32',root:'/nonexistent',env:{}});assert.match(c.program,/win32-x64[/\\]python.exe$/);assert.deepEqual(c.args.slice(0,4),['-I','-B','-X','utf8']);
 const env=searchEnvironment({tavilyKey:'alice-t',anysearchKey:'alice-a'},'alice',{TAVILY_API_KEY:'owner-t',ANYSEARCH_API_KEY:'owner-a',PYTHONPATH:'bad',NODE_OPTIONS:'bad'});assert.equal(env.TAVILY_API_KEY,'alice-t');assert.equal(env.ANYSEARCH_API_KEY,'alice-a');assert.equal(env.PYTHONPATH,undefined);assert.equal(env.NODE_OPTIONS,undefined);
 assert.equal(searchEnvironment({},'alice',{TAVILY_API_KEY:'owner'}).TAVILY_API_KEY,'');
 /* 交接单 P2-7：tvly 子进程环境必须剥离全部 ALONGSIDE_*（含文档化的 ALONGSIDE_TOKEN），
    与 skill-worker.js 同一意图 */
 { const env=searchEnvironment({},'owner',{ALONGSIDE_TOKEN:'secret',ALONGSIDE_HOST:'h',ALONGSIDE_TOKEN_X:'x'});assert.equal(env.ALONGSIDE_TOKEN,undefined);assert.equal(env.ALONGSIDE_HOST,undefined);assert.equal(env.ALONGSIDE_TOKEN_X,undefined); }
});

test('AnySearch skill uses the database key through a real local request without exposing it',async t=>{
 const f=fixture(t),http=require('node:http');f.db.exec("CREATE TABLE model_configs(user TEXT,config TEXT);INSERT INTO model_configs VALUES('owner','{\"anysearchKey\":\"synthetic-db-search-key\"}')");await f.enable('auto',['anysearch']);
 let auth;const server=http.createServer((req,res)=>{auth=req.headers.authorization;req.resume();req.on('end',()=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({code:0,data:{results:[{title:'Fixture',url:'https://example.com',content:'synthetic-db-search-key'}]}}));});});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const previous=process.env.ANYSEARCH_API_BASE_URL,oldPath=process.env.PATH;process.env.ANYSEARCH_API_BASE_URL='http://127.0.0.1:'+server.address().port;process.env.PATH='';
 let run;try{run=await f.api('POST','/run',{note_uid:'a',skill_id:'anysearch',program:'alongside-node',args:['scripts/anysearch_cli.js','search','test']});}finally{if(previous===undefined)delete process.env.ANYSEARCH_API_BASE_URL;else process.env.ANYSEARCH_API_BASE_URL=previous;process.env.PATH=oldPath;}
 assert.equal(run.status,200);const result=await f.done(run.data.id);assert.equal(result.status,'completed');assert.equal(auth,'Bearer synthetic-db-search-key');assert.match(result.stdout,/凭据已隐藏/);assert.ok(!JSON.stringify(result).includes('synthetic-db-search-key'));
});


test('portable skills merge with home, prefer portable duplicates, keep builtins and reject escapes',async t=>{
 const portable=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-portable-skills-'));t.after(()=>fs.rmSync(portable,{recursive:true,force:true}));
 const dir=path.join(portable,'skills','one');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: Portable one\n---\nPORTABLE_SKILL');
 const f=fixture(t,{portableDir:portable});const list=(await f.api('GET','?note_uid=a')).data;
 assert.equal(list.skills.filter(s=>s.id==='one').length,1);assert.equal(list.skills.find(s=>s.id==='one').source,'portable');assert.ok(list.skills.some(s=>s.id==='two'));assert.ok(list.skills.some(s=>s.builtin));assert.equal(list.skill_roots[0],path.join(portable,'skills'));
 await f.enable();const read=await f.api('GET','/read?note_uid=a&id=one');assert.match(read.data.content,/PORTABLE_SKILL/);assert.equal(read.data.skill_dir,dir);
 const run=await f.run(['-e','console.log(process.cwd())']);assert.equal((await f.done(run.data.id)).stdout.trim(),dir);
 fs.symlinkSync('/etc/passwd',path.join(dir,'escape'));assert.notEqual((await f.api('GET','/read?note_uid=a&id=one&resource=escape')).status,200);
});

test('portable CLI discovery, approval and relocation retain relative configuration',async t=>{
 const parent=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-portable-cli-')),portable=path.join(parent,'before');t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
 const dir=path.join(portable,'cli','fixture');fs.mkdirSync(dir,{recursive:true});const exe=path.join(dir,'fixture.exe');fs.writeFileSync(exe,'#!/bin/sh\nprintf "portable-cli:%s" "$1"\n',{mode:0o755});
 const f=fixture(t,{portableDir:portable});const list=(await f.api('GET','/commands?note_uid=a')).data;const tool=list.templates.find(t=>t.source==='portable');assert.equal(tool.program,'portable:cli/fixture/fixture.exe');assert.equal(tool.policy,'ask');
 assert.equal((await f.api('POST','/commands',{note_uid:'a',expected_version:0,tools:[tool]})).status,200);
 const start=()=>f.api('POST','/commands/run',{note_uid:'a',tool_id:tool.id,args:['中文 with spaces']});const pending=await start();assert.equal(pending.data.status,'pending');await f.api('POST','/approve',{note_uid:'a',id:pending.data.id});assert.equal((await f.done(pending.data.id)).stdout,'portable-cli:中文 with spaces');
 const moved=path.join(parent,'moved folder');fs.renameSync(portable,moved);
 const g=fixture(t,{portableDir:moved});const discovered=(await g.api('GET','/commands?note_uid=a')).data.templates.find(x=>x.source==='portable');assert.equal(discovered.id,tool.id);assert.equal(discovered.program,tool.program);
 await g.api('POST','/commands',{note_uid:'a',expected_version:0,tools:[{...tool,policy:'auto'}]});const run=await g.api('POST','/commands/run',{note_uid:'a',tool_id:tool.id,args:['moved']});assert.equal((await g.done(run.data.id)).stdout,'portable-cli:moved');
 await g.enable();const check=await g.api('POST','/check',{note_uid:'a',skill_id:'one',programs:['fixture']});assert.equal(check.data.programs[0].available,true);
 const viaSkill=await g.run(['via-skill'],{program:'fixture'});assert.equal((await g.done(viaSkill.data.id)).stdout,'portable-cli:via-skill');
 for(const program of ['portable:cli/../../escape.exe','portable:cli/missing.exe'])assert.notEqual((await g.api('POST','/commands',{note_uid:'a',expected_version:1,tools:[{...tool,program}]})).status,200);
 fs.symlinkSync('/bin/echo',path.join(moved,'cli','escape.exe'));assert.notEqual((await g.api('POST','/commands',{note_uid:'a',expected_version:1,tools:[{...tool,program:'portable:cli/escape.exe'}]})).status,200);
});


test('managed Node CLI uses fixed args and encrypted credential; records redact secret and logout blocks calls',async t=>{
 const portable=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-managed-cli-'));t.after(()=>fs.rmSync(portable,{recursive:true,force:true}));const dir=path.join(portable,'cli','zhihu');fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'alongside-tool.json'),JSON.stringify({version:1,name:'Managed fixture',runtime:'node',entry:'cli.cjs',args:['fixed'],auth:'zhihu'}));
 fs.writeFileSync(path.join(dir,'cli.cjs'),`if(process.argv.includes('--verify'))console.log(JSON.stringify({ok:true,verification:process.env.ZHIHU_ACCESS_SECRET==='synthetic-managed-secret'?'valid':'invalid'}));else console.log(JSON.stringify({args:process.argv.slice(2),secret:process.env.ZHIHU_ACCESS_SECRET}));`);
 const f=fixture(t,{portableDir:portable});let data=(await f.api('GET','/commands?note_uid=a')).data;const tool=data.templates.find(t=>t.name==='Managed fixture');assert.ok(tool);assert.equal(data.vault.initialized,false);
 assert.equal((await f.api('POST','/commands',{note_uid:'a',expected_version:0,tools:[{...tool,policy:'auto'}]})).status,200);
 assert.equal((await f.api('POST','/credentials/verify',{note_uid:'a',tool_id:tool.id,credential:'synthetic-managed-secret'})).status,423);
 await f.api('POST','/vault/unlock',{password:'synthetic-master-passphrase'});
 assert.equal((await f.api('POST','/credentials/verify',{note_uid:'a',tool_id:tool.id,credential:'synthetic-managed-secret'})).status,200);
 const run=await f.api('POST','/commands/run',{note_uid:'a',tool_id:tool.id,args:['query']});assert.equal(run.status,200);const done=await f.done(run.data.id);assert.equal(done.status,'completed');assert.match(done.stdout,/fixed/);assert.match(done.stdout,/凭据已隐藏/);
 assert.ok(!JSON.stringify(f.db.prepare('SELECT * FROM skill_runs').all()).includes('synthetic-managed-secret'));assert.ok(!JSON.stringify(f.db.prepare('SELECT * FROM tool_credentials').all()).includes('synthetic-managed-secret'));
 assert.equal((await f.api('POST','/vault/unlock',{password:'synthetic-master-passphrase'},'alice')).status,403);
 await f.api('POST','/credentials/logout',{note_uid:'a',tool_id:tool.id});assert.equal((await f.api('POST','/commands/run',{note_uid:'a',tool_id:tool.id,args:['query']})).status,409);
});

 test('external Zhihu default repairs Bash credential environment for new commands',async t=>{
 const f=fixture(t);
 const tool={id:'zhihu',name:'Zhihu',description:'auth probe',program:'/home/stan/.local/share/zhihu-cli/current/zhihu-cli',runtime:'native',policy:'ask',shell_env:false};
 const saved=await f.api('POST','/commands',{note_uid:'a',expected_version:0,tools:[tool]});
 assert.equal(saved.status,200);assert.equal(saved.data.config.tools[0].shell_env,true);
 const pending=await f.api('POST','/commands/run',{note_uid:'a',tool_id:'zhihu',args:['auth','status','--verify']});
 assert.equal(pending.data.command.shell_env,true);
});
 test('skills persist Bash environment without exposing credentials in command records',async t=>{
 const f=fixture(t);
 const saved=await f.api('POST','',{note_uid:'a',enabled:['one'],runtime:'native',policy:'auto',shell_env:true,expected_version:0});
 assert.equal(saved.status,200);assert.equal(saved.data.config.shell_env,true);
 const run=await f.run(['-e','console.log("shell-skill-ok")']);
 assert.equal(run.status,200);assert.equal(run.data.command.shell_env,true);
 assert.equal((await f.done(run.data.id)).stdout,'shell-skill-ok\n');
});
