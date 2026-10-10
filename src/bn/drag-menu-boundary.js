/* Per-menu bubble avoidance. Independent translate preserves floating-ui's
   positioning. Rules live in a head stylesheet, never in observed menu styles. */
export function installDragMenuBoundarySense(gap = 10) {
  const MENU_SELECTOR = '.bn-drag-handle-menu, .bn-color-picker-dropdown';
  const VAR_NAME = '--bn-bubble-avoid';
  const sheet = document.createElement('style');
  document.head.append(sheet);
  const watched = new WeakSet(), menus = new Map();
  let nextId = 0, frame = 0, disposed = false;
  const currentShift = menu => parseFloat(getComputedStyle(menu).getPropertyValue(VAR_NAME)) || 0;
  const apply = () => {
    frame = 0;
    if (disposed) return;
    const bubble = document.getElementById('bubble');
    const bRect = bubble && getComputedStyle(bubble).display !== 'none' ? bubble.getBoundingClientRect() : null;
    const rules = [];
    for (const menu of document.querySelectorAll(MENU_SELECTOR)) {
      watch(menu);
      if (!menus.has(menu)) menus.set(menu, 'bn-avoid-' + ++nextId);
      const id = menus.get(menu);
      menu.setAttribute('data-bn-bubble-avoid', id);
      const rect = menu.getBoundingClientRect(), applied = currentShift(menu);
      const rawLeft = rect.left - applied, rawRight = rect.right - applied;
      let shift = 0;
      if (rect.height > 0 && bRect?.width > 0 && bRect.height > 0 &&
          rect.top < bRect.bottom && rect.bottom > bRect.top &&
          rawRight > bRect.left && rawLeft < bRect.right) {
        const room = Math.max(0, window.innerWidth - 8 - rect.width - rawLeft);
        shift = Math.min(bRect.right + gap - rawLeft, room);
      }
      rules.push('[data-bn-bubble-avoid="' + id + '"]{' + VAR_NAME + ':' + shift + 'px}');
    }
    for (const [menu] of menus) if (!menu.isConnected) {
      menu.removeAttribute('data-bn-bubble-avoid');
      menus.delete(menu);
    }
    const css = rules.join('\n');
    if (sheet.textContent !== css) sheet.textContent = css;
  };
  const schedule = () => { if (!disposed && !frame) frame = requestAnimationFrame(apply); };
  const styleObserver = new MutationObserver(schedule);
  const watch = el => {
    if (watched.has(el)) return;
    watched.add(el);
    styleObserver.observe(el, { attributes: true, attributeFilter: ['style'] });
  };
  const scan = () => {
    const bubble = document.getElementById('bubble');
    if (bubble) watch(bubble);
    for (const menu of document.querySelectorAll(MENU_SELECTOR)) watch(menu);
    schedule();
  };
  const bodyObserver = new MutationObserver(scan);
  bodyObserver.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', schedule);
  scan();
  return () => {
    disposed = true;
    bodyObserver.disconnect();
    styleObserver.disconnect();
    window.removeEventListener('resize', schedule);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    sheet.remove();
    for (const [menu] of menus) menu.removeAttribute('data-bn-bubble-avoid');
    menus.clear();
  };
}
