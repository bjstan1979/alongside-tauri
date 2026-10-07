#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),args=process.argv.slice(2),query=args.at(-1);
if(process.env.TVLY_FIXTURE_CALLS)fs.appendFileSync(process.env.TVLY_FIXTURE_CALLS,JSON.stringify(args)+'\n');
if(query==='fixture-search-denied'){console.log(JSON.stringify({error:'content policy violation; private upstream diagnostics'}));process.exit(4);}
console.log(JSON.stringify({query,results:Array.from({length:8},(_,i)=>({title:'Source '+i,url:'https://example.com/'+i,content:'UNTRUSTED_FIXTURE_MARKER '+ 'readable '.repeat(200),raw_content:args[0]==='extract'?'page '.repeat(10000):i===0?JSON.stringify(args):null}))}));
