// panel: host-page module. 跨面板共享的生命周期件。
// backlinks/insights 等正文周边面板各自手写过同一套忙态守卫与语言切换订阅——
// 这里收敛为单一实现；新面板一律从这里拿，不再复制公式。
import { activeProposal } from './proposals.js';
import { state } from './state.js';

/* 面板操作与工作区状态互斥：生成中、工具执行中、翻页/切笔记/恢复修订、
   有待审提案、编辑守卫激活——任一存在都算忙，面板跳转/查询类操作应拒绝。 */
export function panelBusy(){
  return state.generating || state.toolExecuting || state.systemReplacing || state.turningPage || state.switchingWorkspace || state.restoringRevision || activeProposal || window.__alongsideEditGuard?.active;
}

/* 面板动态内容随语言切换重渲染的统一订阅入口（文档级事件，各面板传自己的 refresh）。
   返回退订函数：面板析构时应调用，避免长会话里 refresh 被重复注册后一次事件触发 N 次。 */
export function onLocaleRefresh(fn){
  document.addEventListener('alongside:locale', fn);
  return () => document.removeEventListener('alongside:locale', fn);
}

/* 正文尾部面板的唯一顺序事实源：目标顺序 .page 内 = [note-page-nav, pmHost,
   #backlinks, #pageInsights]。两个面板的 refresh 各自调用，无论谁先谁后、
   pmHost 是否被重挂，都按目标序列收敛（末尾两步 append 即天然有序）。
   注意 .page 的底 padding 需容纳面板（fitPagePadding，由 insights 侧调用）。 */
export function orderPageTail(){
  const pageEl = document.querySelector('.page');
  if(!pageEl) return;
  const bl = document.getElementById('backlinks');
  const ins = document.getElementById('pageInsights');
  /* 已收敛则跳过：本函数在每次 refresh/翻页/语言切换/开关时被调，无条件
     appendChild 会 detach/重插节点，重启面板内 CSS 过渡并清掉进行中的文本选区。 */
  if(bl?.parentElement===pageEl && ins?.parentElement===pageEl && bl.nextElementSibling===ins && !ins.nextElementSibling) return;
  if(bl) pageEl.appendChild(bl);
  if(ins) pageEl.appendChild(ins);
}
