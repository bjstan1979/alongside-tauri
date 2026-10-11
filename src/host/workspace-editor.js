import * as editorAdapter from './editor-adapter.js';

/* Workspace editor helpers. Resolve the adapter dynamically on every operation. */
export function createWorkspaceEditor({ adapter = editorAdapter, core }) {
  return {
    currentPageTitle(defaultName) {
      return adapter.getPM()?.getTitleText(adapter.getView())?.trim() || defaultName;
    },
    document(seed) {
      if (adapter.getView() && adapter.getBN()) {
        return core.document({ format:'alongside-blocknote', schema:1, blocks:adapter.getBN().getDocument() });
      }
      return seed;
    },
    noteDocument(note) { return core.document(note.content_json); },
    noteHTML(note, markdownToHTML) {
      return note.content_md ? markdownToHTML(note.content_md) : (note.content_html || '<p></p>');
    },
    markdown(logError) {
      try { return adapter.getPM().docToMarkdown(adapter.getView().state.doc); }
      catch (e) { logError(e); return '\n'; }
    },
    inWorkspace(node) {
      return adapter.getView() && adapter.getView().dom && adapter.getView().dom.contains(node);
    },
  };
}
