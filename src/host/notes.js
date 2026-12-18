import * as editorAdapter from './editor-adapter.js';
// notes: host-page module. See docs/host-modules.md for ownership and startup.
import { refreshBacklinks } from './backlinks.js';
import { apiFetch } from './bridge.js';
import { esc } from './dom.js';
import { locale, t } from './i18n.js';
import { loadIdentity } from './identity.js';
import { abortGeneration } from './generation.js';
import { invalidateCompanionMemory } from './companion-memory.js';
import { flushPendingUserRevision, refreshRevisionSeq, writeRevision } from './revisions.js';
import { clearBubbleThread, restoreHistory, syncSessionPointer } from './sessions.js';
import { resetReferences } from './references.js';
import { createNoteUid, state, workspaceScope } from './state.js';
import { NOTE_NAME, NOTE_NAME_DEFAULT, SEED, commitWorkspace, dbSaveTimer, deriveNoteName, noteDocument, noteToMarkdown, setDraftName, toolSaveNote, updateWatch } from './workspace.js';

/* ---------- 笔记管理工具（数据库后端） ---------- */
async function readNoteResult(noteUid, offset){
  noteUid = String(noteUid || "").trim();
  try{
    const res = await apiFetch("/api/notes/get", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({ note_uid:noteUid }),
    });
    const data = await res.json().catch(() => ({}));
    if(!res.ok || !data.note) return {ok:false, text:"没找到 note_uid=" + noteUid + "。请先用 search_notes 取得准确标识。"};
    let md = data.note.content_md || "";
    if(data.note.page_count>1){
      const full=await apiFetch('/api/note-pages?'+new URLSearchParams({note_uid:noteUid,full:1}));
      if(!full.ok)return {ok:false, text:'读取分页笔记失败，请重试。'};md=(await full.json()).markdown;
    }
    const total = md.length;
    let start = Math.max(0, parseInt(offset, 10) || 0);
    if(start >= total) return {ok:true, text:"《" + data.note.title + "》全文共 " + total + " 字符，offset=" + start + " 已超出末尾——全文你已读完。"};
    const CHUNK = 12000;   // 单次返回上限；更长用 offset 续读
    const slice = md.slice(start, start + CHUNK);
    const end = start + slice.length;
    let head = "《" + (data.note.note_title||data.note.title) + "》（note_uid=" + data.note.note_uid + "，共 " + (data.note.page_count||1) + " 页，最后更新 " + (data.note.updated_at || "?") + "，全文共 " + total + " 字符）";
    head += "\n内容为 Markdown：图片以 ![](/images/…) 路径表示，其 alt 说明在紧随的注释里；表格为管道行。";
    head += "\n【本次返回第 " + (start + 1) + "–" + end + " 字符】\n\n";
    const foot = end < total
      ? "\n\n（未完：还有 " + (total - end) + " 字符。要继续读，再次调用 read_note 并传 offset=" + end + "）"
      : "\n\n（全文到此结束）";
    return {ok:true, text:head + slice + foot};
  }catch(e){ return {ok:false, text:"读取失败：" + (e.message || e)}; }
}
async function toolReadNote(noteUid, offset){ return (await readNoteResult(noteUid, offset)).text; }

async function searchNotesResult(query){
  query = cleanTitle(query);
  try{
    const res = await apiFetch("/api/notes/search", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({ q: query, note_uid:state.noteUid }),
    });
    const data = await res.json().catch(()=>({}));
    if(!res.ok) return {ok:false, text:"搜索失败：HTTP " + res.status + (data.error ? "（" + data.error + "）" : "")};
    const parts = [];
    if(data.semantic && data.semantic.length){
      parts.push("意思相近的笔记段落（语义检索，不含原关键词也可能命中；relevant=相关度）：");
      data.semantic.slice(0, 6).forEach(s => {
        parts.push("[note_uid=" + s.note_uid + "]《" + (s.note_title || "未命名") + "》" + (s.page > 1 ? "第 " + s.page + " 页 " : "") +
          "（relevant=" + Number(s.score || 0).toFixed(2) + "）：" + (s.snippet || "").replace(/\n/g, " ").slice(0, 120));
      });
    }
    if(data.notes && data.notes.length){
      /* 服务端 hybrid 是字面+语义的 RRF 名次；用它给字面结果排序，避免语义命中
         只在末尾重复出现。没有 hybrid 的旧响应保持原顺序。 */
      const rank = new Map((data.hybrid || []).map((h, i) => [(h.note_uid || '') + '|' + (h.page_id || 'page-1'), i]));
      const notes = [...data.notes].sort((a, b) => (rank.get((a.note_uid || '') + '|' + (a.page_id || 'page-1')) ?? 1e9)
        - (rank.get((b.note_uid || '') + '|' + (b.page_id || 'page-1')) ?? 1e9));
      parts.push("找到 " + notes.length + " 篇相关笔记：");
      notes.slice(0, 5).forEach(n => {
        parts.push("[note_uid=" + n.note_uid + "]《" + n.ref + "》（" + (n.words||0) + " 字，" + (n.at||n.updated_at||"") + "）：" + (n.snippet || "").replace(/\n/g, " ").slice(0, 80));
      });
    }
    if(data.messages && data.messages.length){
      parts.push("对话记录摘录（按 role 区分说话者；助手说法不是用户事实，截断片段须 recall_companion 回查）：");
      data.messages.slice(0, 3).forEach(m => {
        parts.push("[message_id="+m.id+" role="+(m.role||"unknown")+"] (" + (m.at||"") + ") " + (m.snippet || "").replace(/\n/g, " ").slice(0, 80));
      });
    }
    if(!parts.length) return {ok:true, text:"没找到关于「" + query + "」的笔记或对话记录。"};
    return {ok:true, text:parts.join("\n")};
  }catch(e){
    return {ok:false, text:"搜索失败：" + e.message + "\n（桥接服务可能没在运行）"};
  }
}
async function toolSearchNotes(query){ return (await searchNotesResult(query)).text; }

/* 清理模型传参里的包装符号：《》 「」 "" '' */
function cleanTitle(t){
  return String(t || "").replace(/[《》「」"'']/g, "").trim();
}

async function loadNoteResult(noteUid, pageId, { agent = false, skipSave = false } = {}){
  if(state.turningPage)return {ok:false, text:'加载失败：正在翻页，请稍后重试。'};
  if(state.switchingWorkspace || state.restoringRevision) return {ok:false, text:'加载失败：工作区正在切换，请稍后重试。'};
  const scope = workspaceScope.capture({lane:'workspace-navigation'});
  noteUid = String(noteUid || "").trim();
  // A model can request the note already on screen. Never replace its fresh
  // draft/version with a snapshot fetched before saving that same draft.
  if(noteUid && noteUid === state.noteUid && (!pageId || pageId===state.pageId))
    return {ok:true, text:"《" + deriveNoteName() + "》已加载到当前可见工作区（note_uid=" + noteUid + "），保留当前未保存修改，无需重复加载。"};
  /* 只中止“用户切笔记时还在生成的旧回合”；agent 自己的 load_note 正是当前回合的下一步，
     中止它会自毁工具循环（事故：删完 A 的误写后切 B，回合立刻“已停止”）。
     文档重建期由 systemReplacing 护住 onTransaction 的变更大断，不重复处理。 */
  if(state.generating && !agent) abortGeneration("工作区已切换，停止旧上下文回复");
  try{
    const res = await apiFetch("/api/notes/get", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({ note_uid:noteUid, ...(pageId?{page_id:pageId}:{}) }),
    });
    const data = await res.json().catch(() => ({}));
    if(!scope.current()) return {ok:false, text:'加载已取消：工作区或打开目标已变化。'};
    if(!res.ok || !data.note) return {ok:false, text:pageId ? "没找到目标页面，可能已被删除或当前账号无权访问。当前笔记未切换。" : "没找到 note_uid=" + noteUid + "。请先用 search_notes 取得准确标识。"};
    const note = data.note;
    noteDocument(note); // Invalid JSON must fail before saving/replacing anything.
    // 获取目标成功后才保存当前笔记；若当前笔记刚被删除（skipSave），跳过保存以免复活或 404。
    clearTimeout(dbSaveTimer);
    if(!skipSave){
      await flushPendingUserRevision();
      const draft = workspaceScope.capture({revision:true});
      const before={session:state.session,rev:state.workspaceRevision,gen:state.workspaceGeneration,epoch:state.docEpoch,uid:state.noteUid,page:state.pageId};
      const saveResult = await toolSaveNote(null, true);
      const sessionNormalized=before.uid===state.noteUid&&before.page===state.pageId&&before.rev===state.workspaceRevision
        &&before.gen===state.workspaceGeneration&&before.epoch===state.docEpoch&&before.session!==state.session;
      if((!scope.current() || !draft.current()) && !sessionNormalized) return {ok:false, text:'加载已取消：保存期间工作区发生变化，请重试。'};
      if(/^(保存失败|保存冲突)/.test(saveResult)) return {ok:false, text:saveResult + "\n当前笔记仍保留在工作区，未切换。"};
    }
    const displayTitle = note.note_title || note.title;
    const html = note.content_md ? mdToNoteHTMLSafe(note.content_md) : (note.content_html || '<p class="note-title"></p><p></p>');
    const previousSession=state.session;
    if(!(await commitWorkspace({...note,version:note.version || 1,reason:"加载笔记《" + displayTitle + "》"}, html)))
      return {ok:false, text:"加载失败：目标笔记无法解析，当前工作区和身份均未切换。"};
    if(state.generating)state.generatingWorkspaceEpoch=state.workspaceGeneration;
    syncSessionPointer();
    resetReferences();
    if(state.session!==previousSession){
      clearBubbleThread('<b>《' + esc(displayTitle) + '》已打开。</b><br>这是这篇笔记的上下文。');
      await restoreHistory();
    }
    updateWatch();
    loadIdentity().catch(() => {});
    clearTimeout(refreshBacklinks._t); refreshBacklinks();
    return {ok:true, text:"《" + displayTitle + "》已加载到当前可见工作区（note_uid=" + note.note_uid + "，" + (note.words||0) + " 字）。后续上下文已同步切换。"};
  }catch(e){
    return {ok:false, text:"加载失败：" + e.message};
  }
}
async function toolLoadNote(noteUid, pageId, options){ return (await loadNoteResult(noteUid, pageId, options)).text; }

async function newNoteResult(title,options={}){
  if(state.turningPage)return {ok:false, text:'新建失败：正在翻页，请稍后重试。'};
  if(state.switchingWorkspace || state.restoringRevision) return {ok:false, text:'新建失败：工作区正在切换，请稍后重试。'};
  let scope = workspaceScope.capture({lane:'workspace-navigation', revision:true});
  /* 同 toolLoadNote：agent 自己的 new_note 不得中止自己所在的回合 */
  if(state.generating && !options.agent) abortGeneration("工作区已切换，停止旧上下文回复");
  const isNewShelf = !!options.new_role;
  const shelfTitle = isNewShelf ? (cleanTitle(title) || "未命名书架") : "";
  title = isNewShelf ? (cleanTitle(options.note_title) || "未命名笔记") : (cleanTitle(title) || "未命名笔记");
  if(!NOTE_NAME || NOTE_NAME === NOTE_NAME_DEFAULT){
    const curTitle = editorAdapter.getView() ? editorAdapter.getPM().getTitleText(editorAdapter.getView()) : "";
    if(!curTitle || !curTitle.trim()) setDraftName(t("未命名草稿") + " " + new Date().toLocaleString(locale(), { month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit" }));
  }
  clearTimeout(dbSaveTimer);
  const bookshelfUid=typeof options.bookshelf_uid==='string'&&options.bookshelf_uid?options.bookshelf_uid:state.bookshelfUid;
  let activeShelfUid=bookshelfUid||'';
  const noteIcon=options.icon||'notebook';
  const isUnsavedEmptyDraft = state.noteId == null && (() => {
    const view = editorAdapter.getView?.();
    if (!view) return !String(noteToMarkdown() || '').replace(/^#\s*.*$/m, '').trim();
    const doc = view.state.doc;
    const container = doc.childCount === 1 && doc.firstChild?.type?.name === 'blockGroup' ? doc.firstChild : doc;
    if (container.childCount <= 1) return true;
    let hasBody = false;
    for (let i = 1; i < container.childCount; i++) {
      const ch = container.child(i);
      if (ch.textContent.trim()) { hasBody = true; break; }
      ch.descendants(n => { if (['image', 'audio', 'video', 'file', 'table', 'diagram', 'mindmap'].includes(n.type.name)) hasBody = true; });
      if (hasBody) break;
    }
    return !hasBody;
  })();
  if (!isUnsavedEmptyDraft) {
    const wasUnsavedDraft = state.noteId == null;
    const saveResult = await toolSaveNote(null, true);
    if(!scope.current()){
      /* 首次保存未入库草稿时，服务端会将临时草稿会话归并到新书架会话（performSaveNote canAdoptCreatedNote）；
         只要 noteUid/pageId/文档代际与修订号均未变化，说明只是本次保存归并了会话，并非工作区切换。 */
      const onlySessionNormalized = wasUnsavedDraft && state.noteUid === scope.noteUid && state.pageId === scope.pageId
        && state.docEpoch === scope.docEpoch && state.workspaceGeneration === scope.workspaceGeneration
        && state.workspaceRevision === scope.workspaceRevision;
      if(onlySessionNormalized) scope = workspaceScope.capture({lane:'workspace-navigation', revision:true});
      else return {ok:false, text:'新建已取消：保存期间工作区已变化，请重试。'};
    }
    if(/^(保存失败|保存冲突)/.test(saveResult)) return {ok:false, text:saveResult + "\n当前草稿没有被覆盖；请处理保存问题后重试新建。"};
  }
  if (!activeShelfUid && state.bookshelfUid) activeShelfUid = state.bookshelfUid;
  const plannedUid = createNoteUid();
  let newSession=state.session;
  if(options.new_role){
    try{
      const r = await apiFetch("/api/session", {
        method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({action:"new", note_uid:plannedUid, activate:false}),
      });
      const d = await r.json().catch(() => ({}));
      if(!scope.current()) return {ok:false, text:'新建已取消：工作区已变化，请重试。'};
      if(!r.ok || !d.session) return {ok:false, text:"新建失败：无法创建新会话，当前草稿未被覆盖。"};
      newSession = d.session;
    }catch(e){ return {ok:false, text:"新建失败：" + e.message + "。当前草稿未被覆盖。"}; }
  }
  if(options.new_role){
    /* 与上方 /api/session 块对称：桥接不可用时拒绝必须被接住返回工具字符串，不能逃逸成 unhandled rejection */
    let shelfResponse, shelfData={};
    try{
      shelfResponse=await apiFetch('/api/bookshelves',{method:'POST',body:JSON.stringify({title:shelfTitle})});
      shelfData=await shelfResponse.json().catch(()=>({}));
    }catch(e){ return {ok:false, text:'新建失败：' + e.message + '。当前草稿未被覆盖。'}; }
    if(!scope.current()) return {ok:false, text:'新建已取消：工作区已变化，请重试。'};
    if(!shelfResponse.ok||!shelfData.bookshelf)return {ok:false, text:'新建失败：无法创建新书架，当前草稿未被覆盖。'};
    activeShelfUid=shelfData.bookshelf.bookshelf_uid;
  }
  const pageTitle = (typeof options.page_title === 'string' && options.page_title.trim()) ? options.page_title.trim() : '第 1 页';
  const newHtml = '<p class="note-title">' + esc(pageTitle) + '</p><p></p>';
  const previousSession=state.session;
  if(!(await commitWorkspace({session:newSession,note_uid:plannedUid,bookshelf_uid:activeShelfUid||undefined,icon:noteIcon,id:null,version:null,note_title:title,title:pageTitle,reason:"新建笔记《" + title + "》"}, newHtml))){
    return {ok:false, text:"新建失败：编辑器无法建立新工作区，原笔记和身份均保持不变。"};
  }
  if(state.generating)state.generatingWorkspaceEpoch=state.workspaceGeneration;
  resetReferences();
  if(newSession!==previousSession)clearBubbleThread('<b>新的陪伴者和主题笔记，从这里开始。</b><br>关于《' + esc(title) + '》想聊什么，直接说。');
  updateWatch();
  state.bookshelfUid=activeShelfUid;
  loadIdentity().catch(() => {}); /* 清除原陪伴者在界面中的称呼 */
  invalidateCompanionMemory();
  // 工具返回前即创建数据库记录；下一次 continuation 能看到稳定 UID，而不是悬空草稿。
  clearTimeout(dbSaveTimer);
  const initialSave = await toolSaveNote(null, true);
  if(/^(保存失败|保存冲突)/.test(initialSave))
    return {ok:false, text:"新建失败：新工作区已安全保存在本地（note_uid=" + state.noteUid + "），但数据库创建失败：" + initialSave};
  if(state.session!==previousSession){
    clearBubbleThread('<b>已切换到这个书架的陪伴上下文。</b><br>关于《'+esc(title)+'》想聊什么，直接说。');
    await restoreHistory();
  }
  // 收尾步骤（恢复会话/修订序列/系统修订）任一失败都不能报成“新建失败”——工作区已经切换，
  // 模型若信以为真会再次 new_note，铸成重复笔记。报部分成功并明确指示直接重试保存。
  try{
    // A thematic note joins the current shelf; identity is resolved from that
    // shelf rather than being reset here.
    if(state.noteUid===plannedUid)await loadIdentity({refresh:true}).catch(() => {});
    await refreshRevisionSeq();   /* 微状态 N 同步（save_note 不写修订，需主动刷） */
    /* 新建笔记的系统修订：此刻笔记行才存在（commitWorkspace 时写入会因防孤儿校验被拒） */
    await writeRevision({ origin: "system", summary: "新建笔记《" + title + "》", noteUid: plannedUid });
  }catch(e){
    return {ok:true, text:"新笔记《" + title + "》已创建并加载（note_uid=" + state.noteUid + "），但收尾同步失败：" + (e.message || e) + "。请直接重试保存，不要再次新建。"};
  }
  document.dispatchEvent(new Event('alongside:bookshelf-changed'));
  /* 光标落尾：BN 内核走 island 的 PM view 等价操作（契约 v4 pmMoveCursorToEnd
     恒存在；旧回退引用 editorAdapter.getPM().TextSelection——island 从未导出，恒 null——
     是不可达死路径，交接单 P3 清理删除） */
  editorAdapter.getPM().pmMoveCursorToEnd();
  return {ok:true, text:(isNewShelf ? "新书架「" + shelfTitle + "」已创建，首篇笔记《" + title + "》" : "新笔记《" + title + "》已创建") + "（note_uid=" + state.noteUid + "），当前可见工作区与后续上下文已同步切换。"};
}
async function toolNewNote(title, options){ return (await newNoteResult(title, options)).text; }

async function resetWorkspaceAfterDelete(fallbackShelfUid = ''){
  clearTimeout(dbSaveTimer);
  const ok = await commitWorkspace({
    session: state.session,
    note_uid: createNoteUid(),
    bookshelf_uid: fallbackShelfUid || state.bookshelfUid || undefined,
    icon: 'notebook',
    id: null,
    version: null,
    note_title: '未命名笔记',
    title: '第 1 页',
    skipRevision: true,
  }, SEED);
  if(ok){
    resetReferences();
    updateWatch();
    clearTimeout(refreshBacklinks._t); refreshBacklinks();
  }
  return ok;
}

export { toolLoadNote, toolNewNote, loadNoteResult, newNoteResult, resetWorkspaceAfterDelete, toolReadNote, toolSearchNotes, readNoteResult, searchNotesResult };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get toolLoadNote(){ return toolLoadNote; },
  get toolNewNote(){ return toolNewNote; },
});
