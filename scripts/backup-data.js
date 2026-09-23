#!/usr/bin/env node
'use strict';
const {verify,prepare}=require('../alongside-backup-data.js');
const [command,source,dest]=process.argv.slice(2);
try{
  if(command==='verify'&&source&&!dest)console.log(JSON.stringify({verified:true,...verify(source)},null,2));
  else if(command==='prepare'&&source&&dest)console.log(JSON.stringify(prepare(source,dest),null,2));
  else throw Error('用法：node scripts/backup-data.js verify 快照目录 | prepare 快照目录 全新的恢复目录');
}catch(e){console.error(e.message);process.exitCode=1;}
