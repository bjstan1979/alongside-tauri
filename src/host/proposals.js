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
    if(b.type === "paragraph" && !b.children?.length && i === doc.length - 1 && !textOf(b).trim()) continue;   // 文末空段
    // Only the display excerpt is truncated; permissions compare full structure.
    out.push({ id: b.id, type: b.type, text: (b.children?.length ? fullBlockText(b) : textOf(b)).slice(0, 400), signature: JSON.stringify(b),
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

function fullBlockText(entry){
  const b = entry?.raw || entry;
  if(!b) return "";
  // Review and rejection operate on the top-level subtree. Include its child edits in the preview.
  if(b.children?.length) return [fullBlockText({...b, children:[]}), ...b.children.map(fullBlockText)].join("\n");
  const inlineText = c => Array.isArray(c) ? c.map(x => x.text ?? inlineText(x.content)).join("") : "";
  const c = b.content;
  if(Array.isArray(c)) return inlineText(c);
  if(c && typeof c === "object" && Array.isArray(c.rows))
    return c.rows.map(r => (r.cells || []).map(cell => Array.isArray(cell.content) ? cell.content.map(t => t.text || "").join("") : "").join(" / ")).join(" ⏎ ");
  if(typeof c === "string") return c;
  return typeof entry?.text === "string" ? entry.text : "";
}

async function handleHunkAction(action, blockId, kind){
  const p = activeProposal;
  if(!p || !blockId || state.generating || p.reviewing) return;
  if(action === "accept"){
    if(!p.acceptedIds) p.acceptedIds = new Set();
    p.acceptedIds.add(blockId);
    syncProposalHighlight(p);
    showProposalBar(p);
    return;
  }
  if(action !== "reject") return;
  const ed = editorAdapter.getBN()?._editor;
  if(!ed) return;
  try{
    await withGuardSuspended(() => {
      if(kind === "add"){
        if(ed.document.some(b => b.id === blockId)) ed.removeBlocks([blockId]);
      }else if(kind === "mod"){
        const before = p.beforeSig?.find(x => x.id === blockId);
        if(before?.raw && ed.document.some(b => b.id === blockId)) ed.updateBlock(blockId, before.raw);
      }else if(kind === "del"){
        const idx = (p.beforeSig || []).findIndex(x => x.id === blockId);
        const before = idx >= 0 ? p.beforeSig[idx] : null;
        if(before?.raw && !ed.document.some(b => b.id === blockId)){
          const curIds = new Set(ed.document.map(b => b.id));
          let anchorAfterId = null;
          for(let j = idx + 1; j < p.beforeSig.length; j++){
            if(curIds.has(p.beforeSig[j].id)){ anchorAfterId = p.beforeSig[j].id; break; }
          }
          let anchorBeforeId = null;
          for(let j = idx - 1; j >= 0; j--){
            if(curIds.has(p.beforeSig[j].id)){ anchorBeforeId = p.beforeSig[j].id; break; }
          }
          if(anchorAfterId) ed.insertBlocks([before.raw], anchorAfterId, "before");
          else if(anchorBeforeId) ed.insertBlocks([before.raw], anchorBeforeId, "after");
          else if(ed.document.length) ed.insertBlocks([before.raw], ed.document[0], "before");
        }
      }
    });
    if(p.acceptedIds) p.acceptedIds.delete(blockId);
    p.agentSig = blocksSignature(undefined, true);
    const rem = diffBlocks(p.beforeSig, p.agentSig) || { "改": [], "增": [], "删": [] };
    const remTotal = rem["增"].length + rem["改"].length + rem["删"].length;
    if(remTotal === 0){
      await undoProposal();
      return;
    }
    restoreProposalGuard();
    syncProposalHighlight(p);
    showProposalBar(p);
    stageCurrentProposal().catch(e => showToast(e.message));
  }catch(e){
    showToast("退回此处修改失败：" + (e.message || e));
  }
}

function buildHighlightPayload(p){
  if(!p || !p.beforeSig || !p.agentSig) return null;
  const d = diffBlocks(p.beforeSig, p.agentSig) || { "改": [], "增": [], "删": [] };
  const acceptedIds = p.acceptedIds instanceof Set ? p.acceptedIds : new Set();
  const blockReasons = (p.metadata && p.metadata.blockReasons && typeof p.metadata.blockReasons === "object")
    ? p.metadata.blockReasons
    : {};
  const addedIds = new Set(d["增"].map(x => x.id));
  const beforeMap = new Map(p.beforeSig.map(b => [b.id, b]));
  const modifiedMap = new Map();
  for(const x of d["改"]){
    const before = beforeMap.get(x.id);
    modifiedMap.set(x.id, { beforeText: fullBlockText(before), type: x.type });
  }
  const nextIds = new Set(p.agentSig.map(b => b.id));
  const deletedItems = [];
  for(let i = 0; i < p.beforeSig.length; i++){
    const b = p.beforeSig[i];
    if(nextIds.has(b.id)) continue;
    let anchorAfterId = null;
    for(let j = i + 1; j < p.beforeSig.length; j++){
      if(nextIds.has(p.beforeSig[j].id)){ anchorAfterId = p.beforeSig[j].id; break; }
    }
    let anchorBeforeId = null;
    for(let j = i - 1; j >= 0; j--){
      if(nextIds.has(p.beforeSig[j].id)){ anchorBeforeId = p.beforeSig[j].id; break; }
    }
    deletedItems.push({
      id: b.id,
      type: b.type,
      label: BLOCK_TYPE_LABEL[b.type] || "内容",
      text: fullBlockText(b),
      reason: blockReasons[b.id] || "",
      anchorAfterId,
      anchorBeforeId,
    });
  }
  const pendingAdd = [...addedIds].filter(id => !acceptedIds.has(id)).length;
  const pendingMod = [...modifiedMap.keys()].filter(id => !acceptedIds.has(id)).length;
  const pendingDel = deletedItems.filter(x => !acceptedIds.has(x.id)).length;
  const allTotal = addedIds.size + modifiedMap.size + deletedItems.length;
  const counts = {
    add: pendingAdd,
    mod: pendingMod,
    del: pendingDel,
    total: pendingAdd + pendingMod + pendingDel,
    allTotal,
  };
  return {
    active: counts.total > 0,
    visible: !p.highlightHidden,
    addedIds,
    acceptedIds,
    modifiedMap,
    blockReasons,
    deletedItems,
    counts,
    onAction: handleHunkAction,
  };
}

function syncProposalHighlight(p, { scrollFirst = false } = {}){
  try{
    const pm = editorAdapter.getPM();
    if(!pm || typeof pm.setProposalHighlight !== "function") return;
    if(!p){ pm.setProposalHighlight(null); return; }
    const payload = buildHighlightPayload(p);
    p._hlCounts = payload ? payload.counts : { add: 0, mod: 0, del: 0, total: 0 };
    pm.setProposalHighlight(payload);
    if(scrollFirst && payload && payload.active && payload.visible && !p._scrolledFirst){
      p._scrolledFirst = true;
      requestAnimationFrame(() => {
        const first = document.querySelector("#pmHost [data-proposal-kind]");
        if(!first) return;
        const r = first.getBoundingClientRect();
        if(r.top < 120 || r.bottom > window.innerHeight - 60){
          first.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      });
    }
  }catch(e){}
}

function jumpProposalChange(delta){
  const p = activeProposal;
  if(!p) return;
  if(p.highlightHidden){
    p.highlightHidden = false;
    syncProposalHighlight(p);
  }
  const nodes = Array.from(document.querySelectorAll("#pmHost [data-proposal-kind]"));
  if(!nodes.length) return;
  const cur = Number.isInteger(p._navIdx) ? p._navIdx : (delta > 0 ? -1 : 0);
  p._navIdx = (cur + delta + nodes.length) % nodes.length;
  const target = nodes[p._navIdx];
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.classList.remove("proposal-focus-pulse");
  void target.offsetWidth;
  target.classList.add("proposal-focus-pulse");
  setTimeout(() => target.classList.remove("proposal-focus-pulse"), 950);
  showProposalBar(p);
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
  bar.querySelector(".pb-apply").addEventListener("click", () => applyProposal().catch(e=>showToast(e.message)));
  bar.querySelector(".pb-undo").addEventListener("click", () => undoProposal().catch(e=>showToast(e.message)));

  /* 键盘快捷流（快捷采纳/撤销）：有待审提案时，支持按 Shift+Enter 快速应用、Esc 撤回提案 */
  window.addEventListener("keydown", e => {
    if(e.defaultPrevented || !activeProposal || state.generating || activeProposal.reviewing) return;
    // 如果焦点在模态对话框或输入框/编辑区内则避让，避免与其他浮层/输入快捷键冲突
    if(document.querySelector('dialog[open]')) return;
    const t = e.target;
    if(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    if(e.key === "Enter" && (e.metaKey || e.ctrlKey || e.shiftKey)){
      e.preventDefault();
      applyProposal().catch(err => showToast(err.message));
    }else if(e.key === "Escape"){
      e.preventDefault();
      undoProposal().catch(err => showToast(err.message));
    }
  });

  return bar;
}

function showProposalBar(p){
  const bar = ensureProposalBar();
  const counts = p._hlCounts || buildHighlightPayload(p)?.counts || { add: 0, mod: 0, del: 0, total: 0 };
  const pageCount = pendingProposalPages().length;
  const navIdx = Number.isInteger(p._navIdx) ? p._navIdx : -1;
  const hidden = !!p.highlightHidden;
  const allAccepted = (counts.allTotal || 0) > 0 && counts.total === 0;
  const key = [counts.add, counts.mod, counts.del, allAccepted ? 1 : 0, pageCount, navIdx, hidden ? 1 : 0, state.generating ? 1 : 0].join(":");
  if(bar._summaryKey !== key){
    bar._summaryKey = key;
    const textEl = bar.querySelector(".pb-text");
    textEl.textContent = "";
    const parts = [];
    if(counts.add) parts.push({ cls: "pb-chip pb-chip-add", text: "新增 " + counts.add });
    if(counts.mod) parts.push({ cls: "pb-chip pb-chip-mod", text: "修改 " + counts.mod });
    if(counts.del) parts.push({ cls: "pb-chip pb-chip-del", text: "删除 " + counts.del });
    if(parts.length){
      const wrap = document.createElement("span");
      wrap.className = "pb-summary";
      for(const item of parts){
        const chip = document.createElement("span");
        chip.className = item.cls;
        chip.textContent = item.text;
        wrap.appendChild(chip);
      }
      if(pageCount > 1){
        const pg = document.createElement("span");
        pg.className = "pb-pages";
        pg.textContent = "· 共 " + pageCount + " 页";
        wrap.appendChild(pg);
      }
      const nav = document.createElement("span");
      nav.className = "pb-nav-group";
      const mkAct = (cls, label, title, fn) => {
        const sp = document.createElement("span");
        sp.className = cls;
        sp.setAttribute("role", "button");
        sp.setAttribute("tabindex", "0");
        sp.title = title;
        sp.textContent = label;
        sp.addEventListener("click", fn);
        sp.addEventListener("keydown", e => { if(e.key === "Enter" || e.key === " "){ e.preventDefault(); fn(); } });
        return sp;
      };
      nav.appendChild(mkAct("pb-nav", "↑", "上一处修改", () => jumpProposalChange(-1)));
      if(navIdx >= 0 && counts.total > 0){
        const pos = document.createElement("span");
        pos.className = "pb-nav-pos";
        pos.textContent = (navIdx + 1) + "/" + counts.total;
        nav.appendChild(pos);
      }
      nav.appendChild(mkAct("pb-nav", "↓", "下一处修改", () => jumpProposalChange(1)));
      nav.appendChild(mkAct("pb-toggle-hl", hidden ? "显示标注" : "隐藏标注", "切换正文修改高亮标注", () => {
        p.highlightHidden = !p.highlightHidden;
        syncProposalHighlight(p);
        showProposalBar(p);
      }));
      wrap.appendChild(nav);
      textEl.appendChild(wrap);
    }else if(allAccepted){
      const wrap = document.createElement("span");
      wrap.className = "pb-summary";
      const chip = document.createElement("span");
      chip.className = "pb-chip pb-chip-add";
      chip.textContent = "已逐项确认";
      const note = document.createElement("span");
      note.className = "pb-pages";
      note.textContent = "点「应用」写入正式笔记";
      wrap.append(chip, note);
      textEl.appendChild(wrap);
    }else{
      textEl.textContent = "当前页待审阅 · 本笔记共 " + pageCount + " 页待审阅——满意就应用";
    }
  }
  bar.querySelector(".pb-apply").disabled = !!state.generating || !!p.reviewing;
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

function hideProposalBar(){
  syncProposalHighlight(null);
  const bar = document.getElementById("proposalBar");
  if(bar){ bar.classList.remove("show"); bar._summaryKey = ""; }
}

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

export async function prepareProposalMutation({force=false}={}){
  clearTimeout(dbSaveTimer);
  restoreProposalGuard();
  if(!force&&!proposalModeOn())return null;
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
    agentSig:blocksSignature(undefined,true),metadata:{},beforeHtml:note.content_html,_fresh:true};
  // Install facade before awaiting so transactions/autosave cannot promote this preview.
  activeProposal=p;
  try{await persistProposal(p,captureProposalDraft());}
  catch(e){if(activeProposal===p){activeProposal=null;setEditGuard(null);hideProposalBar();}throw e;}
  restoreProposalGuard();showProposalBar(p);return p;
}
export async function abortFreshProposal(){
  const p=activeProposal;
  if(!p||!p._fresh)return;
  activeProposal=null;setEditGuard(null);hideProposalBar();
  forgetProposal(p);
  if(p.proposal_id){
    try{await proposalRequest(null,{action:'discard',note_uid:p.note_uid,page_id:p.page_id,proposal_id:p.proposal_id,expected_proposal_version:p.proposal_version});}catch{}
  }
}
export function suspendProposalGuard(){ setEditGuard(null); }
/* 工具改动窗口：挂起守卫执行 fn，结束后 restoreProposalGuard 依据 activeProposal 重装。
   供回归测试从页面侧模拟「agent 已动过的块」时复用同一协议。 */
export async function withGuardSuspended(fn){ suspendProposalGuard(); try{ return await fn(); } finally{ restoreProposalGuard(); } }
export function restoreProposalGuard(){
  if(activeProposal && activeProposal.owner!==proposalOwner()){
    activeProposal=null;hideProposalBar();state.persistenceBlocked='登录身份已变化，请重新打开笔记。';
  }
  setEditGuard(activeProposal);
}
async function beginProposal({agentSig,beforeSig,beforeHtml,summary,turnId,requestId,tool,blockReasons}){
  const p=activeProposal;
  if(p)p._fresh=false;
  if(!p||!proposalIsCurrent(p))throw new Error('修改前须先准备提案。');
  p.beforeSig=p.beforeSig||beforeSig;
  p.beforeHtml=p.base.content_html||beforeHtml;
  p.agentSig=blocksSignature(undefined,true);
  const mergedReasons = { ...(p.metadata?.blockReasons || {}), ...(blockReasons || {}) };
  p.metadata={summary,tool_name:tool,turn_id:turnId,request_id:requestId,blockReasons:Object.keys(mergedReasons).length?mergedReasons:null};
  await persistProposal(p,captureProposalDraft(),p.metadata);
  if(activeProposal===p&&proposalIsCurrent(p)){restoreProposalGuard();syncProposalHighlight(p,{scrollFirst:true});showProposalBar(p);}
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
  if(activeProposal===p){activeProposal=null;setEditGuard(null);hideProposalBar();}
  return p;
}
export function resumeProposal(p){
  if(p&&proposalIsCurrent(p)){activeProposal=p;restoreProposalGuard();syncProposalHighlight(p);showProposalBar(p);}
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
    restoreProposalGuard();syncProposalHighlight(p,{scrollFirst:true});showProposalBar(p);updateWatch();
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

/* ---------- 逐块审阅已精简下线，提案条直接由应用/撤销接管 ---------- */

export { BLOCK_TYPE_LABEL, activeProposal, beginProposal, blocksSignature, confirmProposal, diffBlocks, enforceProposalGuard, proposalModeOn, requestBarConfirm };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get activeProposal(){ return activeProposal; },
  get blocksSignature(){ return blocksSignature; },
  get beginProposal(){ return beginProposal; },
  get prepareProposalMutation(){ return prepareProposalMutation; },
  get withGuardSuspended(){ return withGuardSuspended; },
  get applyProposal(){ return applyProposal; },
  get confirmProposal(){ return confirmProposal; },
  get undoProposal(){ return undoProposal; },
});

// Generation state is owned elsewhere; observe it without enabling apply mid-stream.
setInterval(()=>{
  if(activeProposal?.owner!==undefined && activeProposal.owner!==proposalOwner())restoreProposalGuard();
  if(activeProposal)showProposalBar(activeProposal);
},500);
