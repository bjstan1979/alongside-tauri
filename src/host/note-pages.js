import * as editorAdapter from './editor-adapter.js';
import {apiFetch,bridgeAvailable,bridgeToken} from './bridge.js';
import { relayoutPaper } from './layout.js';
import {$,askConfirm,showToast} from './dom.js';
import {state,workspaceScope} from './state.js';
import {activeProposal,requestBarConfirm} from './proposals.js';
import {fetchNoteProposals,pendingProposalPages} from './proposal-store.js';
import {flushPendingUserRevision,refreshRevisionSeq,revisionChain,writeRevision} from './revisions.js';
import {commitWorkspace,dbSaveTimer,noteToMarkdown,toolSaveNote} from './workspace.js';
import {t} from './i18n.js';

async function request(params,body,sub=''){
  const res=await apiFetch('/api/note-pages'+(sub?'/'+sub:'')+(params?'?'+new URLSearchParams(params):''),body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  const data=await res.json();if(!res.ok)throw new Error(data.error||'笔记页读取失败');return data;
}
export function renderPageNav(){
  const i=state.pageList.findIndex(p=>p.page_id===state.pageId),count=state.pageList.length;
  const pending=new Set(pendingProposalPages());
  $('#notePageNumber').textContent=(i+1||1)+' / '+count+(pending.has(state.pageId)?' · 待审阅':'');
  $('#notePagePrevious').disabled=state.turningPage||i<=0;
  $('#notePageNext').disabled=state.turningPage;
  const del=$('#pageDeleteBtn');if(del)del.disabled=state.turningPage||state.pageId==='page-1';
  const jump=$('#pageJumpSelect');
  if(jump){
    jump.disabled=state.turningPage||count<=1;
    const sig=state.pageList.map(p=>p.page_id+':'+(p.title||'')+':'+pending.has(p.page_id)).join('|');
    if(jump.dataset.sig!==sig){jump.replaceChildren(...state.pageList.map((p,idx)=>new Option((idx+1)+' · '+(p.title||t('未命名'))+(pending.has(p.page_id)?' · 待审阅':''),p.page_id)));jump.dataset.sig=sig;}
    if(state.pageId)jump.value=state.pageId;
  }
  const label=i>=count-1?t('下一张空白页'):t('下一页');$('#notePageNext').title=label;$('#notePageNext').setAttribute('aria-label',label);
}
export async function turnNotePage(action,pageId,{agent=false}={}){
  if(action!=='create'&&action!=='open')throw new Error('未知翻页操作');
  if(action==='open'&&(typeof pageId!=='string'||!pageId||pageId.length>100))throw new Error('请提供read_page目录中的有效page_id');
  if(!state.booted||!editorAdapter.getBN()||!editorAdapter.getView())throw new Error('编辑器尚未就绪，请稍后再翻页。');
  if(state.turningPage||state.switchingWorkspace||state.restoringRevision)throw new Error('正在切换，请稍后再翻页。');
  if(state.generating&&!agent)throw new Error('请等回复结束，或停止生成后再翻页。');
  if(action==='open'&&pageId===state.pageId)return {ok:true,page_id:state.pageId,pages:state.pageList,session:state.session,summary:'已在目标页，保留当前未保存内容；请read_workspace后编辑。'};
  if(!bridgeAvailable())throw new Error('分页需要连接桥接服务；当前页仍可继续写。');
  const scope=workspaceScope.capture({revision:true});
  state.turningPage=true;renderPageNav();clearTimeout(dbSaveTimer);
  try{
    if(!activeProposal){await flushPendingUserRevision();await revisionChain;}
    const saved=await toolSaveNote(null,true);if(!/^已(保存|更新|暂存)/.test(saved))throw new Error(saved);
    if(!scope.current())throw new Error('保存期间正文已变化，请重试翻页。');
    // Lock the editor while an acknowledged page transition is in flight.
    state.pageTransitionLocked=true;
    $('#pmHost').inert=true;
    const {note}=await request(null,{note_uid:state.noteUid,expected_version:state.noteVersion,action,page_id:pageId});
    if(!scope.current())throw new Error('笔记已变化，翻页结果未载入，请重新打开笔记核对。');
    if(!await commitWorkspace({...note,skipRevision:true},note.content_html||mdToNoteHTMLSafe(note.content_md)))throw new Error('该页已保留在数据库，编辑器未能载入，请重新打开笔记。');
    if(action==='create')await writeRevision({origin:agent?'agent':'user',summary:'新开第 '+note.position+' 页',tool_name:agent?'new_page':undefined,turn_id:agent?state.activeTurn:undefined});
    /* 入场动画不得覆盖 #pmHost 的基准 transform（translateX(--paper-shift)）：
       WAAPI 默认 composite:replace 会把气泡让位平移动画期间抹掉，纸面右弹 ~190px，
       翻页箭头贴上弹开位置；动画结束纸面弹回而箭头无人纠正——连续翻页时箭头漂进正文。
       关键帧用当前实际 transform 做底，只叠加入场位移。 */
    {
      const paper=$('#pmHost');
      /* OCR：连续快速翻页时上一段入场动画还在播，WAAPI 会污染 computedStyle
         捕到的基准 transform（含残留 translateY），基准越叠越偏。
         动画纯装饰，先取消在播实例再取基准；顺带避免取消后 finished 永不 resolve
         导致 page-settled 静默丢失——新一段动画的 finished 会接手派发。 */
      paper?.getAnimations?.().forEach(a=>{try{a.cancel();}catch{}});
      const base=paper?getComputedStyle(paper).transform:'none';
      const hasBase=base&&base!=='none';
      const compose=ty=>hasBase?base+' translateY('+ty+'px)':(ty?'translateY('+ty+'px)':'none');
      paper?.animate?.([{opacity:.25,transform:compose(12)},{opacity:1,transform:compose(0)}],{duration:matchMedia('(prefers-reduced-motion: reduce)').matches?0:180})?.finished?.then(()=>document.dispatchEvent(new Event('alongside:page-settled'))).catch(()=>{});   // 取消场景必有新一轮动画接手派发
    }
    $('#pmHost').inert=false;editorAdapter.getPM()?.pmMoveCursorToEnd?.();
    /* 只滚 .page 自身、并把文档滚回顶部：scrollIntoView 会级联滚动所有可滚祖先——包括 overflow:hidden 的文档
       （面板由各自 refresh 搬进 .page 末尾，随正文滚动）。级联滚动会把顶栏滚出视口、
       反链区滚入屏内，且用户没有滚动条可滚回，只能刷新。 */
    $('.page')?.scrollTo?.({top:0,behavior:'instant'});window.scrollTo(0,0);
    return {ok:true,page_id:state.pageId,page:note.position,pages:note.pages,session:state.session,summary:'已打开第 '+note.position+' 页；原笔记和对话会话保持不变，请重新 read_workspace 后编辑。'};
  }finally{state.pageTransitionLocked=false;$('#pmHost').inert=false;state.turningPage=false;renderPageNav();}
}
export async function readNotePage(args={}){
  const scope=workspaceScope.capture(),data=await request({note_uid:state.noteUid,...(args.page_id?{page_id:args.page_id}:{}),...(args.query?{q:String(args.query).slice(0,200)}:{})});
  if(!scope.current())throw new Error('工作区已变化，请重读。');
  if(data.foreign_page){
    /* 页属于另一篇笔记：只读返回原文与所属身份，不翻动用户屏幕。 */
    const f=data.foreign_page,p=f.page||{};
    return {ok:true,foreign:true,note_uid:f.note_uid,note_title:f.note_title,page_id:args.page_id,page:p.position,page_count:p.page_count,content_md:p.content_md??'',
      notice:'此页属于另一篇笔记《'+(f.note_title||'')+'》（note_uid='+f.note_uid+'），不在当前可见笔记里。此处只读返回，不改变用户当前页；要编辑它请先 load_note 加载那篇笔记，跨笔记检索请用 search_notes。'};
  }
  if(data.note){
    const text=args.page_id===state.pageId?noteToMarkdown():data.note.content_md;
    const offset=args.offset??0;if(!Number.isInteger(offset)||offset<0)throw new Error('offset须为非负整数');
    return {ok:true,pages:data.pages,page_id:args.page_id,content_md:text.slice(offset,offset+24000),next:offset+24000<text.length?offset+24000:null,notice:'只读旧页，不改变用户当前页；这里的历史块ID不可用于当前页编辑。'};
  }
  if(args.query){
    const query=String(args.query).slice(0,200),text=noteToMarkdown(),i=text.indexOf(query);
    data.matches=(data.matches||[]).filter(p=>p.page_id!==state.pageId);
    if(i>=0)data.matches.unshift({...state.pageList.find(p=>p.page_id===state.pageId),snippet:text.slice(Math.max(0,i-100),i+500)});
    data.matches=data.matches.slice(0,20);
  }
  return {ok:true,current_page_id:state.pageId,...data};
}
/* ---- agent 工具：调整附加页顺序 / 删除附加页（结构变更由服务端入账本，agent 归因） ---- */
const structGuard=()=>{
  if(!state.booted||!editorAdapter.getBN()||!editorAdapter.getView())throw new Error('编辑器尚未就绪，请稍后再试。');
  if(state.turningPage||state.switchingWorkspace||state.restoringRevision)throw new Error('正在切换，请稍后再试。');
  if(activeProposal)throw new Error('请先应用或撤销当前修改，再调整笔记结构。');
  if(!bridgeAvailable())throw new Error('该操作需要连接桥接服务。');
};
const structSave=async scope=>{
  await fetchNoteProposals();
  if(pendingProposalPages().length)throw new Error('笔记中仍有待审阅页面，请先应用或撤销再调整结构。');
  await flushPendingUserRevision();await revisionChain;
  const saved=await toolSaveNote(null,true);if(!/^已(保存|更新)/.test(saved))throw new Error(saved);
  if(!scope.current())throw new Error('保存期间笔记已变化，请重试。');
};
export async function reorderNotePages(args={}){
  structGuard();
  const order=Array.isArray(args?.order)?args.order.map(id=>String(id)):null;
  if(!order||!order.every(id=>id&&id.length<=100))throw new Error('order 须为 read_page 目录中附加页 page_id 的字符串数组');
  const extras=state.pageList.length-1;
  if(order.length!==extras)throw new Error('order 必须恰好包含全部 '+extras+' 个附加页（第 1 页恒为首页，不参与排序）');
  const scope=workspaceScope.capture({revision:true});
  await structSave(scope);
  const confirmed=await requestBarConfirm('并肩请求重排本笔记附加页——应用后才改变页序',{signal:state.generationAbort?.signal});
  if(!confirmed)return {ok:false,cancelled:true,summary:'用户未确认重排，页序原样保留。不要重复请求，除非用户再次明确要求。'};
  if(!scope.current())throw new Error('确认期间笔记已变化，页序未调整。');
  const {note}=await request(null,{note_uid:state.noteUid,expected_version:state.noteVersion,order,...(state.activeTurn?{turn_id:state.activeTurn}:{})},'reorder');
  if(!scope.current())throw new Error('笔记已变化，页序结果未载入，请重新打开笔记核对。');
  state.noteVersion=note.version;state.pageList=note.pages;renderPageNav();document.dispatchEvent(new Event('alongside:page'));
  await refreshRevisionSeq();
  return {ok:true,pages:note.pages,summary:'页序已调整：'+note.pages.map(p=>p.position+'.'+(p.title||'未命名')).join('；')+'。当前页不变，请 read_workspace 获取最新目录。'};
}
export async function deleteNotePage(args={}){
  structGuard();
  const pageId=String(args?.page_id||'');
  if(!pageId||pageId.length>100)throw new Error('请提供 read_page 目录中的有效 page_id');
  if(pageId==='page-1')throw new Error('第 1 页是笔记的首页与本体，不能删除。');
  if(state.pageList.length<=1)throw new Error('笔记只有一页，无需删除。');
  const origin=args.origin==='user'?'user':'agent';
  const approvalScope=workspaceScope.capture({revision:true});
  if(origin==='agent'){   // 高危结构变更先过用户审核：复用提案条（应用/撤销），应用后才真正删除
    const target=state.pageList.find(p=>p.page_id===pageId);
    const label=target?('第 '+target.position+' 页「'+target.title+'」'):('页 '+pageId);
    const ok=await requestBarConfirm('并肩请求删除'+label+'——应用后页面才会移除；该页内容保留在来路账本，可随时恢复',{signal:state.generationAbort?.signal});
    if(!ok)return {ok:false,cancelled:true,summary:'用户未应用这次删除（点了撤销或未在时限内确认），页面原样保留。除非用户再次明确要求，否则不要重复请求删除同一页。'};
    if(!approvalScope.current()||state.turningPage||state.switchingWorkspace||state.restoringRevision||activeProposal)
      throw new Error('审核期间笔记已变化，请重新读取页面后再操作。');
  }
  const scope=workspaceScope.capture({revision:true});
  const wasCurrent=pageId===state.pageId;
  state.turningPage=true;renderPageNav();clearTimeout(dbSaveTimer);
  try{
    await structSave(scope);
    state.pageTransitionLocked=true;$('#pmHost').inert=true;renderPageNav();
    const {note,removed}=await request(null,{note_uid:state.noteUid,expected_version:state.noteVersion,page_id:pageId,origin,...(state.activeTurn&&origin==='agent'?{turn_id:state.activeTurn}:{})},'delete');
    if(!scope.current())throw new Error('笔记已变化，删除结果未载入，请重新打开笔记核对。');
    /* 交接单 P2-6：commitWorkspace 失败（编辑器未载入）时不得继续 refreshRevisionSeq
       并报成功——state.pageId 会悬挂指向已删页，下次自动保存 404+409 连锁。
       与 turnNotePage:49 同口径：返回 false 即抛错。 */
    if(wasCurrent&&!await commitWorkspace({...note,skipRevision:true},note.content_html||mdToNoteHTMLSafe(note.content_md)))
      throw new Error('该页已删除，但编辑器未能载入目标页，请重新打开笔记核对当前页。');
    if(!wasCurrent){state.noteVersion=note.version;state.pageList=note.pages;renderPageNav();document.dispatchEvent(new Event('alongside:page'));}
    await refreshRevisionSeq();
    return {ok:true,page_id:state.pageId,page:note.position,pages:note.pages,
      summary:'已删除第 '+removed.position+' 页「'+removed.title+'」（内容保留在来路账本，可追溯）；当前在第 '+note.position+' 页，请 read_workspace 获取最新正文与目录。'};
  }finally{state.pageTransitionLocked=false;$('#pmHost').inert=false;state.turningPage=false;renderPageNav();}
}
export async function movePagesToNote(args={}){
  structGuard();
  const ids=Array.isArray(args?.page_ids)?args.page_ids.map(id=>String(id)):[];
  const targetNoteUid=typeof args?.target_note_uid==='string'?args.target_note_uid:'';
  const targetTitle=typeof args?.target_title==='string'?args.target_title.trim():'';
  if(!ids.length||ids.length>50||!ids.every(id=>id&&id.length<=100))throw new Error('page_ids 须为1到50个 read_page 目录中的页ID');
  if(new Set(ids).size!==ids.length)throw new Error('待转移页不能重复');
  if(ids.includes('page-1'))throw new Error('第 1 页是源笔记首页，不能转移；请选择第 2 页起的附加页');
  const known=state.pageList.filter(p=>ids.includes(p.page_id));
  if(known.length!==ids.length)throw new Error('有页面不在当前笔记目录中，请重新 read_page 后再转移');
  if(targetNoteUid&&targetNoteUid===state.noteUid)throw new Error('目标笔记不能是源笔记本身');
  if(!targetNoteUid&&!targetTitle)throw new Error('新建接收笔记需要 target_title');

  let targetNote=null,targetExpectedVersion=null,targetLabel='';
  if(targetNoteUid){
    const r=await apiFetch('/api/notes/get',{method:'POST',body:JSON.stringify({note_uid:targetNoteUid})});
    const d=await r.json().catch(()=>({}));
    if(!r.ok||!d.note)throw new Error(d.error||'目标笔记不存在，请用 read_bookshelf 重新确认。');
    if(d.note.bookshelf_uid!==state.bookshelfUid)throw new Error('目标笔记不在当前书架，不能接收这些页面。');
    targetNote=d.note;targetExpectedVersion=d.note.version;targetLabel='已有笔记《'+d.note.title+'》';
  }else targetLabel='新笔记《'+targetTitle+'》';

  const approvalScope=workspaceScope.capture({revision:true});
  const labels=ids.map(id=>{
    const page=state.pageList.find(x=>x.page_id===id);
    return '第 '+page.position+' 页「'+(page.title||'未命名')+'」';
  }).join('、');
  const ok=await requestBarConfirm('并肩请求把'+labels+'转移到同书架'+targetLabel+'——应用后源笔记移除这些页，正文完整移入目标笔记',{signal:state.generationAbort?.signal});
  if(!ok)return {ok:false,cancelled:true,summary:'用户未应用这次转移（点了撤销或未在时限内确认），源笔记和目标笔记均原样保留。除非用户再次明确要求，否则不要重复请求转移同一批页面。'};
  if(!approvalScope.current()||state.turningPage||state.switchingWorkspace||state.restoringRevision||activeProposal)
    throw new Error('审核期间笔记已变化，请重新读取页面后再操作。');

  const scope=workspaceScope.capture({revision:true});
  const wasCurrent=ids.includes(state.pageId);
  state.turningPage=true;renderPageNav();clearTimeout(dbSaveTimer);
  try{
    await structSave(scope);
    state.pageTransitionLocked=true;$('#pmHost').inert=true;renderPageNav();
    const {note,target,moved}=await request(null,{
      note_uid:state.noteUid,expected_version:state.noteVersion,page_ids:ids,
      ...(targetNoteUid?{target_note_uid:targetNoteUid,target_expected_version:targetExpectedVersion}:{target_title:targetTitle}),
      ...(state.activeTurn?{turn_id:state.activeTurn}:{}),
      ...(state.activeRequest?{request_id:state.activeRequest}:{})
    },'move-to-note');
    if(!scope.current())throw new Error('笔记已变化，转移结果未载入，请重新打开笔记核对。');
    if(wasCurrent&&!await commitWorkspace({...note,skipRevision:true},note.content_html||mdToNoteHTMLSafe(note.content_md)))
      throw new Error('这些页已转移，但编辑器未能载入源笔记剩余页，请重新打开笔记核对。');
    if(!wasCurrent){state.noteVersion=note.version;state.pageList=note.pages;renderPageNav();document.dispatchEvent(new Event('alongside:page'));}
    await refreshRevisionSeq();
    document.dispatchEvent(new Event('alongside:bookshelf-changed'));
    const targetPages=target.pages.map(p=>'第 '+p.position+' 页「'+p.title+'」').join('、');
    return {ok:true,source_note_uid:state.noteUid,target_note_uid:target.note_uid,source_pages:note.pages,target_pages:target.pages,moved,
      summary:'已把 '+moved.length+' 页转移到同书架《'+target.title+'》（note_uid='+target.note_uid+'）：'+targetPages+'。源笔记现在第 '+note.position+' 页；书架目录已更新。如需编辑目标笔记，先 load_note 这个 note_uid，再 read_page/read_workspace。'};
  }finally{state.pageTransitionLocked=false;$('#pmHost').inert=false;state.turningPage=false;renderPageNav();}
}
export async function wholeNoteMarkdown(){  if(state.pageList.length<=1)return noteToMarkdown();
  const scope=workspaceScope.capture({revision:true}),saved=await toolSaveNote(null,true);
  if(!/^已(保存|更新)/.test(saved))throw new Error(saved);
  const data=await request({note_uid:state.noteUid,full:1});if(!scope.current())throw new Error('导出期间笔记已变化，请重试。');return data.markdown;
}
export async function noteMarkdownPages(){
  const scope=workspaceScope.capture({revision:true}),who=bridgeToken();
  if(state.noteId==null&&state.pageList.length<=1)return {title:state.bookTitle||'未命名笔记',documents:[{title:state.bookTitle||'未命名笔记',content_md:noteToMarkdown()}]};
  const saved=await toolSaveNote(null,true);
  if(!/^已(保存|更新)/.test(saved))throw new Error(saved);
  if(!scope.current()||who!==bridgeToken())throw new Error('导出期间笔记已变化，请重试。');
  const data=await request({note_uid:scope.noteUid,full:'pages'});
  if(!scope.current()||who!==bridgeToken())throw new Error('导出期间笔记已变化，请重试。');
  if(!Array.isArray(data.documents)||!data.documents.length)throw new Error('服务版本尚未支持逐页导出，请更新服务后重试。');
  if(data.version!==state.noteVersion)throw new Error('导出期间数据库版本已变化，请重试。');
  return data;
}
export function bindNotePages(){
  let lastSample=null,stableRight=null;
  const position=()=>{
    const paper=$('#pmHost'),area=$('.page'),nav=$('.note-page-nav');if(!paper||!area||!nav)return;
    const p=paper.getBoundingClientRect();
    /* 翻页/重挂窗口的尺寸读数不可信：#pmHost 刚清空时按 max-width 撑满（实测 right 瞬移 ~200px），
       内容落地后缩回。翻页/过渡期只挂起；此外还有一道突变闸：纸面右缘不可能瞬时大跳，
       突变读数按中间态挂起，等下一帧复核，稳定后由 transitionend/ready/动画收尾统一写入。
       挂起期间每帧复核，最多 40 帧（~660ms）后放行当前值，避免极端情况下永远不更新。 */
    /* CSS transition（moving）= 合法平移，照常跟随（纸面过渡期间导航逐帧贴住是既有行为）；
       只拦“无过渡解释的瞬跳”——翻页重挂瞬间内容清空、纸面短暂失去 --paper-shift 或按
       max-width 撑满的中间态读数。突变时挂起等下一帧复核，至多 40 帧（~660ms）后放行。 */
    const jumping=stableRight!==null&&Math.abs(p.right-stableRight)>64&&!moving.size&&!state.turningPage;
    const suspended=(jumping&&++suspendFrames<40)||state.turningPage;
    if(suspended){if(!state.turningPage&&!moving.size){lastSample=true;requestAnimationFrame(()=>{if(lastSample)position();});}return;}
    suspendFrames=0;stableRight=p.right;lastSample=false;
    const a=area.getBoundingClientRect();
    // The rail belongs to the visible paper, not the wider scrolling viewport.
    const left=Math.min(innerWidth-nav.offsetWidth-8,p.right+8);
    nav.style.left=Math.max(0,left)+'px';nav.style.right='auto';
    nav.style.top=(Math.max(p.top,a.top)+Math.min(p.bottom,a.bottom))/2+'px';
  };
  let suspendFrames=0;const settle=()=>{if(lastSample){lastSample=null;position();}};
  /* .page 本身是宿主静态节点（翻页/加载笔记只重建 #pmHost 内部，宿主不变）；
     这里按「节点真的被换过才重挂」的防御式写法保留：平时早退零开销，
     未来若有人把滚动容器换成动态挂载的节点也不会漏盯。 */
  const observer=new ResizeObserver(position);
  const watchArea=()=>{const area=$('.page');if(!area||area===trackedArea)return;if(trackedArea)observer.unobserve(trackedArea);trackedArea=area;observer.observe(area);};
  let trackedArea=null,trackedPaper=null,frame=0;
  const moving=new Set();
  const follow=()=>{frame=0;position();if(moving.size)frame=requestAnimationFrame(follow);};
  const onPaperTransition=e=>{
    if(e.target!==trackedPaper||!['transform','max-width'].includes(e.propertyName))return;
    if(e.type==='transitionrun'){
      moving.add(e.propertyName);
      if(!frame)frame=requestAnimationFrame(follow);
    }else{
      moving.delete(e.propertyName);
      settle();
    }
  };
  const watchPaper=()=>{
    const paper=$('#pmHost');if(!paper||paper===trackedPaper)return;
    if(trackedPaper){observer.unobserve(trackedPaper);for(const type of ['transitionrun','transitionend','transitioncancel'])trackedPaper.removeEventListener(type,onPaperTransition);}
    trackedPaper=paper;moving.clear();
    observer.observe(paper);
    for(const type of ['transitionrun','transitionend','transitioncancel'])paper.addEventListener(type,onPaperTransition);
    position();
  };
  /* 重挂说明：翻页/加载笔记只重建 #pmHost 内部（宿主节点不变），resize observer 拿不到“同节点但内容重建”的信号；
     每次落地（alongside:ready）都必须补一次定位，否则箭头停在重建前的坐标上，
     直到用户下一次滚动才纠正（用户所见：连续翻页时箭头漂进正文区）。 */
  window.addEventListener('alongside:ready',()=>{
    watchPaper();
    /* 重挂瞬间纸面内容为空，relayoutPaper 若在宽态定格（--paper-max 被放大），
       箭头会贴着宽纸停住、内容落地后不再纠正——每次文档重建后必须重算纸面布局。 */
    try{relayoutPaper();}catch(e){}
    settle();
  });
  // --paper-shift changes the visual edge without resizing the editor; a style change must also reposition the rail.
  new MutationObserver(position).observe(document.documentElement,{attributes:true,attributeFilter:['style']});
  watchPaper();watchArea();
  $('.page').addEventListener('scroll',position,{passive:true});window.addEventListener('resize',position);position();
  const click=direction=>async()=>{try{const i=state.pageList.findIndex(p=>p.page_id===state.pageId),target=state.pageList[i+direction];await turnNotePage(target?'open':'create',target?.page_id);}catch(e){showToast(e.message);}};
  $('#notePagePrevious').onclick=click(-1);$('#notePageNext').onclick=click(1);
  $('#pageDeleteBtn').onclick=async()=>{
    const pageId=state.pageId;
    if(pageId==='page-1'){showToast(t('第 1 页是首页与本体，不能删除。'));return;}
    const target=state.pageList.find(p=>p.page_id===pageId);
    const label=target?('第 '+target.position+' 页「'+target.title+'」'):t('当前页');
    try{
      if(!await askConfirm('删除'+label+'？页面将从笔记移除；该页内容保留在来路账本，可在来路里恢复。',t('删除')))return;
      await deleteNotePage({page_id:pageId,origin:'user'});
      showToast('已删除'+label);
    }catch(e){showToast(e.message);}
  };
  $('#pageJumpSelect').onchange=e=>{const id=e.target.value;if(id&&id!==state.pageId)turnNotePage('open',id).catch(err=>showToast(err.message));};
  /* 翻页落地后文档仍在布局（入场动画 180ms + 高度收敛）：动画结束事件再定点一次，
     消除按入场中塌缩高度算出的垂直中心偏差。 */
  document.addEventListener('alongside:page',()=>{renderPageNav();watchArea();position();});
  document.addEventListener('alongside:page-settled',()=>{settle();position();});
  document.addEventListener('alongside:proposals',renderPageNav);
  window.addEventListener('alongside:ready',renderPageNav);document.addEventListener('alongside:locale',renderPageNav);renderPageNav();
}
if(typeof window.__ALONGSIDE_TEST_HOOK__==='function')window.__ALONGSIDE_TEST_HOOK__({get turnNotePage(){return turnNotePage;},get readNotePage(){return readNotePage;},get wholeNoteMarkdown(){return wholeNoteMarkdown;},get reorderNotePages(){return reorderNotePages;},get deleteNotePage(){return deleteNotePage;}});
