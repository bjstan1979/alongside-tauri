// Bookshelf work surface: one shelf is one agent role; each tile opens one note.
import { apiFetch } from './bridge.js';
import { $, el, askConfirm, askInput, esc, showToast } from './dom.js';
import { locale, t } from './i18n.js';
import { loadNoteResult, resetWorkspaceAfterDelete, toolLoadNote, toolNewNote } from './notes.js';
import { state } from './state.js';
import { loadIdentity } from './identity.js';
import { invalidateCompanionMemory } from './companion-memory.js';
import { clearBubbleThread, restoreHistory, setSession, syncSessionPointer } from './sessions.js';
import { dbSaveTimer, persistCurrentWorkspace, updateWatch } from './workspace.js';

const ICONS = ['notebook','book','book-bookmark','book-open','book-open-text','lightbulb','compass','chart-bar','code','flask','heart','star','globe','brain','map-trifold','images'];
const ICON_LABELS = {notebook:'笔记本',book:'书', 'book-bookmark':'书签', 'book-open':'翻开', 'book-open-text':'批注',lightbulb:'灵感',compass:'方向','chart-bar':'数据',code:'代码',flask:'实验',heart:'感受',star:'重点',globe:'世界',brain:'思考','map-trifold':'地图',images:'图像'};

let shelves = [];
let selectedUid = '';
let viewMode = 'shelves';
let applyingHistory = false;
let noteFilter = '';
let noteDeleteArm = null;
let noteDeleteTimer = 0;
let sessionPanelOpen = false;
let sessionRows = [];
let sessionDeleteArm = null;
let sessionDeleteTimer = 0;

function shelfLabel(shelf){
  const agent=shelf.agent_name?.trim();
  const title=shelf.title || t('未命名书架');
  if(!agent)return title;
  return agent===title ? agent : agent + ' · ' + title;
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

function clearSessionDeleteArm(button){
  clearTimeout(sessionDeleteTimer);
  sessionDeleteArm=null;
  if(button){
    button.classList.remove('arm');
    button.textContent=t('删除');
  }
}

function armSessionDelete(button,row){
  clearSessionDeleteArm(sessionDeleteArm?.button);
  sessionDeleteArm={session:row.session,expires:Date.now()+3000,button};
  button.classList.add('arm');
  button.textContent=t('确认删除');
  sessionDeleteTimer=setTimeout(()=>{
    if(button.isConnected)clearSessionDeleteArm(button);
    else if(sessionDeleteArm?.session===row.session)sessionDeleteArm=null;
  },3000);
}

function filterNotes(shelf){
  const keyword=noteFilter.trim().toLocaleLowerCase();
  if(!keyword)return shelf.notes;
  return shelf.notes.filter(note=>[note.title,note.icon,note.updated_at,note.note_uid].join(' ').toLocaleLowerCase().includes(keyword));
}

function formatSessionTime(value){
  if(!value)return t('暂无消息');
  const date=new Date(String(value).replace(' ','T'));
  return Number.isNaN(date.getTime())?value:date.toLocaleString(locale(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
}

function sessionPreview(row){
  if(!row.preview)return t('空会话');
  const speaker=row.preview_role==='user'?t('你'):t('Agent');
  return speaker+'：'+row.preview;
}

function renderSessions(){
  const panel=$('#bookshelfSessions'),list=$('#bookshelfSessionList'),shelf=findShelf(selectedUid);
  panel.hidden=!sessionPanelOpen||!shelf;
  $('#bookshelfSessionsBtn').setAttribute('aria-expanded',String(sessionPanelOpen));
  if(!sessionPanelOpen||!shelf)return;
  list.replaceChildren(...sessionRows.map(row=>{
    const item=el('article','bookshelf-session'+(row.current?' current':''));
    item.role='listitem';
    const main=el('div','bookshelf-session-main');
    const meta=el('small','bookshelf-session-meta',
      formatSessionTime(row.last_activity)+' · '+row.message_count+' '+t('条消息')+' · #'+row.session.slice(-6));
    const preview=el('p','bookshelf-session-preview',sessionPreview(row));
    main.append(meta,preview);
    const actions=el('div','bookshelf-session-actions');
    const action=el('button','bookshelf-session-continue'+(row.current?'':' secondary'));
    action.type='button';
    action.disabled=row.current;
    action.setAttribute('aria-label',(row.current?t('当前会话'):t('继续此会话'))+'，'+sessionPreview(row));
    action.append(el('i','ph '+(row.current?'ph-check':'ph-play'),'' ),el('span','',row.current?t('当前'):t('继续')));
    action.addEventListener('click',()=>continueShelfSession(row).catch(e=>showToast(e.message||String(e))));
    const remove=el('button','bookshelf-session-delete book-note-delete',t('删除'));
    remove.type='button';
    remove.title=t('删除这个历史会话（二次确认；删除后无法恢复）');
    remove.setAttribute('aria-label',remove.title+'，'+sessionPreview(row));
    remove.disabled=row.current;
    remove.addEventListener('click',async()=>{
      if(row.current)return;
      if(sessionDeleteArm?.session===row.session){
        clearSessionDeleteArm(remove);
        remove.disabled=true;
        try{
          const r=await apiFetch('/api/bookshelves/session/delete',{method:'POST',body:JSON.stringify({bookshelf_uid:shelf.bookshelf_uid,session:row.session,expected_version:shelf.version})});
          const d=await r.json().catch(()=>({}));
          if(!r.ok)throw Error(d.error||'HTTP '+r.status);
          sessionRows=d.sessions||sessionRows.filter(item=>item.session!==row.session);
          renderSessions();
          showToast(t('已删除会话'));
        }catch(e){
          showToast(t('删除失败：')+(e.message||e));
          remove.disabled=false;
        }
        return;
      }
      armSessionDelete(remove,row);
    });
    if(sessionDeleteArm?.session===row.session){
      if(Date.now()<sessionDeleteArm.expires){
        remove.classList.add('arm');
        remove.textContent=t('确认删除');
        const expires=sessionDeleteArm.expires;
        sessionDeleteArm={...sessionDeleteArm,button:remove};
        clearTimeout(sessionDeleteTimer);
        sessionDeleteTimer=setTimeout(()=>{
          if(remove.isConnected)clearSessionDeleteArm(remove);
          else if(sessionDeleteArm?.session===row.session)sessionDeleteArm=null;
        },expires-Date.now());
      }else clearSessionDeleteArm();
    }
    actions.append(action,remove);
    item.append(main,actions);
    return item;
  }));
  if(!sessionRows.length)list.append(el('div','bookshelf-empty',t('这个书架还没有会话')));
}

let sessionLoadSeq=0;
let shelfRefreshSeq=0;
async function loadShelfSessions(){
  const list=$('#bookshelfSessionList');
  const uid=selectedUid;
  if(!uid)return;
  const seq=++sessionLoadSeq;
  list.replaceChildren(el('div','bookshelf-empty',t('正在读取会话…')));
  const r=await apiFetch('/api/bookshelves/sessions?bookshelf_uid='+encodeURIComponent(uid));
  const d=await r.json();
  if(!r.ok)throw Error(d.error||'HTTP '+r.status);
  if(seq!==sessionLoadSeq||selectedUid!==uid||!sessionPanelOpen)return;
  sessionRows=d.sessions||[];
  renderSessions();
}

async function setSessionPanel(open){
  sessionPanelOpen=open;
  if(!open)clearSessionDeleteArm();
  renderSessions();
  if(open)await loadShelfSessions();
}

async function continueShelfSession(row){
  if(row.current)return;
  if(state.generating||state.switchingWorkspace||state.turningPage){showToast(t('正在处理当前笔记，稍后再切换会话'));return;}
  const shelf=findShelf(selectedUid);
  if(!shelf)throw Error(t('当前书架不存在'));
  const r=await apiFetch('/api/bookshelves/session',{method:'POST',body:JSON.stringify({bookshelf_uid:shelf.bookshelf_uid,session:row.session,expected_version:shelf.version})});
  const d=await r.json();
  if(!r.ok)throw Error(d.error||'HTTP '+r.status);
  if(state.bookshelfUid===shelf.bookshelf_uid){
    setSession(d.bookshelf.session);
    const current=d.notes?.find(note=>note.note_uid===state.noteUid);
    if(current)state.noteVersion=current.version;
    persistCurrentWorkspace();
    await syncSessionPointer();
    clearBubbleThread('<b>已继续这个书架的会话。</b>');
    await restoreHistory();
    updateWatch();
  }
  await refreshBookshelf();
  await loadShelfSessions();
  showToast(t('已切换会话'));
}

function syncViewMode(){
  const view=$('#bookshelfView');
  if(view)view.dataset.view=viewMode;
  const back=$('#bookshelfBack');
  if(back){
    const label=viewMode==='notes'?t('返回全部书架'):t('返回当前笔记');
    back.title=label;
    back.setAttribute('aria-label',label);
  }
  const eyebrow=$('#bookshelfEyebrow');
  if(eyebrow)eyebrow.textContent=viewMode==='notes'?t('书架笔记'):t('Agent 书架');
}

function enterShelf(uid){
  if(!findShelf(uid))return;
  selectedUid=uid;
  viewMode='notes';
  noteFilter='';
  const filter=$('#bookshelfFilter');
  if(filter)filter.value='';
  sessionPanelOpen=false;
  sessionRows=[];
  clearSessionDeleteArm();
  renderShelf();
  $('#bookshelfBack')?.focus();
}

function leaveShelf(){
  viewMode='shelves';
  noteFilter='';
  const filter=$('#bookshelfFilter');
  if(filter)filter.value='';
  sessionPanelOpen=false;
  sessionRows=[];
  clearSessionDeleteArm();
  clearNoteDeleteArm();
  renderShelf();
  $('#bookshelfBack')?.focus();
}

function renderShelves(){
  const grid=$('#bookshelfShelvesGrid');
  if(!grid)return;
  if(!shelves.length){
    grid.replaceChildren(el('div','bookshelf-empty',t('还没有书架')));
    return;
  }
  grid.replaceChildren(...shelves.map(shelf=>{
    const isCurrent=shelf.bookshelf_uid===state.bookshelfUid;
    const item=el('article','shelf-card'+(isCurrent?' current':''));
    item.role='listitem';
    item.dataset.uid=shelf.bookshelf_uid;
    const open=el('button','shelf-open-control');
    open.type='button';
    const label=shelfLabel(shelf);
    open.title=t('进入书架');
    open.setAttribute('aria-label',t('进入书架')+'「'+label+'」');
    const icon=el('span','shelf-icon','');icon.append(el('i','ph ph-books'));
    const text=el('span','shelf-text');
    const title=el('strong','shelf-title',label);
    if(isCurrent)title.append(el('em','book-current',t('当前')));
    const pages=shelf.notes.reduce((n,x)=>n+x.page_count,0);
    const words=shelf.notes.reduce((n,x)=>n+x.total_words,0);
    const summary=shelf.notes.length
      ? t('笔记')+' '+shelf.notes.length+' · '+t('页面')+' '+pages+' · '+words+' '+t('字')
      : t('空书架');
    text.append(title,el('small','shelf-meta',summary));
    const enter=el('span','shelf-enter','');enter.append(el('i','ph ph-caret-right'));
    open.append(icon,text,enter);
    open.addEventListener('click',()=>enterShelf(shelf.bookshelf_uid));
    item.append(open);
    if(!shelf.notes.length){
      const actions=el('div','shelf-card-actions');
      const remove=el('button','shelf-delete-btn');
      remove.type='button';
      remove.title=t('删除没有笔记的空书架及其角色资料');
      remove.append(el('i','ph ph-trash'),el('span','',t('删除空书架')));
      remove.addEventListener('click',ev=>{
        ev.stopPropagation();
        deleteEmptyShelf(shelf.bookshelf_uid,remove);
      });
      actions.append(remove);
      item.append(actions);
    }
    return item;
  }));
}

function renderShelf(){
  const select=$('#bookshelfSelect'), shelf=findShelf(selectedUid)||shelves[0];
  if(!shelf){
    selectedUid='';viewMode='shelves';syncViewMode();
    select.replaceChildren();clearNoteDeleteArm();
    $('#bookshelfFilter').disabled=true;$('#bookshelfName').textContent=t('还没有书架');
    $('#bookshelfMeta').textContent=t('保存第一篇笔记后会出现书架。');
    $('#bookshelfGrid').replaceChildren(el('div','bookshelf-empty',t('还没有笔记')));
    renderShelves();
    return;
  }
  selectedUid=shelf.bookshelf_uid;
  if(select.dataset.sig!==JSON.stringify(shelves.map(s=>[s.bookshelf_uid,s.title,s.agent_name]))){
    select.replaceChildren(...shelves.map(s=>new Option(shelfLabel(s),s.bookshelf_uid)));
    select.dataset.sig=JSON.stringify(shelves.map(s=>[s.bookshelf_uid,s.title,s.agent_name]));
  }
  select.value=selectedUid;
  syncViewMode();
  if(viewMode==='shelves'){
    clearNoteDeleteArm();
    $('#bookshelfSessions').hidden=true;
    $('#bookshelfSessionsBtn')?.setAttribute('aria-expanded','false');
    $('#bookshelfName').textContent=t('全部书架');
    const totalNotes=shelves.reduce((n,s)=>n+s.notes.length,0);
    $('#bookshelfMeta').textContent=t('书架')+' '+shelves.length+' · '+t('笔记')+' '+totalNotes;
    renderShelves();
    return;
  }
  $('#bookshelfName').textContent=shelfLabel(shelf);
  const visible=filterNotes(shelf),pages=visible.reduce((n,x)=>n+x.page_count,0),words=visible.reduce((n,x)=>n+x.total_words,0);
  const count=noteFilter.trim()?visible.length+' / '+shelf.notes.length:String(shelf.notes.length);
  $('#bookshelfMeta').textContent=t('笔记')+' '+count+' · '+t('页面')+' '+pages+' · '+words+' '+t('字');
  const deleteButton=$('#bookshelfDelete');
  deleteButton.disabled=!!shelf.notes.length;
  deleteButton.title=shelf.notes.length?t('只有空书架可删除'):t('删除没有笔记的空书架及其角色资料');
  $('#bookshelfFilter').disabled=false;
  renderSessions();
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
      if(!await askConfirm(t('把《{title}》移动到「{shelf}」？这篇笔记将使用该书架的 agent 角色。').replace('{title}',note.title).replace('{shelf}',shelfLabel(targetShelf)),t('移动')))target.value='';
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
            clearBubbleThread('<b>《' + esc(note.title) + '》已移动到「' + esc(shelfLabel(targetShelf)) + '」。</b><br>现在使用这个书架的 agent 上下文。');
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
    const isCurrentNote=note.note_uid===state.noteUid;
    remove.title=isCurrentNote?t('删除当前打开的笔记（二次确认，删除后自动切换）'):t('删除这篇笔记（二次确认）');
    remove.addEventListener('click',async ev=>{
      ev.stopPropagation();
      if(state.generating||state.switchingWorkspace||state.turningPage){showToast(t('正在处理当前笔记，稍后再删除'));return;}
      if(noteDeleteArm===remove){
        clearNoteDeleteArm();
        remove.disabled=true;
        const deletingCurrent=note.note_uid===state.noteUid;
        if(deletingCurrent)clearTimeout(dbSaveTimer);
        try{
          const r=await apiFetch('/api/notes/delete',{method:'POST',body:JSON.stringify({note_uid:note.note_uid})});
          const d=await r.json().catch(()=>({}));
          if(!r.ok)throw Error(d.error||'HTTP '+r.status);
          await refreshBookshelf();
          if(deletingCurrent){
            const sameShelf=findShelf(note.bookshelf_uid||selectedUid);
            const fallback=sameShelf?.notes?.[0]||shelves.flatMap(sh=>sh.notes||[])[0]||null;
            if(fallback){
              const switched=await loadNoteResult(fallback.note_uid,null,{skipSave:true});
              await refreshBookshelf();
              if(switched.ok)showToast(t('已删除')+'《'+note.title+'》'+t('，已自动切换到')+'《'+(fallback.title||t('未命名笔记'))+'》');
              else{
                await resetWorkspaceAfterDelete(selectedUid);
                await refreshBookshelf();
                showToast(t('已删除')+'《'+note.title+'》'+t('，当前已回到空白页'));
              }
            }else{
              await resetWorkspaceAfterDelete(selectedUid);
              await refreshBookshelf();
              showToast(t('已删除')+'《'+note.title+'》'+t('，当前已回到空白页'));
            }
          }else{
            showToast(t('已删除')+'《'+note.title+'》');
          }
        }catch(e){showToast(t('删除失败：')+(e.message||e));}
        finally{remove.disabled=false;}
        return;
      }
      clearNoteDeleteArm();
      noteDeleteArm=remove;
      remove.classList.add('arm');
      remove.textContent=t('确认删除');
      noteDeleteTimer=setTimeout(clearNoteDeleteArm,3000);
    });
    const rename=el('button','book-note-rename',t('更改笔记名称'));
    rename.type='button';
    rename.addEventListener('click',async ev=>{
      ev.stopPropagation();
      const input=await askInput(t('新笔记名称'),{placeholder:t('未命名笔记'),initial:note.title||''});
      if(input===null)return;
      const nextTitle=input.trim();
      if(!nextTitle){showToast(t('笔记名称不能为空'));return;}
      if(nextTitle===(note.title||'').trim())return;
      rename.disabled=true;
      try{
        const r=await apiFetch('/api/notes/rename',{method:'POST',body:JSON.stringify({note_uid:note.note_uid,title:nextTitle})});
        const d=await r.json().catch(()=>({}));
        if(!r.ok)throw Error(d.error||'HTTP '+r.status);
        if(note.note_uid===state.noteUid){
          state.bookTitle=nextTitle;
          const elName=$('#noteName');
          if(elName)elName.textContent=nextTitle;
          persistCurrentWorkspace();
          updateWatch();
        }
        showToast(t('已重命名')+'《'+nextTitle+'》');
        await refreshBookshelf();
      }catch(e){showToast(t('重命名失败：')+(e.message||e));}
      finally{rename.disabled=false;}
    });
    const menu=el('details','book-note-menu');
    const summary=el('summary','book-note-menu-summary',t('笔记操作'));
    summary.setAttribute('aria-label',t('笔记操作')+'《'+(note.title||t('未命名笔记'))+'》');
    const actions=el('div','book-note-actions');
    actions.append(rename,move,remove);
    menu.append(summary,icons,actions);
    menu.addEventListener('toggle',()=>{
      if(!menu.open&&noteDeleteArm===remove)clearNoteDeleteArm();
    });
    item.append(open,menu);
    return item;
  }));
  if(!visible.length)grid.append(el('div','bookshelf-empty',noteFilter.trim()?t('没有匹配笔记'):t('这个书架还没有笔记')));
}

async function deleteEmptyShelf(targetUid,triggerButton){
  const uid=typeof targetUid==='string'&&targetUid?targetUid:selectedUid;
  const shelf=findShelf(uid);
  if(!shelf||shelf.notes.length){showToast(t('只有空书架可删除'));return;}
  if(!await askConfirm(t('删除空书架「{shelf}」？其名字、人格与长期记忆会一起删除。').replace('{shelf}',shelfLabel(shelf)),t('删除')))return;
  const button=triggerButton||$('#bookshelfDelete');
  if(button)button.disabled=true;
  try{
    const r=await apiFetch('/api/bookshelves/delete',{method:'POST',body:JSON.stringify({bookshelf_uid:shelf.bookshelf_uid,expected_version:shelf.version})});
    const d=await r.json();
    if(!r.ok)throw Error(d.error||'HTTP '+r.status);
    if(state.bookshelfUid===shelf.bookshelf_uid){
      if(state.noteId==null)clearTimeout(dbSaveTimer);
      const nextShelf=shelves.find(s=>s.bookshelf_uid!==shelf.bookshelf_uid)||null;
      state.bookshelfUid=nextShelf?nextShelf.bookshelf_uid:'';
      state.bookshelfTitle=nextShelf?(nextShelf.title||nextShelf.bookshelf_uid):'';
      persistCurrentWorkspace();
    }
    if(uid===selectedUid){
      selectedUid=state.bookshelfUid&&state.bookshelfUid!==shelf.bookshelf_uid?state.bookshelfUid:shelves.find(s=>s.bookshelf_uid!==shelf.bookshelf_uid)?.bookshelf_uid||'';
      if(viewMode==='notes')viewMode='shelves';
    }
    await refreshBookshelf();
  }catch(e){showToast(e.message||String(e));}
  finally{if(button)button.disabled=false;}
}

async function refreshBookshelf(){
  const view=$('#bookshelfView');
  const seq=++shelfRefreshSeq;
  view.dataset.loading='1';
  try{
    const r=await apiFetch('/api/bookshelves');
    const d=await r.json();
    if(!r.ok)throw Error(d.error||'HTTP '+r.status);
    if(seq!==shelfRefreshSeq)return;
    shelves=d.bookshelves||[];
    if(!findShelf(selectedUid))selectedUid=state.bookshelfUid||shelves[0]?.bookshelf_uid||'';
    renderShelf();
    if(sessionPanelOpen)loadShelfSessions().catch(e=>showToast(e.message||String(e)));
    else clearSessionDeleteArm();
  }finally{
    if(seq===shelfRefreshSeq)delete view.dataset.loading;
  }
}

function setBookshelfVisible(visible,fromHistory=false){
  const view=$('#bookshelfView');
  if(visible===!view.hidden)return;
  view.hidden=!visible;
  document.body.classList.toggle('bookshelf-open',visible);
  $('#bookshelfBtn')?.setAttribute('aria-expanded',String(visible));
  if(visible){
    viewMode='shelves';
    sessionPanelOpen=false;
    sessionRows=[];
    clearSessionDeleteArm();
    syncViewMode();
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

export function closeBookshelf(){ setBookshelfVisible(false); }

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
    /* 同一颗按钮开与收：书架已展开时再点即收起，不依赖返回键。 */
    if(!$('#bookshelfView').hidden){setBookshelfVisible(false);return;}
    if(state.generating){showToast(t('正在生成回复，稍后再查看书架'));return;}
    setBookshelfVisible(true);
  });
  $('#bookshelfBack').addEventListener('click',()=>{if(viewMode==='notes')leaveShelf();else setBookshelfVisible(false);});
  $('#bookshelfNewNote').addEventListener('click',createNote);
  $('#bookshelfDelete').addEventListener('click',()=>deleteEmptyShelf());
  $('#bookshelfSelect').addEventListener('change',e=>{selectedUid=e.target.value;sessionRows=[];renderShelf();if(sessionPanelOpen)loadShelfSessions().catch(err=>showToast(err.message||String(err)));});
  $('#bookshelfFilter').addEventListener('input',e=>{noteFilter=e.target.value;renderShelf();});
  $('#bookshelfSessionsBtn').addEventListener('click',()=>setSessionPanel(!sessionPanelOpen).catch(e=>showToast(e.message||String(e))));
  $('#bookshelfSessionsClose').addEventListener('click',()=>setSessionPanel(false).catch(e=>showToast(e.message||String(e))));
  document.addEventListener('click',e=>{
    if(!document.body.classList.contains('bookshelf-open'))return;
    // Native selects and confirmation dialogs must finish their own interaction.
    if(!document.querySelector('dialog[open]')){
      for(const menu of document.querySelectorAll('.book-note-menu[open]')){
        if(menu.contains(e.target))continue;
        const restoreFocus=menu.contains(document.activeElement);
        menu.open=false;
        clearNoteDeleteArm();
        if(restoreFocus)menu.querySelector('summary').focus({preventScroll:true});
      }
    }
    if(e.target.closest('#orb'))document.body.classList.add('bookshelf-chat-open');
    if(e.target.closest('#minBtn'))document.body.classList.remove('bookshelf-chat-open');
  });
  window.addEventListener('popstate',()=>{
    if(applyingHistory)return;
    setBookshelfVisible(location.hash==='#bookshelf',true);
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!$('#bookshelfView').hidden&&!document.querySelector('dialog[open]')){
      const menus=[...document.querySelectorAll('.book-note-menu[open]')];
      if(menus.length){
        e.preventDefault();
        const active=menus.find(menu=>menu.contains(document.activeElement))||menus[0];
        for(const menu of menus)menu.open=false;
        clearNoteDeleteArm();
        active.querySelector('summary').focus({preventScroll:true});
        return;
      }
      e.preventDefault();
      if(viewMode==='notes')leaveShelf();
      else setBookshelfVisible(false);
    }
  });
  document.addEventListener('alongside:locale',()=>{renderShelf();renderSessions();});
  document.addEventListener('alongside:bookshelf-changed',()=>refreshBookshelf().catch(e=>showToast(e.message||String(e))));
  if(location.hash==='#bookshelf')setBookshelfVisible(true,true);
}
