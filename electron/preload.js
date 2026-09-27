'use strict';
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('alongsideDesktop', { selectionMenu: true });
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
