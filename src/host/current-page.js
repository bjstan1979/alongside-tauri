// The chat stays in the same DOM/state; Document PiP only gives it a separate,
// always-on-top browser window. The extension only supplies a text snapshot.
import { $, bubble, el, setSecondaryDocument, showToast } from './dom.js';
import { saveWebPageCapture } from './references.js';
import { workspaceScope } from './state.js';

const CHANNEL='alongside-current-page-v1';
let pip=null, cancelReview=null, capturing=false;

function requestCurrentPage(){
  return new Promise((resolve,reject)=>{
    const id=crypto.randomUUID();
    const timeout=setTimeout(()=>finish(new Error('未连接浏览器当前页组件。请按使用说明安装，并允许它访问网页。')),10000);
    function finish(error,page){
      clearTimeout(timeout);window.removeEventListener('message',receive);
      if(error)reject(error);else resolve(page);
    }
    function receive(event){
      if(event.source!==window||event.origin!==location.origin||event.data?.channel!==CHANNEL||event.data.type!=='result'||event.data.id!==id)return;
      const reply=event.data.reply;
      if(!reply?.ok)return finish(new Error(reply?.error||'当前页读取失败。'));
      finish(null,reply.page);
    }
    window.addEventListener('message',receive);
    window.postMessage({channel:CHANNEL,type:'capture',id},location.origin);
  });
}

function reviewPage(page){
  return new Promise(resolve=>{
    if(cancelReview)cancelReview();
    const panel=el('section','current-page-preview');
    panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','false');panel.setAttribute('aria-label','确认保存当前网页');
    const heading=el('h3','', '保存这页到资料？');
    const title=el('strong','',page.title||'未命名网页');
    const url=el('p','current-page-url',page.url||'');
    const notice=el('p','',`将保存 ${page.blocks?.length||0} 段可读文字${page.truncated?'（已截取前面部分）':''}。不保存表单、密码、图片或登录凭据；确认后也不会自动发送给模型。`);
    const sample=el('div','current-page-sample',(page.blocks||[]).slice(0,3).map(b=>b.text).join('\n').slice(0,700));
    const actions=el('div','current-page-actions');
    const cancel=el('button','','取消'),save=el('button','primary','发送到资料库');
    cancel.type=save.type='button';actions.append(cancel,save);panel.append(heading,title,url,notice,sample,actions);bubble.appendChild(panel);
    function done(accept){panel.remove();cancelReview=null;resolve(accept);}
    cancelReview=()=>done(false);
    cancel.addEventListener('click',()=>done(false));save.addEventListener('click',()=>done(true));
    panel.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();done(false);}});
    cancel.focus();
  });
}

export async function saveCurrentPage(){
  if(capturing)throw new Error('正在处理当前页，请稍后。');
  if(!pip||pip.closed)throw new Error('请先把对话置顶，再切到要保存的网页。');
  capturing=true;
  const sourceWindow=pip,scope=workspaceScope.capture({document:false});
  try{
    const page=await requestCurrentPage();
    if(!page||!Array.isArray(page.blocks)||!page.blocks.length)throw new Error('当前页没有可保存的文字。');
    if(pip!==sourceWindow||sourceWindow.closed||!scope.current())throw new Error('对话窗或笔记已变化，本次未保存。');
    if(!await reviewPage(page))return {ok:false,cancelled:true,summary:'用户取消了保存当前页。'};
    if(pip!==sourceWindow||sourceWindow.closed||!scope.current())throw new Error('对话窗或笔记已变化，本次未保存。');
    const reference=await saveWebPageCapture(page);
    showToast('已存入这篇的资料，尚未发送给模型。');
    return {ok:true,summary:'已将当前网页存入这篇的参考资料；可按需读取和引用。',reference_id:reference.id,title:reference.title};
  }finally{capturing=false;}
}

async function openPictureInPicture(){
  if(pip&&!pip.closed){pip.focus();return;}
  if(!window.documentPictureInPicture?.requestWindow){showToast('这个浏览器暂不支持置顶对话窗，请使用较新的桌面版 Chrome。');return;}
  const hostSheet=document.querySelector('link[href*="alongside-host.css"]')?.sheet;
  if(!hostSheet)throw new Error('对话样式尚未加载，请稍后重试。');
  const css=[...hostSheet.cssRules].map(rule=>rule.cssText).join('\n');
  // Must happen directly in the click gesture, before any awaits.
  const next=await window.documentPictureInPicture.requestWindow({width:420,height:600});
  pip=next;
  const doc=next.document,parent=bubble.parentNode,after=bubble.nextSibling,style=bubble.getAttribute('style');
  doc.documentElement.lang='zh-CN';doc.title='并肩 · 跨标签页陪伴';
  // Document PiP uses an opaque about:blank origin in Chrome. Linked local CSS
  // is blocked there, so inline the already-loaded first-party stylesheet.
  const styleTag=doc.createElement('style');
  styleTag.textContent=css;
  doc.head.appendChild(styleTag);
  doc.body.className='alongside-pip';
  const syncTheme=()=>{if(document.body.dataset.theme)doc.body.dataset.theme=document.body.dataset.theme;else delete doc.body.dataset.theme;};
  syncTheme();const themeObserver=new MutationObserver(syncTheme);themeObserver.observe(document.body,{attributes:true,attributeFilter:['data-theme']});
  bubble.style.cssText='display:flex;width:100%;height:100%;max-height:none;left:0;top:0;border:0;border-radius:0;box-shadow:none;animation:none';
  doc.body.appendChild(bubble);
  const toast=doc.createElement('div');toast.id='pipToast';toast.className='toast';toast.setAttribute('role','status');doc.body.appendChild(toast);
  setSecondaryDocument(doc);$('#currentPageBtn').hidden=false;
  $('#pipBtn').title='回到笔记工作区';$('#pipBtn').setAttribute('aria-label','回到笔记工作区');
  $('#minBtn').title='回到笔记工作区';$('#minBtn').setAttribute('aria-label','回到笔记工作区');
  const restore=()=>{
    cancelReview?.();themeObserver.disconnect();
    if(after?.parentNode===parent)parent.insertBefore(bubble,after);else parent.appendChild(bubble);
    if(style===null)bubble.removeAttribute('style');else bubble.setAttribute('style',style);
    setSecondaryDocument(null);pip=null;
    $('#currentPageBtn').hidden=true;
    $('#pipBtn').title='置顶对话，跨标签页陪伴';$('#pipBtn').setAttribute('aria-label','置顶对话，跨标签页陪伴');
    $('#minBtn').title='收起';$('#minBtn').setAttribute('aria-label','收起');
  };
  next.addEventListener('pagehide',restore,{once:true});
}

export function bindCurrentPage(){
  $('#pipBtn').addEventListener('click',()=>{
    if(pip&&!pip.closed){pip.close();return;}
    openPictureInPicture().catch(error=>showToast('无法置顶对话：'+error.message));
  });
  $('#currentPageBtn').addEventListener('click',()=>saveCurrentPage().catch(error=>showToast(error.message)));
}
