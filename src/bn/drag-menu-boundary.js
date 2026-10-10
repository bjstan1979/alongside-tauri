/* 块菜单气泡避让（2026-10-10 用户反馈）：点块左侧六点弹出的菜单
   （.bn-drag-handle-menu 及其颜色子菜单 .bn-color-picker-dropdown）
   由 floating-ui 定位，只感知编辑器/视口边界，感知不到页面左侧的聊天气泡
   （.bubble，z-index 46），会被压住。本模块让菜单"感知"气泡：真正重叠时
   右移让出气泡右缘，气泡移开/不重叠时还原。

   实现要点（v3，v1 曾因直接改菜单内联样式触发观察器/Mantine 连锁把主线程
   打满；v2 修复后复审又补三处）：
   - 绝不写菜单元素自身的 style：位移写在 documentElement 的 CSS 变量
     --bn-bubble-avoid 上，由 ui-overrides.css 用独立 translate 属性消费；
     根元素不在被观察集合内，值未变化时跳过写入，消除回环。
   - 水平相交守卫：菜单完全在气泡左侧（不重叠）时不得位移——否则会把菜单
     硬推过整个气泡跳到右边（用户把气泡停在屏幕中部时可触发）。
   - 每个可见菜单独立计算"所需位移"（含各自的视口钳制），再取最大值共用，
     避免全局钳制把先算的菜单压回气泡下。
   - 位移真值从计算样式回读（自愈）：外部若清掉变量，缓存不会失同步。
   - body 子树 childList 观察覆盖菜单挂载；菜单与气泡的 style 属性变化
     （floating-ui 重定位、用户拖气泡）触发重算；所有重算经 rAF 合并，
     同帧多次 DOM 变动只量一次，避免高频强制布局。 */
export function installDragMenuBoundarySense(gap = 10) {
  const MENU_SELECTOR = '.bn-drag-handle-menu, .bn-color-picker-dropdown';
  const VAR_NAME = '--bn-bubble-avoid';
  const currentShift = () => {
    const v = getComputedStyle(document.documentElement).getPropertyValue(VAR_NAME).trim();
    const n = parseFloat(v);
    return v && Number.isFinite(n) ? n : 0;
  };
  const compute = () => {
    const bubble = document.getElementById('bubble');
    if (!bubble || getComputedStyle(bubble).display === 'none') return 0;
    const bRect = bubble.getBoundingClientRect();
    if (bRect.width <= 0 || bRect.height <= 0) return 0;
    const applied = currentShift();
    let shift = 0;
    for (const menu of document.querySelectorAll(MENU_SELECTOR)) {
      const rect = menu.getBoundingClientRect();
      if (rect.height <= 0) continue;
      const rawLeft = rect.left - applied;
      const rawRight = rect.right - applied;
      const verticalOverlap = rect.top < bRect.bottom && rect.bottom > bRect.top;
      const horizontalOverlap = rawRight > bRect.left && rawLeft < bRect.right;
      if (!verticalOverlap || !horizontalOverlap) continue;   // 不真正重叠：不动（含菜单在气泡左侧的情形）
      const wanted = bRect.right + gap - rawLeft;
      const room = Math.max(0, window.innerWidth - 8 - rect.width - rawLeft);   // 视口右侧余量
      shift = Math.max(shift, Math.min(wanted, room));
    }
    return shift;
  };
  let scheduled = false;
  const apply = () => {
    scheduled = false;
    const shift = compute();
    if (shift === currentShift()) return;
    if (shift > 0) document.documentElement.style.setProperty(VAR_NAME, shift + 'px');
    else document.documentElement.style.removeProperty(VAR_NAME);
  };
  const schedule = () => { if (!scheduled) { scheduled = true; requestAnimationFrame(apply); } };
  const styleObserver = new MutationObserver(schedule);
  const watch = (el) => {
    if (el.__bubbleSenseWatched) return;
    el.__bubbleSenseWatched = true;
    styleObserver.observe(el, { attributes: true, attributeFilter: ['style'] });
  };
  const bodyObserver = new MutationObserver(() => {
    const bubble = document.getElementById('bubble');
    if (bubble) watch(bubble);
    for (const m of document.querySelectorAll(MENU_SELECTOR)) watch(m);
    schedule();
  });
  bodyObserver.observe(document.body, { childList: true, subtree: true });
  /* 挂载即补一次：菜单可能先于观察建立 */
  requestAnimationFrame(() => {
    const bubble = document.getElementById('bubble');
    if (bubble) watch(bubble);
    for (const m of document.querySelectorAll(MENU_SELECTOR)) watch(m);
    schedule();
  });
  return () => {
    bodyObserver.disconnect();
    styleObserver.disconnect();
    if (scheduled) { scheduled = false; }
  };
}
