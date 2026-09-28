// i18n: host-page module. 界面语言抽象——中文为源语言与键，English 走目录，查不到回退中文。
// 设计见 docs/i18n.md：JS 里用 t('中文') 包裹字面量；静态 HTML 用 data-i18n / data-i18n-title /
// data-i18n-aria / data-i18n-placeholder 属性（属性值 = 中文原文）。locale 存 preferences（默认 zh-CN），
// 切换时广播 alongside:locale，各模块按需重渲染自己的动态文案。
// 依赖约束：本模块是叶子（零宿主依赖，供 Node 单测导入链安全）——locale 由入口注入
// （registerLocaleProvider），不静态 import preferences。
import { EN } from './i18n-en.js';

export const LOCALES = [{ code: 'zh-CN', label: '中文' }, { code: 'en-US', label: 'English' }];
export const DEFAULT_LOCALE = 'zh-CN';

let localeProvider = null;   /* 入口（entry-host）启动时注入 ()=>preference('locale') */
export function registerLocaleProvider(fn){ if(typeof fn === 'function') localeProvider = fn; }

export function locale(){
  try{ const v = localeProvider ? localeProvider() : null; return v === 'en-US' ? 'en-US' : DEFAULT_LOCALE; }
  catch{ return DEFAULT_LOCALE; }
}
/* t(中文)：English 下查目录，没有译文时原样返回中文（增量迁移，不破版）。 */
export function t(zh){
  return locale() === 'en-US' ? (Object.prototype.hasOwnProperty.call(EN, zh) ? EN[zh] : zh) : zh;
}
/* 本地时间格式化：一律用设备时区与当前 locale，不再硬编码 Asia/Shanghai / zh-CN。 */
export function formatDateTime(at, opts = {}){
  return new Date(at).toLocaleString(locale(), { hour12: false, ...opts });
}

/* 静态 HTML 本地化。仅用于「整段文本可整体替换」的元素；含嵌套结构的容器
   请把 data-i18n 放到叶子节点上，避免覆盖子元素。zh 时写回原文（支持从 en 切回）。 */
export function applyStatic(root = document){
  const useEn = locale() === 'en-US';
  const pick = v => (useEn && Object.prototype.hasOwnProperty.call(EN, v)) ? EN[v] : v;
  for(const el of root.querySelectorAll('[data-i18n]')) el.textContent = pick(el.getAttribute('data-i18n'));
  for(const el of root.querySelectorAll('[data-i18n-title]')) el.title = pick(el.getAttribute('data-i18n-title'));
  for(const el of root.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', pick(el.getAttribute('data-i18n-aria')));
  for(const el of root.querySelectorAll('[data-i18n-placeholder]')) el.setAttribute('placeholder', pick(el.getAttribute('data-i18n-placeholder')));
  if(typeof document !== 'undefined') document.documentElement.lang = locale();
}

export function bindI18n(){
  window.addEventListener('alongside:preferences', e => {
    if(!e.detail?.keys || e.detail.keys.includes('locale')){
      applyStatic();
      document.dispatchEvent(new Event('alongside:locale'));
    }
  });
  applyStatic();
}
