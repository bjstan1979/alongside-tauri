import { paragraphReasons } from './revision-reasons.js';
import { classifyRevisionMilestone, buildRevisionScrubber, loadEvolutionList } from './history-evolution.js';
import timeContext from '../../alongside-history.js';
// history: host-page module. See docs/host-modules.md for ownership and startup.
import { apiFetch, bridgeToken } from './bridge.js';
import { getBN } from './editor-adapter.js';
import { paragraphChange, compareParagraph, canDiscussParagraph } from './paragraph-history.js';
import { $, bThread, el, firstChars, showToast } from './dom.js';
import { t } from './i18n.js';
import { activeProposal } from './proposals.js';
import { flushPendingUserRevision, revisionChain } from './revisions.js';
import { currentParagraphId, hideRef } from './selection.js';
import { state, workspaceScope } from './state.js';
import { commitWorkspace, dbSaveTimer, noteDocument, toolSaveNote, workspaceHTML } from './workspace.js';
import {turnNotePage} from './note-pages.js';
import {recallCompanion} from './companion-memory.js';
const pageLabel=r=>{const pid=r.page_id||'page-1',p=state.pageList.find(x=>x.page_id===pid);return p?'第 '+p.position+' 页':pid==='page-1'?t('第 1 页'):t('已删除的页');};

/* ---------- 来路：只读修订时间线，所有异步响应绑定打开时的笔记与请求 ---------- */
const revisionDialog = $("#revisionDialog");

let revisionRequest = 0, revisionSelection = 0;

let revisionView="version", revisionReturn=null, resumeAfterClose=null, historySelection=null;

const revisionActor = r => r.origin === "agent" ? t("并肩 AI") : r.origin === "user" ? t("你") : t("系统");

const revisionSummary = r => r.source_message_id ? t('收录了并肩的回复') : r.restored_from ? t('恢复了之前的版本') : r.summary === '手动编辑' ? t('修改了正文') : r.summary || t('更新了笔记');

function revisionState(target, message){ target.replaceChildren(el("p", "revision-state", message)); }

function revisionButton(label,callback,cls=""){
  const b=el("button","revision-action " + cls,label);b.type="button";b.addEventListener("click",callback);return b;
}

function revisionPreview(md){
  // 只使用既有转义后的Markdown解析结果；不挂编辑器，不执行图表，也不自动请求历史图片。
  const template=document.createElement("template");template.innerHTML=mdToNoteHTMLSafe(String(md || ""));
  template.content.querySelectorAll("p.h,p.h2,p.h3,p.h4,p.h5,p.h6").forEach(n=>{
    const level=n.className==="h"?1:Number(n.className.slice(1));
    const heading=document.createElement("h"+level);heading.append(...n.childNodes);n.replaceWith(heading);
  });
  template.content.querySelectorAll("button").forEach(n=>n.remove());
  template.content.querySelectorAll("[contenteditable]").forEach(n=>n.removeAttribute("contenteditable"));
  template.content.querySelectorAll("input").forEach(n=>n.disabled=true);
  template.content.querySelectorAll("img").forEach(n=>{
    const link=el("a","",n.alt || t("查看历史图片"));link.href=n.getAttribute("src");link.target="_blank";link.rel="noopener noreferrer";n.replaceWith(link);
  });
  const article=el("article","revision-preview");article.append(template.content);return article;
}

function renderHistoryMessage(m,sourceId){
  if(m.role==='assistant')m={...m,text:timeContext.cleanAssistantTimeMetadata(m.text)};
  const box=el("div","revision-message" + (m.id===sourceId?" is-source":""));
  box.dataset.messageId=m.id;
  box.append(el("b","",(m.role==="user"?"你":"并肩") + (m.id===sourceId?" · 收录来源":"") + " · " + (m.created_at || "")));
  if(m.quote) box.append(el("blockquote","",m.quote));
  const body=el("p","",m.text.length>1200?m.text.slice(0,1200)+"…":m.text);box.append(body);
  if(m.text.length>1200){
    let expanded=false;
    const toggle=revisionButton(t("展开完整消息"),()=>{expanded=!expanded;body.textContent=expanded?m.text:m.text.slice(0,1200)+"…";toggle.textContent=expanded?t("收起消息"):t("展开完整消息");});box.append(toggle);
  }
  return box;
}

async function loadRevisionConversation(r,aside,current,onAvailable){
  revisionState(aside,t("正在读取关联对话…"));
  const base="/api/note-revisions/conversation?id="+r.id+"&note_uid="+encodeURIComponent(r.note_uid);
  const get=async(direction="turn",cursor=0)=>{
    const res=await apiFetch(base+"&direction="+direction+"&cursor="+cursor);
    if(!res.ok)throw new Error("HTTP "+res.status);return res.json();
  };
  try{
    const data=await get();if(!current())return;
    aside.replaceChildren();
    if(!data.messages?.length){ onAvailable(false);return; }
    const cueMsg=data.messages.find(m=>m.id===data.source_message_id)||data.messages.find(m=>m.role==='user')||data.messages[0];
    const cueText=cueMsg?firstChars(cueMsg.role==='assistant'?timeContext.cleanAssistantTimeMetadata(cueMsg.text):cueMsg.text,72):'';
    onAvailable(true,data.kind,cueMsg?{role:cueMsg.role,text:cueText}:null);
    aside.append(el("h3","",data.kind==="linked"?t("当时的对话"):t("附近的讨论")));
    if(data.kind!=="linked")aside.append(el("p","revision-meta",t("按记录时间查找，不代表这次修改由对话引发。")));
    const thread=el("div","");aside.append(thread);
    data.messages.forEach(m=>thread.append(renderHistoryMessage(m,data.source_message_id)));
    const addMore=(target,direction,cursor)=>{
      const more=revisionButton(direction==="before"?t("更早的讨论"):t("继续查看"),async()=>{
        more.disabled=true;
        try{
          const page=await get(direction,cursor);if(!current())return;
          const fragment=document.createDocumentFragment();page.messages.forEach(m=>fragment.append(renderHistoryMessage(m,data.source_message_id)));
          if(direction==="before")target.prepend(fragment);else target.append(fragment);
          more.remove();if(page.more)addMore(target,direction,page.next_cursor);
        }catch(e){if(current()){more.disabled=false;more.textContent=t("读取失败，重试");}}
      });
      target.append(more);
    };
    if(data.more)addMore(thread,data.kind==="linked"?"turn":"before",data.next_cursor);
    let surrounding=null, expanded=false;
    const toggleSurrounding=()=>{
      expanded=!expanded;
      surrounding.forEach(section=>section.hidden=!expanded);
      around.textContent=expanded?t("收起前后讨论"):t("查看前后讨论");
      around.setAttribute("aria-expanded",String(expanded));
    };
    const around=revisionButton(t("查看前后讨论"),async()=>{
      if(surrounding){toggleSurrounding();return;}
      around.disabled=true;
      try{
        const [before,after]=await Promise.all([get("before",data.before_cursor),get("after",data.after_cursor)]);
        if(!current())return;
        const previous=el("div",""),next=el("div","");
        previous.append(el("h4","",t("之前")));next.append(el("h4","",t("之后")));
        before.messages.forEach(m=>previous.append(renderHistoryMessage(m,data.source_message_id)));
        after.messages.forEach(m=>next.append(renderHistoryMessage(m,data.source_message_id)));
        if(!before.messages.length)previous.append(el("p","revision-meta",t("没有更早的讨论。")));
        if(!after.messages.length)next.append(el("p","revision-meta",t("没有后续讨论。")));
        if(before.more)addMore(previous,"before",before.next_cursor);
        if(after.more)addMore(next,"after",after.next_cursor);
        thread.before(previous);thread.after(next);
        surrounding=[previous,next];toggleSurrounding();around.disabled=false;
      }catch(e){if(current()){around.disabled=false;around.textContent=t("读取失败，重试");}}
    });around.setAttribute("aria-expanded","false");aside.append(around);
  }catch(e){
    if(!current())return;onAvailable(true);revisionState(aside,t("对话暂时无法读取。"));
    aside.append(revisionButton(t("重试"),()=>loadRevisionConversation(r,aside,current,onAvailable)));
  }
}

function confirmRevisionRestore(r,detail,current){
  detail.querySelector(".revision-restore-confirm")?.remove();
  const panel=el("dialog","revision-restore-confirm");panel.setAttribute("aria-labelledby","restoreConfirmHeading");
  const heading=el("h3","",t("确认恢复版本？"));heading.id="restoreConfirmHeading";panel.append(heading);
  const status=el("p","","将恢复"+pageLabel(r)+"的第 "+r.seq+" 版。只替换这一页，其他页不变；恢复前的内容会保留在来路中。" + (r.content_json ? t("排版和组件结构一并恢复。") : t("这是旧版 Markdown 快照，复杂组件的布局可能不同。")));panel.append(status);
  let busy=false;
  const dismiss=()=>{panel.close();panel.remove();};
  panel.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  panel.addEventListener('close',()=>panel.remove());
  const cancel=revisionButton(t("取消"),dismiss);
  const confirm=revisionButton(t("确认恢复"),async()=>{
    if(!current() || state.generating || state.toolExecuting || state.systemReplacing || state.switchingWorkspace || activeProposal){status.textContent=t("请先结束当前生成或处理修改提案，再恢复版本。");return;}
    const scope=workspaceScope.capture({revision:true}), uid=scope.noteUid, snapshot=workspaceHTML();
    const valid=()=>current() && scope.current() && snapshot===workspaceHTML();
    busy=true;confirm.disabled=true;cancel.disabled=true;status.textContent=t("正在保存当前内容…");
    let locked=false;
    try{
      clearTimeout(dbSaveTimer);await flushPendingUserRevision();await revisionChain;
      const saved=await toolSaveNote(null,true);
      if(!/^已(保存|更新)/.test(saved))throw new Error(saved);
      if(!valid())throw new Error("笔记或所选版本已变化，本次未恢复。");
      // 提前验证可生成安全HTML；真正替换只发生在服务端CAS事务成功后。
      const html=mdToNoteHTMLSafe(r.content_md);
      noteDocument(r);
      state.restoringRevision=true;locked=true;
      detail.closest("dialog").querySelectorAll("button").forEach(b=>b.disabled=true);
      status.textContent=t("正在恢复…");
      const res=await apiFetch("/api/note-revisions/restore",{method:"POST",body:JSON.stringify({id:r.id,note_uid:uid,expected_version:state.noteVersion})});
      const result=await res.json();if(!res.ok)throw new Error(result.error || "恢复失败");
      if(!valid())throw new Error("原笔记的版本已恢复，但当前工作区已变化，请重新打开原笔记查看。");
      if((!result.unchanged||state.pageId!==result.note.page_id) && !await commitWorkspace({...result.note,skipRevision:true},html))throw new Error("版本已保存，编辑器未能载入，请重新打开这篇笔记。");
      hideRef();dismiss();revisionDialog.close();showToast(result.unchanged?t("当前已经是这个版本。"):result.recreated?"已恢复至第 "+r.seq+" 版，被删除的页已重建。":"已恢复至第 "+r.seq+" 版，恢复前的内容仍在来路中。");
    }catch(e){if(current())status.textContent=(e.message || "恢复结果未确认")+"。如连接中断，请重新打开笔记核对，勿重复覆盖。";}
    finally{
      if(locked){state.restoringRevision=false;revisionDialog.querySelectorAll("button").forEach(b=>b.disabled=false);}
      busy=false;confirm.disabled=false;cancel.disabled=false;
      if(!revisionDialog.open)focusHistoryEntry();
    }
  });panel.append(cancel,confirm);detail.append(panel);panel.showModal();cancel.focus();
}

/* 来路入口在双栏工作区里收进了「笔记与写作」菜单：菜单收起时按钮不可聚焦，
   焦点回落到菜单摘要上，别丢到 body。 */
function focusHistoryEntry(){
  const apply=()=>{
    const btn=$("#historyBtn");
    if(btn)btn.focus({preventScroll:true});
    if(document.activeElement===btn)return;
    $("#documentActionsSummary")?.focus({preventScroll:true});
  };
  /* 模态 dialog 的 close 事件触发时页面仍可能处于 inert，聚焦会静默失败：下一帧再试一次。 */
  apply();
  requestAnimationFrame(apply);
}

function renderRevisionDiff(target, before, after){
  const baseline = before == null;
  const result = baseline ? {parts:[{type:"equal",text:String(after || "")}]} : diffRevisionText(before,after);
  const changed = result.parts.some(p => p.type !== "equal");
  if(baseline) target.append(el("p", "revision-meta", t("这是首个留存版本，没有更早的版本可比较。")));
  else if(!changed) target.append(el("p", "revision-meta", t("本次记录与上一版文字相同，没有新增或删除的文字。")));
  if(result.coarse) target.append(el("p", "revision-meta", t("这次改动较大，部分内容按整段标记；文字均完整保留。")));
  const view = el("div", "revision-diff");
  view.setAttribute("aria-label", t("完整版本的文字差异"));
  const textPart = (type, text) => {
    const node = el(type === "insert" ? "ins" : type === "delete" ? "del" : "span", "", text);
    node.dataset.diffKind = type;
    if(type !== "equal") node.title = type === "insert" ? t("新增的文字") : t("删去的文字");
    return node;
  };
  for(const part of result.parts){
    // Keep context on either side of an edit; the middle stays available without filling the panel.
    const chars = part.type === "equal" && changed && part.text.length > 600 ? Array.from(part.text) : null;
    if(chars && chars.length > 600){
      view.append(textPart("equal",chars.slice(0,120).join("")));
      const fold = el("details", "revision-unchanged");
      fold.append(el("summary", "", t("中间未改动的内容 · 展开查看")));
      const body = textPart("equal",chars.slice(120,-120).join(""));
      body.className = "revision-unchanged-text";
      fold.append(body);view.append(fold,textPart("equal",chars.slice(-120).join("")));
    }else view.append(textPart(part.type,part.text));
  }
  target.append(view);
}

// Keep the full text of each version readable. Colour highlights the edit
// inside the two originals, without mixing deleted words into the later one.
function renderParagraph(target,comparison,onResume,mountReason){
  const {before,selected,now}=comparison;
  const changed=before.status==='present' && selected.status==='present' && before.text!==selected.text;
  const parts=changed?diffRevisionText(before.text,selected.text).parts:null;
  const group=el('section','paragraph-comparison');
  group.setAttribute('aria-label',t('这段的变化'));
  const add=(label,item,side)=>{
    const box=el('div','paragraph-stage');
    box.append(el('h4','',label+(item.seq?' · #'+item.seq:'')));
    if(item.status==='present'){
      const paragraph=el('p','paragraph-text');
      if(!item.text)paragraph.append(el('span','revision-meta',t('空段落')));
      else if(parts && side){
        for(const part of parts){
          if(part.type==='equal')paragraph.append(document.createTextNode(part.text));
          else if(part.type===side)paragraph.append(el(side==='delete'?'del':'ins','',part.text));
        }
      }else paragraph.textContent=item.text;
      box.append(paragraph);
    }else box.append(el('p','revision-meta',item.status==='absent'?t('这一版里没有这段文字。'):t('无法准确定位这段文字，请查看当时正文。')));
    group.append(box);
  };
  if(before.status!=='first')add(t('修改前'),before,'delete');
  else group.append(el('p','revision-meta',t('这是首个留存版本，没有更早的版本可比较。')));
  const same=selected.status==='present' && now.status==='present' && selected.text===now.text;
  if(before.status==='present' && selected.status==='present' && before.text===selected.text){
    group.append(el('p','revision-meta',t('这次修改前后，段落文字相同。')+' #'+selected.seq));
  }else add(t('所选版本'),selected,'insert');
  if(same)group.append(el('p','revision-meta',t('现在的文字与所选版本相同。')));
  else if(now.status==='present' && before.status==='present' && now.text===before.text)
    group.append(el('p','revision-meta',t('现在的文字与修改前相同。')));
  else add(t('现在'),now);
  mountReason(group);
  if(canDiscussParagraph(comparison))group.append(revisionButton(t('从这段接着想'),onResume,'paragraph-resume'));
  target.append(group);
}

async function loadParagraphList({list,detail,source,current,showRevision,target,reasons}){
  const {uid,pageId,blockId}=source;
  const labels={'增':t('新增了这段'),'改':t('修改了这段'),'删':t('删除了这段')};
  const params=new URLSearchParams({note_uid:uid,page_id:pageId,block_id:blockId});
  const response=await apiFetch('/api/note-revisions?'+params);
  if(!response.ok)throw new Error(String(response.status));
  const data=await response.json();
  if(!current())return;
  list.replaceChildren(el('p','revision-list-heading',t('这段的来路 · 从新到旧')));
  list.append(revisionButton(t('← 查看整篇来路'),()=>openRevisionHistory(),'revision-row'));
  let lastDay='', match=null;
  for(const rev of data.revisions){
    const change=paragraphChange(rev,source);
    if(!change)continue;
    const day=(rev.created_at||'').split(' ')[0];
    if(day && day!==lastDay){ list.append(el('p','revision-day',day));lastDay=day; }
    const row=revisionButton('',()=>showRevision(rev,row),'revision-row');
    row.append(el('strong','',labels[change.action]+' · #'+rev.seq));
    if(change.excerpt)row.append(el('span','paragraph-excerpt',firstChars(change.excerpt,48)));
    row.append(el('small','',[revisionActor(rev),pageLabel(rev),(rev.created_at||'').split(' ')[1]||t('时间未记录')].join(' · ')));
    reasons.register(rev.id,row);
    row.title=change.excerpt||revisionSummary(rev);
    list.append(row);
    if(!match && (!target || (target.id===rev.id && target.seq===rev.seq)))match={rev,row};
  }
  if(match){
    showRevision(match.rev,match.row);
    if(target)match.row.scrollIntoView({block:'nearest'});
  }else{
    const message=target?t('找不到这次修改。'):t('没有找到能准确对应这段的修改记录。');
    list.append(el('p','revision-state',message));
    revisionState(detail,message);
  }
}

async function openRevisionHistory(blockId=null, target=null){
  if(state.restoringRevision) return;
  historySelection={blockId,target};
  showHistorySection(false);
  const request = ++revisionRequest, uid = state.noteUid;
  const scope = workspaceScope.capture(), who=bridgeToken();
  const cursorBlockId=currentParagraphId();
  const paragraph=blockId?{uid,pageId:scope.pageId,blockId}:null;
  ++revisionSelection;
  const list = $("#revisionList"), detail = $("#revisionDetail");
  $("#revisionNote").textContent = $("#noteName").textContent;
  revisionView=paragraph?"paragraph":"version";
  if(!revisionDialog.open){
    revisionReturn={page:$(".page").scrollTop,chat:bThread.scrollTop};
    revisionDialog.showModal();
  }
  delete revisionDialog.dataset.selected;
  detail.classList.remove("has-conversation");detail.dataset.view="version";
  revisionState(list, t("正在读取修改记录…"));
  revisionState(detail, t("选择一次修改，看看内容和想法如何演变。"));
  const current = () => revisionDialog.open && request === revisionRequest && scope.current() && who===bridgeToken();
  if(!uid){ revisionState(list, t("还没有修改记录。写下内容并保存后，就可以在这里回看。")); revisionState(detail,t("从第一段文字开始，记录这篇笔记的变化。")); return; }
  try{
    flushPendingUserRevision();
    await revisionChain;
    if(!current())return;
    let listFilter = 'all', activeRevId = null;
    const loadedRows = [], rowById = new Map();
    const reasons=paragraph && paragraphReasons(paragraph,current);
    if(paragraph){
      await loadParagraphList({list,detail,source:paragraph,current,showRevision,target,reasons});
      return;
    }
    let beforeSeq = target ? target.seq + 1 : null, hasMore = false;

    function buildFilterBar(){
      const bar = el('div', 'revision-filter-bar');
      bar.setAttribute('role', 'tablist');
      bar.setAttribute('aria-label', t('筛选来路视图'));
      for(const [key, label] of [['all', t('全部修订')], ['milestones', t('关键转折')], ['evolution', t('讨论脉络')]]){
        const b = el('button', 'revision-filter-btn', label);
        b.type = 'button';
        b.dataset.filter = key;
        b.setAttribute('aria-pressed', String(listFilter === key));
        b.addEventListener('click', () => {
          if(listFilter === key || !current()) return;
          listFilter = key;
          if(key === 'evolution'){
            list.replaceChildren(el('p', 'revision-list-heading', t('修改记录 · 从新到旧')), buildFilterBar());
            loadEvolutionList({
              uid, session: state.session, list, detail, revisionDialog,
              current: () => current() && listFilter === 'evolution',
              nextSelection: () => { const s = ++revisionSelection; return () => current() && s === revisionSelection; },
              revisionButton, revisionState,
              onBackMilestones: () => { listFilter = 'milestones'; renderRevisionList(true); },
            });
          } else renderRevisionList(true);
        });
        bar.append(b);
      }
      return bar;
    }

    function renderRevisionList(autoSelectIfMissing=false){
      rowById.clear();
      list.replaceChildren(el('p', 'revision-list-heading', t('修改记录 · 从新到旧')), buildFilterBar());
      if(!target && cursorBlockId) list.append(revisionButton(t('查看光标所在段落的来路'), () => { if(current()) openRevisionHistory(cursorBlockId); }, 'revision-cursor'));
      if(target) list.append(revisionButton(t('← 查看整篇来路'), () => openRevisionHistory()));
      const visible = listFilter === 'milestones' ? loadedRows.filter(r => classifyRevisionMilestone(r).isMilestone) : loadedRows;
      if(!visible.length){
        if(listFilter === 'milestones'){
          list.append(el('p', 'revision-state', t('已加载的记录中暂无关键转折。')));
          list.append(revisionButton(t('查看全部修订'), () => { listFilter = 'all'; renderRevisionList(true); }, 'revision-cursor'));
        }
        return;
      }
      let lastDay = null;
      for(const rev of visible){
        const row = el('button', 'revision-row');
        row.type = 'button';
        const day = (rev.created_at || '').split(' ')[0];
        if(day && day !== lastDay){ list.append(el('p', 'revision-day', day)); lastDay = day; }
        const meta = classifyRevisionMilestone(rev);
        row.append(el('strong', '', revisionSummary(rev)));
        if(meta.tag || meta.countsText){
          const badges = el('div', 'revision-badges');
          if(meta.tag) badges.append(el('em', 'rev-badge rev-badge-' + meta.kind, meta.tag));
          if(meta.countsText) badges.append(el('code', 'rev-counts', meta.countsText));
          row.append(badges);
        }
        row.append(el('span', '', revisionActor(rev) + ' · ' + pageLabel(rev)), el('small', '', (rev.created_at || '').split(' ')[1] || t('时间未记录')));
        row.title = revisionSummary(rev);
        if(rev.id === activeRevId) row.setAttribute('aria-current', 'true');
        row.addEventListener('click', () => showRevision(rev, row));
        rowById.set(rev.id, row);
        list.append(row);
      }
      if(hasMore){
        const more = el('button', 'revision-row', t('查看更早的修改'));
        more.type = 'button';
        more.addEventListener('click', async () => {
          more.disabled = true;
          try{ await loadPage(); }
          catch(e){ if(current()){ more.disabled = false; more.textContent = t('读取失败，点击重试'); } }
        });
        list.append(more);
      }
      if(autoSelectIfMissing && (!activeRevId || !rowById.has(activeRevId)) && visible.length){
        showRevision(visible[0], rowById.get(visible[0].id));
      }
    }

    async function loadPage(){
      const res = await apiFetch("/api/note-revisions?note_uid=" + encodeURIComponent(uid) + "&limit=30" + (beforeSeq ? "&before_seq=" + beforeSeq : ""));
      if(!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      if(!current()) return;
      const rows = data.revisions || [];
      const firstPage = !loadedRows.length;
      if(!rows.length && firstPage){
        list.replaceChildren(el("p", "revision-list-heading", t("修改记录 · 从新到旧")), buildFilterBar());
        list.append(el("p", "revision-state", t("还没有修改记录。你和并肩对正文的修改，会自动留在这里。")));
        revisionState(detail, t("从第一段文字开始，记录这篇笔记的变化。"));
        return;
      }
      for(const rev of rows) loadedRows.push(rev);
      hasMore = rows.length === 30;
      if(hasMore) beforeSeq = rows[rows.length - 1].seq;
      if(listFilter !== 'evolution') renderRevisionList(false);
      if(firstPage && target && !loadedRows.some(r => r.id === target.id)){
        revisionState(detail, t('找不到这次修改。'));
      }else if(firstPage && loadedRows.length){
        const pick = target ? loadedRows.find(r => r.id === target.id) : loadedRows[0];
        if(pick) showRevision(pick, rowById.get(pick.id));
      }
    }
    async function showRevision(rev, row){
      if(state.restoringRevision) return;
      if(!current()){ revisionState(detail, t("当前笔记已切换，请关闭后重新打开来路。")); return; }
      const selected = ++revisionSelection;
      activeRevId = rev.id;
      historySelection={blockId,target:blockId?{id:rev.id,seq:rev.seq}:target};
      list.querySelectorAll("[aria-current]").forEach(x => x.removeAttribute("aria-current"));
      const activeRow = row || rowById.get(rev.id);
      if(activeRow) activeRow.setAttribute("aria-current", "true");
      revisionDialog.dataset.selected="true";
      detail.classList.remove("has-conversation");
      const choose=revisionButton(t("← 选择其他修改"),()=>{
        delete revisionDialog.dataset.selected;
        if(activeRow){ activeRow.focus({preventScroll:true}); activeRow.scrollIntoView({block:"nearest"}); }
      },"revision-choose");
      revisionState(detail, t("正在读取这次修改…"));
      detail.prepend(choose);
      try{
        const res = await apiFetch("/api/note-revisions/get?id=" + encodeURIComponent(rev.id) + "&note_uid=" + encodeURIComponent(uid) + "&context=3" + (paragraph?"&compare=paragraph":""));
        if(!res.ok) throw new Error("HTTP " + res.status);
        const data = await res.json();
        if(!current() || selected !== revisionSelection) return;
        const r = data.revision;
        if(r.id!==rev.id || r.seq!==rev.seq || r.note_uid!==uid)throw new Error('修订身份不匹配');
        const chosen=()=>current() && selected===revisionSelection;
        const source={id:r.id,seq:r.seq,uid};
        const paragraphSource=paragraph && {...paragraph,...source};
        const result=paragraphSource && compareParagraph(data,paragraphSource,getBN()?.getBlock(blockId));
        // Media and unstructured versions still open in the full-page reader.
        const comparison=result && (result.before.status==='present' || result.selected.status==='present')?result:null;
        const resume=ref=>{
          if(!chosen())return;
          resumeAfterClose={scope,who,source:ref,preview:ref.blockId?comparison.selected.text:revisionSummary(r)};
          revisionDialog.close();
        };
        const toolbar=el("div","revision-toolbar"),tabs=el("div","revision-tabs"),body=el("div","revision-body"),aside=el("aside","revision-conversation");
        aside.setAttribute("aria-label",t("历史关联对话"));aside.hidden=true;
        const controls={};
        const render=()=>{
          detail.dataset.view=revisionView;
          Object.entries(controls).forEach(([view,b])=>b.setAttribute("aria-pressed",String(view===revisionView)));
          body.replaceChildren();
          body.scrollTop=0;
          if(revisionView==="paragraph" && comparison)renderParagraph(body,comparison,()=>resume(paragraphSource),
            group=>reasons.mount(group,paragraphSource,comparison.selected.text||comparison.before.text||'',chosen));
          else if(revisionView==="diff")renderRevisionDiff(body,data.prev_content_md,r.content_md);
          else body.append(revisionPreview(r.content_md));
        };
        for(const [view,label] of [...(comparison?[["paragraph",t("这段的变化")]]:[]),["version",t("当时正文")],["diff",t("改了哪里")],["conversation",t("相关对话")]]){
          controls[view]=revisionButton(label,()=>{revisionView=view;render();},view==="conversation"?"revision-mobile-tab":"");tabs.append(controls[view]);
        }
        controls.conversation.hidden=true;
        const heading=el("div","revision-record-heading");
        const metaInfo=classifyRevisionMilestone(r);
        heading.append(el("h3","",comparison?t('段落对照'):revisionSummary(r)),el("p","revision-meta",revisionActor(r)+" · "+pageLabel(r)+" · "+(r.created_at || t("时间未记录"))+" · 第 "+r.seq+" 版"+(metaInfo.tag?" · "+metaInfo.tag:"")));
        const scrubber=!paragraph && loadedRows.length>=2 ? buildRevisionScrubber({
          chrono:[...loadedRows].reverse(), currentRev:r, current,
          onJump:nextRev=>showRevision(nextRev, rowById.get(nextRev.id)),
        }) : null;
        const dialogueCue=el("div","revision-dialogue-cue");
        dialogueCue.hidden=true;
        const actions=el("div","revision-record-actions");
        if(!comparison)actions.append(revisionButton(t('从这版接着想'),()=>resume(source)));
        actions.append(revisionButton(comparison?t('恢复整页版本'):t("恢复此版本"),()=>confirmRevisionRestore(r,detail,chosen)));
        if(state.pageList.some(p=>p.page_id===(r.page_id||'page-1'))){
          actions.append(revisionButton('回到'+pageLabel(r),async()=>{try{await turnNotePage('open',r.page_id||'page-1');revisionDialog.close();}catch(e){showToast(e.message);}}));
        }
        toolbar.append(choose,heading);
        if(scrubber) toolbar.append(scrubber);
        toolbar.append(dialogueCue,tabs,actions);
        detail.classList.remove("has-conversation");detail.replaceChildren(toolbar,body,aside);
        if(revisionView==="conversation" || !controls[revisionView])revisionView=comparison?"paragraph":"version";
        render();
        if(matchMedia('(max-width:540px)').matches) choose.focus({preventScroll:true});
        loadRevisionConversation(r,aside,chosen,(available,kind,cue)=>{
          controls.conversation.textContent=kind && kind!=="linked"?t("附近的讨论"):t("相关对话");
          aside.hidden=!available;controls.conversation.hidden=!available;detail.classList.toggle("has-conversation",available);
          if(!available){ aside.replaceChildren(); dialogueCue.hidden=true; dialogueCue.replaceChildren(); }
          else if(cue && cue.text){
            dialogueCue.replaceChildren(
              el("span","revision-dialogue-cue-tag",kind==="linked"?t("当时对话"):t("附近讨论")),
              el("span","revision-dialogue-cue-text",(cue.role==="user"?t("你"):t("并肩"))+"："+cue.text),
              revisionButton(t("看完整对话"),()=>{revisionView="conversation";render();},"revision-dialogue-cue-btn")
            );
            dialogueCue.hidden=false;
          }
        });
      }catch(e){
        if(current() && selected === revisionSelection){
          revisionState(detail, t("这次修改暂时无法读取。"));
          detail.prepend(choose);
          detail.append(revisionButton(t("重新读取这次修改"),()=>showRevision(rev,activeRow)));
        }
      }
    }
    await loadPage();
  }catch(e){
    if(!current()) return;
    revisionState(list, "暂时无法读取历史（" + e.message + "）。请确认本地桥接已连接。");
    const retry = el("button", "revision-row", t("重新读取"));
    retry.addEventListener("click", () => openRevisionHistory(blockId,target));
    list.append(retry);
  }
}

export function bindHistory(){
  $("#historyBtn").addEventListener("click", () => openRevisionHistory());
  $("#revisionClose").addEventListener("click", () => revisionDialog.close());
  $('#historyRevisions').addEventListener('click',()=>showHistorySection(false));
  $('#historyConversations').addEventListener('click',()=>{showHistorySection(true);loadCompanionHistory();});
  $('#companionHistorySearch').addEventListener('submit',e=>{e.preventDefault();loadCompanionHistory();});
  revisionDialog.addEventListener("cancel",e=>{if(state.restoringRevision)e.preventDefault();});
  document.addEventListener('alongside:locale',()=>{ /* 语言切换后重渲染当前所在的历史面板 */
    if(!revisionDialog.open)return;
    showHistorySection(historySectionState);
    if(historySectionState===false)openRevisionHistory(historySelection?.blockId,historySelection?.target);
    else loadCompanionHistory();
  });
  revisionDialog.addEventListener("close", () => {
    if(revisionDialog.open) return;
    ++companionHistoryRequest;
    historySelection=null;
    ++revisionRequest; ++revisionSelection;
    if(revisionReturn){$(".page").scrollTop=revisionReturn.page;bThread.scrollTop=revisionReturn.chat;}
    const pending=resumeAfterClose;
    resumeAfterClose=null;
    if(pending?.scope.current() && pending.who===bridgeToken()){
      document.dispatchEvent(new CustomEvent('alongside:resume-revision',{detail:{source:pending.source,preview:pending.preview}}));
    }else focusHistoryEntry();
  });
}

let companionHistoryRequest=0;
let historySectionState=false;
function showHistorySection(conversations){
  conversations=conversations===true;
  historySectionState=conversations;
  $('.revision-layout').hidden=conversations;
  $('#companionHistory').hidden=!conversations;
  $('.revision-foot').textContent=conversations?t('这些是当时留下的原话。陪伴者会按需查阅，不把每段经历都当成你现在的想法。'):
    historySelection?.blockId?t('回看不会改动正文。确认恢复时，整页都会回到所选版本。'):t('这里只是回看，不会改变正在写的内容。需要找回旧内容时，再选择「恢复此版本」。');
  $('#historyRevisions').setAttribute('aria-pressed',String(!conversations));
  $('#historyConversations').setAttribute('aria-pressed',String(conversations));
  if(!conversations)++companionHistoryRequest;
}
async function loadCompanionHistory(){
  const seq=++companionHistoryRequest,scope=workspaceScope.capture(),rows=$('#companionHistoryRows');
  const current=()=>seq===companionHistoryRequest&&scope.current()&&revisionDialog.open;
  const q=$('#companionHistoryQuery').value.trim();
  rows.replaceChildren(el('p','revision-state',t('正在读取相处记录…')));
  async function page(before){
    const data=await recallCompanion({q,before});if(!current())return;
    if(!before)rows.replaceChildren();
    if(!data.messages.length&&!before)rows.append(el('p','revision-state',q?t('没有找到这段话，试试更短的关键词。'):t('相处从第一句话开始。聊天会留在这里，换页也不会丢。')));
    for(const m of data.messages){
      const card=el('article','revision-message');
      card.append(el('b','',(m.role==='user'?'你':m.companion_name||'当时的陪伴者')+' · '+m.created_at+' · #'+m.id));
      const body=el('p','',m.role==='assistant'?timeContext.cleanAssistantTimeMetadata(m.text):m.text);card.append(body);
      if(m.offset||m.next!=null){
        let offset=0;
        const more=revisionButton(t('阅读原话'),async()=>{
          more.disabled=true;
          try{
            const detail=await recallCompanion({id:m.id,offset});if(!current())return;
            const source=detail.messages[0];if(!source)throw new Error('未找到这条记录');
            if(!offset)body.textContent=source.text;else body.textContent+=source.text;
            offset=source.next;more.textContent=t('继续阅读');more.hidden=offset==null;
          }catch(e){if(current())showToast(e.message);}finally{more.disabled=false;}
        });card.append(more);
      }
      rows.append(card);
    }
    if(data.more){
      const more=revisionButton(t('更早的相处记录'),async()=>{more.disabled=true;try{await page(data.next_cursor);if(current())more.remove();}catch(e){if(current()){more.disabled=false;showToast(e.message);}}});rows.append(more);
    }
  }
  try{await page();}catch(e){if(current()){rows.replaceChildren(el('p','revision-state',e.message));rows.append(revisionButton(t('重新读取'),loadCompanionHistory));}}
}



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get revisionDialog(){ return revisionDialog; },
  get renderRevisionDiff(){ return renderRevisionDiff; },
  openRevisionHistory,
});

export { openRevisionHistory };
