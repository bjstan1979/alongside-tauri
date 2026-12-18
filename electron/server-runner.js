'use strict';
/* 桥接服务启动器：纯 Node 模块，不依赖 electron 运行时，便于在普通 node 下做回归测试。
   职责：选端口 → 以 ELECTRON_RUN_AS_NODE 拉起 alongside-bridge.js → 轮询就绪 → 读取数据目录令牌。
   数据目录（ALONGSIDE_DATA_DIR）与监听地址（127.0.0.1，避免 Windows 防火墙弹窗）在此固定注入。 */
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

/* 选一个本机可绑定的端口：优先 preferred，被占用则顺延 9 个，再不行交给内核分配。 */
function freePort(preferred){
  /* 顺延上限 8796：浏览器伴随（后台/弹窗）只在 8787–8796 内探测；桌面默认 8789，
     顺延 8790–8796 都可被找到；再全占用则交系统分配（旧有兑底，属极端情形）。 */
  const cap = preferred && preferred <= 8796 ? 8796 : Infinity;
  return new Promise((resolve, reject) => {
    const attempt = p => {
      const s = net.createServer();
      s.once('error', () => {
        try{ s.close(); }catch(e){}
        /* 修复（审查#8）：p===0（内核随机分配）绑定实际不会 EADDRINUSE，但一旦出现
           该错误，原实现会以相同参数无限自递归（Promise 永不 settle、句柄泄漏）——
           加 p!==0 保证最多回退一次，全失败则明确 reject。 */
        if(preferred && p >= preferred && p < preferred + 10 && p + 1 <= cap) attempt(p + 1);
        else if(preferred && p !== 0) attempt(0);
        else reject(new Error('no free port'));
      });
      s.once('listening', () => {
        /* 请求临时端口（0）时必须取内核实际分配的端口，否则会把 0 传给子进程、回落 8787 撞生产实例 */
        const assigned = p === 0 ? s.address().port : p;
        s.close(() => resolve(assigned));
      });
      s.listen(p, '127.0.0.1');
    };
    attempt(preferred || 0);
  });
}

async function startServer({ serverDir, dataDir, host = '127.0.0.1', port = 8789, readyTimeoutMs = 45000 }){
  const script = path.join(serverDir, 'alongside-bridge.js');
  if(!fs.existsSync(script)) throw new Error('桥接服务缺失：' + script);
  try{fs.mkdirSync(dataDir, { recursive: true });const probe=path.join(dataDir,'.write-check-'+process.pid+'-'+Date.now());fs.writeFileSync(probe,'',{flag:'wx'});fs.unlinkSync(probe);}
  catch{throw new Error('数据目录不可写，请将便携版移到可写的本地文件夹后重试：'+dataDir);}
  const chosen = await freePort(port);
  /* 选端口说明：默认 8789 而不是与 WSL 服务相同的 8787。WSL2 mirrored 网络下，
     WSL 内监听 0.0.0.0:8787 的服务会“影子”占据 Windows 侧 127.0.0.1:8787，
     导致桌面桥随 WSL 是否运行而在 8787/8788 之间漂移——localStorage 按 origin
     （含端口）隔离，漂移会让每个端口各存一份笔记草稿，出现“打开旧笔记、保存 404”。
     8789 既避开 WSL（8787/8443），也避开旧版桌面残留（8787/8788），且仍在
     浏览器扩展 8787–8796 的探测范围内。顺延范围 8790–8796（cap 同）。 */
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', ALONGSIDE_HOST: host, ALONGSIDE_DATA_DIR: dataDir, ALONGSIDE_INSTANCE_NAME: '桌面版', ALONGSIDE_STRICT_PORT: '1' };
  delete env.NODE_OPTIONS; /* 用户环境的 NODE_OPTIONS 可能带 Electron 不兼容的开关，纯 Node 子进程不需要它 */
  /* 桌面版使用自己的数据目录令牌；继承 WSL/终端里的 ALONGSIDE_TOKEN 会让
     桥接不写 .alongside-token，runner 却去读文件，导致 45 秒超时或用旧令牌 401。 */
  delete env.ALONGSIDE_TOKEN;
  const child = spawn(process.execPath, [script, String(chosen)], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stderrTail = '';
  child.stderr.on('data', d => { stderrTail = (stderrTail + d).slice(-8192); });
  let spawnError;child.on('error', e => {spawnError=e;});

  const base = 'http://' + host + ':' + chosen;
  const ready = (async () => {
    const deadline = Date.now() + readyTimeoutMs;
    while(Date.now() < deadline){
      if(spawnError)throw new Error('内置服务无法启动：'+spawnError.message);
      if(child.exitCode !== null || child.signalCode !== null) throw new Error('桥接服务提前退出（' + (child.exitCode !== null ? 'code ' + child.exitCode : 'signal ' + child.signalCode) + '）：\n' + stderrTail);
      const ok = await fetch(base + '/alongside-notes.html').then(r => r.status === 200).catch(() => false);
      if(ok){
        const tokenPath = path.join(dataDir, '.alongside-token');
        const token = fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, 'utf8').trim() : '';
        if(token) return { port: chosen, token, base };
      }
      await new Promise(r => setTimeout(r, 150));
    }
    throw new Error('桥接服务未在 ' + readyTimeoutMs + 'ms 内就绪：\n' + stderrTail);
  })();

  let stopping=false;
  const stop=()=>{
    if(stopping||child.exitCode!==null||child.signalCode!==null)return;
    stopping=true;
    try{child.kill('SIGTERM');}catch(e){}
    const force=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)try{child.kill('SIGKILL');}catch(e){}},5000);
    force.unref();
    child.once('exit',()=>clearTimeout(force));
  };
  return { child, port: chosen, base, ready, stderrTail: () => stderrTail, stop };
}

module.exports = { startServer, freePort };
