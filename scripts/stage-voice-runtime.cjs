'use strict';
/* 桌面打包前暂存语音播报运行依赖（edge-tts-universal + ws 的纯 JS 依赖闭包）。
   背景：桥接服务按「纯文件 + node:sqlite」部署（resources/server 不带 node_modules），
   TTS 模块需要 edge-tts-universal / ws。
   用法：node scripts/stage-voice-runtime.cjs */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'node_modules');
const DEST = path.join(ROOT, '.voice-runtime', 'node_modules');
const ENTRIES = ['edge-tts-universal', 'ws'];

function readJson(p){ return JSON.parse(fs.readFileSync(p, 'utf8')); }

function walkDeps(name, seen, optional=false){
  if(seen.has(name)) return;
  const pkgPath = path.join(SRC, name, 'package.json');
  if(!fs.existsSync(pkgPath)){
    if(optional) return;
    throw new Error(`缺少依赖包：node_modules/${name}（先在仓库根 npm install）`);
  }
  seen.add(name);
  const pkg = readJson(pkgPath);
  for(const dep of Object.keys(pkg.dependencies || {})) walkDeps(dep, seen);
  for(const dep of Object.keys(pkg.optionalDependencies || {})){
    try{ walkDeps(dep, seen, true); }catch(e){ if(!optional) throw e; }
  }
}

function copyPkg(name, fromDir){
  const from = path.join(fromDir, name);
  const to = path.join(DEST, name);
  fs.cpSync(from, to, { recursive: true });
}

function main(){
  const seen = new Set();
  for(const entry of ENTRIES) walkDeps(entry, seen);
  fs.rmSync(DEST, { recursive: true, force: true });
  fs.mkdirSync(DEST, { recursive: true });
  const names = [...seen].sort();
  for(const name of names) copyPkg(name, SRC);
  fs.writeFileSync(path.join(DEST, '..', 'README.txt'),
    `TTS 运行依赖暂存（scripts/stage-voice-runtime.cjs 生成，勿手改）\n` +
    `来源：仓库根 node_modules 纯 JS 依赖闭包\n` +
    `闭包包数：${names.length}（${names.join(' ')}）\n`);
  console.log(`TTS 依赖暂存完成：${names.length} 个包 -> ${path.relative(ROOT, DEST)}`);
}

main();
