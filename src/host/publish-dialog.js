// Publish-ready formatting & one-click copy modal for WeChat, Zhihu, Substack.
import * as editorAdapter from './editor-adapter.js';
import { showToast } from './dom.js';
import { t } from './i18n.js';

const PRESETS = {
  paper: {
    name: '纸感专栏',
    font: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Serif SC", Georgia, serif',
    text: '#2c2925', muted: '#6e685f', accent: '#9a5b25',
    quoteBg: '#faf7f2', quoteBorder: '#c9a678', codeBg: '#f6f3ee', border: '#e7e1d8',
    hStyle: 'border-bottom:1px solid #e7e1d8;padding-bottom:6px;',
    lineHeight: '1.85', fontSize: '15.5px',
  },
  tech: {
    name: '极简科技',
    font: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif',
    text: '#1f2328', muted: '#59636e', accent: '#0969da',
    quoteBg: '#f6f8fa', quoteBorder: '#0969da', codeBg: '#f6f8fa', border: '#d0d7de',
    hStyle: 'border-left:3.5px solid #0969da;padding-left:10px;',
    lineHeight: '1.78', fontSize: '15px',
  },
  essay: {
    name: '人文长文',
    font: '"Songti SC", "Noto Serif SC", "Source Han Serif CN", Georgia, serif',
    text: '#222222', muted: '#737373', accent: '#7c2d12',
    quoteBg: '#fafafa', quoteBorder: '#a8a29e', codeBg: '#f5f5f4', border: '#e5e5e5',
    hStyle: 'text-align:center;letter-spacing:0.06em;',
    lineHeight: '1.95', fontSize: '16px',
  },
  academic: {
    name: '学术笔记',
    font: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif',
    text: '#1e293b', muted: '#64748b', accent: '#0f766e',
    quoteBg: '#f0fdfa', quoteBorder: '#0f766e', codeBg: '#f1f5f9', border: '#cbd5e1',
    hStyle: 'border-bottom:2px solid #0f766e;padding-bottom:4px;',
    lineHeight: '1.75', fontSize: '14.5px',
  },
};

let modalEl = null;
let keyBound = false;
let localeBound = false;
let sourceSyncFn = null;
let currentPreset = 'paper';
let panguEnabled = true;
let darkSim = false;
let footnotesEnabled = true;

function applyPanguSegment(text) {
  return text
    .replace(/([\u4e00-\u9fa5])([A-Za-z0-9@&%])/g, '$1 $2')
    .replace(/([A-Za-z0-9@&%])([\u4e00-\u9fa5])/g, '$1 $2');
}

function applyPangu(text) {
  if (!text) return text;
  // Skip LaTeX math spans ($$...$$ and $...$) so formulas are never mangled
  return text.split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g)
    .map((part, i) => (i % 2 === 1 ? part : applyPanguSegment(part)))
    .join('');
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sanitizeDomTree(root) {
  root.querySelectorAll('script, iframe, object, embed, style, link, meta, base, form, input, textarea, select, .diagram-toolbar, .bn-block-handle, button').forEach((el) => el.remove());
  root.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = (attr.value || '').trim();
      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction' || name === 'action' || name === 'srcset' || name === 'xlink:href') {
        el.removeAttribute(attr.name);
      } else if (name === 'href') {
        if (!/^(https?:|mailto:|#)/i.test(val)) el.removeAttribute(attr.name);
      } else if (name === 'src') {
        if (el.tagName === 'IMG') {
          if (!/^(https?:|data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,|\/api\/media\/|\/images\/)/i.test(val)) el.removeAttribute(attr.name);
        } else {
          el.removeAttribute(attr.name);
        }
      }
    }
  });
}

function walkTextNodes(root, fn) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('pre, code, script, style, svg, .katex, .diagram-block')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) nodes.push(n);
  nodes.forEach(fn);
}

function getSourceHtml() {
  if (typeof sourceSyncFn === 'function') sourceSyncFn();
  return editorAdapter.docToHTML() || '';
}

function hydrateSpecialBlocks(wrap, p) {
  // 1. Replace Mermaid <pre class="alongside-mermaid"> with rendered SVG from #pmHost when available
  const liveSvgs = Array.from(document.querySelectorAll('#pmHost [data-content-type="diagram"] svg, #pmHost [data-content-type="mindmap"] svg'));
  let svgIdx = 0;
  wrap.querySelectorAll('pre.alongside-mermaid').forEach((pre) => {
    const svg = liveSvgs[svgIdx++];
    if (!svg) return;
    const figure = document.createElement('section');
    figure.setAttribute('style', `margin:16px 0;text-align:center;overflow-x:auto;padding:10px;background:${p.codeBg};border-radius:6px;border:1px solid ${p.border};`);
    const clone = svg.cloneNode(true);
    clone.removeAttribute('id');
    clone.style.maxWidth = '100%';
    clone.style.height = 'auto';
    figure.appendChild(clone);
    pre.replaceWith(figure);
  });

  // 2. Replace <input type="checkbox"> with visible Unicode markers (WeChat strips <input>)
  wrap.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    const mark = document.createElement('span');
    const checked = cb.checked || cb.hasAttribute('checked');
    mark.textContent = checked ? '☑ ' : '☐ ';
    mark.setAttribute('style', `color:${checked ? p.accent : p.muted};font-weight:600;margin-right:4px;`);
    cb.replaceWith(mark);
  });
}

function buildStyledHtml(mode) {
  const p = PRESETS[currentPreset] || PRESETS.paper;
  const wrap = document.createElement('div');
  wrap.innerHTML = getSourceHtml();
  sanitizeDomTree(wrap);
  hydrateSpecialBlocks(wrap, p);

  const localImages = Array.from(wrap.querySelectorAll('img[src]')).filter((img) => {
    const src = (img.getAttribute('src') || '').trim();
    return src.startsWith('/api/media/') || src.startsWith('/images/') || src.startsWith('blob:') || src.startsWith('file:');
  }).length;

  if (panguEnabled) {
    walkTextNodes(wrap, (node) => { node.nodeValue = applyPangu(node.nodeValue); });
  }

  const footnotes = [];
  if (mode === 'wechat' && footnotesEnabled) {
    wrap.querySelectorAll('a[href]').forEach((a) => {
      const href = (a.getAttribute('href') || '').trim();
      if (!/^https?:\/\//i.test(href)) return;
      let idx = footnotes.indexOf(href);
      if (idx === -1) { footnotes.push(href); idx = footnotes.length - 1; }
      const span = document.createElement('span');
      span.setAttribute('style', `color:${p.accent};border-bottom:1px dashed ${p.accent};`);
      while (a.firstChild) span.appendChild(a.firstChild);
      const sup = document.createElement('sup');
      sup.setAttribute('style', `font-size:11px;color:${p.muted};`);
      sup.textContent = `[${idx + 1}]`;
      span.appendChild(sup);
      a.replaceWith(span);
    });
  }

  if (mode === 'clean') {
    wrap.querySelectorAll('[style],[class]').forEach((el) => {
      if (el.closest('svg')) return;
      el.removeAttribute('style');
      el.removeAttribute('class');
    });
    return { html: wrap.innerHTML, localImages };
  }

  const rootStyle = [
    `font-family:${p.font}`, `font-size:${p.fontSize}`, `line-height:${p.lineHeight}`,
    `color:${p.text}`, 'letter-spacing:0.02em', 'word-break:break-word',
  ].join(';');
  wrap.querySelectorAll('h1').forEach((el) => el.setAttribute('style', `font-size:22px;font-weight:700;color:${p.text};margin:0 0 18px;line-height:1.4;${p.hStyle}`));
  wrap.querySelectorAll('h2').forEach((el) => el.setAttribute('style', `font-size:18px;font-weight:700;color:${p.text};margin:26px 0 12px;line-height:1.45;${p.hStyle}`));
  wrap.querySelectorAll('h3').forEach((el) => el.setAttribute('style', `font-size:16px;font-weight:600;color:${p.accent};margin:20px 0 10px;line-height:1.5;`));
  wrap.querySelectorAll('p').forEach((el) => el.setAttribute('style', `margin:0 0 14px;line-height:${p.lineHeight};color:${p.text};`));
  wrap.querySelectorAll('a[href]').forEach((el) => el.setAttribute('style', `color:${p.accent};text-decoration:underline;word-break:break-all;`));
  wrap.querySelectorAll('blockquote').forEach((el) => el.setAttribute('style', `margin:16px 0;padding:12px 14px;background:${p.quoteBg};border-left:3.5px solid ${p.quoteBorder};color:${p.muted};border-radius:4px;font-size:14.5px;`));
  wrap.querySelectorAll('pre').forEach((el) => el.setAttribute('style', `margin:16px 0;padding:12px 14px;background:${p.codeBg};border:1px solid ${p.border};border-radius:6px;overflow-x:auto;font-family:Menlo,Consolas,monospace;font-size:13px;line-height:1.6;color:${p.text};`));
  wrap.querySelectorAll('code').forEach((el) => {
    if (el.closest('pre')) return;
    el.setAttribute('style', `background:${p.codeBg};color:${p.accent};padding:2px 5px;border-radius:4px;font-family:Menlo,Consolas,monospace;font-size:0.9em;`);
  });
  wrap.querySelectorAll('ul,ol').forEach((el) => el.setAttribute('style', 'margin:12px 0 16px;padding-left:22px;'));
  wrap.querySelectorAll('li').forEach((el) => el.setAttribute('style', `margin:6px 0;line-height:${p.lineHeight};`));
  wrap.querySelectorAll('hr').forEach((el) => el.setAttribute('style', `border:none;border-top:1px solid ${p.border};margin:24px 0;`));
  wrap.querySelectorAll('img').forEach((el) => el.setAttribute('style', 'max-width:100%;height:auto;border-radius:6px;display:block;margin:14px auto;'));
  wrap.querySelectorAll('table').forEach((el) => el.setAttribute('style', `width:100%;border-collapse:collapse;margin:16px 0;font-size:13.5px;border:1px solid ${p.border};`));
  wrap.querySelectorAll('td').forEach((el) => el.setAttribute('style', `border:1px solid ${p.border};padding:8px 10px;text-align:left;`));
  wrap.querySelectorAll('th').forEach((el) => el.setAttribute('style', `border:1px solid ${p.border};padding:8px 10px;text-align:left;background:${p.codeBg};font-weight:600;`));

  if (footnotes.length > 0) {
    const sec = document.createElement('section');
    sec.setAttribute('style', `margin-top:28px;padding-top:14px;border-top:1px dashed ${p.border};font-size:12.5px;color:${p.muted};line-height:1.7;`);
    sec.innerHTML = `<p style="margin:0 0 8px;font-weight:600;color:${p.text};">${escapeHtml(t('参考链接'))}</p>`
      + footnotes.map((u, i) => `<p style="margin:2px 0;word-break:break-all;">[${i + 1}] ${escapeHtml(u)}</p>`).join('');
    wrap.appendChild(sec);
  }
  return { html: `<section style="${rootStyle}">${wrap.innerHTML}</section>`, localImages };
}

async function copyRichHtml(html, plainText) {
  try {
    if (window.ClipboardItem && navigator.clipboard?.write) {
      const item = new window.ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plainText], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      return true;
    }
  } catch { /* fallback below */ }
  const box = document.createElement('div');
  box.contentEditable = 'true';
  box.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
  box.innerHTML = html;
  document.body.appendChild(box);
  const range = document.createRange();
  range.selectNodeContents(box);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  let ok;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  sel.removeAllRanges();
  box.remove();
  return ok;
}

function renderPreview() {
  if (!modalEl) return;
  const preview = modalEl.querySelector('#pubPreview');
  const notice = modalEl.querySelector('#pubNotice');
  if (!preview) return;
  const { html, localImages } = buildStyledHtml('wechat');
  preview.innerHTML = html;
  preview.classList.toggle('pub-dark-sim', darkSim);
  if (notice) {
    notice.hidden = localImages === 0;
    if (localImages > 0) {
      notice.textContent = t('检测到本地图片，粘贴到公众号或知乎后需重新上传图片');
    }
  }
  modalEl.querySelectorAll('.pub-preset-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.preset === currentPreset);
  });
}

function ensureModal() {
  if (modalEl) return modalEl;
  modalEl = document.createElement('div');
  modalEl.id = 'publishDialog';
  modalEl.className = 'pub-backdrop';
  modalEl.hidden = true;
  modalEl.innerHTML = `
    <div class="pub-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('发布排版与一键复制'))}">
      <div class="pub-head">
        <h3>${escapeHtml(t('发布排版与一键复制'))}</h3>
        <button type="button" class="pub-close" aria-label="${escapeHtml(t('关闭'))}">×</button>
      </div>
      <div class="pub-controls">
        <div class="pub-presets">
          ${Object.entries(PRESETS).map(([k, v]) => `<button type="button" class="pub-preset-btn" data-preset="${k}">${escapeHtml(t(v.name))}</button>`).join('')}
        </div>
        <div class="pub-toggles">
          <label><input type="checkbox" id="pubPangu" ${panguEnabled ? 'checked' : ''} /> ${escapeHtml(t('中英文自动加空格'))}</label>
          <label><input type="checkbox" id="pubFootnotes" ${footnotesEnabled ? 'checked' : ''} /> ${escapeHtml(t('外链转底部脚注'))}</label>
          <label><input type="checkbox" id="pubDarkSim" ${darkSim ? 'checked' : ''} /> ${escapeHtml(t('模拟深色预览'))}</label>
        </div>
      </div>
      <div id="pubNotice" class="pub-notice" hidden></div>
      <div class="pub-body">
        <div class="pub-phone-frame">
          <div id="pubPreview" class="pub-preview"></div>
        </div>
      </div>
      <div class="pub-foot">
        <span id="pubCopyStatus" class="pub-status" role="status" aria-live="polite"></span>
        <div class="pub-foot-actions">
          <button type="button" id="pubCopyWechat" class="pub-primary">${escapeHtml(t('复制到公众号'))}</button>
          <button type="button" id="pubCopyClean" class="pub-secondary">${escapeHtml(t('复制给知乎 / Substack'))}</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  modalEl.addEventListener('click', (e) => {
    if (e.target === modalEl || e.target.closest('.pub-close')) closePublishDialog();
  });
  modalEl.querySelectorAll('.pub-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => { currentPreset = btn.dataset.preset; renderPreview(); });
  });
  modalEl.querySelector('#pubPangu').addEventListener('change', (e) => { panguEnabled = e.target.checked; renderPreview(); });
  modalEl.querySelector('#pubFootnotes').addEventListener('change', (e) => { footnotesEnabled = e.target.checked; renderPreview(); });
  modalEl.querySelector('#pubDarkSim').addEventListener('change', (e) => { darkSim = e.target.checked; renderPreview(); });
  let statusTimer = null;
  const flashCopyStatus = (ok, msg) => {
    const st = modalEl?.querySelector('#pubCopyStatus');
    if (st) {
      st.textContent = (ok ? '✓ ' : '✕ ') + msg;
      st.classList.toggle('is-err', !ok);
      st.classList.add('show');
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => st.classList.remove('show'), 2800);
    }
    showToast(msg);
  };
  modalEl.querySelector('#pubCopyWechat').addEventListener('click', async () => {
    const { html } = buildStyledHtml('wechat');
    const plain = editorAdapter.docToMarkdown() || '';
    const ok = await copyRichHtml(html, plain);
    flashCopyStatus(ok, ok ? t('已复制公众号排版，可直接粘贴') : t('复制失败，请手动选中预览内容'));
  });
  modalEl.querySelector('#pubCopyClean').addEventListener('click', async () => {
    const { html } = buildStyledHtml('clean');
    const plain = editorAdapter.docToMarkdown() || '';
    const ok = await copyRichHtml(html, plain);
    flashCopyStatus(ok, ok ? t('已复制纯净排版，可直接粘贴到知乎或 Substack') : t('复制失败，请手动选中预览内容'));
  });
  return modalEl;
}

export function openPublishDialog() {
  const el = ensureModal();
  el.hidden = false;
  renderPreview();
}

export function closePublishDialog() {
  if (modalEl) modalEl.hidden = true;
}

export function bindPublishDialog(opts = {}) {
  if (typeof opts.syncSource === 'function') sourceSyncFn = opts.syncSource;
  const btn = document.getElementById('publishCopyBtn');
  if (btn && !btn.dataset.pubBound) {
    btn.dataset.pubBound = '1';
    btn.addEventListener('click', () => {
      const details = btn.closest('details');
      if (details) details.open = false;
      openPublishDialog();
    });
  }
  if (!keyBound) {
    keyBound = true;
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modalEl && !modalEl.hidden) {
        e.preventDefault();
        e.stopPropagation();
        closePublishDialog();
      }
    });
  }
  if (!localeBound) {
    localeBound = true;
    document.addEventListener('alongside:locale', () => {
      if (!modalEl) return;
      const wasOpen = !modalEl.hidden;
      modalEl.remove();
      modalEl = null;
      if (wasOpen) openPublishDialog();
    });
  }
}
