import {preference} from './preferences.js';
// proposals: host-page module. See docs/host-modules.md for ownership and startup.
import { showToast } from './dom.js';
import { writeRevision } from './revisions.js';
import { dbSaveTimer, saveAll, setEditorHTML, toolSaveNote, updateWatch, workspaceHTML } from './workspace.js';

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

function blocksSignature(doc = window.__alongsideBN.getDocument(), includeRaw = false){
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
  bar.innerHTML =
    '<span class="pb-text"></span>' +
    '<span class="pb-acts">' +
    '<button class="pb-apply">应用</button>' +
    '<button class="pb-undo">撤销</button>' +
    "</span>";
  document.body.appendChild(bar);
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
    const doc = window.__alongsideBN.getDocument();
    for(const b of doc){
      if(allowed.has(b.id)) continue;
      const before = p.beforeSig.find(x => x.id === b.id);
      if(before?.raw && before.signature !== JSON.stringify(b)){
        const blk = window.__alongsideBN._editor.document.find(x => x.id === b.id);
        if(blk) window.__alongsideBN._editor.updateBlock(blk, before.raw);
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
    }
  }catch(e){}
}

function beginProposal({ agentSig, beforeSig, beforeHtml, summary, turnId, requestId }){
  if(activeProposal) confirmProposal("applied_by_new");   // 上一提案尚未处理：视为接受（新提案建立在旧结果上）
  clearTimeout(dbSaveTimer);   // Do not let an old autosave persist the new, unreviewed preview.
  const p = { agentSig, beforeSig, beforeHtml: beforeHtml || workspaceHTML(), summary, turnId, requestId, expiresAt: Date.now() + PROPOSAL_TTL, barEl: null };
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

function confirmProposal(reason){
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
    : reason === "superseded" ? "（全量替换前保留）" : "";
  const recorded = writeRevision({ origin: "agent", tool_name: "edit_workspace",
    summary: String(p.summary || "应用修改").split("\n")[0].slice(0, 110) + keptReason,
    turn_id: p.turnId, request_id: p.requestId });
  if(reason === "timeout") showToast("修改提案超时未处理，已保持当前内容，并按并肩修改记入来路");
  saveAll();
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
  const undone = await undoProposalBlocks(p);
  saveAll(); updateWatch();
  await toolSaveNote(null, true);
  showToast(undone ? "已撤销，笔记回到修改前" : "撤销失败，当前内容保持不变");
}

export { BLOCK_TYPE_LABEL, activeProposal, beginProposal, blocksSignature, confirmProposal, diffBlocks, enforceProposalGuard, proposalModeOn, requestBarConfirm };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get activeProposal(){ return activeProposal; },
  get blocksSignature(){ return blocksSignature; },
  get beginProposal(){ return beginProposal; },
  get applyProposal(){ return applyProposal; },
  get confirmProposal(){ return confirmProposal; },
  get undoProposal(){ return undoProposal; },
});
