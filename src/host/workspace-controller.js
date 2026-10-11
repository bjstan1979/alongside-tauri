import * as editorAdapter from './editor-adapter.js';

/* The facade retains proposal/epoch/systemReplacing ownership around this transition. */
export function createWorkspaceController({ state, setDocumentSeed, setHTMLSeed, writeRevision, adapter = editorAdapter }) {
  return {
    async replaceDocument(html, reason, document) {
      setDocumentSeed(document);
      const doRev = async ok => {
        if(ok && state.booted && !state.switchingWorkspace)
          await writeRevision({ origin: 'system', summary: reason || '文档全量替换' });
        return ok;
      };
      if(adapter.getView() && adapter.getPM() && adapter.getPM().setEditorHTML){
        try{
          const ok = document ? adapter.getPM().setDocument(document) : adapter.getPM().setEditorHTML(html);
          if(ok && adapter.getPM().settle) await adapter.getPM().settle();
          return await doRev(ok);
        }
        catch(e){ console.error('[PM] 全量替换失败:', e && e.message); return false; }
      }
      if(adapter.getView() && adapter.getPM()){
        let doc;
        try{
          doc = adapter.getPM().htmlToDoc(html);
          adapter.getView().dispatch(adapter.getView().state.tr.replaceWith(0, adapter.getView().state.doc.content.size, doc.content).setMeta('alongside-remote', true));
        }catch(e){ console.error('[PM] 全量替换失败:', e.message); return false; }
        // Once dispatch succeeds, post-processing failure must not report an uncommitted screen.
        try{ adapter.getPM().ensurePMBlockIds(adapter.getView()); }
        catch(e){ console.error('[PM] blockId 修复失败:', e.message); }
        try{ adapter.getPM().resetHistory(adapter.getView()); }
        catch(e){ console.error('[PM] history 重置失败:', e.message); }
        setHTMLSeed(html);
        state.workspaceRevision++;
        return await doRev(true);
      }
      setHTMLSeed(html);
      state.workspaceRevision++;
      return await doRev(true);
    },
  };
}
