import * as editorAdapter from './editor-adapter.js';
// Page links are ordinary Markdown/BlockNote links with stable fragment destinations.
import Links from '../../alongside-page-links.js';
import {apiFetch,bridgeToken} from './bridge.js';
import {$,el,showToast} from './dom.js';
import {t} from './i18n.js';
import {toolLoadNote} from './notes.js';
import {turnNotePage} from './note-pages.js';
import {state,workspaceScope,createClientId} from './state.js';
import {preference, persistPreference} from './preferences.js';
import {onLocaleRefresh,orderPageTail} from './panel.js';
import {inWorkspace,noteToMarkdown,toolSaveNote,updateWatch,saveAll} from './workspace.js';
import {openRevisionHistory} from './history.js';
import {panelBusy as busy} from './panel.js';
import './backlinks.css';
const {pageHref,parsePageHref}=Links;
const shelfName=p=>p.bookshelf_title||t('未归档书架');
const label=p=>shelfName(p)+' / '+p.note_title+' · 第 '+p.position+' 页 · '+p.title;
async function request(path,body){const r=await apiFetch(path,body?{method:'POST',body:JSON.stringify(body)}:undefined);const d=await r.json();if(!r.ok)throw Error(d.error||'链接读取失败');return d;}
async function openPage(p){
  if(busy()){showToast(t('请先结束当前操作或处理正文修改提案。'));return;}
  try{
    if(p.note_uid===state.noteUid)await turnNotePage('open',p.page_id);
    else{const msg=await toolLoadNote(p.note_uid,p.page_id);if(!msg.startsWith('《'))throw Error(msg);}
  }catch(e){showToast(e.message);}
}
function linkRows(host,rows){
  for(const p of rows){
    if(p.missing||p.ambiguous){host.append(el('span','bl-missing',(p.legacy||'目标页')+(p.ambiguous?'（同名笔记，请重新选择）':'（已删除或不可访问）')));continue;}
    const b=el('button','bl-item',label(p));b.type='button';b.onclick=()=>openPage(p);host.append(b);
  }
}
async function refreshBacklinks(generation){
  const panel=$('#backlinks');if(!panel)return;
  orderPageTail();
  if(generation==null)generation=refreshBacklinks._generation=(refreshBacklinks._generation||0)+1;
  const scope=workspaceScope.capture({lane:'backlinks'}),who=bridgeToken();
  const head=el('div','bl-heading');head.append(el('strong','',t('本页双向链接')));
  const add=el('button','bl-add',t('插入双向链接…'));add.type='button';add.onclick=()=>openPicker(capture());head.append(add);
  panel.replaceChildren(head);
  const hint=el('p','bl-hint',t('在正文右键选择“插入双向链接…”，或点这里选择目标页。'));panel.append(hint);
  if(!state.noteId)return;
  try{
    const d=await request('/api/page-links',{note_uid:state.noteUid,page_id:state.pageId,markdown:noteToMarkdown()});
    if(!scope.current()||who!==bridgeToken()||generation!==refreshBacklinks._generation)return;
    for(const [title,rows] of [[t('链接到 →'),d.outgoing],[t('← 引用本页的页面'),d.incoming]]){
      if(!rows.length)continue;panel.append(el('div','bl-head',title));const list=el('div','bl-list');linkRows(list,rows);panel.append(list);
    }
    if(d.outgoing.length||d.incoming.length)hint.remove();
  }catch{if(scope.current())hint.textContent=t('在正文右键或点击“插入双向链接…”关联页面。链接列表暂时无法读取。');}
}
function capture(x,y){
  if(busy())return null;
  const selection=editorAdapter.getPM()?.pmCaptureLinkSelection(x,y);if(!selection)return null;
  return {selection,view:editorAdapter.getView(),doc:editorAdapter.getView().state.doc,scope:workspaceScope.capture({revision:true}),who:bridgeToken()};
}
function current(s){return s&&s.scope.current()&&s.who===bridgeToken()&&s.view===editorAdapter.getView()&&s.doc===editorAdapter.getView()?.state.doc&&!busy();}
async function openPicker(snapshot){
  if(!current(snapshot)){showToast(t('请先在正文的一段文字中放置光标或选中文字，再插入链接。'));return;}
  if(document.querySelector('.page-link-dialog'))return;
  const d=el('dialog','page-link-dialog');d.setAttribute('aria-labelledby','pageLinkHeading');
  const head=el('header','');const title=el('h2','',t('插入双向链接'));title.id='pageLinkHeading';const close=el('button','',t('取消'));close.type='button';head.append(title,close);d.append(head);
  d.append(el('p','bl-hint',t('选择要链接到的页面。对方页面会自动显示对本页的反向引用。')));
  const textLabel=el('label','',t('链接文字'));textLabel.htmlFor='pageLinkText';const text=el('input','');text.id='pageLinkText';text.maxLength=2000;text.value=snapshot.selection.text;text.placeholder=t('未选中文字时，使用目标页标题');d.append(textLabel,text);
  const tabs=el('div','page-link-tabs');let mode='same';
  const same=el('button','',t('当前笔记')),shelfTab=el('button','',t('当前书架')),all=el('button','',t('全部书架'));same.type=shelfTab.type=all.type='button';tabs.append(same,shelfTab,all);d.append(tabs);
  const searchLabel=el('label','',t('查找书架、笔记或页面'));searchLabel.htmlFor='pageLinkSearch';const search=el('input','');search.type='search';search.id='pageLinkSearch';search.placeholder=t('输入书架、笔记名或页标题');d.append(searchLabel,search);
  const status=el('p','bl-hint',''),results=el('div','page-link-results');status.setAttribute('role','status');d.append(status,results);
  let serial=0,timer=0,closed=false,inserting=false;
  const finish=()=>{closed=true;serial++;clearTimeout(timer);d.close();d.remove();};close.onclick=finish;d.addEventListener('cancel',e=>{e.preventDefault();finish();});
  document.body.append(d);d.showModal();search.focus();
  async function choose(p){
    if(inserting)return;
    if(!current(snapshot)){status.textContent=t('正文或笔记已变化，请取消后重新选择插入位置。');return;}
    inserting=true;
    try{
      // Recheck destination ownership/existence immediately before changing the editor.
      await request('/api/notes/get',{note_uid:p.note_uid,page_id:p.page_id});
      if(closed||!current(snapshot))return;
      const value=text.value.trim()||p.title||'未命名页';
      if(!editorAdapter.getPM().pmInsertPageLink(snapshot.selection,pageHref(p.note_uid,p.page_id),value))throw Error('无法在此处插入链接，请重新选择正文位置。');
      finish();
      const saved=await toolSaveNote(null,true);if(!/^已(保存|更新)/.test(saved))showToast('链接已插入，'+saved);else showToast(t('双向链接已插入并保存。'));
      refreshBacklinks();
    }catch(e){status.textContent=e.message;}finally{inserting=false;}
  }
  async function load(offset=0){
    const id=++serial;status.textContent=t('正在查找页面…');if(!offset)results.replaceChildren();
    same.setAttribute('aria-pressed',String(mode==='same'));shelfTab.setAttribute('aria-pressed',String(mode==='shelf'));all.setAttribute('aria-pressed',String(mode==='all'));
    try{
      const data=await request('/api/page-links/targets?'+new URLSearchParams({note_uid:state.noteUid,scope:mode,...(mode==='shelf'&&state.bookshelfUid?{bookshelf_uid:state.bookshelfUid}:{}),q:search.value,offset}));
      if(closed||id!==serial)return;
      status.textContent=data.targets.length?t('点击一项插入链接。'):t('没有匹配页面。可以换个关键词，或切换书架范围。');
      let lastShelf=null;
      for(const p of data.targets){
        const group=shelfName(p)+' · '+(p.agent_name||t('未命名角色'));
        if(group!==lastShelf){lastShelf=group;results.append(el('div','page-link-shelf',group));}
        const b=el('button','page-link-result');b.type='button';b.append(el('strong','',p.title),el('small','',p.note_title+' · 第 '+p.position+' 页'+(p.note_uid===state.noteUid&&p.page_id===state.pageId?' · 当前页':'')));b.onclick=()=>choose(p);results.append(b);
      }
      if(data.more){const more=el('button','bl-add',t('显示更多'));more.type='button';more.onclick=()=>{more.remove();load(offset+100);};results.append(more);}
    }catch(e){if(!closed&&id===serial)status.textContent=e.message;}
  }
  same.onclick=()=>{mode='same';load();};shelfTab.onclick=()=>{mode='shelf';load();};all.onclick=()=>{mode='all';load();};search.oninput=()=>{serial++;clearTimeout(timer);timer=setTimeout(()=>load(),160);};
  // A new draft needs a persisted identity before its own pages can be selected.
  if(!state.noteId){const saved=await toolSaveNote(null,true);if(closed)return;if(!/^已(保存|更新)/.test(saved)){status.textContent=saved;return;}}
  load();
}
let menuSnapshot=null;
function captureMenu(x,y){
  if(!inWorkspace(document.elementFromPoint(x,y)))return null;
  /* 媒体块（image/audio/video/file）：pmCaptureLinkSelection 只认文本块，
     这里单独探测——命中则走块操作菜单（2026-10-01 用户无法对图片做任何操作）。
     文本块照旧走链接菜单快照。 */
  const media=editorAdapter.getPM()?.pmCaptureMediaAt?.(x,y);
  if(media){const token=createClientId();menuSnapshot={token,media};return token;}
  const snapshot=capture(x,y);if(!snapshot)return null;
  const blockId=document.elementFromPoint(x,y)?.closest('[data-id]')?.dataset.id;
  const token=createClientId();menuSnapshot={token,snapshot,blockId};return token;
}
function runMenu(token,action='link'){
  const m=menuSnapshot;
  if(!m || m.token!==token || !m.snapshot)return;
  menuSnapshot=null;
  if(action==='link')return openPicker(m.snapshot);
  if(action==='history'){
    if(!m.blockId || !current(m.snapshot))return showToast(t('正文已变化，请重新右键操作。'));
    openRevisionHistory(m.blockId);
  }
}
/* 媒体块动作的唯一实现（OCR#18）：浏览器 DOM 菜单按钮与 Electron 原生菜单
   （__alongsideMediaMenu.run）共用，两条路径行为永不分叉——上移在下标1处静默
   无效（OCR#16，双路径同病）、原生剪切剪贴板失败仍删块（OCR#17，数据丢失）、
   下移先插后删造成瞬态重复 id（OCR#31）都只在这里修一次。 */
async function runMediaAction(media,action){
  const blk=()=>editorAdapter.getBN().getBlock(media.blockId);
  const b=blk();if(!b)return;
  const labelMap={image:'图片',audio:'语音',video:'视频',file:'文件'};
  const label=t(labelMap[media.blockType]||'媒体');
  const md=b.type==='image'?`![](${b.props.url})`:`[${b.props.name||label}](${b.props.url})`;
  const doc=editorAdapter.getBN().getDocument();
  const i=doc.findIndex(x=>x.id===media.blockId);
  const writeClip=async text=>{try{await navigator.clipboard.writeText(text);return true;}catch{return false;}};
  if(action==='copy'){
    if(!await writeClip(md))showToast(t('浏览器限制了剪贴板访问，请使用键盘快捷键或系统菜单。'));
    return;
  }
  if(action==='cut'){
    /* 先写剪贴板再删块（OCR#17）：写失败则块保留并提示 URL，不静默丢内容 */
    const okWrite=await writeClip(md);
    if(editorAdapter.getBN().deleteBlock(media.blockId)){
      updateWatch();saveAll();
      if(!okWrite)showToast(t('块已移除；剪贴板写入失败，URL 已在提示里。')+' '+b.props.url);
    }
    return;
  }
  if(action==='up'){
    if(i<=0){showToast(t('已在最上面。'));return;}
    /* 先删后插，插入目标用 'before' 指向前一个块（OCR#16）：i===1 时
       doc[i-1] 即原上方块，'before' 才真的上移——旧写法 'after' doc[i-2] 在
       i===1 时钳位回 doc[0]，等于原地不动。 */
    if(editorAdapter.getBN().deleteBlock(media.blockId)){
      editorAdapter.getBN().insertBlocks([b],doc[i-1],'before');updateWatch();saveAll();
    }
    return;
  }
  if(action==='down'){
    if(i<0||i>=doc.length-1){showToast(t('已在最下面。'));return;}
    /* 与上移同序（OCR#31）：先删（校验布尔）再插到原后继之后，避免插入的块
       还带着原 id 与原块瞬态共存、deleteBlock 命中歧义。 */
    const next=doc[i+1];
    if(editorAdapter.getBN().deleteBlock(media.blockId)){
      editorAdapter.getBN().insertBlocks([b],next,'after');updateWatch();saveAll();
    }
    return;
  }
  if(action==='delete'){
    if(editorAdapter.getBN().deleteBlock(media.blockId)){updateWatch();saveAll();}
  }
}
/* 媒体块右键菜单：复制（URL/Markdown）、剪切（删块入剪贴板）、上移/下移、删除。
     剪贴板写 markdown 与 insert_image 产出的格式一致，粘贴到别处可还原。 */
function mediaMenu(e,token){
  e.preventDefault();const m=menuSnapshot;document.querySelector('.page-link-context')?.remove();
  const media=m?.token===token&&m.media;if(!media)return;
  const menu=el('div','page-link-context');menu.setAttribute('role','menu');
  const dismiss=()=>{menu.remove();document.removeEventListener('pointerdown',outside,true);};
  const outside=ev=>{if(!menu.contains(ev.target))dismiss();};
  const add=(name,action)=>{const b=el('button','',name);b.type='button';b.setAttribute('role','menuitem');b.onclick=()=>{dismiss();action();};menu.append(b);};
  /* 段落来路入口：媒体块同样有块传记（增改删全程在修订账本里） */
  add(t('查看这段的来路'),()=>openRevisionHistory(media.blockId));
  const labelMap={image:'图片',audio:'语音',video:'视频',file:'文件'};
  const label=t(labelMap[media.blockType]||'媒体');
  add(t('复制')+' '+label,()=>runMediaAction(media,'copy'));
  add(t('剪切')+' '+label,()=>runMediaAction(media,'cut'));
  add(t('上移'),()=>runMediaAction(media,'up'));
  add(t('下移'),()=>runMediaAction(media,'down'));
  add(t('删除'),()=>runMediaAction(media,'delete'));
  menu.onkeydown=ev=>{if(ev.key==='Escape'){dismiss();editorAdapter.getView()?.focus();}if(['ArrowDown','ArrowUp'].includes(ev.key)){ev.preventDefault();const buttons=[...menu.querySelectorAll('button')],i=buttons.indexOf(document.activeElement);buttons[(i+(ev.key==='ArrowDown'?1:buttons.length-1))%buttons.length].focus();}};
  document.body.append(menu);menu.style.left=Math.max(8,Math.min(e.clientX,innerWidth-menu.offsetWidth-8))+'px';menu.style.top=Math.max(8,Math.min(e.clientY,innerHeight-menu.offsetHeight-8))+'px';menu.firstChild.focus();document.addEventListener('pointerdown',outside,true);
}
function browserMenu(e,token){
  e.preventDefault();const snapshot=menuSnapshot?.snapshot;document.querySelector('.page-link-context')?.remove();
  const menu=el('div','page-link-context');menu.setAttribute('role','menu');
  const dismiss=()=>{menu.remove();document.removeEventListener('pointerdown',outside,true);};
  const outside=e=>{if(!menu.contains(e.target))dismiss();};
  const add=(name,action)=>{const b=el('button','',name);b.type='button';b.setAttribute('role','menuitem');b.onclick=()=>{dismiss();action();};menu.append(b);};
  /* 段落来路入口：右键命中的块 id（BN 原生 data-id）→ 打开来路面板的块传记视图 */
  if(menuSnapshot?.blockId)add(t('查看这段的来路'),()=>runMenu(token,'history'));
  add(t('插入双向链接…'),()=>runMenu(token));
  for(const [name,command] of [[t('复制'),'copy'],[t('剪切'),'cut'],[t('粘贴'),'paste'],[t('全选'),'selectAll']])add(name,async()=>{
    if(!current(snapshot)){showToast(t('正文已变化，请重新右键操作。'));return;}
    if(command==='selectAll'&&window.__alongsideSelectAll?.(e?.target))return;
    editorAdapter.getView()?.focus();
    try{if(document.execCommand(command))return;if(command==='paste'&&navigator.clipboard?.readText){const value=await navigator.clipboard.readText();if(value&&current(snapshot))document.execCommand('insertText',false,value);return;}}catch{}
    showToast(t('浏览器限制了剪贴板访问，请使用键盘快捷键或系统菜单。'));
  });
  menu.onkeydown=e=>{if(e.key==='Escape'){dismiss();editorAdapter.getView()?.focus();}if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();const buttons=[...menu.querySelectorAll('button')],i=buttons.indexOf(document.activeElement);buttons[(i+(e.key==='ArrowDown'?1:buttons.length-1))%buttons.length].focus();}};
  document.body.append(menu);menu.style.left=Math.max(8,Math.min(e.clientX,innerWidth-menu.offsetWidth-8))+'px';menu.style.top=Math.max(8,Math.min(e.clientY,innerHeight-menu.offsetHeight-8))+'px';menu.firstChild.focus();document.addEventListener('pointerdown',outside,true);
}
export function bindBacklinks(){
  window.__alongsidePageLinksMenu={capture:captureMenu,run:runMenu};
  /* 桌面原生右键（Electron context-menu）的媒体块协议：capture 返回令牌，
     run(action) 执行块操作。原生菜单凭此给出真实的复制/剪切/移动/删除，
     而非 Chromium editFlags——图片是 PM NodeSelection，后者恒灰。 */
  window.__alongsideMediaMenu={
    capture:(x,y)=>{
      try{const media=editorAdapter.getPM()?.pmCaptureMediaAt?.(x,y);if(!media)return null;
        const token=createClientId();menuSnapshot={token,media};return token;}catch{return null;}
    },
    run:(token,action)=>{
      const m=menuSnapshot;menuSnapshot=null;   /* 与 runMenu 同口径：令牌一次性（OCR#18） */
      if(!m||m.token!==token||!m.media)return;
      if(!['copy','cut','up','down','delete'].includes(action))return;
      runMediaAction(m.media,action);
    }
  };
  window.__alongsideFallbackContextMenu=(e,info={})=>{
    if(info.mediaTicket&&menuSnapshot?.token===info.mediaTicket&&menuSnapshot?.media){mediaMenu(e,info.mediaTicket);return;}
    document.querySelector('.page-link-context')?.remove();
    const menu=el('div','page-link-context');menu.setAttribute('role','menu');
    const dismiss=()=>{menu.remove();document.removeEventListener('pointerdown',outside,true);};
    const outside=ev=>{if(!menu.contains(ev.target))dismiss();};
    const add=(name,action,disabled=false)=>{const b=el('button','',name);b.type='button';b.setAttribute('role','menuitem');if(disabled)b.disabled=true;b.onclick=()=>{dismiss();action();};menu.append(b);};
    if(info.linkTicket&&menuSnapshot?.token===info.linkTicket&&menuSnapshot?.snapshot){
      if(menuSnapshot.blockId)add(t('查看这段的来路'),()=>runMenu(info.linkTicket,'history'));
      add(t('插入双向链接…'),()=>runMenu(info.linkTicket,'link'));
    }
    if(info.ticket&&window.__alongsideSelectionMenu?.run){
      add(t('聊聊这句'),()=>window.__alongsideSelectionMenu.run(info.ticket,'chat'));
      add(t('说不清这里'),()=>window.__alongsideSelectionMenu.run(info.ticket,'unclear'));
    }
    const snapshot=menuSnapshot?.snapshot||null;
    const originEl=e?.target?.closest?.('input,textarea')||document.activeElement;
    const isField=!!(originEl&&/^(INPUT|TEXTAREA)$/i.test(originEl.tagName)&&!originEl.disabled);
    const runEdit=async(command)=>{
      if(!isField&&snapshot&&!current(snapshot)){showToast(t('正文已变化，请重新右键操作。'));return;}
      if(command==='selectAll'&&window.__alongsideSelectAll?.(e?.target))return;
      if(command==='selectAll'&&info.readerSelectAll){
        const r=document.querySelector('#referenceReader #readerContent');
        if(r){const g=document.createRange();g.selectNodeContents(r);const sel=getSelection();sel.removeAllRanges();sel.addRange(g);}
        return;
      }
      if(isField)originEl.focus();
      else editorAdapter.getView()?.focus();
      try{
        if(document.execCommand(command))return;
        if(command==='paste'&&navigator.clipboard?.readText){
          const value=await navigator.clipboard.readText();
          if(!value)return;
          if(!isField&&snapshot&&!current(snapshot))return;
          if(isField)originEl.focus();
          else editorAdapter.getView()?.focus();
          document.execCommand('insertText',false,value);
          return;
        }
      }catch{}
      showToast(t('浏览器限制了剪贴板访问，请使用键盘快捷键或系统菜单。'));
    };
    add(t('剪切'),()=>runEdit('cut'),!(info.editable&&info.canCut));
    add(t('复制'),()=>runEdit('copy'),!info.canCopy);
    add(t('粘贴'),()=>runEdit('paste'),!(info.editable&&info.canPaste));
    add(t('全选'),()=>runEdit('selectAll'),!(info.readerSelectAll||info.canSelectAll));
    menu.onkeydown=ev=>{if(ev.key==='Escape'){dismiss();editorAdapter.getView()?.focus();}if(['ArrowDown','ArrowUp'].includes(ev.key)){ev.preventDefault();const buttons=[...menu.querySelectorAll('button:not(:disabled)')],i=buttons.indexOf(document.activeElement);if(buttons.length)buttons[(i+(ev.key==='ArrowDown'?1:buttons.length-1))%buttons.length].focus();}};
    document.body.append(menu);
    menu.style.left=Math.max(8,Math.min(e.clientX,innerWidth-menu.offsetWidth-8))+'px';
    menu.style.top=Math.max(8,Math.min(e.clientY,innerHeight-menu.offsetHeight-8))+'px';
    (menu.querySelector('button:not(:disabled)')||menu.firstChild)?.focus();
    document.addEventListener('pointerdown',outside,true);
  };
  document.addEventListener('contextmenu',e=>{if(window.alongsideDesktop?.selectionMenu||e.pointerType==='touch')return;const token=captureMenu(e.clientX,e.clientY);if(!token)return;if(menuSnapshot?.media)mediaMenu(e,token);else browserMenu(e,token);});
  document.addEventListener('click',e=>{
    const a=e.target.closest('a[href]');if(!a||!inWorkspace(a))return;
    const p=parsePageHref(a.getAttribute('href'));if(!p)return;
    e.preventDefault();e.stopImmediatePropagation();openPage(p);
  },true);
  document.addEventListener('alongside:page',()=>{ if(preference('pageTail'))refreshBacklinks(); });
  onLocaleRefresh(()=>{ if(preference('pageTail'))refreshBacklinks(); });
  const applyTail=()=>{
    const on=!!preference('pageTail');
    document.body.classList.toggle('page-tail-off',!on);
    const btn=document.getElementById('tailBtn');
    if(btn){btn.classList.toggle('active',on);btn.setAttribute('aria-pressed',String(on));}
    if(on)refreshBacklinks();
  };
  const tailBtn=document.getElementById('tailBtn');
  if(tailBtn){
    tailBtn.addEventListener('mousedown',e=>e.preventDefault());
    tailBtn.addEventListener('click',()=>persistPreference('pageTail',!preference('pageTail')));
  }
  window.addEventListener('alongside:preferences',e=>{if(!e.detail?.keys||e.detail.keys.includes('pageTail'))applyTail();});
  applyTail();
  /* 收起（默认）时跳过事件驱动的刷新：noteToMarkdown 序列化整页 + /api/page-links
     请求都是纯浪费。开启瞬间 applyTail（insights 侧）会显式调 refreshBacklinks；
     直接调用（插链接后、测试钩子）不门控，函数本身保持“重渲面板”的原始语义。 */
}
export {refreshBacklinks};
if(typeof window.__ALONGSIDE_TEST_HOOK__==='function')window.__ALONGSIDE_TEST_HOOK__({get refreshBacklinks(){return refreshBacklinks;}});
