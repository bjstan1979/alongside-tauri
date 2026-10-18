import * as editorAdapter from './editor-adapter.js';

/* Build the local identity envelope synchronously, before any queued database write.
   saveChain, pending counts and CAS acknowledgements remain facade-owned live state. */
export function createWorkspacePersistence({ state, createNoteUid, adapter = editorAdapter }) {
  return {
    envelope(html, md, document) {
      if(!state.noteUid) state.noteUid = createNoteUid();
      let mdCur = md;
      if(mdCur == null){ try{ mdCur = adapter.getPM()?.docToMarkdown?.() ?? null; }catch(e){ mdCur = null; } }
      return {
        schema:3, noteUid:state.noteUid, id:state.noteId, session:state.session,pageId:state.pageId,pages:state.pageList,bookTitle:state.bookTitle,
        bookshelfUid:state.bookshelfUid,noteIcon:state.noteIcon,bookshelfTitle:state.bookshelfTitle,
        version:state.noteVersion, baseMd:typeof state.syncedMd==='string'?state.syncedMd:null, baseVersion:state.syncedVersion ?? null, html, md: mdCur, document, updatedAt:new Date().toISOString()
      };
    },
  };
}
