'use strict';
// One supervised command. Losing the parent IPC channel stops the process tree.
const {spawn,execFile}=require('node:child_process'),fs=require('node:fs'),path=require('node:path');
const taskkill=path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe');
let child,job,timer,reason=null,finished=false;
const send=m=>{if(process.connected)try{process.send(m);}catch{}};
function stop(why){
  if(finished)return;reason=reason||why;
  if(!child)return finish(null);
  if(job.wsl){
    try{const pid=fs.readFileSync(job.pidFile,'utf8').trim();if(/^\d+$/.test(pid))execFile('wsl.exe',['--distribution',job.distribution,'--exec','/bin/kill','-KILL','--','-'+pid],{windowsHide:true,timeout:5000},()=>{});}catch{}
    // The independent Linux timeout remains in force if the WSL client disappears.
    setTimeout(()=>{if(!finished)execFile(taskkill,['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>{});},5500).unref();
  }else if(process.platform==='win32')execFile(taskkill,['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>{});
  else try{process.kill(-child.pid,'SIGKILL');}catch{try{child.kill('SIGKILL');}catch{}}
}
function finish(code,error){
  if(finished)return;finished=true;clearTimeout(timer);
  send({type:'done',exit_code:code,status:reason||(error?'failed':code===0?'completed':job?.wsl&&code===124?'timed_out':'failed'),error:error?'无法启动程序，请检查运行依赖和路径。':null});
  try{if(job?.pidFile)fs.unlinkSync(job.pidFile);}catch{}
  setTimeout(()=>process.exit(0),20);
}
process.once('message',input=>{
  job=input;
  const env={...process.env};
  for(const k of Object.keys(env))if(k.startsWith('ALONGSIDE_')||['ELECTRON_RUN_AS_NODE','NODE_OPTIONS'].includes(k))delete env[k];
  if(job.env){if(job.env.PATH!==undefined)for(const key of Object.keys(env))if(key.toUpperCase()==='PATH')delete env[key];Object.assign(env,job.env);}
  env.ALONGSIDE_SKILL_DIR=job.skillDir;env.ALONGSIDE_WORKSPACE=job.workspace;
  try{child=spawn(job.program,job.args,{cwd:job.cwd,env,windowsHide:true,detached:process.platform!=='win32',stdio:['pipe','pipe','pipe']});}catch(e){return finish(null,e);}
  send({type:'started',pid:child.pid});
  for(const type of ['stdout','stderr']){let bytes=0;child[type].on('data',b=>{const left=Math.max(0,256000-bytes);bytes+=b.length;if(left)send({type,data:b.subarray(0,left).toString('base64')});if(left&&b.length>left)send({type:'truncated'});});}
  child.on('error',e=>finish(null,e));child.on('close',code=>finish(code));
  child.stdin.on('error',()=>{});child.stdin.end(job.stdin||'');
  timer=setTimeout(()=>stop('timed_out'),job.timeout_ms);
});
process.on('message',m=>{if(m?.cancel)stop('cancelled');});
process.on('disconnect',()=>{stop('interrupted');if(!child)process.exit(0);});
process.on('SIGTERM',()=>stop('interrupted'));
