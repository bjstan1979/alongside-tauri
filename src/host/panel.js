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

/* 页面面板顺序事实源：大纲入口在正文前，反向链接仍在正文后。
   #pageInsights 现在是编辑器顶部 sticky 浮层；不能再把它 append 到页面尾部，
   否则 refresh/翻页/语言切换会把悬浮入口搬走，造成时有时无和鼠标移入消失。 */
export function orderPageTail(){
  const pageEl = document.querySelector('.page');
  if(!pageEl) return;
  const bl = document.getElementById('backlinks');
  const ins = document.getElementById('pageInsights');
  const pm = document.getElementById('pmHost');
  if(bl && pm?.parentElement === pageEl && pm.nextElementSibling !== bl) pageEl.insertBefore(bl, pm.nextElementSibling);
  else if(bl && bl.parentElement !== pageEl) pageEl.appendChild(bl);
  if(ins && bl?.parentElement === pageEl && bl.nextElementSibling !== ins) pageEl.insertBefore(ins, bl.nextElementSibling);
  else if(ins && ins.parentElement !== pageEl) pageEl.appendChild(ins);
}
