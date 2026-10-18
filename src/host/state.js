// state: host-page module. See docs/host-modules.md for ownership and startup.

import { createStore } from './store.js';

const CURRENT_NOTE_KEY = "alongside.current_note.v2";

function readCurrentNoteEnvelope(){
  try{
    const v = JSON.parse(localStorage.getItem(CURRENT_NOTE_KEY) || "null");
    if(!(v && [2,3].includes(v.schema) && typeof v.html === "string")) return null;
    /* 容器类型校验：下游直接迭代 pages/写入 pageList，畸形信封不能把非数组带进状态 */
    if(v.pages !== undefined && !Array.isArray(v.pages)) return null;
    return v;
  }catch(e){ return null; }
}

/* 丢弃本地笔记身份与旧版缓存：用于信封指向的笔记/页不属于当前库时（典型：桌面端口
   在 8787/8788 间漂移后，本地草稿来自另一份桥接库），避免每次启动都重复错绑。 */
export function clearCurrentNoteEnvelope(){
  try{
    localStorage.removeItem(CURRENT_NOTE_KEY);
    localStorage.removeItem("alongside.note");
    localStorage.removeItem("alongside.session");
  }catch(e){ /* 隐私模式等场景写入/删除失败不阻塞启动 */ }
}

// getRandomValues is available on LAN HTTP too; randomUUID requires a secure context.
function createClientId(){
  const bytes = new Uint8Array(16);
  /* 与 createNoteUid 同一降级：老 WebView/异常上下文缺 Web Crypto 时不能在调用点炸（model/selection/backlinks 均裸调） */
  if(globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for(let i=0;i<bytes.length;i++) bytes[i] = Math.floor(Math.random()*256);
  return [...bytes].map(x => x.toString(16).padStart(2,"0")).join("");
}

function createNoteUid(){
  const d = new Date(), p = n => String(n).padStart(2, "0");
  const stamp = d.getFullYear() + p(d.getMonth()+1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  const bytes = new Uint8Array(4);
  if(globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for(let i=0;i<bytes.length;i++) bytes[i] = Math.floor(Math.random()*256);
  return "n-" + stamp + "-" + [...bytes].map(x => x.toString(16).padStart(2,"0")).join("");
}

const initialEnvelope = readCurrentNoteEnvelope();

const store = createStore({
  lastAI: 0,
  collapsed: false,
  generating: false,
  activeAbort: null,
  generationAbort: null,
  noModelTold: false,   // 无模型提醒只完整说一次
  selection: null,      // 明确点击讨论入口后确认的待发送引用；普通编辑选区不写入
  dragSelecting: false, // 拖选进行中（mousedown→mouseup），期间不弹划选按钮
  session: (()=>{try{return initialEnvelope?.session || localStorage.getItem("alongside.session") || ("s-" + Date.now());}catch{return "s-" + Date.now();}})(),
  activeTurn: null,
  activeRequest: null,
  noteUid: initialEnvelope?.noteUid || null,
  bookshelfUid: initialEnvelope?.bookshelfUid || null,
  noteIcon: initialEnvelope?.noteIcon || 'notebook',
  pageId: initialEnvelope?.pageId || 'page-1',
  pageList: initialEnvelope?.pages || [{page_id:'page-1',position:1}],   // readCurrentNoteEnvelope 已滤除非数组 pages
  bookTitle: initialEnvelope?.bookTitle || '',
  bookshelfTitle: initialEnvelope?.bookshelfTitle || '',
  turningPage: false,
  docEpoch: 0,   // 文档代际：每次全量重建（setEditorHTML）自增，历史消息按代际区分新旧文档状态
  revisionSeq: null,   // 修订账本当前 seq（微状态新鲜度信号 N）
  agentReadSeq: null,  // agent 上次 read_workspace 时的修订号（微状态 M）
  lastBlocks: null,        // 上次入账时的块签名基线（写入修订时据此算块差异）
  unreadBlockEvents: [],   // agent 未读的块级变更事件（{seq,id,type,act,origin}），微状态渲染用
  toolExecuting: false,   // agent 正在同步修改文档（只在真实 PM mutation 窗口内熔断 user 修订）
  toolMutationDepth: 0,
  systemReplacing: false, // setEditorHTML 全量替换窗口
  booted: false,          // 启动播种期不写修订
  noteId: initialEnvelope?.id || null,
  noteVersion: initialEnvelope?.version || null,
  syncedMd: typeof initialEnvelope?.baseMd==='string'?initialEnvelope.baseMd:null,
  syncedVersion: initialEnvelope?.baseVersion ?? null,
  workspaceRevision: 0,
  workspaceGeneration: 0,
  switchingWorkspace: false,
});
const state = store.state;
const subscribeState = store.subscribe;
const updateState = store.update;
const snapshotState = store.snapshot;

const workspaceScope = AlongsideCore.createWorkspaceScope(() => state);

export { CURRENT_NOTE_KEY, createClientId, createNoteUid, readCurrentNoteEnvelope, state, subscribeState, updateState, snapshotState, workspaceScope };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get CURRENT_NOTE_KEY(){ return CURRENT_NOTE_KEY; },
  get readCurrentNoteEnvelope(){ return readCurrentNoteEnvelope; },
  get createNoteUid(){ return createNoteUid; },
  get state(){ return state; },
});
