import * as editorAdapter from './editor-adapter.js';
import { createWorkspaceEditor } from './workspace-editor.js';
import { createWorkspaceDraft } from './workspace-draft.js';
import { createWorkspacePersistence } from './workspace-persistence.js';
import { createWorkspaceController } from './workspace-controller.js';
// workspace: host-page module. See docs/host-modules.md for ownership and startup.
import { readNoteAgreement, renderAgreementPreview } from './agreement.js';
import { refreshBacklinks } from './backlinks.js';
import { BRIDGE_URL, apiFetch, bridgeToken, tokenQuery } from './bridge.js';
import { $, bWatch, selBtn, showToast } from './dom.js';
import { t } from './i18n.js';
import { dlogErr, dlogRes } from './logging.js';
import { activeProposal, hydrateCurrentProposal, parkCurrentProposal, resumeProposal, stageCurrentProposal } from './proposals.js';
import { can } from './permissions.js';
import { flushPendingUserRevision, loadAgentReadSeq, refreshRevisionSeq, writeRevision } from './revisions.js';
import { clearSelectionRange, hideRef } from './selection.js';
import { setSession, syncSessionPointer } from './sessions.js';
import { CURRENT_NOTE_KEY, createNoteUid, readCurrentNoteEnvelope, state, workspaceScope } from './state.js';
import { setPageIdentity } from './actions.js';

/* 旧编辑器已删除。editorSeed 是启动种子字符串（localStorage/数据库恢复时填充），
   PM 创建时作为初始文档；workspaceHTML 在 PM 未就绪时退回它。 */
let editorSeed = "";

let editorDocumentSeed = null;

const editor = { get innerHTML(){ return editorSeed; }, set innerHTML(v){ editorSeed = v; }, get textContent(){ return editorSeed.replace(/<[^>]*>/g, ""); } };

const NOTE_NAME_DEFAULT = "未命名笔记";

let NOTE_NAME = NOTE_NAME_DEFAULT;

/* 标题跟随工作区：通过编辑器契约读取首个标题块，不使用示例笔记名兜底。 */
function deriveNoteName(){
  // 标题来自 title 节点（一等公民）
  const t = (editorAdapter.getPM() && editorAdapter.getView())
    ? editorAdapter.getPM().getTitleText(editorAdapter.getView()) : null;
  NOTE_NAME = (t || "").replace(/\s+$/, "") || NOTE_NAME_DEFAULT;
  const elName = $("#noteName");
  if(elName) elName.textContent = state.bookTitle||NOTE_NAME;
  return state.bookTitle||NOTE_NAME;
}

const workspaceEditor = createWorkspaceEditor({ adapter:editorAdapter, core:AlongsideCore });
const workspaceDraft = createWorkspaceDraft({ adapter:editorAdapter, getSeed:() => editorSeed });
function currentPageTitle(){return workspaceEditor.currentPageTitle(NOTE_NAME_DEFAULT);}
export function acceptPageIdentity(note){
  setPageIdentity(note);
  document.dispatchEvent(new Event('alongside:page'));
}

/* ---------- 持久化 ---------- */
// Fresh workspaces start with the user's words, never a prewritten demo note.
const SEED = '<p class="note-title">第 1 页</p><p></p>';

let dbSaveTimer = null;
let saveWindow = null;

let saveChain = Promise.resolve();

let savePending = 0;

// 新笔记首次落库时，临时会话可能被归并到书架会话。只让同一工作区的
// 排队保存和防抖计时器继承这一次归并，不放宽普通会话切换的隔离。
let createdSession = null;
function followsFirstSave(scope){
  return createdSession && scope.session === createdSession.from && state.session === createdSession.to
    && scope.noteUid === createdSession.uid && scope.noteUid === state.noteUid
    && scope.workspaceGeneration === createdSession.generation && scope.workspaceGeneration === state.workspaceGeneration
    && scope.pageId === state.pageId && state.noteId === createdSession.id;
}

let saveStatus = {local:false, phase:'local', error:''};

function renderSaveStatus(){
  const local = saveStatus.local ? t('本地已保存') : t('本地未保存');
  const labels = {local:t('待同步'), syncing:t('数据库同步中…'), synced:t('数据库已同步'), error:t('数据库同步失败'), conflict:t('版本冲突，未同步')};
  const node = $('#autosave');
  node.textContent = local + ' · ' + labels[saveStatus.phase];
  node.dataset.sync = saveStatus.phase;
  node.title = saveStatus.error || t('本地草稿保存在当前浏览器；数据库保存成功后才能在其他窗口读取。');
  $('#saveRetry').hidden = saveStatus.phase !== 'error';
}

function setSavePhase(phase, error = ''){ saveStatus.phase = phase; saveStatus.error = error; renderSaveStatus(); }

function workspaceDocument(){ return workspaceEditor.document(editorDocumentSeed); }

function noteDocument(note){ return workspaceEditor.noteDocument(note); }

function noteHTML(note){ return workspaceEditor.noteHTML(note, mdToNoteHTMLSafe); }

function hasBrokenDiagram(html){ return /⊞ 图表 \(|◆ Mermaid Diagram/.test(html); }

/* 关闭/刷新前总是先同步保存本地身份信封。若已有 CAS 保存排队/在途，则不再发一个
   同 version 的 beacon 与它竞速；最新可见稿由本地信封在下次启动时安全恢复。 */
function flushBeforeUnload(){
  try{
    /* 关页信标闸收敛（2026-10-09 permissions.js）：
       前置三拒（pmView 缺失/系统替换窗口/切笔记窗口）与提案拒存同判；
       localStorage 落盘后的四拒（冲突相位/持久化封锁/恢复窗口/在途保存）合并判定。
       副作用顺序（clearTimeout → persist）与原实现一致。 */
    if(!can('flush_unload',{hasPmView:!!editorAdapter.getView(),systemReplacing:state.systemReplacing,switchingWorkspace:state.switchingWorkspace,activeProposal:!!activeProposal}).ok) return false;
    clearTimeout(dbSaveTimer);
    const html = workspaceHTML();
    persistCurrentWorkspace(html);
    if(hasBrokenDiagram(html)) return false;
    if(!can('flush_unload',{hasPmView:!!editorAdapter.getView(),systemReplacing:false,switchingWorkspace:false,activeProposal:false,saveConflictPhase:saveStatus.phase==='conflict',persistenceBlocked:state.persistenceBlocked,restoringRevision:state.restoringRevision,savePending}).ok) return false;
    if(!state.noteUid) state.noteUid = createNoteUid();
    const payload = JSON.stringify({
      note_uid: state.noteUid,
      page_id: state.pageId,
      id: state.noteId,
      expected_version: state.noteVersion,
      session: state.session,
      bookshelf_uid: state.bookshelfUid,
      icon: state.noteIcon,
      note_title: state.bookTitle || undefined,
      page1_title: state.pageId === 'page-1' ? currentPageTitle() : undefined,
      title: currentPageTitle(),
      content_md: noteToMarkdown(),
      content_html: html,
      content_json: workspaceDocument(),
    });
    if(navigator.sendBeacon){
      if(navigator.sendBeacon(BRIDGE_URL + "/api/notes" + tokenQuery(),
        new Blob([payload], { type: "application/json" }))) return true;
    }
    if(typeof fetch==='function'){
      /* 同步 XMLHttpRequest 已被浏览器逐步移除且会阻塞主线程；keepalive fetch
         仍能在页面卸载期间把请求送出。信标缺失或浏览器拒绝排队时尝试发送。 */
      const tok = bridgeToken();
      fetch(BRIDGE_URL + "/api/notes" + tokenQuery(), {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json", ...(tok ? { "X-Alongside-Token": tok } : {}) },
        body: payload,
      }).catch(() => {});
    } else return false;
    return true;
  }catch(e){ return false; }
}

/* 外部写入适配器：全量替换 PM 文档并更新种子。
   BN 内核的替换是异步落地（React 重挂 + 解析），保存/切身份的调用方必须 await
   返回值——否则紧随其后的 noteToMarkdown/workspaceHTML 会读到旧文档（新笔记/撤销
   把旧内容写进数据库的竞态根因）。 */
async function setEditorHTML(html, reason, document = null){
  document = AlongsideCore.document(document);
  // Replacing editor contents is not approval. Tool callers own the proposal mutation window.
  /* 全量替换 = 文档代际 +1：此后历史消息里的块 id / 内嵌索引都属于旧文档（撤销/重载/换笔记/replace_all 都走这里） */
  state.docEpoch = (state.docEpoch || 0) + 1;
  state.systemReplacing = true;   // 系统窗口：期间变更不记 user 修订
  try{
    return await setEditorHTMLInner(html, reason, document);
  }finally{
    state.systemReplacing = false;
  }
}

function setEditorHTMLInner(html, reason, document){
  return workspaceController.replaceDocument(html, reason, document);
}

/* 工作区容器判断：PM 模式下 pmHost 也属于工作区（划选/锚点等选区检查用） */
async function commitWorkspace(note, html){
  if(state.switchingWorkspace) return false;
  const document = noteDocument(note);
  /* 用户可能在 800ms 合并窗口内切换笔记。先冻结旧笔记最后一帧，避免定时器
     稍后从新工作区取正文、把 B 的内容记进 A 的账本。写入本身走 revisionChain，
     不阻塞编辑器切换。 */
  if(!activeProposal) flushPendingUserRevision();
  state.switchingWorkspace = true;
  let parked;
  try{parked = await parkCurrentProposal();}
  catch(e){state.switchingWorkspace=false;throw e;}
  state.workspaceGeneration++; // Invalidate old save acknowledgements before remount starts.
  try{
    // 先让 PM 完成解析和事务；失败时身份仍是原笔记，屏幕与上下文不会分叉。
    if(!(await setEditorHTML(html, null, document))){ resumeProposal(parked); return false; }
    setSession(note.session);
    state.noteUid = note.note_uid;
    state.noteId = note.id ?? null;
    state.noteVersion = note.version ?? null;
    state.syncedMd = note.content_md || '';
    state.syncedVersion = note.version ?? null;
    acceptPageIdentity(note);
    deriveNoteName();
    lastSnapshot=null; // Undo must never import a previous page into this one.
    state.workspaceConflict = false;
    state.persistenceBlocked = null;
    state.selection = null;
    clearSelectionRange();
    selBtn.style.display = "none";
    hideRef();
    renderAgreementPreview();
    readNoteAgreement(state.noteUid);
    loadAgentReadSeq();      // M 随笔记切换（每笔记独立记忆"agent 读到哪了"）
    if(state.noteId != null){
      await refreshRevisionSeq();    // continuation 构建提示前，N 必须已属于目标笔记
      if(!note.skipRevision) await writeRevision({ origin: "system", summary: note.reason || "切换笔记" });
    }else{
      state.revisionSeq = 0;         // 新笔记尚未落库，修订由 toolNewNote 在保存后写
    }
    try{await hydrateCurrentProposal();}
    catch(e){state.persistenceBlocked='待审阅提案读取失败，请重新打开笔记后保存。';showToast(e.message);throw e;}
    persistCurrentWorkspace(workspaceHTML());
    setSavePhase(note.id != null ? 'synced' : 'local');
    syncSessionPointer();
    updateWatch();
    return true;
  }finally{ state.switchingWorkspace = false; }
}

function inWorkspace(node){ return workspaceEditor.inWorkspace(node); }

function workspaceHTML(){ return workspaceDraft.html(); }

function persistCurrentWorkspace(html = workspaceHTML(), md, document = workspaceDocument()){
  // Pair snapshot Markdown with HTML; startup conflict detection compares Markdown.
  const envelope = workspacePersistence.envelope(html, md, document);
  if(activeProposal){
    // Never recover a preview as an ordinary canonical note on reload.
    envelope.proposalPreview = true;
    envelope.proposalId = activeProposal.proposal_id || null;
    envelope.html = activeProposal.base.content_html || '';
    envelope.md = activeProposal.base.content_md || '';
    envelope.document = activeProposal.base.content_json;
  }
  try{
    localStorage.setItem(CURRENT_NOTE_KEY, JSON.stringify(envelope));
    saveStatus.local = true;
    // Compatibility caches are best effort; only the identity envelope is authoritative.
    try{ localStorage.setItem("alongside.note", envelope.html); localStorage.setItem("alongside.session", state.session); }catch(e){}
  }catch(e){
    saveStatus.local = false;
    dlogErr('saveAll', '本地草稿保存失败：' + e.message);
  }
  renderSaveStatus();
  return envelope;
}

function saveAll(){
  let snapshot;
  try{
    snapshot = persistCurrentWorkspace();
    if(saveStatus.phase !== 'conflict') setSavePhase('local');
  }catch(e){ dlogErr("saveAll", "localStorage保存失败(可能超限): " + (e && e.message ? e.message : e)); }
  // 数据库自动保存（防抖 5 秒）：笔记与当前会话的对话一一对应，
  // 保证 AI 随时能搜到用户写过的任何内容
  clearTimeout(dbSaveTimer);
  const scope = workspaceScope.capture();
  // Keep the idle delay but bound the database lag while typing continuously.
  const now = performance.now();
  if(!saveWindow?.scope.current()) saveWindow = {scope,deadline:now + 30000};
  const delay = Math.min(5000, Math.max(0, saveWindow.deadline - now));
  dbSaveTimer = setTimeout(() => {
    saveWindow = null;
    const adopted = followsFirstSave(scope) && scope.docEpoch === state.docEpoch;
    if((!scope.current() && !adopted) || saveStatus.phase === 'conflict') return;
    // A proposal created during the debounce window is staged by toolSaveNote, never approved.
    toolSaveNote(null, true).then(result => {
      if(/^保存冲突/.test(result)){
        showToast(t("自动保存冲突：另一窗口已更新，请刷新处理"));
        dlogErr("autosave", result);
      }
    });
  }, delay);
  return snapshot;
}

/* 旧版遗留 AI 块补删除按钮：已无 #editor 容器，整段移除（PM 渲染自带完整结构） */
/* 旧 Markdown 遗留升级改为对种子字符串操作（不再依赖 DOM）：
   含 ### 前缀等纯文本段落时整篇重渲染。 */
function upgradeLegacyMarkdown(){
  const html = editorSeed;
  if(!html || !/(^|[>\n])(#{1,4}\s|[-*+]\s|\d+\.\s|>\s)/.test(html.replace(/<[^>]*>/g, "\n"))) return false;
  const upgraded = mdToNoteHTMLSafe(html.replace(/<[^>]*>/g, "\n"));
  if(!upgraded.includes("class=")) return false;
  editorSeed = upgraded;
  dlogRes("upgrade", "旧版 Markdown 遗留已重渲染");
  return true;
}

function loadNote(){
  const envelope = readCurrentNoteEnvelope();
  const saved = envelope?.html ?? localStorage.getItem("alongside.note");
  if(envelope){
    state.noteUid = envelope.noteUid || null;
    state.noteId = envelope.id || null;
    state.noteVersion = envelope.version || null;
    if(envelope.session) setSession(envelope.session);
  } else if(saved && saved.trim()) {
    // 旧草稿没有可证明的数据库身份：立即给它独立 UID，绝不绑定 bridge 的另一篇笔记。
    state.noteUid = state.noteUid || createNoteUid(); state.noteId = null; state.noteVersion = null;
  }
  // 只要存过内容就用它（htmlToDoc 能把纯文本/无 <p 的存档包回段落），
  // 只有从未存过才用空白 SEED——不再静默丢弃不合规存档
  editorSeed = (saved && saved.trim()) ? saved : SEED;
  editorDocumentSeed = AlongsideCore.document(envelope?.document);
  saveStatus.local = !!saved;
  renderSaveStatus();
  // 旧版本遗留的纯文本 Markdown（如 ### 开头的段落）升级渲染
  try{
    const upgraded = !editorDocumentSeed && upgradeLegacyMarkdown();
    if(upgraded) showToast(t("已自动格式化旧版 Markdown 标记"));
  }catch(e){
    dlogErr("upgrade", "升级失败: " + e.message);
  }
  if(saved && !envelope) persistCurrentWorkspace(editorSeed);
}

function paragraphCount(){
  // Count top-level blocks without allocating each paragraph’s full text again.
  if(editorAdapter.getView()){
    const doc = editorAdapter.getView().state.doc;
    const container = doc.childCount === 1 && doc.firstChild?.type?.name === "blockGroup" ? doc.firstChild : doc;
    const first = container.firstChild;
    const title = first?.type.name === "title" || (container !== doc && first?.firstChild?.type.name === "heading" && first.firstChild.attrs.level === 1);
    return container.childCount - Number(title);
  }
  // PM 未就绪：从种子 HTML 提取
  const tpl = document.createElement("template");
  tpl.innerHTML = editorSeed;
  return [...tpl.content.querySelectorAll("p")].filter(p => p.textContent.trim()).length;
}

/* ---------- 「在看」状态：气泡知道自己看着什么 ---------- */
function updateWatch(){
  const displayTitle = deriveNoteName();
  const chars = editorAdapter.getView()
    ? editorAdapter.getView().state.doc.textContent.replace(/\s/g,"").length
    : editor.textContent.replace(/\s/g,"").length;
  const paras = paragraphCount();
  bWatch.textContent = "陪你写 · " + displayTitle + " · " + chars + " 字 " + paras + " 段";
  // 反链面板节流刷新：[[ ]] 增删、笔记标题变化都会影响
  clearTimeout(refreshBacklinks._t);
  const generation = (refreshBacklinks._generation || 0) + 1;
  refreshBacklinks._generation = generation;   // 立即废止仍在途的旧笔记查询
  refreshBacklinks._t = setTimeout(() => refreshBacklinks(generation), 2000);
}

/* 指令中的图片任务：目标位置先放"生成中"容器，拿图后原位替换真图 */
let lastSnapshot = null;

async function undoWorkspaceChange(){
  if(!lastSnapshot){ showToast(t("没有可撤销的修改")); return; }
  // 必须等替换落地再落库：BN 重挂是异步的，否则保存的是撤销前内容（屏幕与库分叉）
  const ok = await setEditorHTML(lastSnapshot, "撤销修改");
  lastSnapshot = null;
  if(!ok){ showToast(t("撤销失败，工作区未变化")); return; }
  // 丢弃 PM history：否则栈里残留与回滚后文档无关的旧条目，
  // 后续 Ctrl+Z 会空吞一步甚至穿越到启动种子状态
  if(editorAdapter.getPM()?.resetHistory) editorAdapter.getPM().resetHistory(editorAdapter.getView());
  saveAll(); updateWatch();
  await toolSaveNote(null, true);   // 立即落库：5s 防抖窗口内刷新会把回滚丢掉（库还是 AI 版）
  showToast(t("已撤销，工作区回到修改前"));
}

function noteToMarkdown(){ return workspaceEditor.markdown(e => dlogErr("export", "PM 序列化失败: " + e.message)); }

/* Preserve mutable export ownership and queue timing while delegating the pure boundaries. */
const workspacePersistence = createWorkspacePersistence({ adapter:editorAdapter, state, createNoteUid });
const workspaceController = createWorkspaceController({ adapter:editorAdapter, state,
  writeRevision: options => activeProposal ? Promise.resolve(false) : writeRevision(options),
  setDocumentSeed: value => { editorDocumentSeed = value; },
  setHTMLSeed: value => { editorSeed = value; },
});

async function performSaveNote(snapshot, silent){
  if(!snapshot.id && followsFirstSave(snapshot.scope)){
    snapshot = {...snapshot, id:state.noteId, session:state.session, bookshelfUid:state.bookshelfUid,
      scope:workspaceScope.capture({document:false})};
  }
  if(snapshot.scope.current()) setSavePhase('syncing');
  const fail = (message, phase = 'error') => {
    if(snapshot.scope.current()) setSavePhase(phase, message);
    return {ok:false, summary:message};
  };
  try{
    // 同一 UID 的前序串行保存完成后，使用它刚返回的 version；内容仍是调用瞬间的可见快照。
    const expectedVersion = snapshot.scope.current() ? state.noteVersion : snapshot.version;
    const id = snapshot.scope.current() ? state.noteId : snapshot.id;
    const res = await apiFetch("/api/notes", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        note_uid:snapshot.noteUid, page_id:snapshot.pageId,id, expected_version:expectedVersion,
        session:snapshot.session, title:snapshot.title,
        note_title:snapshot.noteTitle || undefined,
        page1_title:snapshot.pageId === 'page-1' ? snapshot.title : undefined,
        bookshelf_uid:snapshot.bookshelfUid, icon:snapshot.noteIcon,
        content_md:snapshot.md, content_html:snapshot.html, content_json:snapshot.document,
      }),
    });
    if(res.status === 409) return fail("保存冲突：note_uid=" + snapshot.noteUid + " 已在另一个窗口更新，请先刷新并选择要保留的版本。", 'conflict');
    if(res.status === 404){
      const errData = await res.json().catch(() => ({}));
      const detail = errData?.error && errData.error !== 'note not found' ? errData.error : t("此笔记或此页已不在此工作区（可能来自另一份库，或已被删除）。刷新页面会自动改开库内笔记。");
      return fail("保存失败：" + detail);
    }
    if(!res.ok) return fail("保存失败：HTTP " + res.status);
    const data = await res.json();
    // 旧 UID 的迟到响应永远不能改写当前工作区身份或服务端最后打开指针。
    // A first save may normalize a draft session to its shelf session; that is
    // not a workspace switch when the UID/page/editor generation still match.
    const canAdoptCreatedNote = !snapshot.id && data.updated === false
      && snapshot.noteUid === state.noteUid && snapshot.pageId === state.pageId
      && snapshot.scope.workspaceGeneration === state.workspaceGeneration
      && snapshot.scope.docEpoch === state.docEpoch
      && (state.session === snapshot.session || state.session === data.session);
    if(snapshot.scope.current() || canAdoptCreatedNote){
      if(!snapshot.id && data.updated === false && data.session){
        createdSession = {from:snapshot.session, to:data.session, uid:snapshot.noteUid,
          generation:snapshot.scope.workspaceGeneration, id:data.id};
        setSession(data.session);
      }
      if(!snapshot.id && data.updated === false && data.bookshelf_uid)state.bookshelfUid=data.bookshelf_uid;
      syncSessionPointer();
      state.noteId = data.id;
      state.noteVersion = data.version;
      state.syncedMd = snapshot.md;
      state.syncedVersion = data.version;
      if(data.pages){state.pageList=data.pages;document.dispatchEvent(new Event('alongside:page'));}
      persistCurrentWorkspace();
      setSavePhase(AlongsideCore.equal(workspaceDocument(), snapshot.document) ? 'synced' : 'local');
    }
    if(!silent) showToast(data.updated ? t("笔记已更新到数据库") : t("笔记已保存到数据库"));
    const savedName = snapshot.noteTitle || snapshot.title;
    dlogRes("save_note", (data.updated ? "更新" : "新建") + "[" + snapshot.noteUid + "]《" + savedName + "》");
    return {ok:true, summary:(data.updated ? "已更新" : "已保存") + "当前可见笔记《" + savedName + "》（note_uid=" + snapshot.noteUid + "）。"};
  }catch(e){
    return fail("保存失败：" + e.message + "\n（桥接服务可能没在运行）");
  }
}

/* 每次入队捕获完整可见快照，避免切换后再读 PM 而把新内容写进旧笔记。 */
function toolSaveNoteResult(_ignoredTitle, silent){
  /* 保存入口闸收敛（2026-10-09 permissions.js）：条件与文案与原实现逐字一致 */
  const gate=can('save',{restoringRevision:state.restoringRevision,persistenceBlocked:state.persistenceBlocked,workspaceConflict:state.workspaceConflict});
  if(!gate.ok) return Promise.resolve({ok:false, summary:gate.message});
  // A save is staging, never approval, while this page has a proposal.
  if(activeProposal) return stageCurrentProposal().then(summary=>({ok:true, summary})).catch(e => {
    setSavePhase('error',e.message); return {ok:false, summary:'暂存失败：'+e.message};
  });
  if(!state.noteUid) state.noteUid = createNoteUid();
  const saveHtml = workspaceHTML();
  /* 图表块损坏拦截："⊞ 图表 (" 与 "◆ Mermaid Diagram" 是 React 部件的界面文案，
     健康文档的 docToHTML 只含结构化 pre，绝不含这些串；它们出现在文档文本里
     意味着自定义块已被退化序列化/意外破坏（实测事故 2026-09-22 00:12）。
     拦下保存，等用户撤销/恢复，避免坏版本覆盖库中好版本。 */
  if(hasBrokenDiagram(saveHtml)){
    const msg = "保存失败：检测到图表块已被破坏成界面文字，已拦截本次保存；请 Ctrl+Z 撤销或重新加载笔记恢复。";
    showToast(msg);
    dlogErr("save_guard", msg + " html开头=" + saveHtml.slice(0, 200));
    setSavePhase('error', msg);
    return Promise.resolve({ok:false, summary:msg});
  }
  const snapshot = {
    noteUid:state.noteUid,pageId:state.pageId, id:state.noteId, version:state.noteVersion, session:state.session,
    bookshelfUid:state.bookshelfUid,noteIcon:state.noteIcon,
    noteTitle:state.bookTitle || '',
    title:currentPageTitle(), md:noteToMarkdown(), html:saveHtml,
    document:workspaceDocument(), scope:workspaceScope.capture({document:false})
  };
  persistCurrentWorkspace(snapshot.html, snapshot.md, snapshot.document);
  setSavePhase('syncing');
  const run = () => performSaveNote(snapshot, silent);
  savePending++;
  const next = saveChain.then(run, run).finally(() => { savePending = Math.max(0, savePending - 1); });
  saveChain = next.catch(() => {});
  return next;
}
/* 字符串入口保持给 UI/其他模块；工具层用结构化结果判定成败，不再匹配中文文案。 */
function toolSaveNote(_ignoredTitle, silent){
  return toolSaveNoteResult(_ignoredTitle, silent).then(result=>result.summary);
}

export function bindWorkspace(){
  const archiveBtn = $('#archiveNoteBtn');
  archiveBtn.addEventListener('click', async () => {
    if(archiveBtn.disabled) return;
    const scope = workspaceScope.capture({document:false});
    archiveBtn.disabled = true;
    archiveBtn.setAttribute('aria-busy', 'true');
    clearTimeout(dbSaveTimer);
    try{
      const result = await toolSaveNote(null, true);
      if(scope.current()) showToast(/^(已更新|已保存)/.test(result)
        ? (saveStatus.phase === 'synced' ? t('笔记已存档到数据库') : t('点击时的内容已存档，后续修改待同步'))
        : result);
    }catch(e){
      if(scope.current()){ setSavePhase('error', e.message); showToast(t('笔记存档失败，请重试')); }
    }finally{
      archiveBtn.disabled = false;
      archiveBtn.removeAttribute('aria-busy');
    }
  });
  $('#saveRetry').addEventListener('click', () => toolSaveNote(null, true));
  window.addEventListener('online', () => { if(saveStatus.phase === 'error') toolSaveNote(null, true); });
  document.addEventListener('alongside:locale', renderSaveStatus);
  window.addEventListener("beforeunload", flushBeforeUnload);
}

export { NOTE_NAME, NOTE_NAME_DEFAULT, SEED, currentPageTitle, commitWorkspace, dbSaveTimer, deriveNoteName, editorDocumentSeed, editorSeed, inWorkspace, lastSnapshot, loadNote, noteDocument, noteToMarkdown, persistCurrentWorkspace, saveAll, setEditorHTML, setSavePhase, toolSaveNote, toolSaveNoteResult, undoWorkspaceChange, updateWatch, workspaceDocument, workspaceHTML };

export function rememberWorkspaceSnapshot(value){ lastSnapshot = value; }
export function setDraftName(value){ NOTE_NAME = value; }
export function setEditorSeed(value){ editorSeed = value; }

// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get editor(){ return editor; },
  get NOTE_NAME(){ return NOTE_NAME; },
  set NOTE_NAME(value){ NOTE_NAME = value; },
  get dbSaveTimer(){ return dbSaveTimer; },
  get savePending(){ return savePending; },
  set savePending(value){ savePending = value; },
  get saveStatus(){ return saveStatus; },
  get workspaceDocument(){ return workspaceDocument; },
  get noteHTML(){ return noteHTML; },
  get flushBeforeUnload(){ return flushBeforeUnload; },
  get setEditorHTML(){ return setEditorHTML; },
  get commitWorkspace(){ return commitWorkspace; },
  get workspaceHTML(){ return workspaceHTML; },
  get persistCurrentWorkspace(){ return persistCurrentWorkspace; },
  get updateWatch(){ return updateWatch; },
  get undoWorkspaceChange(){ return undoWorkspaceChange; },
  get noteToMarkdown(){ return noteToMarkdown; },
  get toolSaveNote(){ return toolSaveNote; },
});
