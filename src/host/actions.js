// actions: explicit state transitions for cross-module UI flows.
// Legacy modules may still assign state fields directly; new code should use
// these functions so the transition has one name and one place to audit.
import { updateState } from './state.js';

export function setPageIdentity(note) {
  updateState({
    pageId: note.page_id || 'page-1',
    pageList: note.pages || [{ page_id: 'page-1', position: 1, title: note.title }],
    bookTitle: note.note_title || note.title || '',
    bookshelfUid: note.bookshelf_uid || '',
    noteIcon: note.icon || 'notebook',
    bookshelfTitle: note.bookshelf_title || note.bookshelf_uid || '',
  });
}

export function beginPageTransition() { updateState({ turningPage: true }); }
export function lockPageTransition() { updateState({ pageTransitionLocked: true }); }
export function endPageTransition() { updateState({ turningPage: false, pageTransitionLocked: false }); }

export function beginExchange(turnId, requestId) {
  updateState({ activeTurn: turnId, activeRequest: requestId });
}
export function endExchange() { updateState({ activeTurn: null, activeRequest: null }); }
