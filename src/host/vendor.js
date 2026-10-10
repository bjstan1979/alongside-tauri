// vendor: host-page module. See docs/host-modules.md for ownership and startup.
// Bounded, deduplicated lazy loads; network AND initialization failures retry.
const pending = new Map();
export function loadVendor(globalName, src, valid = value => !!value, waitMs = 8000){
  if(valid(window[globalName])) return Promise.resolve(window[globalName]);
  if(pending.has(globalName)) return pending.get(globalName);
  const p = new Promise((ok, bad) => {
    const s = document.createElement('script');
    let settled=false;
    const finish=error=>{
      if(settled)return;settled=true;
      clearTimeout(timer);s.onload=s.onerror=null;
      pending.delete(globalName);
      if(error){s.remove();bad(error);}else ok(window[globalName]);
    };
    const timer=setTimeout(()=>finish(new Error('vendor 加载超时：'+src)),waitMs);
    s.src = src;
    s.onload = () => finish(valid(window[globalName])?null:new Error('vendor 初始化失败：'+src));
    s.onerror = () => finish(new Error('vendor 加载失败：' + src));
    document.head.append(s);
  });
  pending.set(globalName, p);
  return p;
}
export const loadMammoth = () => loadVendor('mammoth', './vendor/mammoth.browser.min.js', value => typeof value?.convertToHtml==='function');
export const loadTurndown = () => loadVendor('TurndownService', './vendor/turndown.js', value => typeof value==='function');
