'use strict';
/* 桌面打包前暂存语音运行依赖（transcribe.cpp + edge-tts-universal 的依赖闭包）。
   背景：桥接服务按「纯文件 + node:sqlite」部署（resources/server 不带 node_modules），
   但语音模块需要 transcribe-cpp（koffi FFI + 平台预编译包）与 edge-tts-universal。
   本脚本从仓库根 node_modules 按 package.json 依赖闭包拷贝到 .voice-runtime/node_modules，
   electron-builder.yml 将其作为 extraResources 放进 resources/server/node_modules。
   免网络、版本与根安装严格一致；新增语音依赖只需重新运行本脚本（desktop:package 已串联）。
   用法：node scripts/stage-voice-runtime.cjs */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'node_modules');
const DEST = path.join(ROOT, '.voice-runtime', 'node_modules');
const ENTRIES = ['transcribe-cpp', 'edge-tts-universal'];

function readJson(p){ return JSON.parse(fs.readFileSync(p, 'utf8')); }

function walkDeps(name, seen){
  if(seen.has(name)) return;
  seen.add(name);
  const pkgPath = path.join(SRC, name, 'package.json');
  if(!fs.existsSync(pkgPath)) throw new Error(`缺少依赖包：node_modules/${name}（先在仓库根 npm install）`);
  const pkg = readJson(pkgPath);
  for(const dep of Object.keys(pkg.dependencies || {})) walkDeps(dep, seen);
}

function copyPkg(name){
  const from = path.join(SRC, name);
  const to = path.join(DEST, name);
  fs.cpSync(from, to, { recursive: true });
}

function main(){
  const seen = new Set();
  for(const entry of ENTRIES) walkDeps(entry, seen);
  fs.rmSync(DEST, { recursive: true, force: true });
  fs.mkdirSync(DEST, { recursive: true });
  const names = [...seen].sort();
  for(const name of names) copyPkg(name);
  /* 顶层 package.json 不写（node 解析只需要包目录本身）；留个清单说明来源 */
  fs.writeFileSync(path.join(DEST, '..', 'README.txt'),
    `语音运行依赖暂存（scripts/stage-voice-runtime.cjs 生成，勿手改）\n来源：仓库根 node_modules\n包数：${names.length}\n`);
  console.log(`语音依赖暂存完成：${names.length} 个包 -> ${path.relative(ROOT, DEST)}`);
}

main();
