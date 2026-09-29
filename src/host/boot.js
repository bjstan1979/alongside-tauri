import {loadPreferences,preference} from './preferences.js';
import {abortGeneration} from './generation.js';
import { loadModelConfig } from './model-config.js';
// boot: host-page module. See docs/host-modules.md for ownership and startup.
import { readNoteAgreement } from './agreement.js';
import { FS_MAX, FS_MIN, applyFocusPref, applyFontSize, applyTheme, currentTheme } from './appearance.js';
import { apiFetch, bridgeAvailable } from './bridge.js';
import { fitPlaceholderHeight, loadBubblePos, placeBubbleDefault } from './bubble.js';
import { $, bubble, esc, orb, showToast } from './dom.js';
import { t } from './i18n.js';
import { dlogErr } from './logging.js';
import { addAIMsg } from './messages.js';
import { activeProposal, enforceProposalGuard } from './proposals.js';
import { loadAgentReadSeq, onPossibleUserEdit, refreshRevisionSeq } from './revisions.js';
import { bindDragSelecting } from './selection.js';
import { restoreHistory, setSession } from './sessions.js';
import { loadMemory } from './settings.js';
import { loadIdentity } from './identity.js';
import { createNoteUid, readCurrentNoteEnvelope, state, workspaceScope } from './state.js';
import { NOTE_NAME, acceptPageIdentity, editorDocumentSeed, editorSeed, loadNote, noteDocument, persistCurrentWorkspace, saveAll, setEditorHTML, setEditorSeed, setSavePhase, updateWatch, workspaceHTML } from './workspace.js';

/* ---------- 启动 ---------- */
async function restorePersistentSession(){
  const envelope = readCurrentNoteEnvelope();
  const legacyHtml = !envelope && localStorage.getItem("alongside.note");
  const local = envelope?.session || localStorage.getItem("alongside.session");
  try{
    // v2 信封的身份与内容不可拆开；它是本标签页的权威。
    if(envelope){
      if(local) setSession(local);
      if(local) await apiFetch("/api/session", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({action:"set", session:local, note_uid:state.noteUid}) });
      return;
    }
    // 旧版只有 HTML，无法证明旧 session 属于这份草稿：两者同时换新，避免正文与旧对话错绑。
    if(legacyHtml){
      state.noteUid = state.noteUid || createNoteUid();
      const fallback = "s-local-" + Date.now() + "-" + Math.random().toString(36).slice(2,8);
      const r = await apiFetch("/api/session", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({action:"new", note_uid:state.noteUid}) });
      const data = r.ok ? await r.json() : {};
      setSession(data.session || fallback);
      return;
    }
    const res = await apiFetch("/api/session");
    const data = res.ok ? await res.json() : {};
    if(data.session) setSession(data.session);
    if(data.note_uid) state.noteUid = data.note_uid;
    else if(!data.session && local){
      setSession(local);
      state.noteUid = state.noteUid || createNoteUid();
      await apiFetch("/api/session",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"set",session:local,note_uid:state.noteUid})});
    }
  }catch(e){
    if(legacyHtml) setSession("s-local-" + Date.now() + "-" + Math.random().toString(36).slice(2,8));
    else if(local) setSession(local);
  }
}

async function restoreWorkspaceForSession(){
  const scope = workspaceScope.capture();
  try{
    const envelope = readCurrentNoteEnvelope();
    const res = await apiFetch("/api/notes/get", {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify(state.noteUid ? { note_uid:state.noteUid,...(envelope?.noteUid===state.noteUid?{page_id:envelope.pageId||'page-1'}:{}) } : { session:state.session }),
    });
    if(!res.ok) return false;
    const { note } = await res.json();
    if(!note || !scope.current()) return false;
    let dbDocument;
    try{ dbDocument = noteDocument(note); }
    catch(e){ state.persistenceBlocked = '数据库文档格式无法读取，请更新编辑器后重新打开，未覆盖原数据。'; throw e; }
    state.noteUid = note.note_uid;
    state.noteId = note.id;
    state.noteVersion = note.version || 1;
    acceptPageIdentity(note);
    setSession(note.session);
    // 一致性保护：本地草稿与库内版本不同时，不再静默选边——
    // 旧版静默保本地会丢掉用户在其他设备/标签页的更新，静默换库则会丢本地未保存修改。
    // 改为：检测到冲突时把选择权交给用户（对话流出两个按钮）。
    const localHtml = envelope?.html ?? localStorage.getItem("alongside.note");
    /* JSON is authoritative; Markdown/HTML are only legacy import fallbacks. */
    const dbHtml = note.content_md ? mdToNoteHTMLSafe(note.content_md) : (note.content_html || "");
    const norm = h => (h || "").replace(/\s+/g, " ").replace(/ data-block-id="[^"]*"/g, "").trim();
    /* 冲突判定以 md 对 md：库的 content_md 与信封的 md 同出 docToMarkdown（保存点配对写入），
       内容一致时字节相等。旧信封无 md 时退回 HTML 归一对比（升级后首次硬刷可能多问一次，
       选边后信封即带 md，此后不再误报）。 */
    const localMd = typeof envelope?.md === "string" ? envelope.md : null;
    const dbMd = note.content_md || "";
    const differ = envelope?.document && dbDocument
      ? !AlongsideCore.equal(AlongsideCore.document(envelope.document), dbDocument)
      : localMd != null ? localMd.trim() !== dbMd.trim() : norm(localHtml) !== norm(dbHtml);
    if(localHtml && dbHtml && differ){
      dlogErr("restore", "库内笔记与本地草稿不一致，等待用户选择：库=" + note.title + " 本地=" + NOTE_NAME);
      // 对话流此时可能还没恢复历史——挂起，boot 在 restoreHistory 完成后统一询问
      state._conflictPending = { noteTitle: note.title, updatedAt: note.updated_at || "?", dbHtml, dbDocument, scope:workspaceScope.capture() };
      state.workspaceConflict = true;
      setSavePhase('conflict', t('本地草稿与数据库不同，请在对话中选择要保留的版本。'));
      setTimeout(() => {
        if(!state._conflictPending) return;   // 已由 boot 在历史恢复后处理
        showWorkspaceConflict();
      }, 1500);
      return false;   // 默认先保持本地（现状），用户可一键切换
    }
    await setEditorHTML(dbHtml || mdToNoteHTMLSafe(note.content_md || ""), "恢复会话工作区", dbDocument);
    persistCurrentWorkspace(workspaceHTML());
    setSavePhase('synced');
    updateWatch();
    return true;  }catch(e){
      if(scope.current()) setSavePhase('error', t('暂时无法读取数据库：') + e.message);
      return false;
    }
}

function showWorkspaceConflict(){
  const c = state._conflictPending; state._conflictPending = null;
  if(!c || !c.scope.current()) return;
  let resolved = false;
  const valid = () => {
    if(c.scope.current() && !resolved) return true;
    showToast(t('这条版本选择已过期，请重新打开笔记核对。')); return false;
  };
  addAIMsg({
    body:'这篇笔记有两个不同的版本：屏幕上是本地草稿，数据库版本更新于 ' + c.updatedAt + '。用哪个？',
    actions:[
      {label:'保留本地草稿', onClick:() => { if(!valid()) return; resolved = true; state.workspaceConflict = false; setSavePhase('local'); saveAll(); addAIMsg({body:'继续用本地草稿，将同步到数据库。'}); }},
      {label:'用数据库版本', onClick:async() => {
        if(!valid()) return;
        if(!await setEditorHTML(c.dbHtml, '冲突切换到数据库版本', c.dbDocument)){ showToast(t('读取失败，本地草稿未同步，请重新打开笔记核对。')); return; }
        resolved = true; state.workspaceConflict = false;
        persistCurrentWorkspace(); setSavePhase('synced'); updateWatch();
        addAIMsg({body:'已切换到数据库版本。'});
      }},
    ],meta:{kind:'conflict_prompt'},skipLog:true,
  });
}

async function boot(){
  try{await loadPreferences();}catch(e){if(bridgeAvailable())showToast(e.message);}
  try{await loadModelConfig();}catch(e){if(bridgeAvailable())showToast(e.message);}
try{
  const fs = preference("fontsize");
  if(fs && fs >= FS_MIN && fs <= FS_MAX) applyFontSize(fs);
}catch(e){ dlogErr("boot", "字号恢复失败: " + e.message); }
loadNote();
try{await loadIdentity();}catch(e){ /* Editing remains available; settings can retry. */ }
await loadMemory();
await restoreWorkspaceForSession();
loadIdentity().catch(() => {}); /* 恢复出最终笔记后重读：名字/语气随笔记绑定 */
readNoteAgreement(state.noteUid);
state.collapsed=!!loadBubblePos().collapsed;
placeBubbleDefault();
updateWatch();
if(state.collapsed){ bubble.style.display = "none"; orb.style.display = "grid"; }
else { bubble.style.display = "flex"; orb.style.display = "none"; }
/* ---------- ProseMirror 主编辑器（唯一编辑器） ----------
   PM 是用户看到并交互的编辑器；旧 editor DOM 降级为隐藏数据容器，
   saveAll/toolSaveNote/buildSystemPrompt/九工具继续读它——镜像桥保证两边一致。 */
{
  const pmHost = document.createElement("div");
  pmHost.id = "pmHost";
  $(".page").append(pmHost);
  const script = document.createElement("script");
  script.src = "./alongside-pm.js";
  script.onload = () => {
    try{
      /* 契约版本探测：缺失/过旧只告警不硬失败（旧产物仍可启动，缺失的方法走各处已有守卫） */
      const PMV = window.__alongsidePM && window.__alongsidePM.contractVersion;
      if(!window.__alongsidePM || typeof PMV !== "number")
        console.warn("[PM] 编辑器契约无版本号（产物可能过旧），建议重建 alongside-pm.js");
      else if(PMV < 1)
        console.warn("[PM] 编辑器契约版本 " + PMV + " 低于宿主预期，部分功能可能不可用");
      // （旧 mdToPMConverter 注入已移除：岛内 mdToBlocks 链路自包含，该注入一直是被丢弃的空操作）
      window.pmView = window.__alongsidePM.createPMEditor(
        pmHost,
        editorSeed,
        { document:editorDocumentSeed, onReplaced: (replacedHtml) => {
            setEditorSeed(replacedHtml ?? workspaceHTML());
            state.workspaceRevision++;
            // 初始播种/全量替换不触发 onTransaction；等真实文档落地后再同步名称。
            updateWatch();
            window.dispatchEvent(new Event('alongside:ready'));
          },
          onTransaction: (tr) => {
            // PM doc 变化：blockId 修正、保存；编辑本身不触发 AI 发言。
            if (tr.docChanged) {
              state.workspaceRevision++;
              if(!tr.getMeta("alongside-remote") && !state.toolExecuting && !state.systemReplacing && state.generating && state.generationAbort && !state.generationAbort.signal.aborted){
                abortGeneration("工作区已变化，停止旧上下文回复");
                showToast(t("工作区已变化，已停止旧上下文回复"));
              }
              window.__alongsidePM.ensurePMBlockIds(window.pmView);   // 缺失/重复 blockId 修正
              let editSnapshot;
              if(!state.switchingWorkspace){
                updateWatch(); editSnapshot=saveAll();
              }
              /* 修订账本：用户手动编辑（工具/系统窗口由熔断旗拦下，remote 全量替换不在此记） */
              if(!tr.getMeta("alongside-remote")) onPossibleUserEdit(editSnapshot);
              /* 提案期守卫兜底：filterTransaction 若未拦住（高层 API 直改），检测到非涉及块变化立即恢复 */
              if(activeProposal && !tr.getMeta("alongside-remote")) enforceProposalGuard(tr);
            }
          } }
      );
      window.__alongsidePM.ensurePMBlockIds(window.pmView);   // 启动数据去重
      try{ applyTheme(currentTheme()); }catch(e){}
      try{ applyFocusPref(); }catch(e){}
      console.log("[PM] ProseMirror 主编辑器已启动，doc节点数:", window.pmView.state.doc.childCount);
      bindDragSelecting();
      window.pmView.focus();
      window.dispatchEvent(new Event('alongside:ready'));
    }catch(e){
      console.error("[PM] 启动失败:", e.message);
      pmHost.innerHTML = '<div style="padding:24px;color:var(--ink-3);font-size:14px">编辑器加载失败：' +
        esc(e.message) + '<br>请刷新页面重试；若持续失败，检查 alongside-pm.js 是否存在。</div>';
      showToast(t("编辑器加载失败，请刷新重试"));
    }
  };
  script.onerror = () => {
    console.error("[PM] 脚本加载失败");
    pmHost.innerHTML = '<div style="padding:24px;color:var(--ink-3);font-size:14px">编辑器脚本（alongside-pm.js）加载失败，请刷新重试。</div>';
    showToast(t("编辑器加载失败，请刷新重试"));
  };
  document.head.appendChild(script);
}
await restoreHistory();
/* 修订账本启动接线：播种期结束（此后 setEditorHTML/用户编辑开始入账），读取微状态 */
state.booted = true;
window.dispatchEvent(new Event('alongside:ready'));
loadAgentReadSeq();
refreshRevisionSeq();
// 库/本地版本冲突询问：等对话历史恢复完再出，避免淹没在恢复消息里
if(state._conflictPending){
  showWorkspaceConflict();
}
fitPlaceholderHeight();
}

window.addEventListener('alongside:session-switched',async event=>{
  const session=event.detail?.session;
  if(!session||session===state.session||state.switchingWorkspace)return;
  try{
    const res=await apiFetch('/api/notes/get',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({note_uid:state.noteUid})});
    const data=await res.json().catch(()=>({}));
    if(!res.ok||data.note?.session!==session)return;
    state.workspaceGeneration++;
    setSession(session);
    state.noteId=data.note.id;
    state.noteVersion=data.note.version;
    acceptPageIdentity(data.note);
    persistCurrentWorkspace();
    await restoreHistory({replace:true});
  }catch{}
});

export function startHost(){
  restorePersistentSession().then(boot).catch(e => {
    dlogErr("boot", "启动失败: " + (e && e.message || e));
    console.error("[boot] 启动失败:", e);
    showToast(t("启动出错，部分功能可能不可用，请刷新重试"));
  });
}
