'use strict';
/* 并肩 · Windows/Linux/macOS 桌面外壳（Electron 主进程）。
   形态：Electron 窗口 + 本机桥接服务子进程（ELECTRON_RUN_AS_NODE，node:sqlite 同内核）。
   数据落 app.getPath('userData')（Windows 为 %APPDATA%\alongside），程序目录只读；
   服务监听 127.0.0.1 随机端口，不触发防火墙弹窗；令牌经 preload 自动注入，无需手动粘贴。 */
const { app, BrowserWindow, Menu, dialog, shell, clipboard, session, Tray, nativeImage, ipcMain, net } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./server-runner.js');
const { installContextMenu } = require('./context-menu.js');

/* OCR#27：md 资料导入期图片抓取（reference-import 的 __alongsideFetchImage）。
   浏览器 CORS 拦任意 https 图；这里走主进程 net.fetch（无 CORS）+ 白名单守卫：
   仅 https、≤2MB、15s 超时、Content-Type 必须 image/*。失败返回 null，导入侧降级占位。 */
ipcMain.handle('alongside:fetch-image', async (_event, url) => {
  try {
    if (typeof url !== 'string' || !/^https:\/\//i.test(url) || url.length > 2048) return null;
    const res = await net.fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const type = String(res.headers.get('content-type') || '');
    if (!/^image\/(png|jpe?g|gif|webp)\b/i.test(type)) return null;
    const len = Number(res.headers.get('content-length')) || 0;
    if (len > 2 * 1024 * 1024) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 2 * 1024 * 1024) return null;
    return 'data:' + type.split(';')[0] + ';base64,' + buf.toString('base64');
  } catch { return null; }
});

/* Web Audio 播放（语音播报）需要 AudioContext 可自动启动；Chromium 默认策略下
   无用户激活时 context 停在 suspended，表现为回复完全静音且 onended 永不触发。 */
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Includes the main window and same-origin image/document child windows.
app.on('browser-window-created', (_event, window) => installContextMenu(window));
/* 纵深防御（OCR#20）：token preload 挂在所有窗口上——子窗口（setWindowOpenHandler
   allow 分支）若导航到外部站点，同样会把令牌写进外部 origin 的 localStorage。
   守卫必须覆盖每个 webContents（webContents.loadURL 不发 will-navigate，初始加载不受影响）。 */
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(handleWindowOpen);
  contents.on('will-navigate', (e, url) => {
    if(!isAppOrigin(url)){
      e.preventDefault();
      if(/^https?:/i.test(url)) shell.openExternal(url).catch(() => {});
    }
  });
});

app.setName('alongside'); /* 数据目录固定为 <userData>=C:\Users\<用户>\AppData\Roaming\alongside */

/* 便携版（U 盘/免安装）：electron-builder 的 portable 目标运行时注入 PORTABLE_EXECUTABLE_DIR
   （exe 实际所在目录）。此时数据目录改到 exe 旁的 alongside-data\，整个目录拷走即带走全部
   笔记/令牌/图片；安装版（NSIS）不受影响，仍走 %APPDATA%。须在 app ready 前设置。 */
if(process.env.PORTABLE_EXECUTABLE_DIR){
  const portableData = path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'alongside-data');
  try{ fs.mkdirSync(portableData, { recursive: true });
    for(const name of ['skills','cli'])fs.mkdirSync(path.join(process.env.PORTABLE_EXECUTABLE_DIR,name),{recursive:true}); }catch(e){
    dialog.showErrorBox('并肩 · 数据目录不可用','请把便携版放到可写的本地文件夹后重新打开。\n\n'+portableData);
    app.exit(1);
  }
  app.setPath('userData', portableData);
}

let win = null;
let server = null;
let quitting = false;
let tray = null;
let ready = null; /* {port, token, base}——托盘重建窗口时复用，不再重启桥接 */
let dataDirRef = null;
let importedFlag = false;
/* 最小化（及关闭）缩到通知区域而非任务栏；从托盘单击或菜单恢复 */

/* H8 修复：origin 判定不得用字符串前缀。url.startsWith(ready.base) 会被 userinfo 形式
   URL 绕过——http://127.0.0.1:8789@evil.example.com/ 的字符串前缀恰为 ready.base，
   真实 origin 却是 evil.example.com，放行即向攻击者域的渲染进程注入 --alongside-token
   或落 localStorage。改为结构化判定（同 alongside-antigravity.js 回调校验范式）：
   new URL 解析后比对 protocol/hostname/port，且带 username/password 的 URL 一律拒绝。
   ready.base 由本机桥接生成（http://127.0.0.1:<port>，无 userinfo），合法流量不受影响。 */
function isAppOrigin(raw){
  if(!ready) return false;   /* 桥接未就绪时无 origin 可言：一律不放行外链逻辑（OCR#20 全局守卫的安全前提） */
  try{
    const u = new URL(raw), b = new URL(ready.base);
    if(u.username || u.password) return false;
    return u.protocol === b.protocol && u.hostname === b.hostname && u.port === b.port;
  }catch(e){ return false; }
}

function showMainWindow(){
  if(!win){ if(ready) createWindow(); return; }
  if(win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function setupTray(){
  const iconPath = path.join(__dirname, 'tray.png');
  const icon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : null;
  tray = new Tray(icon && !icon.isEmpty() ? icon : nativeImage.createEmpty());
  tray.setToolTip('并肩 Alongside');
  tray.on('click', showMainWindow);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开并肩', click: showMainWindow },
    { label: '打开数据目录', click: () => shell.openPath(dataDirRef) },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]));
}

/* 一次性迁移：把用户手工放进 <数据目录>\import\ 的旧数据（alongside.db/-wal/-shm、
   .alongside-token、images\）收编进数据目录根。仅在数据目录还没有数据库时执行，且只移动不删除。 */
function adoptImportedData(dataDir){
  const src = path.join(dataDir, 'import');
  if(!fs.existsSync(path.join(src, 'alongside.db')) || fs.existsSync(path.join(dataDir, 'alongside.db'))) return false;
  /* 先搬 sidecar，最后提交 db；任何失败逆序回滚，绝不启动残缺数据库。 */
  const moved = [];
  let databaseMoveFailed = false;
  try{
    for(const name of ['alongside.db-wal', 'alongside.db-shm', 'alongside.db']){
      const from = path.join(src, name), to = path.join(dataDir, name);
      if(!fs.existsSync(from)) continue;
      if(fs.existsSync(to)) throw new Error('目标已存在：' + name);
      fs.renameSync(from, to);
      moved.push(name);
    }
  }catch(e){
    databaseMoveFailed = true;
    let rollbackError = null;
    for(const name of moved.reverse()){
      try{ fs.renameSync(path.join(dataDir, name), path.join(src, name)); }
      catch(err){ rollbackError = err; }
    }
    /* Import is best-effort during desktop startup: never block launch or delete
       the source package when the database destination is temporarily unwritable. */
    const detail = rollbackError
      ? '数据库导入未完成，部分文件无法回滚；请保留 import 并手工恢复：' + rollbackError.message
      : '数据库导入未完成，已回滚，请重试：' + e.message;
    if(rollbackError){
      /* A partial SQLite family move must remain transactional for retry safety. */
      throw new Error(detail);
    }
    dialog.showErrorBox('并肩 · 导入未完成', '有 1 个文件未能搬入，已保留在 import\\，请勿删除。\\n\\n' + detail + '\\n\\n数据目录：' + dataDir);
    /* Continue with independent assets; the database family remains in import
       as one unit for a later retry. */
  }
  fs.mkdirSync(path.join(dataDir, 'images'), { recursive: true });
  let failed = 0; /* 未能搬入的文件数（H1 无损加固：有失败项时绝不清理 import 目录） */
  for(const name of fs.readdirSync(src)){
    if(/^alongside\.db(?:-wal|-shm)?$/.test(name)) continue;
    const from = path.join(src, name);
    try{
      if(name === 'images'){
        for(const img of fs.readdirSync(from)){
          try{ fs.renameSync(path.join(from, img), path.join(dataDir, 'images', img)); }
          catch(e){ failed++; } /* 单张图片跨卷/被占用：跳过该项，绝不因此清空 import */
        }
      }else{
        try{ fs.renameSync(from, path.join(dataDir, name)); }
        catch(e){ failed++; } /* 跨卷移动退化：Windows 同盘符内 rename 足够，异常则放弃该项不阻塞启动 */
      }
    }catch(e){ failed++; } /* images 目录本身读不可列等极端情况：按整项失败计，不阻塞启动 */
  }
  if(failed === 0 && !databaseMoveFailed){
    /* 只有全部条目搬运成功才清空 import 目录；删除失败不影响启动（残留目录下次启动因 db 已存在而跳过） */
    try{ fs.rmSync(src, { recursive: true, force: true }); }catch(e){}
  }else{
    /* 有失败项或数据库家族未完成：import 目录原样保留（里面还有没搬完的旧数据），明确告知用户请勿删除 */
    dialog.showErrorBox('并肩 · 导入未完成', '有 ' + failed + ' 个文件未能搬入，已保留在 import\\，请勿删除。\n\n数据目录：' + dataDir);
  }
  return true;
}

function bridgeLog(dataDir){
  const file = path.join(dataDir, 'bridge.log');
  /* 简单轮转：超过 5MB 滚动，保留 2 份历史；日志只低频写入，每次写入前 stat 可接受 */
  const rotate = () => { try{
    if(fs.statSync(file).size <= 5 * 1024 * 1024) return;
    try{ fs.rmSync(file + '.2', { force: true }); }catch(e){}
    try{ fs.renameSync(file + '.1', file + '.2'); }catch(e){}
    try{ fs.renameSync(file, file + '.1'); }catch(e){}
  }catch(e){} };
  return data => { try{ rotate(); fs.appendFileSync(file, data); }catch(e){} };
}

async function boot(){
  const dataDir = app.getPath('userData');
  dataDirRef = dataDir;
  importedFlag = adoptImportedData(dataDir);
  const serverDir = app.isPackaged ? path.join(process.resourcesPath, 'server') : path.join(__dirname, '..');
  require('./portable-tools.js').seedPortableTools(serverDir,process.env.PORTABLE_EXECUTABLE_DIR);
  server = await startServer({ serverDir, dataDir, port: Number(process.env.ALONGSIDE_DESKTOP_PORT) || 8789 });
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

  try{
    ready = await server.ready;
  }catch(err){
    server.stop(); /* 先停子进程再退出，避免失败路径留下僵尸桥接 */
    dialog.showErrorBox('并肩 · 桥接服务启动失败', String(err.message || err) + '\n\n日志位置：' + path.join(dataDir, 'bridge.log'));
    app.quit();
    return;
  }

  /* 附件下载走保存对话框：用户可见、可选位置（下载目录+服务端文件名兜底）。
     应用内其余请求均为流媒体/接口，不会触发浏览器下载。 */
  session.defaultSession.on('will-download', (_event, item) => {
    try{
      item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename()||'') || 'attachment') });   /* basename：服务端头可能带路径段/为空（OCR#21） */
    }catch(e){ /* 对话框不可用时按 Electron 默认行为 */ }
  });

  /* 按住说话需要麦克风：仅放行纯音频采集（voice-input.js 的 getUserMedia 只带 audio；
     H8 防御纵深：video/屏幕等其余面保持默认拒绝）。Electron 44 的媒体类型在
     第 4 参 details.mediaTypes（'audio'|'video' 数组），缺失按拒绝处理。 */
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    callback(permission === 'media' && Array.isArray(details && details.mediaTypes)
      && details.mediaTypes.length === 1 && details.mediaTypes[0] === 'audio');
  });

  setupTray();
  await createWindow();
}

async function createWindow(){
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
  /* 最小化 → 通知区域（任务栏不再保留）；关闭 → 隐藏进托盘，托盘菜单才真正退出 */
  win.on('minimize', e => { e.preventDefault(); win.hide(); tray?.displayBalloon?.({ title: '并肩仍在运行', content: '已最小化到通知区域，点击托盘图标即可回到写作。' }); });
  win.on('close', e => {
    if(!quitting){ e.preventDefault(); win.hide(); return; }
  });
  win.on('closed', () => { win = null; });
  /* localStorage 兜底：即使 preload 注入失效（如隐私模式），重载后也能补写令牌 */
  win.webContents.on('did-finish-load', () => {
    /* 修复（审查#7）：令牌只写入本应用 origin——主框架被导航到外部站点时不得落 token。 */
    if(!win || !isAppOrigin(win.webContents.getURL())) return;
    win?.webContents.executeJavaScript(`try{localStorage.setItem('alongside_bridge_token',${JSON.stringify(ready.token)})}catch(e){}`).catch(() => {});
  });
  /* will-navigate 与 window.open 守卫均挂在全局 web-contents-created，覆盖子窗口。 */
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if(isAppOrigin(url)) dialog.showErrorBox('并肩 · 页面加载失败', code + ' ' + desc);
  });
  await win.loadURL(ready.base + '/alongside-notes.html');

  const menu = Menu.buildFromTemplate([
    {
      label: '并肩',
      submenu: [
        { label: '打开数据目录', click: () => shell.openPath(dataDirRef) },
        { label: '复制访问令牌', click: () => clipboard.writeText(ready.token) },
        { label: '退出并肩（点 × 会最小化到通知区域）', click: () => { quitting = true; app.quit(); } },
        ...(importedFlag ? [{ label: '已从 import\\ 迁移旧数据', enabled: false }] : []),
        { type: 'separator' },
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' }
      ]
    }
  ]);
  Menu.setApplicationMenu(menu);
}

function handleWindowOpen({ url }) {
    /* file- 附件（服务端强制 Content-Disposition: attachment）不弹应用内窗口：
       新窗口加载 attachment 响应会是一片空白且无法自行关闭（2026-10-02 用户报告）。
       转下载：session.downloadURL → will-download 弹保存对话框（默认路径系统下载
       目录，文件名取自服务端头并做 basename 清洗，见下方 will-download）。 */
    if(isAppOrigin(url) && new URL(url).pathname.startsWith('/images/file-')){
      /* Electron 44：downloadURL 在 Session 上（shell 上不存在） */
      session.defaultSession.downloadURL(url);
      return { action: 'deny' };
    }
    /* 同源链接（如来路里的历史图片 /images/...）在应用内新窗口打开：
       共享会话与图片凭据 cookie；外部网址才交给系统浏览器。 */
    if(isAppOrigin(url))return { action:'allow', overrideBrowserWindowOptions:{ autoHideMenuBar:true, webPreferences:{ preload:path.join(__dirname,'preload.js'), additionalArguments:['--alongside-token='+ready.token] } } };
    if(/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
}

const gotLock = app.requestSingleInstanceLock();
if(!gotLock){
  app.quit();
}else{
  app.on('second-instance', () => showMainWindow());
  app.whenReady().then(boot).catch(err => {
    dialog.showErrorBox('并肩 · 启动失败', String((err && err.message) || err));
    if(server) server.stop();
    app.quit();
  });
  /* 窗口只是隐藏时不会触发 window-all-closed；真正的退出都带 quitting=true */
  app.on('window-all-closed', () => { if(!quitting){ quitting = true; if(server) server.stop(); app.quit(); } });
  app.on('before-quit', () => {
    quitting = true;
    if(server) server.stop();
    try{ tray?.destroy(); }catch(e){} tray = null;
  });
}

/* 供回归测试在普通 node 下驱动真实导入逻辑（Electron 主进程入口不受影响） */
module.exports = { adoptImportedData };
