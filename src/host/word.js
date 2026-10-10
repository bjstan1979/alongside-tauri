// word: host-page module. Word .docx 导入导出。
// 导出：走官方 @blocknote/xl-docx-exporter（岛侧 docx-export.js，块结构直转，经 __alongsidePM 契约）。
//   单页 = 当前编辑器 document；多页 = /api/note-pages?full=blocks 逐页 content_json（块级无损）。
// 导入：.docx → mammoth（语义 HTML）→ turndown（Markdown）→ mdToNoteHTMLSafe → 编辑器，覆盖前本地备份。
import { $, askConfirm, showToast } from './dom.js';
import { apiFetch } from './bridge.js';
import { t } from './i18n.js';
import { NOTE_NAME, saveAll, setEditorHTML, updateWatch, workspaceHTML } from './workspace.js';
import { state, workspaceScope } from './state.js';
import { safeExportName } from './zip.js';
import { toolSaveNote } from './workspace.js';
import { loadMammoth, loadTurndown } from './vendor.js';

/* vendored 库（导入侧）按需拉取：mammoth/turndown 不再启动即载，首次导入 Word 时才下载。
 加载后仍防御式检查给出可读错误 */
async function ensureWordLibs(){
  try{ await Promise.all([loadMammoth(), loadTurndown()]); }catch{}
  if(typeof window.mammoth !== 'object' || typeof window.mammoth.convertToHtml !== 'function')
    throw new Error('Word 组件（mammoth）未加载，请刷新页面重试');
  if(typeof window.TurndownService !== 'function')
    throw new Error('Word 组件（turndown）未加载，请刷新页面重试');
}

/* 单例转换器：turndown 规则只初始化一次 */
let _td = null;
function htmlToMarkdownConverter(){
  if(_td) return _td;
  const td = new window.TurndownService({ headingStyle:'atx', codeBlockStyle:'fenced', bulletListMarker:'-', emDelimiter:'*' });
  td.addRule('dropPageBreak', { filter: node => node.type==='element' && (node.getAttribute?.('style')||'').includes('page-break'), replacement: () => '' });
  td.addRule('keepDataImage', { filter: node => node.nodeName==='IMG', replacement: (content, node) => '![' + (node.getAttribute('alt')||'') + '](' + (node.getAttribute('src')||'') + ')' });
  /* 表格：turndown 核心不带 GFM 表格，自加 pipe 规则（mammoth 输出 table>tr>td>p）。 */
  td.addRule('tableCell', {
    filter: ['th','td'],
    replacement: (content) => {
      const cell = content.replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim() || ' ';
      return ' ' + cell + ' |';
    },
  });
  td.addRule('tableRow', {
    filter: 'tr',
    replacement: content => '|' + content + '\n',
  });
  td.addRule('tableTable', {
    filter: 'table',   // 只匹配最外层 table——thead/tbody 若也匹配会嵌套触发两次补分隔行
    replacement: content => {
      const rows = content.trim().split('\n').filter(Boolean);
      const out = [];
      rows.forEach((row, i) => {
        out.push(row);
        if(i === 0 && rows.length > 1 && !row.includes('---')){
          const cols = (row.match(/\|/g) || []).length - 1;
          if(cols > 0) out.push('|' + ' --- |'.repeat(cols));
        }
      });
      return '\n\n' + out.join('\n') + '\n\n';
    },
  });
  _td = { turndown: html => td.turndown(html) };
  return _td;
}

/* 多页块结构：/api/note-pages?full=blocks。旧页可能无 content_json（v1 存档），由调用方降级 markdown。 */
async function fetchNoteBlocks(){
  const scope = workspaceScope.capture({document:false}), who = apiToken();
  const saved = await toolSaveNote(null, true);
  if(!/^已(保存|更新)/.test(saved)) throw new Error(saved);
  if(!scope.current()) throw new Error('导出期间笔记已变化，请重试。');
  const res = await apiFetch('/api/note-pages?note_uid='+encodeURIComponent(scope.noteUid)+'&full=blocks');
  const data = await res.json();
  if(!res.ok) throw new Error(data.error || '读取页面块结构失败');
  if(!scope.current()) throw new Error('导出期间笔记已变化，请重试。');
  if(data.version !== state.noteVersion) throw new Error('导出期间数据库版本已变化，请重试。');
  return data;
}
function apiToken(){ return workspaceScope.capture({document:false}).noteUid ? 'bridge' : 'file'; }

/* ---------- 导出：整本笔记 → .docx（官方导出器，块结构直转） ---------- */
async function exportDocx(){
  if(!window.__alongsidePM || !window.__alongsidePM.supports('docxExportBlocks'))
    throw new Error('编辑器尚未就绪或版本过旧，请刷新页面重试');
  const title = (window.__alongsidePM.getTitleText(window.pmView) || NOTE_NAME || '未命名笔记').replace(/ · 草稿$/,'');
  let blob;
  if(state.pageList && state.pageList.length > 1){
    const data = await fetchNoteBlocks();
    const pages = data.pages.map(p => {
      let blocks = null;
      try{
        const envelope = p.content_json ? JSON.parse(p.content_json) : null;
        if(envelope && Array.isArray(envelope.blocks)) blocks = envelope.blocks;
      }catch(e){}
      if(!blocks){
        // 旧页缺块结构：至少保标题 + 一段占位说明，不静默丢页（BN 块统一需要 children 数组）
        const rt = t => [{ type:'text', text:t, styles:{} }];
        blocks = [{ type:'heading', props:{ level:1 }, content: rt(p.title || ''), children: [] },
                  { type:'paragraph', content: rt('（此页为旧版存档，缺少块结构；请打开该页后保存一次再导出，即可完整包含。）'), children: [] }];
      }
      return { title: p.title, blocks };
    });
    blob = await window.__alongsidePM.docxExportPages(pages, title);
  }else{
    blob = await window.__alongsidePM.docxExportBlocks(window.__alongsideBN.getDocument(), title);
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = safeExportName(title) + '.docx';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  showToast(t('已导出 Word 文档（.docx，含图表与格式）'));
}

/* ---------- 导入：.docx → Markdown → 编辑器 ---------- */
let importSerial=0;
async function importDocx(){
  const serial=++importSerial,scope=workspaceScope.capture({revision:true});
  const verify=()=>{
    if(serial!==importSerial||!scope.current()||state.generating)throw new Error('导入期间工作区已变化或正在生成，已取消导入');
  };
  if(!await askConfirm(t("导入 Word 文档会覆盖当前工作区内容（会先在本浏览器创建一份本地备份），继续吗？"))) return;
  verify();
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.docx';
  inp.onchange = () => {
    const f = inp.files[0];
    if(!f) return;
    if(f.size > 20*1024*1024){ showToast(t('文件超过 20MB 上限')); return; }
    const r = new FileReader();
    r.onerror = () => showToast(t('文件读取失败，请重试'));
    r.onload = async () => {
      try{
        verify();
        await ensureWordLibs();
        verify();
        const res = await window.mammoth.convertToHtml({ arrayBuffer: r.result });
        verify();
        const warnings = (res.messages || []).filter(m => m.type === 'warning').length;
        const td = htmlToMarkdownConverter();
        const md = td.turndown(res.value || '');
        if(!md.trim()){ showToast(t('文档内容为空或无法识别')); return; }
        if(!window.mdToNoteHTMLSafe) throw new Error('Markdown 解析器未加载，请刷新页面重试');
        const html=window.mdToNoteHTMLSafe(md);
        verify();
        try{ localStorage.setItem('alongside.note.backup.' + Date.now(), workspaceHTML()); }
        catch(e){ showToast(t('无法创建本地备份，已取消导入')); return; }
        await setEditorHTML(html, '恢复旧版本');
        saveAll(); updateWatch();
        showToast('已读入「' + f.name + '」' + (warnings ? '（' + warnings + ' 处格式已简化）' : '') + '；原内容已本地备份');
      }catch(e){ showToast(t('Word 导入失败：') + e.message); }
    };
    r.readAsArrayBuffer(f);
  };
  inp.click();
}

export function bindWord(){
  $('#exportDocxBtn')?.addEventListener('click', async e => {
    e.stopPropagation();
    $('.document-actions')?.removeAttribute('open');
    try{ await exportDocx(); }catch(err){ showToast(t('导出失败：') + err.message); }
  });
  $('#loadDocxBtn')?.addEventListener('click', () => importDocx().catch(e => showToast(e.message)));
}

export { exportDocx, importDocx };
