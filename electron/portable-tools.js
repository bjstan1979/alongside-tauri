'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
// Seed only absent directories. Existing user tools and credentials are never overwritten.
// Best-effort convenience: a read-only/full portable volume must not abort app startup —
// the app tolerates absent tools (existsSync guards), so failures degrade to a warning.
function seedPortableTools(serverDir,portableDir){
 try{
  if(!portableDir)return;
  const source=path.join(serverDir,'search-tools','builtin-cli'),target=path.join(portableDir,'cli');
  if(!fs.existsSync(source))return;
  fs.mkdirSync(target,{recursive:true});
  for(const name of ['rdt','zhihu-cli']){
   const from=path.join(source,name),to=path.join(target,name);if(fs.existsSync(to)||!fs.existsSync(from))continue;
   const temp=path.join(target,'.seed-'+crypto.randomUUID());
   try{fs.cpSync(from,temp,{recursive:true,errorOnExist:true,force:false});if(!fs.existsSync(to))fs.renameSync(temp,to);}finally{fs.rmSync(temp,{recursive:true,force:true});}
  }
 }catch(e){console.warn('[portable-tools] 工具种子写入失败（忽略，不影响启动）：',e.message);}
}
module.exports={seedPortableTools};
