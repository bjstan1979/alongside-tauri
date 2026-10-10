/* 块菜单气泡避让（2026-10-10 用户反馈）：点块左侧六点弹出的菜单
   （.bn-drag-handle-menu 及其颜色子菜单 .bn-color-picker-dropdown）
   由 floating-ui 定位，只感知编辑器/视口边界，感知不到页面左侧的聊天气泡
   （.bubble，z-index 46），会被压住。本模块让菜单"感知"气泡：重叠时右移让出
   气泡右缘，气泡移开后还原。

   实现要点（v2，吸取 v1 教训）：
   - 绝不写菜单元素自身的 style：直接改菜单内联样式会触发样式观察器/
     Mantine 的连锁反应，实测把页面主线程打满（回归 formatting 卡死事故）。
     改为在 documentElement 上维护一个 CSS 变量 --bn-bubble-avoid，
     由 ui-overrides.css 用独立 translate 属性消费；根元素不在被观察集合内，
     值未变化时跳过写入，彻底消除回环。
   - body 子树观察捕获菜单挂载；对菜单与气泡的 style 属性变化（floating-ui
     重定位、用户拖气泡）重算避让；测量时先扣除当前位移还原原始左缘。
   - 视口右侧不足时钳制在视口内，菜单始终完整可见。 */
export function installDragMenuBoundarySense(gap = 10) {
  const MENU_SELECTOR = '.bn-drag-handle-menu, .bn-color-picker-dropdown';
  const VAR_NAME = '--bn-bubble-avoid';
  let applied = 0;
  const currentShift = () => applied;
  const compute = () => {
    const bubble = document.getElementById('bubble');
    const bubbleVisible = bubble && getComputedStyle(bubble).display !== 'none';
    if (!bubbleVisible) return 0;
    const bRect = bubble.getBoundingClientRect();
    let shift = 0;
    for (const menu of document.querySelectorAll(MENU_SELECTOR)) {
      const rect = menu.getBoundingClientRect();
      if (rect.height <= 0) continue;
      const rawLeft = rect.left - currentShift();
      const verticalOverlap = rect.top < bRect.bottom && rect.bottom > bRect.top;
      if (!verticalOverlap) continue;
      shift = Math.max(shift, bRect.right + gap - rawLeft);
      shift = Math.min(shift, Math.max(0, window.innerWidth - 8 - rect.width - rawLeft));
    }
    return shift;
  };
  const apply = () => {
    const shift = compute();
    if (shift === applied) return;
    applied = shift;
    if (shift > 0) document.documentElement.style.setProperty(VAR_NAME, shift + 'px');
    else document.documentElement.style.removeProperty(VAR_NAME);
  };
  const styleObserver = new MutationObserver(apply);
  const watch = (el) => {
    if (el.__bubbleSenseWatched) return;
    el.__bubbleSenseWatched = true;
    styleObserver.observe(el, { attributes: true, attributeFilter: ['style'] });
  };
  const bodyObserver = new MutationObserver(() => {
    const bubble = document.getElementById('bubble');
    if (bubble) watch(bubble);
    for (const m of document.querySelectorAll(MENU_SELECTOR)) watch(m);
    apply();
  });
  bodyObserver.observe(document.body, { childList: true, subtree: true });
  /* 挂载即补一次：菜单可能先于观察建立 */
  requestAnimationFrame(() => {
    const bubble = document.getElementById('bubble');
    if (bubble) watch(bubble);
    for (const m of document.querySelectorAll(MENU_SELECTOR)) watch(m);
    apply();
  });
  return () => { bodyObserver.disconnect(); styleObserver.disconnect(); };
}
