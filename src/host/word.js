// word: host-page module. Word .docx 导入导出（本地优先，vendored 库按需调用）。
// 导出：docToHTML 的语义 HTML → @turbodocx/html-to-docx（真 OOXML，Word/WPS/LibreOffice/Google Docs 兼容）。
// 导入：.docx → mammoth（语义 HTML）→ turndown（Markdown）→ mdToNoteHTMLSafe → 编辑器，覆盖前本地备份。
import { $, askConfirm, showToast } from './dom.js';
import { NOTE_NAME, saveAll, setEditorHTML, updateWatch, workspaceHTML } from './workspace.js';
import { noteMarkdownPages } from './note-pages.js';
import { safeExportName } from './zip.js';
import { state } from './state.js';

/* vendored 库脚本以 defer <script> 引入，调用时必已就绪；防御式检查给出可读错误 */
function requireWordLibs(){
  if(typeof window.mammoth !== 'object' || typeof window.mammoth.convertToHtml !== 'function')
    throw new Error('Word 组件（mammoth）未加载，请刷新页面重试');
  if(typeof window.TurndownService !== 'function')
    throw new Error('Word 组件（turndown）未加载，请刷新页面重试');
  if(typeof window.HTMLToDOCX !== 'function')
    throw new Error('Word 组件（html-to-docx）未加载，请刷新页面重试');
}

/* 导出用：把当前编辑器文档转成语义 HTML（与"当前页 HTML 导出"同一来源，但去掉导出专用样式包装）。 */
function currentNoteHTML(){
  if(!window.__alongsidePM || !window.pmView) throw new Error('编辑器尚未就绪，请稍后重试');
  return window.__alongsidePM.docToHTML(window.pmView.state.doc);
}

/* 整本导出（多页）：逐页取 markdown（noteMarkdownPages 已含保存与一致性检查），
   turndown 转回简化 HTML，页间分页符。单页直接用编辑器当前文档 HTML。 */
async function buildWholeNoteHTML(){
  const notebook = await noteMarkdownPages();
  return notebook.documents.map(p => ({
    title: p.title,
    // content_md 已是存储格式 markdown，直接用单源解析器转编辑器 HTML（md→HTML 方向，无需 turndown）
    html: window.mdToNoteHTMLSafe ? window.mdToNoteHTMLSafe(p.content_md) : '',
  }));
}

/* 单例转换器：turndown 规则只初始化一次 */
let _td = null;
function htmlToMarkdownConverter(){
  if(_td) return _td;
  const TurndownService = window.TurndownService;
  const td = new TurndownService({ headingStyle:'atx', codeBlockStyle:'fenced', bulletListMarker:'-', emDelimiter:'*' });
  /* mammoth 输出的语义 HTML 特有节点处理 */
  td.addRule('dropPageBreak', { filter: node => node.type==='element' && (node.getAttribute?.('style')||'').includes('page-break'), replacement: () => '' });
  td.addRule('keepDataImage', { filter: node => node.nodeName==='IMG', replacement: (content, node) => '![' + (node.getAttribute('alt')||'') + '](' + (node.getAttribute('src')||'') + ')' });
  /* 表格：turndown 核心不带 GFM 表格，自加 pipe 规则（mammoth 输出 table>tr>td>p）。
     单元格内换行与管道符转义，保持 md 表格可读且往返安全。 */
  td.addRule('tableCell', {
    filter: ['th','td'],
    replacement: (content, node) => {
      const cell = content.replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim() || ' ';
      return ' ' + cell + ' |';
    },
  });
  td.addRule('tableRow', {
    filter: 'tr',
    replacement: content => '|' + content + '\n',
  });
  td.addRule('tableBody', {
    filter: 'table',   // 只匹配最外层 table——thead/tbody 若也匹配会嵌套触发两次补分隔行
    replacement: content => {
      const rows = content.trim().split('\n');
      // mammoth 不输出 thead：首行是表头，在行后手动补分隔行
      const out = [];
      rows.forEach((row, i) => {
        out.push(row);
        if(i === 0 && rows.length > 1 && !row.includes(' --- ')){
          const cols = (row.match(/\|/g) || []).length - 1;
          if(cols > 0) out.push('|' + ' --- |'.repeat(cols));
        }
      });
      return '\n\n' + out.join('\n') + '\n\n';
    },
  });
  _td = { turndown: html => td.turndown(html) };
  /* markdown → 编辑器 HTML：项目单源解析器（alongside-md.js 挂在 window） */
  _td.markdownToSimpleHTML = md => window.mdToNoteHTMLSafe ? window.mdToNoteHTMLSafe(md) : null;
  return _td;
}

/* ---------- 导出：整本笔记 → .docx ---------- */
async function exportDocx(){
  requireWordLibs();
  if(!window.__alongsidePM || !window.pmView) throw new Error('编辑器尚未就绪，请稍后重试');
  const title = (window.__alongsidePM.getTitleText(window.pmView) || NOTE_NAME || '未命名笔记').replace(/ · 草稿$/,'');
  /* 多页时逐页取 HTML；单页直接用当前文档 */
  let bodyHtml = '';
  if(state.pageList && state.pageList.length > 1){
    const pages = await buildWholeNoteHTML();
    bodyHtml = pages.map((p, i) =>
      '<div style="page-break-before: ' + (i ? 'always' : 'auto') + '"><h1>' + p.title.replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])) + '</h1>' + (p.html || '') + '</div>'
    ).join('');
  }else{
    bodyHtml = currentNoteHTML();
  }
  /* turbodocx 要求完整 HTML 文档；图片源为同源 /images/ 路径，浏览器端构建会尝试 XHR 拉取内联 */
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body>' + bodyHtml + '</body></html>';
  const blob = await window.HTMLToDOCX(html, { orientation:'portrait', title, creator:'并肩' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = safeExportName(title) + '.docx';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  showToast('已导出 Word 文档（.docx）');
}

/* ---------- 导入：.docx → Markdown → 编辑器 ---------- */
async function importDocx(){
  if(!await askConfirm("导入 Word 文档会覆盖当前工作区内容（会先在本浏览器创建一份本地备份），继续吗？")) return;
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.docx';
  inp.onchange = () => {
    const f = inp.files[0];
    if(!f) return;
    if(f.size > 20*1024*1024){ showToast('文件超过 20MB 上限'); return; }
    const r = new FileReader();
    r.onerror = () => showToast('文件读取失败，请重试');
    r.onload = async () => {
      try{
        requireWordLibs();
        try{ localStorage.setItem('alongside.note.backup.' + Date.now(), workspaceHTML()); }
        catch(e){ showToast('无法创建本地备份，已取消导入'); return; }
        const res = await window.mammoth.convertToHtml({ arrayBuffer: r.result });
        const warnings = (res.messages || []).filter(m => m.type === 'warning').length;
        /* 语义 HTML → Markdown：统一走项目存储格式 */
        const td = htmlToMarkdownConverter();
        const md = td.turndown(res.value || '');
        if(!md.trim()){ showToast('文档内容为空或无法识别'); return; }
        if(!window.mdToNoteHTMLSafe) throw new Error('Markdown 解析器未加载，请刷新页面重试');
        await setEditorHTML(window.mdToNoteHTMLSafe(md), '恢复旧版本');
        saveAll(); updateWatch();
        showToast('已读入「' + f.name + '」' + (warnings ? '（' + warnings + ' 处格式已简化）' : '') + '；原内容已本地备份');
      }catch(e){ showToast('Word 导入失败：' + e.message); }
    };
    r.readAsArrayBuffer(f);
  };
  inp.click();
}

export function bindWord(){
  $('#exportDocxBtn')?.addEventListener('click', async e => {
    e.stopPropagation();
    $('.document-actions')?.removeAttribute('open');
    $('#exportDrop')?.classList.remove('open');
    try{ await exportDocx(); }catch(err){ showToast('导出失败：' + err.message); }
  });
  $('#loadDocxBtn')?.addEventListener('click', () => importDocx().catch(e => showToast(e.message)));
}

export { exportDocx, importDocx };
