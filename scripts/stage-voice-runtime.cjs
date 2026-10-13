'use strict';
/* 桌面打包前暂存语音运行依赖（transcribe.cpp + edge-tts-universal 的依赖闭包）。
   背景：桥接服务按「纯文件 + node:sqlite」部署（resources/server 不带 node_modules），
   但语音模块需要 transcribe-cpp（koffi FFI + 平台预编译包）与 edge-tts-universal。
   本脚本分两步生成 .voice-runtime/node_modules（electron-builder.yml 将其放进
   resources/server/node_modules）：
     1) 从仓库根 node_modules 按依赖闭包拷贝（免网络、版本与根安装一致）；
     2) 用 npm --os=win32 --cpu=x64 交叉安装同版本条目，取回 win32 平台原生包
        （@transcribe-cpp/win32-x64-cpu-vulkan、@koromix/koffi-win32-x64 等），
        覆盖合并 transcribe-cpp/koffi 及全部 @scope 平台包——保证引擎在
        Windows 桌面上能加载原生库（Linux 交叉构建机根目录里只有 linux 包）。
   新增语音依赖只需改 ENTRIES 并重新运行本脚本（desktop:package 已串联）。
   用法：node scripts/stage-voice-runtime.cjs */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'node_modules');
const DEST = path.join(ROOT, '.voice-runtime', 'node_modules');
const ENTRIES = ['transcribe-cpp', 'edge-tts-universal', 'ws'];

function readJson(p){ return JSON.parse(fs.readFileSync(p, 'utf8')); }

function versionOf(name){
  return readJson(path.join(SRC, name, 'package.json')).version;
}

function walkDeps(name, seen, optional=false){
  if(seen.has(name)) return;
  const pkgPath = path.join(SRC, name, 'package.json');
  if(!fs.existsSync(pkgPath)){
    if(optional)return;
    throw new Error(`缺少依赖包：node_modules/${name}（先在仓库根 npm install）`);
  }
  seen.add(name);
  const pkg = readJson(pkgPath);
  for(const dep of Object.keys(pkg.dependencies || {})) walkDeps(dep, seen);
  for(const dep of Object.keys(pkg.optionalDependencies || {})){
    /* npm may omit platform-specific optional packages from the host tree;
       cross-install below supplies the Windows variants when available. */
    try{ walkDeps(dep, seen, true); }catch(e){ if(!optional)throw e; }
  }
}

function copyPkg(name, fromDir){
  const from = path.join(fromDir, name);
  const to = path.join(DEST, name);
  fs.cpSync(from, to, { recursive: true });
}

function assertNativesStaged(copied){
  const names = new Set(copied);
  const present = prefix => names.has(prefix) || (() => {
    const slash = prefix.indexOf('/');
    if(slash < 0)return fs.existsSync(path.join(DEST,prefix));
    const scope = prefix.slice(0,slash), pkg = prefix.slice(slash+1);
    return fs.existsSync(path.join(DEST,scope,pkg));
  })();
  const missing = [
    ['@transcribe-cpp/win32-x64-cpu-vulkan', 'transcribe-cpp win32 原生包'],
    ['@koromix/koffi-win32-x64', 'koffi win32 原生包'],
  ].filter(([prefix]) => !present(prefix));
  if(missing.length) throw new Error('暂存目录缺少：' + missing.map(([,m])=>m).join('、') + '；桌面包将无法加载语音引擎，已中止。');
}

function stageWin32Natives(){
  /* win32 宿主上交叉安装无意义（根 node_modules 本就含 win32 原生包），
     且 execFileSync('npm') 在 Windows 无 shell 时会 ENOENT（应为 npm.cmd）——直接跳过。 */
  if(process.platform === 'win32'){
    assertNativesStaged([]);
    return [];
  }
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'voice-win32-'));
  try{
  const specs = ENTRIES.map(n => `${n}@${versionOf(n)}`);
  /* npm run 会把用户 .npmrc 的 allow-scripts 经 npm_config_* 注入子进程，
     触发 EALLOWSCRIPTS；大小写不敏感地剔除（npm run 可能导出任意大小写变体），
     并把 cwd 设为临时目录避免被视为项目安装 */
  const env = { ...process.env };
  for(const k of Object.keys(env))if(/^npm_config_allow_scripts/i.test(k))delete env[k];
  execFileSync('npm', ['install', '--prefix', tmp, '--omit=dev', '--no-audit', '--no-fund',
    '--loglevel=error', '--ignore-scripts', '--os=win32', '--cpu=x64', ...specs],
    { stdio: 'inherit', cwd: tmp, env });
  const winNode = path.join(tmp, 'node_modules');
  const staged = new Set(fs.readdirSync(DEST));
  const copied = [];
  for(const name of fs.readdirSync(winNode)){
    if(name.startsWith('@')){
      /* scope 目录（如 @transcribe-cpp）：逐包判断，只拷平台原生包 */
      for(const pkg of fs.readdirSync(path.join(winNode, name))){
        const scoped = `${name}/${pkg}`;
        const isPlatform = scoped.startsWith('@transcribe-cpp/') || scoped.startsWith('@koromix/');
        if(!isPlatform) continue;
        fs.cpSync(path.join(winNode, name, pkg), path.join(DEST, scoped), { recursive: true });
        copied.push(scoped);
      }
      continue;
    }
    /* transcribe-cpp/koffi 本体用 win32 树覆盖，
       保证 JS 包装层与随附原生库版本一致；其余纯 JS 包保持根闭包版本 */
    const isEntry = name === 'transcribe-cpp' || name === 'koffi';
    if(!isEntry) continue;
    if(staged.has(name)) fs.rmSync(path.join(DEST, name), { recursive: true, force: true });
    copyPkg(name, winNode);
    copied.push(name);
  }
  /* fail-closed：原生包没取到就中止打包——否则桌面包构建成功却在新机器上
     报 koffi/FFI 加载错误，问题被推迟到终端用户手里。 */
  const missing = [
    ['@transcribe-cpp/win32-x64-cpu-vulkan', 'transcribe-cpp win32 原生包'],
    ['@koromix/koffi-win32-x64', 'koffi win32 原生包'],
  ].filter(([prefix]) => !copied.some(c => c.startsWith(prefix)));
  if(missing.length) throw new Error('win32 原生包交叉安装未取到：' + missing.map(([,m])=>m).join('、') + '；桌面包将无法加载语音引擎，已中止。');
  return copied;
  }finally{ fs.rmSync(tmp, { recursive: true, force: true }); }
}

function main(){
  const seen = new Set();
  for(const entry of ENTRIES) walkDeps(entry, seen);
  fs.rmSync(DEST, { recursive: true, force: true });
  fs.mkdirSync(DEST, { recursive: true });
  const names = [...seen].sort();
  for(const name of names) copyPkg(name, SRC);
  const natives = stageWin32Natives();
  /* 顶层 package.json 不写（node 解析只需要包目录本身）；留个清单说明来源 */
  fs.writeFileSync(path.join(DEST, '..', 'README.txt'),
    `语音运行依赖暂存（scripts/stage-voice-runtime.cjs 生成，勿手改）\n` +
    `来源：仓库根 node_modules 闭包 + npm --os=win32 --cpu=x64 交叉安装原生包\n` +
    `闭包包数：${names.length}；win32 原生/覆盖：${natives.length}（${natives.join(' ')}）\n`);
  console.log(`语音依赖暂存完成：${names.length} 个包 + win32 原生 ${natives.length} 个 -> ${path.relative(ROOT, DEST)}`);
}

main();
