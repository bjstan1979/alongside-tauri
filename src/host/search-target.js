import { findMatchesInDoc } from '../find-matches.js';
import { getView } from './editor-adapter.js';
import { loadNoteResult } from './notes.js';
import { turnNotePage } from './note-pages.js';
import { state, workspaceScope } from './state.js';
import { setView } from './workspace-layout.js';
import { $, showToast } from './dom.js';
import { t } from './i18n.js';

export async function openSearchTarget(uid, target = {}) {
  const {pageId, query, blockId} = target;
  if ($('#pmHost')?.hidden) throw new Error(t('请先切回正文再继续。'));
  // Same-note navigation must save the old page before fetching the new
  // version. Loading a pre-save snapshot would leave the next save stale.
  if (uid === state.noteUid && pageId && pageId !== state.pageId) {
    await turnNotePage('open', pageId);
  } else {
    const result = await loadNoteResult(uid, pageId);
    if (!result.ok) throw new Error(result.text);
  }
  if (uid !== state.noteUid || (pageId && pageId !== state.pageId)) return;
  setView('note');
  if (!query) return;
  const scope = workspaceScope.capture({revision:true, lane:'search-reveal'});
  const view = getView();
  const {doc, selection} = view.state;
  const hit = findMatchesInDoc(doc, query, false)[0];
  let pos = hit?.from;
  // Semantic hits can lack the literal query. Only use an exact block ID.
  if (pos == null && blockId) doc.descendants((node, start) => {
    if (node.type.name === 'blockContainer' && node.attrs.id === blockId && node.firstChild?.inlineContent)
      pos = start + 2;
  });
  if (pos == null) {
    if (target.literal && !state.bookTitle?.toLowerCase().includes(query.toLowerCase()))
      showToast(t('已打开命中页，当前正文中未找到原句。'));
    return;
  }
  // A caret, not a replacement selection, expands a folded heading without
  // changing the draft or the user's in-page find bar.
  view.dispatch(view.state.tr.setSelection(selection.constructor.near(doc.resolve(pos))).setMeta('addToHistory',false));
  view.focus();
  await new Promise(resolve => requestAnimationFrame(resolve));
  if (!scope.current() || view.state.selection.from !== pos) return;
  const page = $('.workspace-note-column') || $('.page');
  const rect = page.getBoundingClientRect();
  const caret = view.coordsAtPos(pos);
  page.scrollBy({top:(caret.top + caret.bottom - rect.top - rect.bottom) / 2, behavior:'instant'});
}
