'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/integration/ 前的目录 */
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const net = require('node:net');
const http = require('node:http');
const crypto = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {FILES} = require('../_server-files.js');
const ROOT = path.resolve(HERE, '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function freePort(){ return 26000 + Math.floor(Math.random() * 500); }
function makeInstance(){
  const dir = require('../_harness').tempDir('alongside-longrun-');   /* exit 时随进程清理 */
  for(const file of FILES) fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
  fs.mkdirSync(path.join(dir, 'images'));
  return {dir, port:freePort()};
}
async function start(inst){
  const child = spawn(process.execPath, [path.join(inst.dir, 'alongside-bridge.js'), String(inst.port)], {
    cwd: inst.dir,
    env: {...process.env, ALONGSIDE_HOST:'127.0.0.1', ALONGSIDE_TOKEN:'longrun-test', ALONGSIDE_DATA_DIR:inst.dir},
    stdio:['ignore','ignore','pipe']
  });
  let stderr=''; child.stderr.on('data', chunk => { stderr += String(chunk); });
  const startupStarted=Date.now();
  const startupTimeoutMs=Number(process.env.BRIDGE_STARTUP_TIMEOUT_MS || 30000);
  for(let i=0;Date.now()-startupStarted<startupTimeoutMs;i++){
    try{
      const response = await fetchBounded(`http://127.0.0.1:${inst.port}/api/session`, {headers:{'X-Alongside-Token':'longrun-test'}}, 1000);
      if(response.ok || response.status === 401) return {child, stderr:()=>stderr};
    }catch{}
    if(child.exitCode !== null) throw new Error(`bridge exited ${child.exitCode}: ${stderr}`);
    await sleep(50);
  }
  const dbPath=path.join(inst.dir,'alongside.db');
  let dbBytes=0; try{ dbBytes=fs.statSync(dbPath).size; }catch{}
  child.kill('SIGTERM');
  throw new Error(`bridge startup timeout after ${Date.now()-startupStarted}ms (pid=${child.pid}, exit=${child.exitCode}, dbBytes=${dbBytes}): ${stderr}`);
}
async function stop(child){
  if(!child || child.exitCode !== null) return;
  const exited=new Promise(resolve=>child.once('exit',resolve));
  child.kill('SIGTERM');
  await Promise.race([exited,sleep(3000)]);
  if(child.exitCode===null){ child.kill('SIGKILL'); await Promise.race([exited,sleep(1000)]); }
}
async function fetchBounded(url, options={}, timeoutMs=5000){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{ return await fetch(url,{...options,signal:controller.signal}); }
  finally{ clearTimeout(timer); }
}
function rssBytes(pid){
  try{
    const match=fs.readFileSync(`/proc/${pid}/status`,'utf8').match(/^VmRSS:\s+(\d+) kB$/m);
    return match ? Number(match[1])*1024 : null;
  }catch{return null;}
}
function percentile(values, p){
  if(!values.length) return 0;
  const sorted=[...values].sort((a,b)=>a-b);
  return sorted[Math.min(sorted.length-1, Math.floor((sorted.length-1)*p))];
}
function average(values){ return values.length ? values.reduce((a,b)=>a+b,0)/values.length : 0; }
async function startChaosProxy(inst){
  const targetPort=inst.port;
  const evidence={delayed:0,dropped:0};
  const server=http.createServer((req,res)=>{
    const drop=req.headers['x-chaos-drop']==='1';
    const delay=Number(req.headers['x-chaos-delay-ms']||0);
    const headers={...req.headers}; delete headers['x-chaos-drop']; delete headers['x-chaos-delay-ms'];
    const upstream=http.request({host:'127.0.0.1',port:targetPort,path:req.url,method:req.method,headers}, response=>{
      const send=()=>{ res.writeHead(response.statusCode,response.headers); response.pipe(res); };
      if(drop){
        response.on('error',()=>{});
        evidence.dropped++;
        response.destroy(); res.destroy();
      }else if(delay){
        evidence.delayed++;
        const timer=setTimeout(()=>{ if(!res.destroyed)send(); else response.destroy(); },delay);
        res.once('close',()=>{ clearTimeout(timer); response.destroy(); });
      }else send();
    });
    const timeout=setTimeout(()=>upstream.destroy(new Error('proxy upstream timeout')),5000);
    upstream.once('close',()=>clearTimeout(timeout));
    upstream.on('error',()=>{ if(!res.headersSent) res.writeHead(502); res.destroy(); });
    res.on('error',()=>{});
    res.once('close',()=>{ if(!res.writableEnded) upstream.destroy(); });
    req.pipe(upstream);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {server,evidence,base:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(resolve=>{ server.close(()=>resolve()); server.closeAllConnections?.(); })};
}
async function inFlightAbort(proxy, headers){
  const before=proxy.evidence.delayed;
  const controller=new AbortController();
  const result=new Promise(resolve=>{
    fetch(`${proxy.base}/api/notes?q=in-flight-cancelled`, {headers:{...headers,'X-Chaos-Delay-Ms':'500'},signal:controller.signal})
      .then(()=>resolve({ok:false}))
      .catch(error=>resolve({ok:error.name==='AbortError'||error.code==='ABORT_ERR'}));
    setTimeout(()=>resolve({timeout:true}),1000).unref();
  });
  const deadline=Date.now()+1000;
  while(proxy.evidence.delayed===before && Date.now()<deadline)await sleep(5);
  controller.abort();
  assert.equal(proxy.evidence.delayed,before+1,'Bridge response must reach proxy before cancellation');
  const outcome=await result;
  if(outcome.timeout) throw new Error('in-flight abort timeout');
  return outcome.ok;
}

test(`bridge chaos soak survives traffic, cancellation, disconnect, crash and restart (${Math.max(1, Number(process.env.BRIDGE_LONGRUN_SECONDS || 5))}s)`, async t=>{
  const inst=makeInstance();
  let run=await start(inst); t.after(()=>stop(run.child));
  const base=`http://127.0.0.1:${inst.port}`;
  const proxy=await startChaosProxy(inst); t.after(()=>proxy.close());
  const headers={'X-Alongside-Token':'longrun-test','Content-Type':'application/json'};
  const seconds=Math.max(1, Number(process.env.BRIDGE_LONGRUN_SECONDS || 5));
  const deadline=Date.now()+seconds*1000;
  const latencies=[]; const rss=[]; const acknowledged=new Map();
  let writes=0, reads=0, cancelled=0, networkFailures=0, crashWindowFailures=0, unexpectedFailures=0, forcedCrashes=0, restarts=0;
  let chaosDone=false, crashRecoveryActive=false;
  let chaosError=null;
  const chaos= (async()=>{
    if(seconds < 10) return;
    await sleep(Math.min(30000, Math.max(5000, seconds*250)));
    if(Date.now() >= deadline || run.child.exitCode !== null) return;
    forcedCrashes++; crashRecoveryActive=true;
    const killedPid=run.child.pid;
    process.kill(killedPid,'SIGKILL');
    for(let i=0; i<60; i++){
      if(run.child.exitCode!==null) break;
      try{ process.kill(killedPid,0); }catch{ break; }
      await sleep(50);
    }
    let dead=false;
    try{ process.kill(killedPid,0); }catch{ dead=true; }
    if(!dead) throw new Error('bridge did not exit after SIGKILL');
    let recovered=null, lastError=null;
    for(let attempt=0; attempt<10 && !recovered; attempt++){
      try{ recovered=await start(inst); }
      catch(error){ lastError=error; await sleep(250); }
    }
    if(!recovered) throw lastError || new Error('bridge restart failed');
    run=recovered; restarts++; chaosDone=true; crashRecoveryActive=false;
  })().catch(error=>{ chaosError=error; });
  let nextProgress=Date.now()+10000;
  while(Date.now()<deadline){
    const started=Date.now();
    try{
      const session=`soak-${writes % 4}`;
      const title=`长时测试 ${writes}`;
      const content_md=`# ${writes}\n\n持续运行。`;
      const write=await fetchBounded(`${base}/api/notes`, {method:'POST',headers,body:JSON.stringify({session,title,content_md})});
      assert.equal(write.status,200); writes++;
      acknowledged.set(title, crypto.createHash('sha256').update(content_md).digest('hex'));
      const read=await fetchBounded(`${base}/api/notes?q=长时`, {headers});
      assert.equal(read.status,200); reads++;
    }catch(error){
      const transport=error instanceof TypeError && ['ECONNREFUSED','ECONNRESET','UND_ERR_SOCKET'].includes(error.cause?.code);
      if(crashRecoveryActive && transport)crashWindowFailures++;
      else { unexpectedFailures++; throw error; }
    }
    latencies.push(Date.now()-started);
    const memory=rssBytes(run.child.pid); if(memory !== null) rss.push(memory);
    if(writes>0 && (writes % 10) === 0 && !crashRecoveryActive){
      assert.equal(await inFlightAbort(proxy, headers),true,'client must observe actual abort'); cancelled++;
      const before=proxy.evidence.dropped;
      let transportError=null;
      try{
        await fetchBounded(`${proxy.base}/api/notes?q=connection-drop`, {headers:{...headers,'X-Chaos-Drop':'1'}},1000);
      }catch(error){ transportError=error; }
      assert.equal(proxy.evidence.dropped,before+1,'drop must follow a real Bridge response');
      assert.equal(transportError?.name,'TypeError','HTTP errors and timeouts are not transport drops');
      assert.ok(['UND_ERR_SOCKET','ECONNRESET'].includes(transportError.cause?.code));
      networkFailures++;
      const recovered=await fetchBounded(`${proxy.base}/api/notes?q=recovery`,{headers});
      assert.equal(recovered.status,200,'proxy and Bridge must serve after faults');
    }
    if(Date.now()>=nextProgress){
      const current=rss.at(-1);
      console.log(JSON.stringify({progressSeconds:Math.round((Date.now()-(deadline-seconds*1000))/1000),writes,reads,cancelled,networkFailures,forcedCrashes,rssMiB:current?Number((current/1048576).toFixed(1)):null}));
      nextProgress+=10000;
    }
  }
  await chaos;
  if(chaosError) throw chaosError;
  assert.ok(writes >= 1); assert.ok(reads <= writes);
  assert.equal(unexpectedFailures, 0);
  assert.ok(cancelled>0 && networkFailures>0,'faults must actually occur');
  if(seconds>=10){ assert.equal(forcedCrashes,1); assert.ok(restarts>=1); }
  assert.equal(proxy.evidence.dropped,networkFailures);
  assert.equal(proxy.evidence.delayed,cancelled);
  await stop(run.child);
  run=await start(inst); restarts++;
  const after=await fetchBounded(`${base}/api/notes?q=长时`, {headers});
  assert.equal(after.status,200);
  await stop(run.child);
  const db=new DatabaseSync(path.join(inst.dir,'alongside.db'));
  const integrity=db.prepare('PRAGMA integrity_check').get().integrity_check;
  assert.equal(integrity,'ok');
  const duplicateUids=Number(db.prepare("SELECT count(*) n FROM (SELECT note_uid FROM notes GROUP BY note_uid HAVING count(*)>1)").get().n);
  assert.equal(duplicateUids,0);
  const orphanShelves=Number(db.prepare("SELECT count(*) n FROM notes n LEFT JOIN bookshelves b ON b.user=n.user AND b.bookshelf_uid=n.bookshelf_uid WHERE n.bookshelf_uid IS NOT NULL AND b.bookshelf_uid IS NULL").get().n);
  assert.equal(orphanShelves,0);
  const orphanRevisions=Number(db.prepare("SELECT count(*) n FROM note_revisions r LEFT JOIN notes n ON n.user=r.user AND n.note_uid=r.note_uid WHERE n.note_uid IS NULL").get().n);
  assert.equal(orphanRevisions,0);
  const duplicateClientIds=Number(db.prepare("SELECT count(*) n FROM (SELECT user,client_id FROM messages WHERE client_id IS NOT NULL GROUP BY user,client_id HAVING count(*)>1)").get().n);
  assert.equal(duplicateClientIds,0);
  const rows=db.prepare("SELECT title,content_md FROM notes WHERE title LIKE '长时测试 %'").all();
  const persisted=rows.length;
  const persistedByTitle=new Map(rows.map(row=>[row.title,crypto.createHash('sha256').update(String(row.content_md)).digest('hex')]));
  for(const [title,hash] of acknowledged) assert.equal(persistedByTitle.get(title),hash,`content mismatch for ${title}`);
  assert.equal(persisted, acknowledged.size);
  const checkpoint=db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all();
  assert.equal(checkpoint.length,1);
  assert.equal(checkpoint[0].busy,0,'WAL checkpoint must not be blocked');
  assert.equal(checkpoint[0].log,0,'TRUNCATE must leave zero WAL frames');
  assert.equal(checkpoint[0].checkpointed,0);
  db.close();
  const reopened=new DatabaseSync(path.join(inst.dir,'alongside.db'));
  try{
    assert.equal(reopened.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    for(const row of reopened.prepare("SELECT title,content_md FROM notes WHERE title LIKE '长时测试 %'").all()){
      assert.equal(crypto.createHash('sha256').update(row.content_md).digest('hex'),acknowledged.get(row.title));
    }
  }finally{ reopened.close(); }
  await stop(run.child);
  const first=rss.slice(0,Math.max(1,Math.floor(rss.length*.1)));
  const middle=rss.slice(Math.floor(rss.length*.45),Math.floor(rss.length*.55));
  const last=rss.slice(Math.floor(rss.length*.9));
  const rssAvailable=rss.length>0;
  if(rssAvailable) assert.ok(Math.max(...rss)<256*1024*1024);
  console.log(JSON.stringify({durationSeconds:seconds,writes,reads,cancelled,networkFailures,crashWindowFailures,unexpectedFailures,forcedCrashes,restarts,persisted,rssAvailable,rssSamples:rss.length,rssMiB:rssAvailable?{min:(Math.min(...rss)/1048576).toFixed(1),max:(Math.max(...rss)/1048576).toFixed(1),first10Avg:(average(first)/1048576).toFixed(1),middle10Avg:(average(middle)/1048576).toFixed(1),last10Avg:(average(last)/1048576).toFixed(1)}:null,latencyMs:{p50:percentile(latencies,.5),p95:percentile(latencies,.95),p99:percentile(latencies,.99),max:Math.max(...latencies)}}));
  assert.notEqual(run.child.exitCode, null);
 });
