'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('alongsideDesktop', {
  selectionMenu: true,
  pickFolder: (title) => ipcRenderer.invoke('alongside:pick-folder', title),
  openFolder: (dirPath) => ipcRenderer.invoke('alongside:open-folder', dirPath),
  relaunch: () => ipcRenderer.invoke('alongside:relaunch'),
});
/* OCR#27：md 导入期图片抓取走主进程 net.fetch（绕浏览器 CORS，白名单守卫在 main）。
   reference-import 的 fetcher 探测此函数；无它时生产环境 md https 图永远"未能抓取"。 */
contextBridge.exposeInMainWorld('__alongsideFetchImage', (url) => ipcRenderer.invoke('alongside:fetch-image', url));
/* 页面脚本运行前注入桥接令牌：main 通过 additionalArguments 传入，写入 localStorage。
   页面（src/host/bridge.js）从 localStorage 'alongside_bridge_token' 读取，主入口另有
   webRequest 头注入兜底，这里保证首次启动即免粘贴。 */
try{
  const arg = (process.argv || []).find(a => String(a).startsWith('--alongside-token='));
  if(arg){
    const token = arg.slice('--alongside-token='.length);
    if(token && localStorage.getItem('alongside_bridge_token') !== token)
      localStorage.setItem('alongside_bridge_token', token);
  }
}catch(e){ /* 隐私模式等场景注入失败时可退回手动粘贴令牌 */ }
