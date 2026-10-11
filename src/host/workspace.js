import * as editorAdapter from './editor-adapter.js';
// workspace: host-page module. See docs/host-modules.md for ownership and startup.
import { readNoteAgreement, renderAgreementPreview } from './agreement.js';
import { refreshBacklinks } from './backlinks.js';
import { BRIDGE_URL, apiFetch, bridgeToken, tokenQuery } from './bridge.js';
import { $, bWatch, selBtn, showToast } from './dom.js';
import { t } from './i18n.js';
import { dlogErr, dlogRes } from './logging.js';
import { activeProposal, confirmProposal } from './proposals.js';
import { can } from './permissions.js';
import { flushPendingUserRevision, loadAgentReadSeq, refreshRevisionSeq, writeRevision } from './revisions.js';
import { clearSelectionRange, hideRef } from './selection.js';
import { setSession, syncSessionPointer } from './sessions.js';
import { CURRENT_NOTE_KEY, createNoteUid, readCurrentNoteEnvelope, state, workspaceScope } from './state.js';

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
  if(state.pageId==='page-1')state.bookTitle=NOTE_NAME;
  const elName = $("#noteName");
  if(elName) elName.textContent = state.bookTitle||NOTE_NAME;
  return state.bookTitle||NOTE_NAME;
}

function currentPageTitle(){return editorAdapter.getPM()?.getTitleText(editorAdapter.getView())?.trim()||NOTE_NAME_DEFAULT;}
export function acceptPageIdentity(note){
  state.pageId=note.page_id||'page-1';state.pageList=note.pages||[{page_id:'page-1',position:1,title:note.title}];state.bookTitle=note.note_title||note.title||'';
  state.bookshelfUid=note.bookshelf_uid||'';state.noteIcon=note.icon||'notebook';state.bookshelfTitle=note.bookshelf_title||note.bookshelf_uid||'';
  document.dispatchEvent(new Event('alongside:page'));
}

/* ---------- 持久化 ---------- */
// Fresh workspaces start with the user's words, never a prewritten demo note.
const SEED = '<p class="note-title">未命名笔记</p><p></p>';

let dbSaveTimer = null;

let saveChain = Promise.resolve();

let savePending = 0;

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

function workspaceDocument(){
  if(editorAdapter.getView() && editorAdapter.getBN()){
    return AlongsideCore.document({format:'alongside-blocknote', schema:1, blocks:editorAdapter.getBN().getDocument()});
  }
  return editorDocumentSeed;
}

function noteDocument(note){ return AlongsideCore.document(note.content_json); }

function noteHTML(note){ return note.content_md ? mdToNoteHTMLSafe(note.content_md) : (note.content_html || '<p></p>'); }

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
      title: currentPageTitle(),
      content_md: noteToMarkdown(),
      content_html: html,
      content_json: workspaceDocument(),
    });
    if(navigator.sendBeacon){
      navigator.sendBeacon(BRIDGE_URL + "/api/notes" + tokenQuery(),
        new Blob([payload], { type: "application/json" }));
    } else {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", BRIDGE_URL + "/api/notes", false);   // 同步
      xhr.setRequestHeader("Content-Type", "application/json");
      const tok = bridgeToken();
      if(tok) xhr.setRequestHeader("X-Alongside-Token", tok);
      xhr.send(payload);
    }
    return true;
  }catch(e){ return false; }
}

/* 外部写入适配器：全量替换 PM 文档并更新种子。
   BN 内核的替换是异步落地（React 重挂 + 解析），保存/切身份的调用方必须 await
   返回值——否则紧随其后的 noteToMarkdown/workspaceHTML 会读到旧文档（新笔记/撤销
   把旧内容写进数据库的竞态根因）。 */
async function setEditorHTML(html, reason, document = null){
  document = AlongsideCore.document(document);
  /* 全量替换前若有未决提案：隐式确认转正（提案内容已在本工作区，此刻替换是有意为之） */
  if(activeProposal) confirmProposal("superseded");
  /* 全量替换 = 文档代际 +1：此后历史消息里的块 id / 内嵌索引都属于旧文档（撤销/重载/换笔记/replace_all 都走这里） */
  state.docEpoch = (state.docEpoch || 0) + 1;
  state.systemReplacing = true;   // 系统窗口：期间变更不记 user 修订
  try{
    return await setEditorHTMLInner(html, reason, document);
  }finally{
    state.systemReplacing = false;
  }
}

async function setEditorHTMLInner(html, reason, document){
  editorDocumentSeed = document;
  /* BN 内核：island 硬重挂替换（新文档新撤销栈）；settle 等 onReplaced 落地 */
  const doRev = async ok => {
    if(ok && state.booted && !state.switchingWorkspace)
      await writeRevision({ origin: "system", summary: reason || "文档全量替换" });
    return ok;
  };
  if(editorAdapter.getView() && editorAdapter.getPM() && editorAdapter.getPM().setEditorHTML){
    try{
      const ok = document ? editorAdapter.getPM().setDocument(document) : editorAdapter.getPM().setEditorHTML(html);
      if(ok && editorAdapter.getPM().settle) await editorAdapter.getPM().settle();
      return await doRev(ok);
    }
    catch(e){ console.error("[PM] 全量替换失败:", e && e.message); return false; }
  }
  if(editorAdapter.getView() && editorAdapter.getPM()){
    let doc;
    try{
      doc = editorAdapter.getPM().htmlToDoc(html);
      editorAdapter.getView().dispatch(editorAdapter.getView().state.tr.replaceWith(0, editorAdapter.getView().state.doc.content.size, doc.content).setMeta("alongside-remote", true));
    }catch(e){ console.error("[PM] 全量替换失败:", e.message); return false; }
    // dispatch 成功即视为屏幕已提交；后处理失败只记日志，不能谎报 false 让身份留在旧笔记。
    try{ editorAdapter.getPM().ensurePMBlockIds(editorAdapter.getView()); }
    catch(e){ console.error("[PM] blockId 修复失败:", e.message); }
    try{ editorAdapter.getPM().resetHistory(editorAdapter.getView()); }
    catch(e){ console.error("[PM] history 重置失败:", e.message); }
    editorSeed = html;
    state.workspaceRevision++;
    return await doRev(true);
  }
  editorSeed = html;
  state.workspaceRevision++;
  return await doRev(true);
}

/* 工作区容器判断：PM 模式下 pmHost 也属于工作区（划选/锚点等选区检查用） */
async function commitWorkspace(note, html){
  if(state.switchingWorkspace) return false;
  const document = noteDocument(note);
  /* 用户可能在 800ms 合并窗口内切换笔记。先冻结旧笔记最后一帧，避免定时器
     稍后从新工作区取正文、把 B 的内容记进 A 的账本。写入本身走 revisionChain，
     不阻塞编辑器切换。 */
  flushPendingUserRevision();
  state.switchingWorkspace = true;
  state.workspaceGeneration++; // Invalidate old save acknowledgements before remount starts.
  try{
    // 先让 PM 完成解析和事务；失败时身份仍是原笔记，屏幕与上下文不会分叉。
    if(!(await setEditorHTML(html, null, document))) return false;
    setSession(note.session);
    state.noteUid = note.note_uid;
    state.noteId = note.id ?? null;
    state.noteVersion = note.version ?? null;
    acceptPageIdentity(note);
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
    persistCurrentWorkspace(workspaceHTML());
    setSavePhase(note.id != null ? 'synced' : 'local');
    syncSessionPointer();
    updateWatch();
    return true;
  }finally{ state.switchingWorkspace = false; }
}

function inWorkspace(node){
  return editorAdapter.getView() && editorAdapter.getView().dom && editorAdapter.getView().dom.contains(node);
}

function workspaceHTML(){
  // 工作区 HTML 的唯一出口：PM doc 序列化（PM 未就绪时退回数据容器）
  return (editorAdapter.getView() && editorAdapter.getPM())
    ? editorAdapter.getPM().docToHTML(editorAdapter.getView().state.doc)
    : editor.innerHTML;
}

function persistCurrentWorkspace(html = workspaceHTML(), md, document = workspaceDocument()){
  if(!state.noteUid) state.noteUid = createNoteUid();
  /* 信封同时记 md（与 html 同一瞬间取自编辑器；performSaveNote 传保存快照的 md 与库配对）。
     启动冲突判定用 md 对 md——HTML 与 md 逆向重建的 HTML 出自两条序列化管线，
     结构性差异是常态，按 HTML 比会在内容一致时误报"两个版本" */
  let mdCur = md;
  if(mdCur == null){ try{ mdCur = editorAdapter.getPM()?.docToMarkdown?.() ?? null; }catch(e){ mdCur = null; } }
  const envelope = {
    schema:3, noteUid:state.noteUid, id:state.noteId, session:state.session,pageId:state.pageId,pages:state.pageList,bookTitle:state.bookTitle,
    bookshelfUid:state.bookshelfUid,noteIcon:state.noteIcon,bookshelfTitle:state.bookshelfTitle,
    version:state.noteVersion, html, md: mdCur, document, updatedAt:new Date().toISOString()
  };
  try{
    localStorage.setItem(CURRENT_NOTE_KEY, JSON.stringify(envelope));
    saveStatus.local = true;
    // Compatibility caches are best effort; only the identity envelope is authoritative.
    try{ localStorage.setItem("alongside.note", html); localStorage.setItem("alongside.session", state.session); }catch(e){}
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
  dbSaveTimer = setTimeout(() => {
    if(!scope.current() || saveStatus.phase === 'conflict') return;
    /* 防抖窗口内新提案可能出现（edit_workspace 插入即清过一次 timer，但窗口尾巴仍可能
       落入提案态）：隐式确认逻辑在 toolSaveNote 内统一处理，这里无需重复判断。 */
    toolSaveNote(null, true).then(result => {
      if(/^保存冲突/.test(result)){
        showToast(t("自动保存冲突：另一窗口已更新，请刷新处理"));
        dlogErr("autosave", result);
      }
    });
  }, 5000);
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

function noteParas(){
  // PM doc 段落（title 除外），返回包装对象保持旧调用方兼容
  if(editorAdapter.getView()){
    return [...editorAdapter.getView().state.doc.content.content]
      .filter(n => n.type.name !== "title")
      .map(n => ({ textContent: n.textContent }));
  }
  // PM 未就绪：从种子 HTML 提取
  const tpl = document.createElement("template");
  tpl.innerHTML = editorSeed;
  return [...tpl.content.querySelectorAll("p")].filter(p => p.textContent.trim());
}

/* ---------- 「在看」状态：气泡知道自己看着什么 ---------- */
function updateWatch(){
  deriveNoteName();
  const chars = editorAdapter.getView()
    ? editorAdapter.getView().state.doc.textContent.replace(/\s/g,"").length
    : editor.textContent.replace(/\s/g,"").length;
  const paras = editorAdapter.getView()
    ? editorAdapter.getView().state.doc.childCount - 1   // 减 title
    : noteParas().length;
  bWatch.textContent = "陪你写 · " + NOTE_NAME + " · " + chars + " 字 " + paras + " 段";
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

function noteToMarkdown(){
  // 唯一真相源是 PM doc，直接序列化
  try{ return editorAdapter.getPM().docToMarkdown(editorAdapter.getView().state.doc); }
  catch(e){ dlogErr("export", "PM 序列化失败: " + e.message); return "\n"; }
}

async function performSaveNote(snapshot, silent){
  if(snapshot.scope.current()) setSavePhase('syncing');
  const fail = (message, phase = 'error') => {
    if(snapshot.scope.current()) setSavePhase(phase, message);
    return message;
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
        bookshelf_uid:snapshot.bookshelfUid, icon:snapshot.noteIcon,
        content_md:snapshot.md, content_html:snapshot.html, content_json:snapshot.document,
      }),
    });
    if(res.status === 409) return fail("保存冲突：note_uid=" + snapshot.noteUid + " 已在另一个窗口更新，请先刷新并选择要保留的版本。", 'conflict');
    if(res.status === 404) return fail("保存失败：" + t("此笔记或此页已不在此工作区（可能来自另一份库，或已被删除）。刷新页面会自动改开库内笔记。"));
    if(!res.ok) return fail("保存失败：HTTP " + res.status);
    const data = await res.json();
    // 旧 UID 的迟到响应永远不能改写当前工作区身份或服务端最后打开指针。
    // A first save may normalize a draft session to its shelf session; that is
    // not a workspace switch when the UID/page/editor generation still match.
    const canAdoptCreatedNote = !snapshot.id && data.updated === false
      && snapshot.noteUid === state.noteUid && snapshot.pageId === state.pageId
      && snapshot.scope.docEpoch === state.docEpoch
      && (state.session === snapshot.session || state.session === data.session);
    if(snapshot.scope.current() || canAdoptCreatedNote){
      if(!snapshot.id && data.updated === false && data.session)setSession(data.session);
      if(!snapshot.id && data.updated === false && data.bookshelf_uid)state.bookshelfUid=data.bookshelf_uid;
      syncSessionPointer();
      state.noteId = data.id;
      state.noteVersion = data.version;
      if(data.pages){state.pageList=data.pages;document.dispatchEvent(new Event('alongside:page'));}
      persistCurrentWorkspace();
      setSavePhase(AlongsideCore.equal(workspaceDocument(), snapshot.document) ? 'synced' : 'local');
    }
    if(!silent) showToast(data.updated ? t("笔记已更新到数据库") : t("笔记已保存到数据库"));
    dlogRes("save_note", (data.updated ? "更新" : "新建") + "[" + snapshot.noteUid + "]《" + snapshot.title + "》");
    return (data.updated ? "已更新" : "已保存") + "当前可见笔记《" + snapshot.title + "》（note_uid=" + snapshot.noteUid + "）。";
  }catch(e){
    return fail("保存失败：" + e.message + "\n（桥接服务可能没在运行）");
  }
}

/* 每次入队捕获完整可见快照，避免切换后再读 PM 而把新内容写进旧笔记。 */
function toolSaveNote(_ignoredTitle, silent){
  /* 保存入口闸收敛（2026-10-09 permissions.js）：条件与文案与原实现逐字一致 */
  const gate=can('save',{restoringRevision:state.restoringRevision,persistenceBlocked:state.persistenceBlocked,workspaceConflict:state.workspaceConflict});
  if(!gate.ok) return Promise.resolve(gate.message);
  /* 提案预览期（2026-10-09 agency-leak 修复）：未审阅的预览不得在无入账的情况下成为
     数据库版本。保存路径遇到存活提案：先落库（可能建笔记），保存链完成后隐式确认
     （confirmProposal 按 origin:"agent" 记入来路，见 confirmProposal 契约注释）。
     顺序很关键：若先入账后保存，新笔记首次保存时修订会因「笔记不存在」被 404 拒收
     （防孤儿账目），agent 的改动依旧无账。
     —— 防抖自动保存（用户预览期续编点燃）原先直接落库：关页后账本永不写入、
        撤销随页面消失，agent 的文字被误归为用户手改（agency leak）。
     —— agent 显式 save_note 在 tools.js 已拦截为「暂存待审」，不走这里。
     —— 关页 beacon（flushBeforeUnload）仍直接拒存：卸载路径不隐式确认，
        预览去留交还给「应用/撤销/超时」的决定。 */
  const proposalToConfirm = activeProposal || null;
  if(!state.noteUid) state.noteUid = createNoteUid();
  const saveHtml = workspaceHTML();
  /* 图表块损坏拦截："⊞ 图表 (" 与 "◆ Mermaid Diagram" 是 React 部件的界面文案，
     健康文档的 docToHTML 只含结构化 pre，绝不含这些串；它们出现在文档文本里
     意味着自定义块已被退化序列化/意外破坏（实测事故 2026-09-22 00:12）。
     拦下保存，等用户撤销/恢复，避免坏版本覆盖库中好版本。 */
  if(/⊞ 图表 \(|◆ Mermaid Diagram/.test(saveHtml)){
    const msg = "保存失败：检测到图表块已被破坏成界面文字，已拦截本次保存；请 Ctrl+Z 撤销或重新加载笔记恢复。";
    showToast(msg);
    dlogErr("save_guard", msg + " html开头=" + saveHtml.slice(0, 200));
    setSavePhase('error', msg);
    return Promise.resolve(msg);
  }
  const snapshot = {
    noteUid:state.noteUid,pageId:state.pageId, id:state.noteId, version:state.noteVersion, session:state.session,
    bookshelfUid:state.bookshelfUid,noteIcon:state.noteIcon,
    title:currentPageTitle(), md:noteToMarkdown(), html:saveHtml,
    document:workspaceDocument(), scope:workspaceScope.capture({document:false})
  };
  persistCurrentWorkspace(snapshot.html, snapshot.md, snapshot.document);
  setSavePhase('syncing');
  const run = () => performSaveNote(snapshot, silent);
  savePending++;
  const next = saveChain.then(run, run).finally(() => { savePending = Math.max(0, savePending - 1); });
  /* 保存落地后补隐式确认（账本在笔记入库之后写入，避免 404 防孤儿拒收）。
     只确认「仍是同一个提案」：期间用户可能已应用/撤销/超时（activeProposal 已变）。 */
  if(proposalToConfirm){
    saveChain = next.catch(() => {});
    return next.then(() => {
      if(activeProposal === proposalToConfirm) confirmProposal("autosave_kept", { skipSave:true });
    });
  }
  saveChain = next.catch(() => {});
  return next;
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

export { NOTE_NAME, NOTE_NAME_DEFAULT, SEED, commitWorkspace, dbSaveTimer, deriveNoteName, editorDocumentSeed, editorSeed, inWorkspace, lastSnapshot, loadNote, noteDocument, noteToMarkdown, persistCurrentWorkspace, saveAll, setEditorHTML, setSavePhase, toolSaveNote, undoWorkspaceChange, updateWatch, workspaceDocument, workspaceHTML };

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
