'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
// Seed only absent directories. Existing user tools and credentials are never overwritten.
function seedPortableTools(serverDir,portableDir){
 if(!portableDir)return;
 const source=path.join(serverDir,'search-tools','builtin-cli'),target=path.join(portableDir,'cli');
 if(!fs.existsSync(source))return;
 fs.mkdirSync(target,{recursive:true});
 for(const name of ['rdt','zhihu-cli']){
  const from=path.join(source,name),to=path.join(target,name);if(fs.existsSync(to)||!fs.existsSync(from))continue;
  const temp=path.join(target,'.seed-'+crypto.randomUUID());
  try{fs.cpSync(from,temp,{recursive:true,errorOnExist:true,force:false});if(!fs.existsSync(to))fs.renameSync(temp,to);}finally{fs.rmSync(temp,{recursive:true,force:true});}
 }
}
module.exports={seedPortableTools};
