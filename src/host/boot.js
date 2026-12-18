import * as editorAdapter from './editor-adapter.js';
import {loadPreferences,preference} from './preferences.js';
import {abortGeneration} from './generation.js';
import { loadModelConfig } from './model-config.js';
// boot: host-page module. See docs/host-modules.md for ownership and startup.
import { readNoteAgreement } from './agreement.js';
import { FS_MAX, FS_MIN, applyFocusPref, applyFontSize, applyTheme, currentTheme } from './appearance.js';
import { apiFetch, bridgeAvailable } from './bridge.js';
import { fitPlaceholderHeight, loadBubblePos, placeBubbleDefault, parkOrb } from './bubble.js';
import { $, bubble, esc, orb, showToast } from './dom.js';
import { t } from './i18n.js';
import { dlogErr } from './logging.js';
import { addAIMsg } from './messages.js';
import { activeProposal, enforceProposalGuard, hydrateCurrentProposal } from './proposals.js';
import {fetchNoteProposals} from './proposal-store.js';
import { loadAgentReadSeq, onPossibleUserEdit, refreshRevisionSeq, syncLastBlocks } from './revisions.js';
import { bindDragSelecting } from './selection.js';
import { restoreHistory, setSession } from './sessions.js';
import { loadMemory } from './settings.js';
import { loadIdentity } from './identity.js';
import { clearCurrentNoteEnvelope, createNoteUid, readCurrentNoteEnvelope, state, workspaceScope } from './state.js';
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

/* 把服务端指针重新对准实际展示的笔记：外来信封自愈时，restorePersistentSession
   已把指针改写成外来会话，这里修复回当前库；失败不影响恢复本身。 */
async function pointServerAt(note){
  try{
    await apiFetch("/api/session", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({ action:"set", session:note.session, note_uid:note.note_uid }) });
  }catch(e){ /* 指针修复是尽力而为 */ }
}

async function restoreWorkspaceForSession(){
  const scope = workspaceScope.capture();
  const envelope = readCurrentNoteEnvelope();
  /* 单笔记恢复核心：按 note_uid（或会话）取笔记并落编辑器，保留原有冲突判定。
     fresh=true 时跳过本地草稿冲突询问（用于自愈：草稿来自另一份库，不参与选边）。
     返回 {ok,status,error}，供外层区分“库内没有这篇/这一页”与其它失败。 */
  const applyNote = async (noteUid, pageId, { fresh = false } = {}) => {
    try{
      const res = await apiFetch("/api/notes/get", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify(noteUid ? { note_uid:noteUid, ...(pageId ? { page_id:pageId } : {}) } : { session:state.session }),
      });
      if(!res.ok){
        const out = await res.json().catch(() => ({}));
        return { ok:false, status:res.status, error:out.error || "" };
      }
      const { note } = await res.json();
      if(!note || !scope.current()) return { ok:false, status:0, error:"" };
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
    const baseMd = typeof envelope?.baseMd === 'string' ? envelope.baseMd : null;
    const canCompare = baseMd != null && localMd != null;
    /* Markdown omits structured props such as alignment. Without a JSON
       baseline, equal Markdown cannot safely resolve different documents. */
    const canReconcileMarkdown = canCompare && localMd.trim() !== dbMd.trim();
    const localDirty = canCompare && localMd.trim() !== baseMd.trim();
    const serverDirty = canCompare && dbMd.trim() !== baseMd.trim();
    const differ = envelope?.document && dbDocument
      ? !AlongsideCore.equal(AlongsideCore.document(envelope.document), dbDocument)
      : localMd != null ? localMd.trim() !== dbMd.trim() : norm(localHtml) !== norm(dbHtml);
    // Fetch independently of the local cache: durable proposals win over preview envelopes.
    const proposals=await fetchNoteProposals(note.note_uid);
    if(state.noteUid!==note.note_uid||state.pageId!==note.page_id)return {ok:false,status:0,error:'workspace-changed'};
    const pending=proposals.some(p=>p.page_id===state.pageId);
    if(!fresh && !envelope?.proposalPreview && !pending && localHtml && dbHtml && differ){
      /* baseMd is the content this browser last wrote/acknowledged. It separates
         an unsaved local draft from a newer server revision. Server wins when only
         the database moved; the local draft wins and autosaves when only it moved. */
      if(canReconcileMarkdown && !localDirty){
        dlogErr("restore", "服务端版本更新，本地无未保存修改，直接采用库内版本：" + note.title);
      }else if(canReconcileMarkdown && localDirty && !serverDirty){
        state.syncedMd = baseMd;
        state.syncedVersion = note.version || 1;
        persistCurrentWorkspace(workspaceHTML(), localMd, envelope?.document);
        setSavePhase('local');
        updateWatch();
        saveAll();
        dlogErr("restore", "保留本地未保存草稿，基线之后服务端未变化：" + note.title);
        return {ok:true, note};
      }else{
        const remoteTitle = note.note_title || note.title;
        dlogErr("restore", "库内笔记与本地草稿不一致，等待用户选择：库=" + remoteTitle + " 本地=" + (state.bookTitle || NOTE_NAME));
        // 对话流此时可能还没恢复历史——挂起，boot 在 restoreHistory 完成后统一询问
        state._conflictPending = { noteTitle: remoteTitle, updatedAt: note.updated_at || "?", dbHtml, dbMd, dbVersion: note.version || 1, dbDocument, scope:workspaceScope.capture() };
        state.workspaceConflict = true;
        setSavePhase('conflict', t('本地草稿与数据库不同，请在对话中选择要保留的版本。'));
        setTimeout(() => {
          if(!state._conflictPending) return;   // 已由 boot 在历史恢复后处理
          showWorkspaceConflict();
        }, 1500);
        return { ok:false, status:0, error:"conflict-pending" };   // 默认先保持本地（现状），用户可一键切换
      }
    }
    await setEditorHTML(dbHtml || mdToNoteHTMLSafe(note.content_md || ""), "恢复会话工作区", dbDocument);
    state.syncedMd = dbMd;
    state.syncedVersion = note.version || 1;
    persistCurrentWorkspace(workspaceHTML(), dbMd, dbDocument);
    setSavePhase('synced');
    updateWatch();
    return { ok:true, note };
  }catch(e){
    if(scope.current()){
      state.persistenceBlocked='数据库或提案读取失败，请重新打开笔记后保存。';
      setSavePhase('error', t('暂时无法读取数据库：') + e.message);
    }
    return { ok:false, status:0, error:e.message };
  }
  };

  const first = await applyNote(state.noteUid, envelope?.noteUid===state.noteUid ? (envelope.pageId||'page-1') : undefined);
  if(first.ok){
    if(envelope) await pointServerAt(first.note);   /* 信封路径：恢复成功后再对齐服务端指针 */
    return true;
  }
  /* 外来信封自愈：信封指向的笔记/页不在当前库（典型：桌面端口漂移后本地草稿来自
     另一份桥接库，或该页已在别处被删）。丢弃信封改开库内笔记，避免“打开旧草稿 +
     保存 404”死局；服务端指针同步修复。
     只对确曾保存过的笔记（信封带服务端 id/version）自愈；从未保存过的纯本地草稿
     （id/version 均空）拿新 UID 查 404 是预期，不能据此加载库内无关笔记覆盖本地内容。 */
  const envelopeEverSaved = envelope && (envelope.id != null || envelope.version != null);
  if(envelope && envelopeEverSaved && first.status === 404){
    let healed = null;
    if(first.error.includes("笔记不存在")){
      try{
        const list = await apiFetch("/api/notes");
        const data = list.ok ? await list.json() : { notes:[] };
        const target = data.notes && data.notes[0];   /* 列表按 updated_at 倒序，首项即最近笔记 */
        if(target) healed = await applyNote(target.note_uid, undefined, { fresh:true });
      }catch(e){ /* 列表失败则维持现状 */ }
    }else{   /* 笔记在但页不在：同一笔记改开当前页 */
      healed = await applyNote(state.noteUid, undefined, { fresh:true });
    }
    if(healed && healed.ok){
      clearCurrentNoteEnvelope();
      await pointServerAt(healed.note);
      dlogErr("restore", "信封指向的笔记不在此库（" + first.error + "），已改开库内笔记");
      if(bridgeAvailable()) showToast(t("本地草稿指向的笔记不在此工作区，已改为打开库内最近的笔记。"));
      return true;
    }
  }
  return false;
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
        state.syncedMd = c.dbMd; state.syncedVersion = c.dbVersion;
        persistCurrentWorkspace(workspaceHTML(), c.dbMd, c.dbDocument); setSavePhase('synced'); updateWatch();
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
if(state.collapsed){ bubble.style.display = "none"; orb.style.display = "grid"; parkOrb(); }   // 收起启动：泊位到顶栏马克笔左侧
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
  script.onload = async () => {
    try{
      /* 契约版本探测：缺失/过旧只告警不硬失败（旧产物仍可启动，缺失的方法走各处已有守卫） */
      const PMV = editorAdapter.contractVersion();
      const contract = editorAdapter.validateContract();
      if(!editorAdapter.getPM() || typeof PMV !== "number")
        console.warn("[PM] 编辑器契约无版本号（产物可能过旧），建议重建 alongside-pm.js");
      else if(!contract.ok)
        console.warn("[PM] 编辑器契约不匹配：" + JSON.stringify(contract) + "，部分功能可能不可用");
      else if(PMV < 1)
        console.warn("[PM] 编辑器契约版本 " + PMV + " 低于宿主预期，部分功能可能不可用");
      // （旧 mdToPMConverter 注入已移除：岛内 mdToBlocks 链路自包含，该注入一直是被丢弃的空操作）
      editorAdapter.setView(editorAdapter.getPM().createPMEditor(
        pmHost,
        editorSeed,
        { document:editorDocumentSeed, onReplaced: (replacedHtml) => {
            setEditorSeed(replacedHtml ?? workspaceHTML());
            state.workspaceRevision++;
            if(!activeProposal) syncLastBlocks();
            // 初始播种/全量替换不触发 onTransaction；等真实文档落地后再同步名称。
            updateWatch();
            window.dispatchEvent(new Event('alongside:ready'));
          },
          onTransaction: (tr) => {
            // PM doc 变化：blockId 修正、保存；编辑本身不触发 AI 发言。
            if (tr.docChanged) {
              state.workspaceRevision++;
              /* 2026-10-08 用户反馈改为锁定策略：generating 期间正文已被
                 setWorkspaceLocked(true) 锁住（用户编辑进不来），不再中断生成。
                 本兜底仅在锁定失效（isEditable 设置失败/高层 API 直改）时触发。 */
              /* 锁失效兜底（2026-10-09 建议工程#1 收敛注记）：
                 判定矩阵记录于 permissions.js（abort_stale_on_edit），此处按矩阵内联展开。
                 不直接调 can()：onTransaction 是每次事务的热路径，经跨模块函数调用后
                 实测 review-staged-save 场景流式消费异常（chunks=0，机制未定位），
                 内联等价写法稳定——两处必须保持同步，矩阵变更时一并修改。 */
              { const g={remote:!!tr.getMeta("alongside-remote"),toolExecuting:state.toolExecuting,systemReplacing:state.systemReplacing,
                 generating:state.generating,hasGenerationAbort:!!state.generationAbort,generationAbortAborted:!!(state.generationAbort&&state.generationAbort.signal.aborted),
                 workspaceLocked:!!editorAdapter.getPM()?.isWorkspaceLocked?.()};
                if(!(g.remote||g.toolExecuting||g.systemReplacing||!g.generating||!g.hasGenerationAbort||g.generationAbortAborted||g.workspaceLocked)){
                abortGeneration("工作区已变化，停止旧上下文回复");
                showToast(t("工作区已变化，已停止旧上下文回复"));
              } }
              editorAdapter.getPM().ensurePMBlockIds(editorAdapter.getView());   // 缺失/重复 blockId 修正
              let editSnapshot;
              if(!state.switchingWorkspace){
                updateWatch(); editSnapshot=saveAll();
              }
              /* 修订账本：用户手动编辑（工具/系统窗口由熔断旗拦下，remote 全量替换不在此记） */
              if(!tr.getMeta("alongside-remote")) onPossibleUserEdit(editSnapshot);
              document.dispatchEvent(new Event("alongside:workspace-revision"));
              /* 提案期守卫兜底：filterTransaction 若未拦住（高层 API 直改），检测到非涉及块变化立即恢复 */
              if(activeProposal && !tr.getMeta("alongside-remote")) enforceProposalGuard(tr);
            }
          } }
      ));
      editorAdapter.settle().then(ok => {
        if(ok && !activeProposal && state.lastBlocks == null) syncLastBlocks();
      }).catch(() => {});
      editorAdapter.getPM().ensurePMBlockIds(editorAdapter.getView());   // 启动数据去重
      try{ applyTheme(currentTheme()); }catch(e){}
      try{ applyFocusPref(); }catch(e){}
      console.log("[PM] ProseMirror 主编辑器已启动，doc节点数:", editorAdapter.getView().state.doc.childCount);
      bindDragSelecting();
      editorAdapter.getView().focus();
      try{await hydrateCurrentProposal();}
      catch(e){
        state.persistenceBlocked='待审阅草稿读取失败，请重新打开笔记后保存。';
        setSavePhase('error',e.message);showToast('待审阅草稿载入失败：'+e.message);
      }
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
