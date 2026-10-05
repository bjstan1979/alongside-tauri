// insights: 本页洞察——大纲（标题跳转）+ 相关段落（跨笔记语义推荐）。
// 相关段落是显式操作（点「刷新」才查询），不做自动轮询——可靠的显式操作优先。
import { apiFetch } from './bridge.js';
import { $, el, showToast } from './dom.js';
import { t } from './i18n.js';
import { toolLoadNote } from './notes.js';
import { turnNotePage } from './note-pages.js';
import { activeProposal } from './proposals.js';
import { state } from './state.js';
import './insights.css';

const busy = () => state.generating || state.toolExecuting || state.systemReplacing || state.turningPage || state.switchingWorkspace || state.restoringRevision || activeProposal || window.__alongsideEditGuard?.active;

/* 与 alongside-embed.js 的 blockText 同口径：只取纯文本喂嵌入，不参与序列化契约 */
function plainText(b){
  if(!b || typeof b !== 'object') return '';
  const p = b.props || {};
  if(['image','video','audio','file'].includes(b.type)) return String(p.caption || p.name || '');
  if(b.type === 'divider') return '';
  const inline = content => {
    if(typeof content === 'string') return content;
    if(!Array.isArray(content)) return '';
    let out = '';
    for(const c of content){
      if(!c || typeof c !== 'object') continue;
      if(typeof c.text === 'string') out += c.text;
      else if(Array.isArray(c.content)) out += inline(c.content);
      else if(typeof c.value === 'string') out += c.value;
    }
    return out;
  };
  let text = b.type === 'table' && Array.isArray(b.content?.rows)
    ? b.content.rows.map(r => (Array.isArray(r) ? r : []).map(c => typeof c === 'string' ? c : inline(Array.isArray(c) ? c : [c])).join(' ')).filter(Boolean).join(' ')
    : inline(b.content);
  if(!text && typeof b.content === 'string') text = b.content;
  return text.trim();
}
function outlineRows(){
  if(!window.__alongsideBN) return [];
  const doc = window.__alongsideBN.getDocument() || [];
  return doc
    .map((b, i) => ({ b, i }))
    .filter(({ b, i }) => b.type === 'heading' && !(i === 0 && doc.length > 1))   // 首块是笔记标题节点，不是大纲条目
    .map(({ b }) => ({ id: b.id, level: Number(b.props?.level) || 1, text: plainText(b).slice(0, 80) }))
    .filter(r => r.text);
}
function textBlocks(){
  if(!window.__alongsideBN) return [];
  return (window.__alongsideBN.getDocument() || [])
    .map(b => ({ id: b.id, text: plainText(b) }))
    .filter(r => r.text.length >= 24)
    .sort((a, b) => b.text.length - a.text.length)
    .slice(0, 6)
    .map(r => ({ id: r.id, text: r.text.slice(0, 600) }));
}
/* 跳到块：优先复用岛内 pmFlashByQuote（先落光标再取 DOM，PM 原生、生产验证）；
   文本对不上（内容已改）或无 quote 时，退回按块 id 滚动+刷背景。跨页/跨笔记先加载，
   DOM 重建后轮询等块出现（≤3s）。选择器不用 CSS.escape：块 id 是 BN 生成的安全
   字符，escape 结果放进引号属性值反而不匹配（实测）；只剥引号与反斜杠防注入。 */
async function scrollToBlock(noteUid, pageId, blockId, quote){
  const q = String(quote || '').trim();
  if(noteUid && noteUid !== state.noteUid){
    if(busy()){ showToast(t('请先结束当前操作或处理正文修改提案。')); return; }
    const msg = await toolLoadNote(noteUid, pageId && pageId !== 'page-1' ? pageId : undefined);
    if(!msg.startsWith('《')) throw new Error(msg);
  }else if(pageId && pageId !== state.pageId){
    if(busy()){ showToast(t('请先结束当前操作或处理正文修改提案。')); return; }
    await turnNotePage('open', pageId);
  }
  if(q && window.__alongsidePM?.pmFlashByQuote?.(window.pmView, q.slice(0, 60))) return;
  const safe = String(blockId || '').replace(/["\\]/g, '');
  const find = () => safe && document.querySelector('#pmHost [data-id="' + safe + '"]');
  const end = Date.now() + 3000;
  let node = find();
  while(!node && Date.now() < end){
    await new Promise(r => setTimeout(r, 80));
    node = find();
  }
  if(!node){ showToast(t('找不到那个段落（可能已删除）。')); return; }
  node.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center' });
  const paint = n => {
    n.style.transition = 'background .25s';
    n.style.background = 'rgba(255,213,79,.45)';
    setTimeout(() => { n.style.background = ''; }, 900);
  };
  let last = node;
  paint(last);
  const until = Date.now() + 1600;
  const retick = () => {
    const n = find();
    if(n && n !== last){ last = n; paint(n); }
    if(Date.now() < until) setTimeout(retick, 200);
  };
  setTimeout(retick, 150);
}
function renderOutline(box){
  const rows = outlineRows();
  box.replaceChildren();
  if(!rows.length) return;
  const head = el('div', 'ins-head', t('本页大纲'));
  const refresh = el('button', 'ins-refresh', t('刷新'));
  refresh.type = 'button'; refresh.title = t('按当前正文刷新'); refresh.setAttribute('aria-label', t('按当前正文刷新'));
  refresh.onclick = () => { renderOutline(box); renderRelatedPrepare(); };
  head.append(refresh);
  box.append(head);
  const list = el('div', 'ins-list');
  for(const r of rows){
    const b = el('button', 'ins-item ins-outline', r.text);
    b.type = 'button';
    b.style.paddingLeft = (8 + Math.max(0, r.level - 1) * 14) + 'px';
    b.onclick = () => scrollToBlock(state.noteUid, state.pageId, r.id, r.text).catch(e => showToast(e.message));
    list.append(b);
  }
  box.append(list);
}
let relatedBusy = false;
function renderRelatedPrepare(){
  const host = $('#insRelated');
  if(!host) return;
  host.replaceChildren();
  if(!state.noteId) return;
  const btn = el('button', 'ins-related-btn', relatedBusy ? t('正在找相关段落…') : t('找相关段落'));
  btn.type = 'button';
  btn.disabled = relatedBusy;
  btn.onclick = () => loadRelated(host);
  host.append(btn, el('span', 'ins-hint', t('按这段正文的意思，从其他笔记里找相近的段落。')));
}
async function loadRelated(host){
  if(relatedBusy) return;
  const texts = textBlocks();
  if(!texts.length){ showToast(t('这一页还没有足够的正文。')); return; }
  relatedBusy = true;
  const btn = host.querySelector('.ins-related-btn');
  if(btn){ btn.disabled = true; btn.textContent = t('正在找相关段落…'); }
  const scope = state.noteUid + '|' + state.pageId;
  try{
    const res = await apiFetch('/api/related', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note_uid: state.noteUid, page_id: state.pageId, texts }) });
    const data = await res.json().catch(() => ({}));
    if(!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    if(scope !== state.noteUid + '|' + state.pageId) return;   // 期间已切页，丢弃
    const list = el('div', 'ins-list');
    if(!data.enabled){
      host.replaceChildren(el('p', 'ins-hint', t('语义检索未启用：需要在服务端配置嵌入模型（embedding.json）。')));
      return;
    }
    if(!data.results?.length){
      host.replaceChildren(el('p', 'ins-hint', t('暂时没有找到意思相近的段落。继续写，稍后再试。')));
      return;
    }
    for(const r of data.results){
      const b = el('button', 'ins-item');
      b.type = 'button';
      b.append(
        el('span', 'ins-item-title', '《' + (r.note_title || t('未命名')) + '》' + (r.page > 1 ? ' · ' + t('第 ') + r.page + t(' 页') : '')),
        el('span', 'ins-item-snippet', (r.snippet || '').slice(0, 90)),
        el('span', 'ins-item-score', Number(r.score || 0).toFixed(2)));
      b.onclick = () => scrollToBlock(r.note_uid, r.page_id, r.block_id, r.snippet).catch(e => showToast(e.message));
      list.append(b);
    }
    host.replaceChildren(list);
  }catch(e){
    showToast(t('相关段落读取失败：') + e.message);
    renderRelatedPrepare();
  }finally{ relatedBusy = false; }
}
export function bindInsights(){
  const panel = $('#pageInsights');
  if(!panel) return;
  const outline = el('div', 'ins-outline');
  const related = el('div', '');
  related.id = 'insRelated';
  panel.append(outline, related);
  const refresh = () => {
    renderOutline(outline);
    renderRelatedPrepare();
  };
  document.addEventListener('alongside:page', refresh);
  document.addEventListener('alongside:locale', refresh);
  refresh();
}
if(typeof window.__ALONGSIDE_TEST_HOOK__ === 'function') window.__ALONGSIDE_TEST_HOOK__({
  get bindInsights(){ return bindInsights; },
  scrollToBlock,
  outlineRows,
});
