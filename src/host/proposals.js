import * as editorAdapter from './editor-adapter.js';
import {preference} from './preferences.js';
// proposals: host-page module. See docs/host-modules.md for ownership and startup.
import { el, showToast } from './dom.js';
import { writeRevision } from './revisions.js';
import { dbSaveTimer, saveAll, setEditorHTML, toolSaveNote, updateWatch, workspaceHTML } from './workspace.js';
import UI_STRUCTURE from './ui-structure.json';

/* ---------- 变更提案审阅流（工作区预览版）：agent 修改先以"提案"形态落在工作区里 ----------
   可视：笔记立刻呈现改完的样子（用户可读、可顺手再改）；上方浮提案条【应用】【撤销】。
   确认/保留 = 转正（入账为 agent 修订、落库）；撤销 = 整体回到提案前文档。
   放置超时、被新提案替代或全量替换都会先保留账本证据，避免 agent 内容被记成用户编辑。 */
const PROPOSAL_TTL = 5 * 60 * 1000;

let activeProposal = null;

// { agentSig, barEl, expiresAt, timer }
function proposalModeOn(){ return preference("review"); }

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

/* 撤销提案：整体回滚到提案前的完整文档（agent 与用户在预览期的修改一并撤销——用户语义：
   "回到 agent 和用户都没有修改的状态"）。beforeHtml 在提案建立时冻结。 */
async function undoProposalBlocks(p){
  return setEditorHTML(p.beforeHtml);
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
  bar.querySelector(".pb-blocks").addEventListener("click", () => { if(activeProposal) openBlockReview(activeProposal); });
  bar.querySelector(".pb-apply").addEventListener("click", applyProposal);
  bar.querySelector(".pb-undo").addEventListener("click", undoProposal);
  return bar;
}

function showProposalBar(p){
  const bar = ensureProposalBar();
  bar.querySelector(".pb-text").textContent = "并肩修改了笔记（预览中，可继续编辑）——满意就应用";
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
    if(!p) return;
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

function beginProposal({ agentSig, beforeSig, beforeHtml, summary, turnId, requestId, tool }){
  if(activeProposal) confirmProposal("applied_by_new");   // 上一提案尚未处理：视为接受（新提案建立在旧结果上）
  clearTimeout(dbSaveTimer);   // Do not let an old autosave persist the new, unreviewed preview.
  const p = { agentSig, beforeSig, beforeHtml: beforeHtml || workspaceHTML(), summary, turnId, requestId, tool, expiresAt: Date.now() + PROPOSAL_TTL, barEl: null };
  activeProposal = p;
  setEditGuard(p);
  showProposalBar(p);
  clearTimeout(p.timer);
  p.timer = setTimeout(() => { if(activeProposal === p) confirmProposal("timeout"); }, PROPOSAL_TTL);
}

/* 确认（含超时/被新提案替代的隐式确认）：转正入账 */
/* 应用：提案态转正——内容已在工作区（用户可能已续改），只需入账+落库+刷新微状态 */
async function applyProposal(){
  if(!activeProposal) return;
  confirmProposal("applied");
  saveAll(); updateWatch();
  await toolSaveNote(null, true);
  showToast("已应用并肩的修改");
}

function confirmProposal(reason, { skipSave } = {}){
  const p = activeProposal;
  if(!p) return;
  activeProposal = null;
  setEditGuard(null);
  hideProposalBar();
  clearTimeout(p.timer);
  /* Every path that keeps the preview must record agency. Otherwise the next
     user edit advances from this content and the ledger falsely calls the
     agent's text a manual user change. */
  const keptReason = reason === "timeout" ? "（提案超时保留）"
    : reason === "applied_by_new" ? "（被新修改替代时保留）"
    : reason === "superseded" ? "（全量替换前保留）"
    : reason === "autosave_kept" ? "（预览期间你继续编辑，自动保存前先入账）" : "";
  /* OCR：台账用真实来源工具名，不再硬编码 edit_workspace——否则 insert_image/
     insert_audio 的提案应用后会记成一条不属于它的 edit_workspace 修订。 */
  const recorded = writeRevision({ origin: "agent", tool_name: p.tool || "edit_workspace",
    summary: String(p.summary || "应用修改").split("\n")[0].slice(0, 110) + keptReason,
    turn_id: p.turnId, request_id: p.requestId });
  if(reason === "timeout") showToast("修改提案超时未处理，已保持当前内容，并按并肩修改记入来路");
  if(reason === "autosave_kept") showToast("预览期间你继续编辑，并肩的修改已按并肩改动记入来路并保存");
  /* toolSaveNote 路径传 skipSave：刚落库过，再 saveAll 会多出一次内容相同的空版本 */
  if(!skipSave) saveAll();
  return recorded;
}

/* 撤销：整体回到提案前文档；agent 与预览期用户续改一并消失。 */
async function undoProposal(){
  const p = activeProposal;
  if(!p) return;
  activeProposal = null;
  setEditGuard(null);
  hideProposalBar();
  clearTimeout(p.timer);
  /* 回滚未生效（setEditorHTML 拒绝/返回 false）时必须恢复提案态：否则 agent 预览无账留在正文、
   无守卫、无提案条，下一次用户编辑会把 agent 文本归因为手动编辑——正是本模块要防的 agency leak */
  try{
    const undone = await undoProposalBlocks(p);
    if(undone){ saveAll(); updateWatch(); await toolSaveNote(null, true); showToast("已撤销，笔记回到修改前"); return; }
    if(!activeProposal){ activeProposal = p; setEditGuard(p); showProposalBar(p); }
    showToast("撤销未生效，提案已恢复；可重试撤销或改用「应用」");
  }catch(e){
    if(!activeProposal){ activeProposal = p; setEditGuard(p); showProposalBar(p); }
    showToast("撤销失败：" + (e?.message || e) + "，提案已恢复，可重试");
  }
}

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
