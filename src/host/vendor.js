// vendor: host-page module. See docs/host-modules.md for ownership and startup.
/* 按需 vendor 加载（HTML 门禁禁内联脚本，加载器随 host 包分发）：mammoth/turndown
   仅 Word 导入路径需要，不再启动即载（首屏免 ~660KB）。并发去重；失败清除记录，
   下次调用可重试。宿主与编辑器岛依赖隔离（depcruise 双向禁 import），岛内
   mermaid 的同型加载器在 bn 侧本地实现。 */
const pending = new Map();
export function loadVendor(globalName, src){
  if(window[globalName]) return Promise.resolve(window[globalName]);
  if(pending.has(globalName)) return pending.get(globalName);
  const p = new Promise((ok, bad) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => ok(window[globalName]);
    s.onerror = () => { pending.delete(globalName); bad(new Error('vendor 加载失败：' + src)); };
    document.head.append(s);
  });
  pending.set(globalName, p);
  return p;
}
export const loadMammoth = () => loadVendor('mammoth', './vendor/mammoth.browser.min.js');
export const loadTurndown = () => loadVendor('TurndownService', './vendor/turndown.js');
