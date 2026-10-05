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

/* 面板动态内容随语言切换重渲染的统一订阅入口（文档级事件，各面板传自己的 refresh）。 */
export function onLocaleRefresh(fn){
  document.addEventListener('alongside:locale', fn);
}
