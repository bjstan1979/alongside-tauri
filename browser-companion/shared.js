'use strict';
/* 纯函数：网页块 → Markdown 与 UTF-8 base64。popup 与单元测试共用（无 chrome 依赖）。
   Markdown 前缀与 src/host/references.js saveWebPageCapture 保持同一口径。 */
function blocksToMarkdown(blocks){
  const prefix = {p:'',li:'- ',blockquote:'> ',pre:'',h1:'# ',h2:'## ',h3:'### ',h4:'#### ',h5:'##### ',h6:'###### '};
  return (blocks || [])
    .filter(b => b && ['p','h1','h2','h3','h4','h5','h6','blockquote','li','pre'].includes(b.type) && typeof b.text === 'string' && b.text.trim())
    .map(b => (prefix[b.type] || '') + b.text.slice(0, 12000))
    .join('\n\n');
}
function utf8Base64(text){
  const bytes = new TextEncoder().encode(String(text || ''));
  let binary = '';
  const CHUNK = 0x8000;
  for(let i = 0; i < bytes.length; i += CHUNK)
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}
if(typeof module !== 'undefined' && module.exports) module.exports = { blocksToMarkdown, utf8Base64 };
