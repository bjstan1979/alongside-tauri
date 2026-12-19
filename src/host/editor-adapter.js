/* Unified host-side editor access. Keep editor globals confined to this compatibility seam. */
import { EDITOR_CONTRACT_VERSION, REQUIRED_EDITOR_METHODS, RUNTIME_GLOBALS } from '../runtime-contract.js';
function pm(){ return typeof window !== 'undefined' ? window[RUNTIME_GLOBALS.pm] : null; }
function bn(){ return typeof window !== 'undefined' ? window[RUNTIME_GLOBALS.bn] : null; }

export function getPM(){ return pm(); }
export function getBN(){ return bn(); }
export function getView(){ return typeof window !== 'undefined' ? window.pmView : null; }
export function setView(view){ if(typeof window !== 'undefined') window.pmView = view; return view; }
export function ready(){ return !!(bn()?.ready?.() && getView() && pm()); }
export function contractVersion(){ return pm()?.contractVersion; }
export function validateContract(){
  const api = pm();
  const missing = REQUIRED_EDITOR_METHODS.filter(name => typeof api?.[name] !== 'function');
  return { ok: !!api && api.contractVersion === EDITOR_CONTRACT_VERSION && missing.length === 0,
    version: api?.contractVersion, expected: EDITOR_CONTRACT_VERSION, missing };
}
export function getDocument(){ return bn()?.getDocument?.() || []; }
export function getTitle(){ return pm()?.getTitleText?.(getView()) || ''; }
export const getTitleText = getTitle;
export function docToHTML(value = getView()?.state?.doc){ return pm()?.docToHTML?.(value); }
export function docToMarkdown(value = getView()){ return pm()?.docToMarkdown?.(value); }
export function replaceDocument(document){ return pm()?.setDocument?.(document) ?? false; }
export function setEditorHTML(html){ return pm()?.setEditorHTML?.(html) ?? false; }
export function settle(){ return pm()?.settle?.() || Promise.resolve(false); }
export function focus(){ getView()?.focus?.(); }
export function undo(){ return pm()?.undo?.(getView()) ?? false; }
export function resetHistory(){ return pm()?.resetHistory?.(getView()) ?? false; }
export function captureSelection(x, y){ return pm()?.pmCaptureLinkSelection?.(x, y); }
export function flashByQuote(quote){ return pm()?.pmFlashByQuote?.(getView(), quote); }
export function setFocus(on){ return pm()?.pmSetFocus?.(getView(), on); }
export function setFocusMode(mode){ return pm()?.pmSetFocusMode?.(getView(), mode) ?? 'off'; }
export function moveSection(fromId, toId, place){ return pm()?.pmMoveSection?.(getView(), fromId, toId, place) ?? false; }
export function cutSelectionText(){ return pm()?.pmCutSelectionText?.() ?? { ok: false, text: '', anchor: null }; }
export function restoreScrap(text, anchor){ return pm()?.pmRestoreScrap?.(text, anchor) ?? { ok: false, mode: 'none' }; }
export function insertText(text){ return pm()?.pmInsertText?.(text) ?? false; }
export function moveCursorToEnd(){ return pm()?.pmMoveCursorToEnd?.(); }
export function focusTrailing(){ return pm()?.pmFocusTrailing?.(); }
export function selectAll(){ return pm()?.pmSelectAll?.() ?? false; }
export function clearSelection(){ return pm()?.pmClearSelection?.() ?? false; }
export function clearIfAllSelected(){ return pm()?.pmClearIfAllSelected?.() ?? false; }
export function findSet(query, opts){ return pm()?.pmFindSet?.(query, opts) ?? { count: 0, index: -1 }; }
export function findStep(delta){ return pm()?.pmFindStep?.(delta) ?? { count: 0, index: -1 }; }
export function findReplace(replacement){ return pm()?.pmFindReplace?.(replacement) ?? { count: 0, index: -1, replaced: 0 }; }
export function findReplaceAll(replacement){ return pm()?.pmFindReplaceAll?.(replacement) ?? { count: 0, index: -1, replaced: 0 }; }
export function findClear(){ return pm()?.pmFindClear?.() ?? false; }
export function setWorkspaceLocked(locked, hint){ return pm()?.setWorkspaceLocked?.(locked, hint); }
export function isWorkspaceLocked(){ return !!pm()?.isWorkspaceLocked?.(); }
export function supports(name){ return !!pm()?.supports?.(name); }
export function setTitleText(text){ return pm()?.setTitleText?.(getView(), text); }
export function getEditor(){ return pm()?.editor || null; }

export default {
  ready, contractVersion, validateContract, getPM, getBN, getView, setView, getDocument, getTitle, getTitleText, docToHTML,
  docToMarkdown, replaceDocument, setEditorHTML, settle, focus, undo, resetHistory,
  captureSelection, flashByQuote, setFocus, setFocusMode, moveSection, cutSelectionText, insertText, moveCursorToEnd, focusTrailing, selectAll, clearSelection, clearIfAllSelected,
  findSet, findStep, findReplace, findReplaceAll, findClear,
  setWorkspaceLocked, isWorkspaceLocked, supports, setTitleText, getEditor,
};
