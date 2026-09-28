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
  return new Promise((resolve, reject) => {
    const attempt = p => {
      const s = net.createServer();
      s.once('error', () => {
        if(preferred && p >= preferred && p < preferred + 10) attempt(p + 1);
        else if(preferred) attempt(0);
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

async function startServer({ serverDir, dataDir, host = '127.0.0.1', port = 8787, readyTimeoutMs = 45000 }){
  const script = path.join(serverDir, 'alongside-bridge.js');
  if(!fs.existsSync(script)) throw new Error('桥接服务缺失：' + script);
  try{fs.mkdirSync(dataDir, { recursive: true });const probe=path.join(dataDir,'.write-check-'+process.pid+'-'+Date.now());fs.writeFileSync(probe,'',{flag:'wx'});fs.unlinkSync(probe);}
  catch{throw new Error('数据目录不可写，请将便携版移到可写的本地文件夹后重试：'+dataDir);}
  const chosen = await freePort(port);
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', ALONGSIDE_HOST: host, ALONGSIDE_DATA_DIR: dataDir, ALONGSIDE_INSTANCE_NAME: '桌面版' };
  delete env.NODE_OPTIONS; /* 用户环境的 NODE_OPTIONS 可能带 Electron 不兼容的开关，纯 Node 子进程不需要它 */
  const child = spawn(process.execPath, [script, String(chosen)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderrTail = '';
  child.stderr.on('data', d => { stderrTail = (stderrTail + d).slice(-8192); });
  let spawnError;child.on('error', e => {spawnError=e;});

  const base = 'http://' + host + ':' + chosen;
  const ready = (async () => {
    const deadline = Date.now() + readyTimeoutMs;
    while(Date.now() < deadline){
      if(spawnError)throw new Error('内置服务无法启动：'+spawnError.message);
      if(child.exitCode !== null) throw new Error('桥接服务提前退出（code ' + child.exitCode + '）：\n' + stderrTail);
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

  return { child, port: chosen, base, ready, stderrTail: () => stderrTail, stop: () => { try{ child.kill(); }catch(e){} } };
}

module.exports = { startServer, freePort };
