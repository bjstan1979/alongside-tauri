'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');
const {FILES} = require('./_server-files.js');
const ROOT = path.resolve(__dirname, '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function freePort(){ return 26000 + Math.floor(Math.random() * 500); }
function makeInstance(){
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-longrun-'));
  for(const file of FILES) fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
  fs.mkdirSync(path.join(dir, 'images'));
  const port = freePort();
  return {dir, port};
}
async function start(inst){
  const child = spawn(process.execPath, [path.join(inst.dir, 'alongside-bridge.js'), String(inst.port)], {
    cwd: inst.dir,
    env: {...process.env, ALONGSIDE_HOST:'127.0.0.1', ALONGSIDE_TOKEN:'longrun-test', ALONGSIDE_DATA_DIR:inst.dir},
    stdio:['ignore','ignore','pipe']
  });
  let stderr=''; child.stderr.on('data', chunk => { stderr += String(chunk); });
  for(let i=0;i<120;i++){
    try{
      const response = await fetch(`http://127.0.0.1:${inst.port}/api/session`, {headers:{'X-Alongside-Token':'longrun-test'}});
      if(response.ok || response.status === 401) return {child, stderr:()=>stderr};
    }catch{}
    if(child.exitCode !== null) throw new Error(`bridge exited ${child.exitCode}: ${stderr}`);
    await sleep(50);
  }
  child.kill('SIGTERM'); throw new Error(`bridge startup timeout: ${stderr}`);
}
async function stop(child){
  if(child.exitCode !== null) return;
  await new Promise(resolve => { child.once('exit', resolve); child.kill('SIGTERM'); });
}

test('bridge survives repeated API traffic, restart, and SIGTERM during active traffic', async t=>{
  const inst=makeInstance();
  let run=await start(inst); t.after(()=>stop(run.child));
  const base=`http://127.0.0.1:${inst.port}`;
  const headers={'X-Alongside-Token':'longrun-test','Content-Type':'application/json'};
  const seconds=Math.max(1, Number(process.env.BRIDGE_LONGRUN_SECONDS || 5));
  const deadline=Date.now()+seconds*1000;
  let writes=0, reads=0;
  while(Date.now()<deadline){
    const session=`soak-${writes % 4}`;
    const write=await fetch(`${base}/api/notes`, {method:'POST',headers,body:JSON.stringify({session,title:`长时测试 ${writes}`,content_md:`# ${writes}\n\n持续运行。`})});
    assert.equal(write.status,200); writes++;
    const read=await fetch(`${base}/api/notes?q=长时`, {headers});
    assert.equal(read.status,200); reads++;
  }
  assert.ok(writes >= 1); assert.equal(reads,writes);
  await stop(run.child);
  run=await start(inst);
  t.after(()=>stop(run.child));
  const after=await fetch(`${base}/api/notes?q=长时`, {headers});
  assert.equal(after.status,200);
  const data=await after.json();
  const db=new DatabaseSync(path.join(inst.dir,'alongside.db'));
  assert.ok(db.prepare("SELECT count(*) n FROM notes WHERE title LIKE '长时测试 %'").get().n >= writes);
  db.close();
  await stop(run.child);
  assert.notEqual(run.child.exitCode, null);
});
