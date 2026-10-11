/* Draft state boundary. Keep mutable draft data owned by the caller; editor access is injected. */
import * as editorAdapter from './editor-adapter.js';

export function createWorkspaceDraft({ adapter = editorAdapter, getSeed }) {
  return {
    html() {
      return adapter.getView() && adapter.getPM() ? adapter.getPM().docToHTML(adapter.getView().state.doc) : getSeed();
    },
  };
}
