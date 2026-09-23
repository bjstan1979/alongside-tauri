import {state,workspaceScope} from './state.js';
import {showToast} from './dom.js';
import {activeProposal} from './proposals.js';
import {deriveNoteName,setEditorHTML,workspaceHTML,workspaceDocument,toolSaveNote,saveAll,updateWatch} from './workspace.js';
import {writeRevision,flushPendingUserRevision} from './revisions.js';
import {companionName} from './identity.js';

const busy=()=>state.generating||state.toolExecuting||state.switchingWorkspace||state.systemReplacing||state.restoringRevision||activeProposal;
export function hasNoteSections(){return !!window.__alongsideBN?.getDocument().some(b=>b.type==='noteSection');}
export function renderNoteSections(){
  const structured=hasNoteSections();
  document.body.classList.toggle('section-note',structured);
  const bar=document.getElementById('noteIntent');if(!bar)return;
  bar.hidden=!structured;
  bar.querySelector('.intent-fields > span:last-child small').textContent='我需要'+(companionName()||'你')+'做什么';
  document.getElementById('convertSections').hidden=structured;
  const a=state.agreement?.note_uid===state.noteUid?state.agreement:null;
  for(const key of ['writing_now','writing_intent','companion_role']){
    bar.querySelector('[data-intent="'+key+'"]').textContent=a?.unavailable?'暂时无法读取':a?.[key] || '尚未填写';
  }
}
export function bindNoteSections(){
  const page=document.querySelector('.page'),bar=document.createElement('button');
  bar.id='noteIntent';bar.type='button';bar.hidden=true;bar.title='编辑这篇的约定';
  bar.innerHTML='<span class="intent-eyebrow">这篇的约定 <span aria-hidden="true">↗</span></span><span class="intent-fields"><span><small>此刻想写点什么</small><span data-intent="writing_now"></span></span><span><small>写这篇笔记的意图</small><span data-intent="writing_intent"></span></span><span><small>我需要怎样的陪伴</small><span data-intent="companion_role"></span></span></span>';
  bar.onclick=()=>document.getElementById('agreementBtn').click();page.prepend(bar);
  const convert=document.createElement('button');convert.id='convertSections';convert.type='button';convert.textContent='整理为区块笔记';convert.className='convert-sections';page.append(convert);
  convert.onclick=async()=>{
    if(busy()){showToast('请先结束当前操作并处理修改提案。');return;}
    if(!confirm('转换为四个区块？原正文会完整放入“随手记”，不会自动摘要或删减；超出容量只提示。转换前版本保留在“来路”，可以恢复。'))return;
    const scope=workspaceScope.capture({revision:true});
    convert.disabled=true;
    try{
      const saved=await toolSaveNote(null,true);
      if(/^(保存失败|保存冲突)/.test(saved))throw new Error(saved);
      if(!scope.current())throw new Error('笔记已变化，请重新转换');
      flushPendingUserRevision();
      const preserved=await writeRevision({origin:'user',summary:'区块转换前，保留完整原文'});
      if(!preserved)throw new Error('尚未保存转换前版本，请确认服务连接后重试');
      if(!scope.current())throw new Error('笔记已变化，请重新转换');
      const doc=window.__alongsideBN.createSectionDocument(deriveNoteName(),workspaceDocument().blocks);
      if(!await setEditorHTML(workspaceHTML(),'转换为区块笔记（原文完整保留）',doc))throw new Error('编辑器无法加载，原笔记未转换');
      saveAll();updateWatch();const synced=await toolSaveNote(null,true);
      if(/^(保存失败|保存冲突)/.test(synced)){showToast('已转换，本地原文保留；'+synced);return;}
      showToast('已转换，原文完整保留在“随手记”。');
    }catch(e){showToast('未能转换：'+e.message);}finally{convert.disabled=false;}
  };
  const dialog=document.createElement('dialog');dialog.id='sectionCapacityDialog';
  dialog.innerHTML='<form><h2></h2><p>容量帮助留下重点。手写超出只提醒；AI 写入必须遵守。</p><label>总字数上限<input name="capacity" type="number" min="1" max="100000" required></label><label>条数上限（0 为不限条数）<input name="items" type="number" min="0" max="100000" required></label><label>每条字数上限（0 为不限）<input name="itemCapacity" type="number" min="0" max="100000" required></label><p role="status"></p><div><button type="button" data-close>取消</button><button type="submit">保存容量</button></div></form>';
  document.body.append(dialog);dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  let editing;
  window.addEventListener('alongside-section-settings',e=>{
    if(busy()){showToast('请先处理当前修改提案或等待回复结束。');return;}
    const b=window.__alongsideBN.getBlock(e.detail.id);if(b?.type!=='noteSection')return;
    editing={id:b.id,scope:workspaceScope.capture({revision:true})};
    const form=dialog.querySelector('form');form.querySelector('h2').textContent=AlongsideCore.NOTE_SECTIONS.find(s=>s.key===b.props.section).title+' · 容量';
    for(const key of ['capacity','items','itemCapacity'])form.elements[key].value=b.props[key];
    form.querySelector('[role="status"]').textContent='';dialog.showModal();
  });
  dialog.querySelector('form').onsubmit=e=>{
    e.preventDefault();
    if(!editing?.scope.current()||busy()){dialog.querySelector('[role="status"]').textContent='笔记已变化或正在操作，请关闭后重试。';return;}
    const props=Object.fromEntries(['capacity','items','itemCapacity'].map(k=>[k,Number(e.target.elements[k].value)]));
    window.__alongsideBN.updateBlock(editing.id,{props});saveAll();updateWatch();dialog.close();
  };
  window.addEventListener('alongside-workspace-updated',renderNoteSections);
  window.addEventListener('alongside-agreement-updated',renderNoteSections);
  window.addEventListener('alongside-identity-updated',renderNoteSections);
}
