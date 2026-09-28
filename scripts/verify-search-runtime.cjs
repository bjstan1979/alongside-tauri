'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),runtime=path.join(root,'.search-runtime/win32-x64');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
let manifest;try{manifest=JSON.parse(fs.readFileSync(path.join(runtime,'manifest.json')));}catch{throw Error('请先运行 python3 scripts/prepare-search-runtime.py 准备内置搜索运行时。');}
for(const [file,hash] of Object.entries(manifest))if(sha(fs.readFileSync(path.join(runtime,file)))!==hash)throw Error('搜索运行时校验失败：'+file);
for(const file of ['python.exe','tvly.py','Lib/site-packages/tavily_cli/cli.py','vcruntime140.dll'])if(!manifest[file])throw Error('缺少 '+file);
const skill=path.join(root,'search-tools/anysearch');
for(const line of fs.readFileSync(path.join(skill,'SHA256SUMS.txt'),'utf8').trim().split('\n')){const [hash,file]=line.trim().split(/\s+/);if(sha(fs.readFileSync(path.join(skill,file)))!==hash)throw Error('AnySearch 校验失败：'+file);}
for(const dir of [skill,path.join(skill,'scripts')])if(fs.existsSync(path.join(dir,'.env')))throw Error('禁止打包本地 AnySearch .env 凭据。');
console.log('PASS pinned tvly runtime and AnySearch scripts');
