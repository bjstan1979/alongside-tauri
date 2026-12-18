import { compareParagraph } from './paragraph-history.js';
// Private author notes use their own endpoint. Never put their text on a
// revision object, in the document, in chat metadata or in a tool result.
import { apiFetch } from './bridge.js';
import { el, firstChars } from './dom.js';
import { t } from './i18n.js';

function button(label,click){
  const node=el('button','revision-action',t(label));
  node.type='button';
  node.onclick=click;
  return node;
}

export async function readReasons(uid,pageId,blockId){
  const params=new URLSearchParams({note_uid:uid});
  if(blockId){params.set('page_id',pageId);params.set('block_id',blockId);}
  const response=await apiFetch('/api/revision-reasons?'+params);
  if(!response.ok)throw new Error(String(response.status));
  return (await response.json()).reasons;
}

function editReason({source,saved,quote,current,done},remove=false){
  if(!current())return;
  const dialog=el('dialog','reason-editor');
  const heading=el('h3','',(remove?t('删除这条理由？'):t('我为什么这样改'))+' · #'+source.seq);
  dialog.setAttribute('aria-label',heading.textContent);
  const input=el('textarea');
  input.maxLength=1000;
  input.rows=4;
  input.placeholder=t('当时我在意的是……');
  input.setAttribute('aria-label',t('我的修改理由'));
  input.value=saved?.reason||'';
  const status=el('p','revision-meta');
  status.setAttribute('role','status');
  const count=()=>{status.textContent=input.value.length+' / 1000';};
  const actions=el('div','reason-actions');
  let busy=false;
  const discard=button('放弃未保存的理由',()=>{if(!busy)dialog.close();});
  discard.hidden=true;
  function cancelEdit(){
    if(busy)return;
    if(remove || input.value===(saved?.reason||'')){dialog.close();return;}
    discard.hidden=false;
    input.focus();
  }
  const cancel=button('取消',cancelEdit);
  const submit=button(remove?'确认删除理由':'保存理由',async()=>{
    if(busy || !current()){status.textContent=t('请重新打开这次修改。');return;}
    const reason=remove?'':input.value.trim();
    if(!remove && !reason){status.textContent=t('请先写下你的理由。');input.focus();return;}
    busy=submit.disabled=cancel.disabled=input.readOnly=true;
    try{
      const response=await apiFetch('/api/revision-reasons',{method:'POST',body:JSON.stringify({
        note_uid:source.uid,page_id:source.pageId,id:source.id,block_id:source.blockId,
        expected_version:saved?.version||'',reason
      })});
      if(response.status===409){
        status.textContent=t('其他窗口已经改过这条理由。请先复制想保留的文字，再重新打开来路。');
        return;
      }
      if(!response.ok)throw new Error(String(response.status));
      const result=await response.json();
      dialog.close();
      if(current())done(result.saved);
    }catch{status.textContent=t('未能确认保存结果，请保留文字并重新查看。');}
    finally{busy=submit.disabled=cancel.disabled=input.readOnly=false;}
  });
  dialog.append(heading,el('blockquote','',remove?saved.reason:firstChars(quote,120)));
  if(!remove){
    dialog.append(input,el('p','revision-meta',t('只存于本地来路，不随讨论发送给 AI。该修订被清理时，理由也会删除。')));
    input.oninput=()=>{discard.hidden=true;count();};
    count();
  }
  actions.append(discard,cancel,submit);
  dialog.append(status,actions);
  dialog.oncancel=e=>{e.preventDefault();cancelEdit();};
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  (remove?cancel:input).focus();
}

// The paragraph list and the selected revision share the same local map.
export function paragraphReasons(source,current){
  const rows=new Map(), saved=new Map();
  let box, loading=true, failed=false;
  function mark(id){
    const row=rows.get(id);
    if(!row)return;
    row.querySelector('.reason-mark')?.remove();
    if(saved.has(id))row.append(el('small','reason-mark',t('有我的理由')));
  }
  function draw(){
    if(!box || !box.current())return;
    const {node,source:ref}=box;
    node.replaceChildren();
    if(loading)return;
    if(failed){node.append(button('理由读取失败，重试',load));return;}
    const entry=saved.get(ref.id);
    const edit=remove=>editReason({...box,saved:entry},remove);
    if(entry){
      const actions=el('div','reason-actions');
      actions.append(button('编辑理由',()=>edit(false)),button('删除理由',()=>edit(true)));
      node.append(el('h4','',t('我的修改理由')+' · #'+ref.seq),el('p','reason-text',entry.reason),
        el('small','revision-meta',entry.updated_at),actions);
    }else node.append(button('我为什么这样改',()=>edit(false)));
  }
  async function load(){
    loading=true;
    draw();
    try{
      const entries=await readReasons(source.uid,source.pageId,source.blockId);
      if(!current())return;
      for(const entry of entries){saved.set(entry.id,entry);mark(entry.id);}
      failed=false;
    }catch{failed=true;}
    loading=false;
    if(current())draw();
  }
  load();
  return {
    register(id,row){rows.set(id,row);mark(id);},
    mount(group,ref,quote,chosen){
      const node=el('section','paragraph-reason');
      group.append(node);
      box={node,source:ref,quote,current:chosen,done(entry){
        if(entry)saved.set(ref.id,entry);else saved.delete(ref.id);
        mark(ref.id);
        draw();
        node.querySelector('button')?.focus({preventScroll:true});
      }};
      draw();
    }
  };
}

// Read other notes only on explicit selection. Fetch original text on demand
// without switching the editor or using its live paragraph as evidence.
export async function reviewReasons(uid,current){
  const dialog=el('dialog','reason-review');
  dialog.setAttribute('aria-label',t('回看我的理由'));
  const head=el('div','reason-actions');
  head.append(el('h3','',t('回看我的理由')),button('关闭',()=>dialog.close()));
  const choices=el('div','reason-choices'), results=el('div','reason-results');
  const search=el('input');
  search.type='search';
  search.placeholder=t('在理由里找一个词');
  search.setAttribute('aria-label',search.placeholder);
  dialog.append(head,el('p','revision-meta',t('先看本篇。勾选同书架的笔记一起看，内容不会发给 AI。')),choices,search,results);
  document.body.append(dialog);
  dialog.onclose=()=>dialog.remove();
  dialog.showModal();
  const active=()=>dialog.open && current();
  const selected=new Map(),counts=new Map();
  function draw(){
    const query=search.value.trim().toLocaleLowerCase();
    const entries=[...selected.values()].flat().filter(r=>r.reason.toLocaleLowerCase().includes(query));
    entries.sort((a,b)=>b.updated_at.localeCompare(a.updated_at));
    results.replaceChildren();
    if(!entries.length)results.append(el('p','revision-meta',query?t('没有匹配的理由。'):t('还没有选中理由。可以在「这段的变化」里写下第一条。')));
    for(const entry of entries){
      const card=el('article','reason-card');
      const source={uid:entry.uid,id:entry.id,seq:entry.seq,pageId:entry.page_id,blockId:entry.block_id};
      const original=el('div','reason-original');
      original.hidden=true;
      const toggle=button('对照原文',async()=>{
        if(!active())return;
        original.hidden=!original.hidden;
        toggle.textContent=original.hidden?t('对照原文'):t('收起原文');
        if(original.hidden || original.childElementCount)return;
        const params=new URLSearchParams({note_uid:source.uid,id:source.id,compare:'paragraph'});
        toggle.disabled=true;
        try{
          const res=await apiFetch('/api/note-revisions/get?'+params);
          if(!res.ok)throw new Error(String(res.status));
          const comparison=compareParagraph(await res.json(),source,null);
          if(!active() || !card.isConnected)return;
          if(!comparison)throw new Error('unavailable');
          original.replaceChildren();
          for(const [label,item] of [['修改前',comparison.before],['所选版本',comparison.selected]]){
            if(item.status==='first')continue;
            original.append(el('small','revision-meta',t(label)+(item.seq?' · #'+item.seq:'')),
              el('p','reason-text',item.status==='present'?item.text||t('空段落'):item.status==='absent'?t('这一版里没有这段文字。'):t('无法准确定位这段文字，请查看当时正文。')));
          }
        }catch{original.textContent=t('这次修改暂时无法读取。');}
        finally{toggle.disabled=false;}
      });
      const edit=remove=>editReason({source,saved:entry,quote:entry.title,current:()=>active()&&card.isConnected,
        done(saved){
          const rows=selected.get(entry.uid);
          if(saved)Object.assign(entry,saved);
          else{
            rows.splice(rows.indexOf(entry),1);
            counts.get(entry.uid).textContent=' ('+rows.length+')';
          }
          draw();
        }},remove);
      const actions=el('div','reason-actions');
      actions.append(toggle,button('编辑理由',()=>edit(false)),button('删除理由',()=>edit(true)));
      card.append(el('small','revision-meta',entry.title+' · #'+entry.seq+' · '+entry.updated_at),
        el('p','reason-text',entry.reason),actions,original);
      results.append(card);
    }
  }
  search.oninput=draw;
  try{
    const res=await apiFetch('/api/revision-reasons/notes?note_uid='+encodeURIComponent(uid));
    if(!res.ok)throw new Error(String(res.status));
    const {notes}=await res.json();
    if(!active())return;
    for(const note of notes){
      const label=el('label'),check=el('input');
      check.type='checkbox';
      check.checked=note.note_uid===uid;
      const count=el('span','',' ('+note.total+')');
      counts.set(note.note_uid,count);
      label.append(check,document.createTextNode(note.title),count);
      choices.append(label);
      const load=async()=>{
        if(!active())return;
        if(!check.checked){selected.delete(note.note_uid);draw();return;}
        check.disabled=true;
        label.querySelector('small')?.remove();
        try{
          const rows=await readReasons(note.note_uid);
          if(!active())return;
          count.textContent=' ('+rows.length+')';
          selected.set(note.note_uid,rows.map(row=>({...row,uid:note.note_uid,title:note.title})));
          draw();
        }catch{
          check.checked=false;
          label.append(el('small','',t('未能读取，请重新勾选。')));
        }finally{check.disabled=false;}
      };
      check.onchange=load;
      if(check.checked)load();
    }
    draw();
  }catch{results.textContent=t('暂时无法读取修改理由。');}
}
