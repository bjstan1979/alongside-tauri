// Bookshelf work surface: one shelf is one agent role; each tile opens one note.
import { apiFetch } from './bridge.js';
import { $, el, askConfirm, askInput, showToast } from './dom.js';
import { t } from './i18n.js';
import { toolLoadNote, toolNewNote } from './notes.js';
import { state } from './state.js';
import { loadIdentity } from './identity.js';
import { invalidateCompanionMemory } from './companion-memory.js';
import { clearBubbleThread, restoreHistory, setSession, syncSessionPointer } from './sessions.js';
import { persistCurrentWorkspace, updateWatch } from './workspace.js';

const ICONS = ['notebook','book','book-bookmark','book-open','book-open-text','lightbulb','compass','chart-bar','code','flask','heart','star','globe','brain','map-trifold','images'];
const ICON_LABELS = {notebook:'笔记本',book:'书', 'book-bookmark':'书签', 'book-open':'翻开', 'book-open-text':'批注',lightbulb:'灵感',compass:'方向','chart-bar':'数据',code:'代码',flask:'实验',heart:'感受',star:'重点',globe:'世界',brain:'思考','map-trifold':'地图',images:'图像'};

let shelves = [];
let selectedUid = '';
let applyingHistory = false;
let noteFilter = '';
let noteDeleteArm = null;
let noteDeleteTimer = 0;

function shelfLabel(shelf){
  const agent=shelf.agent_name?.trim();
  return (agent ? agent + ' · ' : '') + (shelf.title || t('未命名书架'));
}

function findShelf(uid){ return shelves.find(s=>s.bookshelf_uid===uid); }

function clearNoteDeleteArm(){
  clearTimeout(noteDeleteTimer);
  if(noteDeleteArm){
    noteDeleteArm.classList.remove('arm');
    noteDeleteArm.textContent=t('删除');
  }
  noteDeleteArm=null;
}

function filterNotes(shelf){
  const keyword=noteFilter.trim().toLocaleLowerCase();
  if(!keyword)return shelf.notes;
  return shelf.notes.filter(note=>[note.title,note.icon,note.updated_at,note.note_uid].join(' ').toLocaleLowerCase().includes(keyword));
}

function renderShelf(){
  const select=$('#bookshelfSelect'), shelf=findShelf(selectedUid)||shelves[0];
  if(!shelf){
    selectedUid='';select.replaceChildren();clearNoteDeleteArm();
    $('#bookshelfFilter').disabled=true;$('#bookshelfName').textContent=t('还没有书架');
    $('#bookshelfMeta').textContent=t('保存第一篇笔记后会出现书架。');$('#bookshelfGrid').replaceChildren(el('div','bookshelf-empty',t('还没有笔记')));
    return;
  }
  selectedUid=shelf.bookshelf_uid;
  if(select.dataset.sig!==JSON.stringify(shelves.map(s=>[s.bookshelf_uid,s.title,s.agent_name]))){
    select.replaceChildren(...shelves.map(s=>new Option(shelfLabel(s),s.bookshelf_uid)));
    select.dataset.sig=JSON.stringify(shelves.map(s=>[s.bookshelf_uid,s.title,s.agent_name]));
  }
  select.value=selectedUid;
  $('#bookshelfName').textContent=shelfLabel(shelf);
  const visible=filterNotes(shelf),pages=visible.reduce((n,x)=>n+x.page_count,0),words=visible.reduce((n,x)=>n+x.total_words,0);
  const count=noteFilter.trim()?visible.length+' / '+shelf.notes.length:String(shelf.notes.length);
  $('#bookshelfMeta').textContent=t('笔记')+' '+count+' · '+t('页面')+' '+pages+' · '+words+' '+t('字');
  const deleteButton=$('#bookshelfDelete');
  deleteButton.disabled=!!shelf.notes.length;
  deleteButton.title=shelf.notes.length?t('只有空书架可删除'):t('删除没有笔记的空书架及其角色资料');
  $('#bookshelfFilter').disabled=false;
  clearNoteDeleteArm();
  const grid=$('#bookshelfGrid');
  grid.replaceChildren(...visible.map(note=>{
    const item=el('article','book-card'+(note.note_uid===state.noteUid?' current':''));
    item.role='listitem';
    item.dataset.uid=note.note_uid;
    const open=el('button','book-open-control');
    open.type='button';
    open.title=t('查看并加载这篇笔记');
    open.setAttribute('aria-label',t('查看并加载笔记')+'《'+note.title+'》');
    const icon=el('span','book-icon','');icon.append(el('i','ph ph-'+note.icon));
    const text=el('span','book-text');
    const title=el('strong','book-title',note.title||t('未命名笔记'));
    if(note.note_uid===state.noteUid)title.append(el('em','book-current',t('当前')));
    text.append(title,el('small','book-meta',(note.updated_at||'')+' · '+note.page_count+' '+t('页')+' · '+note.total_words+' '+t('字')));
    open.append(icon,text);
    open.addEventListener('click',async()=>{
      if(note.note_uid===state.noteUid){setBookshelfVisible(false);return;}
      if(state.generating||state.switchingWorkspace||state.turningPage){showToast(t('正在处理当前笔记，稍后再切换'));return;}
      open.disabled=true;
      try{
        const result=await toolLoadNote(note.note_uid);
        if(result.startsWith('《'))setBookshelfVisible(false);
        else showToast(result.slice(0,100));
      }catch(e){showToast(e.message||String(e));}
      finally{open.disabled=false;}
    });
    const icons=el('label','book-icon-edit');
    icons.append(el('span','',t('图标')));
    const choice=el('select','book-icon-select');
    choice.ariaLabel=t('笔记图标');
    for(const value of ICONS)choice.append(new Option(ICON_LABELS[value]||value,value));
    choice.value=note.icon;
    choice.addEventListener('click',e=>e.stopPropagation());
    choice.addEventListener('change',async()=>{
      const next=choice.value;choice.disabled=true;
      try{
        const r=await apiFetch('/api/bookshelves/note-icon',{method:'POST',body:JSON.stringify({note_uid:note.note_uid,icon:next})});
        const d=await r.json();
        if(!r.ok)throw Error(d.error||'HTTP '+r.status);
        note.icon=d.note.icon;
        if(note.note_uid===state.noteUid)state.noteIcon=note.icon;
        renderShelf();
      }catch(e){choice.value=note.icon;showToast(e.message);}
      finally{choice.disabled=false;}
    });
    icons.append(choice);
    const move=el('label','book-icon-edit book-move-edit');
    move.append(el('span','',t('移动')));
    const target=el('select','book-icon-select book-move-select');
    target.ariaLabel=t('移动笔记到书架');
    if(shelves.length<2)target.disabled=true;
    target.append(new Option(t('选择书架'),''));
    for(const other of shelves)if(other.bookshelf_uid!==note.bookshelf_uid)target.append(new Option(shelfLabel(other),other.bookshelf_uid));
    target.addEventListener('click',e=>e.stopPropagation());
    target.addEventListener('change',async()=>{
      const destination=target.value;
      if(!destination)return;
      if(state.generating||state.switchingWorkspace||state.turningPage){
        showToast(t('正在处理当前笔记，稍后再移动'));
        target.value='';
        return;
      }
      const targetShelf=findShelf(destination);
      if(!await askConfirm(t('把《'+note.title+'》移动到「'+shelfLabel(targetShelf)+'」？这篇笔记将使用该书架的 agent 角色。'),t('移动')))target.value='';
      else{
        target.disabled=true;
        try{
          const r=await apiFetch('/api/bookshelves/move-note',{method:'POST',body:JSON.stringify({note_uid:note.note_uid,target_bookshelf_uid:destination})});
          const d=await r.json();
          if(!r.ok)throw Error(d.error||'HTTP '+r.status);
          if(note.note_uid===state.noteUid){
            state.bookshelfUid=d.note.bookshelf_uid;
            state.bookshelfTitle=targetShelf.title||d.note.bookshelf_uid;
            if(d.note.session)setSession(d.note.session);
            if(Number.isInteger(d.note.version))state.noteVersion=d.note.version;
            persistCurrentWorkspace();
            await syncSessionPointer();
            clearBubbleThread('<b>《' + note.title + '》已移动到「' + shelfLabel(targetShelf) + '」。</b><br>现在使用这个书架的 agent 上下文。');
            await restoreHistory();
            invalidateCompanionMemory();
            await loadIdentity({refresh:true}).catch(() => {});
            updateWatch();
          }
          selectedUid=destination;
          await refreshBookshelf();
        }catch(e){showToast(e.message||String(e));target.value='';}
        finally{target.disabled=false;}
      }
    });
    move.append(target);
    const remove=el('button','book-note-delete',t('删除'));
    remove.type='button';
    remove.title=note.note_uid===state.noteUid?t('当前笔记不可删除'):t('删除这篇笔记（二次确认）');
    remove.disabled=note.note_uid===state.noteUid;
    remove.addEventListener('click',async ev=>{
      ev.stopPropagation();
      if(state.generating||state.switchingWorkspace||state.turningPage){showToast(t('正在处理当前笔记，稍后再删除'));return;}
      if(noteDeleteArm===remove){
        clearNoteDeleteArm();
        remove.disabled=true;
        try{
          const r=await apiFetch('/api/notes/delete',{method:'POST',body:JSON.stringify({note_uid:note.note_uid})});
          const d=await r.json().catch(()=>({}));
          if(!r.ok)throw Error(d.error||'HTTP '+r.status);
          showToast(t('已删除')+'《'+note.title+'》');
          await refreshBookshelf();
        }catch(e){showToast(t('删除失败：')+(e.message||e));}
        finally{remove.disabled=note.note_uid===state.noteUid;}
        return;
      }
      clearNoteDeleteArm();
      noteDeleteArm=remove;
      remove.classList.add('arm');
      remove.textContent=t('确认删除');
      noteDeleteTimer=setTimeout(clearNoteDeleteArm,3000);
    });
    const actions=el('div','book-note-actions');
    actions.append(move,remove);
    item.append(open,icons,actions);
    return item;
  }));
  if(!visible.length)grid.append(el('div','bookshelf-empty',noteFilter.trim()?t('没有匹配笔记'):t('这个书架还没有笔记')));
}

async function deleteEmptyShelf(){
  const shelf=findShelf(selectedUid);
  if(!shelf||shelf.notes.length){showToast(t('只有空书架可删除'));return;}
  if(!await askConfirm(t('删除空书架「'+shelfLabel(shelf)+'」？其名字、人格与长期记忆会一起删除。'),t('删除')))return;
  const button=$('#bookshelfDelete');
  button.disabled=true;
  try{
    const r=await apiFetch('/api/bookshelves/delete',{method:'POST',body:JSON.stringify({bookshelf_uid:shelf.bookshelf_uid,expected_version:shelf.version})});
    const d=await r.json();
    if(!r.ok)throw Error(d.error||'HTTP '+r.status);
    selectedUid=state.bookshelfUid&&state.bookshelfUid!==shelf.bookshelf_uid?state.bookshelfUid:shelves.find(s=>s.bookshelf_uid!==shelf.bookshelf_uid)?.bookshelf_uid||'';
    await refreshBookshelf();
  }catch(e){showToast(e.message||String(e));}
  finally{button.disabled=false;}
}

async function refreshBookshelf(){
  const view=$('#bookshelfView');
  view.dataset.loading='1';
  try{
    const r=await apiFetch('/api/bookshelves');
    const d=await r.json();
    if(!r.ok)throw Error(d.error||'HTTP '+r.status);
    shelves=d.bookshelves||[];
    if(!findShelf(selectedUid))selectedUid=state.bookshelfUid||shelves[0]?.bookshelf_uid||'';
    renderShelf();
  }finally{
    delete view.dataset.loading;
  }
}

function setBookshelfVisible(visible,fromHistory=false){
  const view=$('#bookshelfView');
  if(visible===!view.hidden)return;
  view.hidden=!visible;
  document.body.classList.toggle('bookshelf-open',visible);
  if(visible){
    if(!fromHistory&&location.hash!=='#bookshelf'){
      applyingHistory=true;
      history.pushState({alongsideBookshelf:true},'','#bookshelf');
      applyingHistory=false;
    }
    refreshBookshelf().catch(e=>showToast(e.message||String(e)));
    const filter=$('#bookshelfFilter');
    filter.value='';
    noteFilter='';
    $('#bookshelfBack').focus();
  }else if(!fromHistory&&location.hash==='#bookshelf'){
    applyingHistory=true;
    history.back();
    applyingHistory=false;
  }
}

async function createNote(){
  if(!selectedUid){showToast(t('请先选择书架'));return;}
  const title=await askInput(t('当前书架的新主题笔记标题'),{placeholder:t('未命名笔记')});
  if(title===null)return;
  const button=$('#bookshelfNewNote');
  button.disabled=true;
  try{
    const result=await toolNewNote(title.trim()||t('未命名笔记'),{bookshelf_uid:selectedUid});
    if(result.includes('已创建'))setBookshelfVisible(false);
    else showToast(result.slice(0,100));
  }catch(e){showToast(e.message||String(e));}
  finally{button.disabled=false;}
}

export async function readBookshelf(){
  const uid=state.bookshelfUid||selectedUid;
  if(!uid)throw Error('当前笔记尚未归入书架');
  await refreshBookshelf();
  const shelf=findShelf(uid);
  if(!shelf)throw Error('当前书架不存在');
  return {ok:true,tool:'read_bookshelf',bookshelf:{bookshelf_uid:shelf.bookshelf_uid,title:shelf.title,agent_name:shelf.agent_name||''},notes:shelf.notes.map(n=>({note_uid:n.note_uid,title:n.title,icon:n.icon,page_count:n.page_count,total_words:n.total_words,updated_at:n.updated_at}))};
}

export function bindBookshelf(){
  $('#bookshelfBtn').addEventListener('click',e=>{
    e.stopPropagation();
    if(state.generating){showToast(t('正在生成回复，稍后再查看书架'));return;}
    setBookshelfVisible(true);
  });
  $('#bookshelfBack').addEventListener('click',()=>setBookshelfVisible(false));
  $('#bookshelfNewNote').addEventListener('click',createNote);
  $('#bookshelfDelete').addEventListener('click',deleteEmptyShelf);
  $('#bookshelfSelect').addEventListener('change',e=>{selectedUid=e.target.value;renderShelf();});
  $('#bookshelfFilter').addEventListener('input',e=>{noteFilter=e.target.value;renderShelf();});
  document.addEventListener('click',e=>{
    if(!document.body.classList.contains('bookshelf-open'))return;
    if(e.target.closest('#orb'))document.body.classList.add('bookshelf-chat-open');
    if(e.target.closest('#minBtn'))document.body.classList.remove('bookshelf-chat-open');
  });
  window.addEventListener('popstate',()=>{
    if(applyingHistory)return;
    setBookshelfVisible(location.hash==='#bookshelf',true);
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!$('#bookshelfView').hidden){
      e.preventDefault();
      setBookshelfVisible(false);
    }
  });
  document.addEventListener('alongside:locale',renderShelf);
  document.addEventListener('alongside:bookshelf-changed',()=>refreshBookshelf().catch(e=>showToast(e.message||String(e))));
  if(location.hash==='#bookshelf')setBookshelfVisible(true,true);
}
