'use strict';
// No credentials cross this boundary. The web app performs its own authenticated upload.
const CHANNEL = 'alongside-current-page-v1';
window.addEventListener('message', async event => {
  if (event.source !== window || event.origin !== location.origin) return;
  const request = event.data;
  if (request?.channel !== CHANNEL || request.type !== 'capture' ||
      typeof request.id !== 'string' || !/^[a-f0-9-]{36}$/.test(request.id)) return;
  let reply;
  try {
    reply = await chrome.runtime.sendMessage({type:'capture-current-page'});
    if (!reply || typeof reply !== 'object')
      reply = {ok:false,error:'扩展后台没有回应。请到 chrome://extensions 检查“并肩 · 当前页连接”的错误，并点“重新加载”，然后刷新并肩页面。'};
  } catch (error) {
    reply = {ok:false,error:error?.message || '当前页连接不可用。'};
  }
  window.postMessage({channel:CHANNEL,type:'result',id:request.id,reply}, location.origin);
});
