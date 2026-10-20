'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/unit/ 前的目录 */
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DatabaseSync}=require('node:sqlite'),{createManager,readManifest}=require('../../search-tools/tool-manager.cjs');
const password='synthetic-master-passphrase',secret='synthetic-private-secret';
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-vault-')),file=path.join(root,'alongside-tool.json');
 fs.writeFileSync(file,JSON.stringify({version:1,name:'fixture',runtime:'node',entry:'cli.cjs',args:['fixed argument'],auth:'zhihu'}));
 fs.writeFileSync(path.join(root,'cli.cjs'),`const secret=process.env.ZHIHU_ACCESS_SECRET;if(secret==='slow-secret')setTimeout(()=>console.log(JSON.stringify({ok:true,verification:'valid'})),800);else if(secret==='${secret}')console.log(JSON.stringify({ok:true,verification:'valid'}));else{console.log(JSON.stringify({ok:false,verification:'invalid'}));process.exitCode=3;}`);
 const db=new DatabaseSync(path.join(root,'state.db'));let time=Date.now();const manager=createManager({db,root,codeRoot:path.resolve(HERE,'..'),now:()=>time});
 t.after(()=>{manager.close();db.close();fs.rmSync(root,{recursive:true,force:true});});
 return {root,file,db,manager,manifest:()=>readManifest(file),advance:n=>time+=n};
}
test('vault only saves verified credentials, encrypts disk, isolates accounts and survives lock/restart/move',async t=>{
 const f=fixture(t),m=f.manifest();assert.equal(f.manager.vaultStatus('owner').initialized,false);
 await assert.rejects(f.manager.verify('owner','tool',m,secret),/解锁/);
 await f.manager.unlock('owner',password);const result=await f.manager.verify('owner','tool',m,secret);assert.equal(result.saved,true);
 const ciphertext=f.db.prepare('SELECT * FROM tool_credentials').get();assert.ok(!JSON.stringify(ciphertext).includes(secret));assert.ok(!fs.readFileSync(path.join(f.root,'state.db')).includes(Buffer.from(secret)));
 await assert.rejects(f.manager.verify('owner','tool',m,'invalid-secret'),/凭据无效/);assert.equal(f.db.prepare('SELECT blob FROM tool_credentials').get().blob,ciphertext.blob);
 const job=await f.manager.launch(m,['hello'],{user:'owner',id:'tool'});assert.equal(job.env.ZHIHU_ACCESS_SECRET,secret);assert.deepEqual(job.args.slice(1),['fixed argument','hello']);assert.ok(!job.args.includes(secret));
 await f.manager.unlock('alice','another-master-password');assert.equal(f.manager.credentialStatus('alice','tool',m).saved,false);await assert.rejects(f.manager.launch(m,[],{user:'alice',id:'tool'}),/配置并验证/);
 f.manager.lock('owner');await assert.rejects(f.manager.launch(m,[],{user:'owner',id:'tool'}),/解锁/);await assert.rejects(f.manager.unlock('owner','wrong-long-password'),/不正确/);await f.manager.unlock('owner',password);
 f.advance(16*60000);assert.equal(f.manager.vaultStatus('owner').unlocked,false);
 const moved=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-vault-moved-'));t.after(()=>fs.rmSync(moved,{recursive:true,force:true}));fs.copyFileSync(path.join(f.root,'state.db'),path.join(moved,'state.db'));fs.copyFileSync(f.file,path.join(moved,'alongside-tool.json'));fs.copyFileSync(path.join(f.root,'cli.cjs'),path.join(moved,'cli.cjs'));
 const db=new DatabaseSync(path.join(moved,'state.db')),manager=createManager({db,root:moved,codeRoot:path.resolve(HERE,'..')});try{await manager.unlock('owner',password);assert.equal((await manager.launch(readManifest(path.join(moved,'alongside-tool.json')),[],{user:'owner',id:'tool'})).env.ZHIHU_ACCESS_SECRET,secret);}finally{manager.close();db.close();}
});
test('manifest changes, lock during verification, forgotten password reset, and failed checks cannot poison the vault',async t=>{
 const f=fixture(t);await f.manager.unlock('owner',password);let m=f.manifest();
 const slow=f.manager.verify('owner','tool',m,'slow-secret');await new Promise(r=>setTimeout(r,50));f.manager.lock('owner');await assert.rejects(slow,/解锁/);assert.equal(f.db.prepare('SELECT count(*) n FROM tool_credentials').get().n,0);
 await f.manager.unlock('owner',password);await f.manager.verify('owner','tool',m,secret);
 const config=JSON.parse(fs.readFileSync(f.file));config.args=['changed'];fs.writeFileSync(f.file,JSON.stringify(config));m=f.manifest();await assert.rejects(f.manager.launch(m,[],{user:'owner',id:'tool'}),/变化/);
 assert.equal(f.manager.credentialStatus('owner','tool',m).changed,true);await assert.rejects(f.manager.launch(m,['auth','set','do-not-log'],{user:'owner',id:'tool'}),/管理凭据/);
 f.manager.reset('owner');assert.equal(f.manager.vaultStatus('owner').initialized,false);assert.equal(f.db.prepare('SELECT count(*) n FROM tool_credentials').get().n,0);await f.manager.unlock('owner','replacement-master-pass');
});
test('manifest rejects traversal and escaped entry links; rdt imports only Reddit cookies',async t=>{
 const f=fixture(t),config=JSON.parse(fs.readFileSync(f.file));config.entry='../outside';fs.writeFileSync(f.file,JSON.stringify(config));assert.throws(()=>f.manifest(),/相对路径/);
 const external=path.join(os.tmpdir(),'outside-tool-'+Date.now());fs.writeFileSync(external,'');t.after(()=>fs.rmSync(external,{force:true}));fs.symlinkSync(external,path.join(f.root,'escape'));config.entry='escape';fs.writeFileSync(f.file,JSON.stringify(config));assert.throws(()=>f.manifest(),/超出目录/);
 await f.manager.unlock('owner',password);const m={...config,runtime:'python',auth:'rdt',entryPath:path.join(f.root,'cli.cjs'),dir:f.root};
 const payload=JSON.stringify([{domain:'.reddit.com',name:'reddit_session',value:'cookie-secret'},{domain:'.example.com',name:'private',value:'must-not-transfer'}]);
 const launch=await f.manager.launch(m,[],{user:'owner',id:'rdt',credential:payload});assert.equal(JSON.parse(launch.env.ALONGSIDE_RDT_CREDENTIAL).cookies.reddit_session,'cookie-secret');assert.ok(!JSON.stringify(launch).includes('must-not-transfer'));
});
