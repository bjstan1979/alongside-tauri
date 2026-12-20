import {rememberWritingPlace} from './writing-place.js';
import * as editorAdapter from './editor-adapter.js';
// revisions: host-page module. See docs/host-modules.md for ownership and startup.
import { apiFetch } from './bridge.js';
import { dlogErr } from './logging.js';
import { activeProposal, blocksSignature, diffBlocks } from './proposals.js';
import { state, workspaceScope } from './state.js';
import { workspaceDocument } from './workspace.js';

/* ---------- 修订账本（生命周期一期）：归因铁律——agent 只在工具执行铁证下打标 ---------- *//* ---------- 修订账本（生命周期一期）：归因铁律——agent 只在工具执行铁证下打标 ---------- */
let revisionChain = Promise.resolve();

/* 块级差异也随调用冻结（与 md 同时刻取，切笔记不串账） */
function writeRevision({ origin, summary, tool_name, turn_id, request_id, noteUid, pageId, contentMd, contentDocument, blocksSig, source_message_id, session:revisionSession }){
  if(location.protocol === "file:") return;   // file:// 降级：账本不可达
  const uid = noteUid || state.noteUid;
  const session = revisionSession || state.session;
  const page=pageId||state.pageId;
  const scope = workspaceScope.capture();
  const document = contentDocument !== undefined ? contentDocument : (contentMd == null ? workspaceDocument() : null);
  if(!uid) return;
  /* 调用时就冻结正文；不能等网络队列轮到本项时再读 PM，否则切笔记会串账。 */
  let md;
  try{
    md = contentMd == null ? editorAdapter.getPM()?.docToMarkdown?.(editorAdapter.getView()) : String(contentMd);
  }catch(e){ dlogErr("revisions", "修订快照失败: " + (e && e.message || e)); return Promise.resolve(null); }
  if(typeof md !== "string"){
    dlogErr("revisions", "修订快照失败: 编辑器尚未就绪");
    return Promise.resolve(null);
  }
  /* 块签名同刻冻结；system=全量替换（代际切换）无块级意义记 null */
  let sig = blocksSig !== undefined ? blocksSig : null;
  if(blocksSig === undefined) try{ sig = blocksSignature(); }catch(e){}
  const blocks = origin === "system" ? null : diffBlocks(state.lastBlocks, sig);
  const run = async () => {
    try{
      const res = await apiFetch("/api/note-revisions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note_uid: uid,page_id:page, origin, summary, tool_name, turn_id, request_id, content_md: md, content_json:document, blocks, session, source_message_id }),
      });
      const d = await res.json().catch(() => null);
      if(!res.ok) throw new Error("HTTP " + res.status + (d?.error ? "：" + d.error : ""));
      /* 旧笔记的迟到响应不能污染当前笔记的微状态 N。 */
      if(scope.current() && state.noteUid === uid && d && d.revision_seq != null){
        state.revisionSeq = d.revision_seq;
        state.lastBlocks = sig;   // 推进签名基线（内容一致被 skipped 时推进无副作用）
        if(blocks && !d.skipped){
          for(const [act, arr] of [["改", blocks["改"]], ["增", blocks["增"]], ["删", blocks["删"]]])
            for(const x of arr) state.unreadBlockEvents.push({ seq: d.revision_seq, id: x.id, type: x.type, act, origin });
          if(state.unreadBlockEvents.length > 60) state.unreadBlockEvents = state.unreadBlockEvents.slice(-60);
        }
      }
      return d;
    }catch(e){ dlogErr("revisions", "修订写入失败: " + (e && e.message || e)); return null; }
  };
  const next = revisionChain.then(run, run);
  revisionChain = next.catch(() => null);
  return next;
}

function syncLastBlocks(){
  if(activeProposal || !editorAdapter.ready()) return;
  try{ state.lastBlocks = blocksSignature(); }catch(e){}
}

/* 刷新当前笔记的修订号（微状态 N）：启动与切换笔记后调用 */
async function refreshRevisionSeq(){
  if(location.protocol === "file:" || !state.noteUid) return;
  const uid = state.noteUid;
  const rev0 = state.workspaceRevision;
  const scope = workspaceScope.capture({lane:'revision-read'});
  try{
    const res = await apiFetch("/api/note-revisions?note_uid=" + encodeURIComponent(uid) + "&limit=1");
    if(!res.ok) return;
    const d = await res.json();
    if(scope.current()) state.revisionSeq = d.revisions?.[0]?.seq ?? 0;
  }catch(e){}
  /* 水合 agent 未读块事件（自 M 以来的 blocks_json）+ 重建块差异基线 */
  if(!scope.current()) return;
  state.unreadBlockEvents = [];
  if(state.agentReadSeq != null){
    try{
      const res2 = await apiFetch("/api/note-revisions?note_uid=" + encodeURIComponent(uid) + "&since_seq=" + state.agentReadSeq + "&limit=30");
      if(res2.ok){
        const d2 = await res2.json();
        if(!scope.current()) return;
        for(const rev of (d2.revisions || []).slice().reverse()){
          if(!rev.blocks_json || (rev.page_id||'page-1')!==state.pageId) continue;
          try{
            const bj = JSON.parse(rev.blocks_json);
            for(const [act, arr] of [["改", bj["改"]], ["增", bj["增"]], ["删", bj["删"]]])
              for(const x of (arr || [])) state.unreadBlockEvents.push({ seq: rev.seq, id: x.id, type: x.type, act, origin: rev.origin });
          }catch(e){}
        }
      }
    }catch(e){}
  }
  if(scope.current() && !activeProposal && (state.lastBlocks == null || state.workspaceRevision === rev0))
    syncLastBlocks();
}

/* agent 读取号 M：随 note_uid 持久化（跨刷新保持"未读修改数"正确） */
function agentReadSeqStore(){
  try{
    const saved = JSON.parse(localStorage.getItem("alongside.readSeq") || "null");
    if(saved?.schema === 2 && saved.notes && typeof saved.notes === "object") return saved.notes;
    /* 兼容一期最初的单笔记格式。 */
    if(saved?.note_uid && Number.isFinite(saved.seq)) return { [saved.note_uid]: saved.seq };
  }catch(e){}
  return {};
}

function loadAgentReadSeq(){
  const seq = agentReadSeqStore()[state.noteUid+(state.pageId==='page-1'?'':':'+state.pageId)];
  state.agentReadSeq = Number.isFinite(seq) ? seq : null;
}

function saveAgentReadSeq(seq){
  state.agentReadSeq = seq;
  try{
    const notes = agentReadSeqStore();
    notes[state.noteUid+(state.pageId==='page-1'?'':':'+state.pageId)] = seq;
    localStorage.setItem("alongside.readSeq", JSON.stringify({ schema: 2, notes }));
  }catch(e){}
}

/* 用户编辑合并：800ms 空闲成一条修订；note_uid 在变更时刻捕获（防切换竞态） */
let userEditTimer = null, userEditCtx = null;

function flushPendingUserRevision(){
  clearTimeout(userEditTimer); userEditTimer = null;
  const ctx = userEditCtx; userEditCtx = null;
  if(!ctx || !ctx.note_uid) return Promise.resolve(null);
  return writeRevision({ origin: "user", summary: "手动编辑", noteUid: ctx.note_uid,pageId:ctx.page_id, contentMd: ctx.content_md, contentDocument:ctx.document, blocksSig: ctx.blocksSig ?? blocksSignature(ctx.document.blocks), session:ctx.session });
}

function onPossibleUserEdit(snapshot){
  /* 提案预览期的编辑属于"未定稿"：不单独入 user 修订，随提案应用/撤销一并处置 */
  if(!state.booted || state.toolExecuting || state.systemReplacing || activeProposal) return;
  rememberWritingPlace();
  const current = snapshot?.noteUid===state.noteUid && snapshot?.pageId===state.pageId && snapshot?.session===state.session && typeof snapshot.md==='string' ? snapshot : null;
  const content_md = current ? current.md : editorAdapter.getPM().docToMarkdown(editorAdapter.getView());
  if(userEditCtx && (userEditCtx.note_uid !== state.noteUid || userEditCtx.page_id !== state.pageId || userEditCtx.session !== state.session))
    flushPendingUserRevision();
  let sig = null;
  // The envelope already owns an immutable document. Diff only the final keystroke.
  if(!current?.document?.blocks) sig = blocksSignature();
  userEditCtx = { note_uid: state.noteUid,page_id:state.pageId, session: state.session, content_md, document:current ? current.document : workspaceDocument(), blocksSig: sig };
  clearTimeout(userEditTimer);
  userEditTimer = setTimeout(flushPendingUserRevision, 800);
}

export { flushPendingUserRevision, loadAgentReadSeq, onPossibleUserEdit, refreshRevisionSeq, revisionChain, saveAgentReadSeq, syncLastBlocks, writeRevision };

export function clearPendingUserEdit(){ clearTimeout(userEditTimer); userEditTimer = null; userEditCtx = null; }

// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get revisionChain(){ return revisionChain; },
  get writeRevision(){ return writeRevision; },
  get refreshRevisionSeq(){ return refreshRevisionSeq; },
  get flushPendingUserRevision(){ return flushPendingUserRevision; },
});
