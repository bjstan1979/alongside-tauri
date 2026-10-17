// Display-only conversation grouping. Original message nodes and stored history stay intact.
import { bThread, el } from './dom.js';
import { state } from './state.js';
import { t } from './i18n.js';

const storageKey = 'alongside.chat-turn-open.v1';
const preferences = new Map();
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
  if(Array.isArray(saved)) for(const entry of saved.slice(-1000))
    if(Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'boolean') preferences.set(...entry);
} catch { /* Storage unavailable or corrupt: keep working in memory. */ }
const records = new Map();
let scope = '', all = false, sequence = 0, query = '', searchOpen = false;
const searchToggle = document.getElementById('chatSearchToggle');
function clearSearch(){
  query=''; hits=[]; selectedHit=-1; lastNeedle='';
  globalThis.CSS?.highlights?.delete('chat-search');
  globalThis.CSS?.highlights?.delete('chat-search-current');
  for(const turn of groups()){
    turn.hidden=false;
    turn.classList.remove('chat-search-match','chat-search-current');
    turn.querySelector(':scope > .chat-search-snippet')?.remove();
  }
  const input=bThread.parentElement.querySelector('.chat-history-search input');
  if(input) input.value='';
}
function setSearchOpen(open){
  if(scope !== currentScope()) resetChatTurns();
  searchOpen=open;
  searchToggle?.setAttribute('aria-expanded',String(open));
  if(!open) clearSearch();
  refreshChatTurns();
  if(open) bThread.parentElement.querySelector('.chat-history-search input')?.focus();
  else searchToggle?.focus();
}
searchToggle?.addEventListener('click',()=>setSearchOpen(!searchOpen));
let hits = [], selectedHit = -1, lastNeedle = '';
function navigateHit(step){
  if(!hits.length) return;
  selectedHit = (selectedHit + step + hits.length) % hits.length;
  const hit = hits[selectedHit];
  hit.turn.open = true;
  for(const details of hit.element?.closest('.chat-turn-content')?.querySelectorAll('details') || []){
    if(details.contains(hit.element)) details.open = true;
  }
  const clamped = hit.element?.closest?.('.chat-clamped');
  if(clamped) setClampOpen(clamped, true);
  bThread.querySelectorAll('.chat-search-current').forEach(n=>n.classList.remove('chat-search-current'));
  hit.turn.classList.add('chat-search-current');
  (hit.element || hit.turn).scrollIntoView({block:'center'});
  if(globalThis.CSS?.highlights && hit.range) CSS.highlights.set('chat-search-current',new Highlight(hit.range));
  updateSearchCount();
}
function updateSearchCount(){
  const status=bThread.parentElement.querySelector('.chat-search-position');
  if(status) setText(status, hits.length ? (selectedHit + 1)+' / '+hits.length : t('无匹配结果'));
}
function renderedHits(turn, needle){
  const found=[];
  const walker=document.createTreeWalker(turn.querySelector('.chat-turn-content'),NodeFilter.SHOW_TEXT);
  let node;
  while((node=walker.nextNode())){
    if(node.parentElement.closest('button,script,style,.chat-search-snippet')) continue;
    const text=node.data.toLocaleLowerCase();
    for(let start=text.indexOf(needle); start>=0; start=text.indexOf(needle,start+needle.length)){
      const range=document.createRange();range.setStart(node,start);range.setEnd(node,start+needle.length);
      found.push({turn,element:node.parentElement,range});
    }
  }
  return found;
}
function currentScope(){ return JSON.stringify([String(state.noteUid), String(state.session)]); }
function preferenceKey(turn){ return JSON.stringify([String(state.noteUid), String(state.session), turn.dataset.groupKey]); }
function remember(turn){
  const key = preferenceKey(turn);
  preferences.delete(key); preferences.set(key, turn.open);
  while(preferences.size > 1000) preferences.delete(preferences.keys().next().value);
  try { localStorage.setItem(storageKey, JSON.stringify([...preferences])); } catch { /* Memory fallback. */ }
}
function groups(){ return [...bThread.querySelectorAll(':scope > .chat-turn')]; }
const eastEight = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', hourCycle:'h23'
});
function turnTime(node){
  const stamp=node.dataset.sentAt;
  if(stamp && Number.isFinite(Date.parse(stamp))){
    const date=new Date(stamp);
    return {clock:clockFormat.format(date), title:eastEight.format(date) + ' UTC+8', dayKey:dayKeyFormat.format(date)};
  }
  // Legacy records lack an offset: preserve the recorded time rather than invent a conversion.
  const recorded=node.dataset.recordedAt || '';
  if(!recorded) return null;
  return {clock:/\d{2}:\d{2}/.exec(recorded)?.[0] || recorded, title:recorded + ' · ' + t('旧记录时间（时区未知）'), dayKey:recorded.slice(0,10)};
}
function setText(node, text){ if(node.textContent !== text) node.textContent = text; }

/* ---- 对话栏整洁化（docs/chat-tidy.md）----
   摘要行只回答“这一轮问了什么、得到了什么”：用户问题 + 回复首句（含工具动词）。
   时间只在摘要显示时分，完整时间与时区放进 title；状态只标异常。 */
const clockFormat = new Intl.DateTimeFormat('zh-CN', { timeZone:'Asia/Shanghai', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
const dayKeyFormat = new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit' });
function friendlyDate(key){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(key || '')) return t('日期未知');
  const today = dayKeyFormat.format(new Date());
  if(key === today) return t('今天');
  if(key === dayKeyFormat.format(new Date(Date.now() - 86400000))) return t('昨天');
  const [year, month, day] = key.split('-').map(Number);
  const locale = document.documentElement.lang || 'zh-CN';
  const options = key.slice(0, 4) === today.slice(0, 4) ? { month:'long', day:'numeric' } : { year:'numeric', month:'long', day:'numeric' };
  return new Intl.DateTimeFormat(locale, options).format(new Date(Date.UTC(year, month - 1, day, 12)));
}
const TOOL_VERBS = {
  read_workspace:'读了笔记', read_page:'读了笔记', read_note:'读了笔记', read_context:'读了笔记',
  search_notes:'搜了笔记', search_references:'查了资料', read_reference:'查了资料',
  web_search:'查了网页', web_extract:'读了网页',
  edit_workspace:'改了笔记', save_note:'改了笔记', save_current_page:'改了笔记', move_pages_to_note:'移了页面',
  insert_image:'插了图', insert_audio:'插了音频', update_memory:'记下了偏好', update_note_agreement:'更新了约定',
  run_skill_command:'运行了命令', run_command_tool:'运行了命令', read_skill:'看了技能', list_skills:'看了技能',
  list_command_tools:'看了命令工具', read_bookshelf:'看了书架', read_inbox:'看了收件箱', get_current_time:'',
};
// A successful tool call may only stage a proposal or save unchanged content.
// Only explicit collection is labelled as written; tool activity uses neutral verbs.
function firstSentence(text){
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  const stop = flat.slice(0, 72).search(/[。！？!?](?!$)/);
  return stop > 8 ? flat.slice(0, stop + 1) : flat.slice(0, 72);
}
function turnDigest(turn, loaded){
  const historyTools = loaded.filter(r => r.role === 'tool' && r.tool_name);
  const tools = historyTools.length ? historyTools : [...turn.querySelectorAll('[data-tool-name]')].map(n=>({tool_name:n.dataset.toolName,ok:n.dataset.chatOk==='true'}));
  const recorded = !!turn.querySelector('[data-recorded="true"]');
  const verbs = [...new Set(tools.filter(r=>r.ok===true).map(r => r.tool_name in TOOL_VERBS ? TOOL_VERBS[r.tool_name] : '用了工具'))]
    .filter(v => v && !(recorded && v === '改了笔记'));
  const liveLines = turn.querySelectorAll('.tools .t-line').length;
  if(!tools.length && liveLines) verbs.push(t('做了') + ' ' + liveLines + ' ' + t('项操作'));
  const reply = [...turn.querySelectorAll('.b-msg.ai:not(.tools):not(.withdrawn-message)')]
    .map(m => (m.dataset.messageBody || m.querySelector('.chat-markdown')?.textContent || '').trim()).find(Boolean) || '';
  return { recorded, verbs: verbs.slice(0, 2).map(v => t(v)), reply: firstSentence(reply) };
}
function renderPreview(turn, digest){
  const preview = turn.querySelector('.chat-turn-preview');
  if(!preview) return;
  const signature = JSON.stringify(digest);
  if(preview.dataset.signature === signature) return;
  preview.dataset.signature = signature;
  const parts = [];
  if(digest.recorded) parts.push(el('span', 'chat-turn-recorded-tag', t('已写进笔记')));
  const rest = [digest.verbs.join('、'), digest.reply].filter(Boolean).join(digest.verbs.length && digest.reply ? '，' : '');
  if(rest) parts.push(document.createTextNode(rest));
  preview.replaceChildren(...parts);
  turn.classList.toggle('chat-turn-recorded', digest.recorded);
}
/* 长回复按高度收起：非当前轮里超过 8 行的回复只露出前 4 行。只在轮次展开、
   已完成布局时测量一次（data-clamp-checked），流式输出发生在当前轮，不受影响。 */
const CLAMP_LINES = 8, PREVIEW_LINES = 4;
function setClampOpen(message, open){
  message.classList.toggle('chat-clamp-open', open);
  const button=message.querySelector('.chat-clamp-toggle');
  if(button){setText(button,open?t('收起'):t('展开全文'));button.setAttribute('aria-expanded',String(open));}
}
function clampLongReplies(turn, protectedTurn){
  if(!turn.open || protectedTurn) return;
  for(const message of turn.querySelectorAll('.chat-turn-content .b-msg.ai:not(.tools):not(.withdrawn-message)')){
    const body = message.querySelector('.chat-markdown');
    if(!body?.offsetHeight) continue;
    const width=String(Math.round(body.getBoundingClientRect().width));
    if(message.dataset.clampChecked===width){
      setClampOpen(message,message.classList.contains('chat-clamp-open'));
      continue;
    }
    message.dataset.clampChecked = width;
    const lineHeight = parseFloat(getComputedStyle(body).lineHeight) || 24;
    if(body.scrollHeight <= lineHeight * CLAMP_LINES){
      message.classList.remove('chat-clamped');
      body.classList.remove('chat-clamp-body');
      message.querySelector('.chat-clamp-toggle')?.remove();
      continue;
    }
    if(message.classList.contains('chat-clamped')){
      setClampOpen(message,message.classList.contains('chat-clamp-open'));
      continue;
    }
    message.classList.add('chat-clamped');
    body.classList.add('chat-clamp-body');
    body.style.setProperty('--chat-clamp-height', Math.round(lineHeight * PREVIEW_LINES) + 'px');
    const toggle = el('button', 'chat-clamp-toggle', t('展开全文'));
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.addEventListener('click', () => {
      setClampOpen(message,!message.classList.contains('chat-clamp-open'));
    });
    body.after(toggle);
  }
}
export function resetChatTurns(){
  scope=currentScope(); all=false; searchOpen=false; records.clear(); clearSearch();
  searchToggle?.setAttribute('aria-expanded','false');
  bThread.parentElement.querySelector('.chat-history-search')?.remove();
}
// Index the full loaded record, including tool/quote/reasoning text not visible in a bubble.
// No fetch, persistence or context changes; withdrawn records deliberately stay excluded.
export function registerChatHistoryRecords(messages){
  if(scope !== currentScope()) resetChatTurns();
  records.clear();
  for(const message of messages){
    if(message.withdrawn || !message.turn_id) continue;
    const list = records.get(String(message.turn_id)) || [];
    let meta={}; try { meta=JSON.parse(message.meta || '{}') || {}; } catch {}
    list.push({text:[message.text,message.quote,meta.reasoning,message.tool_calls_json].filter(Boolean).join('\n'), meta, status:message.status, role:message.role,
      tool_name:message.tool_name||'', ok:!(meta.ok===false || message.status==='failed' || message.status==='error')});
    records.set(String(message.turn_id), list);
  }
  refreshChatTurns();
}
function resultLabel(turn, loaded){
  const rows=[...turn.querySelectorAll('[data-chat-kind], [data-chat-ok]')];
  if(rows.some(row=>row.dataset.chatOk==='false') || loaded.some(r=>r.meta.ok===false || r.status==='failed' || r.status==='error') || turn.querySelector('.tools .err')) return t('操作失败');
  if(rows.some(row=>row.dataset.chatKind==='stopped') || loaded.some(r=>r.meta.kind==='stopped' || r.status==='aborted')) return t('已停止');
  if(turn.querySelector('.b-typing, .b-status, .tools:not(.done)')) return t('进行中');
  if(turn.querySelector('.tools .ok') || loaded.some(r=>r.role==='tool' && (r.meta.ok===true || r.status==='completed'))) return t('操作完成');
  if(rows.some(row=>['response','response_after_tool','proactive_observation'].includes(row.dataset.chatKind)) || loaded.some(r=>['response','response_after_tool','proactive_observation'].includes(r.meta.kind))) return t('已回复');
  return '';
}
export function refreshChatTurns(){
  if(scope !== currentScope()) resetChatTurns();
  const turns = groups();
  let search=bThread.parentElement.querySelector(':scope > .chat-history-search');
  if(search) search.hidden=!searchOpen;
  if(!turns.length && !searchOpen) return;
  if(!search && searchOpen){
    search=el('div','chat-history-search');
    const input=el('input'); input.type='search'; input.value=query;
    input.addEventListener('input',()=>{query=input.value; refreshChatTurns(); if(hits.length) navigateHit(0);});
    search.hidden=!searchOpen;
    search.addEventListener('keydown',event=>{
      if(event.key==='Escape'){
        event.preventDefault(); event.stopPropagation(); setSearchOpen(false);
      }
    });
    input.addEventListener('keydown',event=>{
      if(event.key==='Enter'){
        event.preventDefault();
        navigateHit(event.shiftKey ? -1 : 1);
      }
    });
    const info=el('div','chat-search-results'); info.setAttribute('role','status'); info.setAttribute('aria-live','polite');
    const navigation=el('div','chat-search-navigation');
    const previous=el('button','chat-search-previous','↑'); previous.type='button';
    const next=el('button','chat-search-next','↓'); next.type='button';
    const position=el('span','chat-search-position'); position.setAttribute('role','status');
    previous.onclick=()=>navigateHit(-1); next.onclick=()=>navigateHit(1);
    navigation.append(previous,position,next);
    search.append(input,navigation,info);
    const header=bThread.parentElement.querySelector('.b-head');
    if(header) header.after(search); else bThread.before(search);
  }
  const input=search?.querySelector('input');
  if(input){input.placeholder=t('搜索已加载的对话'); input.setAttribute('aria-label',t('搜索已加载的对话'));}
  const needle=searchOpen ? query.trim().toLocaleLowerCase() : ''; let matches=0, previousDate='';
  const previousHit=hits[selectedHit];
  const changed=needle!==lastNeedle;
  if(changed){ selectedHit=-1; lastNeedle=needle; globalThis.CSS?.highlights?.delete('chat-search-current'); }
  hits=[];
  const navigation=search?.querySelector('.chat-search-navigation');
  if(navigation) navigation.hidden=!needle;
  const prev=search?.querySelector('.chat-search-previous'), next=search?.querySelector('.chat-search-next');
  if(prev){prev.title=t('上一个匹配'); prev.setAttribute('aria-label',prev.title);}
  if(next){next.title=t('下一个匹配'); next.setAttribute('aria-label',next.title);}
  turns.forEach((turn, index) => {
    const loaded=records.get(turn.dataset.groupKey) || [];
    const content=turn.querySelector('.chat-turn-content');
    /* searchable（含全对话 textContent 物化）只在有搜索词时才需要；
       无搜索的常规流式帧曾逐轮构建它，是刷新成本的大头。 */
    let searchable='';
    if(needle){
      const original=[...content.querySelectorAll('[data-message-body]')].map(n=>n.dataset.messageBody);
      const extra=[...content.querySelectorAll('[data-chat-search-text]')].map(n=>n.dataset.chatSearchText);
      searchable=[...original,...extra,...loaded.map(r=>r.text),content.textContent].join('\n');
    }
    const match=!!needle && searchable.toLocaleLowerCase().includes(needle);
    let snippet=turn.querySelector(':scope > .chat-search-snippet');
    const visibleHits=needle ? renderedHits(turn,needle) : [];
    hits.push(...visibleHits);
    if(match && !visibleHits.length){
      if(!snippet){snippet=el('div','chat-search-snippet');turn.append(snippet);}
      const at=searchable.toLocaleLowerCase().indexOf(needle);
      snippet.replaceChildren(document.createTextNode(t('记录中的匹配')+'：…'+searchable.slice(Math.max(0,at-30),at)));
      const mark=el('mark','',searchable.slice(at,at+needle.length));snippet.append(mark,document.createTextNode(searchable.slice(at+needle.length,at+needle.length+60)+'…'));
      hits.push({turn,element:snippet});
    }else snippet?.remove();
    if(!needle) turn.classList.remove('chat-search-current');
    if(match) matches++;
    turn.classList.toggle('chat-search-match',match);
    turn.hidden=!!needle && !match;
    const protectedTurn = index === turns.length - 1 || !!turn.querySelector('[data-attention="true"], .b-typing, .b-status, .tools:not(.done), .tools .err');
    const key=preferenceKey(turn);
    turn.open = protectedTurn || match || all || (preferences.has(key) ? preferences.get(key) : index >= turns.length - 3);
    const detail=turn.querySelector('.chat-turn-meta');
    const pageNode=content.querySelector('[data-chat-page]');
    const page=pageNode?.dataset.chatPage || loaded.find(r=>r.meta.page_id)?.meta.page_id;
    const pageNumber=pageNode?.dataset.chatPageNumber || loaded.find(r=>r.meta.page_number)?.meta.page_number || (page ? state.pageList.findIndex(p=>p.page_id===page)+1 : 0);
    /* 只标异常：已回复/操作完成是常态，不再逐轮标注；页码只在笔记有多页时才有意义。 */
    const pageLabel=page && state.pageList.length>1 ? (Number(pageNumber)>0 ? t('对话页')+' '+pageNumber : t('对话页')+' '+page) : '';
    const result=resultLabel(turn,loaded);
    const exception=[t('操作失败'),t('已停止'),t('进行中')].includes(result) ? result : '';
    setText(detail,[pageLabel,exception].filter(Boolean).join(' · '));
    detail.dataset.state=exception===t('操作失败') ? 'fail' : exception===t('进行中') ? 'busy' : exception ? 'stop' : '';
    detail.hidden=!detail.textContent;
    if(!turn.open) renderPreview(turn, turnDigest(turn, loaded));
    clampLongReplies(turn, protectedTurn);
    const date=friendlyDate(turn.dataset.dayKey);
    let dateNode=turn.previousElementSibling;
    if(date!==previousDate){
      if(!dateNode?.matches('.chat-date-label')){dateNode=el('div','chat-date-label');turn.before(dateNode);}
      setText(dateNode,date);
      dateNode.title=turn.dataset.dayKey ? turn.dataset.dayKey+' UTC+8' : '';
    }else if(dateNode?.matches('.chat-date-label')) dateNode.remove();
    previousDate=date;
  });
  if(search) setText(search.querySelector('.chat-search-results'),t('仅搜索已加载历史')+' · '+ (needle ? t('匹配轮次')+' '+matches+' / '+turns.length : t('已加载轮次')+' '+turns.length));
  if(needle && globalThis.CSS?.highlights) CSS.highlights.set('chat-search',new Highlight(...hits.filter(h=>h.range).map(h=>h.range)));
  else globalThis.CSS?.highlights?.delete('chat-search');
  if(hits.length){
    const retained=!changed && previousHit ? hits.findIndex(h=>h.turn===previousHit.turn && h.element===previousHit.element && h.range?.startOffset===previousHit.range?.startOffset) : -1;
    selectedHit=retained>=0 ? retained : Math.min(Math.max(0,selectedHit),hits.length-1);
  }else selectedHit=-1;
  if(prev) prev.disabled=!hits.length;
  if(next) next.disabled=!hits.length;
  updateSearchCount();
  let nav = bThread.querySelector(':scope > .chat-history-control');
  if(turns.length < 4){ nav?.remove(); return; }
  if(!nav){
    nav = el('button', 'chat-history-control'); nav.type = 'button';
    nav.onclick = () => { all = !all; refreshChatTurns(); };
    bThread.prepend(nav);
  }
  setText(nav,all ? t('只看最近三轮') : t('展开全部') + ' ' + turns.length + ' ' + t('轮'));
  nav.setAttribute('aria-expanded',String(all));
}
export function appendChatNode(node){
  const nextScope = currentScope();
  if(scope !== nextScope) resetChatTurns();
  const turns = groups();
  let turn = turns.at(-1);
  const id = node.dataset.turnId;
  const user = node.matches('.user-row');
  if(!turn || (id && turn.dataset.groupKey !== id) || (user && turn.querySelector('.user-row'))){
    turn = el('details', 'chat-turn');
    turn.dataset.groupKey = id || 'local-' + (++sequence);
    const summary = el('summary', 'chat-turn-title');
    const main = el('span','chat-turn-main');
    main.append(el('span','chat-turn-label',t('对话记录')),el('span','chat-turn-preview'));
    summary.append(main,el('time','chat-turn-time'),el('span','chat-turn-meta'));
    turn.append(summary, el('div', 'chat-turn-content'));
    bThread.append(turn);
    summary.addEventListener('click', event => {
      event.preventDefault();
      turn.open = !turn.open;
      remember(turn);
      // Current, error and search-match turns must remain exposed.
      refreshChatTurns();
    });
  }
  turn.querySelector('.chat-turn-content').append(node);
  if(user || (!turn.querySelector('.user-row') && !turn.dataset.hasLabel)){
    const text = node.querySelector('.chat-markdown')?.textContent || node.querySelector('.b-msg')?.textContent || '';
    if(text.trim()) {setText(turn.querySelector('.chat-turn-label'),text.trim().replace(/\s+/g, ' ').slice(0, 56));turn.dataset.hasLabel='true';}
  }
  if(user || !turn.dataset.dayKey){
    const stamp=turnTime(node);
    if(stamp){
      const time=turn.querySelector('.chat-turn-time'); setText(time,stamp.clock); time.title=stamp.title;
      if(node.dataset.sentAt) time.dateTime=node.dataset.sentAt;
      turn.dataset.dayKey=stamp.dayKey;
    }
  }
  scheduleChatTurnsRefresh();
}
export function compactToolRecord(box){
  if(box.querySelector('.err') || box.querySelector('.tool-record')) return;
  const details = el('details', 'tool-record');
  const summary = el('summary', '', t('操作记录') + ' · ' + box.querySelectorAll('.t-line').length);
  details.append(summary);
  /* 语音播放行不折叠：命令产出的音频要直接可播（工具日志收进操作记录，
     播放控件留在活动盒可见区），否则用户得展开「操作记录」才能点播放。 */
  const keep=[];
  for(const child of [...box.children]){
    if(child.classList?.contains('voice-list')) keep.push(child);
    else details.append(child);
  }
  box.append(details, ...keep);
}

// Refresh factual badges and active searches after streaming/tool updates, without
// rewriting bodies or forcing scrolling. Ignore our own summary/control mutations.
/* microtask 合并：同一同步批次内的多次变更只刷一次（历史加载 O(N²)→O(N)）。
   刷新节拍与基线一致——refreshChatTurns 会切换轮次折叠（改变内容高度），
   任何延迟/节流都会与 followChat 的滚动几何竞态（回归实测：400ms 节流使
   「回到底部恢复跟随」「停止后恢复图标」等时序断言轮番失败）。
   流式每帧成本由 refresh 内部的 searchable 门控压缩（无搜索词不再物化
   全对话文本），不靠改刷新时机。 */
let refreshPending=false;
export function scheduleChatTurnsRefresh(){
  if(refreshPending)return;
  refreshPending=true;
  queueMicrotask(()=>{refreshPending=false;refreshChatTurns();});
}
new MutationObserver(changes=>{
  if(!changes.some(change=>change.target.closest?.('.chat-turn-content'))) return;
  scheduleChatTurnsRefresh();
}).observe(bThread,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','data-message-body','data-chat-kind','data-chat-ok','data-attention','data-recorded','data-tool-name']});
let measuredWidth=0;
new ResizeObserver(entries=>{
  const width=Math.round(entries[0].contentRect.width);
  if(width===measuredWidth)return;
  measuredWidth=width;scheduleChatTurnsRefresh();
}).observe(bThread);
document.addEventListener('alongside:locale',refreshChatTurns);
