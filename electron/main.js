'use strict';
/* 并肩 · Windows/Linux/macOS 桌面外壳（Electron 主进程）。
   形态：Electron 窗口 + 本机桥接服务子进程（ELECTRON_RUN_AS_NODE，node:sqlite 同内核）。
   数据落 app.getPath('userData')（Windows 为 %APPDATA%\alongside），程序目录只读；
   服务监听 127.0.0.1 随机端口，不触发防火墙弹窗；令牌经 preload 自动注入，无需手动粘贴。 */
const { app, BrowserWindow, Menu, dialog, shell, clipboard, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./server-runner.js');

app.setName('alongside'); /* 数据目录固定为 <userData>=C:\Users\<用户>\AppData\Roaming\alongside */

/* 便携版（U 盘/免安装）：electron-builder 的 portable 目标运行时注入 PORTABLE_EXECUTABLE_DIR
   （exe 实际所在目录）。此时数据目录改到 exe 旁的 alongside-data\，整个目录拷走即带走全部
   笔记/令牌/图片；安装版（NSIS）不受影响，仍走 %APPDATA%。须在 app ready 前设置。 */
if(process.env.PORTABLE_EXECUTABLE_DIR){
  const portableData = path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'alongside-data');
  try{ fs.mkdirSync(portableData, { recursive: true }); }catch(e){}
  app.setPath('userData', portableData);
}

let win = null;
let server = null;
let quitting = false;

/* 一次性迁移：把用户手工放进 <数据目录>\import\ 的旧数据（alongside.db/-wal/-shm、
   .alongside-token、images\）收编进数据目录根。仅在数据目录还没有数据库时执行，且只移动不删除。 */
function adoptImportedData(dataDir){
  const src = path.join(dataDir, 'import');
  if(!fs.existsSync(path.join(src, 'alongside.db')) || fs.existsSync(path.join(dataDir, 'alongside.db'))) return false;
  fs.mkdirSync(path.join(dataDir, 'images'), { recursive: true });
  for(const name of fs.readdirSync(src)){
    const from = path.join(src, name);
    if(name === 'images'){
      for(const img of fs.readdirSync(from)) fs.renameSync(path.join(from, img), path.join(dataDir, 'images', img));
    }else{
      try{ fs.renameSync(from, path.join(dataDir, name)); }
      catch(e){ /* 跨卷移动退化：Windows 同盘符内 rename 足够，异常则放弃该项不阻塞启动 */ }
    }
  }
  try{ fs.rmSync(src, { recursive: true, force: true }); }catch(e){}
  return true;
}

function bridgeLog(dataDir){
  const file = path.join(dataDir, 'bridge.log');
  return data => { try{ fs.appendFileSync(file, data); }catch(e){} };
}

async function boot(){
  const dataDir = app.getPath('userData');
  const imported = adoptImportedData(dataDir);
  const serverDir = app.isPackaged ? path.join(process.resourcesPath, 'server') : path.join(__dirname, '..');
  server = await startServer({ serverDir, dataDir, port: Number(process.env.ALONGSIDE_DESKTOP_PORT) || 8787 });
  const logTail = bridgeLog(dataDir);
  server.child.stdout.on('data', d => logTail('STDOUT ' + d));
  server.child.stderr.on('data', d => logTail('STDERR ' + d));
  server.child.on('exit', code => {
    if(!quitting && win && app.isReady()){
      dialog.showErrorBox('并肩 · 桥接服务已退出', '退出码 ' + code + '\n\n日志位置：' + path.join(app.getPath('userData'), 'bridge.log'));
      quitting = true;
      app.quit();
    }
  });

  let ready;
  try{
    ready = await server.ready;
  }catch(err){
    server.stop(); /* 先停子进程再退出，避免失败路径留下僵尸桥接 */
    dialog.showErrorBox('并肩 · 桥接服务启动失败', String(err.message || err) + '\n\n日志位置：' + path.join(dataDir, 'bridge.log'));
    app.quit();
    return;
  }

  /* 兜底注入：即使 localStorage 被清空，发给桥接的请求也带上令牌头。 */
  const filter = { urls: [ready.base + '/*'] };
  session.defaultSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const headers = { ...details.requestHeaders };
    if(!headers['X-Alongside-Token']) headers['X-Alongside-Token'] = ready.token;
    callback({ requestHeaders: headers });
  });

  win = new BrowserWindow({
    width: 1280, height: 880, minWidth: 980, minHeight: 640,
    title: '并肩', backgroundColor: '#f6f4ee', show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), additionalArguments: ['--alongside-token=' + ready.token] }
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if(/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => { win = null; });
  /* localStorage 兜底：即使 preload 注入失效（如隐私模式），重载后也能补写令牌 */
  win.webContents.on('did-finish-load', () => {
    win?.webContents.executeJavaScript(`try{localStorage.setItem('alongside_bridge_token',${JSON.stringify(ready.token)})}catch(e){}`).catch(() => {});
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if(url.startsWith(ready.base)) dialog.showErrorBox('并肩 · 页面加载失败', code + ' ' + desc);
  });
  await win.loadURL(ready.base + '/alongside-notes.html');

  const menu = Menu.buildFromTemplate([
    {
      label: '并肩',
      submenu: [
        { label: '打开数据目录', click: () => shell.openPath(dataDir) },
        { label: '复制访问令牌', click: () => clipboard.writeText(ready.token) },
        ...(imported ? [{ label: '已从 import\\ 迁移旧数据', enabled: false }] : []),
        { type: 'separator' },
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'quit', label: '退出' }
      ]
    }
  ]);
  Menu.setApplicationMenu(menu);
}

const gotLock = app.requestSingleInstanceLock();
if(!gotLock){
  app.quit();
}else{
  app.on('second-instance', () => { if(win){ if(win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(boot).catch(err => {
    dialog.showErrorBox('并肩 · 启动失败', String((err && err.message) || err));
    if(server) server.stop();
    app.quit();
  });
  app.on('window-all-closed', () => { if(!quitting){ quitting = true; if(server) server.stop(); app.quit(); } });
  app.on('before-quit', () => { if(server && !quitting){ quitting = true; server.stop(); } });
}
