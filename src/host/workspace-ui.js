// One instance of each command: progressive disclosure changes presentation,
// never the editor commands, authorisation, or persisted workspace state.
import { $ } from './dom.js';
import { t } from './i18n.js';

export function bindWorkspaceUI(){
  const bar=$('#fmtBar');
  // Selection-dependent commands stay visible and never require a disclosure.
  bar.append($('#undoEditBtn'));
  const secondary=document.createElement('div');secondary.className='writing-secondary';
  secondary.append($('#fontCtl'),$('#zoomCtl'),$('#sourceModeBtn'),$('#newNoteBtn'),$('#pageJumpSelect'),$('#pageDeleteBtn'));bar.append(secondary);
  const menu=$('.document-actions-menu');
  const group=document.createElement('section');group.className='document-action-group';
  const heading=document.createElement('h3');heading.textContent='笔记与写作';group.append(heading);
  /* 每一项都要有文字：菜单里只留图标会让「双向链接」看起来像另一个东西。 */
  const names={archiveNoteBtn:'立即保存',historyBtn:'来路 · 修改与对话',beautifyBtn:'整理排版',focusBtn:'专注写作',tailBtn:'双向链接'};
  for(const [id,text] of Object.entries(names)){
    const button=$('#'+id);button.classList.remove('icon-btn','history-btn');
    const caption=document.createElement('span');caption.dataset.i18n=text;caption.textContent=t(text);
    for(const span of [...button.querySelectorAll('span')])span.remove();
    button.append(caption);group.append(button);
  }
  menu.prepend(group);
  document.addEventListener('alongside:locale',()=>{
    for(const [id,text] of Object.entries(names)){const caption=$('#'+id)?.querySelector('span[data-i18n]');if(caption)caption.textContent=t(text);}
  });
  const disclosures=[$('.document-actions')];
  for(const disclosure of disclosures){
    disclosure.addEventListener('toggle',()=>{
      if(disclosure.open)for(const other of disclosures)if(other!==disclosure)other.open=false;
    });
    disclosure.addEventListener('keydown',event=>{
      if(event.key!=='Escape'||event.defaultPrevented||!disclosure.open)return;
      event.preventDefault();event.stopPropagation();disclosure.open=false;
      disclosure.querySelector('summary').focus();
    });
  }
  document.addEventListener('click',event=>{
    for(const disclosure of disclosures)if(disclosure.open&&!disclosure.contains(event.target))disclosure.open=false;
    // Direct commands leave their menu immediately; controls/selects stay open.
    if(event.target.closest('.document-actions-menu button'))$('.document-actions').open=false;
  });
  // Titles remain tooltips; icon-only controls also have explicit accessible names.
  for(const button of document.querySelectorAll('button[title]')){
    if(!button.textContent.trim()&&!button.hasAttribute('aria-label'))button.setAttribute('aria-label',button.title);
  }
}
