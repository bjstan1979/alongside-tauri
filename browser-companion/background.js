'use strict';
const APP_HOSTS = new Set(['localhost:8443','127.0.0.1:8443','192.168.0.70:8443','localhost:8787','127.0.0.1:8787']);
function allowedApp(sender) {
  try {
    // Chrome documents sender.url as optional; content scripts also provide
    // the owning tab URL. Never trust a URL supplied by the message body.
    const url = new URL(sender.url || sender.tab?.url || '');
    return APP_HOSTS.has(url.host) && /^(https?:)$/.test(url.protocol) &&
      (url.pathname === '/' || url.pathname === '/alongside-notes.html');
  } catch { return false; }
}
function captureVisiblePage() {
  const title = (document.title || '未命名网页').trim().slice(0, 240);
  const url = location.href;
  const root = document.querySelector('article, main, [role="main"]') || document.body;
  const excluded = 'script,style,noscript,nav,footer,header,form,input,textarea,select,button,[contenteditable="true"],[aria-hidden="true"]';
  const blocks = [];
  let chars = 0;
  for (const element of root.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,blockquote,pre')) {
    if (element.closest(excluded) || element.hidden) continue;
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    // Ignore wrapper paragraphs whose nested blocks would duplicate text.
    if (element.querySelector('p,li,blockquote,pre,h1,h2,h3,h4,h5,h6')) continue;
    const text = (element.innerText || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const remaining = 300000 - chars;
    if (remaining <= 0) break;
    blocks.push({type:element.localName, text:text.slice(0, Math.min(12000, remaining))});
    chars += blocks.at(-1).text.length;
    if (blocks.length >= 3000) break;
  }
  if (!blocks.length) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const parts = [];let fallbackChars=0;
    while (walker.nextNode() && fallbackChars < 300000) {
      const parent = walker.currentNode.parentElement;
      if (!parent || parent.closest(excluded+', [hidden]')) continue;
      const style = getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const value = walker.currentNode.textContent.trim();
      if (value) {parts.push(value);fallbackChars+=value.length+1;}
    }
    const text = parts.join('\n').slice(0,300000);
    for (let pos=0; pos<text.length; pos+=6000)
      blocks.push({type:'p',text:text.slice(pos,pos+6000)});
  }
  return {title,url,blocks,truncated:chars >= 300000 || blocks.length >= 3000};
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'capture-current-page') return;
  if (!allowedApp(sender)) {
    sendResponse({ok:false,error:'扩展拒绝了并肩页面：当前地址不在连接组件的允许清单中。请核对地址并重新加载扩展。'});
    return;
  }
  (async () => {
    const normal = await chrome.windows.getLastFocused({windowTypes:['normal']});
    const [tab] = await chrome.tabs.query({active:true,windowId:normal.id});
    if (!tab?.id || !/^https?:\/\//.test(tab.url || '')) throw new Error('请先切到要保存的网页标签页。');
    if (APP_HOSTS.has(new URL(tab.url).host)) throw new Error('当前标签页是并肩，请先切到要保存的网页。');
    const [result] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:captureVisiblePage});
    if (!result?.result?.blocks?.length) throw new Error('当前页没有可读取的文字；图片、PDF 和跨域嵌入内容暂不支持。');
    return {ok:true,page:result.result};
  })().then(sendResponse,error=>sendResponse({ok:false,error:error?.message || '读取当前页失败。'}));
  return true;
});
