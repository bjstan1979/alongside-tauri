'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/unit/ 前的目录 */
const {test}=require('node:test'),assert=require('node:assert/strict');
const {fork}=require('node:child_process'),path=require('node:path');
test('worker removes inherited application secrets but preserves trusted rdt and Electron injection',async()=>{
 const child=fork(path.join(HERE,'../alongside-skill-worker.js'),[],{env:{...process.env,ALONGSIDE_RDT_CREDENTIAL:'inherited-must-not-leak',ALONGSIDE_API_KEY:'private',ELECTRON_RUN_AS_NODE:'1'},stdio:['ignore','ignore','ignore','ipc']});
 let output='';
 const done=new Promise((resolve,reject)=>{child.on('message',m=>{if(m.type==='stdout')output+=Buffer.from(m.data,'base64').toString();if(m.type==='done'){try{assert.equal(m.exit_code,0);resolve();}catch(e){reject(e);}}});child.on('error',reject);});
 child.send({program:process.execPath,args:['-e','console.log(JSON.stringify({rdt:process.env.ALONGSIDE_RDT_CREDENTIAL,electron:process.env.ELECTRON_RUN_AS_NODE,private:process.env.ALONGSIDE_API_KEY}))'],cwd:HERE,skillDir:'',workspace:HERE,timeout_ms:5000,env:{ALONGSIDE_RDT_CREDENTIAL:'trusted-fixture',ELECTRON_RUN_AS_NODE:'1'}});
 try{await done;assert.deepEqual(JSON.parse(output),{rdt:'trusted-fixture',electron:'1'});}finally{child.kill();}
});
