import * as editorAdapter from './editor-adapter.js';
import {preference} from './preferences.js';
// proposals: host-page module. See docs/host-modules.md for ownership and startup.
import { el, showToast } from './dom.js';
import {state} from './state.js';
import {flushPendingUserRevision,revisionChain} from './revisions.js';
import {assertProposalOwner, proposalOwner, captureProposalDraft, fetchNoteProposals, fetchOfficialPage, forgetProposal, pageSnapshot, pendingProposalPages, persistProposal, proposalIdentity, proposalIsCurrent, proposalRequest} from './proposal-store.js';
import { commitWorkspace, dbSaveTimer, noteDocument, saveAll, setEditorHTML, toolSaveNote, updateWatch } from './workspace.js';
import UI_STRUCTURE from './ui-structure.json';

// Current-page facade over the durable, multi-page proposal store.
let activeProposal = null;

// Review facade carries baseline/draft signatures, durable identity and UI state.
function proposalModeOn(){ return !!activeProposal || pendingProposalPages().length > 0 || preference("review"); }

const BLOCK_TYPE_LABEL = { table: "表格", image: "图片", heading: "标题", paragraph: "段落", bulletListItem: "列表",
  numberedListItem: "有序列表", checkListItem: "清单", quote: "引用", codeBlock: "代码", diagram: "图表", mindmap: "导图" };

function blocksSignature(doc = editorAdapter.getBN().getDocument(), includeRaw = false){
  const inlineText = c => Array.isArray(c) ? c.map(x => x.text ?? inlineText(x.content)).join("") : "";
  const textOf = b => {
    const c = b.content;
    if(Array.isArray(c)) return inlineText(c);
    if(c && typeof c === "object" && Array.isArray(c.rows))   // 表格：行/单元格文本拼一行（content 是对象不是数组——一期半实测坑）
      return c.rows.map(r => (r.cells || []).map(cell => Array.isArray(cell.content) ? cell.content.map(t => t.text || "").join("") : "").join(" / ")).join(" ⏎ ");
    if(typeof c === "string") return c;   // diagram/mindmap 源码
    return "";
  };
  const out = [];
  for(let i = 0; i < doc.length; i++){
    const b = doc[i];
    if(b.type === "paragraph" && i === doc.length - 1 && !textOf(b).trim()) continue;   // 文末空段
    // Only the display excerpt is truncated; permissions compare full structure.
    out.push({ id: b.id, type: b.type, text: textOf(b).slice(0, 400), signature: JSON.stringify(b),
      ...(includeRaw ? {raw:JSON.parse(JSON.stringify(b))} : {}) });
  }
  return out;
}

function diffBlocks(prev, next){
  if(!prev || !next) return null;
  const prevMap = new Map(prev.map(b => [b.id, b]));
  const nextMap = new Map(next.map(b => [b.id, b]));
  const out = { "改": [], "增": [], "删": [] };
  for(const b of next){
    const p = prevMap.get(b.id);
    if(!p) out["增"].push({ id: b.id, type: b.type, after: b.text });
    else if(p.text !== b.text || p.type !== b.type || (p.signature != null && b.signature != null && p.signature !== b.signature)) out["改"].push({ id: b.id, type: b.type, before: p.text, after: b.text });
  }
  for(const b of prev){
    if(!nextMap.has(b.id)) out["删"].push({ id: b.id, type: b.type, before: b.text });
  }
  return out;
}

function ensureProposalBar(){
  let bar = document.getElementById("proposalBar");
  if(bar) return bar;
  bar = document.createElement("div");
  bar.id = "proposalBar";
  /* 按钮组从 ui-structure.json 构建：结构预期与回归断言同源（改按钮先改那个文件） */
  bar.innerHTML =
    '<span class="pb-text"></span>' +
    '<span class="pb-acts">' +
    UI_STRUCTURE.proposalBarActions.map(a => '<button class="' + a.id + '">' + a.label + '</button>').join("") +
    "</span>";
  document.body.appendChild(bar);
  document.addEventListener('alongside:generation',()=>{if(activeProposal)showProposalBar(activeProposal);});
  bar.querySelector(".pb-blocks").addEventListener("click", () => { if(activeProposal) openBlockReview(activeProposal); });
  bar.querySelector(".pb-apply").addEventListener("click", () => applyProposal().catch(e=>showToast(e.message)));
  bar.querySelector(".pb-undo").addEventListener("click", () => undoProposal().catch(e=>showToast(e.message)));
  return bar;
}

function showProposalBar(p){
  const bar = ensureProposalBar();
  bar.querySelector(".pb-text").textContent = "当前页待审阅 · 本笔记共 " + pendingProposalPages().length + " 页待审阅——满意就应用";
  bar.querySelector(".pb-apply").disabled = !!state.generating || !!p.reviewing;
  bar.querySelector('.pb-blocks').disabled=!!state.generating||!!p.reviewing;
  if(state.generating)document.getElementById('blockReviewDialog')?.remove();
  bar.classList.add("show");
  p.barEl = bar;
}

/* 结构操作（如删除页）复用同一条提案条做应用/撤销确认：与内容提案同一交互形态，不另搞弹窗。
   前提：调用方已确保当前无内容提案（activeProposal 为空）。超时视为撤销，避免工具无限等待。 */
function requestBarConfirm(text, { timeoutMs = 120 * 1000, signal } = {}){
  if(activeProposal) return Promise.resolve(false);
  if(signal?.aborted) return Promise.resolve(false);
  const bar = ensureProposalBar();
  return new Promise(resolve => {
    let timer = 0;
    const done = v => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      bar.querySelector(".pb-apply").removeEventListener("click", onApply);
      bar.querySelector(".pb-undo").removeEventListener("click", onUndo);
      bar.classList.remove("show");
      resolve(v);
    };
    const onApply = () => done(true);
    const onUndo = () => done(false);
    const onAbort = () => done(false);
    bar.querySelector(".pb-apply").addEventListener("click", onApply);
    bar.querySelector(".pb-undo").addEventListener("click", onUndo);
    signal?.addEventListener('abort', onAbort, {once:true});
    timer = setTimeout(() => done(false), timeoutMs);
    bar.querySelector(".pb-text").textContent = text;
    bar.querySelector('.pb-apply').disabled=false;
    bar.classList.add("show");
  });
}

function hideProposalBar(){ const bar = document.getElementById("proposalBar"); if(bar) bar.classList.remove("show"); }

/* 提案守卫兜底：事务后检测。非涉及块结构变化 → 用事务前完整块回写（乐观恢复）。
   注意：这里只能"改回来"而不是"拒绝"——真正的拦截靠 island 的 filterTransaction，
   本函数是高层 API 绕过时的最后防线。 */
function enforceProposalGuard(tr){
  try{
    const p = activeProposal;
    if(!p || state.toolExecuting || state.systemReplacing) return;
    const allowed = window.__alongsideEditGuard && window.__alongsideEditGuard.allowedIds;
    if(!allowed) return;
    const doc = editorAdapter.getBN().getDocument();
    for(const b of doc){
      if(allowed.has(b.id)) continue;
      const before = p.beforeSig.find(x => x.id === b.id);
      if(before?.raw && before.signature !== JSON.stringify(b)){
        const blk = editorAdapter.getBN()._editor.document.find(x => x.id === b.id);
        if(blk) editorAdapter.getBN()._editor.updateBlock(blk, before.raw);
      }
    }
  }catch(e){}
}

/* 提案期编辑守卫：只允许改 agent 实际动过的块（增+改；删的块已不在文档）。
   允许集 = 差集（diffBlocks 结果）的块 id，不是 agentSig 全集——后者含未动的块。 */
function setEditGuard(p){
  try{
    const g = window.__alongsideEditGuard;
    if(!g) return;
    if(!p){ g.allowedIds = null; g.active = false; }
    else{
      const ids = new Set();
      const d = diffBlocks(p.beforeSig, p.agentSig) || { "改": [], "增": [], "删": [] };
      for(const x of d["改"]) ids.add(x.id);
      for(const x of d["增"]) ids.add(x.id);
      /* island 的 active setter 会把当前 allowedIds 一起写进插件状态，故先放允许集。 */
      g.allowedIds = ids; g.active = true;
      p.allowedIds = ids;   // 逐块审阅还原后在此集合上增删，恢复守卫时同住
    }
  }catch(e){}
}

export async function prepareProposalMutation(){
  clearTimeout(dbSaveTimer);
  restoreProposalGuard();
  if(!proposalModeOn())return null;
  const owner=proposalOwner();
  if(activeProposal){
    if(activeProposal.reviewing)throw new Error('正在审阅提案，请稍后编辑。');
    await stageCurrentProposal(); return activeProposal;
  }
  // Freeze user edits before the first tool mutation; then read exact stored bytes.
  const identity=proposalIdentity(), generation=state.workspaceGeneration;
  await flushPendingUserRevision();await revisionChain;
  const saved=await toolSaveNote(null,true);
  if(!/^已(保存|更新)/.test(saved))throw new Error(saved);
  if(!proposalIsCurrent(identity)||generation!==state.workspaceGeneration)throw new Error('工作区已变化，请重新读取后编辑。');
  const note=await fetchOfficialPage(identity);
  assertProposalOwner(owner);
  if(!proposalIsCurrent(identity)||generation!==state.workspaceGeneration)throw new Error('工作区已变化，请重新读取后编辑。');
  const proposals=await fetchNoteProposals(identity.note_uid);
  if(!proposalIsCurrent(identity)||generation!==state.workspaceGeneration)throw new Error('工作区已变化，请重新读取后编辑。');
  const existing=proposals.find(p=>p.page_id===identity.page_id);
  if(existing){ await hydrateCurrentProposal(proposals); return activeProposal; }
  const p={...identity,owner,base:pageSnapshot(note),beforeSig:blocksSignature(noteDocument(note)?.blocks||editorAdapter.getBN().getDocument(),true),
    agentSig:blocksSignature(undefined,true),metadata:{},beforeHtml:note.content_html};
  // Install facade before awaiting so transactions/autosave cannot promote this preview.
  activeProposal=p;
  try{await persistProposal(p,captureProposalDraft());}
  catch(e){showProposalBar(p);restoreProposalGuard();throw e;}
  restoreProposalGuard();showProposalBar(p);return p;
}
export function suspendProposalGuard(){ setEditGuard(null); }
export function restoreProposalGuard(){
  if(activeProposal && activeProposal.owner!==proposalOwner()){
    activeProposal=null;hideProposalBar();state.persistenceBlocked='登录身份已变化，请重新打开笔记。';
  }
  setEditGuard(activeProposal);
}
async function beginProposal({agentSig,beforeSig,beforeHtml,summary,turnId,requestId,tool}){
  const p=activeProposal;
  if(!p||!proposalIsCurrent(p))throw new Error('修改前须先准备提案。');
  p.beforeSig=p.beforeSig||beforeSig;
  p.beforeHtml=p.base.content_html||beforeHtml;
  p.agentSig=blocksSignature(undefined,true);
  p.metadata={summary,tool_name:tool,turn_id:turnId,request_id:requestId};
  await persistProposal(p,captureProposalDraft(),p.metadata);
  if(activeProposal===p&&proposalIsCurrent(p)){restoreProposalGuard();showProposalBar(p);}
}
export async function stageCurrentProposal(){
  const p=activeProposal;if(!p)return null;
  assertProposalOwner(p.owner);
  if(!proposalIsCurrent(p))throw new Error('提案身份已变化，未保存到其他页。');
  await persistProposal(p,captureProposalDraft());
  if(activeProposal===p&&proposalIsCurrent(p))showProposalBar(p);
  return '已暂存当前页修改，等待应用或撤销（尚未写入正式笔记）。';
}
export async function parkCurrentProposal(){
  const p=activeProposal;if(!p)return null;
  if(p.reviewing)throw new Error('正在审阅提案，请稍后切换。');
  await stageCurrentProposal();
  if(activeProposal===p){activeProposal=null;setEditGuard(null);hideProposalBar();document.getElementById('blockReviewDialog')?.remove();}
  return p;
}
export function resumeProposal(p){
  if(p&&proposalIsCurrent(p)){activeProposal=p;restoreProposalGuard();showProposalBar(p);}
}
export async function hydrateCurrentProposal(known){
  const identity=proposalIdentity(),generation=state.workspaceGeneration,owner=proposalOwner();
  const proposals=known||(state.noteId!=null?await fetchNoteProposals(identity.note_uid):[]);
  assertProposalOwner(owner);
  if(!proposalIsCurrent(identity)||generation!==state.workspaceGeneration)return false;
  const p=proposals.find(p=>p.page_id===identity.page_id);
  if(!p){document.dispatchEvent(new Event('alongside:proposals'));return true;}
  p.owner=owner;
  p.beforeSig=blocksSignature(AlongsideCore.document(p.base.content_json)?.blocks||[],true);
  p.agentSig=blocksSignature(AlongsideCore.document(p.draft.content_json)?.blocks||[],true);
  p.beforeHtml=p.base.content_html;
  activeProposal=p;setEditGuard(null);
  try{
    if(!await setEditorHTML(p.draft.content_html,null,p.draft.content_json))throw new Error('待审阅草稿载入失败');
    if(!proposalIsCurrent(p)||generation!==state.workspaceGeneration)return false;
    state.persistenceBlocked=null;
    restoreProposalGuard();showProposalBar(p);updateWatch();
    document.dispatchEvent(new Event('alongside:proposals'));return true;
  }catch(e){if(activeProposal===p){restoreProposalGuard();showProposalBar(p);}throw e;}
}
// Compatibility callers (settings/old plugins) may never silently apply content.
function confirmProposal(){ return false; }
async function finishProposal(action){
  const p=activeProposal;if(!p||p.reviewing)return;
  if(state.switchingWorkspace||state.turningPage)throw new Error('正在切换页面，请稍后审阅。');
  if(state.generating)throw new Error('请等回复结束或停止生成，再审阅修改。');
  p.reviewing=true;showProposalBar(p);
  const host=document.getElementById('pmHost'),wasInert=host?.inert;
  if(host)host.inert=true;
  try{
    if(action==='apply')await stageCurrentProposal();
    else{
      await p.saveChain;
      if(!p.proposal_id)await stageCurrentProposal();
    }
    if(activeProposal!==p||!proposalIsCurrent(p))throw new Error('工作区已变化，请在原页审阅提案。');
    const result=await proposalRequest(null,{action,note_uid:p.note_uid,page_id:p.page_id,
      proposal_id:p.proposal_id,expected_proposal_version:p.proposal_version});
    assertProposalOwner(p.owner);
    forgetProposal(p);
    if(activeProposal!==p||!proposalIsCurrent(p))return;
    activeProposal=null;setEditGuard(null);hideProposalBar();
    if(!await commitWorkspace({...result.note,skipRevision:true},result.note.content_html||mdToNoteHTMLSafe(result.note.content_md||'')))
      throw new Error('操作已保存，但编辑器载入失败，请重新打开笔记。');
    showToast(action==='apply'?'已应用并肩的修改':'已撤销提案，恢复当前正式笔记');
  }finally{p.reviewing=false;if(host)host.inert=wasInert;if(activeProposal===p)showProposalBar(p);}
}
async function applyProposal(){return finishProposal('apply');}
async function undoProposal(){return finishProposal('discard');}

/* ---------- 逐块审阅：提案条「逐块」打开，每条 agent 变更单独还原/保留 ----------
   还原此段 = 只把这一块回到提案前状态（改→updateBlock 回原文；增→删除该块；
   删→按提案前邻居把原文插回）。还原时新块 id 不在编辑守卫允许集，须临时解除
   守卫，结束后按 p.allowedIds（随还原增删）恢复。保留 = 不动，等整条应用/撤销。 */
function withGuardSuspended(p, fn){
  const g = window.__alongsideEditGuard;
  const was = g ? g.active : false;
  if(g) g.active = false;
  try{ return fn(); }
  finally{
    if(g && was && p.allowedIds){ g.allowedIds = p.allowedIds; g.active = true; }
  }
}
async function revertEntry(p, kind, entry){
  if(activeProposal!==p||!proposalIsCurrent(p)||state.generating||state.switchingWorkspace||state.turningPage||p.reviewing)return false;
  const ed = editorAdapter.getBN()?._editor;
  if(!ed) return false;
  const before = p.beforeSig.find(x => x.id === entry.id);
  if(kind === "增"){
    const ok = withGuardSuspended(p, () => { try{ return editorAdapter.getBN().deleteBlock(entry.id); }catch(e){ return false; } });
    if(ok && p.allowedIds) p.allowedIds.delete(entry.id);
    return ok;
  }
  if(kind === "改"){
    const blk = ed.document.find(x => x.id === entry.id);
    if(!blk || !before?.raw) return false;
    const ok = withGuardSuspended(p, () => { try{ ed.updateBlock(blk, before.raw); return true; }catch(e){ return false; } });
    return ok;
  }
  /* 删：按提案前的左右邻居把原文插回；两个邻居都没了就接到文末 */
  const raw = before?.raw;
  if(!raw) return false;
  const doc = editorAdapter.getBN().getDocument();
  const idx = p.beforeSig.findIndex(x => x.id === entry.id);
  let inserted = null;
  const ok = withGuardSuspended(p, () => {
    try{
      for(let i = idx - 1; i >= 0 && !inserted; i--){
        const ref = doc.find(b => b.id === p.beforeSig[i].id);
        if(ref) inserted = editorAdapter.getBN().insertBlocks([JSON.parse(JSON.stringify(raw))], ref, "after");
      }
      for(let i = idx + 1; i < p.beforeSig.length && !inserted; i++){
        const ref = doc.find(b => b.id === p.beforeSig[i].id);
        if(ref) inserted = editorAdapter.getBN().insertBlocks([JSON.parse(JSON.stringify(raw))], ref, "before");
      }
      if(!inserted) inserted = editorAdapter.getBN().insertBlocks([JSON.parse(JSON.stringify(raw))], doc[doc.length - 1], "after");
    }catch(e){ inserted = null; }
    return !!inserted;
  });
  if(ok && inserted?.[0]?.id && p.allowedIds) p.allowedIds.add(inserted[0].id);
  return ok;
}
function openBlockReview(p){
  if(activeProposal!==p||!proposalIsCurrent(p)||state.generating||p.reviewing)return;
  document.getElementById("blockReviewDialog")?.remove();
  const diff = diffBlocks(p.beforeSig, p.agentSig) || { "改": [], "增": [], "删": [] };
  const d = el("dialog", "block-review-dialog");
  d.id = "blockReviewDialog";
  const head = el("header", "br-head");
  head.append(el("h2", "", "逐块审阅"));
  const close = el("button", "br-close", "完成");
  close.type = "button";
  head.append(close);
  d.append(head);
  d.append(el("p", "br-hint", "逐段还原并肩的改动，或保留以待整体应用。还原只影响对应段落；整篇的应用与撤销仍用提案条。"));
  const list = el("div", "br-list");
  let total = 0, reverted = 0;
  const state = new Map();   // entry.id -> 还原与否（同一 id 只会出现一次）
  for(const [kind, label] of [["改", "改了"], ["增", "新增了"], ["删", "删除了"]]){
    for(const entry of diff[kind]){
      total++;
      const row = el("div", "br-row");
      row.append(el("span", "br-kind", label + (BLOCK_TYPE_LABEL[entry.type] || entry.type)));
      const text = el("div", "br-text");
      if(kind === "改"){
        text.append(el("del", "", entry.before || ""), el("span", "br-arrow", " → "), el("ins", "", entry.after || ""));
      }else if(kind === "增") text.append(el("ins", "", entry.after || ""));
      else text.append(el("del", "", entry.before || ""));
      row.append(text);
      const act = el("button", "br-revert", "还原此段");
      act.type = "button";
      act.addEventListener("click", async () => {
        /* 同一块只允许还原一次（2026-10-09 次生修复）：重复点击曾让「改」重复
           reverted++（提前触发「全部已还原」）、「删」把同块再次插回正文造成重复。 */
        if(state.get(entry.id)) return;
        act.disabled = true;
        try{
          const ok = await revertEntry(p, kind, entry);
          if(ok){
            state.set(entry.id, true);
            reverted++;
            act.textContent = "已还原";
            row.classList.add("br-done");
            saveAll(); updateWatch();
            if(reverted === total) hint.textContent = "全部段落已还原：可用提案条「撤销」整体收回，或「应用」入账（无变化时不会产生多余修订）。";
            return;   // 已还原的按钮保持禁用，不再进入 finally 重新启用
          }
        }finally{ act.disabled = false; }
      });
      row.append(act);
      list.append(row);
    }
  }
  d.append(list);
  const hint = el("p", "br-hint", total ? "" : "这一轮没有产生正文变化。");
  d.append(hint);
  d.append(el("p", "br-hint", "预览期间你也可以直接在正文里继续修改被允许的段落。"));
  close.addEventListener("click", () => d.close());
  d.addEventListener("cancel", e => e.preventDefault());
  d.addEventListener("close", () => d.remove());
  document.body.append(d);
  d.showModal();
}

export { BLOCK_TYPE_LABEL, activeProposal, beginProposal, blocksSignature, confirmProposal, diffBlocks, enforceProposalGuard, openBlockReview, proposalModeOn, requestBarConfirm, revertEntry };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get activeProposal(){ return activeProposal; },
  get blocksSignature(){ return blocksSignature; },
  get beginProposal(){ return beginProposal; },
  get applyProposal(){ return applyProposal; },
  get confirmProposal(){ return confirmProposal; },
  get undoProposal(){ return undoProposal; },
  openBlockReview,
  revertEntry,
});

// Generation state is owned elsewhere; observe it without enabling apply mid-stream.
setInterval(()=>{
  if(activeProposal?.owner!==undefined && activeProposal.owner!==proposalOwner())restoreProposalGuard();
  if(activeProposal)showProposalBar(activeProposal);
},500);
